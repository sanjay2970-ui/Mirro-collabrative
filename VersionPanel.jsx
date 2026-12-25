import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'

export default function VersionPanel({ boardId, canWrite }) {
  const [versions, setVersions] = useState([])
  const [error, setError] = useState('')
  const load = useCallback(() => api(`/boards/${boardId}/versions`).then((d) => setVersions(d.versions), (e) => setError(e.message)), [boardId])
  useEffect(() => { load() }, [load])
  const run = (p) => p.then(() => { setError(''); return load() }, (e) => setError(e.message))

  const save = (e) => {
    e.preventDefault()
    const form = e.target
    run(api(`/boards/${boardId}/versions`, { label: form.label.value }).then(() => form.reset()))
  }
  const restore = (v) => {
    if (confirm('Restore this version? Everyone on the board will see the change. You can undo it from "Before restore".'))
      run(api(`/boards/${boardId}/versions/${v.id}/restore`, {}))
  }
  return (
    <aside className="fixed top-16 left-4 bottom-4 flex w-72 flex-col bg-white p-3 shadow">
      <h2 className="mb-2 font-semibold">Version history</h2>
      {canWrite && (
        <form onSubmit={save} className="mb-2 flex gap-2">
          <input name="label" maxLength={100} placeholder="Name this version" className="min-w-0 flex-1 border p-2" />
          <button className="underline">Save</button>
        </form>
      )}
      <p role="alert" className="text-red-600">{error}</p>
      <ul className="flex-1 overflow-auto">
        {versions.map((v) => (
          <li key={v.id} className="mb-2 border-b pb-2">
            <div><b>{v.label || (v.kind === 'auto' ? 'Automatic snapshot' : 'Saved version')}</b></div>
            <div className="text-sm text-slate-600">{new Date(v.created_at).toLocaleString()}{v.author ? `, ${v.author}` : ''}</div>
            {canWrite && <button onClick={() => restore(v)} className="underline">Restore</button>}
          </li>
        ))}
        {!versions.length && <li>No versions yet</li>}
      </ul>
    </aside>
  )
}
