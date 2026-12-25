import { Router } from 'express'
import { randomBytes } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { q, boardRole } from './db.js'
import { signup, login, requireAuth, fail, str } from './auth.js'
import { kick, notifyComments } from './collab.js'
import { issueToken } from './auth.js'
import { createSnapshot } from './store.js'
import { startJob, getJob, undoOp } from './ai/jobs.js'
import { commentRoutes } from './comments.js'
import { listVersions, restoreVersion } from './versions.js'
import { parse, listObjects, createObject, updateObject } from './objects.js'

export const api = Router()
const ROLES = ['owner', 'editor', 'commenter', 'viewer']
const limit = rateLimit({ windowMs: 15 * 60_000, limit: Number(process.env.AUTH_RATE_LIMIT) || 50 })
api.post('/signup', limit, signup)
api.post('/login', limit, login)

// Test hook: only exists when EVAL_MODE=true, otherwise this URL is a plain 404
if (process.env.EVAL_MODE === 'true') {
  api.post('/eval/session', async (_req, res) => {
    const run = randomBytes(6).toString('hex')
    const out = await q(`WITH w AS (INSERT INTO workspaces (name) VALUES ('eval-' || $1) RETURNING id),
      b AS (INSERT INTO boards (workspace_id, name) SELECT id, 'eval-board' FROM w RETURNING id),
      u AS (INSERT INTO users (email, name, password_hash)
              SELECT r || '-' || $1 || '@eval.local', r, '!eval-no-login'
              FROM unnest(ARRAY['owner','editor','commenter','viewer']) r RETURNING id, name),
      m AS (INSERT INTO members SELECT w.id, u.id, u.name FROM w, u)
      SELECT (SELECT id FROM b) AS board_id, json_object_agg(u.name, u.id) AS ids FROM u`, [run])
    const { board_id, ids } = out[0]
    res.status(201).json({
      board_id,
      owner_token: issueToken(ids.owner), editor_token: issueToken(ids.editor),
      commenter_token: issueToken(ids.commenter), viewer_token: issueToken(ids.viewer),
    })
  })
}
else api.post('/eval/session', () => fail(404, 'Not found'))
api.use(requireAuth)

const roleIn = async (workspaceId, userId) =>
  (await q('SELECT role FROM members WHERE workspace_id=$1 AND user_id=$2', [workspaceId, userId]))[0]?.role
const ownerOnly = async (req) =>
  (await roleIn(req.params.id, req.userId)) === 'owner' || fail(403, 'Owner only')
const validRole = (r) => (ROLES.includes(r) ? r : fail(400, 'Unknown role'))

api.get('/workspaces', async (req, res) => {
  res.json(await q(`SELECT w.id, w.name, m.role,
      COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name)) FROM boards b
                WHERE b.workspace_id = w.id), '[]') AS boards
    FROM workspaces w JOIN members m ON m.workspace_id = w.id WHERE m.user_id=$1 ORDER BY w.name`, [req.userId]))
})
api.post('/workspaces', async (req, res) => {
  const [w] = await q(`WITH w AS (INSERT INTO workspaces (name) VALUES ($1) RETURNING id),
    m AS (INSERT INTO members SELECT id, $2, 'owner' FROM w) SELECT id FROM w`, [str(req.body.name), req.userId])
  res.status(201).json(w)
})
api.post('/workspaces/:id/boards', async (req, res) => {
  await ownerOnly(req)
  const [b] = await q('INSERT INTO boards (workspace_id,name) VALUES ($1,$2) RETURNING id',
    [req.params.id, str(req.body.name)])
  res.status(201).json(b)
})

api.get('/workspaces/:id/members', async (req, res) => {
  await ownerOnly(req)
  res.json(await q(`SELECT u.id, u.email, m.role FROM members m JOIN users u ON u.id=m.user_id
    WHERE m.workspace_id=$1 ORDER BY u.email`, [req.params.id]))
})
// Owners can't change or remove themselves, so a workspace always keeps an owner
const target = async (req) => {
  await ownerOnly(req)
  if (req.params.userId === req.userId) fail(400, 'You cannot change your own role')
}
api.patch('/workspaces/:id/members/:userId', async (req, res) => {
  await target(req)
  const { id, userId } = req.params
  await q('UPDATE members SET role=$3 WHERE workspace_id=$1 AND user_id=$2', [id, userId, validRole(req.body.role)])
  await kick(id, userId)
  res.sendStatus(204)
})
api.delete('/workspaces/:id/members/:userId', async (req, res) => {
  await target(req)
  const { id, userId } = req.params
  await q('DELETE FROM members WHERE workspace_id=$1 AND user_id=$2', [id, userId])
  await kick(id, userId)
  res.sendStatus(204)
})

