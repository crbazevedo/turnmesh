import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as api from '../src/contract.mjs'
import { branchChanges, changedSince, landGate } from '../src/land-gate.mjs'

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const contract = () => ({
  doneCriteria: [{ id: 'C1', text: 'check input' }, { id: 'C2', text: 'reject errors' }],
  writeScope: ['code', 'spec', 'check', 'other'], size: { files: 3, lines: 8 }
})
const outcome = (commit) => ({
  schema: 'outcome.v1', taskId: 'TM-1', reviewer: 'fixture', independent: true, commit,
  at: '2026-12-26T00:00:00Z', raw: { testsPassed: true, confirmedFindings: 0 },
  corrected: { testsPassed: true, openFindings: 0, reReviewed: false }
})

function fixture(t, before = () => {}, fresh = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'pin-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test',
    '-c', 'commit.gpgsign=false', ...args], { cwd })
  const write = (file, body) => body === null ? rmSync(join(cwd, file)) : writeFileSync(join(cwd, file), body)
  const s = { id: 'TM-1', contract: contract(), refinement: { spec: 'spec', tests: ['check', 'other'] }, admission: 'A1' }
  const commit = (stories = [s]) => {
    write('roadmap.json', JSON.stringify({ stories }))
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD').toString().trim()
  }
  git('init', '-q', '-b', 'main')
  write('other', 'guard')
  commit(fresh ? [] : [s])
  git('switch', '-qc', 'work')
  write('code', 'work'); write('spec', 'rule'); write('check', 'assert')
  before(s, write)
  const reviewed = commit()
  const record = () => { s.execution = { outcome: outcome(reviewed) }; return commit() }
  const gate = (exit, pattern = /"ok": true/, id = 'TM-1') => {
    const r = spawnSync(process.execPath, [cli, 'land-gate-pr', 'work (' + id + ')', 'main'], { cwd, encoding: 'utf8' })
    assert.equal(r.status, exit, r.stdout + r.stderr)
    assert.match(r.stdout + r.stderr, pattern)
  }
  return { cwd, git, s, write, commit, reviewed, record, gate }
}

test('A1 roadmap changes before and after review', t => {
  for (const edit of [
    s => s.contract.doneCriteria.pop(), s => { s.contract.doneCriteria[0].text = 'maybe' },
    s => { s.contract.doneCriteria[0].id = 'C9' }, s => s.refinement.tests.pop(),
    s => { s.admission = 'other-task' }, s => { s.admission = 'old-revision' }
  ]) {
    const early = fixture(t, edit)
    early.record(); early.gate(0)
    const late = fixture(t)
    late.record(); edit(late.s); late.commit(); late.gate(0)
  }
  const empty = fixture(t, s => { s.contract.doneCriteria = [] })
  empty.record(); empty.gate(1, /at least one criterion/)
})

test('A2 B3 with scope and both budgets isolated', t => {
  for (const [file, data, reason, relax] of [
    ['policy', 'changed', /outside the contract: policy/, c => c.writeScope.push('policy')],
    ['other', 'fourth', /files: 4, contract allows 3/, c => c.size.files++],
    ['code', 'x\n'.repeat(7), /lines: 9, contract allows 8/, c => c.size.lines++]
  ]) {
    const x = fixture(t, (_, write) => {
      if (file === 'policy') write('code', null)
      write(file, data)
    })
    x.record(); x.gate(1, reason)
    relax(x.s.contract); x.commit(); x.gate(0)
  }
})

test('A3 same-path substitutions', t => {
  for (const file of ['spec', 'check']) {
    const early = fixture(t, (_, write) => write(file, 'replaced'))
    early.record(); early.gate(0)
    const late = fixture(t)
    late.record(); late.write(file, 'replaced'); late.commit()
    late.gate(1, new RegExp('changed after the review: ' + file))
  }
})

test('A4 identity, unauthorized onboarding and legitimate bookkeeping', t => {
  const x = fixture(t)
  x.gate(1, /no review outcome/)
  x.record(); x.gate(0)
  x.s.status = 'concluida'; x.commit(); x.gate(0)
  x.s.id = 'TM-2'; x.commit()
  x.gate(2, /not in roadmap.json: TM-1/)
  x.gate(1, /outcome is for TM-1/, 'TM-2')
  x.s.execution.outcome.taskId = 'TM-2'; x.commit(); x.gate(0, /"ok": true/, 'TM-2')
  const fresh = fixture(t, s => { delete s.admission }, true)
  fresh.record(); fresh.gate(0)
})

