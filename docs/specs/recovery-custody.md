# TMR-266 · Local publisher custody v1

Use only a private dedicated directory with a trusted host and cooperative writers.
The host contains the lost publisher, verifies the exact grant and process identity, and guards the
original manifest. For C1 batches use SHA-256 of JSON.stringify(checkpoint) in returned field order.
Persist that digest, ordered IDs and checkpoint before sending. Never recreate them from a later cut.

Call stageCustody with expected grant, to, fresh owner (pid and unique instance), manifest and
synchronous authorize proof. Hold the same writer lock from validation through atomic replacement.
Only unversioned publisher grants or their custody successors qualify. Preserve session grants.
While pending, block business writes even with the private fence. Send only the public offer.
A new process after loss must reissue with the same manifest, fresh identity, ticket and fence.

Call activateCustody with the private handle, current ACK and synchronous validate proof of the
recipient and live facts. Deliver the resulting fresh grant privately. Neither proof may wait for
network or reenter the lock. Preserve the manifest through activation and later loss. Refuse drift.
Use the original [batch checkpoint](publisher-progress.md) and independently confirm final effects.
An ACK grants no release. Require separate stopped evidence. On uncertain writes inspect the installed
state before retry. To roll back, stop new transfers and reconcile privately. Never restore retired grants.

Run both custody test files. C1 covers pending writers, eligibility and session exclusion in recovery-custody.
C2 covers reissue, stale ACK, metadata drift and damaged origins. C3 in custody-manifest kills two
publishers, rejects manifest substitution and checks receipts and slots. No production enrollment,
proof of process death from silence, hostile filesystem protection or remote transaction.
