import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { adapter, home, profilePath, readJson, run, saveJson, state, writePrivate } from './files.js'

const claude = join(home, '.claude/settings.json')
const t3 = join(home, '.t3/userdata/settings.json')
const source = 'dotfiles-claude-proxy'
export const localUrl = 'http://127.0.0.1:8317'

function backup(path) {
  const target = `${path}.before-proxy`
  if (existsSync(path) && !existsSync(target)) writePrivate(target, readFileSync(path))
}

function disconnect() {
  for (const file of ['claude-url', 'opencode-url', 'opencode-key']) {
    rmSync(join(state, file), { force: true })
  }
}

function restoreEnv(settings) {
  const original = readJson(`${claude}.before-proxy`).env ?? {}
  for (const key of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']) {
    delete settings.env?.[key]
    if (key in original) (settings.env ??= {})[key] = original[key]
  }
}

function configureT3(profile, url, ready) {
  backup(t3)
  const settings = readJson(t3)
  const sources = settings.usageLimitSources ??= {}
  const previous = sources[source]
  sources[source] = {
    kind: 'cliproxy', label: 'Claude Pool & ChatGPT Pool', enabled: true, url,
    // T3 may have replaced the key with a secret-store reference.
    managementKey: previous?.url === url ? previous.managementKey ?? profile.management_key : profile.management_key,
  }
  if (ready) {
    const instances = settings.providerInstances ??= {}
    const instance = instances.claudeAgent ??= { driver: 'claudeAgent' }
    const config = instance.config ??= {}
    if (config.binaryPath && basename(config.binaryPath) !== 'claude-proxy') {
      profile.claude_binary = config.binaryPath
    }
    if (!profile.claude_binary) {
      try {
        profile.claude_binary = run('sh', '-c', 'command -v claude')
      } catch {
        throw new Error('Claude executable not found; install Claude before connecting T3.')
      }
    }
    saveJson(profilePath, profile)
    config.binaryPath = adapter
    settings.autoResumeLimitedThreads = true
  }
  saveJson(t3, settings)
}

export function apply(template) {
  const profile = readJson(profilePath, null)
  if (!profile) return
  if (profile.enabled === false) {
    disconnect()
    if (template) saveJson(claude, readJson(template))
    return
  }
  backup(claude)
  const settings = readJson(template ?? claude)
  const host = profile.role === 'host'
  const url = host ? localUrl : profile.url
  const accounts = join(state, 'accounts')
  const providers = new Set()
  if (host && existsSync(accounts)) {
    for (const file of readdirSync(accounts)) {
      if (!file.endsWith('.json')) continue
      const account = readJson(join(accounts, file))
      if (!account.disabled) providers.add(account.type)
    }
  }
  const ready = !host || providers.has('claude')
  if (ready) {
    settings.env ??= {}
    settings.env.ANTHROPIC_BASE_URL = url
    settings.env.ANTHROPIC_AUTH_TOKEN = profile.api_key
    writePrivate(join(state, 'claude-url'), url)
  } else {
    disconnect()
    restoreEnv(settings)
  }
  if (ready || providers.has('codex')) {
    writePrivate(join(state, 'opencode-url'), `${url}/v1`)
    writePrivate(join(state, 'opencode-key'), profile.api_key)
  }
  saveJson(claude, settings)
  if (existsSync(t3)) configureT3(profile, url, ready)
  console.log(ready ? `Claude proxy: ${url}` : 'Claude keeps its existing connection until the first Claude account is logged in.')
  console.log('T3 Code: Settings > Providers > Usage providers.')
}

export function disable() {
  const profile = readJson(profilePath, null)
  if (!profile) return
  const settings = readJson(claude)
  restoreEnv(settings)
  saveJson(claude, settings)
  if (existsSync(t3)) {
    const settings = readJson(t3)
    delete settings.usageLimitSources?.[source]
    const config = settings.providerInstances?.claudeAgent?.config
    if (config?.binaryPath === adapter) config.binaryPath = profile.claude_binary ?? ''
    saveJson(t3, settings)
  }
  disconnect()
  saveJson(profilePath, { ...profile, enabled: false })
  console.log('Client disconnected. Host service and account tokens retained.')
}
