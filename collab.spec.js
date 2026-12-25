import { test, expect } from '@playwright/test'
import * as Y from 'yjs'
import { call, newSession, extraEditors, openPage, protocolClient, createNote, dragBy, boardState, canon, byText, statusOf,
  converge, connected, quantiles, wait, until, closeAll } from './helpers.js'

test.afterEach(closeAll)

test('six browsers edit at once; twelve editors in total; nothing is lost', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const extra = await extraEditors(s, 10)
  const users = [{ token: s.owner_token, name: 'owner' }, { token: s.editor_token, name: 'editor' }, ...extra.slice(0, 4)]
  const pages = await Promise.all(users.map((u) => openPage(browser, u.token, u.name, board)))
  await connected(pages)

  // 1) everyone creates three sticky notes at the same moment, through the real UI
  await Promise.all(pages.map(async (p, i) => { for (let k = 0; k < 3; k++) await createNote(p, 140 + i * 200, 150 + k * 200, `u${i}n${k}`) }))
  const texts = users.flatMap((_, i) => [0, 1, 2].map((k) => `u${i}n${k}`)).sort()
  await converge(pages)
  for (const p of pages) expect(Object.values(await boardState(p)).map((o) => o.text).sort()).toEqual(texts)
  const rest = (await call(s.owner_token, `/boards/${board}/objects`)).data.objects
  expect(rest.map((o) => o.text).sort()).toEqual(texts) // the server saw all 18 too

  // 2) everyone drags their own notes at the same moment
  await Promise.all(pages.map(async (p, i) => { for (let k = 0; k < 3; k++) await dragBy(p, 140 + i * 200, 150 + k * 200, 0, 60) }))
  await converge(pages)
  const moved = byText(await boardState(pages[0]))
  for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) {
    const o = moved[`u${i}n${k}`]
    expect(Math.abs(o.x - (50 + i * 200))).toBeLessThanOrEqual(2); expect(Math.abs(o.y - (60 + k * 200 + 60))).toBeLessThanOrEqual(2)
  }

  // 3) concurrent updates to ONE object from all six browsers: field conflicts converge, text inserts all survive
  const [target] = Object.entries(await boardState(pages[0])).find(([, o]) => o.text === 'u0n0')
  await Promise.all(pages.map((p, i) => p.evaluate(([id, i]) => {
    const { doc, map } = window.__mirro, o = map.get(id)
    doc.transact(() => { o.set('x', 1000 + i); o.get('text').insert(0, `<${i}>`) })
  }, [target, i])))
  await converge(pages)
  const final = (await boardState(pages[3]))[target]
  expect(final.x).toBeGreaterThanOrEqual(1000); expect(final.x).toBeLessThanOrEqual(1005)
  for (let i = 0; i < 6; i++) expect(final.text).toContain(`<${i}>`)
  expect(final.text.length).toBe('u0n0'.length + 6 * 3)

  // 4) six more editors with no browser join in: 12 editors, creating and moving objects together
  const clients = await Promise.all(extra.slice(4).map((u) => protocolClient(board, u.token)))
  await Promise.all(pages.map((p) => p.evaluate(() => {
    window.__lat = []
    const probe = window.__mirro.doc.getMap('probe')
    probe.observe((ev) => ev.keysChanged.forEach((k) => { const t = probe.get(k); if (typeof t === 'number') window.__lat.push(Date.now() - t) }))
  })))
  const before = Object.keys(await boardState(pages[0])).length
  await Promise.all(clients.map(async (c, i) => {
    const mine = []
    for (let n = 0; n < 20; n++) {
      c.doc.transact(() => {
        const o = new Y.Map(); for (const [k, v] of Object.entries({ type: 'rect', x: i * 220, y: 900 + n * 20, w: 100, h: 50 })) o.set(k, v)
        o.set('text', new Y.Text(`c${i}-${n}`)); const id = `c${i}-${n}`; c.map.set(id, o); mine.push(id)
        c.doc.getMap('probe').set(`p${i}-${n}`, Date.now())
      })
      c.doc.transact(() => { const o = c.map.get(mine[Math.floor(n / 2)]); o.set('x', o.get('x') + 5); c.doc.getMap('probe').set(`m${i}-${n}`, Date.now()) })
      await wait(60)
    }
  }))
  await converge(pages, 'six browsers converge after the 12-editor burst')
  expect(Object.keys(await boardState(pages[0])).length).toBe(before + 6 * 20)
  const plain = (map) => Object.fromEntries([...map].map(([id, m]) => [id, { type: m.get('type'), x: m.get('x'), y: m.get('y'), w: m.get('w'), h: m.get('h'), text: m.get('text').toString() }]))
  const finalState = canon(await boardState(pages[0]))
  await until(() => clients.every((c) => canon(plain(c.map)) === finalState), 'the six non-browser editors hold the same board')
  const lat = (await Promise.all(pages.map((p) => p.evaluate(() => window.__lat)))).flat()
  const q = quantiles(lat)
  console.log('SYNC_LATENCY_MS ' + JSON.stringify(q))
  expect(q.p95).toBeLessThan(1000)
  clients.forEach((c) => c.destroy())
})

