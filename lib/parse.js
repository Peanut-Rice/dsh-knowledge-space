/**
 * File parsing for the knowledge-space plugin.
 *
 * TXT/Markdown are read directly; DOCX/XLSX/PPTX go through a dependency-free
 * ZIP reader plus OOXML text extraction; PDF prefers the `pdftotext` binary
 * (configured or bundled with the installed shell) and falls back to a compact
 * FlateDecode text extractor. Every parser returns locators — page, paragraph,
 * sheet row or slide — so knowledge always keeps a source position.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { promisify } from 'node:util'
import { decodeXml, formatBytes } from './util.js'
import { readZip, zipText } from './zip.js'

const execFileAsync = promisify(execFile)

export const SUPPORTED_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'markdown']
export const EXTENSION_LABELS = {
  pdf: 'PDF',
  docx: 'Word',
  xlsx: 'Excel',
  pptx: 'PowerPoint',
  txt: '文本',
  md: 'Markdown',
  markdown: 'Markdown',
}

/** Lower-case extension without the dot. */
export function extensionOf(name) {
  const match = /\.([a-zA-Z0-9]+)$/.exec(String(name ?? ''))
  return match ? match[1].toLowerCase() : ''
}

/** Whether the plugin can parse this file name. */
export function isSupportedFile(name) {
  return SUPPORTED_EXTENSIONS.includes(extensionOf(name))
}

/**
 * Parse one file into locators.
 * @param {object} input
 * @param {string} input.filePath absolute path of the stored original.
 * @param {string} input.name original file name.
 * @param {object} [input.config] plugin configuration (`pdftotextPath` respected).
 * @param {AbortSignal} [input.signal] cancellation.
 * @returns {Promise<{locators: Array<object>, text: string, parser: string, warnings: string[], bytes: number}>}
 */
export async function parseFile({ filePath, name, config, signal }) {
  if (signal?.aborted) throw abortError()
  const extension = extensionOf(name)
  const buffer = await readFile(filePath)
  if (signal?.aborted) throw abortError()
  const base = { bytes: buffer.length, name, extension }
  let result
  switch (extension) {
    case 'txt':
    case 'md':
    case 'markdown':
      result = parsePlainText(buffer, extension)
      break
    case 'docx':
      result = parseDocx(buffer)
      break
    case 'xlsx':
      result = parseXlsx(buffer)
      break
    case 'pptx':
      result = parsePptx(buffer)
      break
    case 'pdf':
      result = await parsePdf(buffer, filePath, config, signal)
      break
    default:
      throw new Error(`暂不支持的文件格式 .${extension || '未知'}，请上传 PDF / Word(.docx) / Excel(.xlsx) / PowerPoint(.pptx) / TXT / Markdown`)
  }
  if (signal?.aborted) throw abortError()
  const locators = result.locators.filter(locator => String(locator.text ?? '').trim().length > 0)
  const text = locators.map(locator => locator.text.trim()).join('\n\n')
  if (!text.trim()) {
    throw new Error('未能从该文件中提取到文本内容' + (extension === 'pdf' ? '（可能是扫描版 PDF，请先进行 OCR）' : ''))
  }
  return {
    ...base,
    locators,
    text,
    parser: result.parser,
    warnings: result.warnings ?? [],
    stats: {
      locatorCount: locators.length,
      chars: text.length,
      bytesLabel: formatBytes(buffer.length),
    },
  }
}

function abortError() {
  const error = new Error('解析已取消')
  error.name = 'AbortError'
  return error
}

function paragraphLocators(text, maxChars = 3500) {
  const normalized = String(text).replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim()
  if (!normalized) return []
  const parts = normalized.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean)
  const locators = []
  let paragraphIndex = 0
  for (const part of parts) {
    if (part.length <= maxChars) {
      paragraphIndex += 1
      locators.push({ kind: 'paragraph', index: paragraphIndex, label: `段落 ${paragraphIndex}`, text: part })
      continue
    }
    for (let start = 0; start < part.length; start += maxChars) {
      paragraphIndex += 1
      locators.push({
        kind: 'paragraph',
        index: paragraphIndex,
        label: `段落 ${paragraphIndex}`,
        text: part.slice(start, start + maxChars),
      })
    }
  }
  return locators
}

function parsePlainText(buffer, extension) {
  let text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) {
    const gb = new TextDecoder('gb18030', { fatal: false }).decode(buffer)
    if (!gb.includes('\uFFFD')) text = gb
  }
  return {
    parser: extension === 'txt' ? 'text' : 'markdown',
    locators: paragraphLocators(text),
    warnings: [],
  }
}

function decodeRunXml(xml) {
  const withBreaks = String(xml)
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<w:cr\b[^>]*\/>/g, '\n')
  const runs = [...withBreaks.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(match => decodeXml(match[1]))
  return runs.join('')
}

