# TMR-265 · Confirm an existing publication v1

After a lost reply call `confirmPublication(dir, { token, ids, checkpoint, resolve, readReceipt })`.
Unlike the earlier offline prototype, confirmation also requires the original batch pin.
This entry takes the writer lock itself. The verified resolver supplies the distinct
confirmPublication action, binding, accepted commit and evidence. The current holder
must remain active through the read. Never install worker-provided callbacks.

The trusted synchronous readReceipt(binding, commit) checks an exclusive destination
and an independent operation marker, including identity and content. Return exactly
binding, commit, head and marker matching the acceptance, final APPLIED_FINAL,
inTransit false and refused false. A head alone is insufficient. Use a bounded local
read, never a remote wait or writable port. The host must ensure freshness and finality.

Append one ordinary attempt_published locally. On a lost response read progress again.
Missing or contradictory evidence cannot trigger publication, dispatch or release.
A separate cessation proof is still required. A damaged local commit requires inspection.
