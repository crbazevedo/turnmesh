import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimCoordinator, currentLease, statePaths } from '../src/coordinator.mjs'

for (const phase of ['forward', 'activate', 'return', 'confirm return']) {
  for (const cut of ['before', 'after', 'unknown']) test('C3 rename ' + phase + ' · ' + cut, async t => {
    const { localAuthority } = await import('../src/local-authority.mjs')
    const dir = fs.mkdtempSync(join(tmpdir(), 'tm-rename-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const { token } = claimCoordinator(dir, 'A', { sessionId: 'a1' })
    const a = localAuthority(dir, { token, sessionId: 'a1', deliver: () => true })
      .prepare({ id: 'repeat', from: 'A', to: 'B' })
    const steps = { forward: () => a.moveLease(a.offer, 'b1'), activate: a.deliver,
      return: a.giveBack, 'confirm return': a.deliver }
    for (const [key, run] of Object.entries(steps)) {
      if (key === phase) break
      assert.equal(await run(), run === a.deliver ? 'delivered' : 'committed')
    }
    const file = statePaths(dir).availability, original = currentLease(dir)
    const { renameSync, readFileSync } = fs
    let attempts = 0, result
    try {
      fs.renameSync = (src, dst) => {
        if (dst !== file) return renameSync(src, dst)
        attempts++
        if (cut !== 'before') renameSync(src, dst)
        throw Error('injected rename failure')
      }
      fs.readFileSync = (path, ...rest) => {
        if (path === file && attempts && cut === 'unknown') throw Error('unavailable')
        return readFileSync(path, ...rest)
      }
      syncBuiltinESMExports()
      result = await steps[phase]()
    } finally {
      Object.assign(fs, { renameSync, readFileSync })
      syncBuiltinESMExports()
    }
    assert.equal(attempts, 1)
    const activation = steps[phase] === a.deliver
    const success = activation ? 'delivered' : 'committed'
    const failure = activation ? 'delivery_pending' : 'refused'
    assert.equal(result, { before: failure, after: success, unknown: 'uncertain' }[cut])
    const actual = currentLease(dir)
    if (cut === 'before') assert.deepEqual(actual, original)
    else if (activation) assert.deepEqual(actual, { ...original, deliveryPending: false })
    else assert.ok(actual.deliveryPending && actual.token !== original.token)
  })
}
