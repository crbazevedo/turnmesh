# TMR-236 · Handoff schedule matrix v1

Run `node --test test/local-authority.test.mjs test/handoff-restart.test.mjs` on a disposable host.
Use synthetic sessions, a logical clock and explicit barriers. Keep production code unchanged.
The compatibility path is an unverified measurement only. A ticket never authorizes a write.

## Target invariants

- C1 · Cut before ACK. After preparation, revoke the grant, append work or edit priority
  at constant sequence. Require a refusal, no stop and byte-for-byte preservation of the
  state at the cut. A valid owner must prepare again. Also revoke immediately before swap.
- C2 · Reuse and overlap. Fail a trial, return, rebuild the adapter with the same ticket,
  then replay old evidence. Fence both retired credentials. Only a fresh ACK and a cycle
  on the installed grant can retire the pinned pair. Race two openings with delayed
  session or verification responses in either order. Compare with serial success.
- C3 · Evidence at boundaries. Check each missing capability and retired identity field
  before exposure and before swap. Perturb the clock, tick, cycle and stop receipt.
  A failed drain requires inspection with the successor intact. Never infer success from
  a stop invocation. Compare the equivalent legacy schedules separately.

Check grants, durable work and stop calls independently. A published but unreleased
attempt must keep its slot. Read the durable files again after each attempt.
The lock and protected endpoints are local. No provider or operational claim.
Rollback removes only the matrix and documentation. Never restore a retired grant.
