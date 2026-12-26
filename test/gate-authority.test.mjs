import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateOutcome } from '../src/outcome.mjs'
import { admitTask } from '../src/contract.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const taskId = 'T1'
const contract = { doneCriteria: [{ id: 'C1', text: 'works' }], writeScope: ['src/a.mjs'], size: { files: 1, lines: 20 } }
const outcome = (commit, over = {}) => ({
  schema: 'outcome.v1', taskId, reviewer: 'fixture reviewer', independent: true, commit,
  at: '2026-12-24T00:00:00Z', raw: { testsPassed: true, confirmedFindings: 0 },
  corrected: { testsPassed: true, openFindings: 0, reReviewed: false }, ...over
})

// No remote, provider, real credentials, real roadmap writes or live state.
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-authority-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr || result.stdout)
    return result.stdout.trim()
  }
  const write = (path, data) => writeFileSync(join(dir, path), data)
  const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD') }
  const roadmap = (receipt, c = contract) => write('roadmap.json', JSON.stringify({ stories: [{ id: taskId, contract: c, execution: { outcome: receipt } }] }))
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' })
  const gate = () => {
    const result = run('land-gate', taskId, 'main')
    assert.ok([0, 1].includes(result.status), result.stderr || result.stdout)
    const value = JSON.parse(result.stdout)
    assert.equal(result.status, value.ok ? 0 : 1)
    return value
  }
  git('init', '-q', '-b', 'main')
  mkdirSync(join(dir, 'src')); write('src/a.mjs', 'export const value = 1\n')
  roadmap(); commit('base'); git('checkout', '-q', '-b', 'worker')
  write('src/a.mjs', 'export const value = 2\n')
  const candidate = commit('candidate')
  return { write, commit, roadmap, gate, run, candidate }
}

test('B1 baseline: missing receipt fails, worker-authored PASS is only a shape check', (t) => {
  const x = repo(t)
  assert.equal(x.gate().ok, false)
  assert.match(x.gate().reasons.join(' '), /no review outcome/)
  x.roadmap(outcome(x.candidate)); x.commit('worker writes claimed PASS')
  assert.equal(x.gate().ok, true)
  x.roadmap(outcome(x.candidate, { independent: false })); x.commit('worker changes claim')
  assert.equal(x.gate().ok, true)
})

test('B2 baseline: late code is refused, relabeled or modified receipt passes', (t) => {
  const x = repo(t)
  x.roadmap(outcome(x.candidate)); x.commit('claimed outcome')
  assert.equal(x.gate().ok, true)
  x.write('src/a.mjs', 'export const value = 3\n')
  const other = x.commit('different code')
  assert.equal(x.gate().ok, false)
  assert.match(x.gate().reasons.join(' '), /changed after the review/)
  x.roadmap(outcome(other)); x.commit('relabeled claim')
  assert.equal(x.gate().ok, true)
  x.roadmap(outcome(other, { reviewer: 'different claimed reviewer' })); x.commit('tampered evidence')
  assert.equal(x.gate().ok, true)
})

test('B3 baseline: candidate policy file is out of scope until candidate expands its own contract', (t) => {
  const x = repo(t)
  x.write('gate-policy.json', '{"required":[]}')
  const other = x.commit('synthetic policy change')
  x.roadmap(outcome(other)); x.commit('claimed outcome for policy change')
  assert.equal(x.gate().ok, false)
  assert.match(x.gate().reasons.join(' '), /outside the contract/)
  x.roadmap(outcome(other), { ...contract, writeScope: [...contract.writeScope, 'gate-policy.json'], size: { files: 2, lines: 20 } })
  x.commit('candidate expands its contract')
  assert.equal(x.gate().ok, true)
})

test('B4 baseline: omitting the title story skips the gate despite missing review', (t) => {
  const x = repo(t)
  // titleStories recognizes conventional IDs, unlike T1 used by the single-story CLI.
  x.write('roadmap.json', JSON.stringify({ stories: [{ id: 'TM-1', contract }] }))
  x.commit('fixture story')
  const named = x.run('land-gate-pr', 'fix: candidate (TM-1)', 'main')
  assert.equal(named.status, 1, named.stderr || named.stdout)
  const unnamed = x.run('land-gate-pr', 'fix: candidate', 'main')
  assert.equal(unnamed.status, 0, unnamed.stderr || unnamed.stdout)
  assert.match(unnamed.stdout, /Skipped/)
})

