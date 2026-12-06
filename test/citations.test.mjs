import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveLocatorIndex } from '../lib/api.js'

// The Client half is a browser module: capture its factory and build it with a
// minimal React stub so the citation parser can be exercised in Node.
let captured
globalThis.window = {
  __ModuleLoader__: {
    load(options) { captured = options },
  },
}
await import('../client.js')

const React = {
  createElement: () => null,
  useState: value => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useMemo: factory => factory(),
  useRef: () => ({ current: null }),
  useCallback: factory => factory,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}
const client = captured.factory(name => (name === 'react' ? React : {}))
const { splitInlineCitations, parseCitationLabels, classifyMarkdownLink } = client.__test

const files = [
  { id: 'f1', name: '中国光大银行数据政策V2.0.docx' },
  { id: 'f2', name: '中国光大银行数据安全管理办法V8.0.docx' },
  { id: 'f3', name: '中国光大银行数据质量管理办法V1.1-20140730.docx' },
]

function citationsOf(text) {
  return splitInlineCitations(text, files).filter(part => part.cite)
}

test('parses a full-name citation and keeps the text lossless', () => {
  const text = '政策规定（中国光大银行数据政策V2.0.docx · 段落 40、段落 41）如下。'
  const parts = splitInlineCitations(text, files)
  const cites = parts.filter(part => part.cite)
  assert.equal(cites.length, 1)
  assert.equal(cites[0].file.id, 'f1')
  assert.deepEqual(cites[0].labels, ['段落 40', '段落 41'])
  assert.equal(cites[0].text, '中国光大银行数据政策V2.0.docx · 段落 40、段落 41')
  assert.equal(parts.map(part => part.text).join(''), text)
})

test('matches shortened file names and version-less spellings', () => {
  const short = citationsOf('（数据安全管理办法V8.0 · 段落 64）')
  assert.equal(short.length, 1)
  assert.equal(short[0].file.id, 'f2')
  assert.deepEqual(short[0].labels, ['段落 64'])

  const versionless = citationsOf('（数据质量管理办法 · 段落 48 及文件名）')
  assert.equal(versionless.length, 1)
  assert.equal(versionless[0].file.id, 'f3')
  assert.deepEqual(versionless[0].labels, ['段落 48'])
})

test('parses table cells without parentheses and maps 封面 to the first paragraph', () => {
  const cites = citationsOf('| 文件定位 | 封面 | 中国光大银行数据政策V2.0.docx · 封面、段落 40 |')
  assert.equal(cites.length, 1)
  assert.equal(cites[0].file.id, 'f1')
  assert.deepEqual(cites[0].labels, ['段落 1', '段落 40'])
})

test('parses several citations inside one parenthetical', () => {
  const text = '（中国光大银行数据安全管理办法V8.0.docx · 段落 55；原文如此表述；中国光大银行数据质量管理办法V1.1-20140730.docx · 段落 96）'
  const cites = citationsOf(text)
  assert.equal(cites.length, 2)
  assert.deepEqual(cites.map(part => part.file.id), ['f2', 'f3'])
  assert.deepEqual(cites.map(part => part.labels), [['段落 55'], ['段落 96']])
})

test('leaves unrelated middle dots and non-citation parentheses alone', () => {
  assert.equal(citationsOf('A · B 只是分隔符').length, 0)
  assert.equal(citationsOf('（2024 年 · 第 3 页）').length, 0)
  assert.equal(citationsOf('段落 40、段落 41 提到过').length, 0)
})

test('stops the citation before a trailing note after a comma', () => {
  const text = '（中国光大银行数据政策V2.0.docx · 段落 55，原文如此表述）'
  const cite = citationsOf(text)[0]
  assert.equal(cite.text, '中国光大银行数据政策V2.0.docx · 段落 55')
  assert.deepEqual(cite.labels, ['段落 55'])
})

test('parses locator shorthand and cover labels', () => {
  assert.deepEqual(parseCitationLabels('封面、段落 40、41'), ['段落 1', '段落 40', '段落 41'])
  assert.deepEqual(parseCitationLabels('第 3 段'), ['段落 3'])
  assert.deepEqual(parseCitationLabels('第 3 页'), ['第 3 页'])
  assert.deepEqual(parseCitationLabels('第 2 张幻灯片'), ['第 2 张幻灯片'])
  assert.deepEqual(parseCitationLabels('幻灯片 2'), ['第 2 张幻灯片'])
  assert.deepEqual(parseCitationLabels('工作表「Sheet1」第 3 行'), ['工作表「Sheet1」第 3 行'])
  assert.deepEqual(parseCitationLabels('工作表行 3'), ['工作表行 3'])
  assert.deepEqual(parseCitationLabels('工作表行 12、幻灯片 3'), ['工作表行 12', '第 3 张幻灯片'])
  assert.deepEqual(parseCitationLabels('原文如此表述'), [])
})

