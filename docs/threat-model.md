# Threat Model

## Protected by CACP
- Contract-boundary enforcement: inputs, outputs, timeouts, retries.
- Deterministic violation detection and compensation execution.
- Append-only event record for auditability (with hash chaining).
- Best-effort prevention of direct callee calls via gateway token header.

## Out of Scope / Not Protected
- OS-level compromise: local event files can be altered if host is compromised.
- Malicious callee that returns valid but dishonest data.
- Network-level attacks without stronger auth/mtls.
- Data confidentiality (this reference uses plain HTTP).

## Assumptions
- Gateway token is secret and rotated out of band.
- Callers use the Gateway for non-trivial contracts.
- External WORM event storage is needed for production-grade audit trails.
