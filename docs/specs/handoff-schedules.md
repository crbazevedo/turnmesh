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

## Observed baseline on 3d650c4

Both files passed 133 tests, including 86 new schedules. Both paths refused
a missing holder and completed the stable control. Only the verified path rejected
the stale priority and append cuts. The compatibility drill accepted the earlier
ACK after return, a future tick and a cycle without the current grant binding.
It also concluded on a missing or negative stop receipt. These observations describe
the isolated legacy adapter and do not authorize using it to transfer real work.

The verified retry refused stale ACK and tick evidence before moving. A stale cycle
caused a conditional return. Failed stop confirmation left B installed and reported
uncertainty. Successful retries stopped the exact retired pair once. The published
task retained its reservation even across return. An attempted dispatch for a
different task on the occupied slot still failed after handoff.

## Negative controls

For each row copy the base src directory and both candidate test files to a new
temporary tree. Apply only the indicated change, run the two files with
`node --test --test-name-pattern=B4` and discard the copy. Counts are failing
tests out of 86. No production changes are needed to run the intact suite.

| Disposable change | Failures |
| --- | ---: |
| Skip the fingerprint comparison in localAuthority.moveLease | 1 |
| Ignore both prior-grant and fingerprint mismatches only when the holder is missing | 2 |
| Omit the revision key in verifyAck | 3 |
| Drop the generation check after opening a session | 3 |
| Remove deliver from the verified list of required methods | 2 |
| Accept future tick timestamps during verification | 1 |
| Ignore the verified stop receipt | 2 |
| Pass the mutable host.retired to stopOld instead of the pinned pair | 1 |

A separate control that skipped only the prior-grant comparison for a missing
holder stayed green. The fingerprint also covers availability. The compound
case above tests the observable loss of both protections.
