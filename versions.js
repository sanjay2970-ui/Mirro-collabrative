import * as Y from 'yjs'
import { q } from './db.js'
import { hocuspocus } from './collab.js'
import { createSnapshot } from './store.js'
import { fail } from './auth.js'

export const listVersions = (boardId) =>
  q(`SELECT s.id, s.kind, s.label, s.created_at, u.name AS author, octet_length(s.state) AS bytes
     FROM board_snapshots s LEFT JOIN users u ON u.id = s.created_by
     WHERE s.board_id=$1 AND s.kind <> 'checkpoint' ORDER BY s.id DESC`, [boardId])

const clone = (o) => {
  const m = new Y.Map()
  for (const [k, v] of o) m.set(k, v instanceof Y.Text ? new Y.Text(v.toString()) : v)
  return m
}

// CRDT history can't be "un-applied", so restoring means making new edits that turn the
// current board into the old one. Everyone's open browser receives them like any other edit.
function matchOldState(doc, old) {
  const cur = doc.getMap('objects'), prev = old.getMap('objects')
  for (const id of [...cur.keys()]) if (!prev.has(id)) cur.delete(id)
  prev.forEach((po, id) => {
    const co = cur.get(id)
    if (!co) return cur.set(id, clone(po))
    for (const k of [...co.keys()]) if (!po.has(k)) co.delete(k)
    for (const [k, v] of po) {
      if (v instanceof Y.Text) {
        const t = co.get(k)
        if (!(t instanceof Y.Text)) co.set(k, new Y.Text(v.toString()))
        else if (t.toString() !== v.toString()) { t.delete(0, t.length); t.insert(0, v.toString()) }
      } else if (co.get(k) !== v) co.set(k, v)
    }
  })
}

export async function restoreVersion(boardId, userId, versionId) {
  const [v] = await q(`SELECT state FROM board_snapshots WHERE id=$1 AND board_id=$2 AND kind <> 'checkpoint'`, [versionId, boardId])
  if (!v) fail(404, 'Version not found')
  await createSnapshot(boardId, { kind: 'manual', label: 'Before restore', userId }) // makes restore undoable
  const old = new Y.Doc()
  Y.applyUpdate(old, v.state)
  const conn = await hocuspocus.openDirectConnection(boardId, { userId }) // the live document
  try { await conn.transact((doc) => matchOldState(doc, old)) } finally { await conn.disconnect() }
}
