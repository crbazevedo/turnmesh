import { previewImpact } from '../src/access-impact.mjs'

const at = hour => Date.UTC(2027, 0, 8, hour)
const binding = { participant: 'writer', role: 'writer', provider: 'local-example',
  workspace: 'home', account: 'personal', plan: 'monthly', pool: 'solo', grant: 'edit',
  resource: 'weekly-brief', operation: 'edit', direction: 'invoke' }
const draft = { kind: 'task', caseId: 'friday', id: 'finish-brief', owner: 'Ada',
  checkpoint: 'outline-ready', nextCheck: at(12), due: at(16), parent: null,
  effect: 'none', receipt: null, binding }
const pending = { ...draft, kind: 'delegation', parent: draft.id, id: 'deliver-update',
  owner: 'Ben', checkpoint: 'waiting-on-receipt', effect: 'uncertain', receipt: 'op-27',
  binding: { ...binding, operation: 'publish', grant: 'publish' } }
const warning = { kind: 'entitlement', workspace: 'home', account: 'personal',
  provider: 'local-example', key: 'monthly', source: 'example', verified: true,
  channel: 'billing', type: 'warning', sequence: 1, observedAt: at(8), expiresAt: at(18) }
const loss = { ...warning, channel: 'access', type: 'loss', observedAt: at(9) }
const restored = { ...loss, type: 'restored', sequence: 2, observedAt: at(10) }
const preview = (change, previous) =>
  previewImpact({ now: change.observedAt, previous, change, work: [draft, pending] })

console.log(JSON.stringify([
  preview(warning, []),
  preview(loss, [warning]),
  preview(restored, [warning, loss])
], null, 2))
