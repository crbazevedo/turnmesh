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

## Managed work protocol v1

**Design target.** This section defines the product direction. Current commands, permission requirements and standalone behavior remain unchanged.

TurnMesh is a meta-harness. The user delegates a goal and limits. The control plane coordinates eligible tools, tracks progress and preserves the ability to finish or recover. An eligible replacement should be able to determine the same allowed next action from recorded evidence, without a conversation transcript.

### One transferable unit of work

A project and milestone supply the goal. Each story carries its acceptance criteria, dependencies and permitted scope. At a checkpoint the coordinator should derive a compact view of the approved contract and policy revisions, logical operation, current attempt, role, base and candidate, artifacts, evidence, blockers and next permitted step or wake-up. Include the event cursor and source references. Keep credentials out. The proposed [task handoff](https://github.com/crbazevedo/turnmesh/issues/210) and [read-only project view](https://github.com/crbazevedo/turnmesh/issues/231) should use the same evidence.

The roadmap records the intended work. Validated operational records describe local progress. The repository supplies candidate and review evidence. The current grant determines authority. Resolve discrepancies before acting on the disputed information. Keep unrelated eligible work moving. Optional [memory](memory.md) and chat can explain choices. They cannot confer permission.

### Policy and profiles

A project should select a default once. These examples show how the protocol could support different working styles. They introduce no configuration keys.

| Profile | Typical treatment | Handoff point |
| --- | --- | --- |
| Explore | Reversible isolated work with a small budget | Local artifact and evidence. Reassess before publishing. |
| Deliver | Bounded change, verified checkpoint and project checks | Candidate ready for the project's required review. |
| Spec-first | Versioned specification, tests first, independent review and integration checks | Exact candidate, receipts and outstanding decisions. |

Obligations accumulate across the project, approved contract and profile. Allowed effects are limited by all applicable rules, current grants and actual capabilities. A story plan may add guidance. It cannot drop a required gate. Missing mandatory policy or unknown authority restricts the affected action to inspection. Check freshness again before effects. A policy change never retroactively grants approval.

### Roles, resources and continuity

Author, reviewer and coordinator are roles. Adapters describe capabilities, limitations, effective provider and available ways to resume. A subagent inherits a bounded scope and consumes capacity from the same pool. Changing tools never transfers authority on its own.

Optimize accepted work within budget and reserve enough shared capacity for completion, independent review and recovery. Account for common quota windows across sessions. When resources run out, retain progress and verify the next external wake-up. If none exists, report assisted resumption. A scheduled tick alone cannot prove progress.

Preserve intent before an effect. Reconcile an uncertain effect before retrying. Reject stale attempts at managed acceptance, retain their artifacts and keep uncertain resources reserved. For irreversible effects, honor the existing human decision. A coordinator transfer requires proof of a single current holder and a working successor cycle. Confirm that the previous holder can no longer write.

An authorized review should be routed automatically to an eligible fresh session without a person forwarding each request. Check all authors, the effective provider when required, the authorized publishing actor, current candidate and applicable repository rules separately. A technical review and a formal GitHub approval are separate evidence. A comment cannot satisfy an approval requirement. Check merge authority separately.

Measure active human time and routine interventions per accepted delivery, including setup. Track recovery, cost and quality alongside throughput. Routine routing and evidence collection should require no human relay within the approved scope.