api.post('/workspaces/:id/invitations', async (req, res) => {
  await ownerOnly(req)
  const token = randomBytes(32).toString('hex')
  await q('INSERT INTO invitations (token,workspace_id,email,role) VALUES ($1,$2,$3,$4)',
    [token, req.params.id, str(req.body.email, 200).toLowerCase(), validRole(req.body.role)])
  res.status(201).json({ token })
})
// Works once, only for the invited email
api.post('/invitations/:token/accept', async (req, res) => {
  const rows = await q(`WITH i AS (
      UPDATE invitations SET used=true WHERE token=$1 AND NOT used AND expires_at > now()
        AND email=(SELECT email FROM users WHERE id=$2) RETURNING workspace_id, role),
    m AS (INSERT INTO members SELECT workspace_id, $2, role FROM i ON CONFLICT DO NOTHING)
    SELECT 1 FROM i`, [req.params.token, req.userId])
  if (!rows.length) fail(403, 'Invite is invalid, expired, used, or for another email')
  res.sendStatus(204)
})

const access = async (req) => (await boardRole(req.params.id, req.userId)) ?? fail(403, 'No access to this board')
api.get('/boards/:id', async (req, res) => {
  const role = await access(req)
  const [b] = await q('SELECT id, name FROM boards WHERE id=$1', [req.params.id])
  res.json({ ...b, role })
})
const canWrite = async (req) =>
  ['owner', 'editor'].includes(await access(req)) || fail(403, 'Your role cannot modify objects')
api.get('/boards/:id/objects', async (req, res) => {
  await access(req)
  res.json({ objects: await listObjects(req.params.id, req.userId) })
})
api.post('/boards/:id/objects', async (req, res) => {
  await canWrite(req)
  res.status(201).json({ id: await createObject(req.params.id, req.userId, parse(req.body, true)) })
})
api.patch('/boards/:id/objects/:objectId', async (req, res) => {
  await canWrite(req)
  await updateObject(req.params.id, req.userId, req.params.objectId, parse(req.body, false))
  res.json({ id: req.params.objectId })
})

api.get('/boards/:id/versions', async (req, res) => {
  await access(req)
  res.json({ versions: await listVersions(req.params.id) })
})
api.post('/boards/:id/versions', async (req, res) => {
  await canWrite(req)
  const label = typeof req.body?.label === 'string' && req.body.label.trim() ? str(req.body.label) : null
  const s = await createSnapshot(req.params.id, { kind: 'manual', label, userId: req.userId })
  res.status(201).json({ id: s.id })
})
api.post('/boards/:id/versions/:versionId/restore', async (req, res) => {
  await canWrite(req)
  const vid = Number(req.params.versionId)
  if (!Number.isInteger(vid)) fail(400, 'Bad version id')
  await restoreVersion(req.params.id, req.userId, vid)
  res.json({ restored: vid })
})

// M6 AI facilitator: start a job, poll its progress, undo its result
const aiLimit = rateLimit({ windowMs: 60_000, limit: Number(process.env.AI_RATE_LIMIT_PER_MIN) || 10, keyGenerator: (req) => req.userId })
for (const kind of ['cluster', 'diagram', 'summary'])
  api.post(`/boards/:id/ai/${kind}`, aiLimit, async (req, res) => {
    const role = await access(req)
    res.status(202).json({ job: startJob(kind, { boardId: req.params.id, userId: req.userId, role, body: req.body }) })
  })
api.get('/boards/:id/ai/jobs/:jobId', async (req, res) => {
  await access(req)
  res.json(getJob(req.params.id, req.userId, req.params.jobId) ?? fail(404, 'Job not found'))
})
api.post('/boards/:id/ai/ops/:opId/undo', async (req, res) => {
  await canWrite(req)
  await undoOp(req.params.id, req.userId, req.params.opId)
  res.sendStatus(204)
})

commentRoutes(api, { access })
