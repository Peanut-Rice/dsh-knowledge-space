import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApi } from '../lib/api.js'
import { createStore } from '../lib/store.js'

const pipelineStub = {
  llmReady: () => true,
  modelLabel: () => 'test-model',
  cancel: () => false,
  start: async () => ({ id: 'task-x', status: 'running' }),
  parseOnly: async () => ({ locators: [], text: '' }),
  isRunning: () => false,
}

async function withServer(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ks-api-'))
  const store = createStore(join(dir, 'data'))
  await store.init()
  const space = await store.createSpace({ name: '预览' })
  const file = await store.addFile(space.id, { name: 'a.md', bytes: Buffer.from('x') })
  await store.saveParsed(space.id, file.id, {
    locators: [
      { label: '段落 1', text: '一' },
      { label: '段落 2', text: '二' },
      { label: '段落 3', text: '三' },
      { label: '段落 4', text: '四' },
    ],
    text: '一二三四',
    parser: 'test-parser',
  })
  const handler = createApi({ store, pipeline: pipelineStub, research: {}, getConfig: () => ({}), getGate: () => null })
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}/knowledge-space/api`
  try {
    return await fn({ base, spaceId: space.id, fileId: file.id, store })
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
}

test('preview jumps to the cited locator and keeps it in the page', async () => {
  await withServer(async ({ base, spaceId, fileId }) => {
    const response = await fetch(`${base}/spaces/${spaceId}/files/${fileId}/preview?label=${encodeURIComponent('段落 4')}&limit=2`)
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.focusLabel, '段落 4')
    assert.equal(data.offset, 1) // 段落 4 前面留 2 段上下文
    const labels = data.locators.map(item => item.label)
    assert.ok(labels.includes('段落 4'), `focus locator missing: ${labels.join(',')}`)
  })
})

test('preview falls back to a plain offset page for an unknown label', async () => {
  await withServer(async ({ base, spaceId, fileId }) => {
    const data = await (await fetch(`${base}/spaces/${spaceId}/files/${fileId}/preview?label=${encodeURIComponent('不存在的段落')}&limit=2`)).json()
    assert.equal(data.focusLabel, '')
    assert.equal(data.offset, 0)
    assert.equal(data.locators.length, 2)
  })
})

test('space detail exposes the numbers the progress panel needs', async () => {
  await withServer(async ({ base, spaceId, store }) => {
    await store.writeKnowledge(spaceId, {
      facts: [
        { id: 'f1', statement: 'a', status: 'verified', sources: [] },
        { id: 'f2', statement: 'b', status: 'partially_verified', sources: [] },
        { id: 'f3', statement: 'c', status: 'extracted', sources: [] },
        { id: 'f4', statement: 'd', status: 'unverified', sources: [] },
      ],
      entities: [],
      questions: [],
      conflicts: [],
    })
    const data = await (await fetch(`${base}/spaces/${spaceId}`)).json()
    assert.equal(data.knowledge.factCount, 4)
    assert.equal(data.knowledge.verifiedCount, 1)
    assert.equal(data.knowledge.partialCount, 1)
    assert.equal(data.knowledge.pendingCount, 2)
    assert.equal(data.limits.maxAnalyzeFacts, 60)
  })
})
