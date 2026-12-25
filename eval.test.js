// Needs the server running with EVAL_MODE=true, then: npm run test:eval
import test from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

const BASE = process.env.TEST_URL || 'http://localhost:1234'
const wait = (ms = 700) => new Promise((r) => setTimeout(r, ms))
const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
  })
  const text = await res.text()
  return { status: res.status, data: text.startsWith('{') ? JSON.parse(text) : text }
}

test('eval hooks', async (t) => {
  const s = (await call('', '/eval/session', {})).data
  assert.deepEqual(Object.keys(s).sort(), ['board_id', 'commenter_token', 'editor_token', 'owner_token', 'viewer_token'])
  const { board_id: b, owner_token: O, editor_token: E, commenter_token: C, viewer_token: V } = s
  const url = `/boards/${b}/objects`
  const sticky = { type: 'sticky', x: 100, y: 100, w: 200, h: 100, text: 'Example' }

  const doc = new Y.Doc()
  const browser = new HocuspocusProvider({ url: BASE.replace('http', 'ws') + '/collab', name: b, token: V, document: doc })
  t.after(() => browser.destroy())
  const live = doc.getMap('objects')
  await wait(1200)

  // roles
  assert.equal((await call(V, url, sticky)).status, 403)
  assert.equal((await call(C, url, sticky)).status, 403)
  assert.equal((await call(null, url)).status, 401)
  assert.equal((await call(V, url)).status, 200)
  assert.equal((await call(C, url)).status, 200)
  assert.equal((await call(E, url, { type: 'nope' })).status, 400)

  // POST reaches the open browser, GET returns the exact shape
  const created = await call(O, url, sticky)
  assert.deepEqual(Object.keys(created.data), ['id'])
  await wait()
  assert.equal(live.get(created.data.id).get('text').toString(), 'Example')
  const list = (await call(V, url)).data
  assert.deepEqual(list.objects, [{ id: created.data.id, ...sticky }])

  // PATCH reaches the browser; blocked roles change nothing
  const id = created.data.id
  assert.equal((await call(E, `${url}/${id}`, { x: 5, text: 'Edited' }, 'PATCH')).status, 200)
  await wait()
  assert.equal(live.get(id).get('x'), 5)
  assert.equal(live.get(id).get('text').toString(), 'Edited')
  for (const tok of [C, V]) assert.equal((await call(tok, `${url}/${id}`, { x: 999 }, 'PATCH')).status, 403)
  assert.equal((await call(E, `${url}/nope`, { x: 1 }, 'PATCH')).status, 404)
  await wait(300)
  assert.equal(live.get(id).get('x'), 5)

  // concurrency: 40 creates from two users, plus 20 patches to different fields of one object
  const types = ['rect', 'ellipse', 'text', 'connector', 'frame']
  const posts = Array.from({ length: 40 }, (_, i) =>
    call(i % 2 ? O : E, url, { type: types[i % 5], x: i, y: i, w: 50, h: 50, text: `n${i}` }))
  const patches = Array.from({ length: 20 }, (_, i) =>
    call(i % 2 ? O : E, `${url}/${id}`, i % 2 ? { y: 1000 + i } : { w: 300 + i }, 'PATCH'))
  const results = await Promise.all([...posts, ...patches])
  assert.ok(results.every((r) => r.status < 300))
  await wait(1000)
  const ids = new Set(results.slice(0, 40).map((r) => r.data.id))
  assert.equal(ids.size, 40)
  assert.equal((await call(O, url)).data.objects.length, 41)
  assert.equal(live.size, 41) // the connected browser has everything too
  assert.equal(live.get(id).get('y'), 1019)
  assert.equal(live.get(id).get('w'), 318)

  // persistence: still there when no browser is connected
  browser.destroy()
  await wait(500)
  assert.equal((await call(O, url)).data.objects.length, 41)
})
