// ─── Claude calls ─────────────────────────────────────────────────────────
// Every coaching call goes through askClaude(), so the model is set in one place.
// Check retirement dates: https://platform.claude.com/docs/en/about-claude/model-deprecations
import Anthropic from '@anthropic-ai/sdk'

export const MODEL = 'claude-sonnet-5-6'

// This model always thinks before it answers, and thinking counts toward
// max_tokens. The headroom keeps it from using up the room meant for the reply.
const THINKING_HEADROOM = { low: 2000, medium: 8000 }

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
  timeout: 55_000,
  maxRetries: 1,
})

// Returns the reply text. Throws if there is no complete reply, so that callers
// never show a cut-off or empty answer as if it were real coaching.
// cacheSystem: set it where the same system prompt is sent turn after turn. Claude then
// skips re-reading it, which makes later replies faster and cheaper.
export async function askClaude({ system, messages, replyTokens, effort = 'low', cacheSystem = false }) {
  const turns = messages.filter((m) => typeof m.content === 'string' && m.content.trim())
  // Simulations open with the counterpart's line; a conversation starts with the user.
  if (turns[0]?.role === 'assistant') {
    turns.unshift({ role: 'user', content: '(The conversation begins. You speak first.)' })
  }

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: replyTokens + THINKING_HEADROOM[effort],
    output_config: { effort },
    system: cacheSystem ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : system,
    messages: turns,
  })

  if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
    throw new Error(`Incomplete reply (stop_reason: ${response.stop_reason})`)
  }

  // The reply can start with a thinking block, so pick out the text by type.
  const text = (response.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim()
  if (!text) throw new Error(`Empty reply (stop_reason: ${response.stop_reason})`)
  return text
}

export async function askClaudeForJson(options) {
  const text = await askClaude(options)
  return JSON.parse(text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
}
