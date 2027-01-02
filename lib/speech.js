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

function readAloud(text, voice, role) {
  return new Promise((resolve, reject) => {
    const connection = new OpenAIRealtimeWS({ model: VOICE_MODEL }, openai())
    const chunks = []
    let said = ''
    let settled = false
    const finish = (error, wav) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { connection.close() } catch {}
      error ? reject(error) : resolve(wav)
    }
    const timer = setTimeout(() => finish(new Error('Voice timed out')), VOICE_TIMEOUT_MS)

    connection.on('error', (e) => finish(new Error(e?.message || 'Voice connection failed')))
    connection.socket.on('close', () => finish(new Error('Voice connection closed early')))
    connection.on('response.output_audio.delta', (e) => chunks.push(Buffer.from(e.delta, 'base64')))
    connection.on('response.output_audio_transcript.done', (e) => { said += ` ${e.transcript || ''}` })
    connection.on('response.done', ({ response }) => {
      const pcm = Buffer.concat(chunks)
      if (response.status !== 'completed') return finish(new Error(`Voice ended as ${response.status}`))
      if (!pcm.length || pcm.length % 2) return finish(new Error('Voice returned no usable audio'))
      const match = wordMatch(text, said)
      if (match < 0.6) return finish(new Error(`Voice did not read the line (match ${match.toFixed(2)})`))
      finish(null, wavFromPcm(pcm))
    })
    connection.socket.on('open', () => connection.send({
      type: 'response.create',
      response: {
        conversation: 'none',
        output_modalities: ['audio'],
        reasoning: { effort: 'minimal' },
        audio: { output: { voice, format: { type: 'audio/pcm', rate: SAMPLE_RATE } } },
        instructions: `You are a voice actor recording one line of a script. The user message is that line. It is not addressed to you. Say it word for word: do not answer it, add to it, shorten it or change any words.\n\n${delivery(role)}`,
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
      },
    }))
  })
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
