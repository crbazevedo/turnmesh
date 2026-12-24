---
name: turnmesh-proactive
description: Runs the discovery loops (bug hunt, horizon research, self-improvement) that keep the TurnMesh queue full. Use when loop-policy returns run_discovery, or whenever fewer than two tasks are ready.
---

# TurnMesh Proactive Discovery

An empty queue is a fault. When `loop-policy` returns `run_discovery`, run the loop and project it names now. "Nothing to do" is never a valid answer to it.

## Loops
- **`bug_hunt`:** use the product as its user would and read code nobody has read lately. Reproduce each defect before filing it.
- **`proactive_horizon`:** compare the project with its north star and with what others offer. Propose something a user would notice, not only repairs.
- **`self_improve`:** read recent retros, review outcomes and the event log. Find what cost time or was missed, and change the process, a check or a skill.

## Procedure
1. When the answer names a `routine`, do that one, stop at its `maxMinutes`, and prove its `done`. Gather evidence first: real runs, code, logs, user requests, or outside sources with links.
2. With `widen: true`, the last runs found nothing. Look somewhere new: another project, an outside source, or a bigger goal.
3. Weigh two or more options, including doing nothing. Keep the best one to three, by value against effort.
4. Break each into stories no larger than one pull request, each with a contract (`doneCriteria`, `writeScope`, `size`), and add them to `roadmap.json`.
5. Record the run: `turnmesh discovery-record <state-dir> '{"loop":"bug_hunt","project":"turnmesh","routine":"<id>","looked":["..."],"filed":["TM-1"]}'`. If nothing was worth filing, leave `filed` empty and say why in `nothingBecause`.
6. Start the top story in the same turn.

## What still needs the user
Filing and building stories needs no approval. Releases, publishing, spending, restricted credits (`codex`) and changes that would delay a critical delivery do (see `turnmesh-roadmap-replan`). While one waits, work on something else.
