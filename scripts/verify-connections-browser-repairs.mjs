// Local Chrome acceptance for Connections F4/F5/F10/F12/F13 repairs.
// Start Next on port 3004 with
// SESSION_SECRET=browser-review-section-toggle-only-2026-10-10 and an
// unreachable synthetic DATABASE_URL. Every API is mocked and every external
// request is blocked. The suspension control advances the page's monotonic
// performance clock by 60 seconds; it does not claim to suspend the host OS.
// Uses an existing Playwright runtime and installed Chrome, never installs.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const origin = 'http://localhost:3004'
const secret = 'browser-review-section-toggle-only-2026-10-10'
const studentId = 's_browser_connections_repairs'
const evidence = path.resolve('spike-data/2026-10-11-connections-browser-repairs')
const report = {
  scope: 'Actual local Connections UI in installed Chrome; mocked APIs; no database or student-data writes',
  suspensionControl: 'Synthetic +60,000 ms performance.now() offset followed by visibilitychange and pageshow; not real OS suspension',
  scenarios: [],
}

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

const tiles = Array.from({ length: 16 }, (_, index) => ({
  contentItemId: `item-${index + 1}`,
  text: `Tile ${index + 1}`,
}))

function servePayload(url, lever = 'none', overrides = {}) {
  const sessionId = url.searchParams.get('session_id')
  const clientRound = Number(url.searchParams.get('round'))
  const boardOrdinal = Number(url.searchParams.get('board_ordinal'))
  const timed = lever === 'time'
  return {
    ok: true,
    tiles,
    boardToken: `synthetic-token-${clientRound}-${boardOrdinal}`,
    boardId: `synthetic-board-${boardOrdinal}`,
    progressVersion: 0,
    observationsComplete: true,
    attemptSessionId: sessionId,
    clientRound,
    boardOrdinal,
    createdByRequest: true,
    solvedGroups: [],
    mistakes: 0,
    isPracticeMode: false,
    lever,
    remainingTimeSeconds: timed ? 45 : null,
    deadlineAtEpochMs: timed ? 190_000 : null,
    measuredAtEpochMs: timed ? 145_000 : null,
    processingTimeMs: timed ? 0 : null,
    ...overrides,
  }
}

function completion(overrides = {}) {
  return {
    ok: true,
    groupsSolved: 0,
    mistakes: 0,
    accrual: 0,
    mistakeCost: 0,
    bonus: 0,
    floor: 0,
    net: 0,
    potential: 100,
    perfect: false,
    roundStopped: true,
    terminalReason: 'abandoned',
    timedOut: true,
    previouslySolved: false,
    ...overrides,
  }
}

function solvedCompletion(overrides = {}) {
  return completion({
    groupsSolved: 4,
    accrual: 80,
    bonus: 20,
    net: 100,
    perfect: true,
    roundStopped: false,
    terminalReason: 'solved',
    timedOut: false,
    ...overrides,
  })
}

function parseBody(request) {
  const raw = request.postData()
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return raw }
}

function requestsOf(observed, pathName, kind) {
  return observed.requests.filter((request) => request.path === pathName
    && (kind === undefined || request.body?.kind === kind))
}

