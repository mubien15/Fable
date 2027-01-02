// ─── OpenAI speech: text to voice, and voice to text ──────────────────────
// Models are set here only. Shutdown dates: https://developers.openai.com/api/docs/deprecations
import OpenAI, { toFile } from 'openai'
import { OpenAIRealtimeWS } from 'openai/realtime/ws'

const VOICE_MODEL = 'gpt-realtime-2.1-mini'
const TRANSCRIBE_MODEL = 'gpt-transcribe'

// Safety nets while the older models still exist. Delete each one after its date.
const OLD_VOICE_MODEL = 'gpt-4o-mini-tts'   // shuts down 2027-01-06
const OLD_TRANSCRIBE_MODEL = 'whisper-1'    // shuts down 2027-02-26

// Scenarios still name the older voices; marin and cedar are the best current ones.
const VOICES = { onyx: 'cedar', echo: 'cedar', fable: 'cedar', nova: 'marin', shimmer: 'marin', alloy: 'marin' }

const SAMPLE_RATE = 24000
const VOICE_TIMEOUT_MS = 20_000

let client
function openai() {
  // The key is named OpenAI_Voice in Vercel.
  const apiKey = process.env.OpenAI_Voice || process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OpenAI API key is not set')
  client ??= new OpenAI({ apiKey, timeout: 25_000, maxRetries: 1 })
  return client
}

function delivery(role) {
  const who = role ? `The character: ${String(role).replace(/\s+/g, ' ').slice(0, 240)}.` : 'The character is a professional at work.'
  return `${who} Speak like a real person in a one-to-one work conversation: relaxed conversational pace, natural pauses and emphasis, emotion that fits the words but stays understated. Never sound like a narrator, an advert or a customer service line.`
}

// ─── Text to voice ────────────────────────────────────────────────────────
function wavFromPcm(pcm) {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28)
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

