# TMR-234 · Private credentials in isolated handoff drills

A handoff ticket appears in the brief and panel. Before this change a reader could use that ticket to write tasks. Treat old tickets and their records as sensitive. The owner must retire old grants offline, check pending work and start in a clean private folder with a fresh claim. Never import a historical grant or use the ticket to recover control. There is no automatic migration.

## Host contract

- Use only for isolated drills. The trusted host owns the private directory and authenticated session mapping. It must opt in with `legacyUnverified: true` and supply separate private ports for the successor and the previous holder. Do not fall back from a configured authority adapter.
- Pin the nonblank session ID returned by opening. The host binds it to the intended recipient. Call `stageToken(sessionId, secret)` before compare-and-swap. Only literal true confirms staging. Reject every other response, exception or timeout with no swap, return or drain. Ignore a late response. Staging cannot itself grant authority.
- Mint a new private value for every forward grant and each rollback, including retries with the same ticket. Compare the actual grant on trial and return. A retry delivering the same committed return uses that same secret. A failed trial leaves any newer unrelated grant alone.
- The private port stores values outside model context and logs. Check the installed grant on each use. Discard unused staged secrets and never overwrite a newer one on late completion. The previous holder's `adoptToken` persists the return for retry even when its reply is lost. Reconcile the private record before resuming. Never include port exceptions in events, results or progress.
- Trust only public metadata from other host callbacks. The library cannot authenticate a recipient, police raw writers or securely erase host storage. It cannot detect every historical ticket. Keep this adapter off in production. #237 owns serialized replacement, #235 owns revision and outcome checks and #236 owns the wider schedule matrix. Task attempt IDs keep their separate meaning.

## Acceptance on disposable state

| Criterion | Cases in test/private-credentials.test.mjs |
| --- | --- |
| C1 | Explicit drill, fresh grant after return with a repeated ticket, pinned recipient |
| C2 | Missing ports, invalid session, refused, ambiguous, failed and late staging, private errors |
| C3 | Real task writes and denials, lost return reply, redacted observations, status and events |

Run `node --test test/private-credentials.test.mjs test/handoff.test.mjs test/handoff-version.test.mjs`. The historical race tests must still demonstrate stale decisions. Roll back by disabling the adapter and retiring all drill credentials before reverting on a new fixture. Never reactivate an old grant.
