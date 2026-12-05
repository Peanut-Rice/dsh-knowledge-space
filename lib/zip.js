/** Minimal ZIP reader for OOXML packages (docx/xlsx/pptx), built on node:zlib only. */
import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/**
 * Read every entry of a ZIP archive into memory.
 * @param {Buffer} buffer - the archive bytes.
 * @returns {Map<string, Buffer>} entry name to uncompressed bytes.
 */
export function readZip(buffer) {
  const entries = new Map()
  const eocd = findEndOfCentralDirectory(buffer)
  if (eocd < 0) throw new Error('不是有效的 ZIP/OOXML 文件（未找到中央目录）')
  const total = buffer.readUInt16LE(eocd + 10)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  let offset = centralOffset
  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    const data = readLocalEntry(buffer, localOffset, method, compressedSize)
    if (data) entries.set(name, data)
  }
  return entries
}

function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 0xffff - 22)
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  return -1
}

function readLocalEntry(buffer, localOffset, method, centralCompressedSize) {
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) return null
  const nameLength = buffer.readUInt16LE(localOffset + 26)
  const extraLength = buffer.readUInt16LE(localOffset + 28)
  const start = localOffset + 30 + nameLength + extraLength
  const compressed = buffer.subarray(start, start + centralCompressedSize)
  if (method === 0) return Buffer.from(compressed)
  if (method === 8) {
    try {
      return inflateRawSync(compressed)
    } catch {
      return null
    }
  }
  return null
}

/** Read a ZIP entry as UTF-8 text, or an empty string when absent. */
export function zipText(entries, name) {
  const value = entries.get(name)
  return value ? value.toString('utf8') : ''
}

/** Whether a ZIP entry exists. */
export function zipHas(entries, name) {
  return entries.has(name)
}
