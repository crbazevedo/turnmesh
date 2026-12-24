# TurnMesh

[![CI](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml/badge.svg)](https://github.com/crbazevedo/turnmesh/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-106452)](https://crbazevedo.github.io/turnmesh/)

A CLI-first multi-harness AI agent orchestrator with replayable state and zero runtime dependencies.

## Why

Parallel coding, research, and review agents can lose track under context compaction, opaque quotas, and silent drift. TurnMesh keeps coordination explicit:

- **Replayable event log:** `run` and `coordinate` append task changes to `events.jsonl`, and `replay` rebuilds the state from it. Planning commands such as `dispatch-plan` write nothing.
- **Declared control flow:** `workflows/outer-loops.yaml` lists each loop's steps, and `loop-fsm` says which comes next. It runs no step; your agent does.
- **What to do next:** `loop-policy` answers from the state you pass as JSON. With `harnesses` in it, it can name a task for each free slot and say why a harness stays idle; with `discovery` (from `src/discovery.mjs`), it can ask for a bug hunt, research or self-improvement run. It starts nothing. `utilization` measures from the log how full the slots were.

## Demo

```bash
$ node src/cli.mjs cascade-plan
# Validates workflows/proactive-cascade.yaml (9 ordered stages, zero external deps).
$ node src/cli.mjs dispatch-plan '[{"id":"c1","kind":"code","effort":"M"},{"id":"r1","kind":"review","effort":"S","authorHarness":"antigravity"}]'
# Plans only, from a built-in list: penalizes load, prefers another reviewer than a named author, keeps L off Grok (promo).
```

## Quickstart

Requires **Node.js >= 20** (with `npm`) and `git`. `doctor` also reports `gh` and `python3`, which these steps do not need.

```bash
git clone https://github.com/crbazevedo/turnmesh.git && cd turnmesh
node src/cli.mjs doctor
npm run demo
npm test
```

Run your own tasks, several at once. Put this in `tasks.json` (it needs Claude Code installed and signed in):

```json
{ "tools": { "claude": {} }, "tasks": [{ "id": "docs", "prompt": "Document the public functions" }] }
```

Or let `node <turnmesh>/src/cli.mjs init` look for `claude`, `grok`, `codex` and `gemini`; it writes a starter `tasks.json` only when it finds `claude`. Then, inside your project, `node <turnmesh>/src/cli.mjs run tasks.json` shows the plan and `--yes` starts it. Each task gets its own git worktree from your last commit, and the result says where its changes are. Claude Code's command is built in; other tools need `bin` and `args` with `{prompt}`. A tool runs on your account, with the permissions its command gives it.

A task may also name a `check`, such as `["npm", "test"]`, and the `files` it may change, such as `["src/", "README.md"]` (a final `/` means a whole folder). The check runs in the task's own folder once the tool ends well. A task that fails its check or changes other files is reported as failed, with its work kept; one without them is reported as not checked. Files git ignores are not looked at.

A task with `"dependsOn": ["docs"]` waits for the tasks it names and starts from their work, committed on their own `turnmesh/` branches and combined. It is not started if one of them fails or does not pass its check, or if their work does not merge cleanly; the result says which. Files git ignores, and files a check makes, are not passed on.

If your project keeps a `roadmap.json`, a task can be just `{ "story": "<id>" }`, plus an optional `check` and `notes`. Its prompt and `files` come from the story's contract in your last commit. A story that is done, incomplete, too large, or waiting on one that is neither done nor in the file, is refused with the reason, and nothing starts.

## Overall Architecture

```text
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Declarative Control Plane  (workflows/*.yaml, zero-dep loader)     │
  │  edges · retries (maxVisits) · gate labels · fail-closed steps      │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Dispatch & Matchmaking  (dispatch-policy · archetypes · story-plan)│
  │  project weights · promo guard · review preference · expert match   │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Agentic Leaves  (skills + CLI across enabled harnesses)            │
  └──────────────────────────────┬──────────────────────────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  State Files  (events.jsonl · pointers.json · roadmap.json)         │
  │  ─► replay · analytics · self-reflect (no dashboard in this repo)   │
  └─────────────────────────────────────────────────────────────────────┘
```

## The Seven Outer-Loops

These are definitions, not services: nothing here runs them on a timer. The intervals below are from `workflows/outer-loops.yaml`. The `loop` command says which are due using a preset instead (default `balanced`, slower), and leaves out `self_reflection`. The [site](https://crbazevedo.github.io/turnmesh/#outer-loops) has a table of the loops.

```text
  [1] job_shop         10s   preflight -> derive -> plan -> orbits -> execute -> CI -> merge
  [2] proactive_horizon 15m* idle check -> research -> intake
  [3] planning_rituals  1h   due? -> retro / refinement -> validate roadmap & backlog
  [4] self_improve      4h   metrics -> propose upgrade -> PR (human gate label)
  [5] reporting        30m   snapshot (stats/health) -> digest & human comms
  [6] self_reflection   5m   structural audit + semantic RCA (intent vs events) -> bug cards
  [7] bug_hunt          1h*  pick area -> hunt -> reproduce -> file stories
  * sooner when fewer than two tasks are ready
```

## Harness Support

| Harness | Role | Telemetry |
|---|---|---|
| Antigravity | Code, UI, review, cross-project meta | `unmeasured` |
| Claude CLI | Deep review, architecture specs, complex code | `unmeasured` |
| Grok CLI | Code & independent review (marked as promo credit) | `unmeasured` |
| Gemini | Research, evals (non-code) | `unmeasured` |
| Muse | Personal offload (email, calendar, comms) | `unmeasured` |
| Codex | Off by default (`enabled: false`) | `unmeasured` |

These are roles in the dispatch planner; `run` has a built-in command for Claude Code only. No quota reader ships here: usage is measured only from samples or `headroomPct` that you pass in.

## Status & Limits

- **Runs without you:** the CI workflow on GitHub (tests, roadmap and ritual checks, README check, secret scan, readiness, and a land gate on pull requests). Nothing is scheduled.
- **Human gates:** public releases, spending, credentials, user-data deletion, and legal/policy decisions. This is a convention for agents, not a lock: a tool started by `run` is limited only by its own permissions.
- **Maturity and limits:** active pre-1.0 (`package.json`), pure Node.js ESM; no dashboard, scheduler or quota reader is included. UI steps in `qa run` need Playwright installed; computer-use testing is not implemented.

## Rituals & Stats

- In a clone, run these as `node src/cli.mjs <command>`.
- `rituals due` says whether a retro or planning is due; `--write` records a due planning. Retros need judgement: draft with `rituals new-retro`, then `rituals add <file>`.
- `analytics` reports flow, quality and forecasts with sample sizes, and `measured: false` when data is thin.
- `handoff-status <events.jsonl>` needs a log; it shows the latest automated coordinator handoff. `handoff-assess '<json>'` judges a new session's reply against the handoff checklist, or with `movedAt` its trial cycle; the self-driving handoff (`autoHandoffSteps`) moves the role only after one good cycle; `guardReturn` says when to hand it back if the new holder runs out of quota.
- `loop-metrics <events.jsonl>` needs a log; it reports outer and inner time, backlog fill, and run/stop stretches.

## Docs & Links

- **GitHub Pages (guides, architecture, outer-loops):** [crbazevedo.github.io/turnmesh](https://crbazevedo.github.io/turnmesh/)
- **README Standard:** [`docs/readme-standard.md`](docs/readme-standard.md) (CI checks length, ticket ids and test counts) · **Claims and sources:** [`docs/claims.md`](docs/claims.md)
- **Changelog:** [`CHANGELOG.md`](CHANGELOG.md) · **Retrospectives:** [`RETROS.md`](RETROS.md) · **License:** MIT
