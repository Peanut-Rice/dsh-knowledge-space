/**
 * The Knowledge Wiki pipeline: parse → extract → resolve → verify → organize.
 *
 * Each run is a durable task recorded in the space (tasks.json) and executed in
 * the Host process. Extraction and verification call the profile's default
 * model; every fact keeps the file and locator it came from, and the organizer
 * writes plain Markdown pages under the space's wiki directory.
 */
import { nowIso, sleep, slugify, similarity, tokenize, truncate, uid, throwIfAborted } from './util.js'
import { linkKnowledge } from './link.js'
import { parseFile } from './parse.js'
import { abortError, modelLabel, resolveModel, streamChat, userTurn } from './llm.js'

const DEFAULT_CONFIG = {
  chunkChars: 6000,
  concurrency: 2,
  maxChunksPerRun: 120,
  maxAnalyzeFacts: 60,
  analyzeBatch: 6,
  // Verified facts per organizer batch (hard count) and the character budget of
  // one batch; facts are interleaved across source files before batching so a
  // large document cannot crowd out the smaller ones.
  organizeFactLimit: 200,
  organizeCharBudget: 24000,
  maxOrganizeBatches: 3,
  // Upper bound on pages one run may write.
  maxWikiPages: 16,
}

const STAGE_WEIGHTS = {
  parsing: [0, 15],
  extracting: [15, 60],
  resolving: [60, 70],
  analyzing: [70, 86],
  organizing: [86, 98],
  done: [100, 100],
}

