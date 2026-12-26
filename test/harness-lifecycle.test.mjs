import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { envFor, runCliAdapter, startCliAdapter } from '../src/adapters.mjs'
import { antigravityTool } from '../src/antigravity.mjs'
import { appendEvent, projectState, readEvents } from '../src/events.mjs'
import { planRun, runTasks } from '../src/run.mjs'
import { runLoop } from '../src/runner.mjs'

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-lifecycle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

async function until(check, message, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = check()
    if (value) return value
    await delay(20)
  }
  assert.fail(message)
}

function running(pid) {
  const p = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
  assert.ifError(p.error)
  assert.ok([0, 1].includes(p.status), p.stderr)
  const state = p.stdout.trim()
  return Boolean(state && !state.startsWith('Z'))
}

// Independent finite lifetime even when its leader dies. Only the test's gate
// permits a final write. A detached worker deliberately leaves the leader's group.
const worker = [
  "const fs = require('node:fs'), p = require('node:path')",
  "const dir = process.argv[1]",
  "fs.writeFileSync(p.join(dir, 'ready'), String(process.pid))",
  "setInterval(() => { if (fs.existsSync(p.join(dir, 'release-worker'))) { fs.writeFileSync(p.join(dir, 'late'), 'worked'); process.exit(0) } }, 10)",
  "setTimeout(() => process.exit(0), 15000)"
].join('\n')
const leader = [
  "const fs = require('node:fs'), p = require('node:path')",
  "const dir = process.argv[1]",
  "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(worker) + ", dir], { detached: process.argv[2] === 'escape', stdio: 'ignore' }).unref()",
  "setInterval(() => { if (fs.existsSync(p.join(dir, 'release-leader'))) process.exit(0) }, 10)",
  "setTimeout(() => process.exit(0), 15000)"
].join('\n')

test('CLI synchronous result and asynchronous timeout are not universal stop acknowledgements', { timeout: 10000, skip: process.platform === 'win32' }, async (t) => {
  const dir = temporary(t)
  const options = { bin: process.execPath, cwd: dir }
  const normal = runCliAdapter({ ...options, args: ['-e', 'console.log("normal")'] })
  assert.deepEqual([normal.ok, normal.exitCode, normal.stdout], [true, 0, 'normal'])
  const syncTimeout = runCliAdapter({ ...options, args: ['-e', 'setTimeout(()=>{},8000)'], timeoutMs: 500 })
  assert.deepEqual([syncTimeout.ok, syncTimeout.failureKind], [false, 'timeout_unresponsive'])
  const asyncTimeout = startCliAdapter({ ...options, args: ['-e', 'setTimeout(()=>{},8000)'], timeoutMs: 500, logPath: join(dir, 'timeout.log') })
  const result = await asyncTimeout.done
  assert.deepEqual([result.ok, result.failureKind], [false, 'timeout_unresponsive'])
  t.diagnostic(JSON.stringify({ syncTimeout: syncTimeout.failureKind, asyncTimeout: result.failureKind }))
})

for (const scenario of ['normal', 'stop', 'escape']) {
  test('CLI process boundary: ' + scenario, { timeout: 22000, skip: process.platform === 'win32' }, async (t) => {
    const dir = temporary(t)
    const adapter = startCliAdapter({
      bin: process.execPath, args: ['-e', leader, dir, scenario], cwd: dir,
      timeoutMs: 10000, logPath: join(dir, 'cli.log')
    })
    let pid
    let settled = false
    try {
      pid = await until(() => {
        if (!existsSync(join(dir, 'ready'))) return false
        const value = Number(readFileSync(join(dir, 'ready'), 'utf8'))
        return Number.isSafeInteger(value) && value > 1 ? value : false
      }, 'worker did not become ready')
      assert.equal(running(pid), true)
      if (scenario === 'normal') writeFileSync(join(dir, 'release-leader'), '')
      else adapter.stop()
      const result = await adapter.done
      settled = true
      assert.equal(result.ok, scenario === 'normal')
      if (scenario !== 'normal') assert.match(result.error, /SIGKILL/)
      if (scenario === 'escape') {
        assert.equal(running(pid), true, 'leader exit did not contain detached worker')
        writeFileSync(join(dir, 'release-worker'), '')
        await until(() => existsSync(join(dir, 'late')), 'escaped worker did not finish')
        await until(() => !running(pid), 'escaped worker did not exit')
      } else {
        await until(() => !running(pid), 'ordinary worker still executing after group kill')
        assert.equal(existsSync(join(dir, 'late')), false)
      }
      t.diagnostic(JSON.stringify({ scenario, ok: result.ok, lateWrite: existsSync(join(dir, 'late')), workerExecutingAtEnd: running(pid) }))
    } finally {
      writeFileSync(join(dir, 'release-worker'), '')
      if (!settled) { adapter.stop(); await adapter.done }
      if (pid) await until(() => !running(pid), 'fixture worker did not stop', 10000)
    }
  })
}

