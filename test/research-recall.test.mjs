import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createResearch, suggestQueryTerms } from '../lib/research.js'

function stubStore(knowledge) {
  return {
    async listFiles() {
      return []
    },
    async readParsed() {
      return null
    },
    async readWikiMeta() {
      return { updatedAt: null, pages: [], history: [] }
    },
    async readKnowledge() {
      return knowledge
    },
  }
}

const knowledge = {
  entities: [{ id: 'e-1', name: '数据分类分级管理办法', type: '制度', aliases: ['分类分级办法'] }],
  facts: [{ id: 'f-1', statement: '第三章明确了管理职责', status: 'verified', sources: [{ fileId: 'file-a', fileName: 'a.md', locatorLabel: '段落 3' }] }],
  relations: [],
  questions: [],
  conflicts: [],
}

function research(kb) {
  return createResearch({ ctx: { get: () => null }, store: stubStore(kb), getConfig: () => ({}) })
}

test('suggestQueryTerms proposes entities the question half-matches', () => {
  const suggestions = suggestQueryTerms('分类分级怎么要求的', knowledge, [])
  assert.deepEqual(suggestions, ['数据分类分级管理办法'])
})

test('suggestQueryTerms skips entities that were already matched as anchors', () => {
  const anchor = knowledge.entities[0]
  assert.deepEqual(suggestQueryTerms('分类分级怎么要求的', knowledge, [anchor]), [])
})

test('retrieve flags a weak match and offers original terms', async () => {
  const retrieval = await research(knowledge).retrieve('sp-x', '分类分级怎么要求的')
  assert.equal(retrieval.weak, true)
  assert.equal(retrieval.corpusEmpty, false)
  assert.deepEqual(retrieval.suggestions, ['数据分类分级管理办法'])
  assert.equal(retrieval.hasContent, true, '页面/事实为空但库里仍有知识')
})

test('retrieve reports an empty corpus separately from a weak match', async () => {
  const empty = { entities: [], facts: [], relations: [], questions: [], conflicts: [] }
  const retrieval = await research(empty).retrieve('sp-x', '随便问点什么')
  assert.equal(retrieval.corpusEmpty, true)
  assert.equal(retrieval.hasContent, false)
})

test('a strong lexical hit is not flagged as weak', async () => {
  const kb = {
    ...knowledge,
    facts: [{ id: 'f-1', statement: '分类分级的具体管理职责', status: 'verified', sources: [] }],
  }
  const retrieval = await research(kb).retrieve('sp-x', '分类分级怎么要求的')
  assert.equal(retrieval.weak, false)
  assert.deepEqual(retrieval.suggestions, [])
})

test('an incidental single-word hit still counts as weak', async () => {
  const kb = {
    ...knowledge,
    facts: [{ id: 'f-1', statement: '指标定义应包含名称与计算公式', status: 'verified', sources: [] }],
  }
  // 「北极星指标」并不存在，只是碰巧共用了「指标」二字。
  const retrieval = await research(kb).retrieve('sp-x', '北极星指标的口径是什么？')
  assert.equal(retrieval.weak, true)
})

test('a single shared generic word is not offered as a suggestion', () => {
  // 只重合「数据」两个字，不足以说明用户想找的是这个实体。
  assert.deepEqual(suggestQueryTerms('数据打标签的规则', knowledge, []), [])
})

test('hasPhraseHit detects whether the question wording exists in the material', async () => {
  const { hasPhraseHit } = await import('../lib/research.js')
  assert.equal(hasPhraseHit('数据分类分级的主责部门', ['本规范适用于数据分类分级管理。']), true)
  assert.equal(hasPhraseHit('北极星指标的口径', ['指标定义应包含名称与计算公式。']), false)
  assert.equal(hasPhraseHit('指标', ['任何文本']), true, '太短的问题不判为没问到')
})

test('a matched entity anchor is never reported as weak', async () => {
  const kb = {
    ...knowledge,
    facts: [{ id: 'f-1', statement: '完全不相关的表述', status: 'verified', sources: [] }],
  }
  const retrieval = await research(kb).retrieve('sp-x', '数据分类分级管理办法有什么要求')
  assert.equal(retrieval.entities.length > 0, true)
  assert.equal(retrieval.weak, false)
})
