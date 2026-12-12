import express from 'express'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import { readWebhookSecret } from './settings.js'

const HMAC_ENCODING = "base64"

const blacklistEnv = process.env.WEBHOOK_BLACKLIST || ''
const whitelistEnv = process.env.WEBHOOK_WHITELIST || ''

const blacklist = blacklistEnv.split(',').map(f => f.trim()).filter(Boolean)
const whitelist = whitelistEnv.split(',').map(f => f.trim()).filter(Boolean)

// Returns true when the request carries a valid HMAC signature.
const verifySignature = (req, secret) => {
	const providedSig = req.get('X-Signature')
	if (!providedSig || !req.rawBody) return false

	const expectedSig = crypto.createHmac('sha256', secret)
		.update(req.rawBody)
		.digest(HMAC_ENCODING)

	// Constant-time compare to avoid timing leaks.
	const a = Buffer.from(providedSig)
	const b = Buffer.from(expectedSig)
	return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// Awaited so every route is registered before the caller starts listening.
export const createServer = async (getSock, queueMessage) => {
	const app = express()

	// Raw body parser to preserve body for signature check
	app.use(express.json({
		verify: (req, res, buf) => {
			req.rawBody = buf
		}
	}))

	const __dirname = path.dirname(fileURLToPath(import.meta.url))
	const webhooksDir = path.join(__dirname, 'webhooks')

	const files = fs.readdirSync(webhooksDir).filter(f => f.endsWith('.js'))

	for (const file of files) {
		const fileName = file.replace('.js', '')

		if (blacklist.includes(fileName)) {
			console.log(`Skipped blacklisted webhook: ${file}`)
			continue
		}

		if (whitelist.length > 0 && !whitelist.includes(fileName)) {
			console.log(`Skipped non-whitelisted webhook: ${file}`)
			continue
		}

		let module
		try {
			module = await import(`./webhooks/${file}`)
		} catch (err) {
			console.error(`Failed to load webhook ${file}:`, err)
			continue
		}

		if (module.enabled === false && !whitelist.includes(fileName)) {
			console.log(`Skipped disabled webhook: ${file}`)
			continue
		}

		const route = module.path || `/${fileName}`
		const method = (module.method || 'post').toLowerCase()

		if (typeof module.default !== 'function' || !app[method]) {
			console.warn(`Invalid webhook file: ${file}`)
			continue
		}

		app[method](route, async (req, res) => {
			const secret = await readWebhookSecret().catch(() => '')
			// Fail closed if the credential store is missing a key or cannot be read.
			if (!secret) {
				return res.status(503).send('Webhook auth not configured')
			}
			if (!verifySignature(req, secret)) {
				return res.status(403).send('Invalid or missing signature')
			}
			return module.default(req, res, getSock(), queueMessage)
		})
		console.log(`Loaded webhook ${method.toUpperCase()} ${route}`)
	}

	return app
}
