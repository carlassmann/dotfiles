import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { constants } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { adapter, profilePath, readJson } from './files.js'

const cooldown = /cooling down.*\(reset after (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\)/

function translate(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return line
  }
  if (message?.type !== 'assistant' || message.error !== 'rate_limit' || message.parent_tool_use_id != null) return line
  const params = message.api_error_params ?? {}
  const existing = params.rate_limit_info ?? {}
  if (typeof params !== 'object' || Array.isArray(params) || typeof existing !== 'object' ||
      Array.isArray(existing) || existing.resetsAt != null) return line
  const content = message.message?.content
  if (!Array.isArray(content)) return line
  const match = content.filter(block => block?.type === 'text').map(block => block.text).join('\n').match(cooldown)
  if (!match) return line
  const [, hours = 0, minutes = 0, seconds = 0] = match
  const delay = hours * 3600 + minutes * 60 + Number(seconds)
  if (delay <= 0 || delay > 30 * 86400) return line
  // The proxy rounds remaining time, so allow two seconds at the boundary.
  const info = { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + delay + 2 }
  message.api_error_params = { ...params, rate_limit_info: { ...existing, ...info } }
  const event = { type: 'rate_limit_event', rate_limit_info: info, uuid: randomUUID(), session_id: message.session_id ?? '' }
  return `${JSON.stringify(event)}\n${JSON.stringify(message)}\n`
}

async function* translateStream(output) {
  let pending = ''
  for await (const chunk of output) {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()
    for (const line of lines) yield translate(line + '\n')
  }
  if (pending) yield translate(pending)
}

function miseManaged(path) {
  return realpathSync(path).includes('/mise/') ||
    (statSync(path).size < 4096 && /\bmise\s+(?:x|exec)\b/.test(readFileSync(path, 'utf8')))
}

async function main(args) {
  const profile = readJson(profilePath)
  const executable = profile.claude_binary
  if (!executable || realpathSync(executable) === realpathSync(adapter)) {
    throw new Error('Missing original Claude binary; run agent-proxy apply.')
  }
  const update = args.length === 1 && args[0] === 'update' && miseManaged(executable)
  const stream = profile.enabled !== false && args.some((arg, i) =>
    arg === '--output-format=stream-json' || (arg === '--output-format' && args[i + 1] === 'stream-json'))
  const child = spawn(update ? 'mise' : executable, update ? ['upgrade', 'claude'] : args, {
    stdio: ['inherit', stream ? 'pipe' : 'inherit', 'inherit'],
  })
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => child.kill(signal))
  }
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve(code ?? 128 + constants.signals[signal]))
  })
  if (stream) {
    const output = pipeline(child.stdout.setEncoding('utf8'), translateStream, process.stdout, { end: false })
    output.catch(() => child.kill())
    await Promise.all([exited, output])
  }
  process.exitCode = await exited
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
