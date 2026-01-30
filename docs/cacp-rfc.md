# CACP RFC 0001: Cross-Agent Contract Protocol (CACP)

Status: Draft

## Abstract
CACP defines enforceable, machine-readable contracts for agent-to-agent RPC calls. A gateway validates inputs, enforces timeouts and retries, verifies outputs, and triggers compensation when contracts are violated. Compensation is a mandatory obligation, not best effort.

## Terminology
- Caller: The agent initiating an invocation.
- Callee: The agent executing the requested work.
- Contract: Machine-readable policy describing inputs, outputs, timeouts, retries, and compensation.
- Obligation: A required action (e.g., compensation) triggered by violations.
- Violation: A deterministic failure to satisfy the contract.
- Compensation: Ordered actions required after violations.
- Outcome: Final classification of an invocation (SUCCESS, RETRYABLE_ERROR, TERMINAL_ERROR, VIOLATION, UNRESOLVED_COMPENSATION).

## Protocol Overview
1. Contract registration: Publisher registers a contract with the Gateway.
2. Invocation: Caller sends an invocation envelope to the Gateway.
3. Verification: Gateway validates input and output schema + semantics.
4. Violation handling: On violation, Gateway emits events and triggers compensation.
5. Completion: Gateway emits INVOCATION_COMPLETED with outcome.

## Contract Structure (Summary)
Contracts are JSON documents validated against the authoritative schema. Required fields include:
- Identity: contract_id, name, version, publisher, criticality
- Inputs: input_schema, required_context, size_limits, allowed_content_types
- Outputs: output_schema, output_semantics, max_output_bytes
- Timeouts and retries: timeout_ms, retry_policy
- Idempotency: idempotency_key_required, idempotency_window_ms, dedupe_behavior
- Compensation: compensation_required, compensation_triggers, compensation_actions
- Transport & auth: transport, auth, caller_identity_propagation
- Observability: event_emission, event_store, trace_requirements

## Invocation Envelope
The Gateway accepts a JSON envelope with:
- invocation_id (UUID)
- contract_name, contract_version (optional, must match path)
- caller_id
- callee_id (optional)
- callee_url
- idempotency_key (required if contract requires)
- request_payload
- context (must include required_context and trace keys)

## Violation Detection Rules
Violations are deterministic and MUST be enforced:
- TIMEOUT_VIOLATION: response exceeds timeout_ms
- OUTPUT_SCHEMA_VIOLATION: response fails output_schema
- SEMANTIC_VIOLATION: output_semantics checks fail
- UNAVAILABLE_VIOLATION: callee unreachable
- PARTIAL_WORK_VIOLATION: callee indicates partial work

Partial work indication (MVP): either header `x-cacp-partial-work: true` or JSON field `partial_work: true`.

## Compensation Rules
If a violation occurs and is included in compensation_triggers, the Gateway MUST:
- Emit COMPENSATION_STARTED
- Execute compensation_actions in order with their own timeout and retry_policy
- Emit COMPENSATION_ACTION_SUCCEEDED or COMPENSATION_ACTION_FAILED per action
- Emit INVOCATION_COMPLETED with outcome
If compensation fails, the outcome is UNRESOLVED_COMPENSATION and failure escalation is executed.

For criticality NON_TRIVIAL or higher, compensation_required must be true unless the contract explicitly marks the operation as irreversible and provides escalation actions.

## Event Model (Append-Only)
Each invocation produces an ordered event stream:
- INVOCATION_RECEIVED
- INVOCATION_REJECTED
- INPUT_VALIDATED
- DISPATCHED_TO_CALLEE
- CALLEE_RESPONSE_RECEIVED
- OUTPUT_VALIDATED
- VIOLATION_DETECTED
- COMPENSATION_STARTED
- COMPENSATION_ACTION_SUCCEEDED / COMPENSATION_ACTION_FAILED
- COMPENSATION_DEADLINE_EXCEEDED
- INVOCATION_COMPLETED

Events are persisted with a monotonic sequence and a hash chain for tamper detection.
Each event includes prev_hash and hash = SHA256(prev_hash + canonical_event_json).

## Error Codes and HTTP Statuses
Gateway responses use HTTP status codes + JSON errors:
- 200: Invocation completed (SUCCESS / RETRYABLE_ERROR / TERMINAL_ERROR)
- 400: Input/envelope validation failure
- 401: Unauthorized
- 403: Callee not allowed
- 404: Contract not found
- 409: Contract mismatch or idempotency conflict
- 412: Contract not yet valid or expired
- 413: Payload size/depth exceeded
- 415: Unsupported content type
- 429: Rate limit exceeded
- 502: Violation detected (compensation may be running)
- 501: Transport/feature not supported

## Security Considerations
- Gateway enforces all checks; callers must not call callees directly for non-trivial contracts.
- Auth tokens are required for registration and invocation (MVP).
- Event store is append-only; for production use external WORM storage and signatures.
- The Gateway must fail closed if contract validation fails.
- If an AAAP-style receipt endpoint is configured, the Gateway MAY emit receipts as a side effect. Enforcement must not depend on receipt delivery.

## Conformance Requirements
A conforming Gateway MUST:
- Validate contracts against the schema.
- Reject invocations missing required context or violating input schema.
- Enforce timeout and retry_policy deterministically.
- Validate output_schema and output_semantics.
- Trigger compensation for listed violations.
- Emit ordered events for every invocation.

SDKs MUST:
- Invoke the Gateway (never bypass for non-trivial contracts).
- Build valid invocation envelopes.
- Provide idempotency key helpers.

## Test Vectors
Valid contract: `examples/contract.valid.json`.
Invalid contract: `examples/contract.invalid.json` (fails UUID/version + missing compensation for NON_TRIVIAL).
