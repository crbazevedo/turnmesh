# TMR-269 · One active run per automatic adapter

A waits for a reply. B reuses the same steps and fails its check. A's reply can then move the role while the trial reads B and the result names A. A shallow copy shares that state.

Reserve the automatic adapter synchronously for the lifetime of runHandoff, including recording and cleanup. Reject a concurrent call, including a resume, with failed status before recording, emitting, opening or changing the role. A refusal must leave the active run intact. Release on every exit. Unrelated adapters remain concurrent. Use the original automatic phases or shallow copies. A host must not replace the phases during a run or forward raw phase calls around the runner.

Tie the trial to a successfully verified opening. Reset stale session data before retry, including retries interrupted during preparation. A verified run can resume a pending switch. A failed check cannot. Generic waiting steps retain their existing resume behavior. The host still owns session authentication, writer exclusion and confirmation of the actual grant. Keep automatic handoff off outside isolated drills. This change alone leaves #234 open.

Run `node --test test/handoff-run-isolation.test.mjs test/handoff.test.mjs test/handoff-version.test.mjs`.

- C1 and C2. Pause opening or verification. Check shared steps, copied steps, invalid B, interrupted retry and resume. Verify the trial, single move, stop and reported session. With #234 also verify staging and rights, then replay the four #268 controls.
- C3. Check independent adapters, sequential reuse, cleanup after an exception, valid resume and historical race controls.

To roll back, stop the drills, retire any test grants and revert on an isolated host. Keep #268 blocked until its combined review and all gates pass.
