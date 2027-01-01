# Architecture

A task stops midway. The next reader needs its starting commit, the changes it left and the checks that ran. TurnMesh commands plan work and record events in local files. AI tools do the work. The local panel runs while you keep it open. Recurring work needs an external schedule.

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
2. With `--yes`, each attempt starts in a Git worktree. Independent tasks start at the committed base. Dependent tasks wait for their prerequisites and start from the combined changes.
3. After a successful tool exit, TurnMesh checks the file boundary and runs the check command when supplied. It measures the changes before the check so the check’s own output stays separate.
4. Each start and result is appended to the event log. Use the result to locate preserved changes. Review and integrate them separately.

## Where records live

A standalone run and a managed project have separate histories. Keep operational records private. Never use one log to overwrite another.

<figure>

| Activity | Location | How to interpret it |
|---|---|---|
| Standalone `run --yes` | A dated directory in `<project>-turnmesh` beside the project | The CLI prints the log path. Inspect retained folders for untracked files and compare any branches with the starting commit. The run does not claim a managed lease. |
| Managed coordination | A private state folder outside every checkout | The event history, task projection, availability and heartbeat serve different purposes. A missing record cannot establish a vacancy. |
| Ordinary panel | The supplied state folder, plus optional public roadmap and rituals | A mode selection can write settings. A standalone event log alone cannot establish a managed task's acceptance. |
| Isolated observation | A publisher folder and a disjoint telemetry source | Only the host writes `observation.json` in the source. The observer reads it. A fresh reading describes the rehearsal or transfer and grants no authority. |

<figcaption>Choose the record for the question. See the <a href="panel.md">panel examples</a> for host inputs and the <a href="specs/remote-reconciliation.md">presence procedure</a> before coordination.</figcaption>
</figure>

