# Handoff obligations after acceptance

When handoff-watch offers the coordinator role, a new participant must be able to find each active task, unpublished accepted attempt and unreleased reservation. The acknowledgement carries distinct task IDs in pointer order. Each managed obligation belongs to one task and epoch. Each clears independently on its own receipt. A cancellation does not require publication. It retains the reservation until a release. An earlier epoch may retain a reservation after a later attempt finishes.

Reject ambiguous managed records before producing a brief. Preserve legacy status semantics and coordinatorStatus.active. An acknowledgement is an observation. Only an independently verified lease grants authority. Recheck the log and the destination before any retry. This lab slice excludes live orchestration, schema changes, effect recovery policy, lease transfer and distributed guarantees.

The successor must return an array of literal nonblank string task IDs. Reordering is harmless. Do not coerce numbers, null or nested arrays into task IDs.

Validate the log, task projection, distinct pointer IDs and identified-start seal before any watcher append, including a withdrawal. A missing task list after a recorded start cannot mean no open work. An unnumbered legacy observation does not reset the last known sequence. Reject an exhausted sequence before appending.

A task transition needs a prior task definition or split child. An attempt receipt needs its attempt binding. Reject either omission even when replay would skip the row and the remaining projection matches.
