import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pickLocator, relocateLocator } from '../lib/pipeline.js'

const locators = [
  { label: '段落 1', text: '# 华源能源集团有限公司数据架构管理规范' },
  { label: '段落 2', text: '> **文档编号**: HY-DG-2026-010\n> **版本号**: V1.0\n> **生效日期**: 2026-06-01\n> **发布部门**: 集团数字化部' },
  { label: '段落 3', text: '数据架构是企业架构（EA）的核心组成部分。' },
]

test('pickLocator finds the paragraph that holds the evidence', () => {
  assert.equal(pickLocator(locators, '数据架构是企业架构（EA）的核心组成部分。', '').label, '段落 3')
  assert.equal(pickLocator(locators, '', '数据架构是企业架构（EA）的核心组成部分').label, '段落 3')
  // A paraphrased claim is not a citation anchor; verification falls back to the quote.
  assert.equal(pickLocator(locators, '', '数据架构是企业架构的核心组成部分'), null)
})

test('pickLocator matches through markdown punctuation', () => {
  // The extractor quotes "版本号: V1.0" while the source renders "**版本号**: V1.0".
  assert.equal(pickLocator(locators, '版本号: V1.0', '').label, '段落 2')
})

test('pickLocator returns null instead of the chunk first paragraph', () => {
  assert.equal(pickLocator(locators, '这段文字在任何段落里都不存在', ''), null)
})

test('relocateLocator repairs a drifted citation', () => {
  assert.equal(relocateLocator(locators, '版本号: V1.0', '段落 1'), '段落 2')
})

test('relocateLocator leaves a correct citation alone', () => {
  assert.equal(relocateLocator(locators, '数据架构是企业架构（EA）的核心组成部分。', '段落 3'), null)
})

test('relocateLocator handles quotes that span paragraphs', () => {
  const quote = '文档编号: HY-DG-2026-010\n\n版本号: V1.0'
  assert.equal(relocateLocator(locators, quote, '段落 3'), '段落 2')
})

test('relocateLocator refuses to guess between ambiguous matches', () => {
  const ambiguous = [
    { label: '段落 1', text: '数据安全是重点。' },
    { label: '段落 2', text: '数据安全需要分级。' },
  ]
  assert.equal(relocateLocator(ambiguous, '数据安全', '段落 1'), null)
})

test('relocateLocator ignores quotes too short to identify a paragraph', () => {
  assert.equal(relocateLocator(locators, 'V1', '段落 1'), null)
})
