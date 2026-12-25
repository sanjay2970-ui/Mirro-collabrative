// Two or three real Yjs clients on one board. Needs the server running with EVAL_MODE=true.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import * as ops from './client/src/collab/objects.js'

const BASE = process.env.TEST_URL || 'http://localhost:1234'
const wait = (ms = 800) => new Promise((r) => setTimeout(r, ms))
const clients = []
const connect = (board, token, name) => {
  const doc = new Y.Doc(), map = doc.getMap('objects')
  const p = new HocuspocusProvider({ url: BASE.replace('http', 'ws') + '/collab', name: board, token, document: doc })
  p.awareness.setLocalStateField('user', { name, color: '#123456' })
  const c = { map, p, um: ops.createUndoManager(map) }
  clients.push(c)
  return c
}
const get = (c, id, k) => c.map.get(id)?.get(k)

test('per-user undo and live cursors', async (t) => {
  t.after(() => clients.forEach((c) => c.p.destroy()))
  const s = await (await fetch(`${BASE}/api/eval/session`, { method: 'POST' })).json()
  const A = connect(s.board_id, s.owner_token, 'Alice')
  const B = connect(s.board_id, s.editor_token, 'Bob')
  const V = connect(s.board_id, s.viewer_token, 'Vera')
  await wait(1500)
  const base = { type: 'rect', x: 0, y: 0, w: 100, h: 50, text: '' }

  // A and B each create and change their own object; A's undo touches only A's work
  const a1 = ops.addObject(A.map, base); A.um.stopCapturing()
  const b1 = ops.addObject(B.map, { ...base, type: 'sticky', text: 'hi' }); B.um.stopCapturing()
  ops.patchObjects(A.map, { [a1]: { x: 100 } }); A.um.stopCapturing()
  ops.patchObjects(B.map, { [b1]: { x: 300 } }); ops.setObjectText(B.map, b1, 'hi there')
  await wait()
  assert.equal(get(B, a1, 'x'), 100)
  A.um.undo() // A's move
  await wait()
  for (const c of [A, B, V]) { assert.equal(get(c, a1, 'x'), 0); assert.equal(get(c, b1, 'x'), 300); assert.equal(get(c, b1, 'text').toString(), 'hi there') }
  A.um.undo() // A's creation
  await wait()
  for (const c of [A, B, V]) { assert.equal(c.map.has(a1), false); assert.equal(c.map.has(b1), true) }
  assert.equal(A.um.undoStack.length, 0)
  A.um.undo()
  await wait(300)
  assert.equal(B.map.has(b1), true)

  // same object: a remote change made later is not overwritten by my undo
  const x = ops.addObject(B.map, base); B.um.stopCapturing()
  await wait()
  ops.patchObjects(A.map, { [x]: { x: 100 } }); A.um.stopCapturing()
  await wait(300)
  ops.patchObjects(B.map, { [x]: { x: 200 } }); B.um.stopCapturing()
  await wait(300)
  A.um.undo()
  await wait()
  assert.equal(get(B, x, 'x'), 200, "Bob's later move survives Alice's undo")
  // different fields: A's undo reverts only A's field
  ops.patchObjects(A.map, { [x]: { y: 77 } }); A.um.stopCapturing()
  ops.patchObjects(B.map, { [x]: { x: 400 } }); B.um.stopCapturing()
  await wait()
  A.um.undo()
  await wait()
  assert.equal(get(B, x, 'y'), 0); assert.equal(get(A, x, 'x'), 400)
  // redo brings back only A's change
  A.um.redo()
  await wait()
  assert.equal(get(B, x, 'y'), 77); assert.equal(get(B, x, 'x'), 400)

  // REST edits are never in anyone's undo stack
  const rest = await fetch(`${BASE}/api/boards/${s.board_id}/objects`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.owner_token}` },
    body: JSON.stringify({ type: 'ellipse', text: 'from REST' }) })
  const { id: restId } = await rest.json()
  await wait()
  assert.equal(A.map.has(restId), true)
  A.um.undo(); B.um.undo()
  await wait(300)
  assert.equal(A.map.has(restId), true, 'REST object not undone')

  // live cursors and names reach everyone, including a read-only viewer
  A.p.awareness.setLocalStateField('cursor', { x: 12, y: 34 })
  await wait()
  for (const c of [B, V]) {
    const alice = [...c.p.awareness.getStates().values()].find((st) => st.user?.name === 'Alice')
    assert.deepEqual(alice.cursor, { x: 12, y: 34 })
  }
  assert.equal([...A.p.awareness.getStates().values()].filter((st) => st.user).length, 3)
})
