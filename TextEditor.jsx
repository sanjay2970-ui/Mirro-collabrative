import { useEffect, useRef } from 'react'
import { ORIGIN } from '../collab/objects.js'

// Where a caret at index i ends up after a remote change (a Yjs delta)
const mapIndex = (delta, i) => {
  let old = 0, out = i
  for (const d of delta) {
    if (d.retain) old += d.retain
    else if (d.insert) { if (old <= i) out += d.insert.length }
    else if (d.delete) { if (old + d.delete <= i) out -= d.delete; else if (old < i) out -= i - old; old += d.delete }
  }
  return out
}

// A text box bound directly to a Y.Text. It is NOT controlled by React state: when someone else
// types, Yjs updates the box in the same instant, so what you see and what Yjs holds never
// disagree, and fast typing from several people loses nothing.
export default function TextEditor({ ytext, onChange, onBlur, style }) {
  const ref = useRef(null)
  useEffect(() => {
    const ta = ref.current
    ta.value = ytext.toString()
    ta.focus()
    const remote = (event, txn) => {
      if (txn.origin === ORIGIN) return // my own typing: the box already shows it
      const a = mapIndex(event.delta, ta.selectionStart), b = mapIndex(event.delta, ta.selectionEnd)
      ta.value = ytext.toString()
      ta.setSelectionRange(a, b)
    }
    ytext.observe(remote)
    return () => ytext.unobserve(remote)
  }, [ytext])
  return (
    <textarea ref={ref} aria-label="Object text" onInput={(e) => onChange(e.target.value)} onBlur={onBlur}
      onKeyDown={(e) => e.key === 'Escape' && e.target.blur()}
      className="fixed resize-none bg-white p-3.5 text-base text-slate-800 outline-2 outline-blue-600" style={style} />
  )
}
