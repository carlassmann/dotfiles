import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { priorities, resetFirst, warmup, warmupChatGPT } from '../proxy/accounts.js'

const now = Math.floor(Date.now() / 1000)
const hour = 3600
const day = 24 * hour
const window = (delta, utilization = 10) => ({ resets_at: new Date((now + delta) * 1000).toISOString(), utilization })
const usage = (days, weekly, session) => ({ seven_day: window(days * day, weekly), five_hour: window(hour, session) })

test('weekly deadline wins over utilization, exhausted quotas rank last', () => {
  const ranked = priorities([
    { name: 'week-full', usage: usage(2, 100) },
    { name: 'just-reset', usage: usage(7) },
    { name: 'session-full', usage: usage(1, 50, 100) },
    { name: 'early', usage: usage(5 / 24, 53) },
    { name: 'late', usage: usage(3, 71) },
  ], now)
  assert.deepEqual(ranked.map(r => [r.name, r.priority]), [
    ['early', 5], ['late', 4], ['just-reset', 3], ['session-full', -4], ['week-full', -5],
  ])
})

test('rejects missing, stale, timezone-free or malformed quota windows', () => {
  for (const seven_day of [null, {}, window(-1), window(day, NaN), window(day, true), window(day, 101),
    { resets_at: '2099-01-01', utilization: 10 }]) {
    assert.throws(() => priorities([{ name: 'bad', usage: { seven_day } }], now))
  }
})

let api, files, windows, writes, started, errors, timers

beforeEach(() => {
  files = [
    { name: 'busy', provider: 'claude', auth_index: 'busy', priority: 8 },
    { name: 'idle', provider: 'claude', auth_index: 'idle' },
    { name: 'other', provider: 'codex', auth_index: 'other', priority: 50 },
    { name: 'off', provider: 'claude', auth_index: 'off', disabled: true },
  ]
  windows = {
    busy: { seven_day: window(4 * day), five_hour: window(5 * hour - 300) },
    idle: { seven_day: window(day), five_hour: null },
  }
  errors = {}
  writes = []
  started = []
  timers = []
  api = {
    state: mkdtempSync(join(tmpdir(), 'accounts-')),
    setTimer: enabled => timers.push(enabled),
    async management(path, body, method) {
      if (path === '/auth-files') return { files: structuredClone(files) }
      if (path === '/auth-files/fields') {
        assert.equal(method, 'PATCH')
        assert.deepEqual(Object.keys(body), ['name', 'priority'])
        writes.push(body)
        files.find(a => a.name === body.name).priority = body.priority
        return { status: 'ok' }
      }
      assert.equal(path, '/api-call')
      const key = body.auth_index
      assert.equal(body.header.Authorization, 'Bearer $TOKEN$')
      if (body.method === 'GET') {
        assert.equal(body.url, 'https://api.anthropic.com/api/oauth/usage')
        return { status_code: errors[key] ?? 200, body: JSON.stringify(windows[key]) }
      }
      assert.equal(body.method, 'POST')
      assert.equal(body.url, 'https://api.anthropic.com/v1/messages?beta=true')
      started.push(key)
      return { status_code: 200, header: { 'Anthropic-Ratelimit-Unified-5h-Reset': [String(now + 5 * hour)] } }
    },
  }
})

afterEach(() => rmSync(api.state, { recursive: true, force: true }))

test('ChatGPT targets each enabled subscription once and retries only incomplete streams', async () => {
  files[2].id_token = { chatgpt_account_id: 'first' }
  files.push({ provider: 'codex', auth_index: 'second', chatgpt_account_id: 'first' },
    { provider: 'codex', auth_index: 'disabled', disabled: true })
  api.management = async (path, body) => {
    if (path === '/auth-files') return { files }
    assert.equal(body.header.Authorization, 'Bearer $TOKEN$')
    assert.equal(body.header['ChatGPT-Account-Id'], 'first')
    started.push(body.auth_index)
    return { status_code: 200, body: started.length === 1 ? 'data: {"type":"response.failed"}' : 'data: {"type":"response.completed"}' }
  }
  assert.equal(await warmupChatGPT(api), 1)
  assert.equal(await warmupChatGPT(api), 0)
  assert.equal(await warmupChatGPT(api), 0)
  assert.deepEqual(started, ['other', 'second', 'other'])
})

test('ranking is idempotent and restores disabled accounts too', async () => {
  await resetFirst(api, 'enable')
  assert.deepEqual(files.map(a => a.priority), [1, 2, 50, undefined])
  await resetFirst(api)
  assert.equal(writes.length, 2)
  files[0].disabled = true
  await resetFirst(api, 'disable')
  assert.deepEqual(files.map(a => a.priority), [8, 0, 50, undefined])
  assert.deepEqual(timers, [true, false])
  assert.ok(!existsSync(join(api.state, 'routing-priorities.json')))
})

test('preview and failed snapshots leave state and priorities alone', async () => {
  await resetFirst(api, 'dry-run')
  for (const code of [401, 429]) {
    errors.idle = code
    await assert.rejects(resetFirst(api), new RegExp(`HTTP ${code}`))
  }
  assert.deepEqual(writes, [])
  assert.ok(!existsSync(join(api.state, 'routing-priorities.json')))
})

test('follow starts idle accounts only once despite delayed usage reporting', async () => {
  assert.equal(await warmup(api, true), 0)
  assert.equal(await warmup(api, true), 0)
  assert.deepEqual(started, ['idle'])
})

test('follow needs a fresh opening and room before the next scheduled window', async () => {
  assert.equal(await warmup({ ...api, nextRun: now + 3 * hour }, true), 0)
  windows.busy.five_hour = window(360)
  assert.equal(await warmup(api, true), 0)
  windows.busy.five_hour = null
  assert.equal(await warmup(api, true), 0)
  assert.deepEqual(started, [])
  assert.equal(await warmup(api), 0)
  assert.deepEqual(started, ['busy', 'idle'])
})

test('weekly exhaustion blocks scheduled warm-ups', async () => {
  windows.idle.seven_day = window(day, 100)
  assert.equal(await warmup(api), 0)
  assert.deepEqual(started, [])
})

function recorded(reset, days) {
  return { signals: {
    'Anthropic-Ratelimit-Unified-5h-Reset': String(reset),
    'Anthropic-Ratelimit-Unified-5h-Utilization': '0.2',
    'Anthropic-Ratelimit-Unified-7d-Reset': String(now + days * day),
    'Anthropic-Ratelimit-Unified-7d-Utilization': '0.3',
  } }
}

test('429 fallback ranks by recorded headers, skips unknown accounts and respects rejected weekly quotas', async () => {
  files[0].quota = recorded(now + 5 * hour - 300, 4)
  files[1].quota = recorded(now - hour, 1)
  errors = { busy: 429, idle: 429, unknown: 429 }
  await resetFirst(api)
  assert.deepEqual(files.slice(0, 2).map(a => a.priority), [1, 2])
  files.push({ name: 'unknown', provider: 'claude', auth_index: 'unknown' })
  const signals = files[1].quota.signals
  signals['Anthropic-Ratelimit-Unified-7d-Status'] = 'rejected'
  assert.equal(await warmup(api), 1)
  assert.deepEqual(started, [])
  delete signals['Anthropic-Ratelimit-Unified-7d-Status']
  assert.equal(await warmup(api, true), 1)
  assert.deepEqual(started, ['idle'])
})
