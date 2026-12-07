/**
 * HTTP API for the knowledge-space browser UI.
 *
 * The UI is served by DSH's own web carrier; these routes live under
 * /knowledge-space/api and are exact enough to bypass the SPA fallback. Every
 * mutating request must be same-origin (or a loopback Host when no Origin is
 * present), and uploads are capped by the plugin configuration.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extensionOf, isSupportedFile } from './parse.js'
import { abortError } from './llm.js'
import { createSearch } from './search.js'

const PREFIX = '/knowledge-space/api'
const JSON_LIMIT = 2 * 1024 * 1024

const CONTENT_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
}

export function createApi({ store, pipeline, research, search, getConfig, getGate }) {
  /** In-flight research answers keyed by `${spaceId}\0${sessionId}`. */
  const runningAnswers = new Map()
  const searchIndex = search ?? createSearch({ store })

  async function handler(request, response) {
    try {
      if (!admit(request, response, getGate)) return
      const url = new URL(request.url, 'http://localhost')
      if (!url.pathname.startsWith(PREFIX)) {
        sendJson(response, 404, { error: 'not found' })
        return
      }
      const routePath = url.pathname.slice(PREFIX.length).replace(/\/+$/, '') || '/'
      const method = (request.method || 'GET').toUpperCase()
      await dispatch({ request, response, url, routePath, method })
    } catch (error) {
      if (response.headersSent) {
        response.end()
        return
      }
      const status = error?.statusCode && Number.isInteger(error.statusCode) ? error.statusCode : 500
      sendJson(response, status, { error: error?.message ? String(error.message) : '服务器内部错误' })
    }
  }

  async function dispatch(context) {
    const { response, url, routePath: path, method } = context
    const config = { maxFileBytes: 50 * 1024 * 1024, autoProcess: true, maxAnalyzeFacts: 60, ...(getConfig() ?? {}) }

    // ---------------------------------------------------------------- state
    if (method === 'GET' && path === '/state') {
      const spaces = await store.listSpaces()
      sendJson(response, 200, {
        spaces,
        model: { available: pipeline.llmReady(), label: pipeline.modelLabel() },
        limits: { maxFileBytes: config.maxFileBytes },
        version: '1.0.0',
      })
      return
    }

    // ---------------------------------------------------------------- search
    if (method === 'GET' && path === '/search') {
      const query = String(url.searchParams.get('q') ?? '').trim().slice(0, 200)
      const limit = Math.min(40, Math.max(1, Number(url.searchParams.get('limit') ?? 20) || 20))
      sendJson(response, 200, await searchIndex.search(query, { limit }))
      return
    }

    // --------------------------------------------------------------- spaces
    if (method === 'POST' && path === '/spaces') {
      const body = await readJsonBody(context.request)
      const space = await store.createSpace({ name: body.name, description: body.description })
      sendJson(response, 200, { space })
      return
    }

    let match
    if ((match = /^\/spaces\/([^/]+)$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      if (method === 'GET') {
        await store.touchSpace(spaceId)
        const detail = await store.getSpaceDetail(spaceId)
        sendJson(response, 200, {
          ...detail,
          model: { available: pipeline.llmReady(), label: pipeline.modelLabel() },
          limits: { maxFileBytes: config.maxFileBytes, maxAnalyzeFacts: config.maxAnalyzeFacts },
        })
        return
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(context.request)
        const space = await store.updateSpace(spaceId, { name: body.name, description: body.description })
        sendJson(response, 200, { space })
        return
      }
      if (method === 'DELETE') {
        pipeline.cancel(spaceId)
        abortSpaceAnswers(runningAnswers, spaceId)
        await store.deleteSpace(spaceId)
        sendJson(response, 200, { deleted: true })
        return
      }
    }

    // ---------------------------------------------------------------- files
    if ((match = /^\/spaces\/([^/]+)\/files$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      if (method === 'POST') {
        const rawName = requestHeader(context.request, 'x-file-name')
        const name = rawName ? decodeURIComponent(rawName) : ''
        if (!name) throw httpError(400, '缺少文件名')
        if (!isSupportedFile(name)) throw httpError(400, `不支持的文件格式：${name}。支持 PDF / DOCX / XLSX / PPTX / TXT / Markdown`)
        const extension = extensionOf(name)
        if (extension === 'doc' || extension === 'xls' || extension === 'ppt') throw httpError(400, '请先另存为 .docx / .xlsx / .pptx 再上传')
        const bytes = await readBinaryBody(context.request, config.maxFileBytes)
        if (bytes.length === 0) throw httpError(400, '文件内容为空')
        const file = await store.addFile(spaceId, { name, bytes })
        const running = pipeline.isRunning(spaceId)
        if (config.autoProcess && pipeline.llmReady()) {
          const task = await pipeline.start(spaceId, { mode: 'incremental' })
          sendJson(response, 200, { file, task, queued: running })
        } else {
          void pipeline.parseOnly(spaceId, file).catch(() => {})
          sendJson(response, 200, { file, task: null, queued: running, modelUnavailable: true })
        }
        return
      }
    }

    if ((match = /^\/spaces\/([^/]+)\/files\/([^/]+)\/preview$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const fileId = decodeURIComponent(match[2])
      if (method === 'GET') {
        const files = await store.listFiles(spaceId)
        const file = files.find(item => item.id === fileId)
        if (!file) throw httpError(404, '文件不存在')
        const parsed = await store.readParsed(spaceId, fileId)
        let offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0)
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 30) || 30))
        const locators = parsed?.locators ?? []
        // 引用可点：按 locator 标签直接跳到原文那一段（前面留 2 段上下文）。
        const label = url.searchParams.get('label') ?? ''
        const focusIndex = resolveLocatorIndex(locators, label)
        if (focusIndex >= 0) offset = Math.max(0, focusIndex - 2)
        // 目标段一定包含在返回结果里，哪怕 limit 很小。
        const end = focusIndex >= 0 ? Math.max(offset + limit, focusIndex + 1) : offset + limit
        sendJson(response, 200, {
          file,
          total: locators.length,
          offset,
          focusLabel: focusIndex >= 0 ? label : '',
          locators: locators.slice(offset, end),
          warnings: parsed?.warnings ?? [],
          parser: parsed?.parser ?? null,
        })
        return
      }
    }

    if ((match = /^\/spaces\/([^/]+)\/files\/([^/]+)\/reparse$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const fileId = decodeURIComponent(match[2])
      if (method === 'POST') {
        const files = await store.listFiles(spaceId)
        const file = files.find(item => item.id === fileId)
        if (!file) throw httpError(404, '文件不存在')
        const parsed = await pipeline.parseOnly(spaceId, file)
        sendJson(response, 200, { file: (await store.listFiles(spaceId)).find(item => item.id === fileId), parsed: { locatorCount: parsed.locators.length, chars: parsed.text.length, warnings: parsed.warnings } })
        return
      }
    }

    if ((match = /^\/spaces\/([^/]+)\/files\/([^/]+)$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const fileId = decodeURIComponent(match[2])
      if (method === 'GET') {
        const files = await store.listFiles(spaceId)
        const file = files.find(item => item.id === fileId)
        if (!file) throw httpError(404, '文件不存在')
        const filePath = store.originalPathOf(spaceId, file)
        const info = await stat(filePath).catch(() => null)
        if (!info) throw httpError(404, '原始文件已丢失')
        response.writeHead(200, {
          'content-type': CONTENT_TYPES[file.ext] ?? 'application/octet-stream',
          'content-length': info.size,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          'cache-control': 'no-store',
        })
        createReadStream(filePath).pipe(response)
        return
      }
      if (method === 'DELETE') {
        const file = await store.deleteFile(spaceId, fileId)
        sendJson(response, 200, { deleted: true, file })
        return
      }
    }

    // ----------------------------------------------------------- processing
    if ((match = /^\/spaces\/([^/]+)\/process$/.exec(path)) && method === 'POST') {
      const spaceId = decodeURIComponent(match[1])
      await store.getSpaceDetail(spaceId)
      const files = await store.listFiles(spaceId)
      if (files.length === 0) throw httpError(400, '请先上传资料')
      if (!pipeline.llmReady()) throw httpError(400, '模型不可用：请先在 DSH 中选择默认模型（或在插件配置中设置 provider/model）')
      const body = await readJsonBody(context.request).catch(() => ({}))
      const mode = body.mode === 'full' ? 'full' : 'incremental'
      const task = await pipeline.start(spaceId, { mode })
      sendJson(response, 200, { task })
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/cancel$/.exec(path)) && method === 'POST') {
      const spaceId = decodeURIComponent(match[1])
      const cancelled = pipeline.cancel(spaceId)
      sendJson(response, 200, { cancelled })
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/task$/.exec(path)) && method === 'GET') {
      const spaceId = decodeURIComponent(match[1])
      const task = await store.latestTask(spaceId)
      sendJson(response, 200, { task })
      return
    }

    // ---------------------------------------------------------------- wiki
    if ((match = /^\/spaces\/([^/]+)\/wiki\/pages\/([^/]+)$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const slug = decodeURIComponent(match[2])
      if (method === 'GET') {
        const page = await store.readWikiPage(spaceId, slug)
        sendJson(response, 200, { page })
        return
      }
      if (method === 'PUT') {
        const body = await readJsonBody(context.request)
        if (typeof body.markdown !== 'string') throw httpError(400, '缺少 markdown 内容')
        const page = await store.updateWikiPage(spaceId, slug, body.markdown)
        sendJson(response, 200, { page })
        return
      }
    }

    // ------------------------------------------------------------ sessions
    if ((match = /^\/spaces\/([^/]+)\/sessions$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      if (method === 'POST') {
        const body = await readJsonBody(context.request).catch(() => ({}))
        const session = await store.createSession(spaceId, body.title)
        sendJson(response, 200, { session: { ...session, messages: [] } })
        return
      }
      if (method === 'GET') {
        sendJson(response, 200, { sessions: await store.listSessions(spaceId) })
        return
      }
    }

    if ((match = /^\/spaces\/([^/]+)\/sessions\/([^/]+)\/messages\/stream$/.exec(path)) && method === 'POST') {
      const spaceId = decodeURIComponent(match[1])
      const sessionId = decodeURIComponent(match[2])
      const body = await readJsonBody(context.request)
      if (!String(body.content ?? '').trim()) throw httpError(400, '消息不能为空')
      await streamAnswer({ response, spaceId, sessionId, content: body.content })
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/sessions\/([^/]+)\/stop$/.exec(path)) && method === 'POST') {
      const spaceId = decodeURIComponent(match[1])
      const sessionId = decodeURIComponent(match[2])
      const controller = runningAnswers.get(answerKey(spaceId, sessionId))
      if (controller) controller.abort(abortError())
      sendJson(response, 200, { stopped: Boolean(controller) })
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/sessions\/([^/]+)\/messages$/.exec(path)) && method === 'POST') {
      const spaceId = decodeURIComponent(match[1])
      const sessionId = decodeURIComponent(match[2])
      const body = await readJsonBody(context.request)
      if (!String(body.content ?? '').trim()) throw httpError(400, '消息不能为空')
      const result = await research.answer(spaceId, { sessionId, question: body.content }, abortSignalOf(context.response))
      sendJson(response, 200, result)
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/sessions\/([^/]+)$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const sessionId = decodeURIComponent(match[2])
      if (method === 'GET') {
        const session = await store.readSession(spaceId, sessionId)
        if (!session) throw httpError(404, '研究会话不存在')
        sendJson(response, 200, { session })
        return
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(context.request)
        const session = await store.updateSession(spaceId, sessionId, { title: body.title })
        sendJson(response, 200, { session })
        return
      }
      if (method === 'DELETE') {
        const controller = runningAnswers.get(answerKey(spaceId, sessionId))
        if (controller) controller.abort(abortError())
        await store.deleteSession(spaceId, sessionId)
        sendJson(response, 200, { deleted: true })
        return
      }
    }

    // ------------------------------------------------------------- results
    if ((match = /^\/spaces\/([^/]+)\/results$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      if (method === 'POST') {
        const body = await readJsonBody(context.request)
        if (!String(body.content ?? '').trim()) throw httpError(400, '成果内容不能为空')
        const result = await store.createResult(spaceId, {
          title: body.title,
          content: body.content,
          sessionId: body.sessionId ?? null,
          kind: body.kind ?? 'report',
        })
        sendJson(response, 200, { result })
        return
      }
      if (method === 'GET') {
        sendJson(response, 200, { results: await store.listResults(spaceId) })
        return
      }
    }

    if ((match = /^\/spaces\/([^/]+)\/results\/([^/]+)\/export$/.exec(path)) && method === 'GET') {
      const spaceId = decodeURIComponent(match[1])
      const resultId = decodeURIComponent(match[2])
      const result = await store.readResult(spaceId, resultId)
      if (!result) throw httpError(404, '成果不存在')
      response.writeHead(200, {
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${result.title}.md`)}`,
        'cache-control': 'no-store',
      })
      response.end(result.content)
      return
    }

    if ((match = /^\/spaces\/([^/]+)\/results\/([^/]+)$/.exec(path))) {
      const spaceId = decodeURIComponent(match[1])
      const resultId = decodeURIComponent(match[2])
      if (method === 'GET') {
        const result = await store.readResult(spaceId, resultId)
        if (!result) throw httpError(404, '成果不存在')
        sendJson(response, 200, { result })
        return
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(context.request)
        const result = await store.updateResult(spaceId, resultId, { title: body.title, content: body.content })
        sendJson(response, 200, { result })
        return
      }
      if (method === 'DELETE') {
        await store.deleteResult(spaceId, resultId)
        sendJson(response, 200, { deleted: true })
        return
      }
    }

    sendJson(response, 404, { error: `未找到接口 ${method} ${path}` })
  }

  /**
   * Stream one research answer as Server-Sent Events: stage, delta, done,
   * aborted, error. The answer is persisted before `done` (or `aborted`) is sent.
   */
  async function streamAnswer({ response, spaceId, sessionId, content }) {
    const key = answerKey(spaceId, sessionId)
    if (runningAnswers.has(key)) throw httpError(409, '这个会话正在回答，请先停止或等它完成')
    const controller = new AbortController()
    runningAnswers.set(key, controller)
    let closed = false
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    response.flushHeaders?.()
    const send = (event, data) => {
      if (closed || response.writableEnded || response.destroyed) return
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    // A vanished client aborts the model call. `close` also fires after a normal
    // end, so only an unfinished response counts as a disconnect.
    response.on?.('close', () => {
      if (!response.writableEnded) {
        closed = true
        controller.abort(abortError())
      }
    })
    try {
      const result = await research.answer(spaceId, { sessionId, question: content }, controller.signal, {
        onStage: stage => { send('stage', { stage }) },
        onDelta: text => { send('delta', { text }) },
      })
      send('done', result)
    } catch (error) {
      if (error?.name === 'AbortError') send('aborted', {})
      else send('error', { message: error?.message ? String(error.message) : '回答失败' })
    } finally {
      if (runningAnswers.get(key) === controller) runningAnswers.delete(key)
      if (!response.writableEnded) response.end()
    }
  }

  return handler
}

