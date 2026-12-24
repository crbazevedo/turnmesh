import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const demo = (...args) => spawnSync(process.execPath, [CLI, 'demo', ...args], { encoding: 'utf8' })

test('demo explains the outage, the split and the rebuilt state in plain lines', () => {
  const r = demo()
  assert.equal(r.status, 0, r.stderr)
  for (const said of [/Outage: claude .+ 15 minutes/, /Work split: .+ feat-auth, became 3 .+ 80% .+ started feat-auth--spec/, /No work redone: 1 task .+; 1 already replaced/, /State rebuilt from the log: its 13 events give all 7 tasks, .+ first 5 give the 3 /, /Why it matters/, / demo --json\n/]) assert.match(r.stdout, said)
  assert.doesNotMatch(r.stdout, /[{}]/)
})

test('demo --json gives the data', () => {
  const r = demo('--json')
  assert.equal(r.status, 0, r.stderr)
  const data = JSON.parse(r.stdout)
  assert.equal(r.stdout, `${JSON.stringify(data, null, 2)}\n`)
  assert.deepEqual(Object.keys(data), ['demo', 'replayAtSeq5Tasks', 'finalEvents', 'triageSummary', 'adaptiveSplits', 'dispatchedCount', 'budgets', 'tasksFinal'])
  assert.deepEqual([data.finalEvents, data.adaptiveSplits, data.dispatchedCount], [13, 1, 1])
  assert.deepEqual(data.triageSummary, {"totalIssues": 2, "byCategory": {"reconciled_completed": 1, "superseded": 1}, "autoRecoverable": 2})
  assert.deepEqual(data.tasksFinal.map((t) => `${t.id} ${t.status}`), ['hist-r1 concluida', 'feat-auth arquivada', 'rev-old concluida', 'rev-dup arquivada', 'feat-auth--spec em_curso', 'feat-auth--impl pronta', 'feat-auth--verify pronta'])
})
