import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Enriches PATH with explicitly configured CLI binary directories
 * to structurally eliminate exit code 127 across headless agent runners.
 */
export function enrichedEnv(binaryPaths = [], base = process.env) {
  const dirs = [...new Set(binaryPaths.filter(Boolean).map((p) => dirname(p)))]
  const current = base.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'
  return { ...base, PATH: dirs.length ? `${dirs.join(':')}:${current}` : current }
}

/**
 * Translates TurnMesh `modelPolicy` into harness-specific CLI flags.
 */
export function buildModelArgs(harness, modelPolicy = null) {
  if (!modelPolicy?.model) return []
  const { model, reasoningEffort } = modelPolicy
  if (harness === 'claude') {
    const out = ['--model', model]
    if (reasoningEffort) out.push('--effort', reasoningEffort)
    return out
  }
  if (harness === 'grok') {
    const out = ['--model', model]
    if (reasoningEffort) out.push('--reasoning-effort', reasoningEffort)
    return out
  }
  if (harness === 'codex') {
    const out = ['-m', model]
    if (reasoningEffort) out.push('-c', `model_reasoning_effort=${reasoningEffort}`)
    return out
  }
  if (harness === 'antigravity') {
    return [`--model=${model}`]
  }
  return []
}

const EXIT_BY_ERROR = { ETIMEDOUT: 124, ENOENT: 127 }
const KIND_BY_ERROR = { ETIMEDOUT: 'timeout_unresponsive', ENOENT: 'command_not_found' }
const STOPPED = {
  ETIMEDOUT: 'timeout: the run was stopped at timeoutMs',
  ENOBUFS: 'output too large: the run was stopped at maxOutputBytes and its output is incomplete',
  NO_FOLDER: 'the working folder does not exist, so the program was not started'
}

/**
 * Runs a harness CLI and waits for it. A run stopped by `timeoutMs` or by
 * `maxOutputBytes` (stdout and stderr together) is never ok, and `error` says which it was.
 * `failureKind` is set only when the cause is certain: stopped for time, program not
 * found, or killed by a signal. Any other exit code can mean anything, so it stays null.
 */
export function runCliAdapter({ bin, args = [], harness = null, modelPolicy = null, envPaths = [], timeoutMs = 60000, maxOutputBytes = 256 * 1024 * 1024, cwd }) {
  const fullArgs = [...buildModelArgs(harness, modelPolicy), ...args]
  const r = spawnSync(bin, fullArgs, {
    encoding: 'utf8',
    env: enrichedEnv(envPaths),
    timeout: timeoutMs,
    maxBuffer: maxOutputBytes,
    cwd
  })
  const killed = !r.error && r.signal
  // Node reports a missing folder and a missing program with the same code.
  const code = r.error?.code === 'ENOENT' && cwd && !existsSync(cwd) ? 'NO_FOLDER' : r.error?.code
  return {
    ok: r.status === 0 && !r.error,
    exitCode: r.error ? EXIT_BY_ERROR[code] ?? 1 : r.status ?? 1,
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
    error: r.error ? STOPPED[code] ?? String(r.error.message || r.error) : killed ? `killed by ${killed}` : null,
    failureKind: r.error ? KIND_BY_ERROR[code] ?? null : killed ? 'process_crash' : null
  }
}

/** The environment for work in `cwd`. Inherited values that name another folder would send edits there. */
export function envFor(cwd, envPaths = []) {
  const env = enrichedEnv(envPaths)
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_NAMESPACE', 'GIT_PREFIX', 'OLDPWD', 'INIT_CWD']) delete env[name]
  return { ...env, PWD: resolve(cwd) }
}

/** The end of an open file, without reading the rest. */
function tail(fd, bytes = 2000) {
  const { size } = fstatSync(fd)
  const buffer = Buffer.alloc(Math.min(size, bytes))
  readSync(fd, buffer, 0, buffer.length, size - buffer.length)
  return buffer.toString('utf8').trim()
}

/**
 * Starts a program without waiting for it, so several can run at once. Its output
 * goes to `logPath`. `done` settles with the same kind of result as `runCliAdapter`.
 * The program leads its own process group: `stop()`, the time limit and
 * its own end also end whatever it started.
 */
export function startCliAdapter({ bin, args = [], envPaths = [], timeoutMs, cwd, logPath }) {
  const fd = openSync(logPath, 'wx+')
  const child = spawn(bin, args, { cwd, env: envFor(cwd, envPaths), detached: true, stdio: ['ignore', fd, fd] })
  const stop = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ } }
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
  const done = new Promise((resolve) => {
    const settle = (result) => {
      clearTimeout(timer)
      const stdout = tail(fd)
      closeSync(fd)
      resolve({ stdout, exitCode: null, failureKind: null, ...result })
    }
    child.once('error', (err) => settle({ ok: false, error: `could not start ${bin}: ${err.message}` }))
    child.once('exit', (code, signal) => {
      stop() // what it left in the background would go on in a folder nobody watches
      if (timedOut) return settle({ ok: false, error: `timeout: stopped after ${Math.round(timeoutMs / 1000)} seconds`, failureKind: 'timeout_unresponsive' })
      settle({ ok: code === 0, exitCode: code, error: code === 0 ? null : signal ? `killed by ${signal}` : `ended with status ${code}` })
    })
  })
  return { done, stop }
}
