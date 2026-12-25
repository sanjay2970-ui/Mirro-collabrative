import { useEffect, useState } from 'react'
import Auth from './components/Auth.jsx'
import Dashboard from './components/Dashboard.jsx'
import BoardPage from './components/BoardPage.jsx'
import { api, getToken } from './api.js'

const params = new URLSearchParams(location.search)

function Invite({ token }) {
  const [error, setError] = useState('')
  const accept = () => api(`/invitations/${token}/accept`, {}).then(() => (location.href = '/'), (e) => setError(e.message))
  return (
    <div className="p-6">
      <p>Join as {sessionStorage.getItem('email')}?</p>
      <button onClick={accept} className="my-3 bg-slate-900 px-4 py-2 text-white">Accept invite</button>
      <p role="alert" className="text-red-600">{error}</p>
      <button onClick={() => { sessionStorage.clear(); location.reload() }} className="underline">Use another account</button>
    </div>
  )
}

export default function App() {
  useEffect(() => { document.title = 'Mirro' }, [])
  if (!getToken()) return <Auth />
  if (params.get('invite')) return <Invite token={params.get('invite')} />
  if (params.get('board')) return <BoardPage boardId={params.get('board')} />
  return <Dashboard />
}
