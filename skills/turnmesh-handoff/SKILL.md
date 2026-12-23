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

## Handoff Procedure
1. **Verify current state via CLI:**
   - `node src/cli.mjs replay events.jsonl`
   - `node src/cli.mjs run-eval events.jsonl`
2. **Respect disabled/conserved harnesses:** never dispatch to any harness with `enabled: false` (e.g. `codex` when conserving credits).
3. **Check open anomalies first:** for any `falhou` or stale active task, run `node src/cli.mjs rca "<symptom>"` before re-dispatching.
4. **Emit handoff event:** append `{ "type": "coordinator_handoff", "from": "<old>", "to": "<new>", "reason": "<why>" }` to `events.jsonl`.
5. **Resume only inside guardrails:** keep `publish_without_approval: false` and `atomic_state_writes: true`.
