import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { saveJson } from '../proxy/files.js'
import { collectUsage } from '../../agents/opencode/plugins/subscription-usage/usage.js'
import { usagePill } from '../../agents/opencode/plugins/subscription-usage/format.js'

test('shared ChatGPT quota isolates failed accounts, limits and direct login', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const profile = join(dir, 'client.json')
  saveJson(profile, { enabled: true, url: 'https://proxy.example', management_key: 'private' })
  const now = 1800000000000
  const meter = (hours, used) => ({ limit_window_seconds: hours * 3600, used_percent: used, reset_at: now / 1000 + hours * 1800 })
  const usage = used => ({ rate_limit: {
    primary_window: meter(5, used), secondary_window: meter(168, 20), limit_reached: used === 100,
  } })
  const files = ['first', 'second', 'failed', 'disabled'].map(name => ({
    name, provider: 'codex', auth_index: name, id_token: { chatgpt_account_id: name }, disabled: name === 'disabled',
  }))
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/auth-files')) return Response.json({ files })
    if (url.endsWith('/wham/usage')) return Response.json(usage(10))
    const body = JSON.parse(options.body)
    calls.push(body)
    if (body.auth_index === 'failed') return Response.json({ status_code: 401 })
    return Response.json({ status_code: 200, body: JSON.stringify(usage(body.auth_index === 'first' ? 100 : 30)) })
  })
  const { sections } = await collectUsage({ openai: { type: 'oauth', access: 'direct' } }, now, profile)
  assert.deepEqual(calls.map(call => call.auth_index), ['first', 'second', 'failed'])
  for (const call of calls) {
    assert.equal(call.header['ChatGPT-Account-Id'], call.auth_index)
    assert.equal(call.header.Authorization, 'Bearer $TOKEN$')
  }
  const pool = sections.find(section => section.id === 'chatgpt-proxy')
  assert.match(pool.items[2].detail, /401/)
  assert.equal(usagePill('Pool', pool.items, now).label, 'Pool left · 5h 35% · week 80% · ↻ 5h in 2h30m · partial')
  assert.equal(sections.find(section => section.id === 'chatgpt').items[0].windows[0].percent, 10)
})
