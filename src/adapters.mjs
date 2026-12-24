import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'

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