The [managed work protocol](#managed-work-protocol-v1), [case lifecycle](#accountable-cases-v1) and [program decisions](#program-decisions-v1) below describe the design target. Use current commands and verified permissions for actual work.

## What it does not do

- It installs no background scheduling service. A loop is due only when something asks.
- It does not read quotas. Usage is `unmeasured` unless you pass readings in.
- It does not enforce human gates or limit a harness beyond the permissions its command gives it.
- The [local panel](panel.md) serves local records on loopback. It grants no remote access. [TurnMesh Remote](https://github.com/crbazevedo/turnmesh-remote) is an optional project with offline experiments. Core runs independently.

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

## Accountable cases v1

**Design target for managed work.** The [case lifecycle](specs/TMR-241.md) extends the [managed work protocol](#managed-work-protocol-v1). Current task status, standalone use, CLI, grants and SDLC gates stay unchanged. No case service or timer runs today.

A case tracks one promised outcome across tools, attempts and interruptions. A person should be able to delegate once and return to a verified result or a specific decision. A successful process, a merged PR or a completed task can supply evidence. Only verification against the current intent and authorized closure can discharge the promise.

### From a proposal to a commitment

Any eligible tool may surface an idea with its source and expected benefit. Match it against existing decisions, issues and stories before admitting new work. Reuse a matching commitment. Record a reason and revisit condition for a deferral. Reference material stays advisory. An accepted decision governs only its stated scope and revision. Link each implementation obligation to a roadmap story or show it as unresolved.

The roadmap records planned work. A case links that work to the original request, versioned acceptance criteria, policy and evidence for each criterion. Tasks describe how to deliver it. Attempts identify individual executions. Derive the view from records already captured by the tools. Avoid a second tracker or a form for each handoff.

On first entry, show the goal, applicable decisions, current plan, open cases, reservations and next permitted actions. On return, compare the project's last confirmed event cursor and repository revision with current evidence, including new issues and PRs. If a cursor is missing or stale, rebuild the view. A ready story with a merged PR needs reconciliation before redispatch. Missing live evidence leaves availability and authority unknown.

### Who owes the next check

| Role | Duty |
| --- | --- |
| Originator | Record the intended result, constraints and source. |
| Accountable owner | Stay answerable for the whole case, check delegated work and resolve missed commitments. |
| Executor | Accept bounded terms, show progress, return evidence or flag an impediment. |
| Verifier | Check the result against the current criteria and candidate under the required independence rules. |
| Coordinator | Enforce grants, priority, admission, conflict limits and recovery policy. |

Each open case has one accountable owner. Delegating execution leaves that owner responsible. An executor may offer a smaller subcase under the same rules. The child has its own owner and checkpoint. The parent retains the obligation to follow up. Reject cycles, scope expansion and double counting of shared capacity. Transfer ownership only with recorded successor acceptance and a single atomic change of holder.

For example, A asks B to build a test oracle. B delegates fixtures to C. B checks C's delivery and A checks B's result. If C falls silent, B owes the next action. If B disappears too, the supervisor surfaces both obligations to A and arranges authorized succession. A successful fixture run alone cannot close the case.

Record the case ID, parent, cycle, accountable holder, executor, verifier, plan revision and attempt alongside evidence references. Keep the next check, deadline and fallback even when there is no executor. A new session can reconstruct these obligations without chat or optional memory. Never store a lease secret with a case.

### Initiative and recovery

Tools may request eligible work without a human relay. A deterministic policy can admit routine requests within a current grant. Protect P0 work and its prerequisites first. A task claim, an assignment and a coordinator lease have different scopes. Reserve one attempt atomically against the latest case revision, overlapping work and shared resource limits. Keep review, follow-up and recovery capacity in reserve. If M cannot fit, counteroffer a valid S slice or wait. A percentage alone cannot establish fit. Unknown authority restricts the affected action to inspection. Irreversible effects require a current human decision covering that effect.

Persist the expected evidence, next action, deadline and fallback with every open obligation, including external waits. An unanswered offer expires without releasing its owner. A heartbeat alone cannot move the progress deadline. On a missed check, inspect artifacts and pending effects before reassignment. Fence stale attempts, preserve their evidence and hold resources until uncertain effects or stops are reconciled.

A supervisor independent of the participating sessions checks overdue obligations and owner loss. If the whole delegation chain disappears, the supervisor must surface the orphan and seek an eligible successor. Until transfer commits, retain the last owner of record and suspend disputed effects. An external watchdog checks that the supervisor itself runs. With all providers unavailable, retain obligations and verify a wake-up. If no observer can run, surface assisted recovery at the next reachable entry. Bound retries and escalate unresolved waits. Never infer progress from a timer.

A verifier can return work for repair. Preserve the original requirement and record authorized revisions with their reasons. Never weaken a criterion to match the output. Recheck the whole outcome and child obligations before closure. Changed intent, policy, candidate or child evidence invalidates affected acceptance. Preserve earlier cycles and reopen under current authority. Record cancellation, rejection at intake and replacement separately from success.

## Program decisions v1

This design extends [managed work](#managed-work-protocol-v1) and [accountable cases](#accountable-cases-v1). The [workflow](../workflows/program.yaml) orders a pass. The [program skill](../skills/turnmesh-program/SKILL.md) gives every participant a comparison method. The [spec](specs/TMR-252.md) tracks the remaining runtime obligations. The cascade planner validates structure only.

### One planning object

Use the approved target roadmap at one revision. Resolve the project by repository and ID. Its program owns goals, proof conditions and links. Every story belongs to a milestone in a workstream. Follow the existing story dependencies, criteria, issue evidence and refinement paths. A goal's milestones include their member stories. Direct story links express additional contributions. Neither membership nor contribution certifies success. The goal graph can share a child. Require all children for all, one for any, and current evidence for the parent's own proof.

Intake numbers resolve in that project's repository and identify proposals only. Review new or unmatched inputs through intake, including P0 alerts, before committing work. Never promote an issue or infer a dependency from a mention. Preserve IDs and links through edits. Backlog, issue summaries, worker briefs and memory are derived or explanatory. None may rewrite intent.

A participant needs one revision-bound view. Join planning references to observed case, grant generation, operation, attempt, candidate, checks and resource evidence by identity. Keep the operational facts with their existing authorities. Never commit the live view. A missing source stays unknown. A conflict suspends the affected action. Rebuild stale views without copying ownership or losing due obligations.

### Deciding and delivering

Bootstrap binds the target. Goals define success. Changes reconcile the evidence. Next filters permitted actions. Plan compares feasible routes. Verify checks the recommendation before any existing admission decision. Repeat on return to check the actual outcome. An independent verifier checks the current proof where required. Neither plan verification nor a favorable review authorizes merge.

The deterministic boundary protects P0, prerequisites, eligibility, reservations and current grants. A harness can propose a different feasible path and explain the trade-off. Bind the chosen goal, alternative, trigger to reconsider, owner and follow-up to the case plan. A worker gets a short brief and an expandable link to the same graph. Preserve the accepted plan until an authorized change. Recheck the relevant evidence before effects.

TMR-251 covers bootstrap decisions. TMR-253 owes the shared projection, TMR-254 the broader comparison and TMR-255 the managed receipt checks. A workflow file alone cannot ensure a host invokes it. Standalone run remains separate.
