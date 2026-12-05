/**
 * Entity linking for one knowledge space.
 *
 * Extraction produces names ("数据战略规划", "DS-1"). This module turns those
 * names into stable entity ids, links facts / relations / questions to them, and
 * derives an entity-centric index so research can walk the graph instead of
 * re-running a lexical search. Linking is deterministic and idempotent: it never
 * calls the model and never invents an entity that extraction did not produce.
 */
import { normalizeKey, uid } from './util.js'

/** Bumped when the linking rules change in a way that needs a re-link. */
export const LINK_VERSION = 1

const MAX_FACT_ENTITIES = 8
const MAX_QUESTION_ENTITIES = 6
const MIN_TERM_LENGTH = 2

/** Terms (name + aliases) long enough to be matched without flooding. */
function termsOf(entity) {
  const seen = new Set()
  const terms = []
  for (const raw of [entity?.name, ...(entity?.aliases ?? [])]) {
    const term = String(raw ?? '').trim()
    if (term.length < MIN_TERM_LENGTH) continue
    const key = normalizeKey(term)
    if (!key || seen.has(key)) continue
    seen.add(key)
    terms.push(term)
  }
  return terms
}

/** Every normalized name/alias → its entity. The first entity wins a collision. */
export function entityTermMap(entities) {
  const map = new Map()
  for (const entity of entities ?? []) {
    for (const term of termsOf(entity)) {
      const key = normalizeKey(term)
      if (key && !map.has(key)) map.set(key, entity)
    }
  }
  return map
}

/**
 * Link one text to entity ids: explicit name references first, then the longest
 * entity mentions found in the text itself.
 * @returns {string[]} entity ids, longest mention first, capped at `limit`
 */
function linkText(text, refs, termMap, catalogue, limit) {
  const result = []
  const seen = new Set()
  const push = id => {
    if (!id || seen.has(id) || result.length >= limit) return
    seen.add(id)
    result.push(id)
  }
  for (const ref of refs ?? []) push(termMap.get(normalizeKey(ref))?.id)
  const body = String(text ?? '')
  if (body) {
    for (const item of catalogue) {
      if (result.length >= limit) break
      if (seen.has(item.entity.id)) continue
      if (item.terms.some(term => body.includes(term))) push(item.entity.id)
    }
  }
  return result
}

/** Entity catalogue sorted so longer names are tried first (fewer false hits). */
function catalogueOf(entities) {
  return (entities ?? [])
    .filter(entity => entity?.id)
    .map(entity => ({ entity, terms: termsOf(entity) }))
    .filter(item => item.terms.length > 0)
    .sort((left, right) => Math.max(...right.terms.map(term => term.length)) - Math.max(...left.terms.map(term => term.length)))
}

/**
 * Derive the entity → { facts, relations, questions, files } index.
 * Pure: reads the already-linked objects and builds a new index object.
 */
export function buildEntityIndex(knowledge) {
  const index = {}
  const bucket = id => {
    if (!index[id]) index[id] = { factIds: [], relationIds: [], questionIds: [], fileIds: [] }
    return index[id]
  }
  const addOnce = (list, value) => {
    if (value && !list.includes(value)) list.push(value)
  }
  for (const fact of knowledge?.facts ?? []) {
    for (const entityId of fact.entityIds ?? []) {
      const entry = bucket(entityId)
      addOnce(entry.factIds, fact.id)
      for (const source of fact.sources ?? []) addOnce(entry.fileIds, source.fileId)
    }
  }
  for (const relation of knowledge?.relations ?? []) {
    for (const entityId of [relation.fromId, relation.toId]) {
      if (entityId) addOnce(bucket(entityId).relationIds, relation.id)
    }
  }
  for (const question of knowledge?.questions ?? []) {
    for (const entityId of question.entityIds ?? []) addOnce(bucket(entityId).questionIds, question.id)
  }
  return index
}

/**
 * Link every fact / relation / question of a knowledge object in place and
 * rebuild `knowledge.entityIndex`.
 * @returns {object} the same knowledge object
 */
