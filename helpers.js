import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'

export const API = 'http://localhost:1234/api', WS = 'ws://localhost:1234/collab', APP = 'http://localhost:5173'
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export async function until(fn, what, ms = 20000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await fn()) return
  throw new Error('timed out waiting for ' + what)
}
export async function call(token, path, body, method = body !== undefined ? 'POST' : 'GET') {
  const res = await fetch(API + path, { method, body: body !== undefined ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } })
  const t = await res.text()
  return { status: res.status, data: /^[\[{]/.test(t) ? JSON.parse(t) : t }
}
export const newSession = async () => (await call('', '/eval/session', {})).data

// more editors in the same workspace (real accounts, invited by the owner)
export async function extraEditors(s, n) {
  const ws = (await call(s.owner_token, '/workspaces')).data.find((w) => w.name.startsWith('eval-')).id
  const out = []
  for (let i = 0; i < n; i++) {
    const email = `ed${i}-${Date.now()}@test.dev`, name = `Editor${i + 1}`
    const su = (await call('', '/signup', { name, email, password: 'password123' })).data
    const inv = (await call(s.owner_token, `/workspaces/${ws}/invitations`, { email, role: 'editor' })).data.token
    await call(su.token, `/invitations/${inv}/accept`, {})
    out.push({ token: su.token, name })
  }
  return out
}

// A client without a browser: a Y.Doc connected to the server
export async function protocolClient(board, token) {
  const doc = new Y.Doc()
  const p = new HocuspocusProvider({ url: WS, name: board, token, document: doc })
  await until(() => p.synced, 'protocol client synced')
  return { doc, p, map: doc.getMap('objects'), destroy: () => p.destroy() }
}

export async function seedObjects(token, board, n) {
  const c = await protocolClient(board, token)
  const kinds = ['sticky', 'sticky', 'sticky', 'rect', 'ellipse', 'text', 'sticky', 'connector']
  c.doc.transact(() => {
    for (let i = 0; i < n; i++) {
      const o = new Y.Map(), type = kinds[i % kinds.length]
      const [w, h] = { sticky: [180, 180], rect: [160, 100], ellipse: [160, 100], text: [200, 40], connector: [120, 40] }[type]
      for (const [k, v] of Object.entries({ type, x: (i % 50) * 220, y: Math.floor(i / 50) * 220, w, h })) o.set(k, v)
      o.set('text', new Y.Text(type === 'connector' ? '' : `Object ${i}: some text on this ${type}`))
      c.map.set(`seed-${i}`, o)
    }
  })
  await until(() => c.p.unsyncedChanges === 0, 'seed confirmed by the server')
  c.destroy()
}

// every browser window a test opens is closed afterwards, so one test never slows the next
export const contexts = []
export const closeAll = () => Promise.all(contexts.splice(0).map((c) => c.close().catch(() => {})))

export async function openPage(browser, token, name, board, { pre } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  contexts.push(context)
  await context.addInitScript(([t, n]) => { sessionStorage.setItem('token', t); sessionStorage.setItem('name', n) }, [token, name])
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error(`[${name}] page error:`, e.message))
  if (pre) await pre(page) // e.g. install a network switch before the page loads
  await page.goto(`${APP}/?board=${board}&e2e=1`)
  await page.waitForFunction(() => window.__mirro)
  return page
}

// ---- helpers for driving the canvas like a user
export const sticky = (page) => page.getByTitle('Sticky (S)')
export async function createNote(page, x, y, text) {
  await sticky(page).click()
  await page.mouse.click(x, y)
  await page.locator('textarea[aria-label="Object text"]').waitFor()
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}
export async function dragBy(page, x, y, dx, dy) {
  await page.mouse.move(x, y); await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 }); await page.mouse.up()
}
// every object on the page's board as { id: {type,x,y,w,h,text} }
export const boardState = (page) => page.evaluate(() => Object.fromEntries([...window.__mirro.map].map(([id, m]) =>
  [id, { type: m.get('type'), x: m.get('x'), y: m.get('y'), w: m.get('w'), h: m.get('h'), text: m.get('text')?.toString() ?? '' }])))
export const canon = (st) => JSON.stringify(Object.entries(st).sort(([a], [b]) => (a < b ? -1 : 1)))
export const byText = (st) => Object.fromEntries(Object.values(st).map((o) => [o.text, o]))
export const statusOf = (page) => page.locator('span[role=status]')
export async function converge(pages, what = 'all browsers show the same board') {
  await until(async () => { const c = await Promise.all(pages.map(async (p) => canon(await boardState(p)))); return c.every((x) => x === c[0]) }, what, 30000)
}
export const connected = (pages) => Promise.all(pages.map((p) => p.waitForFunction(() => document.querySelector('span[role=status]')?.textContent.startsWith('Connected'), null, { timeout: 30000 })))
export const quantiles = (xs) => {
  const s = [...xs].sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: s.at(-1) }
}
