import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { home, locked, profilePath, readJson, repo, run, saveJson, state, writePrivate } from './files.js'
import { apply, disable, localUrl } from './settings.js'
import { resetFirst, warmup, warmupChatGPT } from './accounts.js'

const VERSION = '8.1.0'
const binary = join(home, '.local/bin/cli-proxy-api')
const configPath = join(state, 'config.yaml')
const schedule = 'agent-proxy-warmup-schedule.timer'
const routingTimer = 'cli-proxy-reset-first.timer'

async function request(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000), ...options })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response
}

async function installBinary() {
  const arch = { x64: 'amd64', arm64: 'aarch64' }[process.arch]
  if (!arch) throw new Error('Unsupported host platform')
  const asset = `CLIProxyAPI_${VERSION}_linux_${arch}.tar.gz`
  const base = `https://github.com/router-for-me/CLIProxyAPI/releases/download/v${VERSION}`
  const archive = Buffer.from(await (await request(`${base}/${asset}`)).arrayBuffer())
  const checksums = await (await request(`${base}/checksums.txt`)).text()
  const expected = checksums.split(/\r?\n/).map(line => line.split(/\s+\*?/)).find(([, file]) => file === asset)?.[0]
  if (createHash('sha256').update(archive).digest('hex') !== expected) throw new Error('Release checksum mismatch')
  const tar = (...args) => execFileSync('tar', args, { input: archive, maxBuffer: 256 * 1024 * 1024 })
  const member = tar('-tzf', '-').toString().split('\n').find(name => /(^|\/)cli-proxy-api$/.test(name))
  if (!member) throw new Error('Missing cli-proxy-api in archive')
  writePrivate(binary, tar('-xOzf', '-', '--', member), 0o755)
  console.log(`Installed CLIProxyAPI ${VERSION}`)
}

function installUnits(...names) {
  const units = join(home, '.config/systemd/user')
  mkdirSync(units, { recursive: true })
  for (const name of names) copyFileSync(join(repo, 'linux/systemd', name), join(units, name))
  run('systemctl', '--user', 'daemon-reload')
}

function setTimer(enabled) {
  if (enabled) {
    const command = join(home, '.local/bin/agent-proxy')
    const existing = lstatSync(command, { throwIfNoEntry: false })
    if (!existing || existing.isSymbolicLink()) {
      rmSync(command, { force: true })
      symlinkSync(join(repo, 'scripts/bin/agent-proxy'), command)
    }
    installUnits('cli-proxy-reset-first.service', routingTimer)
  }
  run('systemctl', '--user', enabled ? 'enable' : 'disable', '--now', routingTimer)
}

function saveProfile(profile) {
  mkdirSync(state, { recursive: true, mode: 0o700 })
  chmodSync(state, 0o700)
  saveJson(profilePath, profile)
}

async function host() {
  if (process.platform !== 'linux') throw new Error('Host service requires Linux; macOS supports client mode.')
  const profile = readJson(profilePath, null)
  if (profile && profile.role !== 'host') throw new Error('Already configured as a client; disable it before hosting.')
  const dns = JSON.parse(run('tailscale', 'status', '--json')).Self.DNSName.replace(/\.$/, '')
  await installBinary()
  const url = `https://${dns}:8317`
  const api_key = profile?.api_key ?? randomBytes(32).toString('base64url')
  const management_key = profile?.management_key ?? randomBytes(32).toString('base64url')
  saveProfile({ ...profile, role: 'host', url, enabled: true, api_key, management_key })
  if (!existsSync(configPath)) {
    const config = readJson(join(repo, 'agents/proxy/config.json'))
    config.access['api-keys'] = [api_key]
    config.management['secret-key'] = management_key
    config.oauth['auth-dir'] = join(state, 'accounts')
    saveJson(configPath, config)
  }
  installUnits('cli-proxy-api.service', 'agent-proxy-warmup.service', 'agent-proxy-warmup.timer',
    'agent-proxy-warmup-schedule.service', schedule, 'agent-proxy-chatgpt.service', 'agent-proxy-chatgpt.timer')
  run('systemctl', '--user', 'enable', '--now', 'cli-proxy-api.service', 'agent-proxy-warmup.timer', schedule, 'agent-proxy-chatgpt.timer')
  run('tailscale', 'serve', '--bg', '--https=8317', localUrl)
  setTimer(true)
  apply()
  console.log(`Dashboard: ${url}/management.html\nAdd each account: agent-proxy login claude or agent-proxy login chatgpt`)
}

