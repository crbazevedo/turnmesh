import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeAnalytics, percentile, storyPrKey } from '../src/analytics.mjs'
import { fetchGhHistory, saveGhHistory } from '../src/gh-history.mjs'

const NOW = Date.parse('2026-12-24T12:00:00Z')
const ago = (min) => new Date(NOW - min * 60000).toISOString()
const pr = (number, leadMin, mergedMinAgo, commits = 1, repo = 'acme/turnmesh') => ({ repo, number, createdAt: ago(mergedMinAgo + leadMin), mergedAt: ago(mergedMinAgo), additions: 10, deletions: 2, commits })

test('metrics below the minimum sample are null, never estimated', () => {
  const a = computeAnalytics({ now: NOW, prs: [pr(1, 5, 10), pr(2, 5, 10)], runs: [{ conclusion: 'success', createdAt: ago(2), updatedAt: ago(1) }] })
  assert.deepEqual(a.flow.prLeadTimeMedianMin, { value: null, n: 2, measured: false })
  assert.deepEqual(a.quality.ciPassPct, { value: null, n: 1, measured: false })
  assert.equal(a.rituals.hoursSinceRetro, null)
})

test('flow and quality come from merged PRs and concluded runs only', () => {
  const run = (conclusion) => ({ conclusion, createdAt: ago(3), updatedAt: ago(2) })
  const a = computeAnalytics({ now: NOW, prs: [pr(1, 2, 30), pr(2, 4, 90), pr(3, 12, 91, 3)], runs: [run('success'), run('success'), run('failure'), run('cancelled'), run('')] })
  assert.equal(a.flow.prLeadTimeMedianMin.value, 4)
  assert.equal(a.flow.prLeadTimeP90Min.value, 10.4)
  assert.deepEqual(a.flow.mergedPerHour24.slice(-2).map((b) => b.value), [2, 1])
  assert.deepEqual(a.quality.ciPassPct, { value: 66.7, n: 3, measured: true })
  assert.equal(a.quality.ciMedianSec.value, 60)
  assert.equal(a.quality.singleCommitPrPct.value, 66.7)
})

test('concurrency counts overlap, not back-to-back work', () => {
  const p = (from, to, extra = {}) => ({ status: 'concluida', harness: 'grok', startedAt: ago(from), finishedAt: ago(to), ...extra })
  const a = computeAnalytics({ now: NOW, pointers: { items: [p(50, 40), p(40, 30), p(45, 35), { status: 'em_curso', harness: 'claude', started_at: ago(5) }, { status: 'concluida', harness: 'claude' }] } })
  assert.equal(a.harnesses.peakConcurrency24h, 2)
  assert.equal(a.flow.wipNow, 1)
  assert.deepEqual(a.flow.cycleTimeMedianMin.grok, { value: 10, n: 3, measured: true })
  assert.equal(a.flow.cycleTimeMedianMin.claude, undefined)
  assert.deepEqual(a.harnesses.allTime, { n: 5, counts: { grok: 3, claude: 2 } })
})

test('burnup dates stories by their PR and reports the ones it cannot date', () => {
  const story = (id, evidence, extra = {}) => ({ id, status: 'concluida', milestoneId: 'm', workstreamId: 'w', evidence, ...extra })
  const roadmap = {
    projects: [{ id: 'recoturn' }], workstreams: [{ id: 'w', project: 'recoturn' }], milestones: [{ id: 'm', title: 'M' }],
    stories: [story('A', 'ReCoTurn#7'), story('B', 'PR #8 merged'), story('C', 'turnmesh#9'), story('D', 'by hand'),
      story('E', null, { status: 'pronta', dependsOn: ['F'] }), story('F', null, { status: 'pronta' })]
  }
  const a = computeAnalytics({ now: NOW, roadmap, prs: [pr(7, 1, 30, 1, 'acme/ReCoTurn'), pr(8, 1, 20), pr(9, 1, 10)] })
  assert.deepEqual(a.roadmap.burnup.recoturn.map((b) => b.done), [1, 2, 3])
  assert.equal(a.roadmap.undatedDone, 1)
  assert.deepEqual(a.roadmap.milestones[0], { id: 'm', title: 'M', done: 4, total: 6, pct: 66, blocked: 0, etaDays: 0.67 })
  assert.deepEqual(a.roadmap.bottlenecks, [{ id: 'F', blocks: 1 }])
  assert.deepEqual(a.roadmap.backlog, { ready: 1, lowWatermark: 2, healthy: false, days: 0.33 })
})

test('storyPrKey and percentile handle their edge cases', () => {
  assert.equal(storyPrKey({ execution: { prUrl: 'https://github.com/x/ReCoTurn/pull/4' } }), 'recoturn#4')
  assert.equal(storyPrKey({ evidence: 'HTTP 200 live' }), null)
  assert.equal(percentile([], 0.5), null)
  assert.equal(percentile([1, 3], 0.5), 2)
})

