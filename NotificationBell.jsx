import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.js'

const TEXT = {
  mention: (n) => `${n.actor} mentioned you in ${n.board_name}`,
  reply: (n) => `${n.actor} replied in a thread you are in (${n.board_name})`,
  resolved: (n) => `${n.actor} resolved your thread in ${n.board_name}`,
}

export default function NotificationBell() {
  const [data, setData] = useState({ unread: 0, notifications: [] })
  const [open, setOpen] = useState(false)
  const load = useCallback(() => api('/notifications').then(setData, () => {}), [])
  useEffect(() => {
    load()
    const t = setInterval(load, 30_000) // also refreshed whenever a board reports new comments
    window.addEventListener('mirro:notify', load)
    return () => { clearInterval(t); window.removeEventListener('mirro:notify', load) }
  }, [load])

  const go = async (n) => {
    await api('/notifications/read', { ids: [n.id] }).catch(() => {})
    location.href = `/?board=${n.board_id}&thread=${n.thread_id}`
  }
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} aria-label={`Notifications, ${data.unread} unread`} className="underline">
        Notifications{data.unread > 0 && <span className="ml-1 rounded bg-red-600 px-1.5 text-white">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-2 max-h-96 w-80 overflow-auto bg-white p-2 text-sm shadow">
          <div className="mb-1 flex justify-between">
            <b>Notifications</b>
            <button className="underline" onClick={() => api('/notifications/read', {}).then(load)}>Mark all read</button>
          </div>
          {data.notifications.map((n) => (
            <button key={n.id} onClick={() => go(n)} className={`mb-1 block w-full p-2 text-left ${n.read_at ? 'text-slate-500' : 'bg-blue-50'}`}>
              <div>{TEXT[n.kind](n)}</div>
              <div className="truncate">{n.snippet}</div>
              <div className="text-xs text-slate-500">{new Date(n.created_at).toLocaleString()}</div>
            </button>
          ))}
          {!data.notifications.length && <p className="p-2">Nothing yet</p>}
        </div>
      )}
    </div>
  )
}
