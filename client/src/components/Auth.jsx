import { useState } from 'react'
import { api } from '../api.js'

export default function Auth() {
  const [isNew, setNew] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    try {
      const { token, user } = await api(isNew ? '/signup' : '/login', Object.fromEntries(new FormData(e.target)))
      sessionStorage.setItem('token', token)
      sessionStorage.setItem('email', user.email)
      sessionStorage.setItem('name', user.name)
      location.reload() // keeps ?invite= or ?board= in the URL
    } catch (err) { setError(err.message) }
  }
  return (
    <form onSubmit={submit} className="mx-auto mt-24 flex w-80 flex-col gap-3">
      <h1 className="text-2xl font-semibold">Mirro</h1>
      {isNew && <input name="name" placeholder="Name" required className="border p-2" />}
      <input name="email" type="email" placeholder="Email" required className="border p-2" />
      <input name="password" type="password" placeholder="Password (8+ characters)" minLength={8} required className="border p-2" />
      <button className="bg-slate-900 p-2 text-white">{isNew ? 'Sign up' : 'Log in'}</button>
      <button type="button" onClick={() => setNew(!isNew)} className="underline">
        {isNew ? 'I have an account' : 'Create an account'}
      </button>
      <p role="alert" className="text-red-600">{error}</p>
    </form>
  )
}
