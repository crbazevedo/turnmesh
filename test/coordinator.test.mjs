import { writeJsonAtomic } from '../src/atomic.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LeaseError, changeTasks, claimCoordinator,coordinatorStatus, processStart, statePaths, withStateLock } from '../src/coordinator.mjs'
import { appendEvent, readEvents } from '../src/events.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const setup = (t, { lease = null, items = [{ id: 'A', title: 'A', status: 'pronta' }, { id: 'B', title: 'B', status: 'pronta' }], harnesses = {} } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-coord-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const p = statePaths(dir)
  writeFileSync(p.pointers, JSON.stringify({ items }))
  writeFileSync(p.availability, JSON.stringify({ harnesses, coordinator: lease }))
  return { dir, p, tasks: () => JSON.parse(readFileSync(p.pointers, 'utf8')).items }
}

test('tasks move through start and close with matching events', (t) => {
  const { dir, p, tasks } = setup(t)
  changeTasks(dir, { action: 'start', ids: ['A', 'B'], harness: 'claude' })
  changeTasks(dir, { action: 'close', ids: ['A', 'B'], note: 'PR 1' })
  assert.deepEqual(tasks().map((x) => x.status), ['concluida', 'concluida'])
  const events = readEvents(p.log)
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(JSON.parse(readFileSync(p.snapshot, 'utf8')).tasks.every((x) => x.status === 'concluida'), true)
})

test('a session without the lease changes nothing', (t) => {
  const { dir, p, tasks } = setup(t, { lease: { current: 'grok', token: 'HO-secret', sessionId: 's1' } })
  for (const token of [null, 'HO-old']) assert.throws(() => changeTasks(dir, { action: 'start', ids: ['A'], harness: 'claude' }, { token }), LeaseError)
  assert.equal(tasks()[0].status, 'pronta')
  assert.equal(existsSync(p.log), false)
  const cli = (env) => spawnSync(process.execPath, [CLI, 'coordinate', dir, 'start', 'A', 'grok'], { encoding: 'utf8', env: { ...process.env, ...env } })
  const refused = cli({ TM_LEASE: '' })
  assert.equal(refused.status, 3)
  assert.equal((refused.stderr + refused.stdout).includes('HO-secret'), false)
  assert.equal(cli({ TM_LEASE: 'HO-secret' }).status, 3)
  assert.equal(existsSync(p.log), false)
  withStateLock(dir, () => writeJsonAtomic(p.availability, { coordinator: { current: 'grok', token: 'HO-secret' } }))
  assert.equal(cli({ TM_LEASE: 'HO-old' }).status, 3)
  assert.equal(cli({ TM_LEASE: 'HO-secret' }).status, 0)
  assert.equal(JSON.stringify(coordinatorStatus(dir)).includes('HO-secret'), false)
})

test('a refused change leaves tasks and log untouched', (t) => {
  const { dir, p, tasks } = setup(t, { harnesses: { codex: { enabled: false } } })
  for (const change of [
    { action: 'start', ids: ['A', 'missing'], harness: 'claude' }, { action: 'start', ids: ['A'], harness: 'codex' }, { action: 'start', ids: ['A'] },
    { action: 'close', ids: ['A'] }, { action: 'start', ids: [], harness: 'claude' }, { action: 'explode', ids: ['A'] }, { action: 'add', item: null }
  ]) assert.throws(() => changeTasks(dir, change), JSON.stringify(change))
  assert.equal(tasks()[0].status, 'pronta')
  assert.equal(existsSync(p.log), false)
  writeFileSync(p.pointers, '{broken')
  assert.throws(() => changeTasks(dir, { action: 'add', item: { id: 'C' } }))
  assert.equal(readFileSync(p.pointers, 'utf8'), '{broken')
})

test('work this log never dispatched is reported as foreign', (t) => {
  const { dir } = setup(t, { items: [{ id: 'A', status: 'pronta' }, { id: 'X', status: 'em_curso' }] })
  changeTasks(dir, { action: 'start', ids: ['A'], harness: 'claude' })
  assert.deepEqual(coordinatorStatus(dir).foreign, ['X'])
})

test('concurrent sessions never lose a change or reuse an event number', async (t) => {
  const { dir, p, tasks } = setup(t, { items: [] })
  writeFileSync(`${p.lock}.1`, '999999999') // everyone also races to recover a crashed owner
  const ids = Array.from({ length: 12 }, (_, i) => `T${i}`)
  const codes = await Promise.all(ids.map((id) => new Promise((ok) => spawn(process.execPath, [CLI, 'coordinate', dir, 'add', JSON.stringify({ id, status: 'pronta' })], { stdio: 'ignore' }).on('close', ok))))
  assert.deepEqual(codes, ids.map(() => 0))
  assert.deepEqual(tasks().map((x) => x.id).sort(), [...ids].sort())
  assert.deepEqual(readEvents(p.log).map((e) => e.seq), ids.map((_, i) => i + 1))
})

