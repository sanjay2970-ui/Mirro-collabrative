import { useEffect, useRef, useState } from 'react'
import * as Y from 'yjs'
import { createUndoManager } from './objects.js'
import { openBoard } from './connection.js'
import { getUserId } from '../api.js'

const socketProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
const URL = import.meta.env.VITE_WS_URL || (import.meta.env.DEV
  ? 'ws://localhost:1234/collab'
  : `${socketProtocol}//${location.host}/collab`)
const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d']
const colorFor = (s) => COLORS[Math.abs([...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % COLORS.length]

export function useBoard(boardId, token, onComments) {
  const [notesMap, setNotesMap] = useState(null)
  const [notes, setNotes] = useState([])
  const [status, setStatus] = useState('connecting')
  const [synced, setSynced] = useState(false)
  const [session, setSession] = useState(0)
  const [peers, setPeers] = useState([])
  const [stacks, setStacks] = useState({ canUndo: false, canRedo: false })
  const [localReady, setLocalReady] = useState(false) // offline copy loaded from IndexedDB
  const [unsynced, setUnsynced] = useState(0)         // local changes the server has not confirmed
  const [scope, setScope] = useState(null)            // 'read-write' or 'readonly', from the server
  const [aiOps, setAiOps] = useState([])
  const [online, setOnline] = useState(navigator.onLine)
  const [offlineSince, setOfflineSince] = useState(null)
  const um = useRef(null)
  const awareness = useRef(null)
  const conn = useRef(null)

  useEffect(() => {
    setLocalReady(false)
    const doc = new Y.Doc()
    const map = doc.getMap('objects')
    if (new URLSearchParams(location.search).has('e2e')) window.__mirro = { doc, map } // test hook (needs ?e2e in the URL)
    // Keep one plain object per canvas object and rebuild only the ones a change touched, so a
    // single move costs one toJSON() instead of 2,000. Updates are batched into one React render.
    const cache = new Map()
    let timer = null
    const plain = (id, m) => ({ id, type: 'sticky', w: 180, h: 180, text: '', ...m.toJSON() })
    const flush = () => { timer = null; setNotes([...cache.values()]) }
    const schedule = () => { timer ??= setTimeout(flush, 16) }
    const full = () => { cache.clear(); for (const [id, m] of map) cache.set(id, plain(id, m)); schedule() }
    const read = (events) => {
      const ids = new Set()
      for (const e of events) { if (e.path.length === 0) e.keysChanged.forEach((k) => ids.add(k)); else ids.add(e.path[0]) }
      for (const id of ids) { const m = map.get(id); if (m) cache.set(id, plain(id, m)); else cache.delete(id) }
      schedule()
    }
    map.observeDeep(read)
    full()
    // log of AI changes (shared with everyone through the document)
    const aiMap = doc.getMap('aiOps')
    const readAi = () => setAiOps([...aiMap].map(([id, m]) => {
      const j = m.toJSON()
      return { id, ...j, result: j.result ? JSON.parse(j.result) : null }
    }).sort((a, b) => b.at - a.at))
    aiMap.observeDeep(readAi)

    const undo = createUndoManager(map)
    const syncStacks = () => setStacks({ canUndo: undo.undoStack.length > 0, canRedo: undo.redoStack.length > 0 })
    const evs = ['stack-item-added', 'stack-item-popped', 'stack-cleared']
    evs.forEach((e) => undo.on(e, syncStacks))
    um.current = undo

    const c = openBoard({
      url: URL, boardId, token, userKey: getUserId(), doc,
      onAuthenticated: ({ scope }) => { setScope(scope); setSession((s) => s + 1) },
      onAuthenticationFailed: () => setSession((s) => s + 1),
      onStateless: () => onComments(),
      onStatus: ({ status }) => { setStatus(status); if (status !== 'connected') setSynced(false) },
      onSynced: () => setSynced(true),
      onUnsyncedChanges: ({ number }) => setUnsynced(number),
    })
    conn.current = c
    c.local.whenSynced.then(() => setLocalReady(true))
    const aw = c.provider.awareness
    awareness.current = aw
    const name = sessionStorage.getItem('name') || 'Guest'
    aw.setLocalStateField('user', { name, color: colorFor(String(aw.clientID)) })
    const readPeers = () => setPeers([...aw.getStates()]
      .filter(([id, s]) => id !== aw.clientID && s.user)
      .map(([id, s]) => ({ id, ...s.user, cursor: s.cursor })))
    aw.on('change', readPeers)
    setNotesMap(map)

    return () => {
      aw.off('change', readPeers)
      evs.forEach((e) => undo.off(e, syncStacks))
      undo.destroy()
      clearTimeout(timer)
      map.unobserveDeep(read)
      aiMap.unobserveDeep(readAi)
      c.destroy()
      doc.destroy()
    }
  }, [boardId, token, onComments])

  // when did we last lose the connection? (null while connected)
  useEffect(() => { setOfflineSince((t) => (status === 'connected' ? null : t ?? Date.now())) }, [status])

  // the browser reports the network is back: don't wait for the next retry
  useEffect(() => {
    const on = () => { setOnline(true); conn.current?.retryNow() }
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])

  const history = {
    ...stacks,
    undo: () => um.current?.undo(),
    redo: () => um.current?.redo(),
    stopCapturing: () => um.current?.stopCapturing(),
  }
  const setCursor = (c) => awareness.current?.setLocalStateField('cursor', c)
  const retryNow = () => conn.current?.retryNow()
  return { notesMap, notes, status, synced, session, peers, history, setCursor,
    localReady, unsynced, scope, online, offlineSince, retryNow, aiOps }
}
