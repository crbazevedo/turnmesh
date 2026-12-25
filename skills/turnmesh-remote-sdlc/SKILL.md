---
name: turnmesh-remote-sdlc
description: Spec-first remote delivery when the repository is accessible but the live TurnMesh state and harnesses are not. Track bounded work, prepare executable tests, use draft PRs, and reconcile before landing.
---

# Remote SDLC

A worker can reach GitHub but cannot see the live Mesh. Keep that work visible and isolated. This skill supplements the [master protocol](../turnmesh/SKILL.md); it does not grant coordination authority or relax its rules.

The [workflow](../../workflows/remote-sdlc.yaml) declares dependencies. The existing planner validates its graph; a session must still check the receipts and run the steps. A label or a successful plan is not an executed gate.

```bash
node src/cli.mjs cascade-plan workflows/remote-sdlc.yaml
node src/cli.mjs roadmap validate roadmap.json
node src/cli.mjs roadmap export-md roadmap.json > /tmp/turnmesh-backlog.md
cmp BACKLOG.md /tmp/turnmesh-backlog.md
node --test
```

## 1. Start or resume — preflight checklist

- [ ] Read AGENTS.md, the master skill, roadmap and recent relevant changes. Record the current main SHA, issue, PR, branch SHA, and open conflicts.
- [ ] Run doctor, check triage, slots and quotas where possible. Otherwise record each unavailable check, not a guessed result.
- [ ] Confirm scope and publication authority. Do not claim the lease or represent the remote session as the live coordinator. Do not edit pointers.json or copy private operational data into GitHub.
- [ ] Search existing issues, stories and active PRs. If live work is invisible, mark that conflict risk unknown. Limit remote work in progress to one implementation story and keep it draft-only.
- [ ] Open or update the issue before editing. Reserve new remote IDs as TMR plus the GitHub issue number. Use existing IDs when a story already exists. Do not renumber or silently reprioritize other stories.

## 2. Refine and specify — Definition of Ready

- [ ] State the user outcome, evidence of the gap, assumptions, non-goals and affected interfaces. Apply intake, decomposition and roadmap replan where available; do not guess delivery dates or capacity.
- [ ] Split into S/M slices. One story, one PR, one bounded write scope. Use the existing contract: criterion IDs, writeScope, file/line budget and real dependencies. Check admission with the existing contract code.
- [ ] Commit a versioned spec under docs/specs/<story-id>.md (or an existing spec path). Include behavior, invariants, compatibility, failure modes, rollback, and an acceptance-test matrix linking each criterion to named cases.
- [ ] Write executable tests before changing behavior. For a bug, reproduce the failure on the base where possible; for a characterization, record the baseline. Distinguish an unrun test from a failing or passing test.
- [ ] Record spec/test commit, exact test paths, baseline result or why unavailable, dependencies and scope in the issue/PR. Keep unrefined stories in backlog. A draft can contain spec and tests before admission; it is not live admission.
- [ ] Start implementation only when the contract is complete, dependencies are satisfied, tests are written, and the branch has been checked for conflicts. If a required fact is missing, hold the step rather than claiming it passed.

## 3. Implement — one story at a time

- [ ] Base a dedicated branch on a recorded main SHA; use non-forced updates and re-read its head before each write. Never push to main.
- [ ] Open a draft PR whose title ends with the exact story ID in parentheses. Link the issue and spec, baseline, tests, scope, rollback and blockers.
- [ ] Keep the test/spec commit before behavior changes. Make the smallest change that satisfies the contract. Preserve existing interfaces unless the spec explicitly changes them.
- [ ] Use disposable fixtures and fake harnesses; no live-provider claims, credentials, or paid resource use without approval. GitHub CI is a test environment, not a production coordinator.
- [ ] Validate the roadmap; regenerate BACKLOG.md using the CLI. If the CLI is inaccessible, a reproduced projection must first match the unchanged base byte for byte, then CI must verify the new projection with the repository renderer. Commit both files together. Never treat the derived file as an independent queue.

## 4. Verify and review — Definition of Done

- [ ] Inspect the CI run for the exact head, including failures and logs. Run regression, integration, secret scan and readiness checks via CI if the local environment is unavailable. Record what actually ran, on which platform, and what remains unmeasured.
- [ ] Compare the complete diff to the contract and test matrix. Record self-review as self-review, not independent review. Fix confirmed findings and rerun checks on the new head.
- [ ] Obtain independent review from a session that did not author the change. Record the actual reviewed SHA and review outcome with the existing outcome schema. No invented receipt, no self-approval.
- [ ] Restore access to the live coordinator, reconcile scope/IDs and check for competing live tasks before landing. A missing lease, review, CI result or reconciliation receipt blocks landing.
- [ ] Run the existing land gate; check that the head and base have not changed since verification. With owner authorization, squash merge only after all gates pass. Keep the PR in draft until then; no direct main write or bypass.
- [ ] After merge, verify the resulting main SHA, issue closure, roadmap status, generated backlog, and live task receipt. Only mark a story done with evidence. If reconciliation fails, report it explicitly and stop.

## 5. Round receipt and next refinement

Record on the issue or PR: base/head, story, spec/test links, CI run and result, review result, scope changes, confirmed findings, blockers, next action and evidence level (planned, written, tested with stand-ins, or tested with real harnesses). On every new turn, resume from the GitHub receipts, not from chat memory. Run a brief RCA after a failed gate; refine the next small story without expanding the active scope.

Remote status is a proposal until reconciled. Keep private state, live quotas, and unresolved external work out of the public repository.