test('a dead owner frees the lock, a live one keeps it, and only one file remains', (t) => {
  const { dir, p } = setup(t)
  const locks = () => readdirSync(dir).filter((f) => f.startsWith('state.lock'))
  writeFileSync(`${p.lock}.7`, '999999999')
  assert.equal(withStateLock(dir, () => locks().join()), 'state.lock.8')
  assert.deepEqual(locks(), ['state.lock.8'])
  assert.throws(() => withStateLock(dir, () => { throw new Error('boom') }), /boom/)
  assert.equal(withStateLock(dir, () => 'ran'), 'ran', 'released after an error')
  writeFileSync(`${p.lock}.50`, String(process.pid))
  writeFileSync(`${p.lock}.3`, '0') // an older free number must not count
  assert.throws(() => withStateLock(dir, () => 'ran', { timeoutMs: 50 }), /locked by another process/)
})

test('an unreadable lease file refuses every change', (t) => {
  const { dir, p, tasks } = setup(t)
  writeFileSync(p.availability, '{"coordinator":{"token":"x"')
  assert.throws(() => changeTasks(dir, { action: 'block', ids: ['A'], note: 'x' }), /cannot tell who holds the lease/)
  assert.equal(tasks()[0].status, 'pronta')
})

test('appending after a damaged or torn line keeps numbers unique and loses nothing', (t) => {
  const { p } = setup(t)
  writeFileSync(p.log, '{"seq":1,"type":"a"}\n{"seq":2,"ty\n{"seq":3,"type":"c"}\n{"seq":4,"ty')
  assert.equal(appendEvent(p.log, { type: 'd' }).seq, 5)
  assert.deepEqual(readEvents(p.log).map((e) => e.seq), [1, 3, 5])
})

test('a reused pid frees the lock; the same process or an unknown start keeps it', (t) => {
  const { dir, p } = setup(t)
  const start = processStart(process.pid)
  assert.ok(start, 'start time is readable here')
  assert.equal(processStart(process.pid), start, 'and does not change')
  const take = (held) => {
    writeFileSync(`${p.lock}.90`, JSON.stringify(held))
    try { return withStateLock(dir, () => 'ran', { timeoutMs: 50 }) } catch (err) { return /locked by another process/.test(err.message) ? 'held' : err.message } finally {
      for (const f of readdirSync(dir)) if (f.startsWith('state.lock')) rmSync(join(dir, f))
    }
  }
  assert.equal(take({ pid: process.pid, start: 'another time' }), 'ran')
  for (const held of [{ pid: process.pid, start }, { pid: process.pid, start: null }, { pid: process.pid }, process.pid]) assert.equal(take(held), 'held', JSON.stringify(held))
  assert.equal(take({ pid: 999999999, start }), 'ran')
  assert.deepEqual(withStateLock(dir, () => JSON.parse(readFileSync(`${p.lock}.1`, 'utf8'))), { pid: process.pid, start })
})

test('work is not started on a harness known to be unavailable', (t) => {
  const { dir, p, tasks } = setup(t, { harnesses: {
    spent: { available: false, until: '2026-12-27T00:00:00Z' }, open_ended: { available: false, until: null }, odd: { available: false, until: 'soon' }, yearless: { available: false, until: 'Dec 25 15:00' }, back: { available: false, until: '2026-12-24T00:00:00Z' }
  } })
  const start = (harness) => changeTasks(dir, { action: 'start', ids: ['A'], harness }, { now: () => '2026-12-24T01:00:00.000Z' })
  for (const h of ['spent', 'open_ended', 'odd', 'yearless']) assert.throws(() => start(h), /unavailable/, h)
  assert.deepEqual([tasks()[0].status, existsSync(p.log)], ['pronta', false])
  start('back')
  start('never-recorded')
  assert.equal(tasks()[0].status, 'em_curso')
})

test('status reports a damaged task list instead of an empty one', (t) => {
  const { dir, p } = setup(t)
  for (const text of ['{broken', '{}', 'null', '{"items":{}}']) {
    writeFileSync(p.pointers, text)
    assert.throws(() => coordinatorStatus(dir), text)
  }
  assert.notEqual(spawnSync(process.execPath, [CLI, 'coordinate', dir, 'status'], { encoding: 'utf8' }).status, 0)
  rmSync(p.pointers)
  assert.deepEqual(coordinatorStatus(dir).active, [], 'a folder with no list yet has no tasks')
})

