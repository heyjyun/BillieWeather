# Founding Member program

Community::Honor already records grant time, actor, revocation actor and reason. Community::MembershipEntitlements queries the current active founding_member row, and can lock it in the same transaction as a reward operation. A patron-only grant, paid plan or wallet balance conveys no reward eligibility. Cached badges are suitable for display only.

Prefer the existing designation over a subscription SKU or a new parallel identity table. The reward subsystem should record the grant id, decision stage, versioned policy and time at submission, validation and issuance. Inside the issuance transaction recheck current membership and lock the wallet in a consistent order. If membership ends while review is pending, retain ordinary feedback; display ineligibility for issuance. Existing issued grants survive membership revocation. Fraud reversal is a separate audited decision.

Acceptance cases include a revoked grant with stale frontend state, two simultaneous approvals, revocation racing grant issuance, reenrollment under a different grant id and a patron who also has an active founding_member designation. Existing tests cover spoofed quote access and revocation; durable issuance and race tests await schema coordination.
