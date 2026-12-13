import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const children = new Map()
let stopping = false

const stop = (exitCode = 0) => {
  if (stopping) return
  stopping = true
  process.exitCode = exitCode
  for (const child of children.values()) {
    if (!child.killed) child.kill()
  }
}

const start = (name, script, args = []) => {
  const child = spawn(process.execPath, [join(root, script), ...args], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  children.set(name, child)
  child.on('error', (error) => {
    console.error(`Unable to start ${name}:`, error)
    if (name === 'vite') stop(1)
  })
  child.on('exit', (code, signal) => {
    children.delete(name)
    if (stopping) return
    if (name === 'api') {
      console.error(`Local API stopped${signal ? ` (${signal})` : ` with exit code ${code}`}. Restart npm run dev after fixing its configuration.`)
      return
    }
    stop(code ?? 1)
  })
}

start('api', 'server/index.js')
start('vite', 'node_modules/vite/bin/vite.js', process.argv.slice(2))

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
