import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { adapter, readJson, repo, saveJson } from '../proxy/files.js'

const source = 'dotfiles-claude-proxy'
const host = { role: 'host', url: 'https://host.example:8317', api_key: 'private-key', management_key: 'private-management' }
let home, profile, template, claude, t3, state, binary, env

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'proxy-'))
  state = join(home, '.cli-proxy-api')
  profile = join(state, 'client.json')
  template = join(home, 'tracked.json')
  claude = join(home, '.claude/settings.json')
  t3 = join(home, '.t3/userdata/settings.json')
  binary = join(home, 'claude')
  env = { HOME: home, PATH: `${home}:/usr/bin:/bin` }
  symlinkSync(process.execPath, join(home, process.versions.bun ? 'bun' : 'node'))
  symlinkSync(join(repo, 'scripts/bin/agent-proxy'), join(home, 'agent-proxy'))
  writeFileSync(binary, '#!/bin/sh\ncat\nexit 7\n', { mode: 0o755 })
  saveJson(template, { env: { EXISTING: 'keep' } })
  mkdirSync(dirname(claude))
  symlinkSync(template, claude)
  saveJson(t3, { unrelated: true })
  saveJson(profile, { ...host, role: 'client', claude_binary: binary })
})

afterEach(() => rmSync(home, { recursive: true, force: true }))

function run(args, status = 0, input, command = join(home, 'agent-proxy')) {
  const result = spawnSync(command, args, { env, input, encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, status, result.error?.message ?? result.stderr)
  return result.stdout
}

test('import, reapply and disable preserve tracked settings, T3 references and original binary', () => {
  const transfer = join(home, 'host.json')
  saveJson(transfer, { ...host, unrelated: true, claude_binary: '/host/claude' })
  run(['client', transfer])
  assert.deepEqual(readJson(profile), { ...host, role: 'client', enabled: true, claude_binary: binary })
  assert.equal(lstatSync(claude).isSymbolicLink(), false)
  assert.deepEqual(readJson(template), { env: { EXISTING: 'keep' } })
  assert.deepEqual(readJson(claude).env, { EXISTING: 'keep', ANTHROPIC_AUTH_TOKEN: host.api_key, ANTHROPIC_BASE_URL: host.url })
  const files = { 'claude-url': host.url, 'opencode-url': host.url + '/v1', 'opencode-key': host.api_key }
  for (const [file, value] of Object.entries(files)) assert.equal(readFileSync(join(state, file), 'utf8'), value)
  for (const path of [profile, claude, t3, join(state, 'opencode-key')]) assert.equal(statSync(path).mode & 0o777, 0o600)
  const settings = readJson(t3)
  assert.ok(settings.unrelated && settings.autoResumeLimitedThreads)
  assert.equal(settings.providerInstances.claudeAgent.config.binaryPath, adapter)
  settings.usageLimitSources[source].managementKey = '__secret_reference__'
  settings.providerInstances.claudeAgent.config.binaryPath = '/other/checkout/claude-proxy'
  saveJson(t3, settings)
  run(['apply', '--template', template])
  assert.equal(readJson(t3).usageLimitSources[source].managementKey, '__secret_reference__')
  assert.equal(readJson(profile).claude_binary, binary)
  run(['disable'])
  for (const file of Object.keys(files)) assert.ok(!existsSync(join(state, file)))
  assert.equal(readJson(t3).providerInstances.claudeAgent.config.binaryPath, binary)
  saveJson(template, { theme: 'light' })
  run(['apply', '--template', template])
  assert.deepEqual(readJson(claude), { theme: 'light' })
  assert.equal(readJson(profile).enabled, false)
  assert.ok(!readJson(t3).usageLimitSources[source])
})

test('host rejects imports and keeps existing connection until login', () => {
  saveJson(profile, host)
  run(['client', profile], 1)
  assert.deepEqual(readJson(profile), host)
  run(['apply'])
  assert.deepEqual(readJson(claude), readJson(template))
  const proxy = join(home, '.local/bin/cli-proxy-api')
  mkdirSync(dirname(proxy), { recursive: true })
  writeFileSync(proxy, '#!/bin/sh\necho "$3"\n', { mode: 0o755 })
  run(['login', 'unknown'], 1)
  saveJson(join(state, 'accounts/chatgpt.json'), { type: 'codex' })
  assert.match(run(['login', 'chatgpt']), /--codex-login/)
  assert.equal(readFileSync(join(state, 'opencode-url'), 'utf8'), 'http://127.0.0.1:8317/v1')
  assert.deepEqual(readJson(claude), readJson(template))
  assert.ok(!readJson(t3).providerInstances)
  saveJson(join(state, 'accounts/account.json'), { type: 'claude' })
  assert.match(run(['login']), /--claude-login/)
  assert.equal(readJson(claude).env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:8317')
  assert.equal(readJson(t3).usageLimitSources[source].url, 'http://127.0.0.1:8317')
  assert.equal(readJson(profile).url, host.url)
})

function failure(duration) {
  return { type: 'assistant', error: 'rate_limit', session_id: 'test',
    message: { content: [{ type: 'text', text: `cooling down (reset after ${duration})` }] } }
}

test('adapter emits both T3 deadlines and preserves exit status and unrelated lines', () => {
  const pass = ['diagnostic', '[]', ...[
    failure('unknown'), failure('0s'), failure('999999h'), { ...failure('1h'), type: 'result' },
    { ...failure('1h'), parent_tool_use_id: 'child' },
    { ...failure('1h'), api_error_params: { rate_limit_info: { resetsAt: 1234 } } },
  ].map(m => JSON.stringify(m))].join('\n') + '\n'
  const delays = { '59s': 59, '2m': 120, '3h': 10800, '2h5s': 7205, '1h2m3s': 3723 }
  const input = pass + Object.keys(delays).map(d => JSON.stringify(failure(d))).join('\n') + '\n'
  const start = Math.floor(Date.now() / 1000)
  const output = run(['--output-format', 'stream-json'], 7, input, adapter)
  assert.ok(output.startsWith(pass))
  const lines = output.slice(pass.length).trim().split('\n').map(line => JSON.parse(line))
  for (const [duration, delay] of Object.entries(delays)) {
    const [event, assistant] = lines.splice(0, 2)
    assert.equal(event.type, 'rate_limit_event')
    assert.equal(event.session_id, 'test')
    assert.equal(event.rate_limit_info.status, 'rejected')
    const timestamp = event.rate_limit_info.resetsAt - delay - 2
    assert.ok(timestamp >= start && timestamp <= Math.floor(Date.now() / 1000))
    assert.deepEqual(assistant.api_error_params.rate_limit_info, event.rate_limit_info)
    assert.deepEqual(assistant.message, failure(duration).message)
  }
  assert.equal(lines.length, 0)
  assert.equal(run([], 7, input, adapter), input)
  saveJson(profile, { ...readJson(profile), enabled: false })
  assert.equal(run(['--output-format=stream-json'], 7, input, adapter), input)
})

test('only mise-managed updates go through mise upgrade', () => {
  run(['update'], 7, '', adapter)
  writeFileSync(binary, '#!/bin/sh\nexec mise x claude -- claude "$@"\n')
  writeFileSync(join(home, 'mise'), '#!/bin/sh\necho "$@"\n', { mode: 0o755 })
  assert.equal(run(['update'], 0, '', adapter), 'upgrade claude\n')
  assert.equal(run(['--version'], 0, '', adapter), 'x claude -- claude --version\n')
})
