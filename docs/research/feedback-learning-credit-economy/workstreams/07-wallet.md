# Wallet and accounting

The researcher traced the simulator to app/services/billie_credits/ledger.rb. Its accepted events cover grant, reserve, settle, release, reverse_charge and revoke_grant. Entry replay is in-memory; there is no durable DB posting or isolation proof.

A DB-backed design must forbid using another wallet’s grant and settling a released hold. Validate ledger conservation from a cold replay and inject a failure between posting and outbox insertion. Reference the approved contribution exactly once at issuance.
