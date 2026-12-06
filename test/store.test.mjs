import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStore } from '../lib/store.js'

async function withStore(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'ks-store-'))
  try {
    const store = createStore(join(dir, 'data'))
    await store.init()
    return await fn(store, dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('revision changes when the files or knowledge file changes', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '修订' })
    const before = await store.revision(space.id)
    assert.equal(typeof before.files, 'string')
    const file = await store.addFile(space.id, { name: 'a.txt', bytes: Buffer.from('内容', 'utf8') })
    const afterFile = await store.revision(space.id)
    assert.notEqual(afterFile.files, before.files)
    await store.writeKnowledge(space.id, { facts: [{ id: 'f1' }] })
    const afterKnowledge = await store.revision(space.id)
    assert.notEqual(afterKnowledge.knowledge, afterFile.knowledge)
    assert.equal(afterKnowledge.files, afterFile.files)
    assert.equal(file.status, 'pending')
  })
})

test('creates, renames, lists and deletes a space', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '测试空间', description: '一个测试' })
    assert.match(space.id, /^sp-/)
    let spaces = await store.listSpaces()
    assert.equal(spaces.length, 1)
    assert.equal(spaces[0].name, '测试空间')

    const renamed = await store.updateSpace(space.id, { name: '改名空间' })
    assert.equal(renamed.name, '改名空间')
    spaces = await store.listSpaces()
    assert.equal(spaces[0].name, '改名空间')

    await store.deleteSpace(space.id)
    spaces = await store.listSpaces()
    assert.equal(spaces.length, 0)
    await assert.rejects(() => store.getSpaceDetail(space.id), /不存在/)
  })
})

test('stores originals, parsed locators and file status', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '资料' })
    const file = await store.addFile(space.id, { name: 'a.txt', bytes: Buffer.from('内容', 'utf8') })
    assert.equal(file.status, 'pending')
    assert.equal((await store.listFiles(space.id)).length, 1)

    await store.saveParsed(space.id, file.id, { locators: [{ label: '段落 1', text: '内容' }], text: '内容' })
    await store.updateFile(space.id, file.id, { status: 'parsed', locatorCount: 1, chars: 2 })
    const files = await store.listFiles(space.id)
    assert.equal(files[0].status, 'parsed')
    assert.equal((await store.readParsed(space.id, file.id)).locators.length, 1)
    assert.ok(store.originalPathOf(space.id, files[0]).endsWith('.txt'))

    const detail = await store.getSpaceDetail(space.id)
    assert.equal(detail.files.length, 1)
    assert.equal(detail.knowledge.factCount, 0)

    await store.deleteFile(space.id, file.id)
    assert.equal((await store.listFiles(space.id)).length, 0)
  })
})

test('persists knowledge, tasks, sessions and results', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '研究' })
    await store.writeKnowledge(space.id, {
      facts: [{ id: 'f-1', statement: '事实一', status: 'verified', sources: [] }],
      entities: [{ id: 'e-1', name: '实体' }],
      conflicts: [],
      questions: [],
    })
    const knowledge = await store.readKnowledge(space.id)
    assert.equal(knowledge.facts.length, 1)
    assert.ok(knowledge.updatedAt)

    const task = { id: 'task-1', status: 'running', stage: 'extracting', progress: 40 }
    await store.saveTask(space.id, task)
    assert.equal((await store.latestTask(space.id)).status, 'running')

    const session = await store.createSession(space.id, '会话一')
    await store.writeSession(space.id, {
      ...session,
      updatedAt: new Date().toISOString(),
      messages: [
        { id: 'm1', role: 'user', content: '问题', createdAt: new Date().toISOString() },
        { id: 'm2', role: 'assistant', content: '回答', createdAt: new Date().toISOString() },
      ],
    })
    const loaded = await store.readSession(space.id, session.id)
    assert.equal(loaded.messages.length, 2)
    assert.equal((await store.listSessions(space.id))[0].messageCount, 2)

    const result = await store.createResult(space.id, { title: '报告', content: '# 报告', sessionId: session.id })
    const updated = await store.updateResult(space.id, result.id, { content: '# 报告\n\n正文' })
    assert.ok(updated.content.includes('正文'))
    assert.equal((await store.readResult(space.id, result.id)).title, '报告')
    assert.equal((await store.listResults(space.id)).length, 1)

    await store.deleteSession(space.id, session.id)
    assert.equal((await store.listSessions(space.id)).length, 0)
  })
})

