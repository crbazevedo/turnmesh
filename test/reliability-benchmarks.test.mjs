import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const url = new URL('../docs/research/reliability-benchmarks.mjs', import.meta.url)
const load = () => import(url.href)
const example = { work: 2, capacity: [0, 3], known: [true, true], outage: false, delay: 1, loss: false }

test('C1 distinguish a supported engine from a tested matrix cell', async () => {
  const { environment } = await load()
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(pkg.engines.node, '>=20')
  assert.throws(() => environment('linux', '19.9.1'))
  for (const platform of ['linux', 'darwin'])
    for (const major of [20, 22]) assert.equal(environment(platform, major + '.0.0').target, true)
  assert.equal(environment('linux', '24.1.0').target, false)
  assert.equal(environment('win32', '22.1.0').target, false)
})

test('C2 actual capacity bounds spending and failed probes cost a tick', async () => {
  const { simulate } = await load()
  const run = (arm, task = example) => simulate([task], arm, false)
  assert.equal(run('static').unitsPerAcceptance, null)
  assert.equal(run('reactive').ticks, 5)
  assert.equal(run('reactive').unitsPerAcceptance, 5)
  assert.equal(run('aware').unitsPerAcceptance, 4)
  assert.equal(run('aware').per100, 25)
  assert.equal(run('aware', { ...example, capacity: [0, 0] }).attempts, 0)
  const unknown = run('aware', { ...example, known: [false, false] })
  assert.deepEqual([unknown.unknownProbes, unknown.refused, unknown.accepted], [2, 1, 1])
  assert.throws(() => run('other'))
})

test('C2 lost results, pending reviews and fallback are different outcomes', async () => {
  const { simulate } = await load()
  const tasks = [{ ...example, outage: true }, { ...example, loss: true }]
  const off = simulate(tasks, 'aware', false)
  assert.deepEqual([off.completed, off.lost, off.held, off.accepted], [2, 1, 1, 0])
  const on = simulate(tasks, 'aware', true)
  assert.deepEqual([on.accepted, on.reviewWait, on.fallbacks, on.unitsPerAcceptance], [1, 3, 1, 7])
  assert.throws(() => simulate(tasks, 'aware', 'yes'))
})

test('C3 repeatable paired rows, full accounting, no provider measurements', async () => {
  const { workload, report } = await load()
  assert.deepEqual(workload(17), workload(17))
  assert.notDeepEqual(workload(17), workload(193))
  const all = report()
  const run = () => execFileSync(process.execPath, [fileURLToPath(url)], { encoding: 'utf8' })
  assert.equal(run(), run())
  assert.deepEqual(JSON.parse(run()), all)
  assert.equal(all.synthetic, true)
  assert.deepEqual(all.provider, { measured: false, cost: null, utilization: null, quota: null })
  assert.equal(all.rows.length, 18)
  for (const seed of [17, 193, 2027]) for (const fallback of [false, true]) {
    const rows = all.rows.filter(r => r.seed === seed && r.fallback === fallback)
    assert.deepEqual(rows.map(r => r.arm), ['static', 'reactive', 'aware'])
    for (const r of rows) {
      assert.equal(r.completed + r.unserved, 64)
      assert.equal(r.completed, r.lost + r.held + r.accepted)
      assert.equal(r.attempts, r.completed + r.refused)
      assert.equal(r.unknown, rows[0].unknown)
      assert.equal(r.fallbacks > 0, fallback)
      assert.equal(r.ticks, r.attempts + r.work + r.idle + r.reviewWait)
      assert.equal(r.unitsPerAcceptance, (r.attempts + r.work + r.accepted) / r.accepted)
    }
  }
})