test('three browsers type into the same note; every character survives', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const extra = await extraEditors(s, 1)
  const id = (await call(s.owner_token, `/boards/${board}/objects`, { type: 'sticky', x: 100, y: 100, w: 180, h: 180, text: '' })).data.id
  const users = [{ token: s.owner_token, name: 'owner' }, { token: s.editor_token, name: 'editor' }, extra[0]]
  const pages = await Promise.all(users.map((u) => openPage(browser, u.token, u.name, board)))
  await connected(pages)
  await Promise.all(pages.map((p) => p.mouse.dblclick(190, 190)))
  await Promise.all(pages.map((p) => p.locator('textarea[aria-label="Object text"]').waitFor()))
  await Promise.all(pages.map((p, i) => p.keyboard.type('abc'[i].repeat(25), { delay: 20 })))
  await Promise.all(pages.map((p) => p.keyboard.press('Escape')))
  await converge(pages)
  const text = (await boardState(pages[0]))[id].text
  for (const c of 'abc') expect([...text].filter((x) => x === c).length).toBe(25)
  expect(text.length).toBe(75)
})

test('a browser goes offline, edits, reloads offline, reconnects: both sides are kept', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const net = { off: false, sockets: new Set() }
  const pre = async (page) => {
    await page.routeWebSocket(/\/collab/, (ws) => { if (net.off) { ws.close(); return } ws.connectToServer(); net.sockets.add(ws); ws.onClose(() => net.sockets.delete(ws)) })
    await page.route('**/api/**', (r) => (net.off ? r.abort() : r.continue()))
  }
  const A = await openPage(browser, s.owner_token, 'owner', board)
  const B = await openPage(browser, s.editor_token, 'editor', board, { pre })
  await connected([A, B])
  await createNote(A, 200, 200, 'A before')
  await until(async () => Object.keys(await boardState(B)).length === 1, 'B sees the first note')
  const [a1] = Object.keys(await boardState(B))

  net.off = true; net.sockets.forEach((w) => w.close())          // B loses the network
  await expect(statusOf(B)).toContainText('Offline', { timeout: 20000 })
  await createNote(B, 700, 300, 'B offline')                      // B keeps working
  await dragBy(B, 200, 200, 0, 120)
  await createNote(A, 700, 600, 'A during')                       // meanwhile A edits too
  await A.evaluate((id) => { const t = window.__mirro.map.get(id).get('text'); t.insert(t.length, ' +A') }, a1)
  await wait(1000)
  expect(Object.values(await boardState(B)).map((o) => o.text)).not.toContain('A during')

  await B.reload()                                                // closing and reopening the tab, still offline
  await B.waitForFunction(() => window.__mirro)
  await until(async () => Object.values(await boardState(B)).some((o) => o.text === 'B offline'), 'offline edit restored from the browser database')

  net.off = false                                                 // network is back
  await B.evaluate(() => window.dispatchEvent(new Event('online')))
  await connected([A, B])
  await converge([A, B])
  const st = byText(await boardState(A))
  expect(Object.keys(st).sort()).toEqual(['A before +A', 'A during', 'B offline'])
  expect(st['A before +A'].y).toBeGreaterThan(100 + 100) // B's drag was kept
  expect((await call(s.owner_token, `/boards/${board}/objects`)).data.objects.length).toBe(3)
})