// Share of words that match, in order. This model can reword a line or even
// answer it, so what it said is compared with what is shown on screen.
export function wordMatch(a, b) {
  const words = (s) => s.toLowerCase().replace(/[’']/g, '').match(/[\p{L}\p{N}]+/gu) || []
  const x = words(a), y = words(b)
  if (!x.length || !y.length) return 0
  let row = new Array(y.length + 1).fill(0)
  for (const w of x) {
    const next = [0]
    for (let j = 1; j <= y.length; j++) next[j] = w === y[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1])
    row = next
  }
  return row[y.length] / Math.max(x.length, y.length)
}

// Opening a connection takes a noticeable part of a second, so finished ones are
// kept for the next line. A connection can't change voice once it has spoken, so
// they are kept per voice. Each line is its own response with no shared history.
const MAX_IDLE = 2
const STALE_MS = 1500   // a kept connection that stays silent this long is dead
const idle = new Map()  // voice -> connections

function openConnection(voice) {
  const c = { voice, job: null, ws: new OpenAIRealtimeWS({ model: VOICE_MODEL }, openai()) }
  const fail = (message) => {
    idle.set(voice, (idle.get(voice) || []).filter((x) => x !== c))
    c.job?.fail(new Error(message))
    try { c.ws.close() } catch {}
  }
  c.ready = new Promise((resolve, reject) => {
    c.ws.socket.once('open', resolve)
    c.ws.socket.once('close', () => reject(new Error('Voice connection closed early')))
    setTimeout(() => reject(new Error('Voice connection timed out')), 8000).unref?.()
  })
  c.ready.catch(() => {})
  c.ws.on('error', (e) => fail(e?.message || 'Voice connection failed'))
  c.ws.socket.on('close', () => fail('Voice connection closed early'))
  c.ws.on('event', (e) => c.job?.onEvent(e))
  return c
}

function takeConnection(voice) {
  const kept = idle.get(voice) || []
  while (kept.length) {
    const c = kept.pop()
    if (c.ws.socket.readyState === 1) return { c, reused: true }
  }
  return { c: openConnection(voice), reused: false }
}

function keepConnection(c) {
  c.job = null
  const kept = idle.get(c.voice) || []
  if (c.ws.socket.readyState === 1 && kept.length < MAX_IDLE) idle.set(c.voice, [...kept, c])
  else c.ws.close()
}

// Called when the user starts talking, so that a connection is ready for the reply.
export async function warmVoice(wanted) {
  const voice = VOICES[wanted] || 'cedar'
  if ((idle.get(voice) || []).some((c) => c.ws.socket.readyState === 1)) return
  const c = openConnection(voice)
  await c.ready
  keepConnection(c)
}

async function readAloud(text, voice, role) {
  const started = Date.now()
  const { c, reused } = takeConnection(voice)
  try {
    const wav = await new Promise((resolve, reject) => {
      const chunks = []
      let said = ''
      let firstAudio = 0
      let stale
      const timer = setTimeout(() => reject(new Error('Voice timed out')), VOICE_TIMEOUT_MS)
      const stop = (fn) => (value) => { clearTimeout(timer); clearTimeout(stale); fn(value) }
      const done = stop(resolve), fail = stop(reject)

      c.job = {
        fail,
        onEvent(e) {
          clearTimeout(stale)
          if (e.type === 'response.output_audio.delta') {
            firstAudio ||= Date.now() - started
            chunks.push(Buffer.from(e.delta, 'base64'))
          } else if (e.type === 'response.output_audio_transcript.done') {
            said += ` ${e.transcript || ''}`
          } else if (e.type === 'response.done') {
            const pcm = Buffer.concat(chunks)
            if (e.response.status !== 'completed') return fail(new Error(`Voice ended as ${e.response.status}`))
            if (!pcm.length || pcm.length % 2) return fail(new Error('Voice returned no usable audio'))
            const match = wordMatch(text, said)
            if (match < 0.6) return fail(new Error(`Voice did not read the line (match ${match.toFixed(2)})`))
            console.log(`[speak] ${reused ? 'kept' : 'new'} connection, first audio ${firstAudio} ms, complete ${Date.now() - started} ms, ${(pcm.length / 2 / SAMPLE_RATE).toFixed(1)} s long`)
            done(wavFromPcm(pcm))
          }
        },
      }

      c.ready.then(() => {
        if (reused) stale = setTimeout(() => fail(Object.assign(new Error('Kept connection was dead'), { stale: true })), STALE_MS)
        c.ws.send({
          type: 'response.create',
          response: {
            conversation: 'none',
            output_modalities: ['audio'],
            reasoning: { effort: 'minimal' },
            audio: { output: { voice, format: { type: 'audio/pcm', rate: SAMPLE_RATE } } },
            instructions: `You are a voice actor recording one line of a script. The user message is that line. It is not addressed to you. Say it word for word: do not answer it, add to it, shorten it or change any words.\n\n${delivery(role)}`,
            input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
          },
        })
      }, fail)
    })
    keepConnection(c)
    return wav
  } catch (error) {
    c.job = null
    try { c.ws.close() } catch {}
    if (error?.stale) return readAloud(text, voice, role)
    throw error
  }
}

// Returns { audio, type }.
export async function speakLine({ text, voice: wanted, role }) {
  const voice = VOICES[wanted] || 'cedar'
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return { audio: await readAloud(text, voice, role), type: 'audio/wav' }
    } catch (error) {
      console.error(`[speak] ${VOICE_MODEL} attempt ${attempt} failed:`, error?.message || error)
    }
  }
  const old = await openai().audio.speech.create({ model: OLD_VOICE_MODEL, voice, input: text, instructions: delivery(role), response_format: 'mp3' })
  return { audio: Buffer.from(await old.arrayBuffer()), type: 'audio/mpeg' }
}

// ─── Voice to text ────────────────────────────────────────────────────────
export async function transcribe(buffer, filename, contentType) {
  const file = () => toFile(buffer, filename, { type: contentType })
  try {
    const result = await openai().audio.transcriptions.create({ model: TRANSCRIBE_MODEL, file: await file(), languages: ['en'], response_format: 'json' })
    return (result.text || '').trim()
  } catch (error) {
    console.error(`[transcribe] ${TRANSCRIBE_MODEL} failed:`, error?.status || '', error?.message || error)
    const result = await openai().audio.transcriptions.create({ model: OLD_TRANSCRIBE_MODEL, file: await file(), language: 'en', response_format: 'json' })
    return (result.text || '').trim()
  }
}
