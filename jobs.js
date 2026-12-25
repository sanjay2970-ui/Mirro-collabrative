import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { q } from '../db.js'
import { hocuspocus } from '../collab.js'
import { listObjects, parse, buildObject } from '../objects.js'
import { fail } from '../auth.js'
import { askModel, aiEnabled, AiError } from './provider.js'
import { cluster, diagram, summary } from './tasks.js'
import { clusterLayout, diagramLayout } from './layout.js'

// Jobs live in memory (single server). One AI job at a time per board.
const jobs = new Map(), running = new Set()
setInterval(() => { for (const [id, j] of jobs) if (Date.now() - j.startedAt > 600_000) jobs.delete(id) }, 60_000).unref()

export function getJob(boardId, userId, id) {
  const j = jobs.get(id)
  if (!j || j.boardId !== boardId || j.userId !== userId) return null
  return { status: j.status, stage: j.stage, progress: j.progress, error: j.error, result: j.result }
}

const finite = (v) => (Number.isFinite(v) && Math.abs(v) < 1e7 ? v : 0)
export function startJob(kind, { boardId, userId, role, body }) {
  if (!aiEnabled()) throw new AiError(503, 'AI is not configured on this server')
  const canWrite = ['owner', 'editor'].includes(role)
  if (kind !== 'summary' && !canWrite) fail(403, 'Your role cannot change the board')
  let args = {}
  if (kind === 'cluster') {
    const ids = body?.noteIds
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 60 || ids.some((i) => typeof i !== 'string')) fail(400, 'Select 2 to 60 sticky notes')
    args = { ids: [...new Set(ids)] }
  } else if (kind === 'diagram') {
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
    if (!prompt || prompt.length > 500) fail(400, 'Describe the diagram in 1 to 500 characters')
    args = { prompt, origin: { x: finite(body.origin?.x), y: finite(body.origin?.y) } }
  }
  if (running.has(boardId)) fail(409, 'An AI task is already running on this board')
  running.add(boardId)
  const job = { id: randomUUID(), boardId, userId, status: 'running', stage: 'Starting', progress: 0, startedAt: Date.now() }
  jobs.set(job.id, job)
  const step = (stage, progress) => Object.assign(job, { stage, progress })
  ;({ cluster: runCluster, diagram: runDiagram, summary: runSummary })[kind](job, args, canWrite, step)
    .then((result) => Object.assign(job, { status: 'done', stage: 'Done', progress: 100, result }))
    .catch((e) => {
      console.error(`AI ${kind} failed:`, e.message)
      Object.assign(job, { status: 'failed', error: e instanceof AiError || e.status ? e.message : 'Something went wrong. Try again.' })
    })
    .finally(() => running.delete(boardId))
  return job.id
}

const withDoc = async (boardId, userId, fn) => {
  const conn = await hocuspocus.openDirectConnection(boardId, { userId }) // the live document
  try { return await fn(conn) } finally { await conn.disconnect() }
}
const userName = async (id) => (await q('SELECT name FROM users WHERE id=$1', [id]))[0]?.name ?? 'Someone'

// Record of what the AI did, kept in the shared document so everyone sees it and can undo it
function writeOp(doc, id, f) {
  const ops = doc.getMap('aiOps'), m = new Y.Map()
  m.set('kind', f.kind); m.set('title', f.title); m.set('by', f.by); m.set('at', Date.now()); m.set('undone', false)
  m.set('created', JSON.stringify(f.created ?? [])); m.set('moved', JSON.stringify(f.moved ?? {}))
  if (f.result) m.set('result', JSON.stringify(f.result))
  ops.set(id, m)
  const old = [...ops].sort((a, b) => a[1].get('at') - b[1].get('at'))
  while (old.length > 30) ops.delete(old.shift()[0])
}

// All changes of one AI task go into ONE Yjs transaction: everyone gets them together, or not at all
async function applyPlan(job, kind, title, plan) {
  const objs = plan.create.map((f) => parse(f, true)) // same rules as the REST API: bad objects never reach the board
  const by = await userName(job.userId), opId = randomUUID(), created = [], moved = {}
  await withDoc(job.boardId, job.userId, (conn) => conn.transact((doc) => {
    const map = doc.getMap('objects')
    for (const f of objs) { const id = randomUUID(); map.set(id, buildObject(f)); created.push(id) }
    for (const [id, to] of Object.entries(plan.move)) {
      const o = map.get(id)
      if (!o || !Number.isFinite(to.x) || !Number.isFinite(to.y)) continue // note was deleted meanwhile
      moved[id] = { from: { x: o.get('x') ?? 0, y: o.get('y') ?? 0 }, to }
      o.set('x', to.x); o.set('y', to.y)
    }
    writeOp(doc, opId, { kind, title, by, created, moved })
  }))
  return { op: opId, created: created.length, moved: Object.keys(moved).length }
}

