// Real network cut: client B talks to the server through a TCP proxy that the test switches off.
// Needs the server running with EVAL_MODE=true.
import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import * as Y from 'yjs'
import { openBoard } from './client/src/collab/connection.js'
import * as ops from './client/src/collab/objects.js'

const BASE = process.env.TEST_URL || 'http://localhost:1234'
const FAST = { delay: 300, factor: 1.5, minDelay: 100, maxDelay: 1000, jitter: true }
const wait = (ms = 800) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await fn()) return
  throw new Error('timed out waiting for ' + what)
}
const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  const t = await res.text()
  return { status: res.status, data: /^[\[{]/.test(t) ? JSON.parse(t) : t }
}
function proxy(port) {
  const conns = new Set()
  let server
  const start = () => new Promise((res) => {
    server = net.createServer((c) => {
      const t = net.connect(1234, '127.0.0.1')
      const kill = () => { c.destroy(); t.destroy(); conns.delete(c); conns.delete(t) }
      conns.add(c).add(t); c.pipe(t); t.pipe(c)
      for (const s of [c, t]) { s.on('error', kill); s.on('close', kill) }
    })
    server.listen(port, '127.0.0.1', res)
  })
  const cut = () => new Promise((res) => { conns.forEach((c) => c.destroy()); conns.clear(); server.close(res) })
  return { start, cut }
}
const opened = []
const client = (board, token, userKey, url) => {
  const doc = new Y.Doc(), st = { status: 'connecting', unsynced: 0 }
  const conn = openBoard({ url, boardId: board, token, userKey, doc, retry: FAST,
    onStatus: ({ status }) => { st.status = status },
    onUnsyncedChanges: ({ number }) => { st.unsynced = number } })
  opened.push(conn)
  return { doc, map: doc.getMap('objects'), conn, st }
}
const canon = (v) => Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v
const json = (c) => JSON.stringify(canon(c.map.toJSON())) // key order differs between clients
const DIRECT = 'ws://127.0.0.1:1234/collab', VIA = 'ws://127.0.0.1:1311/collab'

test('offline edits in both browsers are merged and survive a reload', async (t) => {
  const px = proxy(1311); await px.start()
  t.after(() => { opened.forEach((c) => c.destroy()); px.cut().catch(() => {}) })
  const s = (await call('', '/eval/session', {})).data
  const A = client(s.board_id, s.owner_token, 'alice', DIRECT)
  let B = client(s.board_id, s.editor_token, 'bob', VIA)
  await until(() => A.st.status === 'connected' && B.st.status === 'connected', 'both connected')

  const base = { type: 'rect', x: 0, y: 0, w: 100, h: 50, text: '' }
  const a1 = ops.addObject(A.map, base)
  const note = ops.addObject(A.map, { ...base, type: 'sticky', text: 'hello' })
  await until(() => B.map.has(note), 'B sees the first objects')

  // network cut for B (a real closed port), then both sides edit
  await px.cut()
  await until(() => B.st.status !== 'connected', 'B notices the disconnect')
  ops.patchObjects(B.map, { [a1]: { x: 500 } })              // conflict: same field...
  ops.setObjectText(B.map, note, 'hello world')               // ...same text, different spot
  const b2 = ops.addObject(B.map, { ...base, type: 'ellipse', text: 'made offline' })
  ops.patchObjects(A.map, { [a1]: { x: 100, y: 300 } })       // different field of the same object
  ops.setObjectText(A.map, note, 'Oh, hello')
  const a2 = ops.addObject(A.map, { ...base, type: 'text', text: 'made online' })
  await wait(1000)
  assert.ok(B.st.unsynced > 0, 'B knows it has unsynced changes')
  assert.equal(B.map.has(a2), false, 'B cannot see A while offline')
  assert.equal(A.map.has(b2), false)

  // B closes the tab and opens it again, still offline: its edits come back from IndexedDB
  await wait(300)
  await B.conn.destroy()
  B = client(s.board_id, s.editor_token, 'bob', VIA)
  await B.conn.local.whenSynced
  assert.equal(B.map.get(b2)?.get('text').toString(), 'made offline')
  assert.equal(B.map.get(note).get('text').toString(), 'hello world')
  assert.equal(B.map.get(a1).get('x'), 500)
  assert.equal(B.map.has(a2), false)

  // network back: backoff reconnect, then both sides converge with nothing lost
  await px.start()
  await until(() => B.st.status === 'connected' && json(A) === json(B) && B.map.has(a2) && A.map.has(b2), 'convergence')
  assert.equal(A.map.get(note).get('text').toString(), 'Oh, hello world')
  assert.equal(A.map.get(a1).get('y'), 300, "A's change to another field kept")
  assert.equal(A.map.get(a1).get('x'), B.map.get(a1).get('x'), 'conflicting field resolved the same everywhere')
  assert.ok([100, 500].includes(A.map.get(a1).get('x')))
  await until(() => B.st.unsynced === 0, 'B has nothing left to sync')
  const server = (await call(s.owner_token, `/boards/${s.board_id}/objects`)).data.objects
  assert.deepEqual(new Set(server.map((o) => o.id)), new Set([a1, note, a2, b2]))
})

test('offline edits are not silently lost when access was removed meanwhile', async (t) => {
  const px = proxy(1311); await px.start()
  t.after(() => { opened.forEach((c) => c.destroy()); px.cut().catch(() => {}) })
  const s = (await call('', '/eval/session', {})).data
  const A = client(s.board_id, s.owner_token, 'alice2', DIRECT)
  const B = client(s.board_id, s.editor_token, 'bob2', VIA)
  await until(() => A.st.status === 'connected' && B.st.status === 'connected', 'connected')
  await px.cut()
  await until(() => B.st.status !== 'connected', 'B offline')
  const lost = ops.addObject(B.map, { type: 'sticky', x: 1, y: 1, w: 50, h: 50, text: 'offline work' })

  const [ws] = (await call(s.owner_token, '/workspaces')).data.filter((w) => w.name.startsWith('eval-'))
  const members = (await call(s.owner_token, `/workspaces/${ws.id}/members`)).data
  const bob = members.find((m) => m.email.startsWith('editor-'))
  assert.equal((await call(s.owner_token, `/workspaces/${ws.id}/members/${bob.id}`, { role: 'viewer' }, 'PATCH')).status, 204)

  await px.start()
  await until(() => B.st.status === 'connected', 'B reconnected')
  await wait(1500)
  const server = (await call(s.owner_token, `/boards/${s.board_id}/objects`)).data.objects
  assert.equal(server.some((o) => o.id === lost), false, 'server refused the edit')
  assert.ok(B.st.unsynced > 0, 'client still reports it as unsynced, so the UI can warn')
  assert.equal(B.map.has(lost), true, 'and the copy on this device is kept')
})
