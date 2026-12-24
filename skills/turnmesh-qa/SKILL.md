---
name: turnmesh-qa
description: Runs QA and usability tests in staging (Playwright-first, because it is deterministic and cheaper than CUA), with scenarios, acceptance criteria, evidence collection and automatic filing of GitHub issues and TurnMesh bug cards.
---

# TurnMesh QA & Usability (`turnmesh-qa`)

**Default policy:** prefer **Playwright** for UI/usability tests in staging (cheaper, reproducible, with traces/screenshots). Future multi-harness CUA support (Antigravity, Cursor, Claude, Codex, OpenAI Skydive) is tracked in issue #45.

## Protocol (5 steps)

1. **Check the staging environment:** confirm the local/staging URL (`http://127.0.0.1:8770/`, replay harness or target app), synthetic data and isolation from production.
2. **Define scenarios & acceptance criteria:** each scenario describes *precondition → steps → expected result → pass/fail metric*.
3. **Run via Playwright (or a CLI test runner)**, collecting evidence (screenshot, console errors, trace, HTTP status).
4. **Failed? Record the bug as *first-class*:**
   - Use `createBugReport()` (`src/intake.mjs`) with `severity` (`sev0`–`sev3`), `reproSteps`, `expected`, `actual` and `evidence`.
   - Open a GitHub Issue with `gh issue create --label bug` and add the `kind: "bug"` story to `roadmap.json`.
   - If `sev0`/`sev1`, escalate immediately in wave `W0` using `assessRoadmapImpact()`.
5. **Passed? Update `story.execution`** with verifiable evidence and close the card.
