---
name: turnmesh-decompose
description: Refines, studies and breaks down complex features/epics (or large research proposals) into smaller (S/M), parallelizable user stories, with workstreams, DAG dependencies and direct propagation into roadmap.json and the derived BACKLOG.md. Use whenever a request has multiple components or effort L.
---

# TurnMesh Story Decomposition (`turnmesh-decompose`)

**Important difference:**
- `src/chunker.mjs` slices **tasks in execution** when quota is tight (`L → S/M` under token pressure).
- `src/decompose.mjs` (`turnmesh-decompose`) breaks **complex features/epics** into **smaller user stories (`S`/`M`)** with **workstreams, dependencies and parallel waves** in `roadmap.json`.

## Protocol (5 steps)

1. **Study the real scope before breaking it down:** read the affected files/specs; if there is technical ambiguity, use `turnmesh-expert-unblock` (do not stall on questions to the user).
2. **Define vertical `S`/`M` slices (avoid `L`):** each story must be testable, reversible and ideally deliverable in a single PR.
3. **Maximize topological and conceptual parallelism:**
   - Separate independent stories into **thematic workstreams** (`conceptual parallelism`).
   - Avoid unnecessary dependencies (`dependsOn` only when there is a real logical blocker) to widen the waves `W0, W1, W2…` (`topological parallelism`).
4. **Assign harnesses respecting capabilities and `freeCredits`:**
   - Code/CLI → `antigravity`, `claude`, `grok --model gpt-6.3-astra` (promo credits for `L/review`).
   - Research/eval/docs review → `gemini` (non-code/non-CLI).
5. **Validate and propagate into `roadmap.json`:** run `applyDecompositionToRoadmap()` (`src/decompose.mjs`), run `turnmesh roadmap validate` and regenerate `BACKLOG.md` via `turnmesh roadmap export-md`.
