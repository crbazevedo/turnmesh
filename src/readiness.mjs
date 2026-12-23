#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scanSecrets } from './secret-scan.mjs'

/**
 * TM-011 (CS146S W5): Quick, honest agent-readiness audit for any repository.
 */
export function auditReadiness(rootDir) {
  const checks = [
    { id: 'agents_md', label: 'AGENTS.md contract', pass: existsSync(join(rootDir, 'AGENTS.md')), weight: 20 },
    { id: 'readme', label: 'README.md present', pass: existsSync(join(rootDir, 'README.md')), weight: 15 },
    { id: 'gitignore', label: '.gitignore present', pass: existsSync(join(rootDir, '.gitignore')), weight: 10 },
    { id: 'tests', label: 'test/ directory present', pass: existsSync(join(rootDir, 'test')), weight: 20 },
    { id: 'workflow', label: 'Declarative workflow YAML', pass: existsSync(join(rootDir, 'workflow.example.yaml')) || existsSync(join(rootDir, 'workflow.yaml')), weight: 15 },
    { id: 'kb', label: 'Failure-mode KB present', pass: existsSync(join(rootDir, 'kb/failure-modes.json')), weight: 10 },
    { id: 'secret_scan', label: 'Clean pre-publish secret scan', pass: scanSecrets(rootDir).ok, weight: 10 }
  ]
  const score = checks.reduce((sum, c) => sum + (c.pass ? c.weight : 0), 0)
  return { rootDir, score, maxScore: 100, ok: score >= 80, checks }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2] || process.cwd()
  const res = auditReadiness(target)
  console.log(JSON.stringify(res, null, 2))
  process.exit(res.ok ? 0 : 1)
}
