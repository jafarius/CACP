export type Criticality = "TRIVIAL" | "NON_TRIVIAL" | "FINANCIAL" | "SAFETY" | "POLICY";

export type ViolationType =
  | "TIMEOUT_VIOLATION"
  | "OUTPUT_SCHEMA_VIOLATION"
  | "SEMANTIC_VIOLATION"
  | "UNAVAILABLE_VIOLATION"
  | "PARTIAL_WORK_VIOLATION"
  | "SLA_VIOLATION";

export type OutputClassification =
  | "success"
  | "retryable_error"
  | "terminal_error"
  | "unknown";

export interface RetryPolicy {
  max_attempts: number;
  backoff: { type: "constant" | "exponential"; base_ms: number; max_ms: number };
  retry_on: Array<
    | "TIMEOUT"
    | "UNAVAILABLE"
    | "RETRYABLE_STATUS"
    | "HTTP_5XX"
    | "HTTP_429"
    | "OUTPUT_SCHEMA_VIOLATION"
    | "SEMANTIC_VIOLATION"
  >;
  jitter: { enabled: boolean; min_ms: number; max_ms: number };
}

export interface OutputSemantics {
  status_field: string;
  classifications: {
    success: string[];
    retryable_error: string[];
    terminal_error: string[];
  };
  required_fields?: string[];
  field_constraints?: Array<{ field: string; one_of?: string[]; regex?: string }>;
  conditional_requirements?: Array<{
    if: { field: string; equals: unknown };
    then_require: string[];
    then_forbid?: string[];
  }>;
}

export interface ContractInputs {
  input_schema: Record<string, unknown>;
  required_context: string[];
  size_limits: { max_bytes: number; max_depth: number };
  allowed_content_types: string[];
}

export interface ContractOutputs {
  output_schema: Record<string, unknown>;
  output_semantics: OutputSemantics;
  max_output_bytes: number;
}

export interface CompensationAction {
  action_id: string;
  action_type:
    | "REFUND"
    | "ROLLBACK"
    | "CANCEL_JOB"
    | "NOTIFY"
    | "ESCALATE"
    | "FALLBACK_AGENT_CALL"
    | "CUSTOM";
  target: string;
  input: Record<string, unknown>;
  input_schema: Record<string, unknown>;
  timeout_ms: number;
  retry_policy: RetryPolicy;
  idempotency: { required: boolean; key_template: string };
  success_condition: {
    type: "http_status" | "json_field_equals";
    http_status_in?: number[];
    json_field?: string;
    equals?: unknown;
  };
  failure_escalation: {
    action_type: string;
    target: string;
    input?: Record<string, unknown>;
    input_schema?: Record<string, unknown>;
  };
}

export interface CacpContract {
  contract_id: string;
  name: string;
  version: string;
  publisher: string;
  valid_from?: string;
  valid_to?: string;
  compatibility_policy?: "backward" | "forward" | "strict";
  criticality: Criticality;
  inputs: ContractInputs;
  outputs: ContractOutputs;
  timeout_ms: number;
  retry_policy: RetryPolicy;
  hedging_policy?: { enabled: boolean; hedge_after_ms: number; max_hedges: number };
  idempotency: {
    idempotency_key_required: boolean;
    idempotency_window_ms: number;
    dedupe_behavior: "reject" | "return_cached_result";
  };
  compensation: {
    compensation_required: boolean;
    compensation_triggers: ViolationType[];
    compensation_actions: CompensationAction[];
    compensation_deadline_ms: number;
    compensation_audit_level: "minimal" | "required";
    irreversible_allowed?: boolean;
    irreversible_justification?: string;
    irreversible_escalation_actions?: CompensationAction[];
  };
  transport: "http+json";
  auth: { auth_required: "none" | "basic" | "token"; token_header?: string };
  caller_identity_propagation?: { required_headers?: string[]; required_claims?: string[] };
  observability: {
    event_emission: boolean;
    event_store: "local_file" | "external";
    trace_requirements: { required_context_keys: string[] };
  };
  allowed_callees?: string[];
}

export interface InvocationEnvelope {
  invocation_id: string;
  contract_name?: string;
  contract_version?: string;
  caller_id: string;
  callee_id?: string;
  callee_url: string;
  idempotency_key?: string;
  request_payload: unknown;
  context: Record<string, unknown>;
}

export interface GatewayResponse {
  invocation_id: string;
  contract_name: string;
  contract_version: string;
  outcome:
    | "SUCCESS"
    | "RETRYABLE_ERROR"
    | "TERMINAL_ERROR"
    | "VIOLATION"
    | "UNRESOLVED_COMPENSATION";
  response_payload?: unknown;
  violation?: {
    type: ViolationType;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface EventRecord {
  seq: number;
  timestamp: string;
  event_type: string;
  details: Record<string, unknown>;
  prev_hash: string | null;
  hash: string;
}