test('fetchGhHistory tags the repo, counts commits, and rejects on failure', async () => {
  const exec = async (_bin, args) => ({ stdout: JSON.stringify(args[0] === 'api' ? [{ data: { repository: { pullRequests: { nodes: [{ number: 1, commits: { totalCount: 2 } }] } } } }] : [{ conclusion: 'success' }]) })
  const h = await fetchGhHistory({ repos: ['a/x', 'a/y'], exec })
  assert.deepEqual(h.prs.map((p) => [p.repo, p.commits]), [['a/x', 2], ['a/y', 2]])
  assert.equal(h.runs[1].repo, 'a/y')
  await assert.rejects(fetchGhHistory({ repos: ['a/x'], exec: async () => { throw new Error('offline') } }), /offline/)
})

test('invalid intervals, foreign repos, future work and blocked milestones are not counted (review of TM-124)', () => {
  const three = (v) => [v, v, v]
  const a = computeAnalytics({
    now: NOW,
    runs: three({ conclusion: 'success' }),
    prs: three({ ...pr(1, 0, 10), createdAt: ago(5) }),
    pointers: { items: [{ status: 'concluida', harness: 'constructor', started_at: ago(9), finished_at: ago(-60) }] },
    roadmap: { milestones: [{ id: 'm' }], stories: [{ id: 'X', milestoneId: 'm', status: 'bloqueada' }] }
  })
  assert.deepEqual(a.quality.ciMedianSec, { value: null, n: 0, measured: false })
  assert.equal(a.flow.prLeadTimeMedianMin.n, 0)
  assert.equal(a.harnesses.last24h.n, 0)
  assert.equal(a.roadmap.milestones[0].blocked, 1)
  assert.equal(a.roadmap.milestones[0].etaDays, null)
  assert.equal(storyPrKey({ evidence: 'https://github.com/org/notturnmesh/pull/42' }), null)
  const stories = Array.from({ length: 100 }, (_, i) => ({ id: `S${i}`, milestoneId: 'm', status: i < 29 ? 'concluida' : 'pronta' }))
  assert.equal(computeAnalytics({ now: NOW, roadmap: { milestones: [{ id: 'm' }], stories } }).roadmap.milestones[0].pct, 29)
})

test('analytics CLI counts valid ritual records and reports the ones it ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-analytics-'))
  try {
    const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
    const roadmap = join(dir, 'roadmap.json')
    writeFileSync(roadmap, JSON.stringify({ stories: [{ id: 'A', title: 'A', status: 'pronta' }] }))
    const rituals = join(dir, 'rituals')
    spawnSync(process.execPath, [cli, 'rituals', 'due', '--write', '--dir', rituals, '--roadmap', roadmap])
    writeFileSync(join(rituals, 'retro-001.json'), '{}')
    const res = spawnSync(process.execPath, [cli, 'analytics', '--roadmap', roadmap, '--rituals', rituals], { encoding: 'utf8' })
    const out = JSON.parse(res.stdout).rituals
    assert.deepEqual([out.plannings, out.retros], [1, 0])
    assert.match(res.stderr, /Ignored 1 invalid ritual/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('gh-history writes what analytics reads and keeps the old file when a fetch fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-gh-'))
  try {
    const file = join(dir, 'history.json')
    const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
    const gh = join(dir, 'gh')
    const fake = (body) => { writeFileSync(gh, `#!/bin/sh\n${body}\n`); chmodSync(gh, 0o755) }
    const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, TURNMESH_GH: gh, ...env } })
    const page = [{ data: { repository: { pullRequests: { nodes: [{ number: 1, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-01T00:05:00Z', commits: { totalCount: 1 } }] } } } }]
    fake(`if [ "$1" = api ]; then echo '${JSON.stringify(page)}'; else echo '[{"conclusion":"success"}]'; fi`)
    const ok = run(['gh-history', file, 'a/x', 'a/y', 'A/X'])
    assert.deepEqual([ok.status, JSON.parse(ok.stdout).prs, JSON.parse(ok.stdout).runs], [0, 2, 2])
    assert.equal(JSON.parse(run(['analytics', '--gh-cache', file]).stdout).flow.prLeadTimeMedianMin.n, 2)
    const before = readFileSync(file, 'utf8')
    fake('echo "HTTP 502" >&2; exit 1')
    const failed = run(['gh-history', file, 'a/x'])
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /HTTP 502; kept the previous/)
    assert.match(run(['gh-history', file, 'a/x'], { TURNMESH_GH: join(dir, 'none') }).stderr, /gh command was not found/)
    for (const repos of [[], ['x'], ['-R/x'], ['a/b/c'], ['a/x', '--flag']]) await assert.rejects(saveGhHistory(file, { repos, exec: async () => { throw new Error('must not run') } }), /repository/, repos.join())
    assert.equal(readFileSync(file, 'utf8'), before)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
