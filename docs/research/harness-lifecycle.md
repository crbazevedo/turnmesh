# Harness cancellation and orphan risk — TMR-191

Baseline fcbf318dafece23c08e26e11c2d5b8c188642e8d. See [spec](../specs/TMR-191.md) and [executable probes](https://github.com/crbazevedo/turnmesh/blob/eb21c8a5643803557ce68482f97c30e2b6d4f757/test/harness-lifecycle.test.mjs). This report distinguishes code inspection from experimental hypotheses; the exact-head CI receipt and diagnostic output on the draft PR determine which hypotheses are observed. No provider was contacted.

## Source-grounded characterization

| Boundary | Current behavior visible in source | What it cannot establish |
| --- | --- | --- |
| [Synchronous CLI](../../src/adapters.mjs) | spawnSync returns exit status or timeout/error. | Descendant or external execution cessation. |
| Asynchronous CLI, same group | startCliAdapter spawns detached leader; stop sends SIGKILL to negative PID and swallows errors. On leader exit it sends the signal again and settles done. | Successful delivery, all descendants exiting, or absence of work outside group. |
| Asynchronous CLI, escaped worker | No enumeration or acknowledgement of another process group. | Cessation even if leader exit is observed; orphan may still write. |
| [HTTP bridge](../../src/antigravity.mjs) | POST has taskId, prompt and folder; response status is decoded. stop, timeout and connection error settle locally and destroy the request. | Bridge accepted cancellation or ended work; no cancellation message/ack or attempt epoch. |
| [Runner timeout](../../src/runner.mjs) | Races answer against timer; on NO_ANSWER marks failed, blocks via triage, keeps worktree and logs a later answer as task_late_result. | Underlying executor stopped; late event is not an acceptance fence. |
| [Adapter timeout via runTasks](../../src/run.mjs) | Adapter returns failed result before runner's longer deadline; ordinary failure path calls releaseWorktree, not the runner's explicit keep:true timeout path. | Clean worktree is unused; dirty worktree is safely reserved. |
| [Worktree release](../../src/worktree.mjs) | Git checks and non-forced remove preserve recognized changes, not future writers. | Quiescence, durable reservation, or isolation from a stale writer. |
| [Scheduler](../../src/scheduler.mjs) | Counts active task statuses, not unconfirmed execution. Failure/triage makes capacity eligible again. | Physical concurrency stays within configured capacity. |

## Discriminating probes

The test file uses independent release gates, not timing guesses about whether work finished. CLI process state is sampled with ps; a zombie is treated as non-executing, not as evidence of reaping. Same-group normal exit and explicit stop are compared with an escaped descendant that writes after the leader settles. The direct HTTP service accepts a request before stop/loss/timeout, then deliberately writes and attempts a response only after the client's promise settles. The normal reply is the positive control. In both bridge integration variants, capacity one is configured, and the second task observes whether the first worker has finished and whether its folder exists. For an initially clean folder the hypothesis is ENOENT on a late write; for a dirty folder it is a successful late write. The latter is not a durable reservation guarantee.

The runner probe uses a deferred synthetic executor with a real temporary Git worktree. It verifies the distinction from adapter timeout: folder retained, capacity freed, late observation not accepted. Two calls to resolve the same promise test the existing single-settlement boundary only, not two independently delivered messages or a durable deduplication protocol. HTTP late response attempts likewise do not simulate a provider callback API. TMR-207 must test independent stale-attempt result and publication races.

## Proposed resource release rule

| Evidence | Execution | Capacity | Files |
| --- | --- | --- | --- |
| Request/timeout/lost reply/failed result alone | Unconfirmed | Hold | Quarantine, retain |
| Leader exited; descendants or external work unknown | Unconfirmed beyond leader | Hold relevant pool | Retain |
| Trusted terminal evidence for all relevant execution and writers | Confirmed stopped | Release accounted slot | Release reservation; preserve recoverable artifacts |
| Explicit proven containment, not cessation | Still unconfirmed | Old pool remains charged unless separately reclaimed | May release only resources proven inaccessible to stale writers |
| Late or duplicate result alone | No change | No change | No new authority; preserve provenance |

Capacity and files are independent reservations. An independent pool may make progress while the old pool remains charged; this is not permission to overbook one pool. Keep the unknown across restart. An isolated attempt folder alone does not constrain a privileged process from writing elsewhere. The proposed rule is conservative; it may reduce utilization when acknowledgements are absent. No arbitrary retry, kill or elapsed-time threshold is prescribed.

## Limitations and disposition

Scope is characterization, not enforcement. No real provider, credentials, paid quota, process supervisor, persistent attempt ID, distributed cancellation protocol, or runtime change. Linux Node 22 CI is the targeted platform; macOS/Windows and external services are not established by it. The OS may retain a zombie until reaped; the probes do not establish arbitrary process-tree containment or PID identity. No power-loss, daemon restart or privileged filesystem attack is tested. Local exact checkout and live doctor/triage/slots/quotas/conflicts are unavailable in this remote session. Test results must be recorded with the actual commit and CI run; unrun checks are not passes.

Follow-on dependencies already exist: #207 for attempt fencing and resource quarantine enforcement boundaries, #192 for the supervisor. Preserve P1 and the canonical contract; do not change their status or scope here. Reconciliation and independent review remain mandatory before any authorized landing.

## Initial experimental receipt

[CI run 51868966016, verify job 160361248993](https://github.com/crbazevedo/turnmesh/actions/runs/51868966016/job/160361248993) tested the initial draft 7d6cfffa79ff4b7014b2bcb78e7cc66cfe4c095a merged with the pinned base (synthetic checkout 4e79162). Linux, Node 22. All 11 new probes (TAP 293–303) and all 581 tests passed; no skips or failures. The diagnostics confirmed the predicted CLI normal/stop containment and escaped worker late write, HTTP stop/loss/timeout late writes, second dispatch before first cessation, clean folder removed (ENOENT) versus dirty folder retained (write succeeded), and runner retained worktree with two attempted resolutions, one late event and zero accepted late completions. The exact-head land gate accepted scope/size but refused landing because no review outcome exists.

Self-review also reproduced a fixture failure-path hazard in an isolated Node 22 probe: a test timeout does not unwind an unresolved await to close a listening server. Bound the HTTP acceptance wait using the existing polling deadline; this changes the test only. See the subsequent exact-head CI receipt for the corrected fixture. No runtime result was changed by this adjustment.
