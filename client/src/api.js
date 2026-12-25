const base = (import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? 'http://localhost:1234/api' : '/api')).replace(/\/+$/, '')

export const getToken = () => sessionStorage.getItem('token')

export function getUserId() {
  // The subject keys browser caches. The API verifies the token on every protected request.
  const payload = getToken()?.split('.')[1]
  if (!payload) return null
  try {
    return JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))).sub ?? null
  } catch {
    return null
  }
}

export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const headers = { Accept: 'application/json' }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  let response
  try {
    response = await fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body) })
  } catch (cause) {
    throw Object.assign(new Error('Cannot reach the Mirro API', { cause }), { offline: true })
  }

  if (response.status === 204) return
  const isJson = response.headers.get('Content-Type')?.includes('application/json')
  const data = isJson ? await response.json() : null
  if (!response.ok) throw new Error(data?.error ?? `Mirro API request failed (${response.status})`)
  if (!isJson) throw new Error('The Mirro API returned an unexpected response')
  return data
}

export async function logout() {
  const userId = getUserId()
  sessionStorage.clear()
  if (userId) {
    const infoPrefix = `mirro:info:${userId}:`
    const dbPrefix = `mirro:${userId}:`
    const databases = new Set()
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(infoPrefix)) continue
      databases.add(dbPrefix + key.slice(infoPrefix.length))
      localStorage.removeItem(key)
    }
    try {
      for (const { name } of await indexedDB.databases?.() ?? []) {
        if (name?.startsWith(dbPrefix)) databases.add(name)
      }
    } catch {
      // The cached board metadata still identifies databases on restricted browsers.
    }
    for (const name of databases) indexedDB.deleteDatabase(name)
  }
  location.href = '/'
}
