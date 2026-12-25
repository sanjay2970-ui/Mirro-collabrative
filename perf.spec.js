import { test, expect } from '@playwright/test'
import { newSession, seedObjects, APP, wait, contexts, closeAll } from './helpers.js'

test.afterEach(closeAll)

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s.at(-1).toFixed(1) }
}

test('2,000-object board: load time and pan/zoom smoothness', async ({ browser }) => {
  const N = Number(process.env.PERF_OBJECTS) || 2000
  const s = await newSession()
  await seedObjects(s.owner_token, s.board_id, N)
  await wait(3000) // let the server save and unload the board, so the load below starts cold

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  contexts.push(context)
  await context.addInitScript(([t]) => {
    sessionStorage.setItem('token', t); sessionStorage.setItem('name', 'perf')
    window.__long = []
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ entryTypes: ['longtask'] })
    window.__frames = null
    window.__startFrames = () => { window.__frames = []; let last = performance.now(); const tick = (t) => { if (!window.__frames) return; window.__frames.push(t - last); last = t; requestAnimationFrame(tick) }; requestAnimationFrame(tick) }
    window.__stopFrames = () => { const f = window.__frames; window.__frames = null; return f }
  }, [s.owner_token])
  const page = await context.newPage()

  // ---- load: from navigation to "all objects are in and one frame has been painted"
  const t0 = Date.now()
  await page.goto(`${APP}/?board=${s.board_id}&e2e=1`)
  await page.waitForFunction((n) => window.__mirro?.map.size === n, N, { timeout: 60000 })
  const dataMs = Date.now() - t0
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const paintedMs = Date.now() - t0
  await wait(500)
  const long = await page.evaluate(() => window.__long)
  const load = { dataMs, paintedMs, longTasks: long.length, longTaskTotalMs: Math.round(long.reduce((a, b) => a + b, 0)), longestTaskMs: Math.round(Math.max(0, ...long)) }

  // ---- pan and zoom with the whole board loaded
  const run = async (label, fn) => {
    await page.evaluate(() => window.__startFrames())
    const t = Date.now()
    await fn()
    const ms = Date.now() - t
    const frames = await page.evaluate(() => window.__stopFrames())
    const f = stats(frames)
    return { label, scriptMs: ms, frames: f.n, fps: +(f.n / (ms / 1000)).toFixed(1), frameMsP50: f.p50, frameMsP95: f.p95, frameMsMax: f.max,
      slowFrames: frames.filter((x) => x > 50).length }
  }
  await page.mouse.move(640, 400)
  const zoom = await run('zoom (120 wheel events)', async () => {
    for (let i = 0; i < 60; i++) await page.mouse.wheel(0, -120)
    for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 120)
  })
  const pan = await run('pan (120 mouse moves)', async () => {
    await page.mouse.move(300, 300); await page.mouse.down()
    for (let i = 1; i <= 120; i++) await page.mouse.move(300 + i * 4, 300 + i * 2)
    await page.mouse.up()
  })
  const zoomedOut = await run('zoom out to see all 2,000 then pan', async () => {
    for (let i = 0; i < 25; i++) await page.mouse.wheel(0, 120)
    await page.mouse.move(300, 300); await page.mouse.down()
    for (let i = 1; i <= 60; i++) await page.mouse.move(300 + i * 4, 300 + i * 2)
    await page.mouse.up()
  })
  const report = { objects: N, load, interactions: [zoom, pan, zoomedOut] }
  console.log('PERF_RESULT ' + JSON.stringify(report))
  expect(dataMs).toBeLessThan(2000) // target: board loads in under 2 seconds
})
