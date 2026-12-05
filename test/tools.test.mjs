import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linkKnowledge } from '../lib/link.js'
import { matchEntities, renderDossier } from '../lib/tools.js'

const knowledge = linkKnowledge({
  entities: [
    { id: 'e-ds1', name: 'DS-1 Data Strategy Planning', aliases: ['数据战略规划', 'DS-1'], type: '能力项', description: '数据战略规划能力项。' },
    { id: 'e-cdo', name: '首席数据官', aliases: ['CDO'] },
  ],
  facts: [
    { id: 'f1', statement: 'DS-1 要求数据战略覆盖 3–5 年规划期', status: 'verified', sources: [{ fileId: 'file-a', fileName: 'gb.md', locatorLabel: '段落 40' }] },
    { id: 'f2', statement: '数据战略至少每年更新', status: 'extracted', sources: [{ fileId: 'file-a', fileName: 'gb.md', locatorLabel: '段落 40' }] },
  ],
  relations: [{ id: 'r1', from: 'DS-1', relation: '由…负责', to: '首席数据官', evidence: '原文', sources: [{ fileId: 'file-a', fileName: 'gb.md', locatorLabel: '段落 37' }] }],
  questions: [{ id: 'q1', question: 'DS-1 的规划期适用于哪些等级？', status: 'open', sources: [] }],
})

test('matchEntities resolves an alias and a partial name', () => {
  assert.deepEqual(matchEntities(knowledge.entities, '数据战略规划').map(entity => entity.id), ['e-ds1'])
  assert.deepEqual(matchEntities(knowledge.entities, 'DS-1').map(entity => entity.id), ['e-ds1'])
  assert.deepEqual(matchEntities(knowledge.entities, '首席').map(entity => entity.id), ['e-cdo'])
  assert.deepEqual(matchEntities(knowledge.entities, '完全不存在的实体'), [])
})

test('renderDossier renders facts, relations, questions and citations', () => {
  const entity = knowledge.entities.find(item => item.id === 'e-ds1')
  const dossier = {
    entity,
    facts: knowledge.facts.filter(fact => fact.entityIds.includes('e-ds1')),
    relations: [knowledge.relations[0]],
    questions: [knowledge.questions[0]],
    files: ['file-a'],
  }
  const markdown = renderDossier({ name: 'DCMM' }, dossier)
  assert.match(markdown, /实体：DS-1 Data Strategy Planning/)
  assert.match(markdown, /别名：数据战略规划、DS-1/)
  assert.match(markdown, /关联事实/)
  assert.match(markdown, /gb\.md · 段落 40/)
  assert.match(markdown, /关系链路/)
  assert.match(markdown, /待核实问题/)
  assert.match(markdown, /planning|规划期/)
})
