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

## Manual Handoff (after an outage)
1. **Verify current state via CLI:**
   - `node src/cli.mjs replay events.jsonl`
   - `node src/cli.mjs run-eval events.jsonl`
2. **Respect disabled/conserved harnesses:** never dispatch to any harness with `enabled: false` (e.g. `codex` when conserving credits).
3. **Check open anomalies first:** for any `falhou` or stale active task, run `node src/cli.mjs rca "<symptom>"` before re-dispatching.
4. **Emit handoff event:** append `{ "type": "coordinator_handoff", "from": "<old>", "to": "<new>", "reason": "<why>" }` to `events.jsonl`. `handoff-status` shows automated handoffs only.
5. **Resume only inside guardrails:** keep `publish_without_approval: false` and `atomic_state_writes: true`.
