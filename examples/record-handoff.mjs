// Films one handoff in an invented project. The steps are faked: no coordinator changes.
// Usage: node examples/record-handoff.mjs [video-folder]
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../src/atomic.mjs'
import { HANDOFF_PHASES, panelRecorder, projectHandoff, runHandoff } from '../src/handoff.mjs'
import { createPanel, writeSample } from '../src/panel.mjs'

const state = mkdtempSync(join(tmpdir(), 'turnmesh-record-'))
const videos = process.argv[2] || mkdtempSync(join(tmpdir(), 'turnmesh-video-'))
writeSample(state)
const server = createPanel({ dir: state, sample: true, roadmapFile: join(state, 'roadmap.json'), ritualsDir: join(state, 'rituals') })
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// The panel draws the handoff it finds in last-handoff.json, so write it on every event.
const events = []
const emit = (e) => {
  events.push({ at: new Date().toISOString(), ...e })
  writeJsonAtomic(join(state, 'last-handoff.json'), projectHandoff(events))
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 2500))
const steps = Object.fromEntries(HANDOFF_PHASES.map((phase) => [phase, async () => { await pause(); return phase === 'start' ? { sessionId: 'sample-session' } : {} }]))

try {
  const record = panelRecorder({ url: `http://127.0.0.1:${server.address().port}/`, dir: videos })
  const { status, video } = await runHandoff({ id: 'HO-sample', from: 'claude', to: 'antigravity', reason: 'sample', emit, steps, record })
  console.log(`Handoff ${status}. ${video.path ? `Video: ${video.path}` : `No video: ${video.reason}`}`)
} finally {
  server.closeAllConnections()
  server.close()
  rmSync(state, { recursive: true, force: true })
}