export function linkKnowledge(knowledge) {
  if (!knowledge || typeof knowledge !== 'object') return knowledge
  knowledge.entities = Array.isArray(knowledge.entities) ? knowledge.entities : []
  knowledge.facts = Array.isArray(knowledge.facts) ? knowledge.facts : []
  knowledge.relations = Array.isArray(knowledge.relations) ? knowledge.relations : []
  knowledge.questions = Array.isArray(knowledge.questions) ? knowledge.questions : []

  for (const entity of knowledge.entities) {
    if (!entity.id) entity.id = uid('e')
    entity.name = String(entity.name ?? '').trim()
  }
  const termMap = entityTermMap(knowledge.entities)
  const catalogue = catalogueOf(knowledge.entities)

  for (const fact of knowledge.facts) {
    fact.entityIds = linkText(fact.statement, fact.entityRefs, termMap, catalogue, MAX_FACT_ENTITIES)
  }
  for (const relation of knowledge.relations) {
    relation.fromId = termMap.get(normalizeKey(relation.from))?.id ?? null
    relation.toId = termMap.get(normalizeKey(relation.to))?.id ?? null
  }
  for (const question of knowledge.questions) {
    question.entityIds = linkText(question.question, question.entityRefs, termMap, catalogue, MAX_QUESTION_ENTITIES)
  }
  knowledge.entityIndex = buildEntityIndex(knowledge)
  knowledge.linkVersion = LINK_VERSION
  return knowledge
}

/** Whether a knowledge object already carries a complete link result. */
export function isLinked(knowledge) {
  if (!knowledge || typeof knowledge !== 'object') return false
  if (!knowledge.entityIndex) return false
  return (knowledge.facts ?? []).every(fact => Array.isArray(fact.entityIds))
}

/**
 * Link on demand. Legacy spaces (processed before linking existed) are linked in
 * memory on first read, so old data benefits without a rewrite.
 */
export function ensureLinked(knowledge) {
  if (!knowledge || isLinked(knowledge)) return knowledge
  return linkKnowledge(knowledge)
}

/**
 * Entities named in a question, longest match first. A shorter match nested in a
 * longer one is dropped so "数据战略规划" does not also pull "数据战略".
 */
export function findAnchors(question, knowledge, { limit = 6 } = {}) {
  const text = String(question ?? '').normalize('NFKC')
  if (!text) return []
  const index = knowledge?.entityIndex ?? {}
  const scored = []
  for (const entity of knowledge?.entities ?? []) {
    if (!entity?.id) continue
    let matched = ''
    for (const term of termsOf(entity)) {
      const needle = term.normalize('NFKC')
      if (needle.length > matched.length && text.includes(needle)) matched = needle
    }
    if (!matched) continue
    const degree = (index[entity.id]?.factIds?.length ?? 0) + (index[entity.id]?.relationIds?.length ?? 0)
    scored.push({ entity, matched, degree })
  }
  scored.sort((left, right) => right.matched.length - left.matched.length || right.degree - left.degree)
  const chosen = []
  for (const item of scored) {
    if (chosen.length >= limit) break
    if (chosen.some(previous => previous.matched.includes(item.matched))) continue
    chosen.push(item)
  }
  return chosen.map(item => item.entity)
}

/**
 * One entity's neighbourhood, ready for a research context or an agent answer.
 * @returns {{entity: object, facts: object[], relations: object[], questions: object[], files: string[]}}
 */
export function entityDossier(knowledge, entity, { factLimit = 20, relationLimit = 20, questionLimit = 20 } = {}) {
  const bucket = knowledge?.entityIndex?.[entity?.id] ?? { factIds: [], relationIds: [], questionIds: [], fileIds: [] }
  const factsById = new Map((knowledge?.facts ?? []).map(fact => [fact.id, fact]))
  const relationsById = new Map((knowledge?.relations ?? []).map(relation => [relation.id, relation]))
  const questionsById = new Map((knowledge?.questions ?? []).map(question => [question.id, question]))
  const facts = bucket.factIds
    .map(id => factsById.get(id))
    .filter(Boolean)
    .sort((left, right) => statusRank(right.status) - statusRank(left.status))
    .slice(0, factLimit)
  const relations = bucket.relationIds.map(id => relationsById.get(id)).filter(Boolean).slice(0, relationLimit)
  const questions = bucket.questionIds
    .map(id => questionsById.get(id))
    .filter(Boolean)
    .sort((left, right) => (left.status === 'open' ? 0 : 1) - (right.status === 'open' ? 0 : 1))
    .slice(0, questionLimit)
  return { entity, facts, relations, questions, files: bucket.fileIds ?? [] }
}

/** Verified facts first, then partial, then merely extracted. */
function statusRank(status) {
  if (status === 'verified') return 3
  if (status === 'partially_verified') return 2
  if (status === 'extracted') return 1
  return 0
}
