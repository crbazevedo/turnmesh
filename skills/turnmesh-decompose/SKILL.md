---
name: turnmesh-decompose
description: Refines, studies and breaks down complex features/epics (or large research proposals) into smaller (S/M), parallelizable user stories, with workstreams, DAG dependencies and direct propagation into roadmap.json and the derived BACKLOG.md. Use whenever a request has multiple components or effort L.
---

# TurnMesh Story Decomposition (`turnmesh-decompose`)

**Important difference:**
- `src/chunker.mjs` slices **tasks in execution** when quota is tight (`L → S/M` under token pressure).
- `src/decompose.mjs` (`turnmesh-decompose`) breaks **complex features/epics** into **smaller user stories (`S`/`M`)** with **workstreams, dependencies and parallel waves** in `roadmap.json`.

Run the [purpose review](../turnmesh-program/SKILL.md#purpose-review) on each new contribution before committing children. Supply one record per child in order as `options.purposes` to `applyDecompositionToRoadmap`. A held child holds the batch.

## Protocol (5 steps)

1. **Study the real scope before breaking it down:** read the affected files/specs; if there is technical ambiguity, use `turnmesh-expert-unblock` (do not stall on questions to the user).
2. **Define vertical `S`/`M` slices (avoid `L`):** each story must be testable, reversible and ideally deliverable in a single PR.
3. **Maximize topological and conceptual parallelism:**
   - Separate independent stories into **thematic workstreams** (`conceptual parallelism`).
   - Avoid unnecessary dependencies (`dependsOn` only when there is a real logical blocker) to widen the waves `W0, W1, W2…` (`topological parallelism`).
4. **Check available tools and capacity.** The planner uses the preset in `src/dispatch-policy.mjs` or a fleet supplied by its caller. It does not read `workflow.example.yaml`. The example illustrates an operator's choices. Verify actual availability separately.
   - Declare roles and availability for each participant. Keep any account pause local. For a review or audit, name the author and check independence separately.
   - Declare promotional credits locally. The planner excludes these tools for L and XL unless the task sets `allowPromoOverride` to true. A preset cannot confirm a credit balance.
   - The role catalog suggests bundled skills. Verify any external tools before use. If a tool is missing, leave that step pending. An earlier match can name an external skill. Preserve the record and use the current catalog for new work.
5. **Validate and propagate into `roadmap.json`:** run `applyDecompositionToRoadmap()` (`src/decompose.mjs`), run `turnmesh roadmap validate` and regenerate `BACKLOG.md` via `turnmesh roadmap export-md`.

## Run the parts of one task side by side

Use this for the sub-tasks of a single task. `planParts()` does not write to `roadmap.json` and starts nothing: it answers what to start, and you start it.

1. **Write the parts.** The code does not split a task for you. Each part needs an `id`, `dependsOn` (only real blockers) and a `contract` with `doneCriteria`, `writeScope` and `size` (`src/contract.mjs`). `kind` and `effort` steer which harness gets it. When parts belong to different repositories, set `project` on each.
2. **Ask what to start.** From the TurnMesh repository root:

```bash
node --input-type=module -e '
import { planParts } from "./src/decompose.mjs"
const part = (id, file, dependsOn = []) => ({ id, dependsOn, contract: { doneCriteria: [{ id: "C1", text: id + " works" }], writeScope: [file], size: { files: 1, lines: 50 } } })
console.log(JSON.stringify(planParts({
  parts: [part("api", "src/api.mjs"), part("ui", "src/ui.mjs"), part("wire", "src/wire.mjs", ["api"])],
  harnesses: { claude: { enabled: true, capacity: 1 }, grok: { enabled: true, capacity: 1 } }
}), null, 2))
'
```

3. **Start every entry in `assignments`** in the same turn, on the harness named. Here `api` and `ui` are assigned; `wire` is listed in `waiting`, on `api`.
4. **Call it again each time a part finishes**, with its id added to `done` and the running work in `active` as `{ id, harness }`. List other running work there too, so it uses up its slots. Stop when `complete` is `true`.

Reading the answer:

- `ok: false` means nothing was planned; fix what `errors` names (for example an unknown dependency, a cycle, a missing contract, or a part over the size limits).
- `waves` shows which parts can run at once. It is a summary, not a schedule: a part is offered as soon as its own `dependsOn` are done.
- `sameFiles` lists parts that do not depend on each other but write the same paths. They are never assigned together.
- `held` says why a ready part was not assigned (no free slot, or shared files). `idle` lists harnesses with free slots, or that are unusable, and why.
- A harness without a positive `capacity` gets nothing. Only a declared role can match. Older managed entries without roles retain their prior subset.
- A running task that is not a part, not of kind `discovery`, and has no `contract.writeScope` blocks parts that write files, unless both name a `project` and the two differ.
- A part that failed and is in neither `done` nor `active` is offered again. To give up on it, do not start it; the parts that depend on it stay in `waiting`.
