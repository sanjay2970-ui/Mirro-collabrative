import 'dotenv/config'
import { createServer } from 'node:http'
import express from 'express'
import cors from 'cors'
import { WebSocketServer } from 'ws'
import { migrate } from './db.js'
import { api } from './api.js'
import { hocuspocus } from './collab.js'
import { flushAll, snapshotChangedBoards } from './store.js'

const PORT = Number(process.env.PORT) || 1234
const app = express()
app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173' }))
app.use(express.json({ limit: '32kb' }))
app.use('/api', api)
app.use((err, _req, res, _next) => {
  const status = err.code === '22P02' ? 400 : err.status || 500
  if (status === 500) console.error(err)
  res.status(status).json({ error: status === 500 ? 'Server error' : err.message })
})

if (process.env.EVAL_MODE === 'true') console.warn('WARNING: EVAL_MODE is on. /api/eval/session is open to anyone. Never use this in production.')
await migrate()
const server = createServer(app)
const wss = new WebSocketServer({ server, path: '/collab', maxPayload: 2 * 1024 * 1024 })
wss.on('connection', (socket, request) => hocuspocus.handleConnection(socket, request))
server.listen(PORT, () => console.log(`Mirro server on http://localhost:${PORT}`))

setInterval(() => snapshotChangedBoards().catch(console.error),
  Number(process.env.SNAPSHOT_INTERVAL_MS) || 300_000).unref()
// Graceful stop: write edits still waiting in memory before exiting
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, async () => { await flushAll().catch(console.error); process.exit(0) })
