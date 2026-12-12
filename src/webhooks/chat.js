import { runTextChat } from '../text-chat.js'

// Runs the same RAG handler as WhatsApp for the web chat UI (chat-ui service) and returns the replies.
export const method = 'post'
export const path = '/chat'
export const enabled = true

export default async (req, res) => {
	const { sessionId, text } = req.body || {}
	if (typeof sessionId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(sessionId) || typeof text !== 'string' || !text.trim()) {
		return res.status(400).send('Missing or invalid sessionId or text')
	}

	try {
		res.json(await runTextChat(`${sessionId}@web`, text))
	} catch (err) {
		console.error('Web chat failed:', err.code ?? err.name)
		res.status(500).send('Chat failed')
	}
}
