import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { antigravityTool, takeConnection } from '../src/antigravity.mjs'
import { findTools } from '../src/init.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const TOKEN = 'secret-token-123456'

/** A stand-in for the user's bridge. `answer` gets the task and returns `[status, body]`, or nothing to stay silent. */
async function fake(t, answer) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const task = JSON.parse(body)
      seen.push({ ...task, auth: req.headers.authorization })
      const [status, reply] = answer(task) ?? []
      if (status) res.writeHead(status).end(typeof reply === 'string' ? reply : JSON.stringify(reply))
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const close = () => { server.closeAllConnections(); server.close() }
  t.after(close)
  return { url: `http://127.0.0.1:${server.address().port}/tasks`, seen, close }
}

/** `turnmesh run --yes` on a fresh project. Asynchronous, so the fake server can answer. */
async function run(t, url, tasks, over = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tm-agy-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'app')
  mkdirSync(repo)
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout
  git('init', '-q')
  git('config', 'user.email', 'turnmesh@local')
  git('config', 'user.name', 'TurnMesh')
  writeFileSync(join(repo, 'app.txt'), 'original\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  const file = join(dir, 'tasks.json')
  writeFileSync(file, JSON.stringify({ tools: { antigravity: {} }, tasks, ...over }))
  const env = { ...process.env, TURNMESH_ANTIGRAVITY_URL: url, TURNMESH_ANTIGRAVITY_TOKEN: TOKEN }
  const child = spawn(process.execPath, [CLI, 'run', file, '--yes'], { cwd: repo, env })
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk })
  const status = await new Promise((done) => child.on('close', done))
  // Everything TurnMesh wrote: the event log, the snapshot and what each task and check said.
  const runs = join(dir, 'app-turnmesh')
  const written = readdirSync(runs, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')).join('\n')
  return { status, out, written, repo }
}

const hidden = (text, url) => {
  for (const secret of [TOKEN, url, new URL(url).host]) assert.ok(!text.includes(secret), `${secret} was written`)
}

test('a task runs in its own worktree, is checked, and the connection is written nowhere', async (t) => {
  let url
  const server = await fake(t, (task) => {
    writeFileSync(join(task.folder, 'app.txt'), 'new\n')
    return [200, { status: 'done', output: `edited, with ${TOKEN} at ${url}` }]
  })
  url = server.url
  const r = await run(t, url, [{ id: 'a', prompt: 'do it', files: ['app.txt'], check: ['sh', '-c', 'cat app.txt; env'] }])
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /DONE {3}a\n +changes in .+-a1\n[\s\S]+check passed[\s\S]+changed outside its list: nothing/)
  assert.deepEqual([server.seen[0].prompt, server.seen[0].auth], ['do it', `Bearer ${TOKEN}`])
  assert.notEqual(server.seen[0].folder, r.repo)
  assert.equal(readFileSync(join(r.repo, 'app.txt'), 'utf8'), 'original\n')
  assert.match(r.written, /edited, with \[hidden\] at \[hidden\]/)
  assert.doesNotMatch(r.written, /TURNMESH_ANTIGRAVITY/)
  hidden(r.out + r.written, url)
})

test('a change outside its list fails like any other tool', async (t) => {
  const server = await fake(t, (task) => {
    writeFileSync(join(task.folder, 'other.txt'), 'x')
    return [200, { status: 'done' }]
  })
  const r = await run(t, server.url, [{ id: 'a', prompt: 'x', files: ['app.txt'] }])
  assert.equal(r.status, 1)
  assert.match(r.out, /FAILED a: its result did not pass[\s\S]+changed outside its list: "other\.txt"/)
})

test('when Antigravity is closed, each task says so', async (t) => {
  const server = await fake(t, () => {})
  server.close()
  const r = await run(t, server.url, [{ id: 'a', prompt: 'x' }, { id: 'b', prompt: 'x' }])
  assert.equal(r.status, 1)
  assert.equal(r.out.match(/FAILED \w: Antigravity is closed/g)?.length, 2, r.out)
  hidden(r.out + r.written, server.url)
})

test('out of quota: the task says so, keeps its work, and the next one says why it waited', async (t) => {
  for (const reply of [[200, { status: 'quota' }], [429, 'slow down']]) {
    const server = await fake(t, (task) => {
      writeFileSync(join(task.folder, 'app.txt'), 'half\n')
      return reply
    })
    const r = await run(t, server.url, [{ id: 'a', prompt: 'x' }, { id: 'b', prompt: 'x' }])
    assert.equal(r.status, 1)
    assert.match(r.out, /FAILED a: Antigravity is out of quota[\s\S]+FAILED b: it was never started, because antigravity ran out of quota/)
    assert.equal(readFileSync(join(r.out.match(/changes in (.+)/)[1], 'app.txt'), 'utf8'), 'half\n')
    assert.equal(server.seen.length, 1)
  }
})

test('a wrong token, a failure, a strange answer and silence each say what happened, once', async (t) => {
  const cases = [
    [[401, ''], /refused the connection/],
    [[200, { status: 'failed', output: 'rate limit' }], /reported that the task failed/],
    [[200, 'not json'], /could not be understood/],
    [[500, 'oops'], /HTTP status 500/],
    [undefined, /no answer from Antigravity/]
  ]
  for (const [reply, why] of cases) {
    const server = await fake(t, () => reply)
    const r = await run(t, server.url, [{ id: 'a', prompt: 'x' }], { minutes: reply ? 1 : 0.01 })
    assert.equal(r.status, 1, r.out)
    assert.match(r.out, why)
    assert.equal(server.seen.length, 1, r.out)
  }
})

test('only an address on this computer is used, and a refusal does not repeat it', () => {
  for (const url of [undefined, 'https://127.0.0.1/', 'http://example.com/x', 'http://u:p@127.0.0.1/', 'nonsense']) {
    const { error, start } = antigravityTool({ url })
    assert.equal(start, undefined)
    assert.match(error, /TURNMESH_ANTIGRAVITY_URL/)
    if (url) assert.ok(!error.includes(url))
  }
  assert.match(antigravityTool({ url: 'http://localhost:1/', token: 'short' }).error, /TOKEN/)
  const env = { TURNMESH_ANTIGRAVITY_URL: 'u', TURNMESH_ANTIGRAVITY_TOKEN: 't', KEPT: '1' }
  assert.deepEqual(takeConnection(env), { url: 'u', token: 't' })
  assert.deepEqual(env, { KEPT: '1' })
})

test('init lists Antigravity only when its address is set', () => {
  const names = (env) => findTools({ find: () => null, env }).map((tool) => tool.name)
  assert.ok(!names({}).includes('antigravity'))
  assert.ok(names({ TURNMESH_ANTIGRAVITY_URL: 'http://127.0.0.1:1/' }).includes('antigravity'))
})

test('a path or a query value echoed by the other side stays out of the log', async (t) => {
  const server = await fake(t, () => [404, 'Cannot POST /hook/path-secret-1: bad key query-secret-2; unknown hook path-secret-1'])
  const r = await run(t, `${server.url.replace('/tasks', '/hook/path-secret-1')}?key=query-secret-2`, [{ id: 'a', prompt: 'x' }])
  assert.equal(r.status, 1, r.out)
  for (const part of ['path-secret-1', 'query-secret-2']) assert.ok(!r.written.includes(part) && !r.out.includes(part), `${part} was written`)
})
