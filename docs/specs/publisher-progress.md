# TMR-265 · Publisher progress v1

Under the writer lock call `beginPublisherBatch(dir, ids)` after all acceptances and
before the first send. Persist the returned checkpoint and ordered IDs once in
protected host storage outside the task log. Bind the order and exact parsed event
prefix through the last acceptance. Different orders produce different checkpoints.
A digest detects drift. The host must authenticate the original manifest.

After restart pass the original values to `publisherProgress(dir, ids, checkpoint)`
under the same lock. Never mint a replacement checkpoint from the current state.
Only matching publication and stopped receipts may follow the prefix. Each task
must publish before releasing its slot. Other tasks can progress independently.
Check unpublished and held separately. Revalidate destination and stop evidence
outside the projection. No open slot justifies resending a publication.

On ambiguous state stop and retain obligations. To withdraw, disable new batches,
reconcile outstanding work and preserve the manifest and receipts before reverting.
No distributed transaction, custody transfer, live enrollment or power-loss guarantee.
