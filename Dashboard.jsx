import { useCallback, useEffect, useState } from 'react'
import { api, logout } from '../api.js'
import NotificationBell from './NotificationBell.jsx'

const ROLES = ['owner', 'editor', 'commenter', 'viewer']
const btn = 'bg-slate-900 px-3 py-2 text-white'

function Create({ label, onCreate }) {
  return (
    <form className="my-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); onCreate(e.target.name_.value); e.target.reset() }}>
      <input name="name_" placeholder={label} required className="border p-2" />
      <button className={btn}>Create</button>
    </form>
  )
}

function Members({ id, run }) {
  const [members, setMembers] = useState([])
  const [link, setLink] = useState('')
  const load = useCallback(() => api(`/workspaces/${id}/members`).then(setMembers), [id])
  useEffect(() => { load() }, [load])
  const change = (userId, role) => run(async () => {
    await api(`/workspaces/${id}/members/${userId}`, role && { role }, role ? 'PATCH' : 'DELETE')
    await load()
  })
  const invite = (e) => {
    e.preventDefault()
    const body = Object.fromEntries(new FormData(e.target))
    run(async () => {
      const { token } = await api(`/workspaces/${id}/invitations`, body)
      setLink(`${location.origin}/?invite=${token}`)
    })
  }
  return (
    <details className="mt-2" onToggle={load}>
      <summary>Members and invites</summary>
      {members.map((m) => (
        <div key={m.id} className="flex gap-2 py-1">
          <span className="flex-1">{m.email}</span>
          {m.email === sessionStorage.getItem('email') ? <span>{m.role} (you)</span> : <>
            <select aria-label={`Role of ${m.email}`} value={m.role} onChange={(e) => change(m.id, e.target.value)}>
              {ROLES.map((r) => <option key={r}>{r}</option>)}
            </select>
            <button onClick={() => change(m.id)} className="text-red-600">Remove</button>
          </>}
        </div>
      ))}
      <form onSubmit={invite} className="mt-2 flex flex-wrap gap-2">
        <input name="email" type="email" placeholder="Email to invite" required className="border p-2" />
        <select name="role" defaultValue="viewer" className="border">{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        <button className={btn}>Get invite link</button>
      </form>
      {link && <p className="break-all text-sm">Send this link to them: {link}</p>}
    </details>
  )
}

export default function Dashboard() {
  const [list, setList] = useState([])
  const [error, setError] = useState('')
  const load = useCallback(() => api('/workspaces').then(setList), [])
  const run = (fn) => fn().then(() => setError(''), (e) => setError(e.message))
  useEffect(() => { load() }, [load])
  const create = (path, name) => run(async () => { await api(path, { name }); await load() })
  return (
    <main className="mx-auto h-full max-w-2xl overflow-auto p-6">
      <div className="flex justify-between">
        <h1 className="text-2xl font-semibold">Your workspaces</h1>
        <div className="flex gap-4"><NotificationBell /><button onClick={logout} className="underline">Log out</button></div>
      </div>
      <p role="alert" className="text-red-600">{error}</p>
      <Create label="New workspace name" onCreate={(n) => create('/workspaces', n)} />
      {list.map((w) => (
        <section key={w.id} className="mt-4 border p-4">
          <h2 className="font-semibold">{w.name} ({w.role})</h2>
          {w.boards.map((b) => <a key={b.id} href={`/?board=${b.id}`} className="block text-blue-700 underline">{b.name}</a>)}
          {w.role === 'owner' && <>
            <Create label="New board name" onCreate={(n) => create(`/workspaces/${w.id}/boards`, n)} />
            <Members id={w.id} run={run} />
          </>}
        </section>
      ))}
    </main>
  )
}
