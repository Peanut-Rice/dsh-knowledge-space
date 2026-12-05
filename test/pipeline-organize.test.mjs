import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildIndex, computeCoverage, interleaveBySource, normalizePages, planBatches } from '../lib/pipeline.js'

const fact = (id, fileName, { status = 'verified', length = 10 } = {}) => ({
  id,
  statement: `${id} `.padEnd(length, '内'),
  status,
  sources: [{ fileId: `file-${fileName}`, fileName, locatorLabel: '段落 1' }],
})

const verified = list => list.filter(item => item.status === 'verified' || item.status === 'partially_verified')

test('planBatches interleaves facts across source files', () => {
  const facts = [...Array.from({ length: 5 }, (_, i) => fact(`a${i}`, '标准.md')), ...Array.from({ length: 5 }, (_, i) => fact(`b${i}`, '制度.md'))]
  const batches = planBatches(facts, { organizeFactLimit: 4, maxOrganizeBatches: 3 })
  assert.equal(batches.length, 3)
  const first = batches[0].facts.map(item => item.sources[0].fileName)
  assert.deepEqual(first, ['标准.md', '制度.md', '标准.md', '制度.md'])
  assert.equal(batches.flatMap(batch => batch.facts).length, facts.length)
})

test('planBatches keeps every batch within the character budget', () => {
  const facts = Array.from({ length: 10 }, (_, i) => fact(`f${i}`, 'a.md', { length: 300 }))
  const batches = planBatches(facts, { organizeFactLimit: 400, organizeCharBudget: 1000, maxOrganizeBatches: 10 })
  assert.ok(batches.length > 1)
  for (const batch of batches) {
    const chars = batch.facts.reduce((sum, item) => sum + item.statement.length + 80, 0)
    assert.ok(chars <= 1000, `batch used ${chars} chars`)
  }
  assert.equal(batches.flatMap(batch => batch.facts).length, facts.length)
})

test('planBatches stops at maxOrganizeBatches and still returns facts', () => {
  const facts = Array.from({ length: 20 }, (_, i) => fact(`f${i}`, 'a.md'))
  const batches = planBatches(facts, { organizeFactLimit: 2, maxOrganizeBatches: 2 })
  assert.equal(batches.length, 2)
  assert.equal(batches.flatMap(batch => batch.facts).length, 4)
})

test('interleaveBySource gives every file a turn before repeating one', () => {
  const facts = [fact('a1', '标准.md'), fact('a2', '标准.md'), fact('a3', '标准.md'), fact('b1', '制度.md')]
  assert.deepEqual(interleaveBySource(facts).map(item => item.id), ['a1', 'b1', 'a2', 'a3'])
})

test('verification order spreads over files instead of starving later ones', () => {
  // 30 facts from the standard were extracted first, 10 from a policy doc last.
  const facts = [
    ...Array.from({ length: 30 }, (_, i) => fact(`std${i}`, '标准.md', { status: 'extracted' })),
    ...Array.from({ length: 10 }, (_, i) => fact(`pol${i}`, '制度.md', { status: 'extracted' })),
  ]
  let pending = facts
  const runs = []
  for (let run = 0; run < 3; run += 1) {
    const batch = interleaveBySource(pending).slice(0, 8).map(item => item.id)
    runs.push(batch)
    pending = pending.filter(item => !batch.includes(item.id))
  }
  // Every run touches the policy document, not just the standard.
  for (const batch of runs) assert.ok(batch.some(id => id.startsWith('pol')), batch.join(','))
  assert.equal(runs[0].filter(id => id.startsWith('std')).length, 4)
  assert.equal(runs[0].filter(id => id.startsWith('pol')).length, 4)
})

test('planBatches returns an empty list for no facts', () => {
  assert.deepEqual(planBatches([], {}), [])
})

test('normalizePages keeps only factIds from the batch and avoids slug collisions', () => {
  const pages = normalizePages(
    [
      { slug: 'a', title: 'A 页', markdown: '# A 页\n\n内容 A', factIds: ['f1', 'f2', 'f999'] },
      { slug: 'a', title: '另一个 A', markdown: '# 另一个 A\n\n内容' },
      { slug: 'c', title: 'C 页', markdown: '# C 页\n\n内容 C' },
    ],
    { name: '空间' },
    { maxPages: 2, taken: new Set(['taken']), allowedFactIds: new Set(['f1', 'f2']) },
  )
  assert.equal(pages.length, 2)
  assert.deepEqual(pages[0].factIds, ['f1', 'f2'])
  assert.equal(pages[1].slug, 'a-2')
  assert.deepEqual(pages[1].factIds, [])
})

const coverageKnowledge = {
  facts: [
    fact('s1', '标准.md'),
    fact('s2', '标准.md', { status: 'extracted' }),
    fact('z1', '制度.md'),
    fact('z2', '制度.md'),
  ],
  questions: [{ id: 'q1', question: '还有一个问题', status: 'open', sources: [{ fileName: '制度.md', locatorLabel: '段落 1' }] }],
  conflicts: [],
}

test('computeCoverage reports per-file coverage and zero-page files', () => {
  const usable = verified(coverageKnowledge.facts)
  const pages = [{ slug: 'p1', title: 'P1', sources: [{ fileName: '标准.md' }], factIds: ['s1'] }]
  const coverage = computeCoverage(coverageKnowledge, usable, pages, [{ facts: usable }])
  assert.equal(coverage.usableFacts, 3)
  assert.equal(coverage.includedFacts, 1)
  assert.equal(coverage.unverifiedFacts, 1)
  assert.deepEqual(coverage.zeroPageFiles, ['制度.md'])

  const 标准 = coverage.files.find(item => item.fileName === '标准.md')
  assert.equal(标准.verified, 1)
  assert.equal(标准.facts, 2)
})

test('buildIndex states real counts instead of truncating silently', () => {
  const usable = verified(coverageKnowledge.facts)
  const pages = [{ slug: 'p1', title: 'P1', summary: '摘要', sources: [{ fileName: '标准.md' }], factIds: ['s1'] }]
  const coverage = computeCoverage(coverageKnowledge, usable, pages, [{ facts: usable }])
  const markdown = buildIndex({ space: { name: 'DCMM', description: '标准与制度' }, knowledge: coverageKnowledge, pages, coverage, overviews: ['一段概览。'] })

  assert.match(markdown, /# DCMM · 知识索引/)
  assert.match(markdown, /一段概览。/)
  assert.match(markdown, /\[P1\]\(pages\/p1\.md\) — 摘要/)
  assert.match(markdown, /进入页面的：1 条/)
  assert.match(markdown, /尚未进入任何页面的资料：制度\.md/)
  assert.match(markdown, /## 待核实问题（1）/)
  assert.match(markdown, /另有 1 条未经核验/)
})

test('buildIndex lists at most 30 questions and says how many are left', () => {
  const knowledge = {
    facts: [fact('f1', 'a.md')],
    questions: Array.from({ length: 35 }, (_, i) => ({ id: `q${i}`, question: `问题 ${i}`, status: 'open', sources: [] })),
    conflicts: [],
  }
  const usable = verified(knowledge.facts)
  const coverage = computeCoverage(knowledge, usable, [], [])
  const markdown = buildIndex({ space: { name: '资料空间' }, knowledge, pages: [], coverage, overviews: [] })
  assert.match(markdown, /## 待核实问题（35）/)
  assert.match(markdown, /另有 5 个问题未在此列出/)
})
