// Starts its own server (port 1301) so it can kill and restart it. Needs PostgreSQL via server/.env.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { q, pool } from '../src/db.js'

const BASE = 'http://localhost:1301'
const wait = (ms = 800) => new Promise((r) => setTimeout(r, ms))
let child
const start = () => new Promise((res, rej) => {
  child = spawn('node', ['src/index.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: '1301', EVAL_MODE: 'true', COMPACT_EVERY: '25', SNAPSHOT_INTERVAL_MS: '3000' } })
  child.stdout.on('data', (d) => String(d).includes('Mirro server on') && res())
  child.on('error', rej)
})
const stop = (sig) => new Promise((r) => { child.once('exit', r); child.kill(sig) })
const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  const t = await res.text()
  return { status: res.status, data: t.startsWith('{') ? JSON.parse(t) : t }
}
const providers = []
const open = (name, token) => {
  const doc = new Y.Doc()
  providers.push(new HocuspocusProvider({ url: 'ws://localhost:1301/collab', name, token, document: doc }))
  return doc.getMap('objects')
}
const closeAll = () => providers.splice(0).forEach((p) => p.destroy())
const snapshotOf = async (token, b) => Object.fromEntries(
  (await call(token, `/boards/${b}/objects`)).data.objects.map((o) => [o.id, o]))

test('persistence, compaction, versions, restore', async (t) => {
  await start()
  t.after(async () => { closeAll(); child.kill('SIGKILL'); await pool.end() })
  const s = (await call('', '/eval/session', {})).data
  const b = s.board_id, O = s.owner_token, E = s.editor_token, C = s.commenter_token, V = s.viewer_token
  const url = `/boards/${b}/objects`
  const live = open(b, O)
  await wait(1200)

  const ids = {}
  for (const n of ['A', 'B', 'C'])
    ids[n] = (await call(E, url, { type: 'sticky', x: 1, y: 1, text: n })).data.id
  const d = new Y.Map(); d.set('type', 'rect'); d.set('x', 5); d.set('y', 5); d.set('w', 10); d.set('h', 10)
  live.set('browserD', d) // written by a browser over the WebSocket
  await wait(1000)

  // periodic snapshot appears on its own (interval is 3s in this test)
  let auto
  for (let i = 0; i < 12 && !auto; i++) {
    await wait(1000)
    auto = (await call(V, `/boards/${b}/versions`)).data.versions.find((v) => v.kind === 'auto')
  }
  assert.ok(auto, 'periodic snapshot was created')

  // saving versions: editor yes, commenter/viewer no, everyone can list
  const v1 = (await call(E, `/boards/${b}/versions`, { label: 'v1' })).data.id
  for (const tok of [C, V]) {
    assert.equal((await call(tok, `/boards/${b}/versions`, { label: 'x' })).status, 403)
    assert.equal((await call(tok, `/boards/${b}/versions/${v1}/restore`, {})).status, 403)
  }
  assert.equal((await call(C, `/boards/${b}/versions`)).status, 200)
  const v1State = await snapshotOf(O, b)

  // change things: edit A, delete browserD, add E
  await call(O, `${url}/${ids.A}`, { text: 'A-changed' }, 'PATCH')
  live.delete('browserD')
  const extra = (await call(O, url, { type: 'ellipse', text: 'E' })).data.id
  await wait(1000)
  const v2State = await snapshotOf(O, b)
  assert.ok(v2State[extra] && !v2State.browserD)

  // restore v1 while the owner's browser is connected: the browser must end up on v1
  assert.equal((await call(E, `/boards/${b}/versions/${v1}/restore`, {})).status, 200)
  await wait()
  assert.deepEqual(await snapshotOf(O, b), v1State)
  assert.equal(live.size, Object.keys(v1State).length)
  assert.equal(live.get(ids.A).get('text').toString(), 'A')
  assert.equal(live.has(extra), false)

  // restore is undoable through the "Before restore" version
  const before = (await call(O, `/boards/${b}/versions`)).data.versions.find((v) => v.label === 'Before restore')
  assert.ok(before)
  await call(O, `/boards/${b}/versions/${before.id}/restore`, {})
  await wait()
  assert.deepEqual(await snapshotOf(O, b), v2State)

  // compaction: 60 updates with COMPACT_EVERY=25 must not stay as 60 rows
  for (let i = 0; i < 6; i++)
    await Promise.all(Array.from({ length: 10 }, (_, j) => call(O, url, { type: 'text', text: `bulk${i}-${j}` })))
  await wait(1500)
  const [{ n }] = await q('SELECT count(*)::int AS n FROM board_updates WHERE board_id=$1', [b])
  assert.ok(n < 40, `updates compacted, rows left: ${n}`)

  // hard kill after the save window, restart: nothing lost, and loading adds no duplicate rows
  const expected = await snapshotOf(O, b)
  assert.equal(Object.keys(expected).length, 3 + 1 + 60)
  closeAll()
  await wait(3000)
  const [{ n: rowsBefore }] = await q('SELECT count(*)::int AS n FROM board_updates WHERE board_id=$1', [b])
  await stop('SIGKILL')
  await start()
  assert.deepEqual(await snapshotOf(O, b), expected)
  const [{ n: rowsAfter }] = await q('SELECT count(*)::int AS n FROM board_updates WHERE board_id=$1', [b])
  assert.equal(rowsAfter, rowsBefore)

  // graceful stop right after a browser edit: in-memory edits are flushed on SIGTERM
  const live2 = open(b, O)
  await wait(1200)
  const last = new Y.Map(); last.set('type', 'sticky'); last.set('x', 9); last.set('y', 9); last.set('w', 20); last.set('h', 20)
  live2.set('lastEdit', last)
  await wait(300)
  await stop('SIGTERM')
  closeAll()
  await start()
  assert.ok((await snapshotOf(O, b)).lastEdit)
})
