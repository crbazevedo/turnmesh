# TMR-265 · Accepted batch v1

Use an isolated directory on one trusted local host. Inside `withStateLock(dir, fn)`,
`acceptedBatchCut(dir, ids)` reads a dedicated batch in the supplied manifest order.
Every ID has exactly one enrollment, dispatch and acceptance at epoch one.
Check contiguous history, snapshot, pointers, both writer seals, bindings and receipts.
Reject extra tasks, observations, repeated results, foreign or incomplete transitions.
No credential, retry permission or authority is derived from this read.

The generic cut reports published and released independently, even after a generic
early release. Open tasks owe either publication or release. The [strict reader](publisher-progress.md)
applies additional ordering checks. Existing generic attempt policy stays unchanged.

Run `node --test test/cold-batch.test.mjs`. C1 covers exact membership, ordering,
lock, integrity and prefix drift. C2 covers independent debts and strict receipt order.
C3 covers independent evidence, lease changes and replay after a lost response.