async function fulfillJson(route, body, status = 200, delayMs = 0) {
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

async function startRound(page) {
  await page.getByRole('button', { name: 'Start Round' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Start Round' }).click()
}

async function expectPlaying(page, timed) {
  await page.getByRole('button', { name: 'Tile 1', exact: true }).waitFor({ timeout: 10_000 })
  const main = await page.locator('main').innerText()
  assert.doesNotMatch(main, /Preparing board/)
  if (timed) assert.match(main, /45s/)
  else assert.doesNotMatch(main, /\b\d+s\b/)
}

async function chooseGroup(page, ordinal) {
  for (let offset = 1; offset <= 4; offset++) {
    const tileNumber = ordinal * 4 + offset
    await page.getByRole('button', { name: `Tile ${tileNumber}`, exact: true }).click()
  }
  await page.getByRole('button', { name: 'Submit 4/4' }).click()
}

const specs = [
  {
    name: 'capability-untimed-playing',
    arm: 'time-off',
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'none')),
    submit: async ({ route, body }) => fulfillJson(route, body.kind === 'complete' ? completion() : { ok: false }, body.kind === 'complete' ? 200 : 400),
    run: async ({ page }) => {
      await startRound(page)
      await expectPlaying(page, false)
    },
  },
  {
    name: 'capability-timed-playing',
    arm: 'time-tight',
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'time')),
    submit: async ({ route, body }) => fulfillJson(route, body.kind === 'complete' ? completion() : { ok: false }, body.kind === 'complete' ? 200 : 400),
    run: async ({ page }) => {
      await startRound(page)
      await expectPlaying(page, true)
    },
  },
  {
    name: 'slow-precreation-preserves-window',
    arm: 'time-tight',
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'time', { processingTimeMs: 1_000 }), 200, 1_000),
    submit: async ({ route, body }) => fulfillJson(route, body.kind === 'complete' ? completion() : { ok: false }, body.kind === 'complete' ? 200 : 400),
    run: async ({ page }) => {
      await startRound(page)
      await expectPlaying(page, true)
      assert.match(await page.locator('main').innerText(), /45s/)
    },
  },
  {
    name: 'synthetic-suspend-times-out-on-resume',
    arm: 'time-tight',
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'time')),
    submit: async ({ route, body }) => {
      assert.equal(body.kind, 'complete')
      assert.equal(body.terminal_reason, 'abandoned')
      return fulfillJson(route, completion())
    },
    run: async ({ page, observed }) => {
      await startRound(page)
      await expectPlaying(page, true)
      await page.evaluate(() => {
        window.__advanceConnectionsMonotonic(60_000)
        document.dispatchEvent(new Event('visibilitychange'))
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      })
      await page.getByText('Time ran out!').waitFor({ timeout: 10_000 })
      assert.equal(requestsOf(observed, '/api/connections/submit', 'complete').length, 1)
    },
  },
  {
    name: 'expired-guess-reconciles-terminal',
    arm: 'time-tight',
    allowedConsoleErrors: ['Failed to load resource: the server responded with a status of 409'],
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'time')),
    submit: async ({ route, body }) => {
      if (body.kind === 'guess') return fulfillJson(route, { ok: false, expired: true }, 409)
      assert.equal(body.terminal_reason, 'abandoned')
      return fulfillJson(route, completion())
    },
    run: async ({ page, observed }) => {
      await startRound(page)
      await expectPlaying(page, true)
      await chooseGroup(page, 0)
      await page.getByText('Time ran out!').waitFor({ timeout: 10_000 })
      assert.equal(requestsOf(observed, '/api/connections/submit', 'guess').length, 1)
      assert.equal(requestsOf(observed, '/api/connections/submit', 'complete').length, 1)
    },
  },
  {
    name: 'closed-result-recovery',
    arm: 'time-tight',
    board: async ({ route, url }) => fulfillJson(route, {
      ok: true,
      closed: true,
      attemptSessionId: url.searchParams.get('session_id'),
      clientRound: Number(url.searchParams.get('round')),
      boardOrdinal: Number(url.searchParams.get('board_ordinal')),
      ...completion(),
    }),
    submit: async ({ route }) => fulfillJson(route, { ok: false, error: 'unexpected submit' }, 500),
    run: async ({ page, observed }) => {
      await startRound(page)
      await page.getByText('Time ran out!').waitFor({ timeout: 10_000 })
      assert.doesNotMatch(await page.locator('main').innerText(), /Preparing board/)
      assert.equal(requestsOf(observed, '/api/connections/submit').length, 0)
      assert.equal(requestsOf(observed, '/api/events').filter((request) => ['round_start', 'round_stop'].includes(request.body?.event_type)).length, 0)
      await page.getByRole('button', { name: 'Back to Dashboard' }).click()
      await page.waitForURL(`${origin}/`, { timeout: 10_000 })
    },
  },
  {
    name: 'malformed-closed-result-is-retryable',
    arm: 'time-off',
    board: async ({ route, url, observed }) => {
      if (observed.boardCalls === 1) {
        return fulfillJson(route, {
          ok: true,
          closed: true,
          attemptSessionId: url.searchParams.get('session_id'),
          clientRound: Number(url.searchParams.get('round')),
          boardOrdinal: Number(url.searchParams.get('board_ordinal')),
          groupsSolved: 4,
        })
      }
      return fulfillJson(route, servePayload(url, 'none'))
    },
    submit: async ({ route, body }) => fulfillJson(route, body.kind === 'complete' ? completion() : { ok: false }, body.kind === 'complete' ? 200 : 400),
    run: async ({ page, observed }) => {
      await startRound(page)
      await page.getByText('Connections results are temporarily unavailable. Please try again.').waitFor({ timeout: 10_000 })
      assert.equal(requestsOf(observed, '/api/connections/submit').length, 0)
      assert.equal(requestsOf(observed, '/api/events').filter((request) =>
        ['round_start', 'round_stop'].includes(request.body?.event_type)).length, 0)
      await startRound(page)
      await expectPlaying(page, false)
      const lifecycle = requestsOf(observed, '/api/events').filter((request) => ['round_start', 'round_stop'].includes(request.body?.event_type))
      assert.equal(lifecycle.filter((request) => request.body.event_type === 'round_start').length, 1)
      assert.equal(lifecycle.filter((request) => request.body.event_type === 'round_stop').length, 0)
    },
  },
  {
    name: 'stale-complete-retry-full-result',
    arm: 'time-off',
    board: async ({ route, url }) => fulfillJson(route, servePayload(url, 'none')),
    submit: async ({ route, body, observed }) => {
      if (body.kind === 'guess') {
        const ordinal = observed.guessCalls - 1
        return fulfillJson(route, {
          ok: true,
          correct: true,
          groupId: `group-${ordinal + 1}`,
          groupOrdinal: ordinal,
          groupLabel: `Group ${ordinal + 1}`,
          oneAway: false,
          forced: false,
          mistakesAfter: 0,
          pointsDelta: 20,
          progressVersion: observed.guessCalls,
        })
      }
      if (observed.completeCalls === 1) {
        return fulfillJson(route, { ok: false, stale: true, error: 'attempt state changed concurrently; please retry' }, 409)
      }
      return fulfillJson(route, { duplicate: true, ...solvedCompletion() }, 409)
    },
    allowedConsoleErrors: [
      'connections: /api/connections/submit complete failed',
      'Failed to load resource: the server responded with a status of 409',
    ],
    run: async ({ page, observed }) => {
      await startRound(page)
      await expectPlaying(page, false)
      for (let ordinal = 0; ordinal < 4; ordinal++) {
        await chooseGroup(page, ordinal)
        await page.getByText(`Group ${ordinal + 1}`).waitFor({ timeout: 10_000 })
      }
      await page.getByText('Could not finalise this board -- your score may not be saved. Try again.').waitFor({ timeout: 10_000 })
      assert.match(await page.locator('main').innerText(), /Could not finalise/)
      assert.equal(requestsOf(observed, '/api/connections/submit', 'complete').length, 1)
      await page.getByRole('button', { name: 'Retry' }).click()
      await page.getByText('Perfect board!').waitFor({ timeout: 10_000 })
      assert.equal(requestsOf(observed, '/api/connections/submit', 'complete').length, 2)
    },
  },
]

