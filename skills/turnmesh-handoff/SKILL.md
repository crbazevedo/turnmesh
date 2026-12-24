---
name: turnmesh-handoff
description: Transfers multi-harness coordination cleanly to any available harness session (Claude, Antigravity, Grok, Gemini, Codex) when the active coordinator becomes unavailable, preserving full state from events.jsonl, snapshot.json, workflow.yaml, and kb/failure-modes.json.
---

# TurnMesh Coordinator Handoff

Use this skill whenever the current coordinator session hits a quota limit, goes offline, or needs to pass control to another harness.

## Source of Truth (Zero Vendor Lock-In)
1. `events.jsonl` — complete append-only execution history.
2. `snapshot.json` — latest projected state (`tasks`, `availability`, `stats`, `limits`).
3. `workflow.yaml` — harness registry, enabled flags (e.g. `codex.enabled: false` to conserve credits), capacities, and guardrails.
4. `kb/failure-modes.json` — known failure modes and remediations.

## Automated Handoff (preferred, before the outage)
`src/handoff.mjs` holds the vendor-neutral logic; the host supplies quota probes and session launchers.
1. **Forecast:** `forecastOutage` works on measured quota samples only. Missing or stale readings are `measured: false` and never trigger a handoff.
2. **Pick:** `rankSuccessors` prefers the most measured headroom and excludes disabled, unavailable or nearly spent harnesses. If nobody qualifies, tell the user early.
3. **Move:** `runHandoff` runs prepare, start, verify, switch, drain. The successor must repeat the current facts (`verifyAck`) before the switch; any earlier failure leaves the old coordinator in charge.
4. **Fence:** after the switch, `assertLease` refuses state changes from a session without the handoff id. Old watchers and ticks stop.
5. **Tell the user:** give the successor's session id and how to open it. `turnmesh handoff-status events.jsonl` shows progress.

## Self-driving Handoff (TM-187)
`autoHandoffSteps` plugs into `runHandoff`; every side effect (open session, send message, read reply, read and move lease, adopt token, stop old ticks, clock) is injected, so tests use fakes.
1. **Open:** the current coordinator opens the session with `buildBrief` and records its id; the panel shows each step.
2. **Check:** `assessSession` needs the state repeated correctly, the new session's own tick registered, and that tick fired by itself.
3. **Nudge:** drift or stall sends a message naming what is missing. After `maxNudges` the handoff fails and the old coordinator stays in charge.
4. **Trial:** the lease moves, but only counts once the new coordinator completes a cycle that reports `ok: true` (`assessCycle`); otherwise it moves back under a fresh token, which the old coordinator adopts. `adoptToken` must save the token and keep delivering it while the lease holds it. `moveLease` must be compare-and-swap, so a late handoff cannot take the role from someone else.
5. **Drain:** only then the old ticks and watchers stop, and the user is told which session to open (`userNotice`), even if stopping failed.
6. **Return:** if the new coordinator runs out of quota, `guardReturn` says whether to give the role back to the previous holder. The host must run it outside the exhausted session.
`turnmesh handoff-assess '<json>'` runs the checks by hand.
## Takeover Checklist (TM-221)
Do this every time you start, resume or take over coordination, once the role is yours.

**If nobody holds the role** (`coordinate <state-dir> status` shows `coordinator: null`, `fenced: false`): no CLI command claims it. Only a host with automated handoff sets it (its `moveLease`). Without a lease, `coordinate add`, `start`, `close` and the other changes work with no token, from any session, so ask the user to confirm that you are the only one coordinating and wait for the answer. Until then stay read-only: no tick, no `add`, `start`, `close` or dispatch. `heartbeat` fails with `nobody holds the coordinator role`, and `handoff-watch` reports `status: "unknown"` and starts no takeover. Do not invent a token or edit `last-availability.json` by hand. Once confirmed, do the other steps and tell the user that the role is unassigned and nothing watches it.

1. **Schedule:** create the recurring tick of this tool if it is not running. Each tick runs one coordination cycle. One cycle, for example:
   1. `turnmesh heartbeat <state-dir>` (lease token in `TM_LEASE`). Exit code 3: another session holds the role, stop. Exit code 1 with `nobody holds the coordinator role` is expected in an unassigned folder that the user confirmed.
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
4. **Emit handoff event:** append `{ "type": "coordinator_handoff", "from": "<old>", "to": "<new>", "reason": "<why>" }` to `events.jsonl`. This is a record only: it does not move the lease, and `coordinate status` does not change. `handoff-status` shows automated handoffs only.
5. **Resume only inside guardrails:** keep `publish_without_approval: false` and `atomic_state_writes: true`.
6. **Turn the loops back on:** run the takeover checklist above.