test('canonical proposal fits the existing contract without asserting live admission', () => {
  const { stories } = JSON.parse(readFileSync(new URL('../roadmap.json', import.meta.url), 'utf8'))
  const s = stories.find((story) => story.id === 'TMR-206')
  assert.ok(s)
  assert.equal(admitTask({ ...s.contract, taskId: s.id }).action, 'admit')
  assert.ok(['docs/specs/TMR-206.md', 'test/gate-authority.test.mjs'].every((path) => s.contract.writeScope.includes(path)))
})

// Reference only: trusted fixture driver stands in for isolated coordinator/issuers.
// Hashes are synthetic identities; they do not establish authority. Observation,
// policy and registry writes MUST be outside worker control in real deployment.
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const gates = Object.freeze({ review: 'reviewer', verify: 'ci', 'land-gate': 'ci', owner: 'human' })
const copy = (x) => structuredClone(x)
const checkout = () => ({ tree: 'reviewed code plus bookkeeping', policy: 'approved policy', paths: ['roadmap.json'] })

function authority(expected, observe) {
  const pinned = copy(expected)
  const receipts = new Map()
  let consumed = false
  let proposal
  const workerFacing = Object.freeze({
    submit(claim, projectedOutcome) { proposal = copy({ claim, projectedOutcome }) }
  })
  // This method is available only to the trusted fixture driver, not worker-facing code.
  const publish = (receipt) => receipts.set(receipt.gate, copy(receipt))
  const accept = () => {
    if (consumed || !proposal) return false
    const { claim, projectedOutcome } = proposal
    const observed = observe()
    if (!claim || hash(observed) !== hash(pinned.observed) || hash(claim) !== hash(observed)) return false
    if (!pinned.authorizedDelta || !validateOutcome(projectedOutcome).ok) return false
    if (projectedOutcome.taskId !== taskId || projectedOutcome.commit !== pinned.observed.reviewed) return false
    if (projectedOutcome.corrected.testsPassed !== true || projectedOutcome.corrected.openFindings !== 0 ||
        (projectedOutcome.raw.confirmedFindings > 0 && !projectedOutcome.corrected.reReviewed)) return false
    for (const [gate, role] of Object.entries(gates)) {
      const r = receipts.get(gate)
      if (!r || r.role !== role || r.pass !== true || r.context !== hash(pinned.observed) ||
          r.outcomeDigest !== hash(projectedOutcome)) return false
      if (gate === 'review' && (r.session === pinned.authorSession || !r.session ||
          !r.vendor || projectedOutcome.independent !== (r.vendor !== pinned.authorVendor) ||
          (r.external && !pinned.externalOptIn))) return false
    }
    consumed = true
    return true
  }
  return { publish, workerFacing, coordinator: Object.freeze({ accept }) }
}

function model(over = {}, readCheckout = checkout) {
  const observed = {
    repository: 'fixture/repository', story: taskId, base: hash('base'), reviewed: hash('reviewed code'),
    candidate: hash('reviewed code plus bookkeeping'), policy: hash('approved policy'), challenge: 'attempt-2',
    delta: ['roadmap.json']
  }
  const expected = { observed, authorizedDelta: true, authorSession: 'author', authorVendor: 'vendor-A', externalOptIn: false, ...over }
  const projected = outcome(expected.observed.reviewed)
  // Only the fixture driver has the checkout reader. The proposal cannot supply these fields.
  const { repository, story, base, reviewed, challenge } = expected.observed
  const a = authority(expected, () => {
    const { tree, policy, paths } = readCheckout()
    return { repository, story, base, reviewed, candidate: hash(tree), policy: hash(policy), challenge, delta: copy(paths) }
  })
  const receipt = (gate, extra = {}, o = projected) => ({
    gate, role: gates[gate], pass: true, context: hash(expected.observed), outcomeDigest: hash(o),
    ...(gate === 'review' ? { session: 'reviewer', vendor: 'vendor-B', external: false } : {}), ...extra
  })
  const publishAll = (except, extra = {}, o = projected) => {
    for (const gate of Object.keys(gates)) if (gate !== except) a.publish(receipt(gate, gate === 'review' ? extra : {}, o))
  }
  // Driver shortcut for tests that exercise both roles in sequence.
  const check = (claim = expected.observed, o = projected) => {
    a.workerFacing.submit(claim, o)
    return a.coordinator.accept()
  }
  return { expected, projected, ...a, receipt, publishAll, check }
}

