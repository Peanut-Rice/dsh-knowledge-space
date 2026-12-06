import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { createApi } from '../lib/api.js'
import { abortError } from '../lib/llm.js'
import { createResearch } from '../lib/research.js'

/** A store with one parsed passage so retrieval has content to answer from. */
function createStore() {
  const session = { id: 'sess-1', title: '新研究会话', messages: [] }
  const store = {
    session,
    revisionState: { files: 'f1', knowledge: 'k1', wiki: 'w1' },
    listFilesCalls: 0,
    async revision() { return { ...store.revisionState } },
    async getSpace() { return { id: 'space-1', name: '测试空间' } },
    async readSession() { return JSON.parse(JSON.stringify(session)) },
    async writeSession(_spaceId, value) {
      session.messages = value.messages
      session.title = value.title
      session.updatedAt = value.updatedAt
    },
    async listFiles() {
      store.listFilesCalls += 1
      return [{ id: 'file-1', name: 'a.txt', status: 'parsed' }]
    },
    async readParsed() { return { locators: [{ label: '第 1 段', text: '北极星指标是留存率。' }] } },
    async readWikiMeta() { return { pages: [] } },
    async readKnowledge() { return { facts: [], entities: [], relations: [], questions: [], entityIndex: {} } },
  }
  return store
}

function createContext(chunks) {
  return {
    get(name) {
      if (name === 'llm') {
        return {
          stream(request) {
            return (async function* generate() {
              for (const chunk of chunks) {
                yield { type: 'text-delta', text: chunk }
              }
              await new Promise(resolve => {
                const timer = setTimeout(resolve, 50)
                request.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
              })
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      return undefined
    },
  }
}

function createFailingContext(chunks, message) {
  return {
    get(name) {
      if (name === 'llm') {
        return {
          stream() {
            return (async function* generate() {
              for (const chunk of chunks) {
                yield { type: 'text-delta', text: chunk }
              }
              throw new Error(message)
            })()
          },
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
      return undefined
    },
  }
}

test('an abort before the first delta rejects without saving a message', async () => {
  const store = createStore()
  const research = createResearch({ ctx: createContext(['部分']), store, getConfig: () => ({}) })
  const controller = new AbortController()
  await assert.rejects(
    research.answer(
      'space-1',
      { sessionId: 'sess-1', question: '北极星指标是什么' },
      controller.signal,
      { onStage: stage => { if (stage === 'answering') controller.abort() } },
    ),
    error => error.name === 'AbortError',
  )
  assert.equal(store.session.messages.length, 0)
})

test('stopping after the first delta keeps exactly what streamed', async () => {
  const store = createStore()
  const research = createResearch({ ctx: createContext(['部分', '回答']), store, getConfig: () => ({}) })
  const controller = new AbortController()
  const deltas = []
  const result = await research.answer(
    'space-1',
    { sessionId: 'sess-1', question: '北极星指标是什么' },
    controller.signal,
    { onDelta: text => { deltas.push(text); controller.abort() } },
  )
  assert.equal(result.stopped, true)
  assert.equal(result.reply.content, '部分')
  assert.deepEqual(deltas, ['部分'])
  assert.equal(store.session.messages.at(-1).stopped, true)
})

test('a provider failure after the first delta saves an interrupted partial', async () => {
  const store = createStore()
  const research = createResearch({ ctx: createFailingContext(['半截'], 'provider down'), store, getConfig: () => ({}) })
  const result = await research.answer(
    'space-1',
    { sessionId: 'sess-1', question: '北极星指标是什么' },
    undefined,
  )
  assert.equal(result.interrupted, true)
  assert.equal(result.error, 'provider down')
  assert.equal(result.reply.content, '半截')
  assert.equal(result.reply.interrupted, true)
  assert.equal(store.session.messages.at(-1).interrupted, true)
})

test('retrieve reuses one snapshot until the data revision changes', async () => {
  const store = createStore()
  const research = createResearch({ ctx: createContext([]), store, getConfig: () => ({}) })
  await research.retrieve('space-1', '北极星指标')
  await research.retrieve('space-1', '北极星指标')
  assert.equal(store.listFilesCalls, 1)
  store.revisionState.knowledge = 'k2'
  await research.retrieve('space-1', '北极星指标')
  assert.equal(store.listFilesCalls, 2)
})

test('the stream route emits stage, delta and done frames', async () => {
  const research = {
    async answer(_spaceId, input, _signal, hooks) {
      hooks.onStage?.('retrieving')
      hooks.onDelta?.('你好')
      hooks.onDelta?.('，世界')
      return { session: { id: input.sessionId, messages: [] }, reply: { content: '你好，世界' } }
    },
  }
  const api = createApi({ store: {}, pipeline: {}, research, getConfig: () => ({}), getGate: () => undefined })
  const server = http.createServer((request, response) => { void api(request, response) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address()
    const response = await fetch(`http://127.0.0.1:${port}/knowledge-space/api/spaces/space-1/sessions/sess-1/messages/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '你好' }),
    })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/event-stream/)
    const text = await response.text()
    assert.match(text, /event: stage\ndata: \{"stage":"retrieving"\}/)
    assert.match(text, /event: delta\ndata: \{"text":"你好"\}/)
    assert.match(text, /event: delta\ndata: \{"text":"，世界"\}/)
    assert.match(text, /event: done\ndata: \{"session":/)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('the stop route aborts an in-flight answer', async () => {
  const research = {
    async answer(_spaceId, _input, signal, hooks) {
      hooks.onDelta?.('开头')
      await new Promise((resolve, reject) => {
        if (signal.aborted) { reject(abortError()); return }
        signal.addEventListener('abort', () => { reject(abortError()) }, { once: true })
      })
      return { session: { id: 'sess-1', messages: [] }, reply: { content: '不会到这里' } }
    },
  }
  const api = createApi({ store: {}, pipeline: {}, research, getConfig: () => ({}), getGate: () => undefined })
  const server = http.createServer((request, response) => { void api(request, response) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address()
    const stream = await fetch(`http://127.0.0.1:${port}/knowledge-space/api/spaces/space-1/sessions/sess-1/messages/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '你好' }),
    })
    const stopped = await fetch(`http://127.0.0.1:${port}/knowledge-space/api/spaces/space-1/sessions/sess-1/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(stopped.status, 200)
    assert.deepEqual(await stopped.json(), { stopped: true })
    assert.match(await stream.text(), /event: aborted/)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})
