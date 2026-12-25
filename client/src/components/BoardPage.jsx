import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Board from './Board.jsx'
import VersionPanel from './VersionPanel.jsx'
import AiPanel from './AiPanel.jsx'
import CommentsPanel from './CommentsPanel.jsx'
import NotificationBell from './NotificationBell.jsx'
import ConnectionBanner from './ConnectionBanner.jsx'
import { useBoard } from '../collab/useBoard.js'
import { api, getToken, getUserId } from '../api.js'

const focusThread = Number(new URLSearchParams(location.search).get('thread')) || null // from a notification link

export default function BoardPage({ boardId }) {
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [comments, setComments] = useState([])
  const [members, setMembers] = useState([])
  const [panel, setPanel] = useState(focusThread ? 'comments' : null) // 'comments' | 'ai' | 'history'
  const [picked, setPicked] = useState([])      // ids selected on the canvas
  const [focusObj, setFocusObj] = useState(null) // object whose comment badge was clicked
  const [now, setNow] = useState(Date.now())
  const viewRef = useRef(null)
  const loadComments = useCallback(() => api(`/boards/${boardId}/comments`).then((c) => {
    setComments(c)
    window.dispatchEvent(new Event('mirro:notify')) // the bell refreshes its unread count
  }, (e) => e.offline || setComments([])), [boardId])
  const { notesMap, notes, status, synced, session, peers, history, setCursor,
    localReady, unsynced, scope, online, offlineSince, retryNow, aiOps } = useBoard(boardId, getToken(), loadComments)

  // The board's name and your role are cached, so a board opened while the server is
  // unreachable still works. The server re-checks the role on every reconnect.
  const cacheKey = `mirro:info:${getUserId()}:${boardId}`
  useEffect(() => {
    api(`/boards/${boardId}`).then((b) => {
      setInfo(b); setError(''); localStorage.setItem(cacheKey, JSON.stringify(b))
    }, (e) => {
      const cached = e.offline && localStorage.getItem(cacheKey)
      if (cached) { setInfo(JSON.parse(cached)); setError(''); return }
      if (!e.offline) localStorage.removeItem(cacheKey)
      setInfo(null); setError(e.message)
    })
    api(`/boards/${boardId}/members`).then(setMembers, () => {})
    loadComments()
  }, [boardId, session, loadComments, cacheKey])

  useEffect(() => {
    if (!offlineSince) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [offlineSince])

  const byId = useMemo(() => new Map(notes.map((o) => [o.id, o])), [notes])
  const enriched = useMemo(() => comments.map((c) => {
    const o = byId.get(c.object_id)
    return { ...c, objectLabel: !c.object_id ? '' : o ? `${o.type}${o.text ? ` "${o.text.slice(0, 30)}"` : ''}` : 'an object that was deleted' }
  }), [comments, byId])
  const counts = useMemo(() => {
    const out = {}
    for (const c of comments) if (c.object_id && !c.parent_id) {
      const e = (out[c.object_id] ??= { open: 0, total: 0 })
      e.total++; if (!c.resolved_at) e.open++
    }
    return out
  }, [comments])

  if (error) return <p className="p-6">{error}. <a href="/" className="underline">Back to workspaces</a></p>
  if (!info) return <p className="p-6">Loading board</p>

  const offline = !online || status !== 'connected'
  const label = offline ? (status === 'connecting' && online ? 'Connecting' : 'Offline, saving on this device')
    : synced && unsynced === 0 ? 'Connected' : 'Syncing'
  const offlineSecs = offlineSince ? Math.max(0, Math.floor((now - offlineSince) / 1000)) : null
  const rejected = !offline && scope === 'readonly' && unsynced > 0
  const toggle = (name) => setPanel(panel === name ? null : name)
  const targetId = focusObj ?? (picked.length === 1 ? picked[0] : null)
  const target = byId.get(targetId) ? { id: targetId, type: byId.get(targetId).type } : null
  const openThreads = comments.filter((c) => !c.parent_id && !c.resolved_at).length
  return (
    <>
      <Board map={notesMap} objects={notes} ready={synced || localReady} canEdit={['owner', 'editor'].includes(info.role)}
        history={history} peers={peers} onCursor={setCursor} viewRef={viewRef}
        onSelection={(ids) => { setPicked(ids); setFocusObj(null) }}
        commentCounts={counts} onCommentObject={(id) => { setFocusObj(id); setPanel('comments') }} />
      <div className="fixed top-4 left-4 flex gap-3 bg-white px-3 py-2 text-sm shadow">
        <a href="/" className="underline">Workspaces</a>
        <b>{info.name}</b>
        <span role="status">{label}, {info.role}</span>
        {peers.map((p) => <span key={p.id} style={{ color: p.color }} title="Collaborator">● {p.name}</span>)}
        <button onClick={() => navigator.clipboard.writeText(location.href)} className="underline">Copy link</button>
        <button onClick={() => toggle('ai')} className="underline">AI</button>
        <button onClick={() => toggle('history')} className="underline">History</button>
        <button onClick={() => toggle('comments')} className="underline">Comments ({openThreads})</button>
        <NotificationBell />
      </div>
      <ConnectionBanner offlineSecs={offlineSecs} rejected={rejected} retryNow={retryNow} />
      {panel === 'ai' && <AiPanel boardId={boardId} role={info.role} viewRef={viewRef} aiOps={aiOps}
        selection={picked.filter((id) => byId.get(id)?.type === 'sticky')} />}
      {panel === 'history' && <VersionPanel boardId={boardId} canWrite={['owner', 'editor'].includes(info.role)} />}
      {panel === 'comments' && <CommentsPanel boardId={boardId} role={info.role} comments={enriched} members={members}
        target={target} focusThread={focusThread} reload={loadComments} />}
    </>
  )
}
