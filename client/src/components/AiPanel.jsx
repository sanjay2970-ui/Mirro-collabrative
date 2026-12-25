import { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'

const when = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function Summary({ s }) {
  const Part = ({ title, items }) => items.length > 0 && (
    <><h3 className="mt-2 font-semibold">{title}</h3><ul className="list-disc pl-5">{items.map((t, i) => <li key={i}>{t}</li>)}</ul></>
  )
  return (
    <div className="mt-2 border-t pt-2 text-sm">
      <p>{s.summary}</p>
      <Part title="Decisions" items={s.decisions} />
      <Part title="Action items" items={s.action_items.map((a) => (a.owner ? `${a.task} (${a.owner})` : a.task))} />
      <Part title="Still pending" items={s.pending} />
    </div>
  )
}

export default function AiPanel({ boardId, role, selection, viewRef, aiOps }) {
  const [prompt, setPrompt] = useState('')
  const [job, setJob] = useState(null) // { stage, progress } while a task runs
  const [error, setError] = useState('')
  const [mine, setMine] = useState(null) // a summary only this user may see (viewers, commenters)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const canEdit = ['owner', 'editor'].includes(role)

  // Start the job on the server, then poll its progress. The board change itself
  // arrives through the shared document like any other edit.
  async function run(kind, body) {
    setError(''); setJob({ stage: 'Starting', progress: 0 })
    try {
      const { job: id } = await api(`/boards/${boardId}/ai/${kind}`, body)
      for (;;) {
        await new Promise((r) => setTimeout(r, 500))
        if (!alive.current) return
        const j = await api(`/boards/${boardId}/ai/jobs/${id}`)
        setJob({ stage: j.stage, progress: j.progress })
        if (j.status === 'failed') throw new Error(j.error)
        if (j.status === 'done') { if (kind === 'summary') setMine(j.result); break }
      }
    } catch (e) { setError(e.message) } finally { if (alive.current) setJob(null) }
  }
  const undo = (id) => api(`/boards/${boardId}/ai/ops/${id}/undo`, {}).catch((e) => setError(e.message))

  const sharedSummary = aiOps.find((o) => o.kind === 'summary' && !o.undone)
  const summary = !canEdit && mine ? mine : sharedSummary?.result
  const center = () => {
    const v = viewRef.current
    return v ? { x: (v.width / 2 - v.x) / v.scale, y: (v.height / 2 - v.y) / v.scale } : { x: 0, y: 0 }
  }
  const btn = 'bg-slate-900 px-3 py-2 text-white disabled:opacity-40'
  return (
    <aside className="fixed top-16 left-4 bottom-4 flex w-80 flex-col overflow-auto bg-white p-3 shadow">
      <h2 className="mb-2 font-semibold">AI facilitator</h2>
      {canEdit && <>
        <button className={btn} disabled={!!job || selection.length < 2} onClick={() => run('cluster', { noteIds: selection })}>
          {selection.length < 2 ? 'Select 2+ sticky notes to group them' : `Group ${selection.length} selected notes`}
        </button>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={500} rows={3}
          placeholder="Describe a diagram, e.g. architecture of a URL shortener" className="mt-3 border p-2" />
        <button className={`${btn} mt-1`} disabled={!!job || !prompt.trim()} onClick={() => run('diagram', { prompt, origin: center() })}>
          Draw diagram
        </button>
      </>}
      <button className={`${btn} mt-3`} disabled={!!job} onClick={() => run('summary', {})}>Summarize the board</button>
      {job && <div role="status" className="mt-3 text-sm"><progress value={job.progress} max="100" className="w-full" /><div>{job.stage}…</div></div>}
      <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>
      {summary && <Summary s={summary} />}
      <h3 className="mt-4 font-semibold">AI changes</h3>
      <ul className="text-sm">
        {aiOps.filter((o) => o.kind !== 'summary').map((o) => (
          <li key={o.id} className="mb-2 border-b pb-2">
            <div className={o.undone ? 'text-slate-400 line-through' : ''}>{o.title}</div>
            <div className="text-slate-600">{o.by}, {when(o.at)}{o.undone ? ', undone' : ''}</div>
            {canEdit && !o.undone && <button onClick={() => undo(o.id)} className="underline">Undo</button>}
          </li>
        ))}
        {!aiOps.some((o) => o.kind !== 'summary') && <li>Nothing yet</li>}
      </ul>
    </aside>
  )
}
