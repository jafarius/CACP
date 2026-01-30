# Limitations

- Local file event store is not tamper-proof against OS-level access.
- Contract signatures are not implemented in this reference build.
- Hedging policy is rejected when enabled (not supported).
- Semantic rule engine is minimal (field constraints + conditional requirements only).
- Idempotency cache is local and in-memory for lookups (persisted log is not indexed).
- No durable queue for compensation actions.
- Auth is simple bearer token (no mTLS or JWT validation).
- caller_identity_propagation.required_claims is not supported (returns 501).
