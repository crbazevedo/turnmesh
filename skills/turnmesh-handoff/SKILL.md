---
name: turnmesh-handoff
description: Transfers multi-harness coordination cleanly to any available harness session (Claude, Antigravity, Grok, Gemini, Codex) when the active coordinator becomes unavailable, preserving full state from events.jsonl, snapshot.json, the approved project workflow, and kb/failure-modes.json.
---

# TurnMesh Coordinator Handoff

Use this skill whenever the current coordinator session hits a quota limit, goes offline, or needs to pass control to another harness.

## Records to check
1. `events.jsonl` — complete append-only execution history.
2. `snapshot.json` — latest projected state (`tasks`, `availability`, `stats`, `limits`).
3. The approved workflow supplies the harness registry, enabled flags, capacities and limits. `workflow.example.yaml` is a sample. Check the installed configuration separately.
4. `kb/failure-modes.json` — known failure modes and remediations.

**Authority boundary.** Older adapters reused a visible ticket as a lease credential (#234). Treat historical records as sensitive and retire old grants offline. Keep both automatic paths on isolated fixtures. Deliver every credential through a protected private channel to the authenticated holder. Never copy a credential into a brief, message, log or model context. If a move loses its reply, check actual ownership and the recorded revision before any retry, rollback or claim.

## Automated Handoff (isolated drills)
`src/handoff.mjs` holds the vendor-neutral logic; the host supplies quota probes and session launchers.
1. **Forecast:** `forecastOutage` works on measured quota samples only. Missing or stale readings are `measured: false` and never trigger a handoff.
2. **Pick:** `rankSuccessors` prefers the most measured headroom and excludes disabled, unavailable or nearly spent harnesses. If nobody qualifies, tell the user early.
3. **Move:** `runHandoff` runs prepare, start, verify, switch, drain. The successor must repeat the current facts (`verifyAck`) before the switch; any earlier failure leaves the old coordinator in charge.
4. **Fence:** after a verified switch, `assertLease` rejects a stale credential. Stop old watchers and ticks, then verify that they stopped. The acknowledgement does not grant authority.
5. **Tell the user:** give the successor's session id and how to open it. `turnmesh handoff-status events.jsonl` shows progress.

## Verified local switch (TMR-235)

Use the [verified protocol](../../docs/specs/verified-switch.md) with the serialized private host (#237). Supply `deps.authority` without the legacy flag. Authenticate the session and bind its ACK to one fresh opening. The host delivers both forward and return credentials privately.
- On refusal, prepare a fresh offer. On uncertainty or pending delivery, stop and inspect the current grant before recovery. Never compensate based on a missing response.
- Return only a confirmed failed or timed-out trial under fresh authority. Preserve newer grants and work. A successful cycle must identify the installed grant. Stop only the retired session and grant pair. Check the result before reporting completion.

## Unverified compatibility drill (TM-187)

The [private delivery contract](../../docs/specs/private-credentials.md) requires `legacyUnverified: true`. The host authenticates the opened session. Its protected `stageToken(sessionId, secret)` port must confirm staging with literal true before the swap. Reject other results, including timeouts. Each forward or return grant uses a fresh credential. Staging alone grants no authority.

`autoHandoffSteps` plugs into `runHandoff`; every side effect (open session, send message, read reply, read and move lease, adopt token, stop old ticks, clock) is injected, so tests use fakes.
1. **Open:** the current coordinator opens the session with `buildBrief` and records its id; the panel shows each step.
2. **Check:** `assessSession` needs the state repeated correctly, the new session's own tick registered, and that tick fired by itself.
3. **Nudge:** drift or stall sends a message naming what is missing. After `maxNudges` the handoff fails and the old coordinator stays in charge.
4. **Trial:** the lease moves, but only counts once the new coordinator completes a cycle that reports `ok: true` (`assessCycle`); otherwise it moves back under a fresh token, which the old coordinator adopts. `adoptToken` must save the token and keep delivering it while the lease holds it. `moveLease` must be compare-and-swap, so a late handoff cannot take the role from someone else.
5. **Drain:** only then the old ticks and watchers stop, and the user is told which session to open (`userNotice`), even if stopping failed.
6. **Return:** if the new coordinator runs out of quota, `guardReturn` says whether to give the role back to the previous holder. The host must run it outside the exhausted session.
`turnmesh handoff-assess '<json>'` runs the checks by hand.

## Dedicated publisher recovery (offline only)

Follow the [cold restart procedure](../../docs/continuity-pilot.md) for a private publisher batch. Keep the normal tick and watcher below off that directory even after activation.
Stop business writes on pending delivery or custody. Resume the recorded session privately. Only a verified lost publisher outside session authority qualifies for custody.
Preserve the original ordered checkpoint across every loss. Require a fresh ACK on reissue, independent destination evidence before confirmation and separate stop evidence before release.

## Takeover Checklist (TM-221)
Do this every time you start, resume or take over coordination, once the role is yours.

**Reconcile the handoff cut.** An ACK identifies the received state. Verify the current lease independently. The watcher’s `openTasks` includes running work, any held attempt slot (including earlier epochs) and any accepted attempt without a publication receipt. The `active` list covers running work only. Inspect the attempt history by task and epoch, then recheck the destination and its receipts before deciding what is still owed. A timeout leaves the effect unknown. Preserve the original operation ID. Do not send again without definitive evidence of absence and no pending effect. Release a reservation only with trusted proof of cessation or isolation. Exit code 3 ends all coordinator effects immediately.

**Before a claim** verify the project and current vacancy on its trusted host. Missing availability can look like `coordinator: null`, `fenced: false`. Malformed data can also stop the check. Status alone cannot establish vacancy. A matching token can refresh the heartbeat even on status. Some ordinary writes can proceed in an unfenced folder. An identified start still requires a lease. Ask the user to confirm that you are the only one coordinating and wait for the answer. Until then stay read-only: no claim, tick, `add`, `start`, `close` or dispatch. Once confirmed, run `turnmesh coordinate <state-dir> claim <tool>`. It prints `{"coordinator":"<tool>","token":"..."}` once: pass that token as `TM_LEASE` on later commands, and never write it into a file you commit. A refused claim (exit code 3) means the role is held: stop. No command releases the role or shows the token again. Do not invent a token or edit `last-availability.json` by hand.

For an isolated publisher, use the [dedicated observer and recovery rules](../../docs/panel.md#isolated-publisher-mode). Keep generic watcher, discovery and telemetry writes out of the publisher log. The schedule and watcher below concern ordinary coordination only.

1. **Schedule:** create the recurring tick of this tool if it is not running. Each tick runs one coordination cycle. One cycle, for example:
   1. `turnmesh heartbeat <state-dir>` (lease token in `TM_LEASE`). Exit code 3: another session holds the role, stop. Exit code 1 with `nobody holds the coordinator role` means the claim above is still missing.
   2. `turnmesh coordinate <state-dir> status`, to see the active tasks.
   3. `turnmesh loop-policy '<json>'` with the current state (such as `activeTasks`, `readyTasks`, `maxActive`). It only answers with an `action`.
   4. Carry out that action, recording task changes with `turnmesh coordinate` (`start`, `close`, `block`). For each dispatch run `start` first and launch only if it succeeds. Never run two cycles at once: skip a tick while the previous one is still running.

   Suggested interval (a suggestion, not a rule of the code): every 5 minutes. `loop-health` calls a late loop `offline` after 10 minutes without a sign of life, and `handoff-watch` looks for 20 minutes of silence by default. Before a long task, run `heartbeat` with `--busy <minutes>`.
2. **Watcher:** schedule `turnmesh handoff-watch <state-dir>` outside the coordinator session, so it still runs when that session stops. For example, as a cron line, every 5 minutes (also a suggestion):
   `*/5 * * * * /path/to/node /path/to/turnmesh/src/cli.mjs handoff-watch /path/to/state >> /path/to/watch.log 2>&1`
   It does not move the lease. When it starts a takeover it prints a `brief` for the successor, so someone has to read that output.
3. **Check:** run `turnmesh loop-health <events.jsonl> '<json>'`, for example:
   `'{"aliveAt":"2026-01-01T12:00:00Z","ready":2,"active":1,"eligibleSince":{"job_shop":"2026-01-01T11:50:00Z"}}'`
   - `aliveAt`: ISO time the tick last ran, or `null` if never seen. `null`, or a time over 10 minutes old, turns `late` and `overdue` into `offline`. **Omitting it is not the same:** no loop then shows as `offline`.
   - `ready`, `active`: task counts now (numbers), or `null` or omitted when unknown.
   - `eligibleSince`: object from loop id (`job_shop`, `proactive_horizon`, `bug_hunt`, `self_improve`) to the ISO time since when that loop could run; `null` is the same as omitted. Without its entry, the job shop and discovery loops do not show as `overdue`.
4. **Report:** in the result you give the user, name every loop that is `offline` or `overdue`, and any step above that failed. `no_record` is not healthy either.

A host with automated handoff calls `runTakeover` (`src/loop-health.mjs`) instead of `runHandoff`, injecting `startSchedule`, `startWatcher` and `readLoops`. The result then has `loops`, and the problems are in `warnings`.

## Manual Handoff (after an outage)
1. **Verify current state via CLI:**
   - `node src/cli.mjs replay events.jsonl`
   - `node src/cli.mjs run-eval events.jsonl`
2. **Respect disabled/conserved harnesses:** never dispatch to any harness with `enabled: false` (e.g. `codex` when conserving credits).
3. **Check open anomalies first:** for any `falhou` or stale active task, run `node src/cli.mjs rca "<symptom>"` before re-dispatching.
   **Inherited task whose tool is not available:** check first whether it is still running or already did the work (its session or log, its branch and changed files). Done: verify it and `coordinate <state-dir> close <id> "<evidence>"`. Confirmed stopped and not done: `coordinate <state-dir> ready <id> [tool]`, then `start <id> <tool>` once. Cannot tell: leave it and ask the user. `ready` changes the record only and stops no process, so never dispatch a second time blindly.
4. **Verify the transfer.** Check the authoritative grant and the recorded handoff. Never write an event by hand. A `coordinator_handoff` record cannot move the lease. `handoff-status` covers automated handoffs only.
5. **Resume only inside guardrails:** keep `publish_without_approval: false` and `atomic_state_writes: true`.
6. **Turn the loops back on:** run the takeover checklist above.
