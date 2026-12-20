import { join } from 'node:path'
import { rmSync } from 'node:fs'
import { readJson, saveJson } from './files.js'

const windowSeconds = 5 * 3600
const accountHeaders = {
  Authorization: 'Bearer $TOKEN$',
  'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
  'anthropic-version': '2023-06-01',
  'Content-Type': 'application/json',
  'User-Agent': 'claude-cli/2.1.0 (external, cli)',
  'x-app': 'cli',
}

function accountCall(management, account, endpoint, data) {
  return management('/api-call', {
    auth_index: account.auth_index,
    method: data ? 'POST' : 'GET',
    url: `https://api.anthropic.com${endpoint}`,
    header: accountHeaders,
    data: JSON.stringify(data),
  })
}

function recordedUsage(signals, now) {
  function window(period) {
    const prefix = `Anthropic-Ratelimit-Unified-${period}-`
    const reset = Number(signals[prefix + 'Reset'])
    const fraction = Number(signals[prefix + 'Utilization'])
    if (!Number.isFinite(reset) || reset <= now || !Number.isFinite(fraction)) return null
    return {
      utilization: signals[prefix + 'Status'] === 'rejected' ? 100 : Math.min(fraction * 100, 100),
      resets_at: new Date(reset * 1000).toISOString(),
    }
  }
  return { five_hour: window('5h'), seven_day: window('7d') }
}

async function usageSnapshot(management, account, now) {
  let result
  try {
    result = await accountCall(management, account, '/api/oauth/usage')
    if (result.status_code !== 200) throw new Error(`usage lookup failed with HTTP ${result.status_code}`)
  } catch (error) {
    // Anthropic can rate-limit usage reads. CLIProxyAPI keeps the last response headers.
    const signals = account.quota?.signals
    if (!signals || !Object.keys(signals).length) throw error
    return recordedUsage(signals, now)
  }
  return JSON.parse(result.body)
}

function resetTime(window) {
  if (!window?.resets_at) return null
  const reset = Date.parse(window.resets_at) / 1000
  if (!Number.isFinite(reset)) throw new Error('Invalid quota reset')
  return reset
}

function quotaWindow(window, now) {
  const percent = window?.utilization
  const reset = resetTime(window)
  if (!Number.isFinite(percent) || percent < 0 || percent > 100 ||
      reset == null || reset <= now || !/(Z|[+-]\d\d:?\d\d)$/.test(window.resets_at)) {
    throw new Error('Missing, stale or invalid quota window; priorities unchanged.')
  }
  return { reset, blocked: percent >= 100 }
}

