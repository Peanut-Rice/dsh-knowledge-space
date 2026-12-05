/**
 * Agent tools over knowledge spaces (read-only): list spaces, retrieve sourced
 * context for a question, and read a wiki page. These let a Chat session use
 * the same spaces the browser UI manages without duplicating storage logic.
 */
import { ensureLinked, entityDossier } from './link.js'
import { normalizeKey, truncate } from './util.js'

const textBlock = text => [{ type: 'text', text }]

export function registerTools({ ctx, store, research }) {
  ctx.inject(['tools'], toolsCtx => {
    const tools = toolsCtx.tools
    const disposers = []

    disposers.push(
      tools.register({
        name: 'knowledge_space_list',
        description: '列出「我的资料空间」中的全部资料空间，含文件数、已解析数、Wiki 页面数、研究会话数与加工状态。回答与资料空间相关的问题前先调用它确认空间。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        output: {
          schema: { type: 'object', properties: { spaces: { type: 'array', items: { type: 'object' } } }, required: ['spaces'] },
          render: (_args, value) => {
            const spaces = value?.spaces ?? []
            if (spaces.length === 0) return textBlock('还没有资料空间。请在「我的资料空间」中新建并上传资料。')
            return textBlock(
              spaces
                .map(space => `- ${space.name}（${space.id}）· ${space.parsedCount}/${space.fileCount} 份已解析 · ${space.wikiPageCount} 个 Wiki 页面 · ${space.sessionCount} 个会话 · 状态：${space.task?.status ?? '未加工'}`)
                .join('\n'),
            )
          },
        },
        async execute() {
          const spaces = await store.listSpaces()
          return {
            spaces: spaces.map(space => ({
              id: space.id,
              name: space.name,
              description: space.description,
              fileCount: space.fileCount,
              parsedCount: space.parsedCount,
              wikiPageCount: space.wikiPageCount,
              sessionCount: space.sessionCount,
              resultCount: space.resultCount,
              task: space.task ? { status: space.task.status, stage: space.task.stage } : null,
            })),
          }
        },
      }),
    )

    disposers.push(
      tools.register({
        name: 'knowledge_space_query',
        description: '在指定资料空间中检索与问题相关的内容，返回以出处标注的知识 Wiki 片段、已提取事实和原始资料片段。只返回资料空间中的内容；资料不足时会明确说明。适合在回答前收集证据。',
        parameters: {
          type: 'object',
          properties: {
            space: { type: 'string', description: '资料空间名称或 id（可先用 knowledge_space_list 查看）' },
            question: { type: 'string', description: '要检索的问题或关键词' },
          },
          required: ['space', 'question'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', properties: { context: { type: 'string' }, sources: { type: 'array', items: { type: 'object' } } }, required: ['context'] },
          render: (_args, value) => textBlock(String(value?.context ?? '没有检索到内容')),
        },
        async execute(args) {
          const space = await resolveSpace(store, args?.space)
          const question = String(args?.question ?? '').trim()
          if (!question) throw new Error('question 不能为空')
          const retrieval = await research.retrieve(space.id, question)
          const sections = []
          const sources = []
          if (retrieval.pages.length > 0) {
            sections.push('## 知识 Wiki 页面')
            for (const item of retrieval.pages) {
              sections.push(`### ${item.source.title}\n${truncate(item.text, 1500)}`)
              sources.push({ kind: 'wiki', title: item.source.title, slug: item.source.slug })
            }
          }
          if (retrieval.entities?.length > 0) {
            sections.push('## 实体与关联')
            for (const item of retrieval.entities) {
              const entity = item.entity
              const aliases = (entity.aliases ?? []).filter(Boolean)
              sections.push(
                `### ${entity.name}${entity.type ? `（${entity.type}）` : ''}\n${entity.description ?? ''}`.trim() +
                  `\n\n关联事实 ${item.factCount} 条 / 关系 ${item.relationCount} 条 / 待核实 ${item.questionCount} 条${aliases.length > 0 ? ` · 别名：${aliases.slice(0, 5).join('、')}` : ''}`,
              )
            }
            for (const relation of retrieval.relations ?? []) {
              const source = relation.sources?.[0]
              sections.push(`- ${relation.from} —[${relation.relation}]→ ${relation.to}${source ? `（${source.fileName} · ${source.locatorLabel}）` : ''}`)
            }
            for (const question of retrieval.questions ?? []) sections.push(`- 待核实：${question.question}（${question.status}）`)
          }
          if (retrieval.facts.length > 0) {
            sections.push('## 知识事实')
            for (const item of retrieval.facts) {
              const fact = item.source.facts
              sections.push(`- ${fact.statement}${(fact.sources ?? []).map(source => `（${source.fileName} · ${source.locatorLabel}）`).join('')} [${fact.status}]`)
              if (fact.sources?.[0]) sources.push({ kind: 'fact', fileName: fact.sources[0].fileName, locatorLabel: fact.sources[0].locatorLabel })
            }
          }
          if (retrieval.chunks.length > 0) {
            sections.push('## 原始资料片段')
            for (const item of retrieval.chunks) {
              sections.push(`### ${item.source.file.name} · ${item.source.locator.label}\n${truncate(item.text, 900)}`)
              sources.push({ kind: 'source', fileName: item.source.file.name, locatorLabel: item.source.locator.label })
            }
          }
          if (retrieval.weak) {
            sections.push(
              `⚠ 没有匹配到知识页面或结构化事实${retrieval.suggestions?.length > 0 ? `；可以改用资料里的原词再查一次：${retrieval.suggestions.join('、')}` : ''}。下方若只有原始片段，结论需自行核对。`,
            )
          }
          if (sections.length === 0) {
            sections.push(`资料空间「${space.name}」中没有检索到与「${question}」相关的内容。可能资料尚未上传、尚未解析，或知识 Wiki 尚未生成。`)
          }
          return { space: { id: space.id, name: space.name }, context: `# 资料空间「${space.name}」检索结果\n\n${sections.join('\n\n')}`, sources }
        },
      }),
    )

    disposers.push(
      tools.register({
        name: 'knowledge_space_read_page',
        description: '读取指定资料空间中的一个知识 Wiki 页面（按 slug 或标题），返回 Markdown 全文。先用 knowledge_space_query 找到页面标题。',
        parameters: {
          type: 'object',
          properties: {
            space: { type: 'string', description: '资料空间名称或 id' },
            page: { type: 'string', description: '页面 slug 或标题' },
          },
          required: ['space', 'page'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', properties: { title: { type: 'string' }, markdown: { type: 'string' } }, required: ['markdown'] },
          render: (_args, value) => textBlock(String(value?.markdown ?? '页面不存在')),
        },
        async execute(args) {
          const space = await resolveSpace(store, args?.space)
          const wanted = String(args?.page ?? '').trim()
          if (!wanted) throw new Error('page 不能为空')
          const meta = await store.readWikiMeta(space.id)
          const match = (meta.pages ?? []).find(item => item.slug === wanted || item.title === wanted)
          if (!match) throw new Error(`没有找到页面「${wanted}」，现有页面：${(meta.pages ?? []).map(item => item.title).join('、') || '无'}`)
          const page = await store.readWikiPage(space.id, match.slug)
          return { title: page.title, slug: page.slug, markdown: page.markdown }
        },
      }),
    )

    disposers.push(
      tools.register({
        name: 'knowledge_space_entity',
        description: '读取资料空间中某个实体的档案：别名与说明、关联事实（带出处）、关系链路和待核实问题。适合围绕一个实体做深入追问；先 knowledge_space_list 确认空间，实体名称可先用 knowledge_space_query 找到。',
        parameters: {
          type: 'object',
          properties: {
            space: { type: 'string', description: '资料空间名称或 id' },
            entity: { type: 'string', description: '实体名称或别名，如「数据战略规划」或「DS-1」' },
          },
          required: ['space', 'entity'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'object', properties: { name: { type: 'string' }, context: { type: 'string' } }, required: ['context'] },
          render: (_args, value) => textBlock(String(value?.context ?? '没有找到该实体')),
        },
        async execute(args) {
          const space = await resolveSpace(store, args?.space)
          const wanted = String(args?.entity ?? '').trim()
          if (!wanted) throw new Error('entity 不能为空')
          const knowledge = ensureLinked(await store.readKnowledge(space.id))
          const matches = matchEntities(knowledge.entities, wanted)
          if (matches.length === 0) throw new Error(`没有找到实体「${wanted}」；可先用 knowledge_space_query 检索该空间`)
          const key = normalizeKey(wanted)
          const entity =
            matches.find(item => normalizeKey(item.name) === key || (item.aliases ?? []).some(alias => normalizeKey(alias) === key)) ??
            (matches.length === 1 ? matches[0] : null)
          if (!entity) throw new Error(`「${wanted}」匹配到多个实体：${matches.slice(0, 8).map(item => item.name).join('、')}`)
          const dossier = entityDossier(knowledge, entity)
          return { name: entity.name, context: renderDossier(space, dossier) }
        },
      }),
    )

    toolsCtx.effect(() => () => {
      for (const dispose of disposers) dispose()
    }, 'knowledge-space: agent tools')
  })
}

/** Entities whose name or alias contains the query, exact names first. */
export function matchEntities(entities, wanted) {
  const key = normalizeKey(wanted)
  if (!key) return []
  const matches = []
  for (const entity of entities ?? []) {
    const keys = [entity.name, ...(entity.aliases ?? [])].map(normalizeKey).filter(Boolean)
    if (keys.some(value => value === key)) return [entity]
    if (keys.some(value => value.includes(key))) matches.push(entity)
  }
  return matches
}

/** Markdown dossier for one entity, used by knowledge_space_entity. */
export function renderDossier(space, dossier) {
  const { entity, facts, relations, questions } = dossier
  const lines = [`# ${space.name} · 实体：${entity.name}`, '']
  if (entity.type) lines.push(`- 类型：${entity.type}`)
  if ((entity.aliases ?? []).length > 0) lines.push(`- 别名：${entity.aliases.join('、')}`)
  if (entity.description) lines.push(`- 说明：${entity.description}`)
  lines.push(`- 关联事实：${facts.length} 条｜关系：${relations.length} 条｜待核实：${questions.length} 条`)

  if (facts.length > 0) {
    lines.push('', '## 关联事实', '')
    for (const fact of facts) {
      const citation = (fact.sources ?? []).map(source => `（${source.fileName} · ${source.locatorLabel}）`).join('')
      lines.push(`- ${fact.corrected_statement || fact.statement}${citation} [${fact.status}]`)
    }
  }
  if (relations.length > 0) {
    lines.push('', '## 关系链路', '')
    for (const relation of relations) {
      const source = relation.sources?.[0]
      lines.push(`- ${relation.from} —[${relation.relation}]→ ${relation.to}${source ? `（${source.fileName} · ${source.locatorLabel}）` : ''}`)
    }
  }
  if (questions.length > 0) {
    lines.push('', '## 待核实问题', '')
    for (const question of questions) lines.push(`- ${question.question}（${question.status}）`)
  }
  if (facts.length === 0 && relations.length === 0 && questions.length === 0) {
    lines.push('', '这个实体目前只出现在实体列表中，还没有关联事实或关系。可以让资料加工重新运行以补充提取。')
  }
  return lines.join('\n')
}

async function resolveSpace(store, reference) {
  const ref = String(reference ?? '').trim()
  if (!ref) throw new Error('请提供资料空间名称或 id')
  const spaces = await store.listSpaces()
  const byId = spaces.find(space => space.id === ref)
  if (byId) return byId
  const exact = spaces.filter(space => space.name === ref)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) throw new Error(`资料空间名称「${ref}」不唯一，请改用 id：${exact.map(space => `${space.name}(${space.id})`).join('、')}`)
  const fuzzy = spaces.filter(space => space.name.includes(ref))
  if (fuzzy.length === 1) return fuzzy[0]
  if (fuzzy.length > 1) throw new Error(`资料空间名称「${ref}」匹配到多个：${fuzzy.map(space => `${space.name}(${space.id})`).join('、')}`)
  throw new Error(`没有找到资料空间「${ref}」。现有：${spaces.map(space => space.name).join('、') || '无'}`)
}