const hash = value => createHash('sha256').update(value).digest('hex')
const manifest = () => ({
  schema: 'contract.v1', repository: 'org/project', story: 'TM-1', revision: 'a'.repeat(40), policy: hash('policy'),
  ...contract(), spec: { path: 'spec', bytes: Buffer.from('rule') },
  tests: [{ id: 'T1', path: 'check', bytes: Buffer.from('assert') }, { id: 'T2', path: 'other', bytes: Buffer.from('guard') }]
})
// Hand-written vector and two required tests, independent of the production projection.
const pin = hash(JSON.stringify(['contract.v1', 'org/project', 'TM-1', 'a'.repeat(40), hash('policy'),
  [['C1', 'check input'], ['C2', 'reject errors']], ['code', 'spec', 'check', 'other'], [3, 8],
  ['spec', hash('rule')], [['T1', 'check', hash('assert')], ['T2', 'other', hash('guard')]]]))
const snapshot = () => ({ manifest: manifest(), candidate: 'b'.repeat(40), admission: 'A1',
  outcome: JSON.stringify(outcome('c'.repeat(40))) })
const registry = (o = snapshot(), digest = pin) => ({
  approval: { kind: 'approval', verified: true, digest },
  admission: { kind: 'admission', verified: true, digest, id: o.admission },
  review: { kind: 'review', verified: true, digest, admission: o.admission, candidate: o.candidate, outcome: o.outcome }
})
const guard = (o, r) => api.createContractGuard({ resolve: () => r, observe: () => o })
const deny = (decision, reason) => assert.deepEqual(decision, { ok: false, reason })
const pass = decision => assert.deepEqual(decision, { ok: true, reason: 'match' })

test('B1 independently pinned fields and artifact bytes', () => {
  assert.equal(api.contractDigest(Object.fromEntries(Object.entries(manifest()).reverse())), pin)
  for (const edit of [
    m => m.repository = 'org/other', m => m.story = 'TM-2', m => m.revision = 'd'.repeat(40), m => m.policy = hash('new'),
    m => m.doneCriteria.pop(), m => m.doneCriteria.reverse(), m => m.doneCriteria[1].id = 'C3',
    m => m.doneCriteria[1].text = 'allow errors', m => m.doneCriteria[0].text += ' ',
    m => m.writeScope.reverse(), m => m.writeScope.push('src/'), m => m.size.files++, m => m.size.lines++,
    m => m.spec.path = 'new', m => m.spec.bytes[0]++, m => m.tests.pop(), m => m.tests.reverse(),
    m => m.tests[0].id = 'T3', m => m.tests[1].path = 'new', m => m.tests[1].bytes[0]++
  ]) {
    const o = snapshot()
    edit(o.manifest)
    assert.notEqual(api.contractDigest(o.manifest), pin, String(edit))
    deny(guard(o, registry())(), 'contract')
  }
})

test('B2 unknown, ambiguous and incomplete projections', () => {
  for (const edit of [
    m => m.schema = 'contract.v0', m => m.extra = 1, m => delete m.policy, m => m.revision = 'main',
    m => m.story = '', m => m.repository = '../project', m => m.doneCriteria[0].id = 'C2',
    m => m.doneCriteria[0].text = 'e\u0301', m => m.size.files = -1, m => m.size.lines = 2 ** 54,
    m => m.writeScope.push('CODE'), m => m.writeScope.push('../'), m => m.spec.path = 'check',
    m => m.spec.bytes = hash('rule'), m => m.tests = [], m => delete m.tests[1], m => m.tests[0].id = 'T2',
    m => m.tests[1].path = 'CHECK', m => m.tests[1].path = 'test/', m => m.tests[1].path = 'a\\b',
    m => m.writeScope.push('code/'), m => m.tests[0].path = './check', m => m.spec.path = 'x//y',
    m => m.doneCriteria[1].text = '', m => m.doneCriteria = [], m => m.doneCriteria[0].extra = 1,
    m => m.doneCriteria[0].text = '\ud800', m => m.size.lines = -0, m => m.policy += '\n',
    m => Object.defineProperty(m.size, 'files', { get: () => 3 }),
    m => delete m.tests[1].bytes, m => m.size.toJSON = () => [3, 8]
  ]) {
    const o = snapshot()
    edit(o.manifest)
    assert.throws(() => api.contractDigest(o.manifest), /invalid contract manifest/, String(edit))
    deny(guard(o, registry())(), 'invalid')
  }
})