test('parse and split accept 第 N 段 and slide/sheet labels', () => {
  const para = citationsOf('（中国光大银行数据政策V2.0.docx · 第 3 段）')[0]
  assert.deepEqual(para.labels, ['段落 3'])
  const slide = citationsOf('（中国光大银行数据政策V2.0.docx · 第 2 张幻灯片）')[0]
  assert.deepEqual(slide.labels, ['第 2 张幻灯片'])
  const sheet = citationsOf('（中国光大银行数据政策V2.0.docx · 工作表「Sheet1」第 3 行）')[0]
  assert.deepEqual(sheet.labels, ['工作表「Sheet1」第 3 行'])
})

test('an ambiguous shortened name stays plain; a versioned one still resolves', () => {
  const versioned = [
    { id: 'v1', name: '中国光大银行数据政策V1.0.docx' },
    { id: 'v2', name: '中国光大银行数据政策V2.0.docx' },
  ]
  assert.equal(splitInlineCitations('（数据政策 · 段落 40）', versioned).filter(part => part.cite).length, 0)
  const ambiguous = splitInlineCitations('（数据政策 · 段落 40）', versioned)
  const flagged = ambiguous.find(part => part.ambiguous)
  assert.ok(flagged)
  assert.deepEqual(flagged.labels, ['段落 40'])
  assert.equal(ambiguous.map(part => part.text).join(''), '（数据政策 · 段落 40）')
  const resolved = splitInlineCitations('（数据政策V2.0.docx · 段落 40）', versioned).filter(part => part.cite)
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].file.id, 'v2')
  const full = splitInlineCitations('（中国光大银行数据政策V1.0.docx · 段落 40）', versioned).filter(part => part.cite)
  assert.equal(full.length, 1)
  assert.equal(full[0].file.id, 'v1')
})

test('markdown links only keep safe schemes and handled relative links', () => {
  assert.equal(classifyMarkdownLink('https://example.com/a', false).kind, 'external')
  assert.equal(classifyMarkdownLink('mailto:a@b.c', false).kind, 'external')
  assert.equal(classifyMarkdownLink('//cdn.example.com/a', false).kind, 'external')
  assert.equal(classifyMarkdownLink('#section', false).kind, 'anchor')
  assert.equal(classifyMarkdownLink('javascript:alert(1)', false).kind, 'text')
  assert.equal(classifyMarkdownLink('JavaScript:alert(1)', false).kind, 'text')
  assert.equal(classifyMarkdownLink('java\nscript:alert(1)', false).kind, 'text')
  assert.equal(classifyMarkdownLink('data:text/html,<script>', false).kind, 'text')
  assert.equal(classifyMarkdownLink('file:///C:/secret', false).kind, 'text')
  assert.equal(classifyMarkdownLink('ftp://example.com/a', false).kind, 'text')
  assert.equal(classifyMarkdownLink('./pages/a.md', false).kind, 'text')
  assert.equal(classifyMarkdownLink('./pages/a.md', true).kind, 'wiki')
  assert.equal(classifyMarkdownLink('/absolute/path', true).kind, 'wiki')
  assert.equal(classifyMarkdownLink('', false).kind, 'text')
})

test('resolveLocatorIndex is tolerant of spacing and labels with notes', () => {
  const locators = [{ label: '段落 1' }, { label: '段落 40' }, { label: '段落 41' }, { label: '第 3 页' }]
  assert.equal(resolveLocatorIndex(locators, '段落 41'), 2)
  assert.equal(resolveLocatorIndex(locators, '段落41'), 2)
  assert.equal(resolveLocatorIndex(locators, '第 41 段'), 2)
  assert.equal(resolveLocatorIndex(locators, '段落 40 及文件名'), 1)
  assert.equal(resolveLocatorIndex(locators, '第3页'), 3)
  assert.equal(resolveLocatorIndex(locators, '封面'), 0)
  assert.equal(resolveLocatorIndex(locators, '不存在'), -1)
  assert.equal(resolveLocatorIndex(locators, ''), -1)
  const media = [{ label: '第 2 张幻灯片' }, { label: '工作表「Sheet1」第 3 行' }]
  assert.equal(resolveLocatorIndex(media, '第 2 张幻灯片'), 0)
  assert.equal(resolveLocatorIndex(media, '幻灯片 2'), 0)
  assert.equal(resolveLocatorIndex(media, '工作表「Sheet1」第 3 行'), 1)
  assert.equal(resolveLocatorIndex(media, '工作表行 3'), 1)
})