test('the snapshot follows every change to a task', (t) => {
  const { dir, p, tasks } = setup(t)
  const same = (extra) => {
    const seen = JSON.parse(readFileSync(p.snapshot, 'utf8')).tasks.find((x) => x.id === 'A')
    assert.deepEqual([seen.status, seen.block ?? null, seen.harness ?? null], [tasks()[0].status, ...extra])
  }
  const change = (c) => changeTasks(dir, { ids: ['A'], ...c })
  change({ action: 'start', harness: 'claude' }); same([null, 'claude'])
  change({ action: 'block', note: 'needs a key' }); same(['needs a key', 'claude'])
  change({ action: 'ready', harness: 'grok' }); same([null, 'grok'])
  change({ action: 'wait', note: 'PR 1' }); same(['PR 1', 'grok'])
  change({ action: 'add', item: { id: 'A', status: 'bloqueada', block: 'by hand' } }); same(['by hand', 'grok'])
  change({ action: 'close', note: 'PR 2' }); same([null, 'grok'])
  change({ action: 'add', item: { id: 'A', status: 'pronta', harness: 'claude' } }); same([null, 'claude'])
  change({ action: 'add', item: { id: 'A', harness: 'grok' } }); same([null, 'grok'])
  const before = readEvents(p.log).length
  change({ action: 'add', item: { id: 'A', title: 'renamed' } })
  assert.equal(readEvents(p.log).length, before, 'no event when the status stays the same')
  changeTasks(dir, { action: 'add', item: { id: 'N', status: 'bloqueada', block: 'new' } })
  assert.equal(JSON.parse(readFileSync(p.snapshot, 'utf8')).tasks.find((x) => x.id === 'N').status, 'bloqueada')
})

test('the first add works in a new state folder, and other changes still need the task list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-new-'))
  assert.throws(() => changeTasks(dir, { action: 'start', ids: ['T-1'], harness: 'claude' }), /ENOENT/)
  changeTasks(dir, { action: 'add', item: { id: 'T-1', title: 'x' } })
  assert.equal(coordinatorStatus(dir).active.length, 0)
  changeTasks(dir, { action: 'start', ids: ['T-1'], harness: 'claude' })
  assert.deepEqual(coordinatorStatus(dir).active, [{ id: 'T-1', harness: 'claude' }])
})

test('a lost task list is not replaced when the folder has history', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tm-lost-'))
  changeTasks(dir, { action: 'add', item: { id: 'T-1', title: 'x' } })
  rmSync(statePaths(dir).pointers)
  assert.throws(() => changeTasks(dir, { action: 'add', item: { id: 'T-2', title: 'y' } }), /ENOENT/)
  assert.equal(existsSync(statePaths(dir).pointers), false)
})

const run = (dir, args, lease = '') => spawnSync(process.execPath, [CLI, 'coordinate', dir, ...args], { encoding: 'utf8', env: { ...process.env, TM_LEASE: lease } })

test('claim takes an unheld role once, and the token is printed only to that session', (t) => {
  const { dir, p } = setup(t, { harnesses: { claude: { capacity: 2 } } })
  const first = run(dir, ['claim', 'claude'])
  assert.equal(first.status, 0, first.stderr)
  const { coordinator, token } = JSON.parse(first.stdout)
  assert.equal(coordinator, 'claude')
  const saved = readFileSync(p.availability, 'utf8')
  assert.deepEqual(JSON.parse(saved), { harnesses: { claude: { capacity: 2 } }, coordinator: { current: 'claude', token } })
  const later = [['claim', 'grok'], ['claim', 'claude'], ['status'], ['start', 'A', 'grok']].map((a) => run(dir, a))
  assert.deepEqual(later.map((r) => r.status), [3, 3, 0, 3])
  const holder = run(dir, ['claim', 'claude'], token)
  assert.equal(holder.status, 3, 'the holder gets no second copy either')
  for (const r of [...later, holder]) assert.equal((r.stdout + r.stderr).includes(token), false)
  assert.equal(readFileSync(p.availability, 'utf8'), saved)
  assert.equal(run(dir, ['start', 'A', 'claude'], token).status, 0)
  assert.ok(JSON.parse(readFileSync(join(dir, 'coordinator-alive.json'), 'utf8')).at > 0, 'the claim is a sign of life')
})

test('claim refuses a held, damaged or disabled case and writes nothing', (t) => {
  const { dir, p } = setup(t, { harnesses: { codex: { enabled: false } } })
  const refuses = (tool, why) => {
    const before = readFileSync(p.availability, 'utf8')
    assert.throws(() => claimCoordinator(dir, tool), why, before)
    assert.equal(readFileSync(p.availability, 'utf8'), before)
  }
  refuses('codex', /disabled/)
  refuses('', /needs a tool/)
  for (const held of [{ current: 'grok' }, { token: 'HO-secret' }, 'grok']) {
    writeFileSync(p.availability, JSON.stringify({ coordinator: held }))
    refuses('claude', LeaseError)
  }
  writeFileSync(p.availability, '{"coordinator":')
  refuses('claude', /cannot tell who holds the lease/)
})

test('concurrent claims give the role to exactly one session, also in a new folder', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tm-claim-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'state')
  const claims = await Promise.all(['claude', 'grok', 'gemini', 'muse', 'antigravity', 'codex'].map((tool) => new Promise((ok) => {
    const child = spawn(process.execPath, [CLI, 'coordinate', dir, 'claim', tool])
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.on('close', (code) => ok({ code, out }))
  })))
  assert.deepEqual(claims.map((c) => c.code).sort(), [0, 3, 3, 3, 3, 3])
  const { token } = JSON.parse(claims.find((c) => c.code === 0).out)
  assert.equal(run(dir, ['add', '{"id":"T-1"}'], token).status, 0, 'the first add still works after a claim')
})
