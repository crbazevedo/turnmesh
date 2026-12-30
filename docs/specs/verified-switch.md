# TMR-235 · Verified local switch v1

The compatibility drill can rotate an unchanged grant. Keep `legacyUnverified: true` separate. Never fall back.
Use one `autoHandoffSteps` runner per attempt with `deps.authority` from [the private host](local-authority.md).
The host authenticates sessions and binds cycles and idempotent stops to exact grants. Disposable state only.

1. Check all ports, the offer and the retired session/grant pair before opening
   and again before switching. Each opening needs a fresh revision. Echo all
   State fields and prove an independent tick fired between verification start and observation.
   Consume the ACK even on failure. Only the synchronous host can establish a definite refusal.
2. Failed verified steps report a public outcome. On `refused`, discard the
   offer without delivery or return. On `uncertain` stop, including a lost
   response or elapsed read budget on a possible write. Treat `delivery_pending`
   and `return_pending` as incomplete. On `superseded` leave the newer grant
   alone. Inspect the authoritative record before recovery. Resolve in-flight
   operations and use resumeDelivery only for the recorded grant.
3. After confirmed activation require an on-time successful cycle for that
   grant from that session. Use a monotonic host clock in milliseconds.
   On trial failure or timeout conditionally return under fresh authority,
   preserving intervening work. Only a confirmed return reports `returned`.
   Recheck ownership before stopping the pinned retired pair and concluding.
   Accept only true or exactly two nonnegative safe integer counts (ticks and watchers) from
   `stopOld(id, retired)`. Inspect any other result. Never compensate on drain.
4. To revert, stop the fixture, reconcile effects and retire pilot grants offline. Never restore stale grants.

Run `node --test test/local-authority.test.mjs test/handoff-restart.test.mjs`. Keep legacy and isolation suites.
- C1 covers stale work, a lost opening, stale ACK, future tick and changing capabilities.
- C2 covers all four writes, delayed confirmation, scheduler delay, intervening work and a newer holder.
- C3 covers cold recovery, wrong cycle, timeout, return, pinned drain and missing or negative stop replies.