test('concurrent knowledge updates do not lose each other', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '并发' })
    await store.writeKnowledge(space.id, { facts: [], entities: [], questions: [], relations: [], conflicts: [] })

    const append = async label =>
      store.updateKnowledge(space.id, knowledge => {
        // Yield between read and write so an unlocked implementation would interleave.
        knowledge.questions = [...(knowledge.questions ?? []), { id: `q-${label}`, question: label, status: 'open' }]
        return knowledge
      })
    await Promise.all([append('a'), append('b'), append('c')])

    const saved = await store.readKnowledge(space.id)
    assert.deepEqual(saved.questions.map(item => item.question).sort(), ['a', 'b', 'c'])
  })
})

test('updateKnowledge skips the write when the mutator returns null', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: '跳过' })
    await store.writeKnowledge(space.id, { facts: [], questions: [] })
    const before = await store.readKnowledge(space.id)
    await store.updateKnowledge(space.id, () => null)
    const after = await store.readKnowledge(space.id)
    assert.equal(after.updatedAt, before.updatedAt)
  })
})

test('writes wiki pages and keeps a bounded version history', async () => {
  await withStore(async store => {
    const space = await store.createSpace({ name: 'Wiki' })
    const first = await store.writeWiki(space.id, {
      pages: [
        { slug: 'topic-a', title: '主题 A', summary: '摘要 A', related: [], sources: [], markdown: '# 主题 A\n\n内容 A' },
      ],
      indexMarkdown: '# 索引\n\n- 主题 A',
    })
    assert.equal(first.pages.length, 1)
    assert.equal((await store.readWikiPage(space.id, 'topic-a')).markdown.includes('内容 A'), true)

    const second = await store.writeWiki(space.id, {
      pages: [
        { slug: 'topic-b', title: '主题 B', summary: '摘要 B', related: ['topic-a'], sources: [], markdown: '# 主题 B\n\n内容 B' },
      ],
      indexMarkdown: '# 索引\n\n- 主题 B',
    })
    assert.equal(second.pages.length, 1)
    assert.equal(second.history.length, 2)
    const versions = await readdir(join(store.rootDir, 'spaces', space.id, 'wiki', 'versions'))
    assert.equal(versions.length, 1)
    await assert.rejects(() => store.readWikiPage(space.id, 'topic-a'), /不存在/)

    const edited = await store.updateWikiPage(space.id, 'topic-b', '# 主题 B\n\n手工更新')
    assert.ok(edited.markdown.includes('手工更新'))
    assert.equal((await store.readWikiPage(space.id, 'topic-b')).markdown.includes('手工更新'), true)
  })
})

test('recovers tasks left running by a previous process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ks-recover-'))
  try {
    const dataDir = join(dir, 'data')
    const store = createStore(dataDir)
    await store.init()
    const space = await store.createSpace({ name: '中断' })
    const file = await store.addFile(space.id, { name: 'a.txt', bytes: Buffer.from('x') })
    await store.updateFile(space.id, file.id, { status: 'parsing' })
    await store.saveTask(space.id, { id: 'task-1', status: 'running', stage: 'extracting', progress: 30 })
    const recovered = await store.recoverTasks()
    assert.equal(recovered.length, 1)
    const task = await store.latestTask(space.id)
    assert.equal(task.status, 'interrupted')
    assert.match(task.message, /继续加工/)
    assert.equal((await store.listFiles(space.id))[0].status, 'pending')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
