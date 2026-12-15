import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const home = homedir()
export const repo = join(import.meta.dirname, '../..')
export const state = join(home, '.cli-proxy-api')
export const profilePath = join(state, 'client.json')
export const adapter = join(repo, 'scripts/bin/claude-proxy')

export function readJson(path, fallback = {}) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback
}

export function writePrivate(path, data, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}`
  try {
    writeFileSync(temp, data, { mode, flag: 'wx' })
    // Replace the symlink itself so secrets never reach tracked settings.
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function saveJson(path, data) {
  writePrivate(path, JSON.stringify(data, null, 2) + '\n')
}

export function run(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8' }).trim()
}

export async function locked(name, action) {
  const fd = openSync(join(state, `${name}.lock`), 'a', 0o600)
  try {
    // Linux flock stays held by our copy of the open file description.
    execFileSync('flock', ['-x', '3'], { stdio: ['ignore', 'inherit', 'inherit', fd] })
    return await action()
  } finally {
    closeSync(fd)
  }
}
