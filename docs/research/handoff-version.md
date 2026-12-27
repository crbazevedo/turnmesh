# A successor can take over with an outdated task list

The successor acknowledged tasks A and B. The old coordinator added C before the
lease moved. C became the first task to run. The switch still concluded and
the old session was told to stop. This is a counterexample to freshness at transfer.
The task persisted. The experiment does not demonstrate lost work.

## Reproduce

Base `784d0a85224e86881a377968ad516c26a2998b91`, spec and tests `85a3d6e860fd7d028ea7d8ddbb25e3f0d46f0976`.
Run `node --test test/handoff-version.test.mjs` from the [spec](../specs/TMR-190.md) revision or this draft.
On Linux with Node 24.24.0 all 12 cases passed in each of ten local repetitions.
A pass means the test observed the recorded behavior. The schedules are selected cases,
so the counts say nothing about the frequency of races in operation.

The test uses real runHandoff, autoHandoffSteps and changeTasks. A fake session echoes
the brief, fires its own simulated tick and reports a cycle. The injected moveLease
implements the documented holder-and-token comparison under withStateLock.
It samples the files just before a successful swap. The fixture chooses the ready
task with the lowest priority number, starting with A at P1 and B at P2.
This is an example policy. No real scheduler, provider or live state was used.

## Evidence and invariants (C1, C2)

| Schedule | Observed at the boundary |
| --- | --- |
| Stable | Sequence 2 and start A match. A write under the retired grant fails. The new holder can close A. |
| Append, twice | After verify, add C at P0 before the lease read or after it but before the lock. Both transfers conclude at sequence 3 with start C. |
| Priority | Update B to P0 via add. Events, sequence 2 and open IDs stay fixed. The next action changes to start B. Transfer concludes. |
| Contenders, both orders | Pause one caller just before lock acquisition. The other wins. The loser fails the comparison, leaves the winner in charge and never drains. |
| Rollback | The trial writes C and reports failure. C survives. The old holder adopts a fresh token. Both retired tokens fail to close A. |
| Regrant, two cuts | A second handoff fails its trial and returns authority to the same name. After the first caller reads the lease, rotation defeats its CAS. Before that read, it uses the new token and concludes. |
| Replies | Wrong handoff ID fails verification. A pre-transfer cycle never qualifies and the lease returns. A successful cycle at +6 ms passes a 4 ms trial with 3 ms polling. |
| Worker | A second dispatch starts. The old holder is fenced, but the current holder can close A with the first dispatch's delayed evidence. |

**Authority.** A protected task write must check the current grant in the same critical
section as the mutation. The negative controls compare log, snapshot, pointers and
availability byte for byte after LeaseError. Lock bookkeeping is excluded.
A failed trial may return only its own grant, with a fresh token. It must preserve
the latest tasks and leave a third holder alone. The fixture covers specific
interleavings of cooperative writers. Privileged writes outside this path are out of scope.

**Freshness.** At a forward swap, require both the original grant and the decision state
that the successor acknowledged. To repeat the stricter check, inspect each entry in
`w.swaps` after run resolves. Require `s.sameGrant` and `assert.deepEqual(s.atSwap, s.brief)`
for every entry. This rejects both Append cases, Priority and the successful Regrant
case (4 of 12 tests). Compare structures, since JSON key order can differ.
The fixture reads the persisted facts independently of the reported switch result.

In [handoff.mjs](../../src/handoff.mjs), prepare captures state once. Verify checks
the reply against that copy. Switch reads the lease later and checks the holder name
before asking the adapter to swap. The adapter receives no acknowledged revision.
Even a second read before invoking it leaves the beforeLock cut open.
[changeTasks](../../src/coordinator.mjs) can update task metadata without a new event.
A log sequence alone cannot certify all decision inputs.

**Replies.** assessCycle tests for a qualifying result before checking elapsed time.
A polling overrun can therefore succeed. This is an observed ordering, not a claim
that the trial contract sets a hard deadline. A deadline policy must specify whether
completion or receipt time counts. A timestamp alone cannot identify a worker attempt.

## Smallest compatible change to evaluate (C3)

1. Add an opt-in fenced adapter pair. Prepare under the writer lock, validate log and
   projections and capture the original grant privately. Bind a unique handoff ID to
   that grant, the successor session and an opaque revision of the decision inputs.
   Include the revision in the brief and require its echo. Never expose the lease secret.
2. At switch, compare that saved grant and revision and install the successor in one
   critical section shared by all relevant writers. Recompute a canonical projection
   including sequence, IDs, priority, status, assignment, policy inputs and next action.
   This checks equivalent state. If intervening changes also invalidate the brief,
   persist a monotone revision advanced by every relevant writer, including metadata edits.
3. Refuse missing, unreadable or changed evidence. On a definite mismatch leave the lease
   untouched and start a fresh acknowledgement under a new ID. Do not send this refusal
   through giveBack, which can rotate an untouched lease. On uncertain commit, reconcile
   the recorded transfer ID and fence any delayed swap before retrying. On trial failure
   compare the trial grant, retain current state and refresh the returning coordinator.
4. Keep existing adapters usable as explicitly unverified legacy transfers. A caller
   requiring freshness must refuse legacy or partially upgraded adapters. Test both
   modes, stale acknowledgements, retries and rollback before enabling enforcement.

## What #207 must check separately

A lease identifies the coordinator allowed to write. A logical operation ID deduplicates
a retry. Neither establishes which worker attempt generated a result. In the fixture,
the current holder supplies old evidence to close, which does not require an attempt ID.
This demonstrates a missing distinction at that API, not direct publication by a worker.

Bind each managed dispatch to a durable task ID, logical intent and attempt epoch.
Retry the same attempt with the same identity. Advance the epoch on replacement.
At acceptance atomically check the current coordinator grant, active attempt and terminal
status before changing completion, evidence or managed publication. Make an identical
retry idempotent. Quarantine stale or conflicting output with provenance, retain artifacts
and keep capacity reserved until stop is confirmed. A coordinator change alone must
preserve a valid running attempt. #207 still needs restart and cancellation tests.

No runtime protection ships here. TM-147 remains a separate live rehearsal.