export function createPipeline({ ctx, store, getConfig }) {
  const config = () => ({ ...DEFAULT_CONFIG, ...(getConfig() ?? {}) })
  const active = new Map()
  const pending = new Map()

  function modelSelection() {
    return resolveModel(ctx, getConfig())
  }

  function llmReady() {
    return Boolean(ctx.get('llm') && modelSelection())
  }

  async function createTask(spaceId, mode) {
    const task = {
      id: uid('task'),
      spaceId,
      kind: 'process',
      mode,
      status: 'queued',
      stage: '排队中',
      progress: 0,
      message: '',
      log: [],
      fileIds: [],
      stats: { files: 0, chunks: 0, facts: 0, pages: 0, warnings: 0 },
      startedAt: nowIso(),
      finishedAt: null,
      error: null,
    }
    await store.saveTask(spaceId, task)
    return task
  }

  /**
   * Start (or queue) one processing run.
   * @returns {Promise<object>} the task projection at start time.
   */
  async function start(spaceId, { mode = 'incremental', fileIds } = {}) {
    const running = active.get(spaceId)
    if (running) {
      pending.set(spaceId, { mode, fileIds })
      return running.task
    }
    const task = await createTask(spaceId, mode)
    if (Array.isArray(fileIds)) task.fileIds = fileIds
    const controller = new AbortController()
    const record = { task, controller, run: null }
    active.set(spaceId, record)
    record.run = execute(spaceId, task, controller.signal, { mode, fileIds })
      .catch(async error => {
        if (error?.name === 'AbortError') {
          await finish(spaceId, task, 'interrupted', '已取消')
        } else {
          await finish(spaceId, task, 'failed', error?.message ?? String(error), error)
        }
      })
      .finally(async () => {
        active.delete(spaceId)
        const queued = pending.get(spaceId)
        pending.delete(spaceId)
        if (queued && !controller.signal.aborted) {
          await sleep(250)
          void start(spaceId, queued)
        }
      })
    // Touch the record once so the promise is observed.
    void record.run
    return { ...task }
  }

  /** Cancel the running task of a space. */
  function cancel(spaceId) {
    const running = active.get(spaceId)
    if (!running) return false
    running.controller.abort()
    return true
  }

  function isRunning(spaceId) {
    return active.has(spaceId)
  }

  /** Abort every live run (plugin unload). */
  function dispose() {
    for (const record of active.values()) record.controller.abort()
  }

  async function finish(spaceId, task, status, message, error) {
    task.status = status
    task.message = message ?? task.message
    task.finishedAt = nowIso()
    if (status === 'done') task.progress = 100
    if (error) task.error = String(error?.message ?? error)
    task.log = Array.isArray(task.log) ? task.log.slice(-80) : []
    await store.saveTask(spaceId, task)
  }

  function makeUpdater(spaceId, task) {
    return async patch => {
      Object.assign(task, patch)
      if (task.status === 'running') {
        const weight = STAGE_WEIGHTS[task.stage] ?? STAGE_WEIGHTS.done
        if (typeof patch.stageProgress === 'number') {
          task.progress = Math.max(task.progress, Math.round(weight[0] + (weight[1] - weight[0]) * Math.max(0, Math.min(1, patch.stageProgress))))
        }
      }
      delete task.stageProgress
      task.log = Array.isArray(task.log) ? task.log.slice(-80) : []
      await store.saveTask(spaceId, task)
    }
  }

  function logLine(task, line) {
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    task.log.push(`[${stamp}] ${line}`)
    if (task.log.length > 80) task.log.shift()
  }

  async function execute(spaceId, task, signal, { mode, fileIds }) {
    const update = makeUpdater(spaceId, task)
    const cfg = config()
    task.status = 'running'
    task.stage = 'parsing'
    task.message = '正在解析资料…'
    task.stageProgress = 0
    await update({})
    logLine(task, `开始${mode === 'full' ? '全量重建' : '增量加工'}`)

    const files = await store.listFiles(spaceId)
    const knowledge = mode === 'full' ? emptyKnowledge() : await store.readKnowledge(spaceId)
    if (mode === 'full') {
      knowledge.batches = []
      await store.writeKnowledge(spaceId, knowledge)
    }
    const processed = new Set((knowledge.batches ?? []).map(batch => batch.fileId))
    let targets = files
    if (Array.isArray(fileIds) && fileIds.length > 0) targets = files.filter(file => fileIds.includes(file.id))
    targets = targets.filter(file => mode === 'full' || !processed.has(file.id))
    task.stats.files = targets.length

    if (targets.length === 0 && (knowledge.facts ?? []).length === 0) {
      logLine(task, '没有需要处理的新资料')
      await update({ status: 'done', stage: 'done', progress: 100, message: '没有需要处理的新资料', stats: task.stats })
      return
    }

    // ---------------------------------------------------------------- parse
    for (const [index, file] of targets.entries()) {
      throwIfAborted(signal)
      if (file.status !== 'parsed' || !(await store.readParsed(spaceId, file.id))) {
        logLine(task, `解析文件：${file.name}`)
        await store.updateFile(spaceId, file.id, { status: 'parsing', error: null })
        try {
          const parsed = await parseFile({ filePath: store.originalPathOf(spaceId, file), name: file.name, config: getConfig(), signal })
          await store.saveParsed(spaceId, file.id, { ...parsed, parsedAt: nowIso() })
          await store.updateFile(spaceId, file.id, {
            status: 'parsed',
            error: null,
            parsedAt: nowIso(),
            locatorCount: parsed.locators.length,
            chars: parsed.text.length,
          })
        } catch (error) {
          if (error?.name === 'AbortError') throw error
          await store.updateFile(spaceId, file.id, { status: 'failed', error: String(error?.message ?? error) })
          task.stats.warnings += 1
          logLine(task, `解析失败：${file.name} — ${error?.message ?? error}`)
        }
      }
      task.stageProgress = (index + 1) / Math.max(1, targets.length) * 0.5
      await update({ stage: 'parsing', stageProgress: task.stageProgress })
    }

    throwIfAborted(signal)

    if (!llmReady()) {
      throw new Error('知识加工需要模型：请在 DSH 中选择默认模型，或为 dsh-knowledge-space 配置 provider/model')
    }
    const selection = modelSelection()

    // ------------------------------------------------------------- extract
    task.stage = 'extracting'
    task.message = `正在提取知识（${modelLabel(selection)}）…`
    task.stageProgress = 0
    await update({})

    const parsedFiles = []
    for (const file of targets) {
      const parsed = await store.readParsed(spaceId, file.id)
      if (!parsed || !Array.isArray(parsed.locators)) continue
      parsedFiles.push({ file, parsed })
    }
    const totalChunks = parsedFiles.reduce((sum, item) => sum + chunkLocators(item.parsed.locators, cfg.chunkChars).length, 0)
    if (totalChunks === 0) {
      task.stats.warnings += 1
      logLine(task, '没有可提取的文本片段，跳过提取')
    }
    let chunkBudget = Math.min(totalChunks, cfg.maxChunksPerRun)
    let doneChunks = 0
    if (totalChunks > chunkBudget) {
      task.stats.warnings += 1
      logLine(task, `本次最多处理 ${chunkBudget} 个片段（共 ${totalChunks} 个），其余将在下次继续处理`)
    }

    for (const { file, parsed } of parsedFiles) {
      throwIfAborted(signal)
      const chunks = chunkLocators(parsed.locators, cfg.chunkChars)
      const remaining = Math.max(0, chunkBudget - doneChunks)
      if (remaining === 0) break
      const accepted = chunks.slice(0, remaining)
      const truncated = accepted.length < chunks.length
      if (accepted.length === 0) continue
      const results = new Array(accepted.length)
      let cursor = 0
      const worker = async () => {
        while (cursor < accepted.length) {
          const index = cursor
          cursor += 1
          throwIfAborted(signal)
          results[index] = await extractChunk(selection, file, accepted[index], signal)
        }
      }
      const workers = Array.from({ length: Math.min(cfg.concurrency, accepted.length) }, () => worker())
      await Promise.all(workers)
      if (accepted.some(result => result?.error)) {
        task.stats.warnings += accepted.filter(result => result?.error).length
      }
      mergeExtraction(knowledge, file, results.filter(result => result && !result.error))
      knowledge.updatedAt = nowIso()
      knowledge.model = modelLabel(selection)
      knowledge.batches = knowledge.batches ?? []
      knowledge.batches.push({
        fileId: file.id,
        fileName: file.name,
        chunkCount: accepted.length,
        at: nowIso(),
        errors: accepted.filter(result => result?.error).length,
        truncated,
      })
      await store.writeKnowledge(spaceId, knowledge)
      task.stats.facts = knowledge.facts.length
      doneChunks += accepted.length
      task.stats.chunks = doneChunks
      task.stageProgress = doneChunks / Math.max(1, chunkBudget) * 0.9
      task.message = `已提取 ${knowledge.facts.length} 条事实 / ${knowledge.entities.length} 个实体`
      if (truncated) {
        task.stats.warnings += 1
        logLine(task, `${file.name} 的片段数超过本次预算，剩余片段未处理（可稍后重新加工或全量重建）`)
      }
      await update({ stage: 'extracting', stageProgress: task.stageProgress, message: task.message })
    }

    throwIfAborted(signal)

    // ------------------------------------------------------------- resolve
    task.stage = 'resolving'
    task.message = '正在消歧与合并知识…'
    task.stageProgress = 0.1
    await update({})
    await resolveKnowledge(selection, knowledge, signal, cfg)
    // Names are canonical after resolution, so link them to entity ids here.
    linkKnowledge(knowledge)
    await store.writeKnowledge(spaceId, knowledge)
    task.stageProgress = 1
    await update({ stage: 'resolving', stageProgress: 1 })

    // ------------------------------------------------------------- analyze
    task.stage = 'analyzing'
    task.message = '正在回到原文核验…'
    task.stageProgress = 0
    await update({})
    const analyzed = await analyzeFacts({ spaceId, selection, knowledge, signal, cfg, store, update, logLine: line => logLine(task, line) })
    task.stats.verified = analyzed
    await store.writeKnowledge(spaceId, knowledge)
    const backlog = knowledge.facts.filter(fact => fact.status === 'extracted' || fact.status === 'unverified').length
    if (backlog > 0) logLine(task, `还有 ${backlog} 条事实未核验（本轮上限 ${cfg.maxAnalyzeFacts} 条），可再次加工继续`)
    task.stageProgress = 1
    await update({ stage: 'analyzing', stageProgress: 1 })

    // ----------------------------------------------------------- organize
    task.stage = 'organizing'
    task.message = '正在组织知识 Wiki…'
    task.stageProgress = 0
    await update({})
    const wiki = await organize(selection, knowledge, await store.getSpace(spaceId), signal, cfg)
    const meta = await store.writeWiki(spaceId, wiki)
    task.stats.pages = meta.pages.length
    knowledge.updatedAt = nowIso()
    await store.writeKnowledge(spaceId, knowledge)
    logLine(task, `Wiki 已更新：${meta.pages.length} 个页面`)
    if (wiki.coverage) {
      logLine(task, `覆盖度：${wiki.coverage.includedFacts}/${wiki.coverage.usableFacts} 条已核验事实进入页面（${wiki.coverage.batches} 批）`)
      if (wiki.coverage.zeroPageFiles.length > 0) logLine(task, `尚未进入页面的资料：${wiki.coverage.zeroPageFiles.join('、')}`)
    }
    task.stage = 'done'
    task.progress = 100
    task.status = 'done'
    task.message = `加工完成：${knowledge.facts.length} 条事实，${meta.pages.length} 个知识页面${backlog > 0 ? `，${backlog} 条待核验` : ''}`
    task.finishedAt = nowIso()
    await update({ status: 'done', stage: 'done', progress: 100, message: task.message })
  }

  async function extractChunk(selection, file, chunk, signal) {
    const labels = chunk.locators.map(locator => locator.label).join('；')
    const content = chunk.text
    try {
      const reply = await callJson(selection, EXTRACT_SYSTEM, `文件：${file.name}\n位置：${labels}\n\n资料内容：\n${content}`, signal, 0.15)
      return normalizeExtraction(reply, file, chunk)
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return { error: String(error?.message ?? error) }
    }
  }

  async function callJson(selection, system, user, signal, temperature = 0.15) {
    const first = await streamChat(ctx, selection, { system, messages: [userTurn(user)], temperature, signal })
    let parsed = extractJsonSafe(first.text)
    if (parsed === null) {
      const retry = await streamChat(ctx, selection, {
        system,
        messages: [userTurn(`${user}\n\n注意：上一次输出不是合法 JSON。请只输出 JSON 对象，不要 Markdown 代码块。`)],
        temperature: 0,
        signal,
      })
      parsed = extractJsonSafe(retry.text)
    }
    if (parsed === null) throw new Error('模型没有返回可解析的 JSON')
    return parsed
  }

  async function resolveKnowledge(selection, knowledge, signal, cfg) {
    // Entity merge by normalized name/alias.
    const byKey = new Map()
    const entities = []
    for (const entity of knowledge.entities) {
      const keys = [entity.name, ...(entity.aliases ?? [])].map(value => normalize(value)).filter(Boolean)
      const existing = keys.map(key => byKey.get(key)).find(Boolean)
      if (existing) {
        existing.aliases = Array.from(new Set([...(existing.aliases ?? []), entity.name, ...(entity.aliases ?? [])])).filter(alias => alias !== existing.name)
        if ((entity.description ?? '').length > (existing.description ?? '').length) existing.description = entity.description
        existing.sources = mergeSources(existing.sources, entity.sources)
        for (const key of [...keys, ...(existing.aliases ?? []).map(normalize)]) byKey.set(key, existing)
        continue
      }
      entities.push(entity)
      for (const key of keys) byKey.set(key, entity)
    }
    knowledge.entities = entities

    // Facts: drop near-duplicates, merging their sources.
    const unique = []
    for (const fact of knowledge.facts) {
      const match = unique.find(existing => similarity(existing.statement, fact.statement) > 0.9)
      if (match) {
        match.sources = mergeSources(match.sources, fact.sources)
        match.confidence = Math.max(match.confidence ?? 0, fact.confidence ?? 0)
        match.entityRefs = mergeRefs(match.entityRefs, fact.entityRefs)
        match.mergedFrom = [...(match.mergedFrom ?? []), fact.id]
        continue
      }
      unique.push(fact)
    }
    knowledge.facts = unique

    // Deduplicate relations / questions lexically.
    const relations = []
    for (const relation of knowledge.relations) {
      const key = `${normalize(relation.from)}|${normalize(relation.relation)}|${normalize(relation.to)}`
      const match = relations.find(existing => existing.key === key)
      if (match) match.sources = mergeSources(match.sources, relation.sources)
      else relations.push({ ...relation, key })
    }
    knowledge.relations = relations.map(({ key, ...rest }) => rest)

    const questions = []
    for (const question of knowledge.questions) {
      if (questions.some(existing => similarity(existing.question, question.question) > 0.85)) continue
      questions.push(question)
    }
    knowledge.questions = questions

    if (knowledge.facts.length < 2) return

    // LLM pass: duplicates, conflicts, canonical entity names.
    const factList = knowledge.facts.slice(0, 60).map(fact => ({ id: fact.id, statement: fact.statement, source: (fact.sources ?? [])[0]?.fileName ?? '' }))
    const entityList = knowledge.entities.slice(0, 60).map(entity => ({ name: entity.name, aliases: entity.aliases ?? [], type: entity.type ?? '' }))
    try {
      const reply = await callJson(
        selection,
        RESOLVE_SYSTEM,
        `事实列表（JSON）：\n${JSON.stringify(factList, null, 1)}\n\n实体列表（JSON）：\n${JSON.stringify(entityList, null, 1)}`,
        signal,
        0,
      )
      if (Array.isArray(reply.duplicates)) {
        for (const duplicate of reply.duplicates) {
          const keepId = duplicate.keep
          const dropIds = Array.isArray(duplicate.drop) ? duplicate.drop : []
          const keep = knowledge.facts.find(fact => fact.id === keepId)
          if (!keep) continue
          for (const dropId of dropIds) {
            const drop = knowledge.facts.find(fact => fact.id === dropId)
            if (!drop || drop === keep) continue
            keep.sources = mergeSources(keep.sources, drop.sources)
            knowledge.facts = knowledge.facts.filter(fact => fact !== drop)
          }
        }
      }
      if (Array.isArray(reply.conflicts)) {
        for (const conflict of reply.conflicts) {
          const factIds = (conflict.factIds ?? []).filter(id => knowledge.facts.some(fact => fact.id === id))
          if (factIds.length === 0) continue
          knowledge.conflicts.push({ id: uid('cf'), factIds, reason: String(conflict.reason ?? '信息不一致'), resolved: false, at: nowIso() })
          for (const fact of knowledge.facts) {
            if (factIds.includes(fact.id)) fact.status = 'conflict'
          }
        }
      }
      if (Array.isArray(reply.canonical_entities)) {
        for (const canonical of reply.canonical_entities) {
          const entity = knowledge.entities.find(item => normalize(item.name) === normalize(canonical.name) || (item.aliases ?? []).some(alias => normalize(alias) === normalize(canonical.name)))
          if (!entity) continue
          if (canonical.aliases) entity.aliases = Array.from(new Set([...(entity.aliases ?? []), ...canonical.aliases.filter(Boolean)]))
          if (canonical.type) entity.type = canonical.type
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      // Resolution is best-effort; the extracted facts still stand.
    }
  }

  async function analyzeFacts({ spaceId, selection, knowledge, signal, cfg, store: spaceStore, update, logLine }) {
    const pendingFacts = knowledge.facts.filter(fact => fact.status === 'extracted' || fact.status === 'unverified')
    // Fair order across files, otherwise every run verifies the same first file
    // and later documents stay unverified forever.
    const targets = interleaveBySource(pendingFacts).slice(0, cfg.maxAnalyzeFacts)
    if (targets.length === 0) return 0
    const parsedCache = new Map()
    const readParsed = async fileId => {
      if (!parsedCache.has(fileId)) parsedCache.set(fileId, await spaceStore.readParsed(spaceId, fileId))
      return parsedCache.get(fileId)
    }
    let verified = 0
    let relocated = 0
    for (let offset = 0; offset < targets.length; offset += cfg.analyzeBatch) {
      throwIfAborted(signal)
      const batch = targets.slice(offset, offset + cfg.analyzeBatch)
      const payload = []
      for (const fact of batch) {
        const excerpts = []
        for (const source of fact.sources ?? []) {
          const parsed = source.fileId ? await readParsed(source.fileId) : null
          let locator = parsed?.locators?.find(item => item.label === source.locatorLabel)
          // 出处漂移修复：提取时若没匹配上证据，会退回片段首段；核验前先回原文
          // 重新定位一次，否则「段落 1」这类错误指针会让正确的事实被判为无法核验。
          if (parsed && source.quote) {
            const repaired = relocateLocator(parsed.locators ?? [], source.quote, source.locatorLabel)
            if (repaired && repaired !== source.locatorLabel) {
              relocated += 1
              source.locatorLabel = repaired
              locator = parsed.locators.find(item => item.label === repaired)
            }
          }
          if (locator?.text) excerpts.push({ file: source.fileName, locator: source.locatorLabel, text: truncate(locator.text, 1200) })
          else if (source.quote) excerpts.push({ file: source.fileName, locator: source.locatorLabel, text: truncate(source.quote, 600) })
        }
        if (excerpts.length === 0) {
          fact.status = 'unverified'
          fact.note = '未找到可回到的原文段落，不能确认为已核验事实'
          continue
        }
        payload.push({ id: fact.id, statement: fact.statement, sources: excerpts })
      }
      if (payload.length === 0) continue
      try {
        const reply = await callJson(
          selection,
          ANALYZE_SYSTEM,
          `待核验事实及其原文出处（JSON）：\n${JSON.stringify(payload, null, 1)}`,
          signal,
          0,
        )
        const results = Array.isArray(reply.results) ? reply.results : []
        for (const result of results) {
          const fact = knowledge.facts.find(item => item.id === result.id)
          if (!fact) continue
          const status = ['verified', 'partially_verified', 'unverified', 'conflict'].includes(result.status) ? result.status : 'unverified'
          fact.status = status
          fact.note = String(result.note ?? '')
          if (status === 'verified' || status === 'partially_verified') verified += 1
          if (status === 'conflict' && !knowledge.conflicts.some(conflict => conflict.factIds?.includes(fact.id))) {
            knowledge.conflicts.push({ id: uid('cf'), factIds: [fact.id], reason: fact.note || '原文与提取内容不一致', resolved: false, at: nowIso() })
          }
          if (result.corrected_statement) fact.corrected_statement = String(result.corrected_statement)
        }
        // Anything the model never answered stays unverified rather than apparently confirmed.
        for (const item of payload) {
          const fact = knowledge.facts.find(entry => entry.id === item.id)
          if (fact && fact.status === 'extracted') {
            fact.status = 'unverified'
            fact.note = '模型未给出核验结论'
          }
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        for (const item of payload) {
          const fact = knowledge.facts.find(entry => entry.id === item.id)
          if (fact) {
            fact.status = 'unverified'
            fact.note = `核验调用失败：${error?.message ?? error}`
          }
        }
        logLine(`核验批次失败：${error?.message ?? error}`)
      }
      const progress = Math.min(targets.length, offset + batch.length) / targets.length
      await update({ stage: 'analyzing', stageProgress: progress })
    }
    if (relocated > 0) logLine(`修复了 ${relocated} 处出处定位（证据重新锚定到原文段落）`)
    return verified
  }

  async function organize(selection, knowledge, space, signal, cfg) {
    const usable = knowledge.facts.filter(fact => fact.status === 'verified' || fact.status === 'partially_verified')
    const batches = planBatches(usable, cfg)
    const pages = []
    const overviews = []
    const failures = []
    for (const [index, batch] of batches.entries()) {
      throwIfAborted(signal)
      const context = organizeContext(knowledge, space, batch, {
        batchIndex: index,
        batchCount: batches.length,
        usableCount: usable.length,
        existingPages: pages.map(page => ({ title: page.title, summary: page.summary })),
      })
      try {
        const reply = await callJson(
          selection,
          ORGANIZE_SYSTEM,
          `资料空间与核验后的知识（JSON）：\n${JSON.stringify(context, null, 1)}`,
          signal,
          0.3,
        )
        const batchPages = normalizePages(reply?.pages, space, {
          maxPages: cfg.maxWikiPages,
          taken: new Set(pages.map(page => page.slug)),
          allowedFactIds: new Set(batch.facts.map(fact => fact.id)),
        })
        const overview = String(reply?.overview ?? '').trim()
        if (overview) overviews.push(overview)
        for (const page of batchPages) {
          // A later batch may legitimately go deeper on an existing topic: append
          // instead of creating a near-duplicate page.
          const twin = pages.find(existing => existing.title === page.title)
          if (twin) {
            twin.markdown = `${twin.markdown}\n\n${page.markdown.replace(/^#\s.*\n+/, '')}`.trim()
            twin.factIds = Array.from(new Set([...(twin.factIds ?? []), ...(page.factIds ?? [])]))
            twin.sources = mergeSources(twin.sources, page.sources)
            if (!twin.summary) twin.summary = page.summary
            continue
          }
          pages.push(page)
        }
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        failures.push(String(error?.message ?? error))
      }
    }
    if (pages.length === 0) return fallbackWiki(space, knowledge, usable)
    const coverage = computeCoverage(knowledge, usable, pages, batches)
    return {
      pages,
      indexMarkdown: buildIndex({ space, knowledge, pages, coverage, overviews }),
      coverage,
    }
  }

  async function parseOnly(spaceId, file, signal) {
    await store.updateFile(spaceId, file.id, { status: 'parsing', error: null })
    try {
      const parsed = await parseFile({ filePath: store.originalPathOf(spaceId, file), name: file.name, config: getConfig(), signal })
      await store.saveParsed(spaceId, file.id, { ...parsed, parsedAt: nowIso() })
      await store.updateFile(spaceId, file.id, {
        status: 'parsed',
        error: null,
        parsedAt: nowIso(),
        locatorCount: parsed.locators.length,
        chars: parsed.text.length,
      })
      return parsed
    } catch (error) {
      await store.updateFile(spaceId, file.id, { status: 'failed', error: String(error?.message ?? error) })
      throw error
    }
  }

  return { start, cancel, isRunning, dispose, llmReady, parseOnly, modelLabel: () => modelLabel(modelSelection()) }
}

// ---------------------------------------------------------------------------
// Extraction helpers

function emptyKnowledge() {
  return {
    version: 1,
    updatedAt: null,
    model: null,
    entities: [],
    facts: [],
    relations: [],
    events: [],
    questions: [],
    conflicts: [],
    batches: [],
    entityIndex: {},
  }
}

function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function mergeSources(left, right) {
  const list = [...(left ?? []), ...(right ?? [])]
  const seen = new Set()
  const output = []
  for (const source of list) {
    const key = `${source.fileId}|${source.locatorLabel}|${source.quote ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    output.push(source)
  }
  return output
}

/** Union of two entity-name reference lists, keeping the first-seen order. */
function mergeRefs(left, right) {
  const refs = []
  for (const term of [...(left ?? []), ...(right ?? [])]) {
    const value = String(term ?? '').trim()
    if (value && !refs.includes(value)) refs.push(value)
  }
  return refs.slice(0, 8)
}

function extractJsonSafe(text) {
  const fenced = String(text ?? '').match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = fenced ? [fenced[1], text] : [text]
  for (const candidate of candidates) {
    const value = tryJson(candidate)
    if (value && typeof value === 'object') return value
  }
  return null
}

function tryJson(text) {
  const source = String(text ?? '').trim()
  try {
    return JSON.parse(source)
  } catch {
    // try a balanced slice below
  }
  const start = source.search(/[{\[]/)
  if (start < 0) return null
  const opener = source[start]
  const closer = opener === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === opener) depth += 1
    else if (char === closer) {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, index + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/**
 * Locators of one file whose normalized text contains `needle`.
 * Normalizing strips Markdown punctuation and full-width colons, so
 * "> **版本号**: V1.0" and "版本号: V1.0" compare equal.
 */
function locatorMatches(locators, needle) {
  if (!needle) return []
  const list = []
  for (const locator of locators) {
    if (normalize(locator.text).includes(needle)) list.push(locator)
  }
  return list
}

/**
 * Pick the locator that actually holds a piece of evidence.
 *
 * The old fallback returned the chunk's first locator, which silently attached
 * correct facts to the wrong paragraph ("段落 1"); verification then rejected
 * them. Ambiguous matches resolve to null instead of guessing.
 */
export function pickLocator(locators, evidence, statement) {
  const list = Array.isArray(locators) ? locators : []
  if (list.length === 0) return null
  const quote = String(evidence ?? '').trim()
  const claim = String(statement ?? '').trim()
  const needles = []
  if (quote.length >= 4) needles.push(quote, quote.slice(0, Math.min(60, quote.length)))
  if (claim.length >= 6) needles.push(claim.slice(0, Math.min(24, claim.length)))
  for (const needle of needles) {
    const found = list.find(locator => String(locator.text ?? '').includes(needle))
    if (found) return found
  }
  for (const needle of needles) {
    const key = normalize(needle)
    if (key.length < 6) continue
    const hits = locatorMatches(list, key)
    if (hits.length === 1) return hits[0]
  }
  return null
}

/**
 * Re-anchor a stored citation: return the correct locator label, or null when
 * the current label already holds the quoted evidence (or nothing matches).
 */
export function relocateLocator(locators, quote, currentLabel) {
  const list = Array.isArray(locators) ? locators : []
  if (list.length === 0) return null
  const key = normalize(quote ?? '')
  if (key.length < 4) return null
  const current = list.find(locator => locator.label === currentLabel)
  if (current && normalize(current.text).includes(key)) return null

  const exact = locatorMatches(list, key)
  if (exact.length === 1) return exact[0].label

  // Evidence spanning paragraphs (chunks join locators with blank lines) or a
  // quote cut by an ellipsis: fall back to its longest findable segment.
  const segments = String(quote ?? '')
    .split(/[\n。；;]+/)
    .map(part => normalize(part))
    .filter(part => part.length >= 8)
    .sort((left, right) => right.length - left.length)
  for (const segment of segments.slice(0, 3)) {
    const hits = locatorMatches(list, segment)
    if (hits.length === 1) return hits[0].label
  }
  return null
}

function chunkLocators(locators, budget) {
  const chunks = []
  let current = { locators: [], text: '' }
  for (const locator of locators) {
    const text = String(locator.text ?? '').trim()
    if (!text) continue
    if (current.text.length > 0 && current.text.length + text.length > budget) {
      chunks.push(current)
      current = { locators: [], text: '' }
    }
    if (text.length > budget) {
      for (let start = 0; start < text.length; start += budget) {
        chunks.push({ locators: [locator], text: text.slice(start, start + budget) })
      }
      continue
    }
    current.locators.push(locator)
    current.text += `${current.text ? '\n\n' : ''}${text}`
  }
  if (current.text.trim()) chunks.push(current)
  return chunks
}

function normalizeExtraction(reply, file, chunk) {
  const pick = value => (Array.isArray(value) ? value : [])
  const locators = Array.isArray(chunk.locators) ? chunk.locators : []
  const chooseLocator = (evidence, statement) => {
    const found = pickLocator(locators, evidence, statement)
    if (found) return found.label
    // No evidence match: leave the pointer empty rather than attaching the fact
    // to the chunk's first paragraph (that silent fallback caused citation drift).
    return locators.length === 1 ? locators[0].label : ''
  }
  const sourceFor = (label, quote) => ({
    fileId: file.id,
    fileName: file.name,
    locatorLabel: label,
    quote: quote ? truncate(String(quote), 500) : undefined,
  })
  const factSource = sourceFor(locators[0]?.label ?? '')
  const output = {
    facts: pick(reply.facts)
      .filter(item => item && typeof item.statement === 'string' && item.statement.trim())
      .slice(0, 30)
      .map(item => ({
        statement: item.statement.trim(),
        detail: item.detail ? String(item.detail) : '',
        confidence: Number.isFinite(Number(item.confidence)) ? Math.max(0, Math.min(1, Number(item.confidence))) : 0.6,
        entityRefs: Array.isArray(item.entities) ? item.entities.map(String).map(term => term.trim()).filter(Boolean).slice(0, 8) : [],
        sources: [sourceFor(chooseLocator(item.evidence ?? item.detail, item.statement), item.evidence ?? item.detail)],
        status: 'extracted',
        note: '',
      })),
    concepts: pick(reply.concepts).filter(item => item && item.name).map(item => ({ name: String(item.name).trim(), definition: String(item.definition ?? '') })),
    entities: pick(reply.entities)
      .filter(item => item && item.name)
      .map(item => ({
        name: String(item.name).trim(),
        type: String(item.type ?? '其他'),
        description: String(item.description ?? ''),
        aliases: Array.isArray(item.aliases) ? item.aliases.map(String) : [],
        sources: [factSource],
      })),
    relations: pick(reply.relations)
      .filter(item => item && item.from && item.to)
      .map(item => ({
        id: uid('rel'),
        from: String(item.from),
        relation: String(item.relation ?? '相关'),
        to: String(item.to),
        evidence: String(item.evidence ?? ''),
        sources: [factSource],
      })),
    events: pick(reply.events)
      .filter(item => item && item.description)
      .map(item => ({
        id: uid('evt'),
        description: String(item.description),
        date: String(item.date ?? ''),
        participants: Array.isArray(item.participants) ? item.participants.map(String) : [],
        sources: [factSource],
      })),
    questions: pick(reply.questions)
      .filter(item => item && item.question)
      .map(item => ({
        id: uid('q'),
        question: String(item.question),
        reason: String(item.reason ?? ''),
        status: 'open',
        sources: [factSource],
      })),
  }
  return output
}

function mergeExtraction(knowledge, file, results) {
  knowledge.entities = knowledge.entities ?? []
  knowledge.facts = knowledge.facts ?? []
  knowledge.relations = knowledge.relations ?? []
  knowledge.events = knowledge.events ?? []
  knowledge.questions = knowledge.questions ?? []
  knowledge.conflicts = knowledge.conflicts ?? []
  knowledge.concepts = knowledge.concepts ?? []

  const entityIndex = new Map()
  for (const entity of knowledge.entities) {
    for (const key of [entity.name, ...(entity.aliases ?? [])]) {
      const normalized = normalize(key)
      if (normalized) entityIndex.set(normalized, entity)
    }
  }
  for (const result of results) {
    for (const entity of result.entities ?? []) {
      const key = normalize(entity.name)
      const existing = key ? entityIndex.get(key) : null
      if (existing) {
        existing.aliases = Array.from(new Set([...(existing.aliases ?? []), entity.name])).filter(alias => alias !== existing.name)
        if ((entity.description ?? '').length > (existing.description ?? '').length) existing.description = entity.description
        existing.sources = mergeSources(existing.sources, entity.sources)
        for (const alias of existing.aliases) entityIndex.set(normalize(alias), existing)
      } else {
        const created = { ...entity, id: uid('e') }
        knowledge.entities.push(created)
        if (key) entityIndex.set(key, created)
      }
    }
    for (const fact of result.facts ?? []) {
      const duplicate = knowledge.facts.find(existing => similarity(existing.statement, fact.statement) > 0.9)
      if (duplicate) {
        duplicate.sources = mergeSources(duplicate.sources, fact.sources)
        duplicate.confidence = Math.max(duplicate.confidence ?? 0, fact.confidence ?? 0)
        duplicate.entityRefs = mergeRefs(duplicate.entityRefs, fact.entityRefs)
        continue
      }
      knowledge.facts.push({ ...fact, id: uid('f'), topic: guessTopic(fact.statement, knowledge.entities) })
    }
    for (const concept of result.concepts ?? []) {
      const duplicate = knowledge.concepts.find(existing => normalize(existing.name) === normalize(concept.name))
      if (duplicate) {
        if ((concept.definition ?? '').length > (duplicate.definition ?? '').length) duplicate.definition = concept.definition
      } else {
        knowledge.concepts.push({ id: uid('c'), ...concept })
      }
    }
    knowledge.relations.push(...(result.relations ?? []))
    knowledge.events.push(...(result.events ?? []))
    knowledge.questions.push(...(result.questions ?? []))
  }
  return knowledge
}

function guessTopic(statement, entities) {
  const text = String(statement ?? '')
  let best = ''
  let bestLength = 0
  for (const entity of entities) {
    if (entity.name && text.includes(entity.name) && entity.name.length > bestLength) {
      best = entity.name
      bestLength = entity.name.length
    }
  }
  return best || '综合主题'
}

// ---------------------------------------------------------------------------
// Wiki normalization / fallback

export function normalizePages(pages, space, { maxPages = 16, taken = new Set(), allowedFactIds = null } = {}) {
  if (!Array.isArray(pages)) return []
  const output = []
  const used = new Set(taken)
  for (const page of pages) {
    if (!page || typeof page.markdown !== 'string' || !page.markdown.trim()) continue
    const title = String(page.title ?? '知识页面').trim().slice(0, 80) || '知识页面'
    let slug = slugify(page.slug ?? title, `page-${output.length + 1}`)
    let suffix = 1
    while (used.has(slug)) {
      suffix += 1
      slug = `${slugify(page.slug ?? title, 'page')}-${suffix}`
    }
    used.add(slug)
    const markdown = /^#\s/.test(page.markdown.trim()) ? page.markdown.trim() : `# ${title}\n\n${page.markdown.trim()}`
    const related = Array.isArray(page.related) ? page.related.map(String).filter(item => item && item !== slug) : []
    const factIds = Array.isArray(page.factIds)
      ? Array.from(new Set(page.factIds.map(String).filter(id => !allowedFactIds || allowedFactIds.has(id))))
      : []
    output.push({
      slug,
      title,
      summary: String(page.summary ?? '').slice(0, 300),
      related,
      markdown,
      sources: Array.isArray(page.sources) ? page.sources.filter(source => source && source.fileName).map(source => ({ fileId: String(source.fileId ?? ''), fileName: String(source.fileName), locatorLabel: String(source.locatorLabel ?? '') })) : [],
      factIds,
      updatedAt: nowIso(),
    })
    if (output.length >= maxPages) break
  }
  return output
}

function statusScore(fact) {
  if (fact?.status === 'verified') return 2
  if (fact?.status === 'partially_verified') return 1
  return 0
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

/**
 * Interleave facts across their source files: one fact from each file per round.
 * Keeps a large standard from starving the smaller policy documents, both when
 * batching for organization and when choosing facts to verify.
 */
export function interleaveBySource(facts, compare) {
  const groups = new Map()
  for (const fact of facts ?? []) {
    if (!fact?.id) continue
    const key = fact.sources?.[0]?.fileName ?? '（无来源）'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(fact)
  }
  const queues = [...groups.values()].map(group => (compare ? group.slice().sort(compare) : group))
  const total = queues.reduce((sum, queue) => sum + queue.length, 0)
  const ordered = []
  for (let round = 0; ordered.length < total; round += 1) {
    let advanced = false
    for (const queue of queues) {
      if (round < queue.length) {
        ordered.push(queue[round])
        advanced = true
      }
    }
    if (!advanced) break
  }
  return ordered
}

function sourceOf(fact) {
  return fact?.sources?.[0]?.fileName ?? '（无来源）'
}

/**
 * Split verified facts into organizer batches.
 *
 * Facts are interleaved across source files first, then chunked by both a fact
 * count and a character budget. Without this, `slice(0, limit)` handed the
 * organizer only the first files it happened to extract.
 */
export function planBatches(facts, cfg) {
  const list = Array.isArray(facts) ? facts.filter(fact => fact && fact.id) : []
  if (list.length === 0) return []
  const limit = clampNumber(cfg?.organizeFactLimit, 1, 400, 200)
  const charBudget = clampNumber(cfg?.organizeCharBudget, 1000, 200000, 24000)
  const maxBatches = clampNumber(cfg?.maxOrganizeBatches, 1, 10, 3)
  const ordered = interleaveBySource(list, (left, right) => statusScore(right) - statusScore(left))

  const batches = []
  let current = { facts: [], chars: 0, topics: new Set() }
  const seal = () => {
    if (current.facts.length === 0) return
    batches.push({ facts: current.facts, topics: [...current.topics] })
    current = { facts: [], chars: 0, topics: new Set() }
  }
  const weight = fact => String(fact.statement ?? '').length + 80
  for (const fact of ordered) {
    if (batches.length >= maxBatches) break
    const size = weight(fact)
    if (current.facts.length > 0 && (current.facts.length >= limit || current.chars + size > charBudget)) seal()
    if (batches.length >= maxBatches) break
    current.facts.push(fact)
    current.chars += size
    current.topics.add(sourceOf(fact))
  }
  seal()
  return batches
}

/** The organizer payload for one batch. */
export function organizeContext(knowledge, space, batch, { batchIndex, batchCount, existingPages, usableCount }) {
  const factIds = new Set(batch.facts.map(fact => fact.id))
  const entityIds = new Set()
  for (const fact of batch.facts) for (const entityId of fact.entityIds ?? []) entityIds.add(entityId)
  const entities = (knowledge.entities ?? [])
    .filter(entity => entityIds.has(entity.id))
    .slice(0, 40)
    .map(entity => ({ name: entity.name, type: entity.type ?? '', description: entity.description ?? '', aliases: (entity.aliases ?? []).slice(0, 6) }))
  const relations = (knowledge.relations ?? [])
    .filter(relation => entityIds.has(relation.fromId) || entityIds.has(relation.toId))
    .slice(0, 40)
    .map(relation => ({ from: relation.from, relation: relation.relation, to: relation.to, evidence: relation.evidence ?? '' }))
  const conflicts = (knowledge.conflicts ?? [])
    .filter(conflict => (conflict.factIds ?? []).some(id => factIds.has(id)))
    .slice(0, 10)
    .map(conflict => ({ reason: conflict.reason, resolved: Boolean(conflict.resolved) }))
  const questions = (knowledge.questions ?? [])
    .filter(question => (question.entityIds ?? []).some(id => entityIds.has(id)))
    .slice(0, 20)
    .map(question => ({ question: question.question, reason: question.reason ?? '', status: question.status }))
  return {
    space: { name: space?.name ?? '资料空间', description: space?.description ?? '' },
    batch: {
      index: batchIndex + 1,
      count: batchCount,
      sources: batch.topics,
      existingPages: batchIndex > 0 ? existingPages.slice(0, 16) : [],
    },
    facts: batch.facts.map(fact => ({
      id: fact.id,
      statement: fact.statement,
      note: fact.note ?? '',
      sources: (fact.sources ?? []).map(source => `${source.fileName} · ${source.locatorLabel}`),
    })),
    entities,
    relations,
    conflicts,
    questions,
    totals: {
      allFacts: knowledge.facts.length,
      usableFacts: usableCount,
      batchFacts: batch.facts.length,
      unverified: knowledge.facts.length - usableCount,
    },
  }
}

/** Per-file coverage: which material actually made it into a page. */
export function computeCoverage(knowledge, usable, pages, batches) {
  const coveredIds = new Set()
  for (const page of pages) for (const factId of page.factIds ?? []) coveredIds.add(factId)

  const files = new Map()
  const entryOf = fileName => {
    if (!files.has(fileName)) files.set(fileName, { fileName, facts: 0, verified: 0, inPages: 0, pages: 0 })
    return files.get(fileName)
  }
  for (const fact of knowledge.facts ?? []) {
    const entry = entryOf(fact.sources?.[0]?.fileName ?? '（无来源）')
    entry.facts += 1
    if (fact.status === 'verified' || fact.status === 'partially_verified') {
      entry.verified += 1
      if (coveredIds.has(fact.id)) entry.inPages += 1
    }
  }
  for (const page of pages) {
    for (const fileName of new Set((page.sources ?? []).map(source => source.fileName).filter(Boolean))) {
      if (files.has(fileName)) files.get(fileName).pages += 1
    }
  }
  const list = [...files.values()].sort((left, right) => right.verified - left.verified)
  return {
    usableFacts: usable.length,
    includedFacts: usable.filter(fact => coveredIds.has(fact.id)).length,
    unverifiedFacts: (knowledge.facts ?? []).length - usable.length,
    files: list,
    zeroPageFiles: list.filter(item => item.verified > 0 && item.inPages === 0).map(item => item.fileName),
    batches: batches.length,
    organizedFacts: batches.reduce((sum, batch) => sum + batch.facts.length, 0),
  }
}

/** The index is generated deterministically so counts never disagree with the data. */
export function buildIndex({ space, knowledge, pages, coverage, overviews }) {
  const name = space?.name ?? '资料空间'
  const lines = [`# ${name} · 知识索引`, '']
  if (space?.description) lines.push(space.description, '')
  if (overviews.length > 0) lines.push(overviews.join('\n\n'), '')

  lines.push('## 知识页面', '')
  for (const page of pages) lines.push(`- [${page.title}](pages/${page.slug}.md)${page.summary ? ` — ${page.summary}` : ''}`)

  lines.push('', '## 覆盖度', '')
  lines.push(`- 已核验事实：${coverage.usableFacts} 条；进入页面的：${coverage.includedFacts} 条；未核验：${coverage.unverifiedFacts} 条`)
  lines.push(`- 组织批次：${coverage.batches} 批，共 ${coverage.organizedFacts} 条事实参与组织`)
  const rows = coverage.files.filter(item => item.facts > 0)
  if (rows.length > 0) {
    lines.push('', '| 资料 | 已核验事实 | 进入页面 | 覆盖 |', '| --- | --- | --- | --- |')
    for (const row of rows) {
      const ratio = row.verified > 0 ? `${Math.round((row.inPages / row.verified) * 100)}%` : '未核验'
      lines.push(`| ${row.fileName} | ${row.verified} | ${row.inPages} | ${ratio} |`)
    }
  }
  if (coverage.zeroPageFiles.length > 0) {
    lines.push('', `⚠ 尚未进入任何页面的资料：${coverage.zeroPageFiles.join('、')}。可调大 organizeCharBudget 或 maxOrganizeBatches 后重新加工。`)
  }
  const unverifiedOnly = coverage.files.filter(item => item.facts > 0 && item.verified === 0).map(item => item.fileName)
  if (unverifiedOnly.length > 0) {
    lines.push('', `⚠ 尚未核验任何事实的资料：${unverifiedOnly.join('、')}。再次「开始加工」会继续核验。`)
  }

  const conflicts = (knowledge.conflicts ?? []).filter(conflict => !conflict.resolved)
  if (conflicts.length > 0) {
    lines.push('', `## 信息冲突（${conflicts.length}）`, '')
    for (const conflict of conflicts.slice(0, 10)) lines.push(`- ${conflict.reason}`)
  }

  const questions = (knowledge.questions ?? []).filter(question => question.status === 'open' || question.status === 'investigating')
  if (questions.length > 0) {
    lines.push('', `## 待核实问题（${questions.length}）`, '')
    for (const question of questions.slice(0, 30)) {
      const source = question.sources?.[0]
      lines.push(`- ${question.question}${source ? `（${source.fileName} · ${source.locatorLabel}）` : ''}`)
    }
    if (questions.length > 30) lines.push('', `另有 ${questions.length - 30} 个问题未在此列出，可在「研究」中检索或按实体查看。`)
  }

  if (coverage.unverifiedFacts > 0) {
    lines.push('', '## 说明', '', `另有 ${coverage.unverifiedFacts} 条未经核验的内容，未作为已确认事实纳入页面。`)
  }
  return lines.join('\n')
}

function fallbackWiki(space, knowledge, facts) {
  const name = space?.name ?? '资料空间'
  const citation = fact =>
    (fact.sources ?? [])
      .map(source => `（${source.fileName} · ${source.locatorLabel}）`)
      .filter((value, index, list) => list.indexOf(value) === index)
      .join('')
  const groups = new Map()
  for (const fact of facts) {
    const topic = fact.topic && fact.topic !== '综合主题' ? fact.topic : '综合主题'
    if (!groups.has(topic)) groups.set(topic, [])
    groups.get(topic).push(fact)
  }
  const pages = []
  for (const [topic, topicFacts] of [...groups.entries()].slice(0, 10)) {
    const slug = slugify(topic, `topic-${pages.length + 1}`)
    if (pages.some(page => page.slug === slug)) continue
    const lines = [`# ${topic}`, '']
    for (const fact of topicFacts.slice(0, 40)) {
      lines.push(`- ${fact.corrected_statement || fact.statement}${citation(fact)}${fact.status === 'partially_verified' ? '（部分核验）' : ''}`)
    }
    if (knowledge.questions.length > 0) {
      lines.push('', '## 待核实问题', '')
      for (const question of knowledge.questions.slice(0, 5)) lines.push(`- ${question.question}`)
    }
    pages.push({
      slug,
      title: topic,
      summary: `${topicFacts.length} 条已核验要点`,
      related: [],
      markdown: lines.join('\n'),
      sources: topicFacts.flatMap(fact => fact.sources ?? []).slice(0, 20),
      updatedAt: nowIso(),
    })
  }
  if (pages.length === 0) {
    pages.push({
      slug: 'overview',
      title: '资料概览',
      summary: '资料空间中还没有通过核验的知识',
      related: [],
      markdown: `# 资料概览\n\n当前还没有通过核验的知识。请确认资料已解析、模型可用，并重新加工。`,
      sources: [],
      updatedAt: nowIso(),
    })
  }
  const indexLines = [`# ${name} · 知识索引`, '', space?.description || '', '', '## 知识页面', '']
  for (const page of pages) indexLines.push(`- [${page.title}](pages/${page.slug}.md) — ${page.summary}`)
  const unverified = knowledge.facts.length - facts.length
  indexLines.push('', '## 加工状态', '', `- 已核验事实：${facts.length} 条`, `- 未核验事实：${Math.max(0, unverified)} 条`, `- 实体：${knowledge.entities.length} 个`)
  if (knowledge.conflicts.length > 0) {
    indexLines.push('', '## 信息冲突', '')
    for (const conflict of knowledge.conflicts.slice(0, 10)) indexLines.push(`- ${conflict.reason}`)
  }
  return { pages, indexMarkdown: indexLines.join('\n') }
}

// ---------------------------------------------------------------------------
// Prompt templates

const EXTRACT_SYSTEM = `你是「知识提取器」。输入是一份资料中的一个片段及其出处，请把其中值得长期保留的知识结构化。

只输出一个 JSON 对象（不要 Markdown 代码块、不要解释），字段如下：
{
  "facts": [{"statement": "一条可独立核验的事实陈述", "detail": "必要的补充说明", "confidence": 0.0, "locator": "该事实在片段中的出处位置", "evidence": "支撑该事实的原文短句", "entities": ["该事实涉及的实体名称，取自下面 entities 中的 name"]}],
  "concepts": [{"name": "核心概念或术语", "definition": "定义"}],
  "entities": [{"name": "人物/机构/产品/地点/事件等实体名称", "type": "人物|机构|产品|地点|事件|其他", "description": "简介", "aliases": ["别名"]}],
  "relations": [{"from": "实体 A", "relation": "关系描述", "to": "实体 B", "evidence": "原文依据"}],
  "events": [{"description": "发生了什么", "date": "时间（如原文有）", "participants": ["参与实体"]}],
  "questions": [{"question": "值得进一步核实的问题", "reason": "为什么需要核实"}]
}

规则：
- 只提取原文明确支持的信息，不要补充常识、推测或外部知识。
- 数字、金额、日期、比例、版本号保留原文精度，写进 statement。
- 实体名称使用原文写法；同一片段内重复的条目合并。
- 每条事实只讲一件事，最多 20 条事实；没有对应内容时返回空数组。
- 事实的 entities 字段只填本条事实真正涉及的实体名，便于后续建立实体索引；无法确定时留空数组。
- 所有条目必须能由原文片段直接印证。`

const RESOLVE_SYSTEM = `你是「知识消歧器」。输入是同一资料空间中从多份资料提取的事实和实体。请找出重复事实、信息冲突，并统一实体名称。

只输出 JSON 对象：
{
  "duplicates": [{"keep": "保留的事实 id", "drop": ["可合并删除的事实 id"], "reason": "原因"}],
  "conflicts": [{"factIds": ["互相矛盾的事实 id"], "reason": "冲突的具体说明"}],
  "canonical_entities": [{"name": "规范名称", "aliases": ["别名"], "type": "类型"}]
}

规则：
- 只能依据给定的事实与实体判断，不要新增事实。
- 不是同一件事的陈述不要合并；数值、时间、口径不同的要作为冲突标出。
- 没有发现时返回空数组。`

const ANALYZE_SYSTEM = `你是「知识核验器」。输入是提取出的待核验事实及其在原始资料中的出处片段。请逐条回到原文核验。

只输出 JSON 对象：
{
  "results": [{"id": "事实 id", "status": "verified|partially_verified|unverified|conflict", "note": "核验结论与依据", "corrected_statement": "若原文表述更准确，给出修正后的陈述（可选）"}]
}

规则：
- results 必须覆盖输入 facts 中的每一个 id，不得遗漏。
- verified：原文明确支持该事实。
- partially_verified：原文只支持其中一部分，或措辞需要收窄；在 note 中说明。
- unverified：原文不足以支持，或出处找不到对应内容。
- conflict：原文与事实矛盾。
- 必须以提供的原文片段为准，不得凭常识判断。`

const ORGANIZE_SYSTEM = `你是「知识组织器」。输入是一个资料空间里已核验的知识（事实、实体、关系、冲突、待核实问题），以及本批次的范围（batch：第几批/共几批、本批涉及的资料、已存在的页面）。

只输出 JSON 对象：
{
  "overview": "本批知识的一段概览（80–150 字），说明这批资料讲什么、覆盖哪些主题",
  "pages": [{
    "slug": "英文或拼音短 slug（小写字母、数字、连字符）",
    "title": "页面标题",
    "summary": "一句话摘要",
    "related": ["相关页面 slug"],
    "markdown": "页面正文 Markdown（以 # 标题开头，按主题组织，重要结论后用（文件名 · 位置）标注出处）",
    "factIds": ["本页实际用到的事实 id"],
    "sources": [{"fileId": "来源文件 id", "fileName": "文件名", "locatorLabel": "位置"}]
  }]
}

规则：
- 只使用输入中的事实，不得编造；factIds 必须取自输入 facts 的 id，用于统计覆盖度。
- 页面围绕主题、实体或概念组织；本批输出 3–8 个页面，每个页面聚焦一个主题。
- 必须照顾到本批的每一份来源资料：制度/规范类资料若有独立主题，应为它单独建页，不要只产出标准条款页。
- 若 batch.existingPages 非空，避免与之重复；确实要补充同一主题时沿用已有标题，系统会合并。
- 相互矛盾的信息必须保留冲突并标明，不得强行统一。
- 未经核验的内容不得描述为已确认事实；可集中列在「待核实」部分。
- 每个关键结论后标注来源（文件名 · 位置）。`
