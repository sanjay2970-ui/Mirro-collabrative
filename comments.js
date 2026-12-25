import { rateLimit } from 'express-rate-limit'
import { pool, q } from './db.js'
import { fail, str } from './auth.js'
import { notifyComments } from './collab.js'
import { listObjects } from './objects.js'

// A thread = one first comment (parent_id null, optionally on a canvas object) plus its replies.
const SELECT = `SELECT c.id, c.parent_id, c.object_id, c.body, c.user_id, u.name, c.created_at, c.resolved_at, r.name AS resolved_by,
    COALESCE((SELECT json_agg(json_build_object('id', m.user_id, 'name', mu.name)) FROM comment_mentions m
              JOIN users mu ON mu.id = m.user_id WHERE m.comment_id = c.id), '[]') AS mentions
  FROM comments c JOIN users u ON u.id = c.user_id LEFT JOIN users r ON r.id = c.resolved_by`
// only boards the user can still open, so removed members never see old notification text
const VISIBLE = `JOIN boards b ON b.id = n.board_id JOIN members m ON m.workspace_id = b.workspace_id AND m.user_id = n.user_id`
const MEMBERS = `SELECT m.user_id FROM boards bd JOIN members m ON m.workspace_id = bd.workspace_id
  WHERE bd.id = $1 AND m.user_id = ANY($2::uuid[])`

async function tx(fn) {
  const c = await pool.connect()
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r }
  catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
}

