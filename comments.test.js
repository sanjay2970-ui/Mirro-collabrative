// Starts its own server (port 1303). Covers every role for comments, threads, mentions, notifications.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

const BASE = 'http://localhost:1303'
const wait = (ms = 600) => new Promise((r) => setTimeout(r, ms))
const call = async (token, path, body, method = body !== undefined ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, { method, body: body !== undefined ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  const t = await res.text()
  return { status: res.status, data: /^[\[{]/.test(t) ? JSON.parse(t) : t }
}

test('comments, mentions, notifications and permissions', async (t) => {
  const child = spawn('node', ['src/index.js'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT: '1303', EVAL_MODE: 'true' } })
  await new Promise((res) => child.stdout.on('data', (d) => String(d).includes('Mirro server on') && res()))
  const live = []
  t.after(() => { live.forEach((p) => p.destroy()); child.kill('SIGKILL') })

  const s = (await call('', '/eval/session', {})).data
  const board = s.board_id, tok = { owner: s.owner_token, editor: s.editor_token, commenter: s.commenter_token, viewer: s.viewer_token }
  const out = (await call('', '/signup', { name: 'outsider', email: `out${Date.now()}@test.dev`, password: 'password123' })).data.token
  const id = Object.fromEntries((await call(tok.owner, `/boards/${board}/members`)).data.map((m) => [m.name, m.id]))
  const C = `/boards/${board}/comments`
  const obj = (await call(tok.owner, `/boards/${board}/objects`, { type: 'sticky', text: 'Design' })).data.id
  const inbox = async (who) => (await call(tok[who], '/notifications')).data

  // a connected browser is told when comments change
  let pings = 0
  live.push(new HocuspocusProvider({ url: 'ws://localhost:1303/collab', name: board, token: tok.owner, document: new Y.Doc(),
    onStateless: ({ payload }) => payload === 'comments' && pings++ }))
  await wait(1200)

  // who may comment, who may read
  for (const [who, status] of [['owner', 201], ['editor', 201], ['commenter', 201], ['viewer', 403]])
    assert.equal((await call(tok[who], C, { body: `hi from ${who}`, objectId: obj })).status, status, who)
  assert.equal((await call(out, C, { body: 'x' })).status, 403)
  assert.equal((await call(out, C)).status, 403)
  assert.equal((await call(out, `/boards/${board}/members`)).status, 403)
  for (const who of ['owner', 'editor', 'commenter', 'viewer']) assert.equal((await call(tok[who], C)).status, 200, who)
  assert.ok(pings >= 3, 'browsers are told about new comments')

  // validation
  assert.equal((await call(tok.editor, C, { body: '' })).status, 400)
  assert.equal((await call(tok.editor, C, { body: 'x'.repeat(1001) })).status, 400)
  assert.equal((await call(tok.editor, C, { body: 'x', objectId: 'nope' })).status, 404)
  assert.equal((await call(tok.editor, C, { body: 'x', parentId: 999999 })).status, 404)
  assert.equal((await call(tok.editor, C, { body: 'x', mentions: ['not-a-uuid'] })).status, 400)
  const outId = JSON.parse(Buffer.from(out.split('.')[1], 'base64url')).sub
  assert.equal((await call(tok.editor, C, { body: 'x', mentions: [outId] })).status, 400, 'cannot mention non-members')

  // thread with mentions and replies
  const R = (await call(tok.editor, C, { body: '@viewer @commenter please review', objectId: obj, mentions: [id.viewer, id.commenter] })).data.id
  const r1 = (await call(tok.commenter, C, { body: 'Looks good', parentId: R })).data.id
  assert.equal((await call(tok.commenter, C, { body: 'nested', parentId: r1 })).status, 400, 'replies attach to the first comment')
  const list = (await call(tok.viewer, C)).data
  const root = list.find((c) => c.id === R), reply = list.find((c) => c.id === r1)
  assert.equal(root.parent_id, null); assert.equal(reply.parent_id, R); assert.equal(reply.object_id, obj, 'reply keeps the object')
  assert.deepEqual(root.mentions.map((m) => m.name).sort(), ['commenter', 'viewer'])
  assert.ok(Date.parse(root.created_at) <= Date.parse(reply.created_at), 'timestamps are in order')
  assert.equal(root.name, 'editor')

  // notifications and unread counts
  let n = await inbox('viewer')
  assert.equal(n.unread, 1); assert.equal(n.notifications[0].kind, 'mention')
  assert.equal(n.notifications[0].actor, 'editor'); assert.equal(n.notifications[0].thread_id, R)
  assert.equal((await inbox('commenter')).unread, 1, 'mentioned')
  n = await inbox('editor')
  assert.equal(n.unread, 1); assert.equal(n.notifications[0].kind, 'reply'); assert.equal(n.notifications[0].actor, 'commenter')
  assert.equal((await inbox('owner')).notifications.filter((x) => x.thread_id === R).length, 0, 'not involved, not notified')
  await call(tok.owner, C, { body: '@editor thanks', parentId: R, mentions: [id.editor] })
  n = await inbox('editor'); assert.equal(n.unread, 2); assert.equal(n.notifications[0].kind, 'mention', 'a mention beats a reply')
  assert.equal((await inbox('commenter')).unread, 2, 'thread participants hear about replies')
  assert.equal((await inbox('viewer')).unread, 1, 'only mentioned, not a participant')

  // read state belongs to its owner
  const viewerIds = (await inbox('viewer')).notifications.map((x) => x.id)
  const commenterIds = (await inbox('commenter')).notifications.map((x) => x.id)
  await call(tok.viewer, '/notifications/read', { ids: commenterIds }); assert.equal((await inbox('commenter')).unread, 2)
  await call(tok.viewer, '/notifications/read', { ids: viewerIds }); assert.equal((await inbox('viewer')).unread, 0)
  await call(tok.commenter, '/notifications/read', {}); assert.equal((await inbox('commenter')).unread, 0)
  assert.equal((await call(tok.viewer, '/notifications/read', { ids: 'all' })).status, 400)

  // resolve: owner or thread starter only
  const P = `${C}/${R}`
  for (const who of ['commenter', 'viewer']) assert.equal((await call(tok[who], P, { resolved: true }, 'PATCH')).status, 403, who)
  assert.equal((await call(tok.editor, `${C}/${r1}`, { resolved: true }, 'PATCH')).status, 400, 'a reply is not a thread')
  assert.equal((await call(tok.owner, P, { resolved: true }, 'PATCH')).status, 204)
  let got = (await call(tok.viewer, C)).data.find((c) => c.id === R)
  assert.ok(got.resolved_at); assert.equal(got.resolved_by, 'owner')
  assert.equal((await inbox('editor')).notifications[0].kind, 'resolved')
  assert.equal((await call(tok.editor, P, { resolved: false }, 'PATCH')).status, 204, 'the starter can reopen')
  assert.equal((await call(tok.editor, P, { resolved: true }, 'PATCH')).status, 204)
  await call(tok.commenter, C, { body: 'one more thing', parentId: R }) // replying reopens
  assert.equal((await call(tok.viewer, C)).data.find((c) => c.id === R).resolved_at, null)

  // delete: own comment, or anything for the owner
  assert.equal((await call(tok.commenter, `${C}/${R}`, undefined, 'DELETE')).status, 403)
  assert.equal((await call(tok.viewer, `${C}/${r1}`, undefined, 'DELETE')).status, 403)
  assert.equal((await call(tok.commenter, `${C}/${r1}`, undefined, 'DELETE')).status, 204)
  assert.equal((await call(tok.owner, `${C}/${R}`, undefined, 'DELETE')).status, 204)
  const left = (await call(tok.owner, C)).data
  assert.ok(!left.some((c) => c.id === R || c.parent_id === R), 'replies go with their thread')
  assert.ok(!(await inbox('editor')).notifications.some((x) => x.thread_id === R), 'and so do their notifications')

  // losing access hides everything, including notifications
  await call(tok.editor, C, { body: '@viewer final note', objectId: obj, mentions: [id.viewer] })
  assert.equal((await inbox('viewer')).unread, 1)
  const [ws] = (await call(tok.owner, '/workspaces')).data.filter((w) => w.name.startsWith('eval-'))
  assert.equal((await call(tok.owner, `/workspaces/${ws.id}/members/${id.viewer}`, undefined, 'DELETE')).status, 204)
  n = await inbox('viewer')
  assert.equal(n.unread, 0); assert.equal(n.notifications.length, 0)
  assert.equal((await call(tok.viewer, C)).status, 403)
})
