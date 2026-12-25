import { useEffect, useRef, useState } from 'react'
import { api, getUserId } from '../api.js'

const stamp = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

// text with the @Name of mentioned people in bold
function Body({ c }) {
  let parts = [c.body]
  for (const m of c.mentions) {
    parts = parts.flatMap((p) => (typeof p !== 'string' ? [p] : p.split(`@${m.name}`).flatMap((s, i, a) =>
      (i < a.length - 1 ? [s, <b key={`${m.id}${i}${s.length}`} className="text-blue-700">@{m.name}</b>] : [s]))))
  }
  return <p className="break-words whitespace-pre-wrap">{parts}</p>
}

function Composer({ members, placeholder, onSend }) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState({}) // "@Name" -> user id
  const [busy, setBusy] = useState(false)
  const typing = /@([^@\n]{0,30})$/.exec(text)
  const options = typing ? members.filter((u) => u.name.toLowerCase().startsWith(typing[1].toLowerCase())).slice(0, 5) : []
  const pick = (u) => { setText(text.replace(/@([^@\n]{0,30})$/, `@${u.name} `)); setPicked({ ...picked, [`@${u.name}`]: u.id }) }
  const send = async (e) => {
    e.preventDefault()
    setBusy(true)
    const mentions = Object.entries(picked).filter(([tag]) => text.includes(tag)).map(([, id]) => id)
    if (await onSend(text.trim(), mentions)) { setText(''); setPicked({}) }
    setBusy(false)
  }
  return (
    <form onSubmit={send} className="relative mt-1">
      {options.length > 0 && (
        <ul role="listbox" className="absolute bottom-full mb-1 w-full bg-white shadow">
          {options.map((u) => <li key={u.id}><button type="button" onClick={() => pick(u)} className="block w-full p-1 text-left hover:bg-blue-50">@{u.name}</button></li>)}
        </ul>
      )}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} required placeholder={placeholder}
        className="w-full border p-2 text-sm" />
      <button disabled={busy || !text.trim()} className="underline disabled:opacity-40">Send</button>
    </form>
  )
}

export default function CommentsPanel({ boardId, role, comments, members, target, focusThread, reload }) {
  const me = getUserId()
  const [onlyObject, setOnlyObject] = useState(true)
  const [showResolved, setShowResolved] = useState(false)
  const [replyTo, setReplyTo] = useState(null)
  const [error, setError] = useState('')
  const focusRef = useRef(null)
  const canComment = role !== 'viewer'
  useEffect(() => { focusRef.current?.scrollIntoView({ block: 'center' }) }, [focusThread, comments.length])

  const act = async (fn) => { setError(''); try { await fn(); await reload(); return true } catch (e) { setError(e.message); return false } }
  const post = (body, mentions, extra) => act(() => api(`/boards/${boardId}/comments`, { body, mentions, ...extra }))
  const roots = comments.filter((c) => !c.parent_id)
  const visible = roots.filter((r) => (showResolved || !r.resolved_at || r.id === focusThread) && (!target || !onlyObject || r.object_id === target.id))
  const canDelete = (c) => role === 'owner' || (canComment && c.user_id === me)

  const Item = ({ c }) => (
    <div className="mb-2">
      <div className="text-xs text-slate-600"><b className="text-slate-900">{c.name}</b> · <time dateTime={c.created_at}>{stamp(c.created_at)}</time></div>
      <Body c={c} />
      {canDelete(c) && <button className="text-xs text-red-600 underline" onClick={() => act(() => api(`/boards/${boardId}/comments/${c.id}`, undefined, 'DELETE'))}>Delete</button>}
    </div>
  )
  return (
    <aside className="fixed top-16 right-4 bottom-4 flex w-80 flex-col bg-white p-3 text-sm shadow">
      <h2 className="font-semibold">Comments</h2>
      <div className="my-1 flex flex-wrap gap-3">
        {target && <label><input type="checkbox" checked={onlyObject} onChange={(e) => setOnlyObject(e.target.checked)} /> Only this {target.type}</label>}
        <label><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved</label>
      </div>
      <p role="alert" className="text-red-600">{error}</p>
      <div className="flex-1 overflow-auto">
        {visible.map((r) => (
          <section key={r.id} ref={r.id === focusThread ? focusRef : null}
            className={`mb-3 border p-2 ${r.id === focusThread ? 'border-blue-500' : ''} ${r.resolved_at ? 'bg-slate-50 text-slate-500' : ''}`}>
            {r.object_id && <div className="text-xs">On: {r.objectLabel}</div>}
            <Item c={r} />
            {comments.filter((c) => c.parent_id === r.id).map((c) => <div key={c.id} className="ml-3 border-l pl-2"><Item c={c} /></div>)}
            {r.resolved_at && <div className="text-xs">Resolved by {r.resolved_by}, {stamp(r.resolved_at)}</div>}
            <div className="flex gap-3">
              {canComment && <button className="underline" onClick={() => setReplyTo(replyTo === r.id ? null : r.id)}>Reply</button>}
              {canComment && (role === 'owner' || r.user_id === me) && (
                <button className="underline" onClick={() => act(() => api(`/boards/${boardId}/comments/${r.id}`, { resolved: !r.resolved_at }, 'PATCH'))}>
                  {r.resolved_at ? 'Reopen' : 'Resolve'}
                </button>
              )}
            </div>
            {replyTo === r.id && <Composer members={members} placeholder="Reply (type @ to mention)"
              onSend={async (b, m) => (await post(b, m, { parentId: r.id })) && (setReplyTo(null), true)} />}
          </section>
        ))}
        {!visible.length && <p>No threads here yet.</p>}
      </div>
      {canComment
        ? <Composer members={members} placeholder={target ? `Comment on this ${target.type} (type @ to mention)` : 'Comment on the board (type @ to mention)'}
            onSend={(b, m) => post(b, m, target ? { objectId: target.id } : {})} />
        : <p className="mt-2 text-slate-600">You can read comments but not write them.</p>}
    </aside>
  )
}
