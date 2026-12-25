import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Stage, Layer, Rect, Line, Circle, Label, Tag, Text, Transformer } from 'react-konva'
import ObjectNode, { LABELED } from './ObjectNode.jsx'
import TextEditor from './TextEditor.jsx'
import * as ops from '../collab/objects.js'

const TOOLS = [['select', 'V', 'Select'], ['sticky', 'S', 'Sticky'], ['rect', 'R', 'Rectangle'],
  ['ellipse', 'E', 'Ellipse'], ['text', 'T', 'Text'], ['connector', 'C', 'Connector'], ['frame', 'F', 'Frame']]
const SIZES = { sticky: [180, 180], rect: [160, 100], ellipse: [160, 100], text: [200, 40], frame: [400, 300], connector: [160, 0] }
const getSize = () => ({ width: window.innerWidth, height: window.innerHeight })
const bounds = (o) => ({ l: Math.min(o.x, o.x + o.w), r: Math.max(o.x, o.x + o.w), t: Math.min(o.y, o.y + o.h), b: Math.max(o.y, o.y + o.h) })

export default function Board({ map, objects, ready, canEdit, history, peers, onCursor, onSelection, viewRef, commentCounts = {}, onCommentObject }) {
  const can = canEdit && ready
  const [size, setSize] = useState(getSize)
  // Pan and zoom are applied straight to the Konva stage while the user moves, and kept in a ref.
  // React re-renders (only the objects near the viewport) about 12 times a second, not on every event.
  const live = useRef({ x: 0, y: 0, scale: 1 })
  const [, tick] = useState(0)
  const gridRef = useRef(null), commitTimer = useRef(null)
  const view = live.current
  const paintGrid = () => {
    const v = live.current, el = gridRef.current
    if (el) { el.style.backgroundSize = `${24 * v.scale}px ${24 * v.scale}px`; el.style.backgroundPosition = `${v.x}px ${v.y}px` }
  }
  // While the view is moving, stop Konva from redrawing its hidden hit-detection canvas on every frame
  const quiet = useRef(null)
  const interacting = (stage) => {
    const layer = stage.getLayers()[0]
    if (layer.listening()) layer.listening(false)
    clearTimeout(quiet.current)
    quiet.current = setTimeout(() => { layer.listening(true); layer.batchDraw() }, 200)
  }
  const scheduleCommit = () => {
    if (!commitTimer.current) commitTimer.current = setTimeout(() => { commitTimer.current = null; tick((n) => n + 1) }, 80)
  }
  const [tool, setTool] = useState('select')
  const [sel, setSel] = useState([])
  const [editingId, setEditingId] = useState(null)
  const [shift, setShift] = useState(false)
  const [gesture, setGesture] = useState(null)
  const nodes = useRef(new Map())
  const tr = useRef(null)
  const drag = useRef(null)
  const justDrew = useRef(false)
  const lastSent = useRef(0)

  const byId = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects])
  const selected = sel.filter((id) => byId.has(id)) // read-only users may select too (to comment)
  const editing = can && byId.get(editingId)
  // Only draw what is near the viewport (plus anything selected, being edited or dragged).
  // Frames sit behind everything else.
  const margin = 300 / view.scale
  const vl = -view.x / view.scale - margin, vt = -view.y / view.scale - margin
  const vr = vl + size.width / view.scale + 2 * margin, vb = vt + size.height / view.scale + 2 * margin
  const keep = new Set([...selected, editingId, ...(drag.current?.ids ?? [])])
  const shown = objects.filter((o) => {
    if (keep.has(o.id)) return true
    const q = bounds(o)
    return q.r >= vl && q.l <= vr && q.b >= vt && q.t <= vb
  })
  const ordered = [...shown.filter((o) => o.type === 'frame'), ...shown.filter((o) => o.type !== 'frame')]
  const simple = view.scale < 0.4 || shown.length > 250 // zoomed out or crowded: plain shapes, no text or shadows

  // tell the AI panel which sticky notes are selected, and where the viewport is
  const selKey = selected.join(',')
  useEffect(() => { onSelection?.(selKey ? selKey.split(',') : []) }, [selKey])
  if (viewRef) viewRef.current = { ...view, ...size }

  useEffect(() => {
    const onResize = () => setSize(getSize())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // resize handles for selected shapes (connectors get end-point handles instead)
  useEffect(() => {
    const t = tr.current
    if (!t) return
    t.nodes(editing ? [] : selected.filter((id) => byId.get(id).type !== 'connector')
      .map((id) => nodes.current.get(id)).filter(Boolean))
    t.getLayer()?.batchDraw()
  })

  // keyboard shortcuts
  useEffect(() => {
    const up = (e) => e.key === 'Shift' && setShift(false)
    const down = (e) => {
      if (e.key === 'Shift') setShift(true)
      if (!can || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return
      const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? history.redo() : history.undo() }
      else if (mod && k === 'y') { e.preventDefault(); history.redo() }
      else if (mod && k === 'a') { e.preventDefault(); setSel(objects.map((o) => o.id)) }
      else if (mod && k === 'd') { e.preventDefault(); duplicate() }
      else if (mod) return
      else if (k === 'delete' || k === 'backspace') remove()
      else if (k === 'escape') { setSel([]); setTool('select') }
      else if (k === 'enter' && selected.length === 1) { e.preventDefault(); edit(selected[0]) }
      else if (k.startsWith('arrow') && selected.length) {
        e.preventDefault()
        const s = e.shiftKey ? 10 : 1
        const d = { arrowleft: [-s, 0], arrowright: [s, 0], arrowup: [0, -s], arrowdown: [0, s] }[k]
        ops.patchObjects(map, Object.fromEntries(selected.map((id) => [id, { x: byId.get(id).x + d[0], y: byId.get(id).y + d[1] }])))
      } else { const t = TOOLS.find(([, key]) => key.toLowerCase() === k); if (t) setTool(t[0]) }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  })

  const edit = (id) => can && LABELED.includes(byId.get(id)?.type) && (setSel([id]), setEditingId(id))
  // each command is its own undo step, even when done quickly
  const step = (fn) => { history.stopCapturing(); const r = fn(); history.stopCapturing(); return r }
  const remove = () => { if (selected.length) step(() => { ops.deleteObjects(map, selected); setSel([]) }) }
  const duplicate = () => { if (selected.length) setSel(step(() => ops.duplicateObjects(map, selected, 24, 24))) }
  const world = (stage) => {
    const p = stage.getPointerPosition()
    return { x: (p.x - live.current.x) / live.current.scale, y: (p.y - live.current.y) / live.current.scale }
  }

  const onWheel = (e) => {
    e.evt.preventDefault()
    const stage = e.target.getStage(), p = stage.getPointerPosition(), v = live.current
    const scale = Math.min(4, Math.max(0.1, v.scale * (e.evt.deltaY > 0 ? 0.92 : 1.08)))
    const k = scale / v.scale
    live.current = { scale, x: p.x - (p.x - v.x) * k, y: p.y - (p.y - v.y) * k }
    stage.scale({ x: scale, y: scale }); stage.position({ x: live.current.x, y: live.current.y }); stage.batchDraw()
    paintGrid(); scheduleCommit(); interacting(stage)
  }
  const panning = tool === 'select' && !shift

  const onMouseDown = (e) => {
    const stage = e.target.getStage()
    justDrew.current = false
    if (!can || e.target !== stage || panning) return
    const w = world(stage)
    setGesture({ kind: tool === 'select' ? 'marquee' : 'draw', x0: w.x, y0: w.y, x1: w.x, y1: w.y })
  }
  const onMouseMove = (e) => {
    const stage = e.target.getStage()
    if (!stage.getPointerPosition()) return
    const w = world(stage)
    if (Date.now() - lastSent.current > 40) { lastSent.current = Date.now(); onCursor(w) }
    setGesture((g) => g && { ...g, x1: w.x, y1: w.y })
  }
  const onMouseUp = () => {
    const g = gesture
    if (!g) return
    justDrew.current = true
    setGesture(null)
    const dx = g.x1 - g.x0, dy = g.y1 - g.y0
    if (g.kind === 'marquee') {
      const l = Math.min(g.x0, g.x1), r = Math.max(g.x0, g.x1), t = Math.min(g.y0, g.y1), b = Math.max(g.y0, g.y1)
      const hit = objects.filter((o) => { const q = bounds(o); return q.l <= r && q.r >= l && q.t <= b && q.b >= t }).map((o) => o.id)
      setSel(shift ? [...new Set([...selected, ...hit])] : hit)
      return
    }
    const [dw, dh] = SIZES[tool]
    const tiny = Math.abs(dx) < 8 && Math.abs(dy) < 8
    const geo = tool === 'connector'
      ? (tiny ? { x: g.x0, y: g.y0, w: dw, h: dh } : { x: g.x0, y: g.y0, w: dx, h: dy })
      : tiny ? { x: g.x0 - dw / 2, y: g.y0 - dh / 2, w: dw, h: dh }
        : { x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(dx), h: Math.abs(dy) }
    history.stopCapturing()
    const id = ops.addObject(map, { type: tool, text: '', ...geo })
    history.stopCapturing()
    setSel([id])
    if (tool === 'sticky' || tool === 'text') setEditingId(id)
    setTool('select')
  }

  const press = (id, e) => {
    if (tool !== 'select') return
    e.cancelBubble = true
    const add = e.evt.shiftKey || e.evt.ctrlKey || e.evt.metaKey
    setSel((s) => (add ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : s.includes(id) ? s : [id]))
  }
  const dragStart = (id) => {
    history.stopCapturing()
    const ids = selected.includes(id) ? selected : [id]
    drag.current = { ids, start: Object.fromEntries(ids.map((i) => [i, { x: byId.get(i).x, y: byId.get(i).y }])) }
  }
  const dragMove = (id, node) => {
    const { ids, start } = drag.current
    const dx = node.x() - start[id].x, dy = node.y() - start[id].y
    ops.patchObjects(map, Object.fromEntries(ids.map((i) => [i, { x: start[i].x + dx, y: start[i].y + dy }])))
  }
  const transformEnd = () => {
    const patches = {}
    tr.current.nodes().forEach((n) => {
      const o = byId.get(n.id())
      patches[o.id] = { x: n.x(), y: n.y(), w: Math.max(10, o.w * n.scaleX()), h: Math.max(10, o.h * n.scaleY()) }
      n.scale({ x: 1, y: 1 })
    })
    history.stopCapturing(); ops.patchObjects(map, patches); history.stopCapturing()
  }

  // ObjectNode is memoised, so it gets handlers that never change and always call the latest version
  const H = useRef()
  H.current = { press, edit, dragStart, dragMove, badge: onCommentObject, dragEnd: history.stopCapturing }
  const cb = useMemo(() => ({
    onPress: (...a) => H.current.press(...a), onEdit: (...a) => H.current.edit(...a),
    onDragStart: (...a) => H.current.dragStart(...a), onDragMove: (...a) => H.current.dragMove(...a),
    onDragEnd: () => H.current.dragEnd(), onBadge: (...a) => H.current.badge?.(...a),
  }), [])
  const register = useCallback((id, n) => (n ? nodes.current.set(id, n) : nodes.current.delete(id)), [])

  const g = gesture
  const handle = (key, x, y, onMove) => (
    <Circle key={key} x={x} y={y} radius={6 / view.scale} fill="#fff" stroke="#2563eb" strokeWidth={2 / view.scale}
      draggable onDragStart={history.stopCapturing} onDragEnd={history.stopCapturing}
      onDragMove={(e) => onMove(e.target.x(), e.target.y())} />
  )
  const grid = 24 * view.scale
  return (
    <div ref={gridRef} className="h-full bg-slate-50" style={{
      cursor: tool === 'select' ? 'default' : 'crosshair',
      backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
      backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${view.x}px ${view.y}px`,
    }}>
      <Stage {...size} x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}
        draggable={panning}
        onDragMove={(e) => {
          if (e.target !== e.target.getStage()) return
          live.current = { ...live.current, x: e.target.x(), y: e.target.y() }
          paintGrid(); scheduleCommit(); interacting(e.target)
        }}
        onDragEnd={(e) => e.target === e.target.getStage() && tick((n) => n + 1)}
        onWheel={onWheel} onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseUp={onMouseUp}
        onMouseLeave={() => onCursor(null)}
        onClick={(e) => {
          if (justDrew.current) { justDrew.current = false; return }
          if (e.target === e.target.getStage() && !shift) setSel([])
        }}>
        <Layer>
          {ordered.map((o) => (
            <ObjectNode key={o.id} o={o} canDrag={can && tool === 'select'} simple={simple} register={register}
              badge={commentCounts[o.id]} {...cb} />
          ))}
          {can && <Transformer ref={tr} rotateEnabled={false} flipEnabled={false} ignoreStroke
            anchorSize={9} borderStroke="#2563eb" anchorStroke="#2563eb"
            boundBoxFunc={(a, b) => (b.width < 20 || b.height < 20 ? a : b)} onTransformEnd={transformEnd} />}
          {can && selected.map((id) => byId.get(id)).filter((o) => o.type === 'connector').flatMap((o) => [
            handle(o.id + 'a', o.x, o.y, (x, y) => ops.patchObjects(map, { [o.id]: { x, y, w: o.x + o.w - x, h: o.y + o.h - y } })),
            handle(o.id + 'b', o.x + o.w, o.y + o.h, (x, y) => ops.patchObjects(map, { [o.id]: { w: x - o.x, h: y - o.y } })),
          ])}
          {g && (tool === 'connector' && g.kind === 'draw'
            ? <Line points={[g.x0, g.y0, g.x1, g.y1]} stroke="#2563eb" dash={[6, 4]} listening={false} />
            : <Rect x={Math.min(g.x0, g.x1)} y={Math.min(g.y0, g.y1)} width={Math.abs(g.x1 - g.x0)} height={Math.abs(g.y1 - g.y0)}
              stroke="#2563eb" dash={[6, 4]} fill={g.kind === 'marquee' ? 'rgba(37,99,235,0.08)' : undefined} listening={false} />)}
        </Layer>
        <Layer listening={false}>
          {peers.filter((p) => p.cursor).map((p) => (
            <Label key={p.id} x={p.cursor.x} y={p.cursor.y} scaleX={1 / view.scale} scaleY={1 / view.scale}>
              <Tag fill={p.color} pointerDirection="up" pointerWidth={10} pointerHeight={12} cornerRadius={4} />
              <Text text={p.name} fill="#fff" fontSize={12} padding={4} />
            </Label>
          ))}
        </Layer>
      </Stage>

      {editing && map.get(editing.id)?.get('text') && (
        <TextEditor key={editing.id} ytext={map.get(editing.id).get('text')}
          onChange={(v) => ops.setObjectText(map, editing.id, v)}
          onBlur={() => { history.stopCapturing(); setEditingId(null) }}
          style={{ left: view.x + editing.x * view.scale, top: view.y + editing.y * view.scale,
            width: editing.w, height: editing.h, transform: `scale(${view.scale})`, transformOrigin: 'top left' }} />
      )}

      {can && (
        <div role="toolbar" className="fixed bottom-6 left-1/2 flex -translate-x-1/2 gap-1 bg-white p-1 shadow">
          {TOOLS.map(([id, key, label]) => (
            <button key={id} title={`${label} (${key})`} aria-pressed={tool === id} onClick={() => setTool(id)}
              className={`px-3 py-2 ${tool === id ? 'bg-slate-900 text-white' : ''}`}>{label}</button>
          ))}
          <span className="mx-1 w-px bg-slate-300" />
          <button disabled={!history.canUndo} onClick={history.undo} title="Undo (Ctrl+Z)" className="px-3 py-2 disabled:opacity-40">Undo</button>
          <button disabled={!history.canRedo} onClick={history.redo} title="Redo (Ctrl+Shift+Z)" className="px-3 py-2 disabled:opacity-40">Redo</button>
          <button disabled={!selected.length} onClick={duplicate} title="Duplicate (Ctrl+D)" className="px-3 py-2 disabled:opacity-40">Duplicate</button>
          <button disabled={!selected.length} onClick={remove} title="Delete (Del)" className="px-3 py-2 text-red-600 disabled:opacity-40">Delete</button>
        </div>
      )}
    </div>
  )
}