test('roles: owner, editor, commenter and viewer in four browsers', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const P = Object.fromEntries(await Promise.all([['owner', s.owner_token], ['editor', s.editor_token], ['commenter', s.commenter_token], ['viewer', s.viewer_token]]
    .map(async ([n, t]) => [n, await openPage(browser, t, n, board)])))
  await connected(Object.values(P))
  for (const r of ['owner', 'editor']) await expect(P[r].getByRole('toolbar')).toBeVisible()
  for (const r of ['commenter', 'viewer']) await expect(P[r].getByRole('toolbar')).toHaveCount(0)

  await createNote(P.editor, 300, 300, 'Roles note')              // editors can create; everyone sees it live
  await converge(Object.values(P))
  const [id] = Object.keys(await boardState(P.viewer))
  const at = (await boardState(P.owner))[id]

  // read-only roles cannot move anything, and a hacked client is refused by the server
  await dragBy(P.commenter, 300, 300, 0, 150); await dragBy(P.viewer, 300, 300, 0, 150)
  await P.viewer.evaluate(() => { const { doc, map } = window.__mirro; doc.transact(() => { const o = new window.__mirro.map.constructor(); o.set('type', 'rect'); o.set('x', 5); o.set('y', 5); o.set('w', 50); o.set('h', 50); map.set('forged', o) }) })
  await P.commenter.evaluate(() => { const { doc, map } = window.__mirro; doc.transact(() => { const o = new map.constructor(); o.set('type', 'rect'); o.set('x', 9); o.set('y', 9); o.set('w', 50); o.set('h', 50); map.set('forged2', o) }) })
  await wait(1500)
  for (const r of ['owner', 'editor']) { const st = await boardState(P[r]); expect(Object.keys(st)).toEqual([id]); expect(st[id].x).toBe(at.x); expect(st[id].y).toBe(at.y) }
  expect((await call(s.viewer_token, `/boards/${board}/objects`, { type: 'rect' })).status).toBe(403)
  // the forged edits stay only in the forger's own browser, and that browser warns about it
  for (const r of ['viewer', 'commenter']) await expect(P[r].getByRole('alert')).toContainText('not saved', { timeout: 15000 })
  expect((await call(s.owner_token, `/boards/${board}/objects`)).data.objects.map((o) => o.id)).toEqual([id])

  // comments: the commenter selects the note, mentions the viewer; the viewer is notified but cannot reply
  for (const r of ['owner', 'viewer']) await P[r].getByRole('button', { name: /^Comments/ }).click()
  await P.commenter.getByRole('button', { name: /^Comments/ }).click()
  await P.commenter.mouse.click(300, 300)
  const box = P.commenter.getByPlaceholder(/Comment on this sticky/)
  await box.fill('@vi'); await P.commenter.getByRole('button', { name: '@viewer' }).click()
  await box.pressSequentially('please look'); await P.commenter.getByRole('button', { name: 'Send' }).click()
  await expect(P.owner.getByText('please look')).toBeVisible({ timeout: 15000 })
  await expect(P.viewer.getByText('please look')).toBeVisible()
  await expect(P.viewer.getByRole('button', { name: /^Notifications/ })).toHaveAttribute('aria-label', 'Notifications, 1 unread', { timeout: 15000 })
  await expect(P.viewer.getByText('You can read comments but not write them.')).toBeVisible()
  await expect(P.viewer.getByRole('button', { name: 'Resolve' })).toHaveCount(0)
  await P.owner.getByRole('button', { name: 'Resolve' }).click()   // the owner manages threads
  await expect(P.viewer.getByText('please look')).toBeHidden({ timeout: 15000 })
})

test('AI changes appear in every browser, are normal editable objects, and any editor can undo them', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const names = [['owner', s.owner_token], ['editor', s.editor_token], ['viewer', s.viewer_token]]
  const pages = await Promise.all(names.map(([n, t]) => openPage(browser, t, n, board)))
  await connected(pages)
  const [owner, editor, viewer] = pages
  await owner.getByRole('button', { name: 'AI', exact: true }).click()
  await owner.getByPlaceholder(/Describe a diagram/).fill('Draw the architecture of a URL shortener.')
  await owner.getByRole('button', { name: 'Draw diagram' }).click()
  await until(async () => (await Promise.all(pages.map(async (p) => Object.keys(await boardState(p)).length))).every((n) => n === 17), 'diagram in all three browsers')
  await converge(pages)

  // an AI-made box is a normal object: double-click, retype, everyone sees the change
  const [id, box] = Object.entries(await boardState(owner)).find(([, o]) => o.type === 'rect' && o.text === 'API Server')
  await owner.mouse.dblclick(box.x + box.w / 2, box.y + box.h / 2)
  await owner.keyboard.press('Control+a'); await owner.keyboard.type('Browser'); await owner.keyboard.press('Escape')
  await until(async () => (await boardState(viewer))[id].text === 'Browser', 'edit of an AI object reaches the viewer')

  await editor.getByRole('button', { name: 'AI', exact: true }).click()   // another user undoes the owner's AI change
  await editor.locator('aside').getByRole('button', { name: 'Undo', exact: true }).click()
  await until(async () => (await Promise.all(pages.map(async (p) => Object.keys(await boardState(p)).length))).every((n) => n === 0), 'undo reaches every browser')

  const ids = []
  for (const text of ['Fix login bug', 'Reset password email', 'New pricing page copy', 'Landing page headline', 'Buy bananas'])
    ids.push((await call(s.editor_token, `/boards/${board}/objects`, { type: 'sticky', x: ids.length * 60, y: 20, w: 180, h: 180, text })).data.id)
  const { data: { job } } = await call(s.editor_token, `/boards/${board}/ai/cluster`, { noteIds: ids })
  await until(async () => (await call(s.editor_token, `/boards/${board}/ai/jobs/${job}`)).data.status === 'done', 'cluster job')
  await until(async () => (await Promise.all(pages.map(async (p) => Object.values(await boardState(p)).filter((o) => o.type === 'frame').length))).every((n) => n === 3), 'three theme frames everywhere')
})

