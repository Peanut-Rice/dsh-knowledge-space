/**
 * Durable storage for knowledge spaces.
 *
 * Everything lives in one directory (`dataDir`) outside the plugin package:
 * spaces.json is the index, each space owns an isolated folder with original
 * files, parsed locators, extracted knowledge, the wiki, research sessions and
 * results. Writes are serialized per space and go through temporary files.
 */
import { readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ensureDir,
  isSpaceId,
  nowIso,
  readJson,
  readTextFile,
  removePath,
  uid,
  writeJson,
  writeTextFile,
} from './util.js'

const ROOT_VERSION = 1
const SPACE_VERSION = 1

/** Create the store facade over one data directory. */
export function createStore(rootDir) {
  const lockTails = new Map()

  function withLock(key, fn) {
    const previous = lockTails.get(key) ?? Promise.resolve()
    const next = previous.then(fn, fn)
    const tail = next.then(() => undefined, () => undefined)
    lockTails.set(key, tail)
    tail.finally(() => {
      if (lockTails.get(key) === tail) lockTails.delete(key)
    })
    return next
  }

  const rootLock = key => withLock(`root:${key}`, () => key())
  const spaceDir = id => join(rootDir, 'spaces', id)
  const indexPath = () => join(rootDir, 'spaces.json')
  const metaPath = id => join(spaceDir(id), 'meta.json')
  const filesPath = id => join(spaceDir(id), 'files.json')
  const knowledgePath = id => join(spaceDir(id), 'knowledge.json')
  const tasksPath = id => join(spaceDir(id), 'tasks.json')
  const wikiDir = id => join(spaceDir(id), 'wiki')
  const wikiMetaPath = id => join(wikiDir(id), 'meta.json')
  const sessionsPath = id => join(spaceDir(id), 'sessions.json')
  const resultsPath = id => join(spaceDir(id), 'results.json')

  function assertSpaceId(id) {
    if (!isSpaceId(id)) throw new Error('无效的资料空间 ID')
  }

  async function readRoot() {
    const value = await readJson(indexPath(), null)
    if (!value || !Array.isArray(value.spaces)) return { version: ROOT_VERSION, spaces: [] }
    return value
  }

  async function writeRoot(root) {
    await writeJson(indexPath(), { version: ROOT_VERSION, spaces: root.spaces })
  }

  /**
   * Create the data directory and the space index.
   * @returns {Promise<void>}
   */
  async function init() {
    await ensureDir(rootDir)
    await ensureDir(join(rootDir, 'spaces'))
    const root = await readRoot()
    if (!Array.isArray(root.spaces)) await writeRoot({ spaces: [] })
  }

  // ------------------------------------------------------------------ spaces

  /** List space metadata plus light statistics. */
  async function listSpaces() {
    const root = await readRoot()
    const summaries = []
    for (const meta of root.spaces) {
      try {
        summaries.push(await spaceSummary(meta))
      } catch {
        summaries.push({ ...meta, fileCount: 0, parsedCount: 0, wikiPageCount: 0, sessionCount: 0, resultCount: 0, task: null })
      }
    }
    summaries.sort((left, right) => String(right.lastOpenedAt ?? right.updatedAt).localeCompare(String(left.lastOpenedAt ?? left.updatedAt)))
    return summaries
  }

  /** Load one space's metadata. */
  async function getSpace(id) {
    assertSpaceId(id)
    return readJson(metaPath(id), null)
  }

  /** Create a space and return its metadata. */
  async function createSpace({ name, description = '' }) {
    const cleanName = String(name ?? '').trim()
    if (!cleanName) throw new Error('资料空间名称不能为空')
    if (cleanName.length > 80) throw new Error('资料空间名称不能超过 80 个字符')
    const createdAt = nowIso()
    const meta = {
      id: uid('sp'),
      name: cleanName,
      description: String(description ?? '').trim(),
      createdAt,
      updatedAt: createdAt,
      lastOpenedAt: createdAt,
    }
    await ensureDir(spaceDir(meta.id))
    await writeJson(metaPath(meta.id), { version: SPACE_VERSION, ...meta })
    await writeJson(filesPath(meta.id), { files: [] })
    await withLock('root', async () => {
      const root = await readRoot()
      root.spaces = [meta, ...root.spaces]
      await writeRoot(root)
    })
    return meta
  }

  /** Rename or re-describe a space. */
  async function updateSpace(id, patch) {
    assertSpaceId(id)
    return withLock(`space:${id}`, async () => {
      const current = await readJson(metaPath(id), null)
      if (!current) throw new Error('资料空间不存在')
      const next = { ...current }
      if (patch.name !== undefined) {
        const cleanName = String(patch.name ?? '').trim()
        if (!cleanName) throw new Error('资料空间名称不能为空')
        if (cleanName.length > 80) throw new Error('资料空间名称不能超过 80 个字符')
        next.name = cleanName
      }
      if (patch.description !== undefined) next.description = String(patch.description ?? '').trim()
      next.updatedAt = nowIso()
      await writeJson(metaPath(id), next)
      await withLock('root', async () => {
        const root = await readRoot()
        root.spaces = root.spaces.map(meta => (meta.id === id ? { ...meta, name: next.name, description: next.description, updatedAt: next.updatedAt } : meta))
        await writeRoot(root)
      })
      return next
    })
  }

  /** Mark a space as recently opened (throttled: polling must not rewrite the index every few seconds). */
  async function touchSpace(id) {
    assertSpaceId(id)
    const meta = await readJson(metaPath(id), null)
    if (!meta) return
    const previous = Date.parse(meta.lastOpenedAt ?? '')
    if (Number.isFinite(previous) && Date.now() - previous < 60000) return
    const now = nowIso()
    const next = { ...meta, lastOpenedAt: now }
    await writeJson(metaPath(id), next)
    await withLock('root', async () => {
      const root = await readRoot()
      root.spaces = root.spaces.map(item => (item.id === id ? { ...item, lastOpenedAt: now } : item))
      await writeRoot(root)
    })
  }

  /** Delete a space and every byte it owns. */
  async function deleteSpace(id) {
    assertSpaceId(id)
    await removePath(spaceDir(id))
    await withLock('root', async () => {
      const root = await readRoot()
      root.spaces = root.spaces.filter(meta => meta.id !== id)
      await writeRoot(root)
    })
  }

  async function spaceSummary(meta) {
    const files = (await readJson(filesPath(meta.id), { files: [] })).files ?? []
    const wikiMeta = await readJson(wikiMetaPath(meta.id), { pages: [] })
    const sessions = await readJson(sessionsPath(meta.id), { sessions: [] })
    const results = await readJson(resultsPath(meta.id), { results: [] })
    const tasks = await readJson(tasksPath(meta.id), { tasks: [] })
    return {
      ...meta,
      fileCount: files.length,
      parsedCount: files.filter(file => file.status === 'parsed').length,
      wikiPageCount: Array.isArray(wikiMeta.pages) ? wikiMeta.pages.length : 0,
      sessionCount: Array.isArray(sessions.sessions) ? sessions.sessions.length : 0,
      resultCount: Array.isArray(results.results) ? results.results.length : 0,
      task: latestTaskOf(tasks),
    }
  }

  /** One space's full detail used by the UI. */
  async function getSpaceDetail(id) {
    assertSpaceId(id)
    const meta = await readJson(metaPath(id), null)
    if (!meta) throw new Error('资料空间不存在')
    const files = (await readJson(filesPath(id), { files: [] })).files ?? []
    const wikiMeta = await readJson(wikiMetaPath(id), { updatedAt: null, pages: [], history: [] })
    const indexMarkdown = await readTextFile(join(wikiDir(id), 'index.md'), '')
    const sessions = await readJson(sessionsPath(id), { sessions: [] })
    const results = await readJson(resultsPath(id), { results: [] })
    const tasks = await readJson(tasksPath(id), { tasks: [] })
    const knowledge = await readKnowledge(id)
    return {
      space: meta,
      files,
      wiki: {
        updatedAt: wikiMeta.updatedAt ?? null,
        indexMarkdown,
        pages: Array.isArray(wikiMeta.pages) ? wikiMeta.pages : [],
        history: Array.isArray(wikiMeta.history) ? wikiMeta.history.slice(-10) : [],
      },
      sessions: Array.isArray(sessions.sessions) ? sessions.sessions : [],
      results: Array.isArray(results.results) ? results.results : [],
      task: latestTaskOf(tasks),
      knowledge: {
        factCount: knowledge.facts.length,
        entityCount: knowledge.entities.length,
        verifiedCount: knowledge.facts.filter(fact => fact.status === 'verified').length,
        partialCount: knowledge.facts.filter(fact => fact.status === 'partially_verified').length,
        pendingCount: knowledge.facts.filter(fact => fact.status === 'extracted' || fact.status === 'unverified').length,
        conflictCount: knowledge.conflicts.filter(conflict => !conflict.resolved).length,
        questionCount: knowledge.questions.filter(question => question.status !== 'resolved').length,
        updatedAt: knowledge.updatedAt ?? null,
      },
    }
  }

  // ------------------------------------------------------------------- files

  async function listFiles(id) {
    return (await readJson(filesPath(id), { files: [] })).files ?? []
  }

  async function writeFiles(id, files) {
    await writeJson(filesPath(id), { files })
  }

  /** Persist an uploaded original and register it as `pending`. */
  async function addFile(id, { name, bytes }) {
    assertSpaceId(id)
    const meta = await readJson(metaPath(id), null)
    if (!meta) throw new Error('资料空间不存在')
    const extension = (/\.([a-zA-Z0-9]+)$/.exec(name)?.[1] ?? '').toLowerCase()
    const file = {
      id: uid('file'),
      name: String(name || '未命名文件').slice(0, 200),
      ext: extension,
      size: bytes.length,
      savedName: '',
      status: 'pending',
      error: null,
      parsedAt: null,
      locatorCount: 0,
      chars: 0,
      createdAt: nowIso(),
    }
    file.savedName = `${file.id}.${extension}`
    const originalPath = join(spaceDir(id), 'originals', file.savedName)
    await ensureDir(join(spaceDir(id), 'originals'))
    await writeFileBytes(originalPath, bytes)
    await withLock(`space:${id}`, async () => {
      const files = await listFiles(id)
      files.push(file)
      await writeFiles(id, files)
      const current = await readJson(metaPath(id), meta)
      await writeJson(metaPath(id), { ...current, updatedAt: nowIso() })
    })
    return file
  }

  /** Update one file entry. */
  async function updateFile(id, fileId, patch) {
    return withLock(`space:${id}`, async () => {
      const files = await listFiles(id)
      let updated = null
      const next = files.map(file => {
        if (file.id !== fileId) return file
        updated = { ...file, ...patch }
        return updated
      })
      if (!updated) throw new Error('文件不存在')
      await writeFiles(id, next)
      return updated
    })
  }

  /** Remove a file, its original and its parsed record. */
  async function deleteFile(id, fileId) {
    return withLock(`space:${id}`, async () => {
      const files = await listFiles(id)
      const file = files.find(item => item.id === fileId)
      if (!file) throw new Error('文件不存在')
      await writeFiles(id, files.filter(item => item.id !== fileId))
      await removePath(join(spaceDir(id), 'originals', file.savedName))
      await removePath(join(spaceDir(id), 'parsed', `${fileId}.json`))
      return file
    })
  }

  function originalPathOf(id, file) {
    return join(spaceDir(id), 'originals', file.savedName)
  }

  async function saveParsed(id, fileId, parsed) {
    assertSpaceId(id)
    await writeJson(join(spaceDir(id), 'parsed', `${fileId}.json`), parsed)
  }

  async function readParsed(id, fileId) {
    assertSpaceId(id)
    return readJson(join(spaceDir(id), 'parsed', `${fileId}.json`), null)
  }

  // --------------------------------------------------------------- knowledge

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

  async function readKnowledge(id) {
    assertSpaceId(id)
    const value = await readJson(knowledgePath(id), null)
    return value && typeof value === 'object' ? { ...emptyKnowledge(), ...value } : emptyKnowledge()
  }

  async function writeKnowledge(id, knowledge) {
    await writeJson(knowledgePath(id), { ...knowledge, updatedAt: nowIso() })
  }

  /**
   * Read-modify-write knowledge under a per-space lock.
   * Two research sessions answering at the same time both append questions;
   * without the lock the second write would silently drop the first one's.
   * The mutator may return `null` to skip the write.
   */
  async function updateKnowledge(id, mutate) {
    assertSpaceId(id)
    return withLock(`knowledge:${id}`, async () => {
      const current = await readKnowledge(id)
      const next = await mutate(current)
      if (next === null || next === undefined) return current
      await writeKnowledge(id, next)
      return next
    })
  }

  // ------------------------------------------------------------------- tasks

  function latestTaskOf(tasks) {
    const list = Array.isArray(tasks?.tasks) ? tasks.tasks : []
    return list.length > 0 ? list[list.length - 1] : null
  }

  async function listTasks(id) {
    return (await readJson(tasksPath(id), { tasks: [] })).tasks ?? []
  }

  async function saveTask(id, task) {
    return withLock(`task:${id}`, async () => {
      const tasks = await listTasks(id)
      const index = tasks.findIndex(item => item.id === task.id)
      if (index >= 0) tasks[index] = task
      else tasks.push(task)
      await writeJson(tasksPath(id), { tasks: tasks.slice(-20) })
      return task
    })
  }

  async function latestTask(id) {
    const tasks = await listTasks(id)
    return latestTaskOf({ tasks })
  }

  /** Mark every task left running by a previous process as interrupted, and re-queue half-parsed files. */
  async function recoverTasks() {
    const root = await readRoot()
    const recovered = []
    for (const meta of root.spaces) {
      const tasks = await listTasks(meta.id)
      let changed = false
      const next = tasks.map(task => {
        if (task.status !== 'running' && task.status !== 'queued') return task
        changed = true
        recovered.push({ spaceId: meta.id, taskId: task.id })
        return { ...task, status: 'interrupted', stage: task.stage ?? '已中断', message: '插件重启时上次加工尚未完成，可点击「继续加工」恢复', finishedAt: nowIso() }
      })
      if (changed) await writeJson(tasksPath(meta.id), { tasks: next })

      const files = await listFiles(meta.id)
      let filesChanged = false
      const nextFiles = files.map(file => {
        if (file.status !== 'parsing') return file
        filesChanged = true
        return { ...file, status: 'pending', error: '上次解析被中断，可重新解析或继续加工' }
      })
      if (filesChanged) await writeFiles(meta.id, nextFiles)
    }
    return recovered
  }

  // -------------------------------------------------------------------- wiki

  async function readWikiMeta(id) {
    return readJson(wikiMetaPath(id), { updatedAt: null, pages: [], history: [] })
  }

  async function readWikiPage(id, slug) {
    const safe = String(slug ?? '')
    if (!/^[\p{L}\p{N}_-]{1,120}$/u.test(safe)) throw new Error('无效的知识页面 ID')
    const markdown = await readTextFile(join(wikiDir(id), 'pages', `${safe}.md`), null)
    if (markdown === null) throw new Error('知识页面不存在')
    const meta = await readWikiMeta(id)
    const page = (meta.pages ?? []).find(item => item.slug === safe) ?? { slug: safe, title: safe }
    return { ...page, markdown }
  }

  async function updateWikiPage(id, slug, markdown) {
    const safe = String(slug ?? '')
    if (!/^[\p{L}\p{N}_-]{1,120}$/u.test(safe)) throw new Error('无效的知识页面 ID')
    return withLock(`wiki:${id}`, async () => {
      const meta = await readWikiMeta(id)
      const now = nowIso()
      const pages = (meta.pages ?? []).map(page => (page.slug === safe ? { ...page, updatedAt: now } : page))
      await writeTextFile(join(wikiDir(id), 'pages', `${safe}.md`), markdown)
      await writeJson(wikiMetaPath(id), { ...meta, pages, updatedAt: now })
      return { slug: safe, markdown, updatedAt: now }
    })
  }

  async function writeWiki(id, { pages, indexMarkdown }) {
    return withLock(`wiki:${id}`, async () => {
      const wikiRoot = wikiDir(id)
      const previous = await readJson(wikiMetaPath(id), null)
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      if (previous && Array.isArray(previous.pages) && previous.pages.length > 0) {
        const snapshotDir = join(wikiRoot, 'versions', stamp)
        await ensureDir(join(snapshotDir, 'pages'))
        await writeJson(join(snapshotDir, 'meta.json'), previous)
        const previousIndex = await readTextFile(join(wikiRoot, 'index.md'), '')
        if (previousIndex) await writeTextFile(join(snapshotDir, 'index.md'), previousIndex)
        for (const page of previous.pages) {
          const text = await readTextFile(join(wikiRoot, 'pages', `${page.slug}.md`), null)
          if (text !== null) await writeTextFile(join(snapshotDir, 'pages', `${page.slug}.md`), text)
        }
        await pruneVersions(wikiRoot)
      }
      await ensureDir(join(wikiRoot, 'pages'))
      const existing = new Set()
      for (const page of pages) {
        existing.add(page.slug)
        await writeTextFile(join(wikiRoot, 'pages', `${page.slug}.md`), page.markdown)
      }
      const previousPages = Array.isArray(previous?.pages) ? previous.pages : []
      for (const page of previousPages) {
        if (!existing.has(page.slug)) await removePath(join(wikiRoot, 'pages', `${page.slug}.md`))
      }
      if (indexMarkdown !== undefined) await writeTextFile(join(wikiRoot, 'index.md'), indexMarkdown)
      const now = nowIso()
      const history = [...(Array.isArray(previous?.history) ? previous.history : []), { at: now, pages: pages.map(page => page.title) }].slice(-20)
      const meta = {
        updatedAt: now,
        pages: pages.map(page => ({ ...page, updatedAt: page.updatedAt ?? now })),
        history,
      }
      await writeJson(wikiMetaPath(id), meta)
      return meta
    })
  }

  async function pruneVersions(wikiRoot) {
    const versionsDir = join(wikiRoot, 'versions')
    let names
    try {
      names = await readdir(versionsDir)
    } catch {
      return
    }
    const sorted = names.sort()
    for (const name of sorted.slice(0, Math.max(0, sorted.length - 10))) {
      await removePath(join(versionsDir, name))
    }
  }

  // ---------------------------------------------------------------- sessions

  async function listSessions(id) {
    return (await readJson(sessionsPath(id), { sessions: [] })).sessions ?? []
  }

  async function writeSessions(id, sessions) {
    await writeJson(sessionsPath(id), { sessions })
  }

  async function createSession(id, title) {
    const now = nowIso()
    const session = { id: uid('sess'), title: String(title ?? '').trim() || '新研究会话', createdAt: now, updatedAt: now, messageCount: 0 }
    await withLock(`sessions:${id}`, async () => {
      const sessions = await listSessions(id)
      sessions.unshift(session)
      await writeSessions(id, sessions)
    })
    await writeJson(join(spaceDir(id), 'sessions', `${session.id}.json`), { ...session, messages: [] })
    return session
  }

  async function readSession(id, sessionId) {
    if (!/^sess-[a-z0-9-]{1,48}$/.test(String(sessionId))) throw new Error('无效的会话 ID')
    return readJson(join(spaceDir(id), 'sessions', `${sessionId}.json`), null)
  }

  async function writeSession(id, session) {
    await writeJson(join(spaceDir(id), 'sessions', `${session.id}.json`), session)
    await withLock(`sessions:${id}`, async () => {
      const sessions = await listSessions(id)
      const next = sessions.map(item =>
        item.id === session.id
          ? { ...item, title: session.title, updatedAt: session.updatedAt, messageCount: Array.isArray(session.messages) ? session.messages.length : 0 }
          : item,
      )
      await writeSessions(id, next)
    })
  }

  async function updateSession(id, sessionId, patch) {
    const session = await readSession(id, sessionId)
    if (!session) throw new Error('研究会话不存在')
    const next = { ...session }
    if (patch.title !== undefined) next.title = String(patch.title ?? '').trim().slice(0, 120) || next.title
    next.updatedAt = nowIso()
    await writeSession(id, next)
    return next
  }

  async function deleteSession(id, sessionId) {
    if (!/^sess-[a-z0-9-]{1,48}$/.test(String(sessionId))) throw new Error('无效的会话 ID')
    await removePath(join(spaceDir(id), 'sessions', `${sessionId}.json`))
    await withLock(`sessions:${id}`, async () => {
      const sessions = await listSessions(id)
      await writeSessions(id, sessions.filter(item => item.id !== sessionId))
    })
  }

  // ----------------------------------------------------------------- results

  async function listResults(id) {
    return (await readJson(resultsPath(id), { results: [] })).results ?? []
  }

  async function writeResults(id, results) {
    await writeJson(resultsPath(id), { results })
  }

  async function createResult(id, { title, content, sessionId = null, kind = 'note' }) {
    const now = nowIso()
    const result = {
      id: uid('res'),
      title: String(title ?? '').trim().slice(0, 160) || '未命名成果',
      kind,
      sessionId,
      createdAt: now,
      updatedAt: now,
      content: String(content ?? ''),
    }
    await withLock(`results:${id}`, async () => {
      const results = await listResults(id)
      results.unshift({ ...result, content: undefined })
      await writeResults(id, results)
    })
    await writeJson(join(spaceDir(id), 'results', `${result.id}.json`), result)
    return result
  }

  async function readResult(id, resultId) {
    if (!/^res-[a-z0-9-]{1,48}$/.test(String(resultId))) throw new Error('无效的成果 ID')
    return readJson(join(spaceDir(id), 'results', `${resultId}.json`), null)
  }

  async function updateResult(id, resultId, patch) {
    const result = await readResult(id, resultId)
    if (!result) throw new Error('成果不存在')
    const next = { ...result }
    if (patch.title !== undefined) next.title = String(patch.title ?? '').trim().slice(0, 160) || next.title
    if (patch.content !== undefined) next.content = String(patch.content ?? '')
    next.updatedAt = nowIso()
    await writeJson(join(spaceDir(id), 'results', `${resultId}.json`), next)
    await withLock(`results:${id}`, async () => {
      const results = await listResults(id)
      await writeResults(
        id,
        results.map(item => (item.id === resultId ? { ...item, title: next.title, updatedAt: next.updatedAt } : item)),
      )
    })
    return next
  }

  async function deleteResult(id, resultId) {
    if (!/^res-[a-z0-9-]{1,48}$/.test(String(resultId))) throw new Error('无效的成果 ID')
    await removePath(join(spaceDir(id), 'results', `${resultId}.json`))
    await withLock(`results:${id}`, async () => {
      const results = await listResults(id)
      await writeResults(id, results.filter(item => item.id !== resultId))
    })
  }

  // ------------------------------------------------------------------ export

  /**
   * Cheap change stamps for the three data files research retrieval caches.
   * @returns file/knowledge/wiki stamps; a missing file reads as `0`.
   */
  async function revision(id) {
    assertSpaceId(id)
    const stamp = async path => {
      try {
        const info = await stat(path)
        return `${info.mtimeMs}:${info.size}`
      } catch {
        return '0'
      }
    }
    return {
      files: await stamp(filesPath(id)),
      knowledge: await stamp(knowledgePath(id)),
      wiki: await stamp(wikiMetaPath(id)),
    }
  }

  async function diskUsage(id) {
    let bytes = 0
    try {
      const info = await stat(spaceDir(id))
      if (info.isDirectory()) bytes = info.size
    } catch {
      // absent
    }
    return bytes
  }

  return {
    rootDir,
    init,
    listSpaces,
    getSpace,
    createSpace,
    updateSpace,
    touchSpace,
    deleteSpace,
    getSpaceDetail,
    addFile,
    updateFile,
    deleteFile,
    listFiles,
    originalPathOf,
    saveParsed,
    readParsed,
    readKnowledge,
    writeKnowledge,
    updateKnowledge,
    saveTask,
    latestTask,
    listTasks,
    recoverTasks,
    readWikiMeta,
    readWikiPage,
    updateWikiPage,
    writeWiki,
    listSessions,
    createSession,
    readSession,
    writeSession,
    updateSession,
    deleteSession,
    listResults,
    createResult,
    readResult,
    updateResult,
    deleteResult,
    revision,
    diskUsage,
  }
}

async function writeFileBytes(path, bytes) {
  await ensureDir(dirname(path))
  await writeFile(path, bytes)
}
