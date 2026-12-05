import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractGapLines, looksMultiPart, mergeRetrievals, pendingGapQuestions } from '../lib/research.js'

test('looksMultiPart only fires on genuinely multi-part questions', () => {
  assert.equal(looksMultiPart('DS-1 的规划期是多久？'), false)
  assert.equal(looksMultiPart('数据治理委员会负责什么'), false)
  assert.equal(looksMultiPart('A 域的等级要求是什么？B 域又差在哪？'), true)
  assert.equal(looksMultiPart('对比 2018 与 2025 两个版本的数据应用要求'), true)
  assert.equal(looksMultiPart('请说明'.padEnd(64, '这')), true)
})

test('mergeRetrievals de-duplicates every source kind', () => {
  const factA = { source: { kind: 'fact', facts: { id: 'f1' } }, text: 'a' }
  const factB = { source: { kind: 'fact', facts: { id: 'f2' } }, text: 'b' }
  const merged = mergeRetrievals([
    { pages: [{ source: { slug: 'p1' }, text: 'p' }], facts: [factA], chunks: [{ source: { file: { id: 'file-1' }, locator: { label: '段落 1' } }, text: 'c' }], entities: [{ entity: { id: 'e-1' } }], relations: [{ id: 'r1' }], questions: [{ id: 'q1' }] },
    { pages: [{ source: { slug: 'p1' }, text: 'p' }], facts: [factA, factB], chunks: [], entities: [], relations: [], questions: [] },
  ])
  assert.equal(merged.pages.length, 1)
  assert.deepEqual(merged.facts.map(item => item.source.facts.id), ['f1', 'f2'])
  assert.equal(merged.chunks.length, 1)
  assert.equal(merged.hasContent, true)
})

test('mergeRetrievals caps the merged context', () => {
  const facts = Array.from({ length: 30 }, (_, i) => ({ source: { kind: 'fact', facts: { id: `f${i}` } }, text: 'x' }))
  const merged = mergeRetrievals([{ facts }])
  assert.equal(merged.facts.length, 12)
})

test('extractGapLines reads only the 仍未确认 section', () => {
  const markdown = [
    '# 回答',
    '',
    '正文内容。',
    '',
    '## 仍未确认',
    '- 目标公司的全称未在资料中出现',
    '- 2024 年前五大客户集中度的绝对值缺失',
    '',
    '## 下一步',
    '- 这条不属于未确认',
  ].join('\n')
  assert.deepEqual(extractGapLines(markdown), ['目标公司的全称未在资料中出现', '2024 年前五大客户集中度的绝对值缺失'])
  assert.deepEqual(extractGapLines('# 回答\n\n没有未确认小节。'), [])
  assert.deepEqual(extractGapLines(''), [])
})

test('extractGapLines handles a section at the end of the answer', () => {
  const markdown = '正文。\n\n### 仍未确认\n1. 第一条缺口说明\n2. 第二条缺口说明'
  assert.deepEqual(extractGapLines(markdown), ['第一条缺口说明', '第二条缺口说明'])
})

test('pendingGapQuestions skips gaps the space already asks', () => {
  const knowledge = {
    questions: [{ id: 'q-old', question: '目标公司的全称未在资料中出现', status: 'open' }],
  }
  const created = pendingGapQuestions(knowledge, ['目标公司的全称未在资料中出现', '研究回答里新出现的缺口：报告出具机构未知'], {
    sessionId: 'sess-1',
    citations: [{ fileName: 'a.md', locatorLabel: '段落 1', fileId: 'file-a' }, { fileName: 'b.md', locatorLabel: '段落 2', fileId: 'file-b' }],
  })
  assert.equal(created.length, 1)
  assert.equal(created[0].status, 'open')
  assert.equal(created[0].raisedBy, 'research')
  assert.equal(created[0].sessionId, 'sess-1')
  assert.equal(created[0].sources.length, 1)
  assert.equal(created[0].sources[0].fileName, 'a.md')
})

test('pendingGapQuestions de-duplicates similar lines within one answer', () => {
  const created = pendingGapQuestions({ questions: [] }, ['客户集中度的绝对值缺失', '客户集中度的绝对值缺失'])
  assert.equal(created.length, 1)
})
