// Local Chrome UI acceptance for F9. Start Next on port 3004 with
// SESSION_SECRET=browser-review-section-toggle-only-2026-10-10 and an
// unreachable synthetic DATABASE_URL. Every browser API is mocked; external
// requests are blocked. Uses an existing Playwright runtime, never installs.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const origin = 'http://localhost:3004'
const secret = 'browser-review-section-toggle-only-2026-10-10'
const evidence = path.resolve('spike-data/2026-10-11-quiz-section-switch')
const report = { scope: 'Actual local UI, mocked API; no database or student data writes', scenarios: [] }
async function chromium() {
  try { return (await import('playwright')).chromium } catch (error) {
    if (!['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code)) throw error
  }
  const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx')
  for (const dir of readdirSync(cache)) {
    const file = path.join(cache, dir, 'node_modules', 'playwright', 'index.js')
    if (existsSync(file)) {
      const module = await import(pathToFileURL(file).href)
      return (module.chromium ? module : module.default).chromium
    }
  }
  throw new Error('No installed Playwright runtime; do not install automatically')
}
const questions = [
  { id: 'synthetic-q1', stem: 'Synthetic first question', options: ['Alpha','Beta','Gamma','Delta'], difficulty: 1 },
  { id: 'synthetic-q2', stem: 'Synthetic second question', options: ['One','Two','Three','Four'], difficulty: 1 },
  { id: 'synthetic-q3', stem: 'Synthetic third question', options: ['Red','Blue','Green','Yellow'], difficulty: 1 },
]
const specs = [
  { name: 'control-off', arm: 'time-off', limits: [null] },
  { name: 'control-tight', arm: 'time-tight', limits: [20] },
  { name: 'stale-off-setup', arm: 'time-off', limits: [20] },
  { name: 'stale-tight-setup', arm: 'time-tight', limits: [null] },
  { name: 'recover-timed', arm: 'time-off', limits: [20], remaining: 8, resumed: true },
  { name: 'recover-untimed', arm: 'time-tight', limits: [null], resumed: true },
  { name: 'off-to-tight-between-items', arm: 'time-off', limits: [null,20,20], complete: true },
  { name: 'tight-to-off-between-items', arm: 'time-tight', limits: [20,null,null], complete: true },
]
await mkdir(evidence, { recursive: true })
const browser = await (await chromium()).launch({ headless: true,
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' })
try {
  for (const spec of specs) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const observed = { name: spec.name, requests: [], serves: [], consoleErrors: [], pageErrors: [] }
    try {
      const payload = Buffer.from(JSON.stringify({ id: 's_browser_section_toggle', exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url')
      await context.addCookies([{ name: 'session', domain: 'localhost', path: '/', httpOnly: true,
        value: `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}` }])
      await context.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) return route.abort('blockedbyclient')
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const raw = route.request().postData()
        observed.requests.push({ path: url.pathname, body: raw ? JSON.parse(raw) : null })
        const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
        switch (url.pathname) {
          case '/api/auth/me': return json({ ok: true, id: 's_browser_section_toggle', arm: spec.arm })
          case '/api/questions/count': return json({ ok: true, count: questions.length })
          case '/api/questions': return json({ ok: true, source: 'synthetic', questions })
          case '/api/questions/serve': {
            const index = observed.serves.length
            const timeLimit = spec.limits[Math.min(index, spec.limits.length-1)]
            const body = { ok: true, serveNonce: `synthetic-${index}`, timeLimit,
              remainingTimeSeconds: spec.remaining ?? timeLimit, question: questions[index], resumed: Boolean(spec.resumed) }
            observed.serves.push(body); return json(body)
          }
          case '/api/answer': return json({ ok: true, correct: true, pointsDelta: 20, correctIndex: 0, previouslyAnswered: false })
          case '/api/events': return json({ ok: true })
          default: throw new Error(`Unmocked API ${url.pathname}`)
        }
      })
      const page = await context.newPage()
      page.on('console', message => { if (message.type() === 'error') observed.consoleErrors.push(message.text()) })
      page.on('pageerror', error => observed.pageErrors.push(String(error)))
      await page.goto(`${origin}/game-setup?mode=rapid`, { waitUntil: 'networkidle' })
      await page.getByRole('button', { name: 'Start Round' }).click()
      for (let i = 0; i < (spec.complete ? 3 : 1); i++) {
        await page.getByText(questions[i].stem).waitFor({ timeout: 10000 })
        const text = await page.locator('main').innerText()
        assert.doesNotMatch(text, /temporarily unavailable/)
        const seconds = text.match(/(\d+)s/)
        if (spec.limits[i] === null) assert.equal(seconds, null)
        else {
          assert.ok(seconds)
          assert.ok(Number(seconds[1]) > 0 && Number(seconds[1]) <= (spec.remaining ?? spec.limits[i]))
        }
        await page.screenshot({ path: path.join(evidence, `${spec.name}-item${i+1}.png`) })
        await page.getByRole('button', { name: questions[i].options[0] }).click()
        await page.getByText(/Correct! \+20/).waitFor({ timeout: 10000 })
        // Capability: actual answer payload follows this anchor, not cached setup.
        const answers = observed.requests.filter(r => r.path === '/api/answer')
        assert.equal(answers.length, i+1)
        assert.equal(answers[i].body.lever, spec.limits[i] === null ? 'none' : 'time')
        assert.equal(answers[i].body.time_limit, spec.limits[i])
        await page.waitForTimeout(250)
        assert.equal(observed.serves.length, i+1, 'No anchor may be issued before Next')
        if (spec.complete) await page.getByRole('button', { name: i === 2 ? 'See Results' : 'Next Question' }).click()
      }
      const starts = observed.requests.filter(r => r.path === '/api/events' && r.body.event_type === 'round_start')
      assert.equal(starts.length, 1)
      const firstLever = spec.limits[0] === null ? 'none' : 'time'
      assert.equal(starts[0].body.lever, firstLever)
      if (spec.complete) {
        await page.getByText('Round Complete!').waitFor({ timeout: 10000 })
        await page.waitForTimeout(250)
        const offers = observed.requests.filter(r => r.path === '/api/events' && r.body.event_type === 'round_offer')
        assert.equal(offers.length, 1)
        assert.equal(offers[0].body.lever, firstLever)
        await page.screenshot({ path: path.join(evidence, `${spec.name}-summary.png`) })
      }
      assert.deepEqual(observed.consoleErrors, [])
      assert.deepEqual(observed.pageErrors, [])
      observed.passed = true
      report.scenarios.push(observed)
      console.log(`PASS ${spec.name}`)
    } finally { await context.close() }
  }
} finally {
  await browser.close()
  report.passed = report.scenarios.length === specs.length
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2))
}