await mkdir(evidence, { recursive: true })
const browser = await (await chromium()).launch({
  headless: true,
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
})
let failures = 0
try {
  for (const spec of specs) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const observed = {
      name: spec.name,
      requests: [],
      boardCalls: 0,
      guessCalls: 0,
      completeCalls: 0,
      consoleErrors: [],
      pageErrors: [],
    }
    let page
    try {
      await context.addInitScript(() => {
        const nativeNow = performance.now.bind(performance)
        let offsetMs = 0
        Object.defineProperty(performance, 'now', { configurable: true, value: () => nativeNow() + offsetMs })
        Object.defineProperty(window, '__advanceConnectionsMonotonic', {
          configurable: false,
          value: (deltaMs) => { offsetMs += deltaMs },
        })
      })
      const payload = Buffer.from(JSON.stringify({ id: studentId, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
      await context.addCookies([{
        name: 'session', domain: 'localhost', path: '/', httpOnly: true,
        value: `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`,
      }])
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) return route.abort('blockedbyclient')
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const body = parseBody(route.request())
        observed.requests.push({ path: url.pathname, method: route.request().method(), body })
        if (url.pathname === '/api/auth/me') return fulfillJson(route, { ok: true, id: studentId, arm: spec.arm })
        if (url.pathname === '/api/events') return fulfillJson(route, { ok: true })
        if (url.pathname === '/api/connections/board') {
          observed.boardCalls += 1
          return spec.board({ route, url, body, observed })
        }
        if (url.pathname === '/api/connections/submit') {
          if (body?.kind === 'guess') observed.guessCalls += 1
          if (body?.kind === 'complete') observed.completeCalls += 1
          return spec.submit({ route, url, body, observed })
        }
        return fulfillJson(route, { ok: false, error: `Unmocked API ${url.pathname}` }, 501)
      })
      page = await context.newPage()
      page.on('console', (message) => { if (message.type() === 'error') observed.consoleErrors.push(message.text()) })
      page.on('pageerror', (error) => observed.pageErrors.push(String(error)))
      await page.goto(`${origin}/games/connections`, { waitUntil: 'networkidle' })
      await spec.run({ page, observed })
      const unexpectedConsoleErrors = observed.consoleErrors.filter((error) =>
        !(spec.allowedConsoleErrors ?? []).some((allowed) => error.includes(allowed)))
      assert.deepEqual(unexpectedConsoleErrors, [])
      assert.deepEqual(observed.pageErrors, [])
      await page.screenshot({ path: path.join(evidence, `${spec.name}.png`), fullPage: true })
      observed.passed = true
      console.log(`PASS ${spec.name}`)
    } catch (error) {
      failures += 1
      observed.passed = false
      observed.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      if (page) {
        try { await page.screenshot({ path: path.join(evidence, `${spec.name}-FAILED.png`), fullPage: true }) } catch {}
      }
      console.error(`FAIL ${spec.name}: ${observed.error}`)
    } finally {
      report.scenarios.push(observed)
      await context.close()
    }
  }
} finally {
  await browser.close()
  report.passed = failures === 0
  report.failureCount = failures
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify(report, null, 2))
}

if (failures > 0) process.exitCode = 1
