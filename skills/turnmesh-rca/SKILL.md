---
name: turnmesh-rca
description: Archetype-specialized, self-aware Root Cause Analysis workflow for TurnMesh and multi-harness systems. Uses topology awareness, event replay, and an extensible failure-mode KB (kb/failure-modes.json).
---

# TurnMesh RCA (Archetype-Specialized)

## Methodology
1. **Classify the archetype:** `control-plane`, `event-store`, `cli-adapter`, `budget-meter`, `worktree-git`, `agent-session`, or `ui-panel`.
2. **Query known failure modes + topology:**
   - `node src/cli.mjs rca "<symptom>" [--archetype <name>]`
3. **If `kb_match`:** run every listed `checks[]` command and apply `remediation` only after confirming the root cause.
4. **If `first_principles_rca`:**
   - Replay `events.jsonl` up to the last good sequence (`turnmesh replay events.jsonl --at <seq>`).
   - Inspect exact I/O boundaries from `TOPOLOGY` in `src/rca.mjs`.
   - Isolate a minimal reproducible counterexample before editing code.
5. **Persist the learning (Self-Improving KB):**
   - Add any newly discovered failure mode to `kb/failure-modes.json` via `turnmesh kb-add` so future ticks recognize and recover from it automatically.
