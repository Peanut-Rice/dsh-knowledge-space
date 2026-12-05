/** Model access for the knowledge-space pipeline and research chat. */

/** Resolve the provider/model route: plugin config wins, then the profile default. */
export function resolveModel(ctx, config) {
  if (config?.provider && config?.model) return { provider: String(config.provider), model: String(config.model) }
  try {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (selection?.provider && selection?.model) {
      return { provider: String(selection.provider), model: String(selection.model) }
    }
  } catch {
    // no configured default model
  }
  return null
}

/** Human label for a route. */
export function modelLabel(selection) {
  return selection ? `${selection.provider} / ${selection.model}` : '未配置模型'
}

/**
 * Stream one completion and collect its text.
 * @returns {Promise<{text: string, usage: object|null}>}
 */
export async function streamChat(ctx, selection, { system, messages, temperature = 0.2, maxTokens, signal, onDelta }) {
  const llm = ctx.get('llm')
  if (!llm) throw new Error('当前 DSH 没有可用的模型服务（llm）')
  if (!selection) throw new Error('没有可用的模型：请在 DSH 设置中选择默认模型，或为该插件配置 provider/model')
  let text = ''
  let usage = null
  const stream = llm.stream({
    provider: selection.provider,
    model: selection.model,
    system,
    messages,
    temperature,
    ...(maxTokens ? { maxTokens } : {}),
    ...(signal ? { signal } : {}),
  })
  for await (const chunk of stream) {
    if (signal?.aborted) throw abortError()
    if (chunk.type === 'text-delta') {
      text += chunk.text
      if (onDelta) onDelta(chunk.text)
    } else if (chunk.type === 'usage') {
      usage = chunk.usage
    } else if (chunk.type === 'finish') {
      if (chunk.reason?.kind === 'error') {
        const failure = chunk.reason.failure ?? {}
        throw new Error(`模型调用失败：${failure.message ?? failure.code ?? '未知错误'}`)
      }
      if (chunk.reason?.kind === 'aborted') throw abortError()
    }
  }
  return { text, usage }
}

/** Build a single text user turn. */
export function userTurn(text) {
  return { role: 'user', content: [{ type: 'text', text }] }
}

/** Abort-aware error. */
export function abortError() {
  const error = new Error('操作已取消')
  error.name = 'AbortError'
  return error
}
