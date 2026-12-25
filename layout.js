// Turns validated AI answers into canvas objects. The AI never chooses coordinates.

// Frames laid out in rows from the top-left of the selected notes; notes arranged inside each frame
export function clusterLayout(notes, groups) {
  const x0 = Math.min(...notes.map((n) => n.x)), y0 = Math.min(...notes.map((n) => n.y))
  const PAD = 20, TITLE = 48, GAP = 40, MAX_W = 1800
  const create = [], move = {}
  let x = x0, y = y0, rowH = 0
  for (const g of groups) {
    const cw = Math.max(...g.notes.map((n) => n.w)), ch = Math.max(...g.notes.map((n) => n.h))
    const cols = Math.min(3, g.notes.length), rows = Math.ceil(g.notes.length / cols)
    const w = cols * (cw + PAD) + PAD, h = TITLE + rows * (ch + PAD) + PAD
    if (x > x0 && x - x0 + w > MAX_W) { x = x0; y += rowH + GAP; rowH = 0 }
    create.push({ type: 'frame', x, y, w, h, text: g.label })
    g.notes.forEach((n, i) => {
      move[n.id] = { x: x + PAD + (i % cols) * (cw + PAD), y: y + TITLE + Math.floor(i / cols) * (ch + PAD) }
    })
    x += w + GAP
    rowH = Math.max(rowH, h)
  }
  return { create, move }
}

// Left-to-right layers: an arrow goes from an earlier layer to a later one (loops are ignored for layering)
const W = 170, H = 70, GX = 110, GY = 40
const edgePoint = (r, toward) => {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = toward.x - cx, dy = toward.y - cy
  const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity)
  return { x: Math.round(cx + dx * t), y: Math.round(cy + dy * t) }
}

export function diagramLayout({ title, nodes, edges }, origin) {
  const idx = new Map(nodes.map((n, i) => [n.id, i]))
  const adj = nodes.map(() => [])
  edges.forEach((e) => adj[idx.get(e.from)].push(idx.get(e.to)))
  const color = nodes.map(() => 0), back = new Set()
  const dfs = (u) => {
    color[u] = 1
    for (const v of adj[u]) { if (color[v] === 1) back.add(`${u}>${v}`); else if (color[v] === 0) dfs(v) }
    color[u] = 2
  }
  nodes.forEach((_, i) => color[i] || dfs(i))
  const layer = nodes.map(() => 0)
  for (let pass = 0; pass < nodes.length; pass++)
    for (const e of edges) {
      const u = idx.get(e.from), v = idx.get(e.to)
      if (!back.has(`${u}>${v}`) && layer[v] < layer[u] + 1) layer[v] = layer[u] + 1
    }
  const cols = []
  nodes.forEach((_, i) => (cols[layer[i]] ??= []).push(i))
  const row = new Map()
  cols.forEach((col, L) => {
    if (L > 0) { // order by the average row of the nodes pointing at it, to reduce crossings
      const avg = (i) => {
        const ps = edges.filter((e) => idx.get(e.to) === i && layer[idx.get(e.from)] === L - 1).map((e) => row.get(idx.get(e.from)))
        return ps.length ? ps.reduce((a, b) => a + b) / ps.length : Infinity
      }
      col.sort((a, b) => (avg(a) - avg(b)) || 0)
    }
    col.forEach((i, r) => row.set(i, r))
  })
  let rects = nodes.map((n, i) => ({ ...n, w: W, h: H, x: layer[i] * (W + GX), y: (row.get(i) - (cols[layer[i]].length - 1) / 2) * (H + GY) }))
  const M = 40, TITLE = 44
  const minX = Math.min(...rects.map((r) => r.x)) - M, maxX = Math.max(...rects.map((r) => r.x + r.w)) + M
  const minY = Math.min(...rects.map((r) => r.y)) - M - TITLE, maxY = Math.max(...rects.map((r) => r.y + r.h)) + M
  const dx = origin.x - (minX + maxX) / 2, dy = origin.y - (minY + maxY) / 2 // centre on the viewport
  rects = rects.map((r) => ({ ...r, x: Math.round(r.x + dx), y: Math.round(r.y + dy) }))
  const create = [{ type: 'frame', x: Math.round(minX + dx), y: Math.round(minY + dy), w: Math.round(maxX - minX), h: Math.round(maxY - minY), text: title }]
  for (const r of rects) create.push({ type: r.shape, x: r.x, y: r.y, w: r.w, h: r.h, text: r.label })
  for (const e of edges) {
    const a = rects[idx.get(e.from)], b = rects[idx.get(e.to)]
    const p = edgePoint(a, { x: b.x + b.w / 2, y: b.y + b.h / 2 }), q = edgePoint(b, { x: a.x + a.w / 2, y: a.y + a.h / 2 })
    create.push({ type: 'connector', x: p.x, y: p.y, w: q.x - p.x, h: q.y - p.y, text: '' })
    if (e.label) create.push({ type: 'text', x: Math.round((p.x + q.x) / 2 - 60), y: Math.round((p.y + q.y) / 2 - 30), w: 120, h: 28, text: e.label })
  }
  return { create, move: {} }
}
