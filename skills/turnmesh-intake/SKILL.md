---
name: turnmesh-intake
description: Pre-discovery and qualification of new initiatives in a session decoupled from the TurnMesh coordinator.
---

# TurnMesh Intake Skill

Runs in a **parallel, decoupled session** from the fast execution coordinator so shaping new ideas never stalls active builds or triage.

## Procedure
1. **Understand intent:** clarify the user's goal, constraints, target audience, and non-goals.
2. **Research before proposing:** inspect existing repos, backlog, docs, and public references where useful.
3. **Qualify into a structured proposal:** produce a JSON object matching `createIntakeProposal()` in `src/intake.mjs`:
   - `id`, `title`, `workstream`, `effort` (`S | M | L`), `priority` (`P0–P3`)
   - `source`: `"user"` or `"proactive_agent"`
   - `summary`, `dependsOn`, `acceptanceCriteria`, optional `deadline`
4. Follow the [purpose review](../turnmesh-program/SKILL.md#purpose-review) before admission. Supply its private record separately as `options.purpose` to `applyProposalToRoadmap`. A held proposal leaves the accepted plan unchanged.
5. **Hand off to TurnMesh Core:** invoke `turnmesh-roadmap-replan` (`assessRoadmapImpact`) to expose capacity trade-offs, ETA shifts, and deadline risks before inserting anything into active execution.