test('restoring an old version reaches every browser', async ({ browser }) => {
  const s = await newSession(), board = s.board_id
  const post = (f) => call(s.editor_token, `/boards/${board}/objects`, f)
  const keep = [(await post({ type: 'sticky', x: 100, y: 100, text: 'one' })).data.id, (await post({ type: 'rect', x: 400, y: 100, text: 'two' })).data.id]
  const pages = await Promise.all([['owner', s.owner_token], ['editor', s.editor_token], ['viewer', s.viewer_token]].map(([n, t]) => openPage(browser, t, n, board)))
  await connected(pages); await converge(pages)
  const v1 = await boardState(pages[0])
  await pages[0].getByRole('button', { name: 'History' }).click()
  await pages[0].getByPlaceholder('Name this version').fill('before changes'); await pages[0].getByRole('button', { name: 'Save' }).click()
  await expect(pages[0].getByText('before changes')).toBeVisible()

  await post({ type: 'ellipse', x: 700, y: 100, text: 'extra' })
  await call(s.editor_token, `/boards/${board}/objects/${keep[0]}`, { x: 900, text: 'changed' }, 'PATCH')
  await pages[1].evaluate((id) => window.__mirro.map.delete(id), keep[1])
  await until(async () => { const st = await boardState(pages[2]); return Object.keys(st).length === 2 && st[keep[0]]?.text === 'changed' }, 'changes are visible')

  pages[0].on('dialog', (d) => d.accept())
  await pages[0].getByRole('listitem').filter({ hasText: 'before changes' }).getByRole('button', { name: 'Restore' }).click()
  await until(async () => (await Promise.all(pages.map(async (p) => canon(await boardState(p))))).every((c) => c === canon(v1)), 'every browser is back on the saved version')
})

test('twelve editors without browsers: server-side sync latency and convergence', async () => {
  const s = await newSession(), board = s.board_id
  const extra = await extraEditors(s, 10)
  const tokens = [s.owner_token, s.editor_token, ...extra.map((u) => u.token)]
  const clients = await Promise.all(tokens.map((t) => protocolClient(board, t)))
  const lat = []
  for (const c of clients) { const probe = c.doc.getMap('probe'); probe.observe((ev) => ev.keysChanged.forEach((k) => { const v = probe.get(k); if (typeof v === 'number') lat.push(Date.now() - v) })) }
  await Promise.all(clients.map(async (c, i) => {
    const mine = []
    for (let n = 0; n < 40; n++) {
      c.doc.transact(() => {
        const o = new Y.Map(); for (const [k, v] of Object.entries({ type: 'rect', x: i * 220, y: n * 20, w: 100, h: 50 })) o.set(k, v)
        o.set('text', new Y.Text(`c${i}-${n}`)); c.map.set(`c${i}-${n}`, o); mine.push(`c${i}-${n}`)
        c.doc.getMap('probe').set(`p${i}-${n}`, Date.now())
      })
      c.doc.transact(() => { const o = c.map.get(mine[n >> 1]); o.set('y', o.get('y') + 3); c.doc.getMap('probe').set(`m${i}-${n}`, Date.now()) })
      await wait(30)
    }
  }))
  await until(() => clients.every((c) => c.map.size === 12 * 40 && c.p.unsyncedChanges === 0), 'all 480 objects everywhere', 30000)
  const enc = (c) => canon(Object.fromEntries([...c.map].map(([id, m]) => [id, m.toJSON()])))
  expect(new Set(clients.map(enc)).size).toBe(1)
  const q = quantiles(lat)
  console.log('PROTOCOL_LATENCY_MS ' + JSON.stringify(q))
  expect(q.p95).toBeLessThan(250)
  clients.forEach((c) => c.destroy())
})
