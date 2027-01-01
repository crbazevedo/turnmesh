# The panel

A local page that shows the work as it happens: who coordinates, what each tool is doing, the roadmap, the outer loops and the measured numbers.

```bash
node src/cli.mjs panel --sample
```

Run it from the TurnMesh clone. It opens an invented project, labeled **Sample data**, at `http://127.0.0.1:8770/`. For your own work, pass a state folder. From your project, with the clone next to it, `node ../turnmesh/src/cli.mjs coordinate .turnmesh <action>` writes to that folder. Here it is `.turnmesh`; change it to yours:

```bash
node ../turnmesh/src/cli.mjs panel .turnmesh --roadmap roadmap.json
```

Add `--rituals <folder>` if your project keeps retros and plannings.

The normal panel can update `settings.json` when you choose a usage mode. The isolated observer disables this write. Both listen on loopback. Keep operational data outside Git. A project using `.turnmesh/` needs its own ignore rule.

## Files it reads

Task changes can update the event log, `pointers.json` and the projected `snapshot.json`. A claim changes `last-availability.json`. With a matching `TM_LEASE`, even `coordinate <state-dir> status` can refresh the heartbeat in `coordinator-alive.json`. For read-only presence checks use the [trusted host procedure](specs/remote-reconciliation.md). Missing observations remain unknown.

| File in the state folder | What it gives |
|---|---|
| `events.jsonl`, `pointers.json` | Tasks, their history and the outer loops |
| `last-availability.json` | Who coordinates, and each tool: `available`, `until`, `capacity`, `start` |
| `last-handoff.json` | The progress of a coordinator handoff |
| `settings.json` | The usage mode |
| `quota-samples.jsonl` | Quota readings: `{"harness","window","usedPct","at"}`, `at` in milliseconds. After 15 minutes a reading is no longer shown as current |
| `gh-history.json` | Pull requests and CI, from `node ../turnmesh/src/cli.mjs gh-history .turnmesh/gh-history.json owner/name`, run in your project |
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

```sh
node src/cli.mjs panel ./publisher --observer ./telemetry \
  --project product --run trial1 --from codex --to claude
```

The launcher's independent records must identify both directories, project,
unique run and ordered public harness names. Never derive them from the file.
Use a new run per transfer. Labels start with a letter or digit and may include
dots, underscores and hyphens, at most 96 ASCII characters. Never pass credentials.
The equivalent host call is `createReader({ dir, observer: { dir: source, project,
run, from, to } })` or `createPanel` with the same options. An explicit project
list in the roadmap must contain that project exactly once.

The host authenticates the sessions, keeps the latest observation outside Core
and refreshes it only on fresh evidence. Use the same millisecond clock as
the panel. For example, in a disposable rehearsal with verified inputs:

```js
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from './src/atomic.mjs'

const publisher = realpathSync('./publisher'), source = realpathSync('./telemetry')
writeJsonAtomic(join(source, 'observation.json'), {
  project: 'product', run: 'trial1', from: 'codex', to: 'claude',
  publisher, source, at: Date.now(), watcher: 'watching',
  handoff: { phase: 'verify', status: 'running', rehearsal: true }
})
```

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
