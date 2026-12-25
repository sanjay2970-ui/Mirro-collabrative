// Starts its own server (port 1302) with AI_PROVIDER=mock, so no API key or network is needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

const BASE = 'http://localhost:1302'
const wait = (ms = 700) => new Promise((r) => setTimeout(r, ms))
let child
const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const res = await fetch(`${BASE}/api${path}`, { method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  const t = await res.text()
  return { status: res.status, data: /^[\[{]/.test(t) ? JSON.parse(t) : t }
}
const providers = []
const browser = (board, token) => {
  const doc = new Y.Doc()
  providers.push(new HocuspocusProvider({ url: 'ws://localhost:1302/collab', name: board, token, document: doc }))
  return { objects: doc.getMap('objects'), ops: doc.getMap('aiOps') }
}
const all = (b) => [...b.objects].map(([id, m]) => ({ id, ...m.toJSON() }))
const ofType = (b, t) => all(b).filter((o) => o.type === t)

async function runJob(token, board, kind, body) {
  const r = await call(token, `/boards/${board}/ai/${kind}`, body)
  assert.equal(r.status, 202, JSON.stringify(r.data))
  const progress = new Set()
  for (let i = 0; i < 100; i++) {
    const j = (await call(token, `/boards/${board}/ai/jobs/${r.data.job}`)).data
    progress.add(j.progress)
    if (j.status !== 'running') return { ...j, progress }
    await wait(100)
  }
  throw new Error('job did not finish')
}

test('AI facilitator', async (t) => {
  child = spawn('node', ['src/index.js'], { stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, PORT: '1302', EVAL_MODE: 'true', AI_PROVIDER: 'mock', AI_RATE_LIMIT_PER_MIN: '15' } })
  await new Promise((res) => child.stdout.on('data', (d) => String(d).includes('Mirro server on') && res()))
  t.after(() => { providers.forEach((p) => p.destroy()); child.kill('SIGKILL') })

  const s = (await call('', '/eval/session', {})).data
  const board = s.board_id, O = s.owner_token, E = s.editor_token, C = s.commenter_token, V = s.viewer_token
  const bo = browser(board, O), bv = browser(board, V) // two open browsers: owner and read-only viewer
  await wait(1500)
  const post = (token, f) => call(token, `/boards/${board}/objects`, f)
  const texts = ['Fix login bug', 'Reset password email', 'New pricing page copy', 'Landing page headline', 'Buy bananas']
  const ids = []
  for (const [i, text] of texts.entries()) ids.push((await post(E, { type: 'sticky', x: i * 50, y: 10, w: 180, h: 180, text })).data.id)
  await wait()
  const before = Object.fromEntries(ids.map((id) => [id, { x: bo.objects.get(id).get('x'), y: bo.objects.get(id).get('y') }]))

  // ---- A: clustering
  assert.equal((await call(C, `/boards/${board}/ai/cluster`, { noteIds: ids })).status, 403)
  assert.equal((await call(V, `/boards/${board}/ai/cluster`, { noteIds: ids })).status, 403)
  assert.equal((await call(E, `/boards/${board}/ai/cluster`, { noteIds: [ids[0]] })).status, 400)
  assert.equal((await call(E, `/boards/${board}/ai/cluster`, { noteIds: 'x' })).status, 400)
  const missing = await runJob(E, board, 'cluster', { noteIds: ['a', 'b'] })
  assert.equal(missing.status, 'failed'); assert.match(missing.error, /at least 2 sticky notes/)

  const c1 = await runJob(E, board, 'cluster', { noteIds: ids })
  assert.equal(c1.status, 'done', c1.error)
  await wait()
  for (const b of [bo, bv]) { // both browsers got the result, including the read-only viewer
    const frames = ofType(b, 'frame')
    assert.deepEqual(frames.map((f) => f.text).sort(), ['Authentication', 'Marketing', 'Other'])
    const inside = (note, label) => {
      const f = frames.find((x) => x.text === label), n = all(b).find((o) => o.id === note)
      return n.x >= f.x && n.x + n.w <= f.x + f.w && n.y >= f.y && n.y + n.h <= f.y + f.h
    }
    assert.ok(inside(ids[0], 'Authentication') && inside(ids[1], 'Authentication'))
    assert.ok(inside(ids[2], 'Marketing') && inside(ids[3], 'Marketing') && inside(ids[4], 'Other'))
    assert.equal([...b.ops.values()].filter((o) => o.get('kind') === 'cluster').length, 1)
  }

  // undo: any editor, never commenter/viewer, once; later manual moves are respected
  const op1 = [...bv.ops.keys()][0]
  for (const tok of [C, V]) assert.equal((await call(tok, `/boards/${board}/ai/ops/${op1}/undo`, {})).status, 403)
  assert.equal((await call(E, `/boards/${board}/ai/ops/${op1}/undo`, {})).status, 204)
  await wait()
  for (const b of [bo, bv]) {
    assert.equal(ofType(b, 'frame').length, 0)
    for (const id of ids) assert.deepEqual({ x: b.objects.get(id).get('x'), y: b.objects.get(id).get('y') }, before[id])
    assert.equal(b.ops.get(op1).get('undone'), true)
  }
  assert.equal((await call(O, `/boards/${board}/ai/ops/${op1}/undo`, {})).status, 409)
  await runJob(E, board, 'cluster', { noteIds: ids })
  await call(E, `/boards/${board}/objects/${ids[0]}`, { x: 9999 }, 'PATCH') // someone moves a note after the AI
  await wait()
  const op2 = [...bv.ops.entries()].find(([, m]) => !m.get('undone'))[0]
  assert.equal((await call(O, `/boards/${board}/ai/ops/${op2}/undo`, {})).status, 204)
  await wait()
  assert.equal(bv.objects.get(ids[0]).get('x'), 9999, 'a later manual move is kept')
  assert.equal(bv.objects.get(ids[1]).get('x'), before[ids[1]].x)

  // ---- B: diagram
  const count = () => all(bo).length
  const base = count()
  const d = await runJob(E, board, 'diagram', { prompt: 'Draw the architecture of a URL shortener.', origin: { x: 1000, y: 500 } })
  assert.equal(d.status, 'done', d.error)
  await wait()
  for (const b of [bo, bv]) {
    const o = all(b).slice()
    const boxes = o.filter((x) => x.type === 'rect' || x.type === 'ellipse')
    assert.equal(boxes.length, 6)
    assert.equal(o.filter((x) => x.type === 'connector').length, 6, 'dangling and self arrows were dropped')
    assert.equal(o.filter((x) => x.type === 'text').length, 4, 'edge labels are text objects')
    assert.ok(boxes.some((x) => x.text === 'Database' && x.type === 'ellipse'))
    for (const x of o) for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isFinite(x[k]))
    for (const [i, a] of boxes.entries()) for (const c of boxes.slice(i + 1))
      assert.ok(a.x + a.w <= c.x || c.x + c.w <= a.x || a.y + a.h <= c.y || c.y + c.h <= a.y, `${a.text} overlaps ${c.text}`)
    const fr = o.find((x) => x.type === 'frame' && /URL/.test(x.text))
    assert.ok(Math.abs(fr.x + fr.w / 2 - 1000) <= 1 && Math.abs(fr.y + fr.h / 2 - 500) <= 1, 'centred on the viewport')
  }
  assert.equal((await call(V, `/boards/${board}/objects`)).data.objects.length, count(), 'REST sees the same objects')
  const op3 = [...bv.ops.entries()].find(([, m]) => m.get('kind') === 'diagram')[0]
  assert.equal((await call(E, `/boards/${board}/ai/ops/${op3}/undo`, {})).status, 204)
  await wait()
  assert.equal(count(), base)

  // ---- failures leave the board untouched
  const ops = bo.ops.size
  const f1 = await runJob(E, board, 'diagram', { prompt: 'FAIL_API url shortener', origin: { x: 0, y: 0 } })
  assert.equal(f1.status, 'failed'); assert.match(f1.error, /AI service failed/)
  const f2 = await runJob(E, board, 'diagram', { prompt: 'BAD_JSON', origin: { x: 0, y: 0 } })
  assert.equal(f2.status, 'failed'); assert.match(f2.error, /could not be used/)
  const f3 = await runJob(E, board, 'cluster', { noteIds: ids.slice(0, 2).map(() => 'x').concat('y') })
  assert.equal(f3.status, 'failed')
  await wait(400)
  assert.equal(count(), base); assert.equal(bo.ops.size, ops)
  assert.equal((await call(E, `/boards/${board}/ai/diagram`, { prompt: '' })).status, 400)

  // ---- progress is visible, and a second job on the same board is refused
  const slow = await call(E, `/boards/${board}/ai/diagram`, { prompt: 'SLOW tiny flow', origin: { x: 0, y: 0 } })
  assert.equal(slow.status, 202)
  assert.equal((await call(O, `/boards/${board}/ai/summary`, {})).status, 409)
  const seen = new Set()
  for (;;) {
    const j = (await call(E, `/boards/${board}/ai/jobs/${slow.data.job}`)).data
    seen.add(j.progress)
    if (j.status !== 'running') break
    await wait(100)
  }
  assert.ok([...seen].some((p) => p > 0 && p < 100), 'intermediate progress was reported')
  assert.equal((await call(O, `/boards/${board}/ai/jobs/${slow.data.job}`)).status, 404, 'jobs belong to who started them')

  // ---- C: summary
  for (const text of ['Decision: use Postgres', 'Action: Priya writes the migration', 'Pending: confirm budget'])
    await post(E, { type: 'sticky', x: 3000, y: 0, text })
  await wait()
  const sum = await runJob(O, board, 'summary', {})
  assert.equal(sum.status, 'done', sum.error)
  assert.deepEqual(sum.result.decisions, ['use Postgres'])
  assert.deepEqual(sum.result.pending, ['confirm budget'])
  assert.equal(sum.result.action_items[0].task, 'Priya writes the migration')
  await wait()
  const shared = [...bv.ops.values()].filter((m) => m.get('kind') === 'summary')
  assert.equal(shared.length, 1, 'the viewer sees the editor\'s summary in the shared document')
  const opsBefore = bv.ops.size
  const mine = await runJob(V, board, 'summary', {}) // viewers may ask, but the result stays private
  assert.equal(mine.status, 'done')
  await wait(400)
  assert.equal(bv.ops.size, opsBefore)
  const s2 = (await call('', '/eval/session', {})).data
  const empty = await runJob(s2.owner_token, s2.board_id, 'summary', {})
  assert.equal(empty.status, 'failed'); assert.match(empty.error, /nothing to summarize/)

  // ---- cost control: each user gets a limited number of AI requests per minute
  let limited = 0
  for (let i = 0; i < 20; i++)
    if ((await call(s2.owner_token, `/boards/${s2.board_id}/ai/diagram`, { prompt: '' })).status === 429) limited++
  assert.ok(limited > 0, 'rate limit applies')
})
