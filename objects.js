import * as Y from 'yjs'
import { randomUUID } from 'node:crypto'
import { hocuspocus } from './collab.js'
import { fail } from './auth.js'

// REST writes go through a direct connection to the SAME live Y.Doc the browsers use,
// so Hocuspocus broadcasts each change to every connected client and persists it.
const num = (k, min, max) => (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fail(400, `Invalid ${k}`)
export const TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']
const RULES = {
  type: (v) => (TYPES.includes(v) ? v : fail(400, 'Invalid type')),
  x: num('x', -1e7, 1e7), y: num('y', -1e7, 1e7), w: num('w', -1e5, 1e5), h: num('h', -1e5, 1e5),
  text: (v) => (typeof v === 'string' && v.length <= 5000 ? v : fail(400, 'Invalid text')),
}

export function parse(body, create) {
  if (!body || typeof body !== 'object') fail(400, 'Invalid body')
  const out = {}
  for (const k of Object.keys(RULES)) if (body[k] !== undefined) out[k] = RULES[k](body[k])
  if (create) {
    if (!out.type) fail(400, 'type is required')
    return { x: 0, y: 0, w: 200, h: 100, text: '', ...out }
  }
  return Object.keys(out).length ? out : fail(400, 'Nothing to update')
}

const view = (id, o) => {
  const j = o.toJSON()
  return { id, type: j.type ?? 'sticky', x: j.x ?? 0, y: j.y ?? 0, w: j.w ?? 180, h: j.h ?? 180, text: j.text ?? '' }
}

async function withBoard(boardId, userId, fn) {
  const conn = await hocuspocus.openDirectConnection(boardId, { userId })
  try { return await fn(conn) } finally { await conn.disconnect() }
}

export const listObjects = (boardId, userId) =>
  withBoard(boardId, userId, (c) => [...c.document.getMap('objects')].map(([id, o]) => view(id, o)))

export const createObject = (boardId, userId, f) =>
  withBoard(boardId, userId, async (c) => {
    const id = randomUUID()
    await c.transact((doc) => {
      const o = new Y.Map()
      for (const [k, v] of Object.entries(f)) o.set(k, k === 'text' ? new Y.Text(v) : v)
      doc.getMap('objects').set(id, o)
    })
    return id
  })

export const updateObject = (boardId, userId, id, f) =>
  withBoard(boardId, userId, async (c) => {
    let found = false
    await c.transact((doc) => { // one transaction = one atomic update for all browsers
      const o = doc.getMap('objects').get(id)
      if (!o) return
      found = true
      for (const [k, v] of Object.entries(f)) {
        const t = o.get(k)
        if (k !== 'text') o.set(k, v)
        else if (t instanceof Y.Text) { t.delete(0, t.length); t.insert(0, v) }
        else o.set('text', new Y.Text(v))
      }
    })
    if (!found) fail(404, 'Object not found')
  })

// A Y.Map for one canvas object (fields must already be validated by parse())
export const buildObject = (f) => {
  const o = new Y.Map()
  for (const [k, v] of Object.entries(f)) o.set(k, k === 'text' ? new Y.Text(v) : v)
  return o
}