export function priorities(snapshots, now) {
  const ranked = snapshots.map(({ name, usage }) => {
    const week = quotaWindow(usage.seven_day, now)
    const session = usage.five_hour == null ? null : quotaWindow(usage.five_hour, now)
    return { name, reset: week.reset, blocked: week.blocked || !!session?.blocked }
  })
  ranked.sort((a, b) => a.blocked - b.blocked || a.reset - b.reset || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return ranked.map((entry, i) => ({ ...entry, priority: entry.blocked ? -i - 1 : ranked.length - i }))
}

export async function resetFirst({ management, state, setTimer }, mode) {
  const path = join(state, 'routing-priorities.json')
  const saved = readJson(path)
  const original = new Map(Object.entries(saved.original ?? {}))
  const { files } = await management('/auth-files')
  const accounts = files.filter(a => a.provider === 'claude' && (!a.disabled || mode === 'disable'))
  const current = new Map(accounts.map(a => [a.name, a.priority ?? 0]))
  async function update(name, priority) {
    if (current.get(name) !== priority) await management('/auth-files/fields', { name, priority }, 'PATCH')
  }
  if (mode === 'disable') {
    setTimer(false)
    for (const { name } of accounts) {
      if (original.has(name)) await update(name, original.get(name))
    }
    rmSync(path, { force: true })
    return console.log('Reset-first routing disabled; original priorities restored.')
  }
  if (!accounts.length) return console.log('No enabled Claude accounts to rank.')
  const now = Date.now() / 1000
  const snapshots = []
  for (const account of accounts) {
    if (!account.auth_index) throw new Error(`Missing auth_index for ${account.name}`)
    snapshots.push({ name: account.name, usage: await usageSnapshot(management, account, now) })
  }
  const ranked = priorities(snapshots, now)
  if (mode !== 'dry-run') {
    // Persist rollback data before the first PATCH, even if a later one fails.
    for (const [name, priority] of current) if (!original.has(name)) original.set(name, priority)
    saved.original = Object.fromEntries(original)
    saveJson(path, saved)
    for (const { name, priority } of ranked) await update(name, priority)
    saveJson(path, { ...saved, ranked, checked_at: new Date().toISOString() })
    if (mode === 'enable') setTimer(true)
  }
  for (const { priority, name, reset, blocked } of ranked) {
    const date = new Date(reset * 1000).toLocaleString()
    console.log(`priority ${priority}: ${name}, weekly reset ${date}, ${blocked ? 'quota exhausted' : 'available'}`)
  }
}

async function startWindow(management, account) {
  // Usage reporting ignores very short replies.
  const result = await accountCall(management, account, '/v1/messages?beta=true', {
    model: 'claude-haiku-5-5', max_tokens: 300,
    system: "You are Claude Code, Anthropic's official CLI for Claude.",
    messages: [{ role: 'user', content: 'Count from 1 to 100, one number per line.' }],
  })
  if (result.status_code !== 200) throw new Error(`warm-up failed with HTTP ${result.status_code}: ${result.body?.slice(0, 200)}`)
  const header = Object.entries(result.header ?? {}).find(([key]) => key.toLowerCase() === 'anthropic-ratelimit-unified-5h-reset')
  const reset = Number(header?.[1]?.[0] ?? Date.now() / 1000 + windowSeconds)
  if (!Number.isFinite(reset)) throw new Error('Invalid warm-up reset')
  return reset
}

function clock(epoch) {
  return new Date(epoch * 1000).toTimeString().slice(0, 5)
}

export async function warmupChatGPT({ management, state }) {
  const { files } = await management('/auth-files')
  const accounts = files.filter(file => file.provider === 'codex' && !file.disabled)
  if (!accounts.length) throw new Error('No enabled ChatGPT accounts')
  const path = join(state, 'chatgpt-warmup.json')
  const today = new Date().toDateString()
  const completed = readJson(path)
  let failures = 0
  for (const [index, account] of accounts.entries()) {
    const name = `ChatGPT ${index + 1}`
    const id = [account, account.metadata, account.attributes]
      .map(source => source?.chatgpt_account_id ?? source?.chatgptAccountId ?? source?.id_token?.chatgpt_account_id)
      .find(Boolean)
    if (!id || !account.auth_index) {
      console.error(`${name}: missing account identifier`)
      failures++
      continue
    }
    // Two seats in the same workspace share a ChatGPT account ID.
    if (completed[account.auth_index] === today) continue
    try {
      const result = await management('/api-call', {
        auth_index: account.auth_index,
        method: 'POST',
        url: 'https://chatgpt.com/backend-api/codex/responses',
        header: {
          Authorization: 'Bearer $TOKEN$', 'ChatGPT-Account-Id': id,
          'Content-Type': 'application/json', Accept: 'text/event-stream',
        },
        data: JSON.stringify({
          model: 'gpt-6.1-terra', store: false, stream: true,
          instructions: 'Reply with OK only.',
          input: [{ role: 'user', content: [{ type: 'input_text', text: 'Ping' }] }],
        }),
      })
      if (result.status_code !== 200 || !/^data: *\{.*"type":\s*"response\.completed"/m.test(result.body)) {
        throw new Error(`no completed response (HTTP ${result.status_code})`)
      }
      completed[account.auth_index] = today
      saveJson(path, completed)
      console.log(`${name}: warm-up completed`)
    } catch (error) {
      failures++
      console.error(`${name}: ${error.message}`)
    }
  }
  return failures
}

export async function warmup({ management, state, nextRun }, follow = false) {
  const now = Date.now() / 1000
  if (follow && nextRun && now + windowSeconds > nextRun) {
    console.log(`Waiting for scheduled warm-up at ${clock(nextRun)}.`)
    return 0
  }
  const path = join(state, 'warmup.json')
  // Usage can lag behind a fresh warm-up.
  const started = new Map(Object.entries(readJson(path)).filter(([, reset]) => reset > now))
  const { files } = await management('/auth-files')
  const windows = []
  let failures = 0
  for (const account of files) {
    const key = account.auth_index
    if (account.provider !== 'claude' || account.disabled || !key) continue
    const name = account.email ?? key
    try {
      const { seven_day, five_hour } = await usageSnapshot(management, account, now)
      const weekly = resetTime(seven_day)
      if (seven_day?.utilization >= 100 && (weekly == null || weekly > now)) {
        console.log(`${name}: weekly quota exhausted${weekly ? ` until ${new Date(weekly * 1000).toLocaleString()}` : ''}`)
        continue
      }
      windows.push({ account, name, reset: Math.max(resetTime(five_hour) ?? 0, started.get(key) ?? 0) })
    } catch (error) {
      console.log(`${name}: ${error.message}`)
      failures++
    }
  }
  // Allow for the timer interval and Anthropic rounding starts down to ten minutes.
  if (follow && !windows.some(w => w.reset >= now + windowSeconds - 15 * 60)) {
    console.log('No recently opened 5h window to follow.')
    return failures
  }
  for (const { account, name, reset } of windows) {
    if (reset > now) {
      console.log(`${name}: window running until ${clock(reset)}`)
      continue
    }
    try {
      const until = await startWindow(management, account)
      started.set(account.auth_index, until)
      console.log(`${name}: window started, resets ${clock(until)}`)
    } catch (error) {
      console.log(`${name}: ${error.message}`)
      failures++
    }
  }
  saveJson(path, Object.fromEntries(started))
  return failures
}
