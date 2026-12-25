// Benchmark: cold-load a board with 2000 objects. Server must be running; run from server/.
// Conditions: server, PostgreSQL and this script on one machine; each measured board is
// freshly seeded and not loaded in server memory; stored as 1 snapshot + 90 small updates;
// each object has 5 fields + ~50 characters of text; 1 warm-up run discarded, 5 measured.
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { pool } from '../src/db.js'
import { record, flush, createSnapshot, loadInto } from '../src/store.js'

const BASE = process.env.TEST_URL || 'http://localhost:1234'
const N = Number(process.env.BENCH_OBJECTS) || 2000
const TAIL = 90, RUNS = 5
const call = async (token, path, body) => {
  const res = await fetch(`${BASE}/api${path}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  return res.json()
}
const email = `bench${Date.now()}@test.dev`
const { token } = await call('', '/signup', { name: 'bench', email, password: 'password123' })
const { id: ws } = await call(token, '/workspaces', { name: 'bench' })

async function seed() {
  const { id } = await call(token, `/workspaces/${ws}/boards`, { name: 'bench' })
  const doc = new Y.Doc()
  doc.on('update', (u) => record(id, u))
  const map = doc.getMap('objects')
  doc.transact(() => {
    for (let i = 0; i < N; i++) {
      const o = new Y.Map()
      Object.entries({ type: 'sticky', x: i % 50 * 210, y: Math.floor(i / 50) * 120, w: 200, h: 100 })
        .forEach(([k, v]) => o.set(k, v))
      o.set('text', new Y.Text(`Object ${i}: lorem ipsum dolor sit amet consectetur`))
      map.set(`o${i}`, o)
    }
  })
  await flush(id)
  await createSnapshot(id, { kind: 'auto', label: 'bench base' })
  for (let t = 0; t < TAIL; t++) {
    doc.transact(() => { for (let k = 0; k < 3; k++) map.get(`o${(t * 37 + k * 11) % N}`).set('x', t) })
    await flush(id)
  }
  return id
}

const serverLoad = async (id) => {
  const t0 = performance.now(); const d = new Y.Doc(); await loadInto(d, id)
  if (d.getMap('objects').size !== N) throw new Error('wrong size')
  return performance.now() - t0
}
const endToEnd = (id) => new Promise((resolve, reject) => {
  const t0 = performance.now(); const d = new Y.Doc()
  const p = new HocuspocusProvider({ url: BASE.replace('http', 'ws') + '/collab', name: id, token, document: d,
    onAuthenticationFailed: () => reject(new Error('auth failed')),
    onSynced: () => { const ms = performance.now() - t0; p.destroy()
      d.getMap('objects').size === N ? resolve(ms) : reject(new Error('wrong size')) } })
})

await endToEnd(await seed()) // warm-up
const A = [], B = []
for (let i = 0; i < RUNS; i++) { const id = await seed(); A.push(await serverLoad(id)); B.push(await endToEnd(id)) }
const row = (n, a) => { const s = [...a].sort((x, y) => x - y)
  console.log(`${n}: min ${s[0].toFixed(0)} ms, median ${s[2].toFixed(0)} ms, max ${s.at(-1).toFixed(0)} ms`) }
console.log(`${N} objects, snapshot + ${TAIL} updates, ${RUNS} runs`)
row('storage load (DB read + rebuild)', A)
row('browser connect to synced   ', B)
await pool.end()
if (Math.max(...B) >= 2000) { console.log('FAIL: target is under 2000 ms'); process.exit(1) }
console.log('PASS: under 2000 ms')
