import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stepOuterLoopDriver } from '../src/loop-driver.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))

test('stepOuterLoopDriver injects resolved agentic node envelopes into onLoopDue (TM-121)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-wave6-'))
  try {
    const seen = []
    stepOuterLoopDriver({
      statePath: join(dir, 'state.json'),
      now: Date.parse('2026-12-24T02:00:00Z'),
      onLoopDue(loop, ctx) {
        if (loop.id === 'proactive_horizon') seen.push(ctx.envelopes)
      }
    })
    assert.equal(seen.length, 1)
    assert.ok(seen[0].length >= 1)
    assert.equal(seen[0][0].archetype, 'product_manager')
    assert.match(seen[0][0].prompt, /Product Manager/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI qa report --md and retro-sync --md emit clean markdown (TM-121)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-wave6-cli-'))
  try {
    const qaFile = join(dir, 'qa.json')
    writeFileSync(qaFile, JSON.stringify([
      { ok: true, scenarioId: 'ok-1' },
      { ok: false, scenarioId: 'bad-1', failedStep: 0, error: 'boom', digest: 'deadbeef' }
    ]))
    const qaRes = spawnSync(process.execPath, [CLI, 'qa', 'report', qaFile, '--md'], { encoding: 'utf8' })
    assert.equal(qaRes.status, 0)
    assert.match(qaRes.stdout, /## QA Report/)
    assert.match(qaRes.stdout, /deadbeef/)

    const rmFile = join(dir, 'roadmap.json')
    writeFileSync(rmFile, JSON.stringify({ stories: [{ id: 'TM-1', status: 'concluida' }] }))
    const retRes = spawnSync(process.execPath, [CLI, 'retro-sync', rmFile, 'TestWave', '--md'], { encoding: 'utf8' })
    assert.equal(retRes.status, 0)
    assert.match(retRes.stdout, /## TestWave/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
