import test from 'node:test'
import assert from 'node:assert/strict'
import { computeAnalytics, storyPrKey } from '../src/analytics.mjs'

const asOf = '2027-01-01T10:00:00Z'
const pr = (repo, number, mergedAt = asOf) => ({ repo, number, mergedAt })
const story = (prUrl, evidence = '') => ({ status: 'concluida', workstreamId: 'w', execution: { prUrl }, evidence })
const burn = (stories, prs) => computeAnalytics({
  roadmap: { workstreams: [{ id: 'w', project: 'sample' }], stories },
  prs, now: asOf
}).roadmap
const url = (repo, n) => 'https://github.com/' + repo + '/pull/' + n

test('C1: qualified PRs distinguish owners, repositories and equal numbers regardless of order', () => {
  const repos = ['team/a', 'team/b', 'other/a', 'team/turnmesh', 'other/turnmesh']
  const prs = repos.map((repo, i) => pr(repo, 7, '2026-12-31T0' + i + ':00:00Z'))
  for (const p of prs) {
    const s = story(url(p.repo.toUpperCase(), 7) + '#discussion', 'PR #1 was the previous attempt')
    for (const history of [prs, [...prs].reverse()]) {
      assert.deepEqual(burn([s], history).burnup.sample, [{ at: new Date(p.mergedAt).toISOString(), done: 1 }])
    }
    assert.equal(burn([s], prs.filter(x => x !== p)).undatedDone, 1)
  }
  assert.equal(burn([story(undefined, 'Landed in team/a#7')], prs).undatedDone, 0)
})

test('C2: shorthand needs unique evidence, conflicted dates stay unknown and a recorded completion survives', () => {
  const history = [pr('one/turnmesh', 7), pr('two/turnmesh', 7), pr('one/turnmesh', 8)]
  for (const evidence of ['PR #7', 'turnmesh#7', 'PR #7 and PR #8', 'PR #8x', 'one/turnmesh#7 two/turnmesh#7']) {
    assert.equal(burn([story(undefined, evidence)], history).undatedDone, 1, evidence)
  }
  assert.equal(burn([story(undefined, 'PR #8')], history).undatedDone, 0)
  assert.equal(burn([story('https://example.org/one/turnmesh/pull/8', 'PR #8')], history).undatedDone, 1)
  assert.equal(burn([story(undefined, 'turnmesh/pull/8')], history).undatedDone, 0)
  assert.equal(burn([story(undefined, 'turnmesh#7')], [...history, history[0]]).undatedDone, 1)
  const s = story(url('one/turnmesh', 8))
  assert.equal(burn([s], [...history, history[2]]).undatedDone, 0)
  assert.equal(burn([s], [...history, pr('one/turnmesh', 8, '2026-12-01')]).undatedDone, 1)
  s.execution.completedAt = '2026-11-29T00:00:00.000Z'
  assert.deepEqual(burn([s], []).burnup.sample, [{ at: s.execution.completedAt, done: 1 }])
  assert.equal(storyPrKey({ evidence: 'PR #8' }), 'turnmesh#8')
})

// Closed subset of the Remote roadmap at f40397f. Public GitHub merge times in UTC.
test('C3: all twelve Remote deliveries are dated without consulting a live cache', () => {
  const repo = 'crbazevedo/turnmesh-remote'
  const prs = [
    [10, '2026-12-25T22:53:15Z'], [16, '2026-12-31T08:37:58Z'],
    [19, '2026-12-31T11:33:10Z'], [20, '2026-12-31T11:38:05Z'],
    [23, '2026-12-31T13:43:43Z'], [24, '2026-12-31T13:50:48Z'],
    [27, '2026-12-31T20:40:27Z'], [28, '2026-12-31T20:48:04Z'],
    [31, '2027-01-01T02:02:30Z'], [33, '2027-01-01T02:15:51Z'],
    [36, '2027-01-01T09:40:51Z'], [37, '2027-01-01T09:47:37Z']
  ].map(([n, t]) => pr(repo, n, t))
  const report = burn([10, 20, 24, 28, 33, 37, 16, 19, 23, 27, 31, 36].map(n => story(url(repo, n))), prs)
  assert.equal(report.undatedDone, 0)
  assert.deepEqual(report.burnup.sample, prs.map((p, i) => ({ at: new Date(p.mergedAt).toISOString(), done: i + 1 })))
})

test('C1: equivalent references identify one PR even in Markdown', () => {
  const prs = [pr('one/turnmesh', 8)]
  for (const evidence of ['[PR #8](https://github.com/one/turnmesh/pull/8)', 'PR #8 merged in one/turnmesh#8', 'turnmesh#8 and one/turnmesh#8.']) {
    assert.equal(burn([story(undefined, evidence)], prs).undatedDone, 0, evidence)
    assert.equal(storyPrKey({ evidence }), 'turnmesh#8')
  }
  const link = '[PR #8](https://github.com/one/widget/pull/8)'
  assert.equal(burn([story(undefined, link)], [pr('one/widget', 8)]).undatedDone, 0)
  assert.equal(burn([story(undefined, link)], prs).undatedDone, 1)
})

test('C2: reject numeric prefixes of malformed references', () => {
  for (const token of ['8.5', '8#9', '8/2', '8x', '8-9', '8.abc']) {
    const s = story(undefined, 'one/turnmesh#' + token)
    assert.equal(burn([s], [pr('one/turnmesh', 8)]).undatedDone, 1, token)
  }
})

test('C2: a Markdown caption cannot substitute for a contradictory or invalid destination', () => {
  const prs = [pr('one/turnmesh', 8), pr('two/widget', 8)]
  for (const evidence of [
    '[PR #8](https://github.com/two/widget/pulls/82)',
    '[PR #8](https://github.com/two/widget/issues/21)',
    '[PR #8](https://github.com/one/turnmesh/pull/2)',
    '[PR #8](https://other.invalid/)',
    '[one/turnmesh#8](https://github.com/two/widget/pull/8)',
    '[turnmesh#8](https://github.com/two/widget/pull/8)'
  ]) {
    assert.equal(burn([story(undefined, evidence)], prs).undatedDone, 1, evidence)
  }
})

test('C2: URL labels and multiline destinations stay bound to one reference', () => {
  const prs = [pr('one/turnmesh', 8), pr('two/widget', 8)]
  const one = url('one/turnmesh', 8)
  for (const [caption, dest] of [[one, url('two/widget', 8)], [one, url('one/turnmesh', 9)],
    ['PR #8', '\nhttps://github.com/two/widget/issues/21'], [one, 'https://example.org'],
    ['release ' + one, url('two/widget', 8)]]) {
    const evidence = '[' + caption + '](' + dest + ')'
    assert.equal(burn([story(undefined, evidence)], prs).undatedDone, 1, evidence)
    assert.equal(storyPrKey({ evidence }), null)
  }
  for (const label of ['one/turnmesh#8.5', 'PR #8x', 'PR #8#9', 'two/widget/pull/8x']) {
    const evidence = '[' + label + '](' + one + ')'
    assert.equal(burn([story(undefined, evidence)], prs).undatedDone, 1, evidence)
  }
  const indirect = '[PR #8][1]\n[1]: https://github.com/two/widget/issues/21'
  assert.equal(burn([story(undefined, indirect)], prs).undatedDone, 1)
  assert.equal(burn([story(undefined, '[' + one + '](' + one + ')')], prs).undatedDone, 0)
})
