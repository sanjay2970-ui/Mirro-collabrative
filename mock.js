import { AiError } from './provider.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const GROUPS = { Authentication: /login|password|auth|sign/i, Marketing: /pricing|landing|headline|copy/i }

// Fake model for tests and demos. It also misbehaves on purpose (bad ids, bad edges)
// so the validators are exercised. Magic words in the input: SLOW, FAIL_API, BAD_JSON.
export async function mockModel(tool, input) {
  const blob = JSON.stringify(input)
  if (blob.includes('SLOW')) await sleep(1500)
  if (blob.includes('FAIL_API')) throw new AiError(502, 'The AI service failed. Try again.')
  if (blob.includes('BAD_JSON')) return { clusters: 'nope', nodes: 7, summary: 12 }

  if (tool === 'group_notes') {
    const clusters = Object.entries(GROUPS).map(([label, re]) =>
      ({ label, note_ids: input.notes.filter((n) => re.test(n.text)).map((n) => n.id) })).filter((c) => c.note_ids.length)
    clusters[0]?.note_ids.unshift('n999', clusters[0].note_ids[0]) // unknown id and a duplicate
    return { clusters }
  }
  if (tool === 'draw_diagram') {
    const url = /url short/i.test(input.request)
    const nodes = url
      ? [['client', 'Client'], ['lb', 'Load Balancer'], ['api', 'API Server'], ['cache', 'Cache (Redis)'], ['db', 'Database'], ['ids', 'ID Generator']]
      : [['a', 'Start'], ['b', 'Middle'], ['c', 'End']]
    const edges = url
      ? [['client', 'lb', 'HTTPS'], ['lb', 'api'], ['api', 'cache', 'lookup'], ['api', 'db', 'on miss'], ['api', 'ids'], ['db', 'cache', 'refill'],
        ['client', 'ghost'], ['api', 'api']]
      : [['a', 'b'], ['b', 'c']]
    return {
      title: url ? 'URL shortener architecture' : 'Flow',
      nodes: nodes.map(([id, label], i) => ({ id, label, shape: url && id === 'db' ? 'ellipse' : 'rect' })),
      edges: edges.map(([from, to, label]) => ({ from, to, label })),
    }
  }
  const texts = (input.items ?? []).map((i) => i.text)
  const pick = (re) => texts.filter((t) => re.test(t)).map((t) => t.replace(re, '').trim())
  return {
    summary: `The board has ${texts.length} items and ${input.comments?.length ?? 0} comments.`,
    decisions: pick(/^decision:/i),
    action_items: pick(/^action:/i).map((task) => ({ task, owner: task.split(' ')[0] })),
    pending: pick(/^pending:/i),
  }
}