async function bridge(handle) {
  const errors = []
  const server = createServer(async (req, res) => {
    try {
      let body = ''
      for await (const chunk of req) body += chunk
      assert.equal(req.method, 'POST')
      assert.equal(req.headers.authorization, undefined)
      await handle(JSON.parse(body), res)
    } catch (err) { errors.push(err); res.destroy() }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/tasks', errors,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
  }
}
const reply = (res) => res.end(JSON.stringify({ status: 'done', output: 'fixture completed' }))

for (const scenario of ['normal', 'stop', 'lost', 'timeout']) {
  test('HTTP lifecycle: ' + scenario, { timeout: 15000 }, async (t) => {
    const dir = temporary(t)
    const release = deferred(), finished = deferred()
    let accepted, started = false
    const fake = await bridge(async (task, res) => {
      started = true
      accepted = { task, res }
      try {
        await release.promise
        writeFileSync(join(task.folder, 'late'), 'worked')
        reply(res)
      } finally { finished.resolve() }
    })
    const logPath = join(dir, 'http.log')
    const adapter = antigravityTool({ url: fake.url }).start({
      taskId: 'a', prompt: 'fixture', folder: dir, logPath, timeoutMs: scenario === 'timeout' ? 1500 : 8000
    })
    try {
      const { task, res } = await until(() => accepted, 'fake bridge did not accept request')
      assert.equal(task.taskId, 'a')
      assert.equal(task.folder, dir)
      if (scenario === 'normal') release.resolve()
      if (scenario === 'stop') adapter.stop()
      if (scenario === 'lost') res.destroy()
      const result = await adapter.done
      assert.equal(result.ok, scenario === 'normal')
      if (scenario === 'stop') assert.equal(result.error, 'stopped by you')
      if (scenario === 'lost') assert.match(result.error, /connection.*lost/)
      if (scenario === 'timeout') assert.equal(result.failureKind, 'timeout_unresponsive')
      const before = readFileSync(logPath, 'utf8')
      if (scenario !== 'normal') assert.equal(existsSync(join(dir, 'late')), false)
      release.resolve()
      await finished.promise
      assert.equal(readFileSync(join(dir, 'late'), 'utf8'), 'worked')
      assert.equal(await adapter.done, result)
      assert.equal(readFileSync(logPath, 'utf8'), before)
      assert.deepEqual(fake.errors, [])
      t.diagnostic(JSON.stringify({ scenario, ok: result.ok, failureKind: result.failureKind, wroteAfterSettlement: scenario !== 'normal', logUnchanged: true }))
    } finally {
      release.resolve()
      adapter.stop()
      if (started) await finished.promise
      await fake.close()
    }
  })
}

function repository(dir) {
  const top = join(dir, 'repo')
  mkdirSync(top)
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@local', '-c', 'commit.gpgsign=false', ...args], {
      cwd: top, env: envFor(top), encoding: 'utf8'
    })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git('init', '-q')
  git('commit', '--allow-empty', '-qm', 'base')
  return { top, head: git('rev-parse', 'HEAD') }
}

