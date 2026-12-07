/**
 * Cross-space search for the personal workbench.
 *
 * The index is deliberately coarse: one entry per file (name + the first
 * characters of its parsed text) and one per Wiki page, scored by IDF. A hit
 * is refined into locators by re-reading only the candidate files' parsed
 * JSON, so resident memory follows the file count rather than the whole
 * corpus text (a full paragraph-level index costs ~35x the text size).
 *
 * Each space's index is invalidated by {@link createStore.revision}, the same
 * stamps research retrieval already uses, so uploads, edits and Wiki rebuilds
 * refresh it without a restart.
 */
import { tokenize } from './util.js'

/** Characters of parsed text kept per file for the coarse index. */
const HEAD_CHARS = 2000
/** Wiki pages keep their title, summary and this much of the body. */
const WIKI_CHARS = 4000
/** Candidates refined per space before the global cut. */
const FILE_CANDIDATES = 6
const WIKI_CANDIDATES = 3
/** Locators returned per matched file. */
const LOCATORS_PER_FILE = 2

export function createSearch({ store }) {
  /** spaceId -> { revision, files: [], wiki: [] } */
  const indexes = new Map()

  function sameRevision(left, right) {
    return left.files === right.files && left.knowledge === right.knowledge && left.wiki === right.wiki
  }

  async function readParsedFile(spaceId, file) {
    try {
      return await store.readParsed(spaceId, file.id)
    } catch {
      return null
    }
  }

  /** Build (or reuse) one space's coarse index. */
  async function indexOf(space) {
    const revision = await store.revision(space.id)
    const cached = indexes.get(space.id)
    if (cached && sameRevision(cached.revision, revision)) return cached

    const files = await store.listFiles(space.id)
    const entries = []
    for (const file of files) {
      if (file.status !== 'parsed') continue
      const parsed = await readParsedFile(space.id, file)
      if (!parsed) continue
      const head = String(parsed.text ?? '').slice(0, HEAD_CHARS)
      entries.push({
        kind: 'file',
        file,
        head,
        tokens: tokenize(`${file.name}\n${head}`),
        titleTokens: tokenize(file.name),
      })
    }

    const wikiMeta = await store.readWikiMeta(space.id).catch(() => ({ pages: [] }))
    const pages = []
    for (const page of wikiMeta.pages ?? []) {
      let markdown = ''
      try {
        markdown = (await store.readWikiPage(space.id, page.slug)).markdown
      } catch {
        continue
      }
      const head = `${page.title ?? ''}\n${page.summary ?? ''}\n${markdown}`.slice(0, WIKI_CHARS)
      pages.push({ kind: 'wiki', slug: page.slug, title: page.title ?? page.slug, head, tokens: tokenize(head) })
    }

    const entry = {
      revision,
      files: entries,
      wiki: pages,
      unindexed: files.filter(file => file.status !== 'parsed').length,
    }
    indexes.set(space.id, entry)
    return entry
  }

  function snippetOf(text, tokens) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (!clean) return ''
    const lower = clean.toLowerCase()
    let at = -1
    for (const token of tokens) {
      const index = lower.indexOf(token)
      if (index >= 0 && (at < 0 || index < at)) at = index
    }
    if (at < 0) return clean.slice(0, 140)
    const start = Math.max(0, at - 36)
    const end = Math.min(clean.length, at + 110)
    return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`
  }

  /**
   * Search every space and return ranked hits with a snippet and the locator
   * that opened them.
   * @param {string} query - User query; shorter than two characters returns nothing.
   * @param {{limit?: number}} options - Maximum hits.
   * @returns {Promise<{query: string, results: Array<object>, unindexed: Array<object>, tookMs: number}>}
   */
  async function search(query, { limit = 20 } = {}) {
    const started = Date.now()
    const term = String(query ?? '').trim()
    const result = { query: term, results: [], unindexed: [], tookMs: 0 }
    if (term.length < 2) {
      result.tookMs = Date.now() - started
      return result
    }

    const spaces = await store.listSpaces()
    const indexes = []
    for (const space of spaces) {
      try {
        indexes.push({ space, index: await indexOf(space) })
      } catch {
        // A space that cannot be read (deleted mid-search) contributes nothing.
      }
    }

    const tokens = [...tokenize(term)]
    if (tokens.length === 0) {
      result.tookMs = Date.now() - started
      return result
    }

    // Document frequency over every indexed document, so "制度" or "管理" does
    // not outweigh terms that actually separate the hits.
    const documents = indexes.flatMap(({ index }) => [...index.files, ...index.wiki])
    const total = Math.max(1, documents.length)
    const frequency = new Map()
    for (const document of documents) {
      for (const token of document.tokens) frequency.set(token, (frequency.get(token) ?? 0) + 1)
    }
    const idf = token => Math.log(1 + total / (frequency.get(token) ?? 1))

    const score = (document, weight) => {
      let value = 0
      for (const token of tokens) if (document.tokens.has(token)) value += idf(token) * weight
      if (document.titleTokens) for (const token of tokens) if (document.titleTokens.has(token)) value += idf(token)
      return value
    }

    const matches = []
    const unindexed = []
    for (const { space, index } of indexes) {
      if (index.unindexed > 0) unindexed.push({ spaceId: space.id, spaceName: space.name, count: index.unindexed })
      const phrase = index.files.some(document => document.head.includes(term)) ? 4 : 0
      const files = index.files
        .map(document => ({ document, value: score(document, 1) }))
        .filter(item => item.value > 0)
        .sort((left, right) => right.value - left.value)
        .slice(0, FILE_CANDIDATES)
      const pages = index.wiki
        .map(document => ({ document, value: score(document, 1.2) }))
        .filter(item => item.value > 0)
        .sort((left, right) => right.value - left.value)
        .slice(0, WIKI_CANDIDATES)
      if (phrase > 0 && files[0]) files[0].value += phrase
      for (const item of files) matches.push({ kind: 'file', space, document: item.document, value: item.value })
      for (const item of pages) matches.push({ kind: 'wiki', space, document: item.document, value: item.value })
    }

    matches.sort((left, right) => right.value - left.value)
    const shortlist = matches.slice(0, Math.max(limit, 12))

    const results = []
    for (const match of shortlist) {
      if (results.length >= limit) break
      if (match.kind === 'wiki') {
        results.push({
          kind: 'wiki',
          spaceId: match.space.id,
          spaceName: match.space.name,
          slug: match.document.slug,
          title: match.document.title,
          snippet: snippetOf(match.document.head, tokens),
          score: Math.round(match.value * 100) / 100,
        })
        continue
      }
      const file = match.document.file
      const parsed = await readParsedFile(match.space.id, file)
      const locators = parsed?.locators ?? []
      const ranked = locators
        .map(locator => ({ locator, value: countHits(locator.text, tokens) }))
        .filter(item => item.value > 0)
        .sort((left, right) => right.value - left.value)
        .slice(0, LOCATORS_PER_FILE)
      if (ranked.length === 0) {
        results.push({
          kind: 'file',
          spaceId: match.space.id,
          spaceName: match.space.name,
          fileId: file.id,
          fileName: file.name,
          ext: file.ext,
          size: file.size,
          label: '',
          snippet: snippetOf(match.document.head, tokens),
          score: Math.round(match.value * 100) / 100,
        })
        continue
      }
      for (const item of ranked) {
        if (results.length >= limit) break
        results.push({
          kind: 'file',
          spaceId: match.space.id,
          spaceName: match.space.name,
          fileId: file.id,
          fileName: file.name,
          ext: file.ext,
          size: file.size,
          label: item.locator.label ?? '',
          snippet: snippetOf(item.locator.text, tokens),
          score: Math.round(match.value * 100) / 100,
        })
      }
    }

    result.results = results
    result.unindexed = unindexed
    result.tookMs = Date.now() - started
    return result
  }

  /** Drop cached indexes so the next search rebuilds them. */
  function invalidate(spaceId) {
    if (spaceId) indexes.delete(spaceId)
    else indexes.clear()
  }

  return { search, invalidate }
}

/** Number of query tokens present in one passage. */
function countHits(text, tokens) {
  const set = tokenize(text)
  let hits = 0
  for (const token of tokens) if (set.has(token)) hits += 1
  return hits
}