async function runCluster(job, { ids }, _w, step) {
  step('Reading the notes', 10)
  const all = await listObjects(job.boardId, job.userId)
  const notes = ids.map((id) => all.find((o) => o.id === id && o.type === 'sticky' && o.text.trim())).filter(Boolean)
  if (notes.length < 2) throw new AiError(400, 'Select at least 2 sticky notes that have text')
  const alias = new Map(notes.map((n, i) => [`n${i + 1}`, n])) // short ids are easier for the model
  step('Asking the AI to find themes', 30)
  const raw = await askModel({ system: cluster.system, tool: cluster.tool,
    input: { notes: [...alias].map(([id, n]) => ({ id, text: n.text.slice(0, 300) })) } })
  step('Checking the answer', 70)
  const groups = cluster.validate(raw, new Set(alias.keys()))
  step('Updating the board', 85)
  const plan = clusterLayout(notes, groups.map((g) => ({ label: g.label, notes: g.ids.map((a) => alias.get(a)) })))
  return applyPlan(job, 'cluster', `Grouped ${notes.length} notes into ${groups.length} themes`, plan)
}

async function runDiagram(job, { prompt, origin }, _w, step) {
  step('Asking the AI to design the diagram', 30)
  const raw = await askModel({ system: diagram.system, tool: diagram.tool, input: { request: prompt } })
  step('Checking the answer', 70)
  const d = diagram.validate(raw)
  step('Updating the board', 85)
  return applyPlan(job, 'diagram', `Diagram: ${d.title}`, diagramLayout(d, origin))
}

async function runSummary(job, _args, canWrite, step) {
  step('Reading the board', 10)
  const objs = await listObjects(job.boardId, job.userId)
  const frames = objs.filter((o) => o.type === 'frame')
  const inside = (o, f) => o.x + o.w / 2 >= f.x && o.x + o.w / 2 <= f.x + f.w && o.y + o.h / 2 >= f.y && o.y + o.h / 2 <= f.y + f.h
  const items = objs.filter((o) => o.type !== 'connector' && o.type !== 'frame' && o.text.trim()).slice(0, 200).map((o) => {
    const f = frames.find((fr) => fr.text && inside(o, fr))
    return { type: o.type, text: o.text.slice(0, 300), ...(f && { group: f.text.slice(0, 60) }) }
  })
  const comments = (await q('SELECT body FROM comments WHERE board_id=$1 ORDER BY id DESC LIMIT 50', [job.boardId])).map((c) => c.body.slice(0, 300))
  if (!items.length && !comments.length) throw new AiError(400, 'The board has nothing to summarize yet')
  step('Asking the AI to summarize', 30)
  const raw = await askModel({ system: summary.system, tool: summary.tool, input: { items, comments } })
  step('Checking the answer', 70)
  const result = summary.validate(raw)
  if (canWrite) { // editors share the summary with everyone through the document; others get a private copy
    step('Saving to the board', 85)
    const by = await userName(job.userId)
    await withDoc(job.boardId, job.userId, (conn) => conn.transact((doc) =>
      writeOp(doc, randomUUID(), { kind: 'summary', title: 'Board summary', by, result })))
  }
  return result
}

// Any editor can undo any AI change. Moved notes go back only if nobody moved them since.
export async function undoOp(boardId, userId, opId) {
  let outcome = 404
  await withDoc(boardId, userId, (conn) => conn.transact((doc) => {
    const op = doc.getMap('aiOps').get(opId)
    if (!op) return
    if (op.get('undone')) { outcome = 409; return }
    const objects = doc.getMap('objects')
    for (const id of JSON.parse(op.get('created'))) objects.delete(id)
    for (const [id, { from, to }] of Object.entries(JSON.parse(op.get('moved')))) {
      const o = objects.get(id)
      if (o && o.get('x') === to.x && o.get('y') === to.y) { o.set('x', from.x); o.set('y', from.y) }
    }
    op.set('undone', true)
    outcome = 200
  }))
  if (outcome === 404) fail(404, 'AI change not found')
  if (outcome === 409) fail(409, 'Already undone')
}
