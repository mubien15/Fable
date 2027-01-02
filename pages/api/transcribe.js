// Server-side speech-to-text via OpenAI.
// iOS Safari's webkitSpeechRecognition silently fails after any <audio> playback
// (the TTS reply), so we record with MediaRecorder on the client and transcribe here.
// Never expose the OpenAI key — this runs server-side only.
import { requireUser } from '../../lib/usageLimit'
import { transcribe } from '../../lib/speech'

export const config = {
  maxDuration: 60,
  api: {
    bodyParser: false,           // we read the raw audio stream ourselves
    sizeLimit: '25mb',
  },
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // Require a signed-in user so this costly endpoint can't be hammered anonymously.
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'Please sign in again.' })

  try {
    // Collect the raw request body (the recorded audio blob) into a Buffer.
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const buf = Buffer.concat(chunks)

    if (!buf.length) {
      return res.status(400).json({ error: 'No audio data received' })
    }

    // Pick a file extension OpenAI recognises based on the recorder's mime type.
    const contentType = req.headers['content-type'] || 'audio/mp4'
    const ext =
      contentType.includes('webm') ? 'webm' :
      contentType.includes('ogg')  ? 'ogg'  :
      contentType.includes('wav')  ? 'wav'  :
      contentType.includes('mpeg') ? 'mp3'  :
      'mp4'  // iOS Safari MediaRecorder default

    return res.json({ text: await transcribe(buf, `audio.${ext}`, contentType) })
  } catch (error) {
    console.error('[transcribe] failed:', error?.status || '', error?.message || error)
    return res.status(502).json({ error: 'Transcription isn’t available right now. Please try again, or type your message.' })
  }
}