export function commentRoutes(api, { access }) {
  const limit = rateLimit({ windowMs: 60_000, limit: 60, keyGenerator: (req) => req.userId })
  const commentId = (req) => (Number.isInteger(Number(req.params.cid)) ? Number(req.params.cid) : fail(400, 'Bad comment id'))
  const notNull = (v, msg) => v ?? fail(404, msg)

  // people you can @mention (names only, no emails)
  api.get('/boards/:id/members', async (req, res) => {
    await access(req)
    res.json(await q(`SELECT u.id, u.name, m.role FROM boards b JOIN members m ON m.workspace_id = b.workspace_id
      JOIN users u ON u.id = m.user_id WHERE b.id = $1 ORDER BY u.name`, [req.params.id]))
  })

  api.get('/boards/:id/comments', async (req, res) => {
    await access(req)
    res.json(await q(`${SELECT} WHERE c.board_id = $1 ORDER BY c.id`, [req.params.id]))
  })

  api.post('/boards/:id/comments', limit, async (req, res) => {
    const boardId = req.params.id, b = req.body ?? {}
    if ((await access(req)) === 'viewer') fail(403, 'Viewers cannot comment')
    const body = str(b.body, 1000)
    let objectId = b.objectId ?? null, parent = null
    if (b.parentId != null) { // a reply: same object as the thread, thread reopens
      parent = notNull((await q('SELECT id, parent_id, object_id FROM comments WHERE id=$1 AND board_id=$2',
        [Number(b.parentId) || 0, boardId]))[0], 'Thread not found')
      if (parent.parent_id) fail(400, 'Reply to the first comment of a thread')
      objectId = parent.object_id
    } else if (objectId !== null) {
      if (typeof objectId !== 'string' || objectId.length > 100) fail(400, 'Bad object id')
      if (!(await listObjects(boardId, req.userId)).some((o) => o.id === objectId)) fail(404, 'Object not found on this board')
    }
    const wanted = [...new Set(Array.isArray(b.mentions) ? b.mentions : [])]
    if (wanted.length > 20 || wanted.some((x) => typeof x !== 'string')) fail(400, 'Too many or invalid mentions')
    if (wanted.length && (await q(MEMBERS, [boardId, wanted])).length !== wanted.length)
      fail(400, 'You can only mention people who are on this board')

    const row = await tx(async (c) => {
      const { rows: [r] } = await c.query(
        'INSERT INTO comments (board_id,user_id,body,object_id,parent_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [boardId, req.userId, body, objectId, parent?.id ?? null])
      for (const uid of wanted) await c.query('INSERT INTO comment_mentions VALUES ($1,$2)', [r.id, uid])
      const notify = new Map() // user -> why: thread participants get "reply", mentioned people get "mention"
      if (parent) {
        for (const p of (await c.query('SELECT DISTINCT user_id FROM comments WHERE id=$1 OR parent_id=$1', [parent.id])).rows) notify.set(p.user_id, 'reply')
        await c.query('UPDATE comments SET resolved_at=NULL, resolved_by=NULL WHERE id=$1', [parent.id])
      }
      for (const uid of wanted) notify.set(uid, 'mention')
      notify.delete(req.userId)
      if (notify.size)
        for (const { user_id } of (await c.query(MEMBERS, [boardId, [...notify.keys()]])).rows) // skip people who left
          await c.query('INSERT INTO notifications (user_id,board_id,comment_id,actor_id,kind) VALUES ($1,$2,$3,$4,$5)',
            [user_id, boardId, r.id, req.userId, notify.get(user_id)])
      return r
    })
    notifyComments(boardId)
    res.status(201).json({ id: row.id })
  })

  // resolve / reopen a thread: the owner, or whoever started it
  api.patch('/boards/:id/comments/:cid', async (req, res) => {
    const role = await access(req), id = commentId(req)
    if (role === 'viewer' || typeof req.body?.resolved !== 'boolean') fail(role === 'viewer' ? 403 : 400, role === 'viewer' ? 'Viewers cannot change comments' : 'Send {"resolved": true|false}')
    const c = notNull((await q('SELECT id, parent_id, user_id FROM comments WHERE id=$1 AND board_id=$2', [id, req.params.id]))[0], 'Comment not found')
    if (c.parent_id) fail(400, 'Only a whole thread can be resolved')
    if (role !== 'owner' && c.user_id !== req.userId) fail(403, 'Only the owner or the person who started the thread can resolve it')
    const resolved = req.body.resolved
    await q('UPDATE comments SET resolved_at = CASE WHEN $2 THEN now() END, resolved_by = CASE WHEN $2 THEN $3::uuid END WHERE id=$1',
      [id, resolved, req.userId])
    if (resolved && c.user_id !== req.userId) // tell the thread's author, if they can still open the board
      await q(`INSERT INTO notifications (user_id,board_id,comment_id,actor_id,kind)
        SELECT $1, $2, $3, $4, 'resolved' WHERE EXISTS (SELECT 1 FROM boards bd JOIN members m
          ON m.workspace_id = bd.workspace_id WHERE bd.id = $2 AND m.user_id = $1)`,
      [c.user_id, req.params.id, id, req.userId])
    notifyComments(req.params.id)
    res.sendStatus(204)
  })

  api.delete('/boards/:id/comments/:cid', async (req, res) => {
    const role = await access(req), id = commentId(req)
    const c = notNull((await q('SELECT user_id FROM comments WHERE id=$1 AND board_id=$2', [id, req.params.id]))[0], 'Comment not found')
    if (role !== 'owner' && (role === 'viewer' || c.user_id !== req.userId)) fail(403, 'Only the owner or the author can delete this comment')
    await q('DELETE FROM comments WHERE id=$1', [id])
    notifyComments(req.params.id)
    res.sendStatus(204)
  })

  api.get('/notifications', async (req, res) => {
    const notifications = await q(`SELECT n.id, n.kind, n.board_id, b.name AS board_name, n.comment_id,
        COALESCE(c.parent_id, c.id) AS thread_id, left(c.body, 140) AS snippet, a.name AS actor, n.created_at, n.read_at
      FROM notifications n ${VISIBLE} JOIN comments c ON c.id = n.comment_id LEFT JOIN users a ON a.id = n.actor_id
      WHERE n.user_id = $1 ORDER BY n.id DESC LIMIT 50`, [req.userId])
    const [{ unread }] = await q(`SELECT count(*)::int AS unread FROM notifications n ${VISIBLE}
      WHERE n.user_id = $1 AND n.read_at IS NULL`, [req.userId])
    res.json({ unread, notifications })
  })

  // body {ids: [..]} marks those, no ids marks all. Only your own notifications can change.
  api.post('/notifications/read', async (req, res) => {
    const ids = req.body?.ids
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 200 || ids.some((i) => !Number.isInteger(i)))) fail(400, 'Bad ids')
    await q(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::int[] IS NULL OR id = ANY($2))`,
      [req.userId, ids ?? null])
    res.sendStatus(204)
  })
}
