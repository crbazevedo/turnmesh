import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { writeJsonAtomic } from './atomic.mjs'

const run = promisify(execFile)

// GraphQL with commits.totalCount: `gh pr list --json commits` expands every commit
// author and exceeds GitHub's node limit at around 100 pull requests.
const PRS_QUERY = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, first: 100, after: $endCursor) {
      nodes { number title createdAt mergedAt additions deletions commits { totalCount } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

/** Read-only pull request and CI history. Rejects if any repo fails, so callers keep their last good copy. */
export async function fetchGhHistory({ repos, ghBin = 'gh', runLimit = 100, exec = run }) {
  const gh = async (args) => JSON.parse((await exec(ghBin, args, { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 })).stdout)
  const parts = await Promise.all(repos.map(async (repo) => {
    const [owner, name] = repo.split('/')
    const [pages, runs] = await Promise.all([
      gh(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${PRS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`]),
      gh(['run', 'list', '-R', repo, '--workflow', 'CI', '--limit', String(runLimit), '--json', 'conclusion,createdAt,updatedAt,workflowName,event'])
    ])
    const prs = pages.flatMap((p) => p.data.repository.pullRequests.nodes)
    return {
      prs: prs.map((p) => ({ ...p, repo, commits: p.commits.totalCount })),
      runs: runs.map((r) => ({ ...r, repo }))
    }
  }))
  return { fetchedAt: new Date().toISOString(), prs: parts.flatMap((p) => p.prs), runs: parts.flatMap((p) => p.runs) }
}

/** Refreshes `file`. The write comes last, so a failed fetch leaves the previous copy as it was. */
export async function saveGhHistory(file, { repos, ...options }) {
  if (!repos?.length) throw new Error('name at least one repository as owner/name')
  const bad = repos.filter((r) => !/^\w[\w.-]*\/[\w.-]+$/.test(r))
  if (bad.length) throw new Error(`not an owner/name repository: ${bad.join(', ')}`)
  const history = await fetchGhHistory({ repos: [...new Map(repos.map((r) => [r.toLowerCase(), r])).values()], ...options })
  writeJsonAtomic(file, history)
  return { file, fetchedAt: history.fetchedAt, prs: history.prs.length, runs: history.runs.length }
}
