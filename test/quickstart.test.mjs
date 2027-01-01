// Runs the commands of docs/quickstart.md as written, and compares what they print with what it promises.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const doc = readFileSync(join(root, 'docs/quickstart.md'), 'utf8')
const skip = process.platform === 'win32' && 'the commands are for a POSIX shell'

/** The `bash` blocks of a track, each with the `text` block that follows it, if any. */
function steps(track) {
  const section = doc.split(/^## /m).find((part) => part.startsWith(`Track ${track}:`))
  assert.ok(section, `no track ${track}`)
  const out = []
  for (const [, lang, body] of section.matchAll(/^```(bash|text)\n([\s\S]*?)^```/gm)) {
    if (lang === 'bash') out.push({ run: body })
    else out.at(-1).expect = body.trimEnd().split('\n')
  }
  return out
}

/** Every promised line is printed, in order. `…` stands for any text. */
function printed(output, expected = []) {
  const lines = output.split('\n')
  let from = 0
  for (const line of expected) {
    const pattern = new RegExp(`^${line.split('…').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}`)
    // doctor indents its rows.
    const at = lines.findIndex((l, i) => i >= from && (pattern.test(l) || pattern.test(l.trimStart())))
    assert.ok(at >= 0, `not printed: ${line}\n---\n${output}`)
    from = at + 1
  }
}

/** A copy of what a clone would hold, and a stand-in for Claude Code on the PATH. */
function machine(t, claude = 'echo "stand-in notes" > NOTES.md') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tm-quick-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' })
  assert.equal(listed.status, 0, listed.stderr)
  for (const file of listed.stdout.split('\0').filter((f) => f && existsSync(join(root, f)))) cpSync(join(root, file), join(dir, 'turnmesh', file))
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'claude'), `#!/bin/sh\n${claude}\n`)
  chmodSync(join(dir, 'bin', 'claude'), 0o755)
  const env = {
    PATH: [join(dir, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: dir, TMPDIR: dir,
    GIT_AUTHOR_NAME: 'n', GIT_AUTHOR_EMAIL: 'n@localhost', GIT_COMMITTER_NAME: 'n', GIT_COMMITTER_EMAIL: 'n@localhost'
  }
  let cwd = join(dir, 'turnmesh')
  const sh = (script) => {
    const r = spawnSync('sh', ['-ec', `${script}\ns=$?; [ $s = 0 ] || exit $s\npwd > "${dir}/cwd"`], { cwd, env, encoding: 'utf8', timeout: 60000 })
    assert.equal(r.status, 0, `${script}\n${r.stdout}${r.stderr}`)
    cwd = readFileSync(join(dir, 'cwd'), 'utf8').trim()
    return r.stdout
  }
  /** Starts the panel, on a free port, and returns its first line. */
  const serve = (command) => new Promise((resolve, reject) => {
    const [bin, ...args] = command.trim().split(' ')
    const child = spawn(bin, [...args, '--port', '0'], { cwd, env })
    t.after(() => child.kill())
    child.stdout.once('data', (data) => { child.kill(); resolve(String(data)) })
    let said = ''
    child.stderr.on('data', (data) => { said += data })
    child.once('close', (code) => reject(new Error(`panel ended with ${code}: ${said}`)))
  })
  return { sh, serve }
}

test('track 1 runs from a clean copy and prints what it says', { skip }, async (t) => {
  const { sh, serve } = machine(t)
  const [clone, demo, panel] = steps(1)
  // The clone needs the network, so the copy above stands for it.
  assert.match(clone.run, /^git clone \S+\.git && cd turnmesh\n$/)
  printed(sh(demo.run), demo.expect)
  assert.match(panel.run, /panel --sample\n$/)
  printed(await serve(panel.run), panel.expect.map((line) => line.replace('8770', '…')))
})

test('tracks 2 and 3 run with stand-in tools and print what they say', { skip }, (t) => {
  const { sh } = machine(t)
  const all = [...steps(2), ...steps(3)]
  assert.equal(all.length, 7)
  for (const { run, expect } of all) printed(sh(run), expect)
})

test('the setup blocks of tracks 2 and 3 leave existing files alone', { skip }, (t) => {
  const { sh } = machine(t)
  const [setup, , task] = steps(2)
  const [two] = steps(3)
  sh('mkdir ../my-project && echo mine > ../my-project/README.md && echo mine > ../README.md')
  // The folder exists, so the chain stops at mkdir and writes nothing.
  sh(`if (${setup.run}); then exit 1; fi`)
  sh('test "$(cat ../README.md)" = mine && test "$(cat ../my-project/README.md)" = mine')
  sh('cd ../my-project && git init -q && git add README.md && git commit -qm first')
  sh('echo mine > tasks.json && echo mine > two.json')
  printed(sh(task.run), ['tasks.json exists: not replaced'])
  // The plan that follows cannot read the kept file, so only the message and the file are checked.
  printed(sh(`(${two.run}) || true`), ['two.json exists: not replaced'])
  sh('test "$(cat tasks.json)" = mine && test "$(cat two.json)" = mine')
})

test('a tool out of quota hands its task to another in the same run', { skip }, (t) => {
  const { sh } = machine(t, 'echo "usage limit reached, resets later"; exit 1')
  sh(`git init -q ../p && cd ../p && git commit -q --allow-empty -m first
printf '#!/bin/sh\\ntrue\\n' > ../other && chmod +x ../other
echo '{"tools":{"claude":{},"other":{"bin":"../other","args":["{prompt}"]}},"tasks":[{"id":"a","prompt":"x"}]}' > t.json`)
  printed(sh('node ../turnmesh/src/cli.mjs run t.json --yes'), ['started  a (claude)', 'started  a (other)', 'DONE   a'])
})

test('the README, practice guide and site use the same scoped first task', () => {
  const read = path => readFileSync(join(root, path), 'utf8')
  const spec = JSON.parse(steps(2)[2].run.match(/<<'EOF'\n([\s\S]*?)\nEOF/)[1])
  assert.deepEqual(spec.tasks[0].files, ['NOTES.md'])
  assert.deepEqual(spec.tasks[0].check, ['test', '-s', 'NOTES.md'])
  const home = read('README.md'), site = read('docs/index.html')
  const examples = [home.match(/```json\n([\s\S]*?)\n```/), site.match(/<pre><code>(\{\s*"tools".*?)<\/code>/)]
  for (const match of examples) {
    assert.ok(match)
    assert.deepEqual(JSON.parse(match[1]), spec)
  }
  for (const entry of [home, site, doc]) {
    const preview = entry.indexOf('run tasks.json')
    assert.ok(preview > 0 && entry.indexOf('run tasks.json --yes') > preview)
    assert.match(entry, /quota/)
    assert.match(entry, /review/i)
  }
  for (const entry of [home, site]) {
    assert.match(entry, /CLI reports.*checks/)
    assert.match(entry, /panel shows recent events/)
    assert.doesNotMatch(entry, /results in a local panel/)
  }
  assert.match(home, /turnmesh-remote/)
  assert.match(site, /turnmesh-remote/)
})

test('without an alternative a quota failure can leave work unstarted', { skip }, (t) => {
  const { sh } = machine(t, 'echo "You hit your 5-hour limit"; exit 1')
  sh(`git init -q ../p && cd ../p && git commit -q --allow-empty -m first
echo '{"tools":{"claude":{"capacity":1}},"tasks":[{"id":"a","prompt":"x"},{"id":"b","prompt":"y"}]}' > tasks.json`)
  const out = sh('node ../turnmesh/src/cli.mjs run tasks.json --yes || test "$?" -eq 1')
  printed(out, ['started  a (claude)', 'FAILED a: …5-hour limit', 'FAILED b: it was never started'])
  assert.doesNotMatch(out, /started +b \(/)
})

test('the guides bound retries and explain how to find work', () => {
  const read = path => readFileSync(join(root, path), 'utf8')
  for (const entry of [doc, read('README.md'), read('docs/index.html'), read('docs/claims.md')]) {
    assert.ok(/eligible/.test(entry) && /quota/i.test(entry) && /FAILED/.test(entry))
    assert.ok(entry.includes('changes in') && entry.includes('branch'))
    assert.doesNotMatch(entry, /its task (goes|moved) to another tool? in the same run/)
  }
  for (const label of ['left by the check in', 'changed no files', 'not checked']) assert.ok(doc.includes(label))
})

test('a reported branch can still point to the starting commit', { skip }, t => {
  for (const commit of [false, true]) {
    const { sh } = machine(t, 'echo notes > NOTES.md' + (commit ? ' && git add NOTES.md && git commit -qm notes' : ''))
    const [project, , task, , execute] = steps(2)
    sh(project.run)
    sh(task.run)
    const out = sh(execute.run)
    printed(out, ['DONE   notes', 'branch turnmesh/notes-a1', 'check passed'])
    const count = sh('git rev-list --count HEAD..turnmesh/notes-a1').trim()
    const path = out.match(/changes in (.+)/)?.[1]
    if (commit) {
      assert.equal(count, '1')
      assert.equal(path, undefined)
      assert.equal(sh('git show turnmesh/notes-a1:NOTES.md').trim(), 'notes')
    } else {
      assert.equal(count, '0')
      assert.equal(sh('git -C "' + path + '" status --short').trim(), '?? NOTES.md')
    }
  }
  for (const file of ['README.md', 'docs/index.html', 'docs/claims.md', 'docs/quickstart.md']) {
    const guide = readFileSync(join(root, file), 'utf8')
    assert.ok(guide.includes('no new commits') && guide.includes('untracked'), file)
  }
})

test('practice from the public entry points uses the shipped task file', { skip }, t => {
  const read = file => readFileSync(join(root, file), 'utf8')
  for (const entry of [doc, read('README.md'), read('docs/index.html')]) {
    assert.ok(entry.includes('examples/tasks.json'))
    assert.ok(entry.includes('research/harness-capabilities.md'))
    assert.ok(entry.includes('distribution.md'))
  }
  const practice = doc.split('## Local practice without an account')[1]
  const commands = Array.from(practice.matchAll(/^```sh\n(.+)\n```/gm), m => m[1])
  const preview = 'node ../turnmesh/src/cli.mjs run ../turnmesh/examples/tasks.json'
  assert.deepEqual(commands, [preview, preview + ' --yes'])
  const { sh } = machine(t)
  sh(steps(2)[0].run)
  printed(sh(commands[0]), ['Nothing was started.'])
  const result = sh(commands[1])
  printed(result, ['started  notes (practice)', 'DONE   notes', 'check passed'])
  const folder = result.match(/changes in (.+)/)[1]
  assert.equal(readFileSync(join(folder, 'NOTES.md'), 'utf8'), 'one\ntwo\nthree\n')
  sh('test ! -e NOTES.md && test ! -e tasks.json')
})