function client(path) {
  const { url, api_key, management_key } = readJson(path.replace(/^~\//, `${home}/`))
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw new Error('Client profile requires an HTTPS URL')
  if (!api_key || !management_key) throw new Error(`Client profile missing ${!api_key ? 'api_key' : 'management_key'}`)
  if (readJson(profilePath).role === 'host') throw new Error('This machine hosts the proxy; do not replace its profile.')
  saveProfile({ url, api_key, management_key, role: 'client', enabled: true })
  apply()
}

async function status() {
  const profile = readJson(profilePath, null)
  if (!profile) throw new Error('No proxy profile. Run agent-proxy host or agent-proxy client PROFILE.')
  for (const [endpoint, key] of [['/v1/models', profile.api_key], ['/v0/management/auth-files', profile.management_key]]) {
    const response = await request(profile.url + endpoint, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
    })
    const data = await response.json()
    console.log(`${endpoint}: OK, ${(data.data ?? data.files ?? []).length} entries`)
  }
  console.log(`Dashboard: ${profile.url}/management.html`)
}

const help = `Usage: agent-proxy COMMAND
  host                         Install Linux host service and Tailscale HTTPS
  client PROFILE               Import a private host profile
  apply [--template PATH]      Reapply local settings
  status                       Check API and management access
  disable                      Disconnect without deleting accounts
  login [claude|chatgpt]       Add an account on this host (default: claude)
  warmup [--follow]            Start idle windows now or follow a fresh window
  warmup-chatgpt               Send one request per enabled ChatGPT account per day
  reset-first [--dry-run | --enable | --disable]
                               Rank by weekly reset, preview, enable timer or restore`

async function main([command, ...args]) {
  const options = { help: { type: 'boolean', short: 'h' } }
  if (command === 'apply') options.template = { type: 'string' }
  if (command === 'warmup') options.follow = { type: 'boolean' }
  if (command === 'reset-first') {
    for (const mode of ['dry-run', 'enable', 'disable']) options[mode] = { type: 'boolean' }
  }
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true })
  if (values.help || command === '--help' || command === '-h') return console.log(help)
  const [provider = 'claude'] = positionals
  if (command === 'login') {
    if (positionals.length > 1 || !['claude', 'chatgpt', 'codex'].includes(provider)) throw new Error(help)
  } else if (positionals.length !== (command === 'client' ? 1 : 0) || Object.keys(values).length > 1) throw new Error(help)
  switch (command) {
    case 'host': return host()
    case 'client': return client(positionals[0])
    case 'apply': return apply(values.template)
    case 'status': return status()
    case 'disable': return disable()
    case 'login': case 'warmup': case 'warmup-chatgpt': case 'reset-first': break
    default: throw new Error(help)
  }
  const profile = readJson(profilePath)
  if (profile.role !== 'host') throw new Error(`Run ${command} on the proxy host`)
  if (command === 'login') {
    const flag = provider === 'claude' ? '--claude-login' : '--codex-login'
    execFileSync(binary, ['--config', configPath, flag], { stdio: 'inherit' })
    saveProfile({ ...readJson(profilePath), enabled: true })
    return apply()
  }
  async function management(path, body, method = body ? 'POST' : 'GET') {
    const response = await request(`${localUrl}/v0/management${path}`, {
      method, body: JSON.stringify(body),
      headers: { Authorization: `Bearer ${profile.management_key}`, 'Content-Type': 'application/json' },
    })
    return response.json()
  }
  if (command === 'reset-first') {
    return locked('routing', () => resetFirst({ management, state, setTimer }, Object.keys(values)[0]))
  }
  if (command === 'warmup-chatgpt') {
    if (await locked('chatgpt-warmup', () => warmupChatGPT({ management, state }))) process.exitCode = 1
    return
  }
  await locked('warmup', async () => {
    const next = values.follow && run('systemctl', '--user', '--timestamp=unix', 'show', schedule,
      '--property=NextElapseUSecRealtime', '--value')
    const nextRun = next && Number(next.replace(/^@/, ''))
    if (await warmup({ management, state, nextRun }, values.follow)) process.exitCode = 1
  })
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
