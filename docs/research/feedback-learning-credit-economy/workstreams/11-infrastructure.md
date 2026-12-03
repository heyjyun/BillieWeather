# Worker and storage

The researcher verified the production Active Job configuration ultimately selects inline. The Cloud Run scheduler template invokes the learning job; the repository does not establish its live schedule. LearningOrchestrator uses leased scope claims and cursors; this can inform a separate durable outbox.

Use the same DB transaction for claim/credit lifecycle and event creation. Check lease token on completion. Keep storage keys and filenames out of globally synchronized events. Test worker death after posting and before acknowledgement.
