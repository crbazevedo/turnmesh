# The panel

You return after an interruption and need to know which tasks have evidence. The panel shows the records you supply. Start from the Core clone with sample data before opening any private folder.

<figure>

```bash
node src/cli.mjs panel --sample
```

<figcaption>Expect “Sample data. Panel at http://127.0.0.1:8770/ (Ctrl+C stops it)”. Open that address in a local browser.</figcaption>
</figure>

## Open an existing project

Use a trusted host. Keep private operational records **outside every checkout**, including the target project. Use an approved absolute path for each role. The CLI does not enforce this storage policy. Ignore rules alone cannot isolate reports from project tools.

The following POSIX examples start at the Core root. The host supplies `STATE_DIR`, the existing private folder for this project, with `events.jsonl` or `pointers.json`. It also supplies `PROJECT_DIR`, the matching checkout with a public roadmap. Check both paths and the project binding first. Missing or unexpected records warrant investigation. Never create an empty history to force startup.

<figure>

```sh
node src/cli.mjs panel "${STATE_DIR:?}" --roadmap "${PROJECT_DIR:?}/roadmap.json"
```

<figcaption>Expect “Panel at http://127.0.0.1:8770/ (Ctrl+C stops it)”. A missing variable stops the shell command. Use --port 8771 if the default port is occupied.</figcaption>
</figure>

Add `--rituals "${PROJECT_DIR:?}/rituals"` for the project's public planning records. The normal panel can update `settings.json` when you choose a usage mode. The isolated observer disables this write. Both listen on loopback. For storage roles and standalone runs see [Where records live](architecture.md#where-records-live).

## Files it reads

Task changes can update the event log, `pointers.json` and the projected `snapshot.json`. A claim changes `last-availability.json`. With a matching `TM_LEASE`, even `coordinate <state-dir> status` can refresh the heartbeat in `coordinator-alive.json`. For read-only presence checks use the [trusted host procedure](specs/remote-reconciliation.md). Missing observations remain unknown.

| File in the state folder | What it gives |
|---|---|
| `events.jsonl`, `pointers.json` | Tasks, their history and the outer loops |
| `last-availability.json` | Who coordinates, and each tool: `available`, `until`, `capacity`, `start` |
| `last-handoff.json` | The progress of a coordinator handoff |
| `settings.json` | The usage mode |
| `quota-samples.jsonl` | Quota readings: `{"harness","window","usedPct","at"}`, `at` in milliseconds. After 15 minutes a reading is no longer shown as current |
| `gh-history.json` | Optional pull request and CI cache. With permission and an authenticated GitHub CLI, `node src/cli.mjs gh-history "${STATE_DIR:?}/gh-history.json" owner/name` queries GitHub and writes here. Substitute the approved repository. |
| `backlog-samples.jsonl` | How full the ready queue was: `{"at","ready":{"project":2}}` |
| `decisions.jsonl` | Panel decision records and reported costs. This file is separate from the default `decide` log. |

## Reading decision totals

One request can leave two lines. The reader counts a native `decision_answered` once per ID. A `decision_reserved` without a valid answer stays pending. Replays with the same display fields count once. Different displayed answers under one ID put the whole ID in the conflict count and exclude it from totals. A fallback can appear without a reservation. Its respondent is separate from the asker, which can be unknown.

The panel also reads older untyped records, including failed questions and explicit rule comparisons. It shows up to six recent records in reverse file order. It omits inputs, probabilities, raw errors and extra fields. Question names, answers and project labels are visible. Keep them free of sensitive data.

Today follows the panel host's calendar. The subtotal adds known prices, including zero. Unknown costs are listed separately. This is a local estimate. The [decision command](decisions.md) accounts for reservations and its daily limit separately. Its default log is `~/.turnmesh/decisions/events.jsonl`. The panel never follows that path automatically. Never direct decision writes into an isolated publisher.

## Isolated publisher mode

When a publication is pending, watcher events in its log can invalidate the
original checkpoint. Use a trusted host and two private, disjoint local folders.
Never run a discovery loop, handoff recorder or generic telemetry writer in
the publisher folder. Keep the original manifest separately.

The following example assumes an existing isolated publication folder
(`PUBLISHER_DIR`) and a separate observation source (`OBSERVER_DIR`).
Export both approved absolute paths on the host. Neither directory may
contain the other. Keep ordinary state and the project checkout separate.
Use the sample labels below only in a disposable rehearsal.

