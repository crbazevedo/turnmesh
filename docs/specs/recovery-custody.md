# TMR-266 · Local publisher custody v1

Use a private dedicated host with cooperative writers. Contain the lost publisher and verify process identity.
Persist original IDs, [checkpoint](publisher-progress.md) and manifest (SHA-256 of JSON.stringify(checkpoint) in returned order) before sending.
Call stageCustody with exact expected grant, to, new owner (pid and unique instance), manifest and synchronous authorize proof.
Exclude session grants. While pending, block business effects. Share only the offer. After loss reissue with a fresh identity, ticket and fence.
Call activateCustody with the private handle, current ACK and synchronous validate proof of recipient and state. Deliver the new grant privately.
Both transitions validate under the writer lock before atomic replacement. Never wait or reenter. Keep the manifest through later loss.
On uncertainty inspect installed state. For rollback stop transfers and reconcile privately, never restore retired grants. No production enrollment.

Run both custody tests. C1 in recovery-custody covers writer exclusion and session compatibility. C2 checks reissue, ACK, drift and origin retention.
C3 in custody-manifest kills two publishers, rejects substitution and requires verified final receipts and separate cessation proofs.
