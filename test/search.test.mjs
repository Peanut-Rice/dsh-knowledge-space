import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApi } from '../lib/api.js'
import { createSearch } from '../lib/search.js'
import { createStore } from '../lib/store.js'

const pipelineStub = {
  llmReady: () => false,
  modelLabel: () => 'test-model',
  cancel: () => false,
  start: async () => ({ id: 'task-x', status: 'running' }),
  parseOnly: async () => ({ locators: [], text: '' }),
  isRunning: () => false,
}

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ks-search-'))
  const store = createStore(join(dir, 'data'))
  await store.init()
  try {
    return await fn({ store })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Register a parsed file whose locators are the given paragraphs. */
async function addParsedFile(store, spaceId, name, paragraphs) {
  const file = await store.addFile(spaceId, { name, bytes: Buffer.from(paragraphs.join('\n')) })
  await store.saveParsed(spaceId, file.id, {
    locators: paragraphs.map((text, index) => ({ label: `段落 ${index + 1}`, text })),
    text: paragraphs.join('\n'),
    parser: 'test-parser',
  })
  await store.updateFile(spaceId, file.id, { status: 'parsed' })
  return file
}

test('search finds the paragraph and returns its locator label', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '采购管理办法.docx', [
      '第一条 为规范采购行为，制定本办法。',
      '第五条 单项采购金额超过五十万元须经招标。',
    ])
    const { results } = await search.search('招标')
    assert.equal(results.length, 1)
    assert.equal(results[0].kind, 'file')
    assert.equal(results[0].fileName, '采购管理办法.docx')
    assert.equal(results[0].label, '段落 2')
    assert.match(results[0].snippet, /招标/)
    assert.equal(results[0].spaceId, space.id)
  })
})

test('the same file name in two spaces keeps both hits apart', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const policy = await store.createSpace({ name: '制度库' })
    const project = await store.createSpace({ name: '专项' })
    await addParsedFile(store, policy.id, '员工手册.docx', ['考勤以打卡记录为准。'])
    await addParsedFile(store, project.id, '员工手册.docx', ['项目现场执行轮休。'])
    const { results } = await search.search('员工手册')
    const names = results.map(item => `${item.spaceName}/${item.fileName}`)
    assert.ok(names.includes('制度库/员工手册.docx'), names.join(','))
    assert.ok(names.includes('专项/员工手册.docx'), names.join(','))
  })
})

test('a file name hit outranks a body-only hit', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '其他文件.docx', ['本附件说明采购流程的编号规则。'])
    await addParsedFile(store, space.id, '采购流程.docx', ['附件编号规则另行规定。'])
    const { results } = await search.search('采购流程')
    assert.equal(results[0].fileName, '采购流程.docx')
  })
})

test('search reaches Wiki pages as well as files', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '通知.docx', ['与本次事项无关的正文。'])
    await store.writeWiki(space.id, {
      pages: [{ slug: 'zhaobiao', title: '招标答疑', summary: '澄清截止时间', markdown: '# 招标答疑\n\n澄清截止时间为开标前三日。' }],
      indexMarkdown: '# 索引',
    })
    const { results } = await search.search('招标答疑')
    const wiki = results.find(item => item.kind === 'wiki')
    assert.ok(wiki, 'wiki hit missing')
    assert.equal(wiki.slug, 'zhaobiao')
    assert.equal(wiki.title, '招标答疑')
  })
})

test('unparsed files are reported instead of silently missing', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '已解析.docx', ['招标管理。'])
    await store.addFile(space.id, { name: '待解析.docx', bytes: Buffer.from('招标管理。') })
    const { results, unindexed } = await search.search('招标')
    assert.equal(results.length, 1)
    assert.deepEqual(unindexed, [{ spaceId: space.id, spaceName: '制度库', count: 1 }])
  })
})

test('a query shorter than two characters returns nothing', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '采购.docx', ['招标管理。'])
    assert.deepEqual((await search.search('招')).results, [])
    assert.deepEqual((await search.search('  ')).results, [])
  })
})

test('the index refreshes after a new upload without a restart', async () => {
  await withStore(async ({ store }) => {
    const search = createSearch({ store })
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '旧文件.docx', ['与本次检索无关。'])
    assert.deepEqual((await search.search('轮岗')).results, [])
    await addParsedFile(store, space.id, '轮岗办法.docx', ['第二章 轮岗范围与程序。'])
    const { results } = await search.search('轮岗')
    assert.ok(results.length > 0)
    assert.equal(results[0].fileName, '轮岗办法.docx')
  })
})

test('GET /search answers with ranked hits and timing', async () => {
  await withStore(async ({ store }) => {
    const space = await store.createSpace({ name: '制度库' })
    await addParsedFile(store, space.id, '采购管理办法.docx', ['第五条 单项采购金额超过五十万元须经招标。'])
    const handler = createApi({ store, pipeline: pipelineStub, research: {}, getConfig: () => ({}), getGate: () => null })
    const server = createServer(handler)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}/knowledge-space/api`
    try {
      const response = await fetch(`${base}/search?q=${encodeURIComponent('招标')}`)
      const data = await response.json()
      assert.equal(response.status, 200)
      assert.equal(data.query, '招标')
      assert.equal(data.results.length, 1)
      assert.equal(data.results[0].label, '段落 1')
      assert.equal(typeof data.tookMs, 'number')
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })
})
