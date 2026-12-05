import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LINK_VERSION,
  buildEntityIndex,
  ensureLinked,
  entityDossier,
  findAnchors,
  isLinked,
  linkKnowledge,
} from '../lib/link.js'

function sample() {
  return {
    entities: [
      { id: 'e-ds1', name: '数据战略规划', type: '能力项', aliases: ['DS-1'], description: '数据战略规划能力项' },
      { id: 'e-cdo', name: '首席数据官', type: '角色', aliases: ['CDO'] },
      { id: 'e-council', name: '数据治理委员会', type: '组织', aliases: [] },
    ],
    facts: [
      { id: 'f1', statement: 'DS-1 要求数据战略覆盖 3–5 年规划期', status: 'verified', sources: [{ fileId: 'file-a', fileName: 'a.md', locatorLabel: '段落 40' }] },
      { id: 'f2', statement: '首席数据官由决策层任命', status: 'extracted', sources: [{ fileId: 'file-b', fileName: 'b.md', locatorLabel: '段落 37' }] },
      { id: 'f3', statement: '这份资料没有提到任何具名主体', status: 'verified', sources: [] },
      { id: 'f4', statement: '数据战略规划应至少每年审查一次', status: 'verified', sources: [{ fileId: 'file-a', fileName: 'a.md', locatorLabel: '段落 40' }] },
    ],
    relations: [
      { id: 'r1', from: 'DS-1', relation: '由…负责', to: '数据治理委员会', evidence: '原文', sources: [{ fileId: 'file-a', fileName: 'a.md', locatorLabel: '段落 37' }] },
      { id: 'r2', from: '不存在的实体', relation: '相关', to: 'CDO', sources: [] },
    ],
    questions: [
      { id: 'q1', question: 'DS-1 的规划期适用于哪些成熟度等级？', status: 'open', sources: [] },
      { id: 'q2', question: '这份资料的出具日期是什么？', status: 'open', sources: [] },
    ],
  }
}

test('links facts by alias and by mention, and builds the entity index', () => {
  const knowledge = linkKnowledge(sample())
  assert.equal(knowledge.linkVersion, LINK_VERSION)

  const byId = new Map(knowledge.facts.map(fact => [fact.id, fact]))
  assert.deepEqual(byId.get('f1').entityIds, ['e-ds1'])
  assert.deepEqual(byId.get('f2').entityIds, ['e-cdo'])
  assert.deepEqual(byId.get('f3').entityIds, [])
  assert.deepEqual(byId.get('f4').entityIds, ['e-ds1'])

  assert.equal(knowledge.relations[0].fromId, 'e-ds1')
  assert.equal(knowledge.relations[0].toId, 'e-council')
  // An endpoint that was never extracted stays unresolved instead of inventing an entity.
  assert.equal(knowledge.relations[1].fromId, null)
  assert.equal(knowledge.relations[1].toId, 'e-cdo')

  assert.deepEqual(knowledge.questions[0].entityIds, ['e-ds1'])
  assert.deepEqual(knowledge.questions[1].entityIds, [])

  const bucket = knowledge.entityIndex['e-ds1']
  assert.deepEqual(bucket.factIds, ['f1', 'f4'])
  assert.deepEqual(bucket.relationIds, ['r1'])
  assert.deepEqual(bucket.questionIds, ['q1'])
  assert.deepEqual(bucket.fileIds, ['file-a'])
})

test('prefers explicit entityRefs over text mentions', () => {
  const knowledge = linkKnowledge({
    entities: [
      { id: 'e-a', name: '数据架构', aliases: ['DA'] },
      { id: 'e-b', name: '数据模型', aliases: [] },
    ],
    facts: [{ id: 'f1', statement: '数据架构包含数据模型', entityRefs: ['数据模型'], status: 'verified', sources: [] }],
    relations: [],
    questions: [],
  })
  // The explicit reference (数据模型) comes first, the mention (数据架构) second.
  assert.equal(knowledge.facts[0].entityIds[0], 'e-b')
  assert.ok(knowledge.facts[0].entityIds.includes('e-a'))
})

test('assigns ids to entities that were never linked by the pipeline', () => {
  const knowledge = linkKnowledge({ entities: [{ name: '无 id 实体' }], facts: [], relations: [], questions: [] })
  assert.match(knowledge.entities[0].id, /^e-/)
})

test('is idempotent: linking twice keeps the same ids and index', () => {
  const knowledge = linkKnowledge(sample())
  const before = JSON.stringify({ facts: knowledge.facts.map(fact => fact.entityIds), index: knowledge.entityIndex })
  linkKnowledge(knowledge)
  const after = JSON.stringify({ facts: knowledge.facts.map(fact => fact.entityIds), index: knowledge.entityIndex })
  assert.equal(before, after)
})

test('ensureLinked upgrades legacy knowledge that has no entityIds', () => {
  const legacy = sample()
  assert.equal(isLinked(legacy), false)
  const linked = ensureLinked(legacy)
  assert.equal(isLinked(linked), true)
  assert.deepEqual(linked.entityIndex['e-ds1'].factIds, ['f1', 'f4'])

  // Already-linked knowledge is returned untouched (same object).
  assert.equal(ensureLinked(linked), linked)
})

test('buildEntityIndex tolerates a knowledge object without arrays', () => {
  assert.deepEqual(buildEntityIndex({}), {})
})

test('findAnchors returns the longest match and drops nested names', () => {
  const linked = linkKnowledge({
    entities: [
      { id: 'e-long', name: '数据战略规划', aliases: ['DS-1'] },
      { id: 'e-short', name: '数据战略', aliases: [] },
      { id: 'e-other', name: '元数据', aliases: [] },
    ],
    facts: [
      { id: 'f1', statement: 'x', entityIds: undefined, status: 'verified', sources: [] },
      { id: 'f2', statement: 'y', entityIds: undefined, status: 'verified', sources: [] },
    ],
    relations: [],
    questions: [],
  })
  const anchors = findAnchors('数据战略规划（DS-1）的规划期有多长？', linked)
  assert.deepEqual(anchors.map(entity => entity.name), ['数据战略规划'])
  assert.deepEqual(findAnchors('元数据和主数据有什么区别', linked).map(entity => entity.name), ['元数据'])
  assert.deepEqual(findAnchors('完全没有提到实体的问题', linked), [])
})

test('entityDossier orders verified facts first and keeps citations', () => {
  const knowledge = linkKnowledge(sample())
  const dossier = entityDossier(knowledge, knowledge.entities.find(entity => entity.id === 'e-ds1'))
  assert.equal(dossier.entity.name, '数据战略规划')
  assert.deepEqual(dossier.facts.map(fact => fact.status), ['verified', 'verified'])
  assert.equal(dossier.relations.length, 1)
  assert.equal(dossier.questions.length, 1)
  assert.deepEqual(dossier.files, ['file-a'])
})

test('caps how many entities one fact may carry', () => {
  const entities = Array.from({ length: 20 }, (_, index) => ({ id: `e-${index}`, name: `实体${index}`, aliases: [] }))
  const statement = entities.map(entity => entity.name).join('，')
  const knowledge = linkKnowledge({ entities, facts: [{ id: 'f1', statement, status: 'verified', sources: [] }], relations: [], questions: [] })
  assert.equal(knowledge.facts[0].entityIds.length, 8)
})
