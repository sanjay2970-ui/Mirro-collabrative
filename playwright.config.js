import { defineConfig } from '@playwright/test'

// Normal use: `npx playwright install chromium`. If the browser download is blocked,
// USE_SPARTICUZ=1 uses a Chromium bundled in an npm package (npm i --no-save @sparticuz/chromium).
let executablePath, args
if (process.env.USE_SPARTICUZ) {
  const c = (await import('@sparticuz/chromium')).default
  executablePath = await c.executablePath()
  args = c.args.filter((a) => !['--single-process', '--no-zygote'].includes(a))
}
const env = { ...process.env, EVAL_MODE: 'true', AI_PROVIDER: 'mock', AI_RATE_LIMIT_PER_MIN: '1000', AUTH_RATE_LIMIT: '1000' }

export default defineConfig({
  testDir: '.', testMatch: '**/*.spec.js', timeout: 150_000, expect: { timeout: 10_000 }, workers: 1, reporter: [['list']],
  use: { actionTimeout: 15_000, baseURL: 'http://localhost:5173', launchOptions: { executablePath, args } },
  webServer: [
    { command: 'node src/index.js', cwd: '../server', port: 1234, reuseExistingServer: true, env },
    { command: 'npx vite preview --port 5173 --strictPort', cwd: '../client', port: 5173, reuseExistingServer: true },
  ],
})
