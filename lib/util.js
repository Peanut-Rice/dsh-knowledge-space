/** Small dependency-free helpers shared by the knowledge-space Host modules. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Short, filename-safe unique id. */
export function uid(prefix = 'id') {
  return `${prefix}-${randomUUID().slice(0, 8)}`
}

/** Current time as an ISO string. */
export function nowIso() {
  return new Date().toISOString()
}

/** Create a directory (and parents) if missing. */
export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true })
  return dir
}

/** Read and parse JSON; return `fallback` when the file is absent or unreadable. */
export async function readJson(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    return JSON.parse(text)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.name === 'SyntaxError')) return fallback
    throw error
  }
}

/** Read a UTF-8 text file, or `fallback` when it does not exist. */
export async function readTextFile(file, fallback = '') {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return fallback
    throw error
  }
}

/** Write JSON through a temporary file so readers never see a half-written file. */
export async function writeJson(file, value) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

/** Write a UTF-8 text file through a temporary file. */
export async function writeTextFile(file, text) {
  await ensureDir(dirname(file))
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, file)
}

/** Remove a file or directory tree, ignoring absence. */
export async function removePath(path) {
  await rm(path, { recursive: true, force: true })
}

/** Truncate text to `max` characters, appending a marker when cut. */
export function truncate(text, max) {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n…（内容已截断）`
}

/** Parse a JSON object/array out of an LLM reply, tolerating prose and code fences. */
export function extractJson(text) {
  if (typeof text !== 'string') return null
  const source = text.replace(/^\uFEFF/, '').trim()
  const direct = tryParse(source)
  if (direct !== null) return direct
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) {
    const parsed = tryParse(fenced[1].trim())
    if (parsed !== null) return parsed
  }
  for (const opener of ['{', '[']) {
    const start = source.indexOf(opener)
    if (start < 0) continue
    const candidate = balancedSlice(source, start, opener === '{' ? '}' : ']')
    if (candidate === null) continue
    const parsed = tryParse(candidate)
    if (parsed !== null) return parsed
  }
  return null
}

function tryParse(text) {
  for (const candidate of [text, text.replace(/,\s*([}\]])/g, '$1')]) {
    try {
      return JSON.parse(candidate)
    } catch {
      // try the next shape
    }
  }
  return null
}

function balancedSlice(source, start, closing) {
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
    if (char === source[start]) depth += 1
    else if (char === closing) {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  return null
}

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Decode the XML/HTML entities that can appear in OOXML text runs. */
export function decodeXml(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return match
        }
      }
      return match
    }
    return XML_ENTITIES[body] ?? match
  })
}

/** Strip every XML tag, leaving decoded text. */
export function stripTags(xml) {
  return decodeXml(String(xml ?? '').replace(/<[^>]*>/g, ''))
}

/** Normalized comparison key for an entity/concept name. */
export function normalizeKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** Words (Latin/digits) plus CJK bigrams, used for lexical retrieval. */
export function tokenize(text) {
  const value = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const word of value.match(/[a-z0-9][a-z0-9_+.#-]{1,}/g) ?? []) tokens.add(word)
  const cjk = value.replace(/[^\p{Script=Han}]/gu, '')
  for (let index = 0; index + 1 < cjk.length; index += 1) tokens.add(cjk.slice(index, index + 2))
  return tokens
}

/** Jaccard similarity of two token sets. */
export function similarity(left, right) {
  const a = left instanceof Set ? left : tokenize(left)
  const b = right instanceof Set ? right : tokenize(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / (a.size + b.size - shared)
}

/** Run `fn` over `items` with at most `limit` concurrent calls, preserving order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await fn(items[index], index)
    }
  }
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker())
  await Promise.all(workers)
  return results
}

/** Resolve after `ms` milliseconds. */
export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Human-readable byte size. */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** A filesystem- and URL-safe slug that keeps CJK characters. */
export function slugify(value, fallback = 'page') {
  const text = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|#%\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
  return text || fallback
}

/** Whether a space id has the shape this plugin generates (also a path-traversal guard). */
export function isSpaceId(value) {
  return typeof value === 'string' && /^sp-[a-z0-9-]{1,48}$/.test(value)
}

/** Abort-aware throw for cancelled work. */
export function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const error = new Error('操作已取消')
    error.name = 'AbortError'
    throw error
  }
}
