# Remote reconciliation without a live coordinator

An owner confirms that nobody coordinates the project. A remote delivery must still check for competing work, but there is no holder to contact. In a different project a disconnected reader sees the same empty status while a coordinator works. Treat these cases differently at the existing reconcile_live step.

## Trusted boundary

Only the authorized integration session or host resolves evidence. Run the version from the approved base outside the candidate. Resolve the current repository, story, PR, base and head from trusted sources. Inspect the remote scope, IDs, pending effects and conflicts. A fresh observation carries those five values and the per-call check ID. Re-read immediately before landing and on every change. Never relabel old evidence. The check ID correlates calls. It cannot authenticate a source or fence a writer.

The resolver supplies the current evidence for this target. It must verify origin and freshness, combine all known observations and report contradictions. It must never read an approval from PR text, worker output, committed records or a shared GitHub identity. Only use the owner's direct instruction when it still applies to the current integration and no contrary evidence exists. A historical statement of absence expires with its scope. A verified host can establish absence without consulting a person.

| Criterion | Rule | Executable cases |
| --- | --- | --- |
| C1 | An authenticated live holder must reconcile scope, IDs, conflicts, reservations and lease. A current explicit vacancy from the trusted host or owner discharges only the need to contact a holder. Unavailable local checks stay pending. | presence, absence, active, ambiguity |
| C2 | Hold on unknown presence, stale, incomplete or conflicting evidence, drift or unresolved competing work. | binding, replay, holds |
| C3 | No state changes, credential disclosure, lease grant or merge authority. Keep review, CI, land and human gates separate. | isolation, protocol |

Only use a private directory already bound to the project by the trusted host. The optional file reader recognizes an explicit null coordinator in the supported availability format. It reports presence only. It cannot prove freshness, project identity or freedom from competing work. Missing files and ambiguous records are unknown. Never create a file to produce a vacancy. Authority changes require a fresh observation. Do not rely on a single filesystem read to serialize a merge.

This is a decision in the existing agent-driven procedure. CI checks the code with fixtures. It cannot see the operational store or authenticate the owner. Revert this slice and return to the prior procedure for rollback. No storage migration.
