# TMR-235 · Verified local switch v1

The compatibility drill can rotate a grant even when the swap wrote nothing. Use
`autoHandoffSteps` with `deps.authority` from [the private host](local-authority.md)
on disposable state. Keep `legacyUnverified: true` separate. Never fall back.
Use one runner per attempt. The trusted host authenticates sessions and binds
cycle reports and idempotent stop operations to exact grants. No live rollout.

1. Check all ports, the offer and the retired session/grant pair before opening
   and again before switching. Each opening needs a fresh revision. Echo all
   State fields and demonstrate an independent tick. Consume the ACK even on
   failure. Only the synchronous host can establish a definite refusal.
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
   Missing stop confirmation calls for inspection. Never compensate on drain.
4. To roll back stop the fixture, reconcile outstanding effects and retire
   pilot grants offline before reverting this slice. Never restore a stale grant.

Run `node --test test/local-authority.test.mjs test/handoff-restart.test.mjs`.
C1 covers stale work, a lost opening, stale ACK and changing capabilities.
C2 covers all four write boundaries, delayed confirmation, scheduler delay,
intervening work and a newer holder. C3 covers cold recovery, wrong cycle,
trial timeout, return and pinned drain. Keep the legacy and isolation suites.
