import * as Y from 'yjs'
import { pool, q } from './db.js'

// Storage model (per board):
//   board_updates   small Yjs updates, appended as people edit
//   board_snapshots full Yjs state at a moment; the newest one is the base for loading
// Board = newest snapshot + all updates still in board_updates.
const COMPACT_EVERY = Number(process.env.COMPACT_EVERY) || 100
const KEEP_AUTO = Number(process.env.KEEP_AUTO_VERSIONS) || 50

const buffers = new Map() // boardId -> updates not yet written
const tails = new Map()   // boardId -> number of stored updates since the last snapshot
const chains = new Map()  // per-board queues, so writes for one board never overlap
const queue = (id, fn) => {
  const run = (chains.get(id) ?? Promise.resolve()).then(fn)
  chains.set(id, run.catch(() => {}))
  return run
}

export const record = (id, update) => {
  if (!buffers.has(id)) buffers.set(id, [])
  buffers.get(id).push(update)
}

// Many keystrokes become ONE row: Yjs can merge updates without loading a document
const flushNow = async (id) => {
  const list = buffers.get(id)
  if (!list?.length) return
  buffers.set(id, [])
  try { await q('INSERT INTO board_updates (board_id, data) VALUES ($1,$2)', [id, Buffer.from(Y.mergeUpdates(list))]) }
  catch (err) { buffers.set(id, [...list, ...(buffers.get(id) ?? [])]); throw err }
  tails.set(id, (tails.get(id) ?? 0) + 1)
}
export const flush = (id) => queue(id, () => flushNow(id))
export const flushAll = () => Promise.all([...buffers.keys()].map(flush))

export async function loadInto(doc, id) {
  const [snap] = await q('SELECT state FROM board_snapshots WHERE board_id=$1 ORDER BY id DESC LIMIT 1', [id])
  const rows = await q('SELECT data FROM board_updates WHERE board_id=$1 ORDER BY id', [id])
  const legacy = snap ? null : (await q('SELECT ydoc FROM boards WHERE id=$1', [id]))[0]?.ydoc // pre-M4 boards
  doc.transact(() => {
    if (snap?.state ?? legacy) Y.applyUpdate(doc, snap?.state ?? legacy)
    for (const r of rows) Y.applyUpdate(doc, r.data)
  })
  tails.set(id, rows.length)
}

export const maybeCompact = (id) =>
  (tails.get(id) ?? 0) >= COMPACT_EVERY &&
  createSnapshot(id, { kind: 'checkpoint' }).catch((e) => console.error('compaction failed', e))

// Rebuild the board, store it as a snapshot, delete the updates that are now inside it
export const createSnapshot = (id, { kind, label = null, userId = null }) => queue(id, async () => {
  await flushNow(id) // include edits that are still in memory
  const doc = new Y.Doc()
  await loadInto(doc, id)
  const ids = (await q('SELECT id FROM board_updates WHERE board_id=$1', [id])).map((r) => r.id)
  const state = Buffer.from(Y.encodeStateAsUpdate(doc))
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const { rows: [s] } = await c.query(`INSERT INTO board_snapshots (board_id,kind,label,created_by,state,last_update_id)
      VALUES ($1,$2,$3,$4,$5, GREATEST($6, COALESCE((SELECT max(last_update_id) FROM board_snapshots WHERE board_id=$1),0)))
      RETURNING id`, [id, kind, label, userId, state, ids.reduce((m, x) => Math.max(m, Number(x)), 0)])
    await c.query('DELETE FROM board_updates WHERE board_id=$1 AND id = ANY($2::bigint[])', [id, ids])
    await c.query(`DELETE FROM board_snapshots WHERE board_id=$1 AND kind='checkpoint' AND id<$2`, [id, s.id])
    await c.query(`DELETE FROM board_snapshots WHERE board_id=$1 AND kind='auto' AND id NOT IN
      (SELECT id FROM board_snapshots WHERE board_id=$1 AND kind='auto' ORDER BY id DESC LIMIT $2)`, [id, KEEP_AUTO])
    await c.query('UPDATE boards SET ydoc=NULL WHERE id=$1', [id])
    await c.query('COMMIT')
    tails.set(id, 0)
    return s
  } catch (err) { await c.query('ROLLBACK'); throw err } finally { c.release() }
})

// Periodic history: snapshot boards that changed since their last auto/manual version
export async function snapshotChangedBoards() {
  const rows = await q(`SELECT b.id FROM boards b WHERE GREATEST(
      COALESCE((SELECT max(id) FROM board_updates WHERE board_id=b.id),0),
      COALESCE((SELECT max(last_update_id) FROM board_snapshots WHERE board_id=b.id),0))
    > COALESCE((SELECT max(last_update_id) FROM board_snapshots WHERE board_id=b.id AND kind IN ('auto','manual')),0)`)
  for (const { id } of rows) await createSnapshot(id, { kind: 'auto' }).catch((e) => console.error('snapshot failed', e))
}
