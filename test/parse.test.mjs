import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { basicPdfText, parseFile } from '../lib/parse.js'
import { makeZip } from './zip-fixture.mjs'

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ks-parse-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('parses plain text and markdown into paragraph locators', async () => {
  await withTempDir(async dir => {
    const txt = join(dir, 'note.txt')
    await writeFile(txt, '第一段内容。\n\n第二段内容。\n', 'utf8')
    const parsed = await parseFile({ filePath: txt, name: 'note.txt' })
    assert.equal(parsed.parser, 'text')
    assert.equal(parsed.locators.length, 2)
    assert.equal(parsed.locators[0].text, '第一段内容。')
    assert.equal(parsed.locators[1].label, '段落 2')

    const md = join(dir, 'note.md')
    await writeFile(md, '# 标题\n\n正文段落。\n', 'utf8')
    const markdown = await parseFile({ filePath: md, name: 'note.md' })
    assert.equal(markdown.parser, 'markdown')
    assert.ok(markdown.locators.some(locator => locator.text.includes('正文段落')))
  })
})

test('parses DOCX paragraphs with decoded entities and tabs', async () => {
  await withTempDir(async dir => {
    const file = join(dir, 'sample.docx')
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>第一段 &amp; 内容</w:t></w:r></w:p>
<w:p><w:r><w:t>第二段</w:t></w:r><w:r><w:tab/><w:t>制表</w:t></w:r></w:p>
</w:body></w:document>`
    await writeFile(file, makeZip([{ name: 'word/document.xml', data: documentXml }]))
    const parsed = await parseFile({ filePath: file, name: 'sample.docx' })
    assert.equal(parsed.parser, 'docx')
    assert.equal(parsed.locators.length, 2)
    assert.equal(parsed.locators[0].text, '第一段 & 内容')
    assert.ok(parsed.locators[1].text.includes('制表'))
  })
})

test('parses XLSX shared strings and numeric cells per row', async () => {
  await withTempDir(async dir => {
    const file = join(dir, 'book.xlsx')
    const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
    const shared = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>苹果</t></si><si><t>销量</t></si></sst>`
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>`
    await writeFile(file, makeZip([
      { name: 'xl/workbook.xml', data: workbook },
      { name: 'xl/_rels/workbook.xml.rels', data: rels },
      { name: 'xl/sharedStrings.xml', data: shared },
      { name: 'xl/worksheets/sheet1.xml', data: sheet },
    ]))
    const parsed = await parseFile({ filePath: file, name: 'book.xlsx' })
    assert.equal(parsed.parser, 'xlsx')
    assert.equal(parsed.locators.length, 2)
    assert.ok(parsed.locators[0].text.includes('A1=苹果'))
    assert.ok(parsed.locators[1].text.includes('B2=42'))
    assert.ok(parsed.locators[1].label.includes('销售'))
  })
})

test('parses PPTX slide text in slide order', async () => {
  await withTempDir(async dir => {
    const file = join(dir, 'deck.pptx')
    const slide = text => `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    await writeFile(file, makeZip([
      { name: 'ppt/slides/slide1.xml', data: slide('第一页标题') },
      { name: 'ppt/slides/slide2.xml', data: slide('第二页要点') },
    ]))
    const parsed = await parseFile({ filePath: file, name: 'deck.pptx' })
    assert.equal(parsed.parser, 'pptx')
    assert.equal(parsed.locators.length, 2)
    assert.equal(parsed.locators[0].label, '第 1 张幻灯片')
    assert.equal(parsed.locators[1].text, '第二页要点')
  })
})

test('extracts literal text from an uncompressed PDF content stream', () => {
  const content = 'BT /F1 12 Tf 72 720 Td (Hello world) Tj ET'
  const pdf = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog >> endobj
2 0 obj << /Length ${content.length} >> stream
${content}
endstream endobj
trailer << /Root 1 0 R >>
%%EOF`, 'latin1')
  const text = basicPdfText(pdf)
  assert.ok(text.includes('Hello world'), text)
})

test('rejects unsupported extensions with a helpful message', async () => {
  await withTempDir(async dir => {
    const file = join(dir, 'legacy.doc')
    await writeFile(file, 'not really a doc')
    await assert.rejects(() => parseFile({ filePath: file, name: 'legacy.doc' }), /暂不支持/)
  })
})