<figure>

```sh
node src/cli.mjs panel "${PUBLISHER_DIR:?}" --observer "${OBSERVER_DIR:?}" \
  --project product --run trial1 --from codex --to claude
```

<figcaption>The panel reads the publisher and the observation source. A conflicting binding stops startup. Missing telemetry leaves the current handoff unknown.</figcaption>
</figure>

The launcher's independent records must identify both directories, project,
unique run and ordered public harness names. Never derive them from the file.
Use a new run per transfer. Labels start with a letter or digit and may include
dots, underscores and hyphens, at most 96 ASCII characters. Never pass credentials.
The equivalent host call is `createReader({ dir, observer: { dir: source, project,
run, from, to } })` or `createPanel` with the same options. An explicit project
list in the roadmap must contain that project exactly once.

The host authenticates the sessions, keeps the latest observation outside Core
and refreshes it only on fresh evidence. Use the same millisecond clock as
the panel. For this disposable rehearsal only, supply fresh test directories
and verify their binding independently. From the Core root, pass the module
below to `node --input-type=module` on standard input. It writes synthetic
telemetry. Never run this writer against operational folders.

<figure>

```js
import { realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { bindObserver } from './src/panel-observer.mjs'
import { writeJsonAtomic } from './src/atomic.mjs'

const { PUBLISHER_DIR, OBSERVER_DIR } = process.env
if (![PUBLISHER_DIR, OBSERVER_DIR].every(p => p && isAbsolute(p))) throw Error('Expected two absolute paths')
const publisher = realpathSync(PUBLISHER_DIR), source = realpathSync(OBSERVER_DIR)
const labels = { project: 'product', run: 'trial1', from: 'codex', to: 'claude' }
bindObserver(publisher, { dir: source, ...labels }, Date.now)
writeJsonAtomic(join(source, 'observation.json'), {
  ...labels, publisher, source, at: Date.now(), watcher: 'watching',
  handoff: { phase: 'verify', status: 'running', rehearsal: true }
})
```

<figcaption>Expect no console output and one observation.json in the source. The panel can report a fresh rehearsal for up to ten seconds.</figcaption>
</figure>

- Write the exact fields shown with writeJsonAtomic or compact JSON.stringify.
  Limit the file to 16 KiB and one regular file without links. Do not include
  free text, session IDs, grants, commands or private event payloads.
- Set watcher to watching, silent or unknown. Set handoff to null when absent.
  Report the current phase (prepare, start, verify, switch or drain), with prior
  phases complete. Use running, waiting, concluded (drain only) or failed.
  Only failed requires an extra outcome field, one of refused, returned,
  delivery_pending, return_pending, uncertain or superseded.
- Advance at for each update. The state, SSE and stats expose observer.status.
  Only fresh carries watcher and at. Missing, stale, mismatch and invalid
  observations clear the route and never restore a legacy handoff. Future
  timestamps and ages over ten seconds are stale. A running reader rejects
  time regression and conflicting readings at one instant. A restarted host
  must verify the latest snapshot independently before reuse.
- The host owns file isolation, truthful phase reporting, clocks and freshness.
  Use cooperative writers and stable directories. There is no cross-file
  transaction. Handoff history cannot confer authority or prove liveness.
  Only an authenticated, activated session can use the managed writer.
  Verify the [host protocol](continuity-pilot.md) separately before a pilot.

The observer never appends to Pulse or alters task evidence. Settings changes
are disabled. Without these flags the original single-folder panel still reads
last-handoff.json and accepts mode changes. That mode cannot bind a second source.

Keep roadmap and ritual inputs outside the telemetry folder. Use roadmap.json
and rituals/ in the publisher or separate public inputs. A conflicting role or
multiply linked input stops the read, including new aliases after startup.

## Loop deadlines

On the state API and event stream, read the loop state before its deadline.
A loop in `holding` reports its waiting reason and `dueAt: null`, even if
it ran before. Its last run remains visible. A null value alone cannot
distinguish a hold from a disabled loop or a missing observation.

Once eligible, a loop with a known run uses the later of its normal
deadline and the last hold observed by this reader. A restart forgets
in-memory observations. Reading a frame never proves a dispatch or a
completed cycle. See the [panel contract](specs/TMR-337.md).