function parseDocx(buffer) {
  const entries = readZip(buffer)
  const documentXml = zipText(entries, 'word/document.xml')
  if (!documentXml) throw new Error('Word 文件缺少 word/document.xml，可能已损坏')
  const warnings = []
  const locators = []
  let index = 0
  for (const match of documentXml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    const text = decodeRunXml(match[1]).replace(/\u00a0/g, ' ').trim()
    if (!text) continue
    index += 1
    locators.push({ kind: 'paragraph', index, label: `段落 ${index}`, text })
  }
  if (locators.length === 0) warnings.push('Word 文档中没有可提取的正文段落')
  return { parser: 'docx', locators, warnings }
}

function xmlAttributes(source) {
  const attributes = {}
  for (const match of String(source).matchAll(/([a-zA-Z][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]] = decodeXml(match[2])
  }
  return attributes
}

function parseXlsx(buffer) {
  const entries = readZip(buffer)
  const workbook = zipText(entries, 'xl/workbook.xml')
  if (!workbook) throw new Error('Excel 文件缺少 xl/workbook.xml，可能已损坏')
  const warnings = []
  const sharedStringsXml = zipText(entries, 'xl/sharedStrings.xml')
  const sharedStrings = [...sharedStringsXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(match =>
    [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(inner => decodeXml(inner[1])).join(''),
  )
  const relationshipsXml = zipText(entries, 'xl/_rels/workbook.xml.rels')
  const relationships = new Map()
  for (const match of relationshipsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attributes = xmlAttributes(match[1])
    if (attributes.Id && attributes.Target) relationships.set(attributes.Id, attributes.Target)
  }
  const sheets = []
  for (const match of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attributes = xmlAttributes(match[1])
    if (attributes.name) sheets.push({ name: attributes.name, relId: attributes['r:id'] })
  }
  const locators = []
  const maxRowsPerSheet = 5000
  for (const sheet of sheets) {
    let target = relationships.get(sheet.relId)
    if (!target) continue
    target = target.replace(/^\/?xl\//, '').replace(/^\/+/, '')
    const sheetXml = zipText(entries, `xl/${target}`)
    if (!sheetXml) {
      warnings.push(`工作表「${sheet.name}」没有找到对应 XML`)
      continue
    }
    let rowCount = 0
    for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      rowCount += 1
      if (rowCount > maxRowsPerSheet) {
        warnings.push(`工作表「${sheet.name}」超过 ${maxRowsPerSheet} 行，后续行已省略`)
        break
      }
      const rowAttributes = xmlAttributes(rowMatch[1])
      const rowNumber = Number.parseInt(rowAttributes.r ?? String(rowCount), 10) || rowCount
      const cells = []
      for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attributes = xmlAttributes(cellMatch[1])
        const reference = attributes.r ?? ''
        let value = ''
        if (attributes.t === 's') {
          const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(cellMatch[2])
          if (valueMatch) {
            const index = Number.parseInt(decodeXml(valueMatch[1]), 10)
            value = sharedStrings[index] ?? ''
          }
        } else if (attributes.t === 'inlineStr') {
          value = [...cellMatch[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(match => decodeXml(match[1])).join('')
        } else {
          const valueMatch = /<v>([\s\S]*?)<\/v>/.exec(cellMatch[2])
          if (valueMatch) value = decodeXml(valueMatch[1])
        }
        value = value.replace(/\s+/g, ' ').trim()
        if (value) cells.push(reference ? `${reference}=${value}` : value)
      }
      if (cells.length === 0) continue
      locators.push({
        kind: 'sheet',
        sheet: sheet.name,
        row: rowNumber,
        index: locators.length + 1,
        label: `工作表「${sheet.name}」第 ${rowNumber} 行`,
        text: cells.join(' | '),
      })
    }
  }
  if (locators.length === 0) warnings.push('Excel 工作簿中没有可提取的单元格文本')
  return { parser: 'xlsx', locators, warnings }
}

function parsePptx(buffer) {
  const entries = readZip(buffer)
  const slides = [...entries.keys()]
    .map(name => ({ name, match: /^ppt\/slides\/slide(\d+)\.xml$/.exec(name) }))
    .filter(item => item.match)
    .sort((left, right) => Number(left.match[1]) - Number(right.match[1]))
  if (slides.length === 0) throw new Error('PowerPoint 文件缺少幻灯片内容，可能已损坏')
  const locators = []
  for (const [order, slide] of slides.entries()) {
    const xml = entries.get(slide.name).toString('utf8')
    const texts = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(match => decodeXml(match[1]).trim()).filter(Boolean)
    if (texts.length === 0) continue
    const slideNumber = Number(slide.match[1]) || order + 1
    locators.push({
      kind: 'slide',
      slide: slideNumber,
      index: order + 1,
      label: `第 ${slideNumber} 张幻灯片`,
      text: texts.join('\n'),
    })
  }
  return { parser: 'pptx', locators, warnings: [] }
}

let cachedPdftotext

async function resolvePdftotext(config) {
  const candidates = []
  if (config?.pdftotextPath) candidates.push(String(config.pdftotextPath))
  const profileDir = process.env.DSH_PROFILE_DIR
  if (profileDir) candidates.push(join(profileDir, 'node_modules', '@dsh-ops', 'bash-win32-x64', 'ucrt64', 'bin', 'pdftotext.exe'))
  const home = process.env.DSH_HOME
  if (home) {
    candidates.push(join(home, 'profiles', 'desktop', 'node_modules', '@dsh-ops', 'bash-win32-x64', 'ucrt64', 'bin', 'pdftotext.exe'))
  }
  candidates.push('pdftotext')
  if (cachedPdftotext) candidates.unshift(cachedPdftotext)
  for (const candidate of candidates) {
    try {
      const result = await execFileAsync(candidate, ['-v'], { timeout: 8000, windowsHide: true })
      if (String(result.stdout).toLowerCase().includes('pdftotext')) {
        cachedPdftotext = candidate
        return candidate
      }
    } catch (error) {
      // xpdf exits non-zero for `-v` but still prints the version on stdout.
      if (String(error?.stdout ?? '').toLowerCase().includes('pdftotext') || String(error?.stderr ?? '').toLowerCase().includes('pdftotext')) {
        cachedPdftotext = candidate
        return candidate
      }
    }
  }
  return null
}

async function parsePdf(buffer, filePath, config, signal) {
  const binary = await resolvePdftotext(config)
  if (binary) {
    try {
      const { stdout } = await execFileAsync(binary, ['-layout', '-enc', 'UTF-8', filePath, '-'], {
        timeout: 120000,
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
        signal,
      })
      const pages = String(stdout).split('\f')
      const locators = []
      pages.forEach((pageText, index) => {
        const text = pageText.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim()
        if (!text) return
        locators.push({ kind: 'page', page: index + 1, index: index + 1, label: `第 ${index + 1} 页`, text })
      })
      if (locators.length > 0) return { parser: 'pdf', locators, warnings: [] }
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw abortError()
      // fall through to the built-in extractor
    }
  }
  const warning = '未找到 pdftotext，已使用内置 PDF 文本提取（复杂字体或扫描件可能不完整）'
  const text = basicPdfText(buffer)
  const locators = paragraphLocators(text).map((locator, index) => ({
    ...locator,
    kind: 'page',
    page: index + 1,
    label: `全文片段 ${index + 1}`,
  }))
  return { parser: 'pdf-basic', locators, warnings: [warning] }
}

function decodePdfLiteral(source) {
  return source.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (match, code) => {
    if (code === 'n') return '\n'
    if (code === 'r') return '\r'
    if (code === 't') return '\t'
    if (code === 'b') return '\b'
    if (code === 'f') return '\f'
    if (code === '(') return '('
    if (code === ')') return ')'
    if (code === '\\') return '\\'
    return String.fromCharCode(Number.parseInt(code, 8))
  })
}

function decodePdfHex(source) {
  const cleaned = source.replace(/[^0-9a-fA-F]/g, '')
  const padded = cleaned.length % 2 === 0 ? cleaned : `${cleaned}0`
  const bytes = Buffer.from(padded, 'hex')
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2))
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  return bytes.toString('utf8')
}

function textFromContentStream(content) {
  let output = ''
  const pattern = /\((?:\\[\s\S]|[^\\()])*\)|<[0-9a-fA-F\s]+>|\bT[Jj]\b|\bT[dD]\b|\bT\*\b|\bET\b/g
  for (const match of content.matchAll(pattern)) {
    const token = match[0]
    if (token.startsWith('(')) {
      output += `${decodePdfLiteral(token.slice(1, -1))} `
    } else if (token.startsWith('<')) {
      output += `${decodePdfHex(token.slice(1, -1))} `
    } else if (token === 'Td' || token === 'TD' || token === 'T*' || token === 'ET') {
      output += '\n'
    }
  }
  return output.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function basicPdfText(buffer) {
  const latin = buffer.toString('latin1')
  const parts = []
  for (const match of latin.matchAll(/(\d+)\s+(\d+)\s+obj([\s\S]*?)endobj/g)) {
    const body = match[3]
    const streamAt = body.indexOf('stream')
    if (streamAt < 0) continue
    let start = streamAt + 6
    if (body[start] === '\r') start += 1
    if (body[start] === '\n') start += 1
    const end = body.indexOf('endstream', start)
    if (end < 0) continue
    const dictionary = body.slice(0, streamAt)
    let raw = Buffer.from(body.slice(start, end), 'latin1')
    if (/\/FlateDecode/.test(dictionary)) {
      try {
        raw = inflateSync(raw)
      } catch {
        continue
      }
    } else if (/\/Filter/.test(dictionary)) {
      continue
    }
    const content = raw.toString('latin1')
    if (!/\bBT\b/.test(content) || !/\bET\b/.test(content)) continue
    const text = textFromContentStream(content)
    if (text) parts.push(text)
  }
  return parts.join('\n\n')
}
