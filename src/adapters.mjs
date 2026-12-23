import { spawnSync } from 'node:child_process'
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

export function runCliAdapter({ bin, args = [], harness = null, modelPolicy = null, envPaths = [], timeoutMs = 60000, cwd }) {
  const fullArgs = [...buildModelArgs(harness, modelPolicy), ...args]
  const r = spawnSync(bin, fullArgs, {
    encoding: 'utf8',
    env: enrichedEnv(envPaths),
    timeout: timeoutMs,
    cwd
  })
  return {
    ok: r.status === 0,
    exitCode: r.status ?? (r.error ? 124 : 1),
    stdout: (r.stdout || '').trim(),
    stderr: (r.stderr || '').trim(),
    error: r.error ? String(r.error.message || r.error) : null
  }
}
