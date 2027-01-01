# Before the TM-147 pilot

D6 exercises the reviewed D3 reader on Core `80a143fd9da75c774b329abf9e20d2b6e26845b8`.
Run in a clean checkout containing D6, with Node 20+ and Git on Linux or macOS.
The two process cases skip Windows. A skip is missing evidence.

```sh
node --test test/panel-continuity.test.mjs
node --test test/panel*.test.mjs test/authority-integration.test.mjs test/custody-restart.test.mjs
```

## Recorded disposable rehearsal on 2026-12-31

These measurements describe the [original rehearsal](https://github.com/crbazevedo/turnmesh/pull/295) against the revision above. They do not establish current host readiness or a completed live transfer.

The baseline and screen checks ran locally on Linux, Node 24.24.0. Each row is
one independent temporary publisher, host, telemetry directory, worker and Git repo.

| Simulated route | Frames | Sends | Ref effects | Receipts | Releases | Retired CLI writes | Final holds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Codex to Claude | 11 | 1 | 1 | 1 | 1 | 0 | 0 |
| Claude to Codex | 11 | 1 | 1 | 1 | 1 | 0 | 0 |

1. Observe missing authority and explicit vacancy separately. Enroll a private
   session, accept T and pin the ordered batch outside the state directory.
2. A child updates the Git target and the operation marker in one transaction,
   then exits by SIGKILL inside the publication callback. Inspect both reflogs
   and the independent send count. The original checkpoint still reports both debts.
3. The surviving host prepares a fresh offer and exercises failed delivery.
   History reports uncertainty. The installed grant is pending and neither
   session can write. Age the observation by 10,001 ms, then refresh it.
4. Deliver privately to the exact pending grant. Check a successor heartbeat
   and refuse the old session. Task, heartbeat and discovery attempts must each
   exit 3. Compare file contents across refusals allowing only rotation of the
   released lock number. Panel reads must leave even that number unchanged.
5. Reject a foreign marker. Confirm from the actual destination without resending.
   Keep the slot until a separate worker exits and the host observes SIGTERM.
   Require the matching release proof, two new sequence numbers and no open work.

Compare the actual page script with stored evidence at each step. Ten controls
per direction change one expected fact at a time, including dual writers, a
retired holder, stale data, retained history, route disagreement, hidden debts,
duplicate receipt and missing stop. Each must trigger its own assertion.
Writer eligibility is checked at serialized transitions on one cooperative host.
The fixture models a lost reply and uses synthetic watcher observations and
sessions. It cannot establish distributed exclusion or autonomous live recovery.

## Source check and remaining gates

The original TM-147 preflight recognized the #280 source on `af66e61` and
correctly rejected D3. Keep that kit unchanged for historical use. A separate
candidate matched the reviewed source and panel below. A clean disposable
commit adding an unrelated source failed the source comparison. Check the
same trees and all recorded reviews again after the D6 squash.

```sh
git rev-parse HEAD:src HEAD:panel
```

Expected trees in order are `ff1f800b776c1c8887225b82d3762029895c4bb4` and
`5b8c019bb0c36499c77623c85924099c2aec373d`. A match cannot authorize a pilot.

- Verify both actual sessions, private delivery, clock, costs, capacity,
  containment, observer independence and local reconciliation on the trusted
  host. Exercise a real successor tick bound to the grant. A heartbeat alone
  does not establish a completed cycle.
- In a physical browser verify both routes, stale withdrawal, open details,
  reconnect, layout and the foreground/background transition. The fixture
  uses a minimal DOM and replays reader frames, without measuring layout.
- Keep #285 (D4, lanes and filters) and #286 (D5, observed loop activity)
  separate. TM-147 stays blocked pending explicit owner admission and real
  evidence. Never copy operational grants, manifests or private logs into a PR.

See [isolated observations](panel.md#isolated-publisher-mode) and
[publication recovery](continuity-pilot.md). Stop on any disagreement.
