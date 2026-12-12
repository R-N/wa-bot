import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { logger } from './util.js'
import { createReadline, startSock } from './socket.js'
import { createMessagingHelpers } from './messaging.js'
import { createServer } from './server.js'
import { ChatSessionManager } from './session.js'
import { updateWhatsAppStatus } from './whatsapp-state.js'
import { runTelegram } from './telegram.js'
import { runTextChat } from './text-chat.js'
import { loadIndex } from './handlers/messages/llm.js'

const { rl, question } = createReadline()

var sock = null

const getSock = () => sock
const sessionManager = new ChatSessionManager(null)
let sessionReady

const { queueMessage } = createMessagingHelpers(getSock)

// Use Map to support multiple handlers per event
const handlers = new Map()

const blacklistEnv = process.env.HANDLER_BLACKLIST || ''
const whitelistEnv = process.env.HANDLER_WHITELIST || ''

const blacklist = blacklistEnv.split(',').map(f => f.trim()).filter(Boolean)
const whitelist = whitelistEnv.split(',').map(f => f.trim()).filter(Boolean)

const registerHandler = (event, fn) => {
	if (!handlers.has(event)) handlers.set(event, [])
	handlers.get(event).push(fn)
}

const loadHandlers = async () => {
	const __dirname = path.dirname(fileURLToPath(import.meta.url))
	const handlersDir = path.join(__dirname, 'handlers')

	const files = fs.readdirSync(handlersDir).filter(f => f.endsWith('.js'))

	for (const file of files) {
		const fileName = file.replace('.js', '')

		if (blacklist.includes(fileName)) {
			console.log(`Skipped blacklisted handler: ${file}`)
			continue
		}

		if (whitelist.length > 0 && !whitelist.includes(fileName)) {
			console.log(`Skipped non-whitelisted handler: ${file}`)
			continue
		}

		const module = await import(`./handlers/${file}`)

		if (module.enabled === false && !whitelist.includes(fileName)) {
			console.log(`Skipped disabled handler: ${file}`)
			continue
		}

		if (!module.event || typeof module.default !== 'function') {
			console.warn(`Skipping invalid handler: ${file}`)
			continue
		}

		if (module.init){
			await module.init();
		}
		registerHandler(module.event, module.default)
		console.log(`Loaded handler for '${module.event}' from ${file}`)
	}
}

const restartSock = async () => {
	updateWhatsAppStatus({ connection: 'connecting' })
	const { sock: socket, auth_info: socketAuth } = await startSock(logger)
	sock = socket
	socket.ev.on('connection.update', update => {
		if (sock === socket) updateWhatsAppStatus(update)
	})

	// Unset until the first QR pairing; Baileys reconnects (restartSock) once paired.
	sessionManager.botId = socketAuth.state.creds.me?.id;
	await (sessionReady ??= sessionManager.init());

	socket.ev.process(async (events) => {
		if (sock !== socket) return
		for (const [eventName, eventData] of Object.entries(events)) {
			const callbacks = handlers.get(eventName) || []
			for (const cb of callbacks) {
				await cb(eventData, {
					getSock,
					queueMessage,
					auth_info: socketAuth,
					saveCreds: socketAuth.saveCreds,
					restart: restartSock,
					sessionManager
				})
			}
		}
	})
}

const main = async () => {
	await loadHandlers();

	const app = await createServer(getSock, queueMessage);
	app.listen(3000, () => {
		console.log('Webhook server running on port 3000');
	});
	void loadIndex();
	setInterval(() => void loadIndex(true), 15 * 60_000).unref();
	runTelegram({ reply: runTextChat }).catch(() => console.error('Telegram polling stopped'));
	await restartSock().catch(err => {
		updateWhatsAppStatus({ connection: 'close' });
		console.error('WhatsApp startup failed:', err.code ?? err.name);
	});
}

main()