test('B3 coordinator reads current checkout and authority, never local claims', () => {
  const r = registry(), o = snapshot(), check = guard(o, r)
  pass(check())
  const local = snapshot()
  o.manifest.doneCriteria.pop()
  deny(check(local, r), 'contract')
  local.manifest.doneCriteria.pop()
  deny(check(local, registry(local, api.contractDigest(local.manifest))), 'contract')
  assert.deepEqual(r, registry())
  o.manifest = manifest(); pass(check())
  deny(api.createContractGuard()(), 'authority')
  deny(api.createContractGuard({ resolve() { throw Error() }, observe: snapshot })(), 'authority')
  deny(guard(o, null)(), 'authority')
  deny(guard(o, { ...r, approval: { ...r.approval, digest: '' } })(), 'approval')
  deny(guard(o, { ...r, admission: { ...r.admission, id: 'wrong' } })(), 'admission')
  for (const change of [{ candidate: 'HEAD' }, { outcome: '{}' }, { admission: '' },
    { outcome: JSON.stringify(outcome('main')) },
    { outcome: JSON.stringify({ ...outcome('d'.repeat(40)), schema: undefined }) },
    { outcome: JSON.stringify({ ...outcome('d'.repeat(40)), reviewer: '' }) },
    { outcome: JSON.stringify({ ...outcome('d'.repeat(40)), taskId: 'TM-2' }) }]) {
    const bad = { ...o, ...change }
    assert.equal(guard(bad, registry(bad))().ok, false)
  }
  deny(api.createContractGuard({ resolve: () => r, observe() { throw Error() } })(), 'invalid')
  for (const role of ['approval', 'admission', 'review']) {
    for (const change of [null, { verified: false }, { kind: 'worker' }, { digest: hash('stale') }]) {
      const records = registry()
      records[role] = change && { ...records[role], ...change }
      deny(guard(o, records)(), role === 'approval' && change?.digest ? 'contract' : role)
    }
  }
  for (const change of [{ candidate: 'e'.repeat(40) }, { outcome: o.outcome + ' ' }])
    deny(guard({ ...o, ...change }, r)(), 'review')
  deny(guard({ ...o, admission: 'A2' }, r)(), 'admission')
  r.review.admission = 'A2'; deny(check(), 'review')
})

test('B4 renewed approval invalidates both old receipts even with unchanged candidate', () => {
  const o = snapshot(), old = registry()
  o.manifest.revision = 'f'.repeat(40)
  const fresh = registry(o, api.contractDigest(o.manifest))
  deny(guard(o, old)(), 'contract')
  deny(guard(o, { ...fresh, admission: old.admission })(), 'admission')
  deny(guard(o, { ...fresh, review: old.review })(), 'review')
  pass(guard(o, fresh)())
  o.manifest.tests[0].bytes = Buffer.from('assert more')
  o.manifest.revision = '1'.repeat(40)
  o.admission = 'A2'
  o.candidate = '2'.repeat(40)
  o.outcome = JSON.stringify(outcome('3'.repeat(40)))
  deny(guard(o, fresh)(), 'contract')
  pass(guard(o, registry(o, api.contractDigest(o.manifest)))())
})

test('B5 compose with landGate on a disposable Git candidate', t => {
  const x = fixture(t, () => {}, true)
  const observe = () => {
    const candidate = x.git('rev-parse', 'HEAD').toString().trim()
    const read = path => x.git('show', candidate + ':' + path)
    const stories = JSON.parse(read('roadmap.json')).stories
    assert.equal(stories.length, 1)
    const [s] = stories
    assert.deepEqual(Object.keys(s.contract).sort(), ['doneCriteria', 'size', 'writeScope'])
    const spec = s.refinement.spec
    const tests = s.refinement.tests.map((path, i) => ({ id: 'T' + (i + 1), path, bytes: read(path) }))
    const { schema, repository, revision, policy } = manifest()
    return { candidate, admission: s.admission, outcome: JSON.stringify(s.execution?.outcome),
      manifest: { schema, repository, revision, policy, ...s.contract, story: s.id, spec: { path: spec, bytes: read(spec) }, tests } }
  }
  // Independent expected receipt, even when deliberately testing one guard in isolation.
  const renew = candidate => registry({ candidate, admission: 'A1', outcome: JSON.stringify(outcome(x.reviewed)) })
  let records
  const check = api.createContractGuard({ resolve: () => records, observe })
  const expect = (binding, landing, allow) => {
    const { manifest: m, outcome: json } = observe()
    const o = json && JSON.parse(json)
    const gate = landGate({ taskId: m.story, contract: m, outcome: o, changes: branchChanges('main', x.cwd),
      changedSinceReview: changedSince(o?.commit, 'main', x.cwd) })
    const bound = check()
    assert.deepEqual([bound.ok, gate.ok, bound.ok && gate.ok], [binding, landing, allow])
  }
  expect(false, false, false)
  const first = x.record(); expect(false, true, false)
  records = renew(first); expect(true, true, true)
  x.s.status = 'concluida'; const final = x.commit(); expect(false, true, false)
  records = renew(final); expect(true, true, true)
  x.write('code', 'late')
  records = renew(x.commit()); expect(true, false, false)
  x.write('check', 'replaced')
  records = renew(x.commit()); deny(check(), 'contract')
})
