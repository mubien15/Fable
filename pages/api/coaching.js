import { buildCoachingFeedbackSystem, buildScenarioPrompt, PATTERN_SYSTEM, buildCoachPrompt } from '../../lib/coachPrompt'
import { askClaude, askClaudeForJson } from '../../lib/claude'
import { enforceLimit, enforceSessionStart } from '../../lib/usageLimit'

export const config = { maxDuration: 60 }

// Lightweight, read-only modes that don't generate billable content on every
// keystroke and shouldn't burn a free user's daily quota.
const UNMETERED_MODES = new Set(['pattern', 'profile'])

// ─── Handler ───────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const {
    scenario,
    userMessage,
    sessionHistory,   // full conversation history [{role, content}, ...]
    mode,
    insights,
    userName,
    userRole = 'all', // auditor | consultant | manager | all
    difficulty = 'medium',
  } = req.body

  // ── Free-tier daily practice-session cap ─────────────────────────────────
  // A new scenario session = the first 'simulation' turn (no user message yet
  // in the history; only the counterpart's opening line). Count it toward the
  // free daily session limit before doing anything else.
  if (mode === 'simulation') {
    const isNewSession = !Array.isArray(sessionHistory) || !sessionHistory.some((m) => m.role === 'user')
    if (isNewSession) {
      const sGate = await enforceSessionStart(req)
      if (!sGate.ok) return res.status(sGate.status).json(sGate.body)
    }
  }

  // ── Free-tier daily usage cap (skips lightweight, non-generative modes) ──
  if (!UNMETERED_MODES.has(mode)) {
    const gate = await enforceLimit(req)
    if (!gate.ok) return res.status(gate.status).json(gate.body)
  }

  try {

    // ── Personal Coach conversation ───────────────────────────────────────
    if (mode === 'coach') {
      const { coachMode, lifeArea, guidedAnswers, userMessage, sessionHistory } = req.body

      const history = (sessionHistory || []).map((m) => ({
        role: m.role === 'coach' ? 'assistant' : 'user',
        content: m.content,
      }))
      history.push({ role: 'user', content: userMessage || 'Hello.' })

      const reply = await askClaude({
        replyTokens: 500,
        cacheSystem: true,
        system: buildCoachPrompt(coachMode, lifeArea, guidedAnswers),
        messages: history,
      })

      return res.json({ reply })
    }

    // ── Coach debrief — generates insight + next step from conversation ───
    if (mode === 'coach-debrief') {
      const { sessionHistory } = req.body
      const conversationText = (sessionHistory || [])
        .map((m) => `${m.role === 'user' ? 'User' : 'Coach'}: ${m.content}`)
        .join('\n\n')

      const debrief = await askClaudeForJson({
        replyTokens: 300,
        system: `You are reflecting on a completed coaching conversation and generating a warm, specific debrief. Return valid JSON only — no markdown, no preamble.`,
        messages: [{
          role: 'user',
          content: `Coaching conversation:\n\n${conversationText}\n\nGenerate a JSON debrief:\n- "insight": One thing that stood out or shifted in this conversation. 2 sentences, warm, specific to what was actually discussed.\n- "nextStep": One small, concrete next step or intention. 1 sentence, action-oriented.\n\nReturn only: {"insight": "...", "nextStep": "..."}`,
        }],
      })

      return res.json(debrief)
    }

    // ── Rehearse: build a custom scenario from the user's own inputs ──────
    if (mode === 'generate-scenario') {
      const { rehearsal, extraInstruction = '' } = req.body
      const r = rehearsal || {}

      const moodNote = extraInstruction
        ? `\nAdditional direction for the counterpart: ${extraInstruction}`
        : ''

      const genPrompt = `You are building a professional conversation simulation for Fable, a conversation-training app.

A user has described a real, upcoming conversation they need to prepare for. Build a custom scenario that Fable will use to simulate this specific conversation — with a realistic AI counterpart that matches the person they described.

## The User's Inputs
Their situation:
"${r.situation || ''}"

The person they're talking to:
"${r.persona || ''}"
${r.personaStylePrompt ? `\nHow this person typically behaves: ${r.personaStylePrompt}\nReflect this behaviour in the counterpart_instructions and opening_line.\n` : ''}
What they're most worried about:
"${r.worry || ''}"

What success looks like:
"${r.successLooks || ''}"

Preparation intensity: ${r.difficulty || 'realistic'}
(warmup = cooperative, build confidence; realistic = moderate, realistic resistance; worstcase = maximum pressure, everything that can go wrong does)${moodNote}

---
Build a scenario object. Return ONLY valid JSON — no preamble, no markdown:
{
  "title": "<short memorable title for this rehearsal — 4-6 words, no quotes inside>",
  "userRole": "<the user's role in this conversation, drawn from their situation>",
  "counterpartRole": "<who the AI will play — based on their persona description>",
  "context": "<2-3 sentence scene-setting the user reads before starting>",
  "context_short": "<a single tighter sentence version of the context>",
  "challenge": "<1-2 sentences on what makes this hard — drawn from their worry>",
  "opening_line": "<the first thing the counterpart says to open the conversation. Natural, in character, creates immediate tension. This is spoken BY the counterpart TO the user — never in the user's voice.>",
  "good_outcome": "<what success looks like — drawn from their successLooks input>",
  "watch_out_for": [
    "<trap 1 — specific to their situation>",
    "<trap 2 — specific to their situation>",
    "<trap 3 — specific to their situation>"
  ],
  "coaching_focus": [
    "<focus area 1 — a specific skill this conversation tests>",
    "<focus area 2>",
    "<focus area 3>"
  ],
  "counterpart_instructions": "<detailed, specific instructions for how the AI should play this exact person — personality, agenda, triggers, when they soften, when they escalate. Reference specifics the user described. 150-200 words.>",
  "voice": "onyx"
}

Make it feel written specifically for this person's situation. Do not be generic. Reference specifics from their inputs. The opening line should feel real and slightly uncomfortable — exactly how this person would actually open the conversation.`

      const scenario = await askClaudeForJson({
        replyTokens: 1200,
        effort: 'medium',
        system: 'You are a senior communication coach and scenario designer. You return only valid JSON, no markdown, no preamble.',
        messages: [{ role: 'user', content: genPrompt }],
      })

      // The simulation prompt builder expects `system_prompt_addition`; map the
      // generated counterpart instructions onto it so role-play runs identically.
      scenario.system_prompt_addition = scenario.counterpart_instructions
        ? `\n## Counterpart Behavior Guide\n${scenario.counterpart_instructions}\n`
        : ''

      return res.json({ scenario })
    }

    // ── Simulation: role-play as the counterpart ──────────────────────────
    if (mode === 'simulation') {
      // `scenario` may be a full structured object (from scenario tracks)
      // or a plain context string (from custom coach sessions)
      // Hints are coaching for the user, not something the counterpart said.
      const history = (sessionHistory || []).filter((m) => m.role !== 'hint').map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
      }))
      history.push({ role: 'user', content: userMessage })

      const { archetypeSeed = null } = req.body
      const reply = await askClaude({
        replyTokens: 256,
        cacheSystem: true,
        system: buildScenarioPrompt(scenario, difficulty, userRole, archetypeSeed),
        messages: history,
      })

      return res.json({ reply })
    }

    // ── Simulation hint — in-the-moment coaching nudge ────────────────────
    if (mode === 'simulation-hint') {
      const { conversationHistory, scenario: scen } = req.body

      const filtered = (conversationHistory || []).filter((m) => m.role !== 'hint')
      const last5    = filtered.slice(-5)
      const convoText = last5.map((m) =>
        `${m.role === 'user' ? 'PRACTITIONER' : 'COUNTERPART'}: ${m.content}`
      ).join('\n\n')

      const hint = await askClaudeForJson({
        replyTokens: 120,
        system: `You are a communication coach giving a quick in-the-moment nudge during a role-play simulation. Give a direction or question — NOT a script for them to repeat verbatim. Max 2 sentences. Return valid JSON only, no markdown: {"hint": "..."}`,
        messages: [{
          role: 'user',
          content: `Scenario: ${scen?.title || 'Professional conversation'}\n\nRecent conversation:\n${convoText}\n\nGive a brief coaching hint for the practitioner's next move.`,
        }],
      })

      return res.json(hint)
    }

    // ── Scenario debrief — structured AI feedback after a simulation ──────
    if (mode === 'scenario-debrief') {
      const { conversationHistory, scenario: scen } = req.body

      const filtered     = (conversationHistory || []).filter((m) => m.role !== 'hint')
      const convoText    = filtered.map((m) =>
        `${m.role === 'user' ? 'PRACTITIONER' : 'COUNTERPART'}: ${m.content}`
      ).join('\n\n')
      const userMessages = filtered
        .filter((m) => m.role === 'user')
        .map((m, i) => `[${i + 1}] "${m.content}"`)
        .join('\n')

      const focusItems = scen?.coaching_focus || []
      const focusLines = focusItems.map((f) => `"${f}": <integer 1-5>`).join(',\n    ')

      const debrief = await askClaudeForJson({
        replyTokens: 1500,
        effort: 'medium',
        system: `You are a senior communication coach reviewing a professional role-play simulation. Be specific to what actually happened — quote exact words. Return valid JSON only, no markdown, no preamble.`,
        messages: [{
          role: 'user',
          content: `Scenario: ${scen?.title || 'Professional conversation'}
What makes this hard: ${scen?.challenge || 'navigating a high-stakes professional conversation'}
Coaching focus areas: ${focusItems.join(', ')}

Full conversation:
${convoText}

Practitioner's messages (for analysis):
${userMessages}

---
Your job is to give feedback that is:
- SPECIFIC: quote exact words or phrases the practitioner used
- HONEST: do not inflate scores or soften observations to be kind
- ACTIONABLE: every piece of feedback includes something they can do differently
- PROFESSIONAL: speak as a respected senior mentor, not a motivational coach
- ADAPTIVE: judge effectiveness against THIS counterpart as they behaved in the transcript, not a single universal style. Directness and brevity suit an impatient or evidence-driven counterpart; a relationship-first or diplomatic counterpart may need warmth, rapport, and patience first. Reward the practitioner for reading the room and matching their approach to the person in front of them — do not penalise tact when tact was the right call, or bluntness when bluntness landed.

Return ONLY valid JSON in this exact structure — no extra keys, no markdown:
{
  "overall_rating": <integer 1-5>,
  "overall_summary": "<2 sentences — specific to what defined this conversation>",
  "what_landed": {
    "observation": "<what specifically worked>",
    "quote": "<exact words from their messages that demonstrate this>",
    "why_it_works": "<one sentence on why this approach is effective professionally>"
  },
  "what_created_friction": {
    "observation": "<what specifically weakened their position>",
    "quote": "<exact words from their messages that demonstrate this>",
    "impact": "<one sentence on how this would land in a real conversation>"
  },
  "the_pattern": "<one sentence naming a repeating habit noticed across multiple exchanges — good or bad>",
  "try_this_instead": "<concrete alternative — write it as actual dialogue they could have used>",
  "the_principle": "<one transferable communication principle from this session — make it memorable>",
  "focus_scores": {
    ${focusLines}
  },
  "speech_observations": {
    "filler_phrases": [<list any filler phrases: "I just wanted to", "sort of", "kind of", "basically" — empty array if none>],
    "hedging_language": [<list any hedging: "maybe", "perhaps", "I'm not sure but", "it might be" — empty array if none>],
    "strong_moments": [<list 1-2 specific phrases that were particularly effective — empty array if none>]
  },
  "next_challenge": "<specific recommendation — name the scenario type and difficulty level>"
}`,
        }],
      })

      const rating = debrief?.overall_rating
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('Debrief came back without a valid rating')
      return res.json(debrief)
    }

    // ── Communication profile — personalized 2-3 sentence summary ────────
    if (mode === 'profile') {
      const { progressData } = req.body
      const strengths = (progressData?.strengths || []).map(s => `${s.area} (${Number(s.avg).toFixed(1)}/5)`).join(', ')
      const develop   = (progressData?.develop   || []).map(s => `${s.area} (${Number(s.avg).toFixed(1)}/5)`).join(', ')

      const profile = await askClaude({
        replyTokens: 150,
        system: `You are a communication coach writing a brief, honest, personalized profile for a professional based on their practice data. Write in second person ("You..."). Return only the profile text, no preamble.`,
        messages: [{
          role: 'user',
          content: `Practice data:
- Total sessions completed: ${progressData?.totalReps || 0}
- Average rating: ${progressData?.avgRating || 'n/a'}/5
- Strongest focus areas: ${strengths || 'not yet determined'}
- Areas to develop: ${develop || 'not yet determined'}
- Most practiced track: ${progressData?.mostPracticed || 'n/a'}
- Least practiced track: ${progressData?.leastPracticed || 'n/a'}
- Current streak: ${progressData?.streak || 0} days

Write a communication profile in MAXIMUM 3 sentences.

Rules:
- Describe only observable patterns from the data (tracks practiced,
  session counts, scores).
- NEVER speculate about motives, feelings, or what the user might be
  "avoiding". Do not use the words "avoiding", "comfort zone",
  "perhaps", "suggests you might", or any psychoanalysis.
- Tone: a respectful senior mentor stating what they see —
  not a therapist interpreting behavior.
- End with one concrete, neutral suggestion for what to practice next.

Example of the right tone:
"Three sessions in, all on the audit track — a solid start with
structured, evidence-based conversations. The consulting and
leadership tracks are still unexplored. A client-conversation
scenario would be a natural next step."`,
        }],
      })

      return res.json({ profile })
    }

    // ── Pattern: analyze recent sessions ─────────────────────────────────
    if (mode === 'pattern') {
      const pattern = await askClaude({
        replyTokens: 80,
        system: PATTERN_SYSTEM,
        messages: [
          {
            role: 'user',
            content: `Recent session insights:\n${(insights || []).join('\n')}`,
          },
        ],
      })

      return res.json({ pattern })
    }

    // ── Default: coaching feedback (returns JSON for FeedbackScreen) ──────
    const contextLines = [
      userName ? `User's name: ${userName}` : '',
      `Scenario: ${scenario}`,
      `\nWhat they want to say:\n${userMessage}`,
    ].filter(Boolean).join('\n')

    const feedback = await askClaudeForJson({
      replyTokens: 900,
      effort: 'medium',
      system: buildCoachingFeedbackSystem(userRole),
      messages: [{ role: 'user', content: contextLines }],
    })

    return res.json(feedback)

  } catch (error) {
    // Report the failure. Never stand in for the coach with canned text or a
    // made-up score: the app shows its own "unavailable" and "try again" states.
    console.error(`[coaching] ${mode || 'feedback'} failed:`, error?.status || '', error?.message || error)
    return res.status(502).json({ error: 'coach_unavailable', message: 'The coach isn’t available right now. Please try again in a moment.' })
  }
}
