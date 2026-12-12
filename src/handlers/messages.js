import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { isJidNewsletter } from '@whiskeysockets/baileys'
import { readSettings } from '../settings.js'
import { respondToChat } from '../chat-actions.js'

export const event = 'messages.upsert'
export const enabled = true

export const init = null;

const messageHandlers = []

const blacklistEnv = process.env.MESSAGE_HANDLER_BLACKLIST || ''
const whitelistEnv = process.env.MESSAGE_HANDLER_WHITELIST || ''

const blacklist = blacklistEnv.split(',').map(f => f.trim()).filter(Boolean)
const whitelist = whitelistEnv.split(',').map(f => f.trim()).filter(Boolean)

const loadMessageHandlers = async () => {
	const __dirname = path.dirname(fileURLToPath(import.meta.url))
	const dir = path.join(__dirname, 'messages')

	const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'))

	for (const file of files) {
		const fileName = file.replace('.js', '')

		if (blacklist.includes(fileName)) {
			console.log(`Skipped blacklisted message handler: ${file}`)
			continue
		}

		if (whitelist.length > 0 && !whitelist.includes(fileName)) {
			console.log(`Skipped non-whitelisted message handler: ${file}`)
			continue
		}

		const module = await import(`./messages/${file}`)

		if (module.enabled === false && !whitelist.includes(fileName)) {
			console.log(`Skipped disabled message handler: ${file}`)
			continue
		}

		if (typeof module.default !== 'function' || typeof module.priority !== 'number') {
			console.warn(`Skipping invalid message handler: ${file}`)
			continue
		}

		if (module.init){
			await module.init();
		}
		messageHandlers.push({ fn: module.default, priority: module.priority })
		console.log(`Loaded message handler from ${file} with priority ${module.priority}`)
	}

	// Sort descending: higher priority runs first
	messageHandlers.sort((a, b) => b.priority - a.priority)
}

await loadMessageHandlers()

export default async (upsert, { getSock, queueMessage, sessionManager }) => {
	if (upsert.type !== 'notify') return
	const settings = await readSettings().catch(err => {
		console.error('Could not read helpdesk settings:', err.code ?? err.name)
		return null
	})
	if (!settings?.whatsapp_replies) return

	for (const msg of upsert.messages) {
		const { text, senderId, groupId } = sessionManager.extractMsg(msg);
		if (!text || msg.key.fromMe || isJidNewsletter(msg.key.remoteJid)) {
			continue
		}

		await sessionManager.inOrder(senderId, groupId, async () => {
			if (!(await sessionManager.isTalkingToMe(msg))) return
			if (!(await sessionManager.claimMessage(senderId, groupId, msg.key.id))) return

			const sock = getSock()
			await sock.readMessages([msg.key]).catch(err => console.warn('Read receipt failed:', err.code ?? err.name))
			await respondToChat({
				msg, text, senderId, groupId, sessionManager, settings,
				deliver: reply => queueMessage(msg.key.remoteJid, reply.actions ? { text: reply.text } : reply),
				ask: async queueReply => {
					for (const handler of messageHandlers) {
						if (await handler.fn(msg, {
							sock, queueReply, queueMessage, sessionManager,
							senderId, groupId, text, settings
						})) break
					}
				},
			})
		})
	}
}
