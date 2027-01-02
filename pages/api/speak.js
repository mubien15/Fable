import { requireUser } from '../../lib/usageLimit'
import { speakLine, warmVoice } from '../../lib/speech'

export const config = { maxDuration: 60 }

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // Require a signed-in user so this costly endpoint can't be hammered anonymously.
  const user = await requireUser(req)
  if (!user) return res.status(401).json({ error: 'Please sign in again.' })

  const { text, voice, role, warm } = req.body

  // Sent when the user starts talking: get a voice connection ready for the reply.
  if (warm) {
    await warmVoice(voice).catch((e) => console.error('[speak] warm-up failed:', e?.message || e))
    return res.status(204).end()
  }

  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'No text provided' })
  }

  // Cap at 500 chars for spoken version — full text still shown in chat
  const line = text.length > 500 ? text.slice(0, 497) + '…' : text

  try {
    const { audio, type } = await speakLine({ text: line, voice, role })
    res.setHeader('Content-Type', type)
    res.setHeader('Content-Length', audio.length)
    return res.send(audio)
  } catch (error) {
    console.error('[speak] failed:', error?.status || '', error?.message || error)
    return res.status(502).json({ error: 'The voice isn’t available right now. You can keep going by reading the replies.' })
  }
}