function answerKey(spaceId, sessionId) {
  return `${spaceId}\u0000${sessionId}`
}

/**
 * Resolve a citation label to a locator index: exact first, then a
 * whitespace/punctuation-insensitive match, then the paragraph/page number.
 * @param {Array<{label?: string}>} locators - parsed passages of one file.
 * @param {string} label - citation label such as "段落 40", "第 3 页" or "封面".
 * @returns {number} matching index, or -1 when nothing matches.
 */
export function resolveLocatorIndex(locators, label) {
  const value = String(label ?? '').trim()
  if (!value) return -1
  const exact = locators.findIndex(item => item.label === value)
  if (exact >= 0) return exact
  const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const target = normalize(value)
  const loose = locators.findIndex(item => normalize(item.label) === target)
  if (loose >= 0) return loose
  const paragraph = /段落(\d+)/.exec(target) ?? /第?(\d+)段/.exec(target)
  if (paragraph) {
    const byLabel = locators.findIndex(item => normalize(item.label) === `段落${paragraph[1]}`)
    if (byLabel >= 0) return byLabel
    const byNumber = locators.findIndex(item => {
      const match = /段落\s*(\d+)/.exec(item.label ?? '')
      return match !== null && match[1] === paragraph[1]
    })
    if (byNumber >= 0) return byNumber
  }
  const page = /第?(\d+)页/.exec(target)
  if (page) {
    const byLabel = locators.findIndex(item => normalize(item.label) === `第${page[1]}页`)
    if (byLabel >= 0) return byLabel
  }
  const sheet = /工作表(?:行)?(\d+)/.exec(target)
  if (sheet) {
    const index = locators.findIndex(item => {
      if (!/工作表/.test(item.label ?? '')) return false
      const match = /第\s*(\d+)\s*行/.exec(item.label ?? '')
      return match !== null && match[1] === sheet[1]
    })
    if (index >= 0) return index
    const direct = locators.findIndex(item => normalize(item.label) === `工作表行${sheet[1]}`)
    if (direct >= 0) return direct
  }
  const slide = /第?(\d+)张?幻灯片/.exec(target) ?? /幻灯片(\d+)/.exec(target)
  if (slide) {
    const byLabel = locators.findIndex(item => normalize(item.label) === `第${slide[1]}张幻灯片`)
    if (byLabel >= 0) return byLabel
    const byNumber = locators.findIndex(item => {
      const match = /第\s*(\d+)\s*张幻灯片/.exec(item.label ?? '')
      return match !== null && match[1] === slide[1]
    })
    if (byNumber >= 0) return byNumber
  }
  if (target.includes('封面')) return locators.length > 0 ? 0 : -1
  return -1
}

