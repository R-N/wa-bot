export const method = 'post'
export const path = '/send-message'
export const enabled = true

// TODO: init support for webhooks
export const init = null;

export default (req, res, sock, queueMessage) => {
	const { phone, message } = req.body

	if (!phone || !message) {
		return res.status(400).send('Missing phone or message')
	}

	if (!sock?.user) {
		return res.status(500).send('WhatsApp not ready yet')
	}

	const digits = String(phone).replace(/\D/g, '')
	if (digits.length < 8 || digits.length > 15) {
		return res.status(400).send('Invalid phone number')
	}

	const jid = digits + '@s.whatsapp.net'
	queueMessage(jid, { text: message })

	console.log(`Sent message to ${phone}: ${message}`)
	res.send('OK')
}
