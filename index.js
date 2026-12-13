/**
 * Host half of dsh-knowledge-space.
 *
 * Mounts the plugin's HTTP API on the existing DSH web server and owns the
 * data directory. The browser half (client.js) renders the sidebar entry and
 * the "我的资料空间" page and calls this API.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createApi } from './lib/api.js'
import { createPipeline } from './lib/pipeline.js'
import { createResearch } from './lib/research.js'
import { createSearch } from './lib/search.js'
import { createStore } from './lib/store.js'
import { registerTools } from './lib/tools.js'

export const name = 'knowledge-space'
export const inject = ['webServer']

/** Default data directory: $DSH_HOME/knowledge-space, or ~/.dsh/knowledge-space. */
function defaultDataDir(config) {
  if (config?.dataDir) return String(config.dataDir)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'knowledge-space')
}

/** Whether one DSH bind address is a loopback literal (the server rejects wildcards). */
function isLoopbackBind(host) {
  const value = String(host ?? '').trim().toLowerCase()
  if (value === '::1' || value === '0:0:0:0:0:0:0:1' || value === 'localhost') return true
  if (value.startsWith('127.')) return true
  const mapped = /^(?:0{0,4}:){2,}ffff:(\d{1,3}(?:\.\d{1,3}){3})$/u.exec(value)
  return mapped !== null && mapped[1].startsWith('127.')
}

/**
 * Whether this deployment is reachable only from this machine: a loopback bind
 * address and no trusted host naming a remote authority. Fail closed — an
 * unreadable connection service counts as remote.
 */
function loopbackOnly(ctx) {
  let remote = true
  try {
    remote = ctx.get('connection')?.allowsRemoteAuthorities === true
  } catch {
    remote = true
  }
  return !remote && isLoopbackBind(ctx.webServer?.host)
}

/**
 * The carrier's route policy. A loopback-only host keeps its API open to local
 * tools, as before; every other deployment requires a DSH credential, which the
 * carrier verifies before the handler runs.
 */
function routeAuth(ctx) {
  return () => (loopbackOnly(ctx) ? 'anonymous' : 'required')
}

export function apply(ctx, config = {}) {
  const dataDir = defaultDataDir(config)
  const store = createStore(dataDir)
  const getConfig = () => config
  const pipeline = createPipeline({ ctx, store, getConfig })
  const research = createResearch({ ctx, store, getConfig })
  const search = createSearch({ store })
  const api = createApi({
    store,
    pipeline,
    research,
    search,
    getConfig,
  })
  const ready = (async () => {
    await store.init()
    const recovered = await store.recoverTasks()
    if (recovered.length > 0) {
      ctx.logger?.info?.(`[knowledge-space] marked ${recovered.length} interrupted task(s) in ${dataDir}`)
    }
  })()

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/knowledge-space/api',
        auth: routeAuth(ctx),
        handler: (request, response) => {
          void ready.then(() => api(request, response))
        },
      }),
    'knowledge-space: http api',
  )

  ctx.effect(() => () => pipeline.dispose(), 'knowledge-space: pipeline')
  registerTools({ ctx, store, research })
  ctx.logger?.info?.(`[knowledge-space] data directory: ${dataDir}`)
}