/** Abort every in-flight answer of one space (used when the space is deleted). */
function abortSpaceAnswers(runningAnswers, spaceId) {
  const prefix = `${spaceId}\u0000`
  for (const [key, controller] of runningAnswers) {
    if (!key.startsWith(prefix)) continue
    runningAnswers.delete(key)
    controller.abort(abortError())
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers

function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

function requestHeader(request, name) {
  const value = request.headers[name]
  return Array.isArray(value) ? value[0] : value
}

function admit(request, response, getGate) {
  const host = requestHeader(request, 'host') ?? ''
  const hostname = hostName(host)
  const loopback = isLoopback(hostname)
  // Remote (non-loopback) callers go through DSH's own login/trust fence, the
  // same gate the market uses. Loopback stays available to local tools; a
  // cross-site browser page still fails the Origin check below for mutations.
  if (!loopback && typeof getGate === 'function') {
    const gate = getGate()
    if (typeof gate === 'function') {
      let status
      try {
        status = gate(request)
      } catch {
        status = 403
      }
      if (status !== undefined) {
        sendJson(response, status, { error: status === 401 ? '需要先登录 DSH：请重新打开 dsh web 启动时打印的网址' : '请求来自不受信任的地址，已拒绝' })
        return false
      }
    }
  }
  const method = (request.method || 'GET').toUpperCase()
  if (method === 'GET' || method === 'HEAD') return true
  const site = requestHeader(request, 'sec-fetch-site')
  if (site === 'cross-site') {
    sendJson(response, 403, { error: '跨站请求已被拒绝' })
    return false
  }
  const origin = requestHeader(request, 'origin')
  if (!origin) return true
  try {
    return new URL(origin).host === host
  } catch {
    sendJson(response, 403, { error: '请求来源不合法' })
    return false
  }
}

function hostName(host) {
  const value = String(host ?? '')
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end > 0 ? value.slice(1, end) : value
  }
  return value.split(':')[0]
}

function isLoopback(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '0:0:0:0:0:0:0:1'
}

function readJsonBody(request) {
  return readBinaryBody(request, JSON_LIMIT).then(buffer => {
    if (buffer.length === 0) return {}
    try {
      return JSON.parse(buffer.toString('utf8'))
    } catch {
      throw httpError(400, '请求 JSON 格式错误')
    }
  })
}

function readBinaryBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(httpError(413, `文件超过大小上限（${Math.round(limit / 1024 / 1024)} MB）`))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function abortSignalOf(response) {
  const controller = new AbortController()
  response.on?.('close', () => {
    if (!response.writableEnded) controller.abort(abortError())
  })
  return controller.signal
}
