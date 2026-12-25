import { setTimeout as sleep } from 'node:timers/promises'

export class AiError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export const aiEnabled = () => process.env.AI_PROVIDER === 'mock' || !!process.env.ANTHROPIC_API_KEY
const BAD = 'The AI gave an answer that could not be used. Try again.'

// Ask the model to answer by calling one "tool", so the reply is structured JSON.
// To use Gemini or another model, only this function needs to change.
export async function askModel({ system, input, tool }) {
  if (!aiEnabled()) throw new AiError(503, 'AI is not configured on this server')
  if (process.env.AI_PROVIDER === 'mock') return (await import('./mock.js')).mockModel(tool.name, input)

  for (let attempt = 0; ; attempt++) {
    let res
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS) || 60_000),
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': process.env.ANTHROPIC_API_KEY },
        body: JSON.stringify({
          model: process.env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 4096, system,
          tools: [tool], tool_choice: { type: 'tool', name: tool.name },
          messages: [{ role: 'user', content: JSON.stringify(input) }],
        }),
      })
    } catch (e) {
      if (e.name === 'TimeoutError') throw new AiError(504, 'The AI took too long. Try again.')
      if (attempt < 2) { await sleep(1000 * 2 ** attempt); continue }
      throw new AiError(502, 'Could not reach the AI service. Try again.')
    }
    if (res.ok) {
      const data = await res.json()
      const block = data.content?.find((b) => b.type === 'tool_use')
      if (!block || data.stop_reason === 'max_tokens') throw new AiError(422, BAD)
      return block.input
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(1000 * 2 ** attempt); continue }
    console.error('AI API error', res.status, (await res.text()).slice(0, 300)) // never log the key
    const config = res.status === 401 || res.status === 403
    throw new AiError(config ? 503 : 502, config ? 'AI is not configured correctly on this server' : 'The AI service failed. Try again.')
  }
}
