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

export function runCliAdapter({ bin, args = [], envPaths = [], timeoutMs = 60000, cwd }) {
  const r = spawnSync(bin, args, {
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