test('R1 reference: worker PASS, missing gate, wrong issuer or failed check cannot authorize', () => {
  const absent = model()
  assert.equal(absent.check(), false)
  assert.equal('publish' in absent.workerFacing, false)
  for (const gate of Object.keys(gates)) {
    const m = model(); m.publishAll(gate)
    assert.equal(m.check(), false, gate)
    m.publish(m.receipt(gate, { role: 'worker' }))
    assert.equal(m.check(), false, gate)
    m.publish(m.receipt(gate, { pass: false }))
    assert.equal(m.check(), false, gate)
    m.publish(m.receipt(gate)); assert.equal(m.check(), true, gate)
  }
})

test('R2 reference: observed identity/policy and exact outcome must match trusted evidence', () => {
  const m = model(); m.publishAll()
  for (const key of ['repository', 'story', 'base', 'reviewed', 'candidate', 'policy', 'challenge']) {
    assert.equal(m.check({ ...m.expected.observed, [key]: 'different' }), false, key)
  }
  assert.equal(m.check(m.expected.observed, { ...m.projected, reviewer: 'worker tampering' }), false)
  assert.equal(m.check(m.expected.observed, null), false)
  assert.equal(m.check({ ...m.expected.observed, delta: ['src/a.mjs'] }), false)
  assert.equal(m.check(), true)
})

test('R2/F1 reference: a pinned declaration cannot hide a different checkout or consume the challenge', () => {
  const actual = checkout()
  const m = model({}, () => actual)
  m.publishAll()
  const claim = copy(m.expected.observed)
  const changed = { tree: 'unreviewed code', policy: 'no gates', paths: ['src/a.mjs'] }
  Object.assign(actual, changed)
  assert.equal(m.check(claim, m.projected), false, 'false declaration with all receipts present')
  assert.deepEqual(Reflect.ownKeys(m.workerFacing), ['submit'])
  assert.equal(m.workerFacing.submit(claim, m.projected), undefined)
  // Keep the proposal, receipts and challenge fixed. Only the driver changes the checkout.
  for (const change of [{ tree: changed.tree }, { policy: changed.policy }, { paths: changed.paths }]) {
    Object.assign(actual, checkout(), change)
    assert.equal(m.coordinator.accept(), false, JSON.stringify(change))
  }
  Object.assign(actual, checkout())
  assert.equal(m.coordinator.accept(), true, 'refusals must leave the challenge usable')
  m.workerFacing.submit(claim, m.projected)
  assert.equal(m.coordinator.accept(), false, 'only one successful consumption')
})

test('R3 reference: stale trusted receipt and consumed acceptance challenge fail closed', () => {
  const old = model()
  const m = model({ observed: { ...old.expected.observed, challenge: 'attempt-3' } })
  m.publishAll('verify'); m.publish(old.receipt('verify'))
  assert.equal(m.check(), false)
  m.publish(m.receipt('verify')); assert.equal(m.check(), true)
  m.publishAll(); assert.equal(m.check(), false)
})

test('R4 reference: preserve authorized bookkeeping, distinct session and opt-in policy', () => {
  const blocked = model({ authorizedDelta: false }); blocked.publishAll()
  assert.equal(blocked.check(), false)
  const sameSession = model(); sameSession.publishAll(undefined, { session: 'author' })
  assert.equal(sameSession.check(), false)
  const sameVendor = model()
  const localOutcome = { ...sameVendor.projected, independent: false }
  sameVendor.publishAll(undefined, { vendor: 'vendor-A' }, localOutcome)
  assert.equal(sameVendor.check(sameVendor.expected.observed, localOutcome), true)
  const noOpt = model(); noOpt.publishAll(undefined, { external: true })
  assert.equal(noOpt.check(), false)
  const opted = model({ externalOptIn: true }); opted.publishAll(undefined, { external: true })
  assert.equal(opted.check(), true)
})