for (const dirty of [false, true]) {
  test('runTasks reuses capacity after HTTP timeout; worktree initially ' + (dirty ? 'dirty' : 'clean'), { timeout: 20000 }, async (t) => {
    const dir = temporary(t), project = repository(dir)
    const release = deferred(), finished = deferred()
    let first, second, lateWrite, firstFinished = false
    const fake = await bridge(async (task, res) => {
      if (first) {
        second = { taskId: task.taskId, firstFinished, firstFolderExists: existsSync(first.folder) }
        reply(res)
        return
      }
      first = task
      try {
        if (dirty) writeFileSync(join(task.folder, 'early'), 'work in progress')
        await release.promise
        try { writeFileSync(join(task.folder, 'late'), 'late work'); lateWrite = 'written' }
        catch (err) { lateWrite = err.code }
        reply(res)
      } finally { firstFinished = true; finished.resolve() }
    })
    try {
      const plan = planRun({ minutes: 0.04, tools: { antigravity: { capacity: 1 } },
        tasks: ['a', 'b'].map((id) => ({ id, prompt: 'fixture', effort: 'S' })) }, { antigravity: { url: fake.url } })
      assert.equal(plan.ok, true, JSON.stringify(plan.errors))
      const { results, dir: runDir } = await runTasks(plan, project)
      assert.ok(first && second, 'both requests reached fake bridge')
      assert.notEqual(first.taskId, second.taskId)
      assert.equal(second.firstFinished, false, 'second dispatch while old worker still running')
      assert.equal(second.firstFolderExists, dirty, 'Git cleanliness is the cleanup boundary')
      assert.equal(results.find((r) => r.id === first.taskId).ok, false)
      assert.equal(results.find((r) => r.id === second.taskId).ok, true)
      const events = readEvents(join(runDir, 'events.jsonl'))
      assert.equal(events.filter((e) => e.type === 'task_dispatched').length, 2)
      assert.equal(events.filter((e) => e.type === 'task_failed' && e.taskId === first.taskId).length, 1)
      release.resolve()
      await finished.promise
      assert.equal(lateWrite, dirty ? 'written' : 'ENOENT')
      assert.deepEqual(fake.errors, [])
      t.diagnostic(JSON.stringify({ dirty, ...second, lateWrite }))
    } finally {
      release.resolve()
      if (first) await finished.promise
      await fake.close()
    }
  })
}

test('runner timeout keeps files but frees capacity; duplicate late resolve is not accepted', { timeout: 15000 }, async (t) => {
  const dir = temporary(t), project = repository(dir), logPath = join(dir, 'events.jsonl')
  for (const id of ['a', 'b']) appendEvent(logPath, { type: 'task_added', task: { id, title: id, kind: 'code', effort: 'S' } })
  const late = deferred()
  let first, second, delivered = 0
  const events = () => readEvents(logPath)
  const task = (id) => projectState(events()).tasks.find((x) => x.id === id)
  await runLoop({
    logPath, repoDir: project.top, worktreeBaseDir: join(dir, 'work'), baseRef: project.head,
    config: { harnesses: ['antigravity'], capacity: { antigravity: 1 }, wip: 1, staleActiveSec: 0.4, adaptiveChunking: false },
    budgetsProvider: () => ({ antigravity: { available: true, chunkPolicy: 'L', measured: false } }),
    executeTask: (item, opts) => {
      if (!first) { first = { id: item.id, cwd: opts.cwd }; return late.promise }
      second = { id: item.id, delivered }; return { ok: true }
    }
  })
  assert.ok(first && second)
  assert.deepEqual([task(first.id).status, task(second.id).status, second.delivered], ['bloqueada', 'concluida', 0])
  assert.equal(events().find((e) => e.type === 'task_failed' && e.taskId === first.id).work.path, first.cwd)
  assert.ok(existsSync(first.cwd))
  writeFileSync(join(first.cwd, 'late'), 'still writable')
  const before = task(first.id)
  for (const evidence of ['first reply', 'duplicate reply']) { delivered++; late.resolve({ ok: true, evidence }) }
  await until(() => events().some((e) => e.type === 'task_late_result'), 'late result not logged')
  assert.equal(delivered, 2)
  assert.equal(events().filter((e) => e.type === 'task_late_result' && e.taskId === first.id).length, 1)
  assert.equal(events().filter((e) => e.type === 'task_completed' && e.taskId === first.id).length, 0)
  assert.deepEqual(task(first.id), before)
  t.diagnostic(JSON.stringify({ retainedWorktree: true, secondDispatchedBeforeLate: true, attemptedReplies: delivered, lateEvents: 1, acceptedLate: 0 }))
})
