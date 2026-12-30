# Continuity after a lost publication response

This [offline rehearsal](specs/continuity-integration.md) uses a fake destination and disposable processes on one trusted host.
Run it in a clean checkout with Git and Node 20 or newer on Linux. The process-loss case skips Windows.
No credentials, provider access, production enrollment or scheduler are required.

```sh
node --test test/authority-integration.test.mjs test/custody-restart.test.mjs
node --test
```

## Before sending

Use cooperative writers on a private local filesystem. Isolate the publisher directory for its entire lifetime.
Keep handoff-watch, discovery, generic ticks and telemetry writers elsewhere, including after activation.
Only matching receipts may follow the accepted prefix. A watcher event makes that prefix unusable for strict recovery.
Under the writer lock, call beginPublisherBatch once for the complete, ordered [single-epoch batch](specs/accepted-batch.md).
Before the first send, protect the IDs, original checkpoint, intent and SHA-256 of JSON.stringify(checkpoint) in returned field order.

## Cold restart

1. Contain the previous writer. Verify the directory, exact grant, process identity and exit with the host. Silence and a PID alone are insufficient.
2. Under the lock, call [publisherProgress](specs/publisher-progress.md) with the saved IDs and checkpoint. Inspect publication and slot debt separately.
3. For a [session grant](specs/local-authority.md), authenticate the recorded recipient. Use resumeDelivery with the original grant ID for pending delivery. Check activation before writing. Never try custody for a session.
4. For a lost plain publisher, use [stageCustody](specs/recovery-custody.md) with the verified prior grant and original manifest. After another loss require a new instance, fresh offer and matching ACK. Only activateCustody can issue that successor's private grant. Never transfer it through the legacy drill.
5. Verify the final destination head and independent operation marker against the accepted binding and commit. Confirm no transit or refusal. Call [confirmPublication](specs/publication-confirmation.md) once with the original pin for a missing receipt. Never resend on uncertainty.
6. Read progress again. Keep the reservation until independent proof that the work stopped. Release explicitly and verify both debts are empty. The rehearsal expects one effect, one local publication receipt and one release.

## Stop and reconcile

Stop on a missing pin, foreign event, uncertain authority, conflicting receipt or unknown stop. Preserve the log, projections, grants, destination evidence and reservations.
Recover the original records through the trusted host. Never trim history, reconstruct the pin, force a lock or restore retired credentials.
Do not attempt generic publication with damaged session metadata ([#249](https://github.com/crbazevedo/turnmesh/issues/249)).
Keep network waits outside the lock. The host must establish freshness and finality. This exercise cannot establish remote durability,
hostile-writer isolation, power-loss safety or real provider cancellation. Withdraw the rehearsal only after reconciling outstanding work.
