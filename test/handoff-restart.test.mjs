import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawnSync } from 'node:child_process'
import { claimCoordinator, currentLease, statePaths } from '../src/coordinator.mjs'
import { autoHandoffSteps } from '../src/handoff.mjs'
import { localAuthority } from '../src/local-authority.mjs'

async function lab(t, fail, wrap = a => a, readMs = 500) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tm-open-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { token } = claimCoordinator(dir, 'A', { sessionId: 'a' })
  const lease = () => currentLease(dir), deliveries = [], stops = []
  const auth = localAuthority(dir, { token, sessionId: 'a',
    deliver: route => { deliveries.push(route.grantId); return true } })
  let ack, now = 10
  const deps = {
    authority: { prepare: q => wrap(auth.prepare(q)) },
    now: () => now, sleep: async ms => { now += ms },
    stopOld(_, old) { stops.push(old); return { ticks: 1, watchers: 0 } },
    openSession({ prompt }) {
      ack = JSON.parse(prompt.split('\n').find(l => l.startsWith('State: ')).slice(7))
      return { sessionId: 'b' }
    },
    readReply: () => ({ ack, tick: { registered: true, own: true, firedAt: now },
      cycle: { ok: !fail, at: now, grantId: lease().grantId } })
  }
  const s = autoHandoffSteps({ id: 'h', from: 'A', to: 'B', deps, stallMs: 0,
    trialMs: 5, readMs, pollMs: 1, maxNudges: 0 })
  await s.prepare()
  await s.start()
  await s.verify()
  return { dir, file: statePaths(dir).availability, s, deliveries, stops, lease }
}

// Each cut targets a single store operation. The four writes install B,
// acknowledge B, return to A and acknowledge A, in that order.
for (const cut of [1, 2, 3, 4]) for (const fault of ['before', 'after', 'unreadable']) {
  test('C2 C3 write ' + cut + ' / ' + fault, async t => {
    const { s, file, lease, dir, deliveries, stops } = await lab(t, cut > 2)
    const prior = lease()
    const { renameSync, readFileSync } = fs
    let writes = 0, outcome
    try {
      fs.renameSync = (src, dst) => {
        if (dst !== file || ++writes !== cut) return renameSync(src, dst)
        if (fault !== 'before') renameSync(src, dst)
        throw Error('lost response')
      }
      fs.readFileSync = (f, ...args) => {
        if (f === file && writes === cut && fault === 'unreadable') throw Error('offline')
        return readFileSync(f, ...args)
      }
      syncBuiltinESMExports()
      outcome = await s.switch().then(() => 'ok', e => e.outcome)
    } finally {
      Object.assign(fs, { renameSync, readFileSync })
      syncBuiltinESMExports()
    }
    const expected = fault === 'unreadable' ? 'uncertain' : fault === 'after' ?
      (cut > 2 ? 'returned' : 'ok') : ['refused','delivery_pending','return_pending','delivery_pending'][cut - 1]
    assert.equal(outcome, expected)
    assert.equal(writes, fault === 'after' ? (cut > 2 ? 4 : 2) : cut)
    assert.equal(deliveries.length, Math.floor(writes / 2))
    await assert.rejects(s.switch())
    if (expected === 'ok') await s.drain()
    else await assert.rejects(s.drain())
    assert.equal(stops.length, Number(expected === 'ok'))
    const installed = lease()
    const commits = writes - Number(fault === 'before')
    assert.equal(installed.current, commits === 1 || commits === 2 ? 'B' : 'A')
    assert.equal(installed.deliveryPending, commits % 2 === 1)
    assert.equal(installed.grantId === prior.grantId, commits === 0)
    if (fault !== 'unreadable') return
    // A new host knows only the recorded state. Retry twice, delivering
    // only an outstanding grant and never minting another one.
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { resumeDelivery } from '${new URL('../src/local-authority.mjs', import.meta.url)}'
      const ids = []
      for (let i = 0; i < 2; i++) {
        const r = await resumeDelivery(process.cwd(), route => { ids.push(route.grantId); return true })
        if (r !== 'delivered') process.exit(1)
      }
      console.log(JSON.stringify(ids))
    `], { cwd: dir, encoding: 'utf8', timeout: 10000 })
    assert.equal(child.status, 0, child.stderr)
    assert.deepEqual(JSON.parse(child.stdout), installed.deliveryPending ? [installed.grantId] : [])
    assert.deepEqual(lease(), { ...installed, deliveryPending: false })
  })
}

for (const slow of [false, true]) test('C2 delayed confirmation, blocked scheduler ' + slow, async t => {
  let release, done
  const wait = new Promise(resolve => { release = resolve })
  const { s, stops, lease } = await lab(t, false, a => ({ ...a, deliver() {
    if (slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80)
    return done = slow ? a.deliver() : wait.then(a.deliver)
  } }), 40)
  const outcome = await s.switch().catch(e => e.outcome)
  release()
  assert.equal(await done, 'delivered')
  assert.equal(outcome, 'uncertain')
  assert.equal(lease().current, 'B')
  assert.equal(lease().deliveryPending, false)
  await assert.rejects(s.drain())
  assert.equal(stops.length, 0)
})
