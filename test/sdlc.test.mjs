import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { checkReleaseReadiness, runDoctor } from '../src/sdlc.mjs'

test('runDoctor reports structured SDLC binary status', () => {
  const report = runDoctor({ checkGhAuth: false })
  assert.equal(Array.isArray(report.checks), true)
  const nodeCheck = report.checks.find((c) => c.tool === 'node')
  const gitCheck = report.checks.find((c) => c.tool === 'git')
  assert.equal(nodeCheck.ok, true)
  assert.equal(gitCheck.ok, true)
  assert.equal(Array.isArray(report.missing), true)
})

test('checkReleaseReadiness validates git cleanliness, version, and docs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'turnmesh-sdlc-'))
  try {
    spawnSync('git', ['init', '-b', 'main', dir], { encoding: 'utf8' })
    spawnSync('git', ['config', 'user.email', 'test@local'], { cwd: dir, encoding: 'utf8' })
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: dir, encoding: 'utf8' })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }))
    writeFileSync(join(dir, 'README.md'), '# Demo\n')
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'docs', 'index.html'), '<!doctype html><title>Demo</title>')
    spawnSync('git', ['add', '.'], { cwd: dir, encoding: 'utf8' })
    spawnSync('git', ['commit', '-m', 'init'], { cwd: dir, encoding: 'utf8' })

    const r = checkReleaseReadiness(dir)
    assert.equal(r.ok, true)
    assert.equal(r.clean, true)
    assert.equal(r.version, '1.0.0')
    assert.equal(r.branch, 'main')
    assert.equal(r.publishBlocked, 'no_remote_configured')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
