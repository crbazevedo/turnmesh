# TMR-265 · Confirm an existing publication v1

After a lost reply call `confirmPublication(dir, { token, ids, checkpoint, resolve, readReceipt })`.
This entry locks the writer and checks the original batch pin. Require a current holder throughout the read.
A session grant needs complete identity and confirmed delivery. The verified resolver supplies
the confirmPublication action, binding, accepted commit and evidence. Never install worker callbacks.

The trusted synchronous readReceipt(binding, commit) checks an exclusive destination and an independent
operation marker. Return exactly binding, commit, head and marker matching the acceptance, final APPLIED_FINAL,
inTransit false and refused false. A head alone is insufficient. Use a bounded local read with no writable port.
The host must ensure freshness and finality.

Append one local attempt_published. On a lost response read progress again. Inspect damaged commits.
Ambiguity cannot trigger publication, dispatch or release. Cessation needs separate proof.
