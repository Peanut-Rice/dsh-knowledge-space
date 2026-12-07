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
    // DSH's login/trust fence, used for non-loopback callers (like dshmarket).
    getGate: () => {
      const connection = ctx.get('connection')
      const gate = connection?.requestRejection
      return typeof gate === 'function' ? request => gate.call(connection, request) : undefined
    },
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
