# TMR-237 · Single-host grant replacement

Use a disposable private directory owned by one trusted host. A public ticket, offer revision or grant ID never grants task access. Only the host calls `claimCoordinator(dir, tool, { sessionId })` on a vacant folder. Keep the returned secret private. Never upgrade an old grant in place. Retire it offline and start clean. The CLI keeps its legacy two-argument claim. Supplying a session field requires a nonblank ID. No automatic activation or fallback.

## Lock and protocol

- Use the existing synchronous, non-reentrant `withStateLock(dir)` for task writers, changes to host eligibility, forward replacement, confirmation and return. Acquire it once per transaction. Read the current state, validate it, replace the record by local atomic rename and release in that order. Never wait on a port, network or model while holding it. Writers outside this lock, shared network filesystems, hostile hosts, disk loss and power-loss durability are outside this guarantee.
- The trusted host authenticates the original and recipient sessions. Call `localAuthority(dir, { token, sessionId, deliver }).prepare({ id, from, to })` before opening. Give the recipient only the public offer. A fresh revision binds the ACK to this preparation. The host supplies the authenticated session ID to `moveLease(ack, recipient)`. Apply the existing successor exclusions for startup, availability and quota plus any session restriction. Missing flags default to enabled, available and manual as in the watcher. Without a local restriction the host's authenticated binding applies.
- Consume the offer once. Compare its accepted revision, original grant and validated decision state under lock. Pin log, snapshot, availability and pointers except the top-level pointers update time. Equivalent state is sufficient. Keep handoff telemetry elsewhere. On a failed trial, `giveBack()` compares the exact activated trial grant and validates the latest work. Never restore the prior task snapshot. Each direction creates a fresh secret and ID with delivery pending.
- Only `committed` permits delivery. On a rename error compare the persisted document to the proposed and original documents. Stop on `uncertain` and reconcile by a fresh authoritative read. A refusal requires a fresh preparation. No blind compensation or deferred write.
- Call `deliver()` or, after loss, `resumeDelivery(dir, deliver)`. The protected port receives a frozen route and private value outside the lock. It must authenticate the route, keep secrets out of messages, be idempotent by grant ID and reject late or superseded values before use. Only literal true permits activation after another locked comparison. A delayed reply cannot authorize another grant. A failed or interrupted delivery keeps the recorded session and secret for retry. Check current authority before every effect.
- Pending delivery fences task changes, managed attempts, discovery records, heartbeats, watcher effects and onward transfers. A delivery receipt alone never proves a successful trial. #235 owns the automatic protocol and trial outcomes. To roll back stop the host, resolve pending work and retire pilot grants offline before reverting on a clean directory.

## Acceptance

Run `node --test test/local-authority.test.mjs test/grant-commit.test.mjs` with synthetic hosts.

- C1 covers enrollment, private failures, stale ACKs, grant replacement, same-sequence metadata drift and eligibility.
- C2 covers pending fences, delayed and lost replies, restart, recovery and a newer owner on return.
- C3 pauses a real writer after authorization. An unlocked replacement permits a late commit. The shared lock excludes both directions. Fault injection covers all four renames, followed by current and retired writer checks.
