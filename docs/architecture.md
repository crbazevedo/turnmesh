# Architecture

TurnMesh is a set of commands over files. It decides what should happen next and records what happened. AI tools do the work, and nothing runs in the background.

```mermaid
flowchart TD
  OL["Outer loops<br/>what is due"] --> WF["Workflows<br/>which step comes next"]
  WF --> CP["Control plane<br/>which task, where, whether it may start"]
  CP --> SK["Skills<br/>how an agent does a step"]
  CP --> CLI["CLIs<br/>harness processes, one worktree each"]
  SK --> CLI
  CLI --> LOG["Event log<br/>what happened"]
  LOG --> CP
  HG["Human gates<br/>what needs a person"] -.-> SK
```

Solid arrows are information passed from one part to the next. The dotted one is a convention: agents are told to ask, and no code stops them.

## Terms

| Term | What it is here | Where |
|---|---|---|
| **Control plane** | Functions that decide and start no AI tool: which task may start, on which harness, and whether its result may land | `src/loop-policy.mjs`, `src/dispatch-policy.mjs`, `src/contract.mjs`, `src/land-gate.mjs` |
| **Workflows** | YAML files listing steps, the edges between them and retry limits. `loop-fsm` gives the next step, and your agent runs it | `workflows/`, `src/loop-fsm.mjs` |
| **Skills** | Markdown instructions an agent follows for one kind of step | `skills/` |
| **CLIs** | The `turnmesh` command, and the harness command lines it can start. `run` is the command that starts harnesses | `src/cli.mjs`, `src/run.mjs` |
| **Event log** | An append-only `events.jsonl`. Replaying it rebuilds the state of every task | `src/events.mjs` |
| **Human gates** | Decisions left to a person: releases, spending, credentials, deleting user data, legal and policy. `shouldEscalateToHuman` names them; skills ask for them | `src/expert.mjs`, `skills/turnmesh/SKILL.md` |
| **Outer loops** | Recurring kinds of work around the tasks: execution, finding work, planning, improvement, reporting, reflection and bug hunts. Definitions only: a schedule is yours to provide | `workflows/outer-loops.yaml`, `src/outer-loops.mjs` |

A **harness** is an AI coding tool, such as Claude Code. The **inner loop** is one harness working on one task.

## What happens when you use `run`

1. `run tasks.json` reads the tasks, checks them and prints the plan. Nothing starts.
2. With `--yes`, each task gets its own git worktree from your last commit, and its harness starts there. Tasks that depend on others wait.
3. When a harness ends, TurnMesh runs the task's `check` and compares changed files with the ones it may change.
4. Each start and result is appended to the event log. The changes stay in the worktree until you merge them.

## What it does not do

- It has no scheduler or service. A loop is due only when something asks.
- It does not read quotas. Usage is `unmeasured` unless you pass readings in.
- It does not enforce human gates or limit a harness beyond the permissions its command gives it.
- It includes no dashboard.

Every claim in the README is listed with its source in [`claims.md`](claims.md). Keeping decisions and notes in Markdown is optional and separate from all of this.
