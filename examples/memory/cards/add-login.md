---
task: add-login
status: in progress
updated: 2026-01-15
---

# Add login

**Goal:** people sign in with an email link, and stay signed in for a week.

**Done**
- The sign-in form sends the link (commit `abc1234`, test `login.test.js`).

**Next**
- Expire the link after 15 minutes, with a test.

**Blocked**
- Nothing.

**Files:** `src/login.js`, `test/login.test.js`

**Decisions:** [Email links instead of passwords](../decisions/0001-email-links.md)
