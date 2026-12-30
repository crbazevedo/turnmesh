# TMR-267 · Continuity integration v1

Validate two distinct local recovery paths on the combined tree. No production enrollment or runtime changes.
Use private temporary directories, cooperative writers and a synthetic destination. Only a trusted host may
authenticate a grant, a process exit or an original checkpoint. Keep publication and release independent.

| Criterion | Executable case | Required observation |
| --- | --- | --- |
| C1 | authority-integration, session transfer | A lost publication response leaves the acceptance and slot intact. Reject custody, incomplete delivery and retired writers. Resume the same session grant and confirm once. |
| C2 | custody-restart, two publisher losses | Kill inside publication after the effect and again after ACK before activation. Reject stale ACK, retain both debts and recover from disk in a fresh process. One effect, one local receipt and separate stop evidence. |
| C3 | authority-integration, rehearsal entry | From the handoff instructions reach the offline guide, both test paths and the host limits. Run the whole suite on the combined revision. |

Run `node --test test/authority-integration.test.mjs test/custody-restart.test.mjs` on a POSIX host.
For withdrawal, stop rehearsals, reconcile uncertain records privately and revert this QA slice.
Never restore old grants or infer an external rollback. No provider, power-loss or distributed guarantees.
