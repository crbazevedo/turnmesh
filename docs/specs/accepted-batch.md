# TMR-265 · Accepted batch v1

In a dedicated directory on a trusted local host, call `acceptedBatchCut(dir, ids)` inside `withStateLock(dir, fn)`.
Return attempts in manifest order. Require one enrollment, dispatch and acceptance per ID at epoch one.
Check contiguous events (blank lines do not count), snapshot, pointers, both writer seals, bindings and receipts.
Reject extra tasks, observations, repeated results, foreign or incomplete transitions. This read grants no authority.

Report publication and release independently, including early releases. Either debt keeps a task open.
The [strict reader](publisher-progress.md) adds ordering checks. Generic release policy stays unchanged.

Run `node --test test/cold-batch.test.mjs`. C1 covers membership, order, lock, integrity and prefix drift.
C2 covers independent debts and receipt order. C3 covers evidence, session integrity and a lost response.
