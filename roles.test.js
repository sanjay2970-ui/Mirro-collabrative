// Needs the server running: npm run dev, then npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

const BASE = process.env.TEST_URL || 'http://localhost:1234'
const wait = (ms = 700) => new Promise((r) => setTimeout(r, ms))
const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  })
  const text = await res.text()
  return { status: res.status, data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text }
}
const providers = []
const open = (name, token) => {
  const doc = new Y.Doc()
  const p = new HocuspocusProvider({ url: BASE.replace('http', 'ws') + '/collab', name, token, document: doc,
    onAuthenticationFailed: () => (p.denied = true) })
  providers.push(p)
  p.map = doc.getMap('notes')
  return p
}

test('all four roles', async (t) => {
  t.after(() => providers.forEach((p) => p.destroy()))
  const run = Date.now()
  const users = {}
  for (const r of ['owner', 'editor', 'commenter', 'viewer', 'outsider']) {
    const res = await call('', '/signup', { name: r, email: `${r}${run}@test.dev`, password: 'password123' })
    assert.equal(res.status, 201)
    users[r] = res.data
  }
  const tok = (r) => users[r].token
  const ws = (await call(tok('owner'), '/workspaces', { name: 'T' })).data.id
  const board = (await call(tok('owner'), `/workspaces/${ws}/boards`, { name: 'B' })).data.id
  for (const role of ['editor', 'commenter', 'viewer']) {
    const inv = await call(tok('owner'), `/workspaces/${ws}/invitations`, { email: users[role].user.email, role })
    const path = `/invitations/${inv.data.token}/accept`
    assert.equal((await call(tok('outsider'), path, {})).status, 403)
    assert.equal((await call(tok(role), path, {})).status, 204)
  }

  for (const r of ['editor', 'commenter', 'viewer']) {
    assert.equal((await call(tok(r), `/workspaces/${ws}/boards`, { name: 'x' })).status, 403)
    assert.equal((await call(tok(r), `/workspaces/${ws}/invitations`, { email: 'a@b.c', role: 'owner' })).status, 403)
    assert.equal((await call(tok(r), `/workspaces/${ws}/members/${users[r].user.id}`, { role: 'owner' }, 'PATCH')).status, 403)
  }
  for (const [r, status] of [['owner', 201], ['editor', 201], ['commenter', 201], ['viewer', 403], ['outsider', 403]])
    assert.equal((await call(tok(r), `/boards/${board}/comments`, { body: 'hi' })).status, status, r)
  assert.equal((await call(tok('outsider'), `/boards/${board}`)).status, 403)
  assert.equal((await call('bad', `/boards/${board}`)).status, 401)

  const c = Object.fromEntries(Object.keys(users).map((r) => [r, open(board, tok(r))]))
  await wait(1500)
  for (const r of ['owner', 'editor', 'commenter', 'viewer']) c[r].map.set(r, 'written')
  await wait()
  const fresh = open(board, tok('owner'))
  await wait()
  assert.deepEqual([...fresh.map.keys()].sort(), ['editor', 'owner'])
  assert.equal(c.viewer.map.get('owner'), 'written') // read-only users still receive
  assert.equal(c.outsider.denied, true)
  assert.equal(c.outsider.map.size, 0)

  // Downgrade a connected editor
  await call(tok('owner'), `/workspaces/${ws}/members/${users.editor.user.id}`, { role: 'viewer' }, 'PATCH')
  await wait(4000)
  c.editor.map.set('after-downgrade', 'x')
  await wait()
  assert.equal(fresh.map.has('after-downgrade'), false)
})
