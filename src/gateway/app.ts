import express from "express";
import crypto from "crypto";
import path from "path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { ContractStore } from "./contractStore.js";
import { EventStore } from "./eventStore.js";
import { IdempotencyStore } from "./idempotency.js";
import { RateLimiter } from "./rateLimiter.js";
import { evaluateSemantics } from "./semantics.js";
import { runCompensation } from "./compensation.js";
import {
  CacpContract,
  GatewayResponse,
  InvocationEnvelope,
  OutputClassification,
  ViolationType
} from "./types.js";
import { computeJsonSizeBytes, computeMaxDepth, sleep } from "./utils.js";
import { validateContract } from "./validation.js";

export interface GatewayConfig {
  dataDir: string;
  invocationToken: string;
  adminToken: string;
  gatewayInternalToken: string;
  rateLimit: { windowMs: number; maxRequests: number };
  aaapEndpoint?: string;
}

interface CallResult {
  kind: "response" | "violation";
  classification?: OutputClassification;
  responsePayload?: unknown;
  violation?: { type: ViolationType; message: string; details?: Record<string, unknown> };
  statusCode?: number;
}

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

export function createGatewayApp(config: GatewayConfig): express.Express {
  const app = express();
  const contractStore = new ContractStore(path.join(config.dataDir, "contracts"));
  const eventStore = new EventStore(path.join(config.dataDir, "events"));
  const idempotencyStore = new IdempotencyStore(path.join(config.dataDir, "idempotency"));
  const rateLimiter = new RateLimiter(config.rateLimit.windowMs, config.rateLimit.maxRequests);

  const inputValidatorCache = new Map<string, Ajv.ValidateFunction>();
  const outputValidatorCache = new Map<string, Ajv.ValidateFunction>();

  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/contracts/register", (req, res) => {
    if (!isAuthorized(req, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const contract = req.body as CacpContract;
    const validation = validateContract(contract);
    if (!validation.valid) {
      return res.status(400).json({ error: "invalid_contract", details: validation.errors });
    }
    try {
      contractStore.register(contract);
    } catch (err) {
      return res.status(409).json({ error: "contract_exists", details: String(err) });
    }
    return res.status(201).json({ status: "registered" });
  });

  app.get("/contracts/:name/:version", (req, res) => {
    if (!isAuthorized(req, config.invocationToken, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const contract = contractStore.get(req.params.name, req.params.version);
    if (!contract) {
      return res.status(404).json({ error: "contract_not_found" });
    }
    return res.json(contract);
  });

  app.get("/events/:invocationId", (req, res) => {
    if (!isAuthorized(req, config.invocationToken, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const events = eventStore.list(req.params.invocationId);
    return res.json({ events });
  });

  app.post("/compensate/:invocationId", async (req, res) => {
    if (!isAuthorized(req, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const invocationId = req.params.invocationId;
    const events = eventStore.list(invocationId);
    const violationEvent = events.find((event) => event.event_type === "VIOLATION_DETECTED");
    if (!violationEvent) {
      return res.status(404).json({ error: "violation_not_found" });
    }
    const contractName = String(violationEvent.details.contract_name || "");
    const contractVersion = String(violationEvent.details.contract_version || "");
    const contract = contractStore.get(contractName, contractVersion);
    if (!contract) {
      return res.status(404).json({ error: "contract_not_found" });
    }
    const violationType = violationEvent.details.violation_type as ViolationType;
    const context = (violationEvent.details.context as Record<string, unknown>) ?? {};
    const result = await runCompensation(contract, invocationId, violationType, context, eventStore);
    return res.json({ status: result.unresolved ? "UNRESOLVED_COMPENSATION" : "COMPENSATED" });
  });

  app.post("/invoke/:contractName/:version", async (req, res) => {
    if (!isAuthorized(req, config.invocationToken, config.adminToken)) {
      return res.status(401).json({ error: "unauthorized" });
    }

    const envelope = req.body as InvocationEnvelope;
    const invocationId = isUuid(envelope?.invocation_id) ? envelope.invocation_id : crypto.randomUUID();
    const callerId = String(envelope?.caller_id || "unknown");
    eventStore.append(invocationId, "INVOCATION_RECEIVED", {
      contract_name: req.params.contractName,
      contract_version: req.params.version,
      caller_id: callerId,
      callee_id: envelope?.callee_id ?? "",
      context: envelope?.context ?? {}
    });

    if (!rateLimiter.allow(callerId)) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "rate_limited" });
      return res.status(429).json({ error: "rate_limited", invocation_id: invocationId });
    }

    const contract = contractStore.get(req.params.contractName, req.params.version);
    if (!contract) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "contract_not_found" });
      return res.status(404).json({ error: "contract_not_found", invocation_id: invocationId });
    }

    const now = Date.now();
    if (contract.valid_from && now < new Date(contract.valid_from).getTime()) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "contract_not_active" });
      return res.status(412).json({ error: "contract_not_active", invocation_id: invocationId });
    }
    if (contract.valid_to && now > new Date(contract.valid_to).getTime()) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "contract_expired" });
      return res.status(412).json({ error: "contract_expired", invocation_id: invocationId });
    }

    if (contract.transport !== "http+json") {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "transport_not_supported" });
      return res.status(501).json({ error: "transport_not_supported", invocation_id: invocationId });
    }

    const envelopeValidation = validateEnvelope(envelope);
    if (!envelopeValidation.valid) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", {
        reason: "invalid_envelope",
        details: envelopeValidation.errors
      });
      return res
        .status(400)
        .json({ error: "invalid_envelope", details: envelopeValidation.errors, invocation_id: invocationId });
    }

    if (envelope.contract_name && envelope.contract_name !== contract.name) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "contract_name_mismatch" });
      return res.status(409).json({ error: "contract_name_mismatch", invocation_id: invocationId });
    }

    if (envelope.contract_version && envelope.contract_version !== contract.version) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "contract_version_mismatch" });
      return res.status(409).json({ error: "contract_version_mismatch", invocation_id: invocationId });
    }

    if (contract.allowed_callees) {
      if (!envelope.callee_id) {
        eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "callee_id_required" });
        return res.status(400).json({ error: "callee_id_required", invocation_id: invocationId });
      }
      if (!contract.allowed_callees.includes(envelope.callee_id)) {
        eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "callee_not_allowed" });
        return res.status(403).json({ error: "callee_not_allowed", invocation_id: invocationId });
      }
    }

    const contentType = String(req.headers["content-type"] || "application/json");
    if (!contract.inputs.allowed_content_types.some((allowed) => contentType.includes(allowed))) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "unsupported_content_type" });
      return res.status(415).json({ error: "unsupported_content_type", invocation_id: invocationId });
    }

    const context = envelope.context ?? {};
    const missingContext = contract.inputs.required_context.filter((key) => !(key in context));
    const missingTrace = contract.observability.trace_requirements.required_context_keys.filter(
      (key) => !(key in context)
    );
    if (missingContext.length || missingTrace.length) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", {
        reason: "missing_context",
        details: { missing_context: missingContext, missing_trace: missingTrace }
      });
      return res.status(400).json({
        error: "missing_context",
        details: { missing_context: missingContext, missing_trace: missingTrace },
        invocation_id: invocationId
      });
    }

    const requiredHeaders = contract.caller_identity_propagation?.required_headers ?? [];
    const missingHeaders = requiredHeaders.filter((header) => !req.headers[String(header).toLowerCase()]);
    if (missingHeaders.length) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", {
        reason: "missing_identity_headers",
        details: { missingHeaders }
      });
      return res
        .status(400)
        .json({ error: "missing_identity_headers", details: { missingHeaders }, invocation_id: invocationId });
    }
    const requiredClaims = contract.caller_identity_propagation?.required_claims ?? [];
    if (requiredClaims.length) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", {
        reason: "required_claims_not_supported"
      });
      return res.status(501).json({ error: "required_claims_not_supported", invocation_id: invocationId });
    }

    if (contract.idempotency.idempotency_key_required && !envelope.idempotency_key) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "idempotency_key_required" });
      return res.status(400).json({ error: "idempotency_key_required", invocation_id: invocationId });
    }

    const payloadSize = computeJsonSizeBytes(envelope.request_payload);
    const payloadDepth = computeMaxDepth(envelope.request_payload);
    if (payloadSize > contract.inputs.size_limits.max_bytes) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "input_size_exceeded" });
      return res.status(413).json({ error: "input_size_exceeded", invocation_id: invocationId });
    }
    if (payloadDepth > contract.inputs.size_limits.max_depth) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "input_depth_exceeded" });
      return res.status(413).json({ error: "input_depth_exceeded", invocation_id: invocationId });
    }

    const inputValidator = getValidator(inputValidatorCache, contract, "input");
    if (!(inputValidator(envelope.request_payload) as boolean)) {
      eventStore.append(invocationId, "INVOCATION_REJECTED", {
        reason: "input_schema_violation",
        details: inputValidator.errors ?? []
      });
      return res
        .status(400)
        .json({ error: "input_schema_violation", details: inputValidator.errors, invocation_id: invocationId });
    }

    if (envelope.idempotency_key) {
      const cached = idempotencyStore.get(contract.name, contract.version, envelope.idempotency_key);
      if (cached) {
        const age = Date.now() - new Date(cached.timestamp).getTime();
        if (age <= contract.idempotency.idempotency_window_ms) {
          if (contract.idempotency.dedupe_behavior === "reject") {
            eventStore.append(invocationId, "INVOCATION_REJECTED", { reason: "idempotency_conflict" });
            return res.status(409).json({ error: "idempotency_conflict", invocation_id: invocationId });
          }
          eventStore.append(invocationId, "IDEMPOTENCY_CACHE_HIT", { idempotency_key: envelope.idempotency_key });
          eventStore.append(invocationId, "INVOCATION_COMPLETED", { outcome: cached.outcome, cached: true });
          void emitReceipt(config.aaapEndpoint, {
            invocation_id: invocationId,
            contract_name: contract.name,
            contract_version: contract.version,
            outcome: cached.outcome,
            cached: true
          });
          return res.json({
            invocation_id: invocationId,
            contract_name: contract.name,
            contract_version: contract.version,
            outcome: cached.outcome,
            response_payload: cached.response_payload
          } satisfies GatewayResponse);
        }
      }
    }

    eventStore.append(invocationId, "INPUT_VALIDATED", { size_bytes: payloadSize, depth: payloadDepth });

    const result = await invokeCallee(
      contract,
      envelope,
      eventStore,
      config.gatewayInternalToken,
      outputValidatorCache
    );

    if (result.kind === "violation" && result.violation) {
      eventStore.append(invocationId, "VIOLATION_DETECTED", {
        violation_type: result.violation.type,
        message: result.violation.message,
        contract_name: contract.name,
        contract_version: contract.version,
        context
      });

      const compensationResult = await runCompensation(
        contract,
        invocationId,
        result.violation.type,
        buildCompensationContext(contract, envelope),
        eventStore
      );

      eventStore.append(invocationId, "INVOCATION_COMPLETED", {
        outcome: compensationResult.unresolved ? "UNRESOLVED_COMPENSATION" : "VIOLATION",
        violation_type: result.violation.type
      });

      const response: GatewayResponse = {
        invocation_id: invocationId,
        contract_name: contract.name,
        contract_version: contract.version,
        outcome: compensationResult.unresolved ? "UNRESOLVED_COMPENSATION" : "VIOLATION",
        violation: result.violation
      };
      void emitReceipt(config.aaapEndpoint, {
        invocation_id: invocationId,
        contract_name: contract.name,
        contract_version: contract.version,
        outcome: response.outcome,
        violation_type: result.violation.type
      });
      return res.status(502).json(response);
    }

    const outcome = mapOutcome(result.classification);
    const response: GatewayResponse = {
      invocation_id: invocationId,
      contract_name: contract.name,
      contract_version: contract.version,
      outcome,
      response_payload: result.responsePayload
    };

    if (envelope.idempotency_key) {
      idempotencyStore.set({
        contract_name: contract.name,
        contract_version: contract.version,
        idempotency_key: envelope.idempotency_key,
        timestamp: new Date().toISOString(),
        outcome,
        response_payload: result.responsePayload
      });
    }

    eventStore.append(invocationId, "INVOCATION_COMPLETED", { outcome });
    void emitReceipt(config.aaapEndpoint, {
      invocation_id: invocationId,
      contract_name: contract.name,
      contract_version: contract.version,
      outcome
    });
    return res.json(response);
  });

  return app;
}

function mapOutcome(classification?: OutputClassification): GatewayResponse["outcome"] {
  switch (classification) {
    case "success":
      return "SUCCESS";
    case "retryable_error":
      return "RETRYABLE_ERROR";
    case "terminal_error":
      return "TERMINAL_ERROR";
    default:
      return "TERMINAL_ERROR";
  }
}

function validateEnvelope(envelope: InvocationEnvelope): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!envelope.invocation_id || !isUuid(envelope.invocation_id)) {
    errors.push("invocation_id must be a UUID");
  }
  if (!envelope.caller_id) {
    errors.push("caller_id is required");
  }
  if (!envelope.callee_url) {
    errors.push("callee_url is required");
  }
  if (envelope.request_payload === undefined) {
    errors.push("request_payload is required");
  }
  if (!envelope.context) {
    errors.push("context is required");
  }
  return { valid: errors.length === 0, errors };
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isAuthorized(req: express.Request, ...tokens: string[]): boolean {
  const auth = String(req.headers.authorization || "");
  if (!auth.startsWith("Bearer ")) {
    return false;
  }
  const token = auth.slice("Bearer ".length);
  return tokens.includes(token);
}

function getValidator(
  cache: Map<string, Ajv.ValidateFunction>,
  contract: CacpContract,
  kind: "input" | "output"
): Ajv.ValidateFunction {
  const key = `${contract.name}@${contract.version}:${kind}`;
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }
  const schema = kind === "input" ? contract.inputs.input_schema : contract.outputs.output_schema;
  const validator = ajv.compile(schema);
  cache.set(key, validator);
  return validator;
}

async function invokeCallee(
  contract: CacpContract,
  envelope: InvocationEnvelope,
  eventStore: EventStore,
  gatewayToken: string,
  outputValidatorCache: Map<string, Ajv.ValidateFunction>
): Promise<CallResult> {
  const maxAttempts = contract.retry_policy.max_attempts;
  const outputValidator = getValidator(outputValidatorCache, contract, "output");
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    eventStore.append(envelope.invocation_id, "DISPATCHED_TO_CALLEE", {
      attempt,
      callee_url: envelope.callee_url
    });

    const result = await callCallee(contract, envelope, gatewayToken, outputValidator);

    if (result.kind === "violation") {
      if (result.violation && shouldRetry(contract.retry_policy, result.violation.type) && attempt < maxAttempts) {
        const delay = computeBackoff(contract.retry_policy, attempt);
        await sleep(delay);
        continue;
      }
      return result;
    }

    eventStore.append(envelope.invocation_id, "CALLEE_RESPONSE_RECEIVED", {
      attempt,
      status_code: result.statusCode,
      classification: result.classification
    });
    eventStore.append(envelope.invocation_id, "OUTPUT_VALIDATED", {
      attempt,
      classification: result.classification
    });

    if (result.classification === "retryable_error" && shouldRetry(contract.retry_policy, "RETRYABLE_STATUS")) {
      if (attempt < maxAttempts) {
        const delay = computeBackoff(contract.retry_policy, attempt);
        await sleep(delay);
        continue;
      }
    }

    return result;
  }

  return {
    kind: "violation",
    violation: {
      type: "TIMEOUT_VIOLATION",
      message: "retry attempts exhausted"
    }
  };
}

async function callCallee(
  contract: CacpContract,
  envelope: InvocationEnvelope,
  gatewayToken: string,
  outputValidator: Ajv.ValidateFunction
): Promise<CallResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), contract.timeout_ms);
  try {
    const response = await fetch(envelope.callee_url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-cacp-invocation-id": envelope.invocation_id,
        "x-cacp-contract": `${contract.name}@${contract.version}`,
        "x-cacp-gateway-token": gatewayToken,
        ...(envelope.idempotency_key ? { "idempotency-key": envelope.idempotency_key } : {})
      },
      body: JSON.stringify(envelope.request_payload),
      signal: controller.signal
    });

    if (response.status >= 500 || response.status === 429) {
      return {
        kind: "violation",
        violation: {
          type: "UNAVAILABLE_VIOLATION",
          message: `callee returned ${response.status}`,
          details: { status_code: response.status }
        }
      };
    }

    const rawText = await response.text();
    if (Buffer.byteLength(rawText) > contract.outputs.max_output_bytes) {
      return {
        kind: "violation",
        violation: {
          type: "OUTPUT_SCHEMA_VIOLATION",
          message: "output size exceeds max_output_bytes"
        }
      };
    }

    let body: unknown = undefined;
    try {
      body = rawText ? JSON.parse(rawText) : null;
    } catch {
      return {
        kind: "violation",
        violation: { type: "OUTPUT_SCHEMA_VIOLATION", message: "response is not valid JSON" }
      };
    }

    if (String(response.headers.get("x-cacp-partial-work") || "").toLowerCase() === "true") {
      return {
        kind: "violation",
        violation: {
          type: "PARTIAL_WORK_VIOLATION",
          message: "callee indicated partial work"
        }
      };
    }

    if (body && typeof body === "object" && (body as Record<string, unknown>).partial_work === true) {
      return {
        kind: "violation",
        violation: {
          type: "PARTIAL_WORK_VIOLATION",
          message: "callee response indicates partial work"
        }
      };
    }

    if (!(outputValidator(body) as boolean)) {
      return {
        kind: "violation",
        violation: {
          type: "OUTPUT_SCHEMA_VIOLATION",
          message: "output schema validation failed",
          details: { errors: outputValidator.errors }
        }
      };
    }

    const semantics = evaluateSemantics(body, contract.outputs.output_semantics);
    if (!semantics.ok) {
      if (shouldRetry(contract.retry_policy, "SEMANTIC_VIOLATION")) {
        return {
          kind: "violation",
          violation: {
            type: "SEMANTIC_VIOLATION",
            message: "semantic validation failed",
            details: { violations: semantics.violations }
          }
        };
      }
      return {
        kind: "violation",
        violation: {
          type: "SEMANTIC_VIOLATION",
          message: "semantic validation failed",
          details: { violations: semantics.violations }
        }
      };
    }

    return {
      kind: "response",
      classification: semantics.classification,
      responsePayload: body,
      statusCode: response.status
    };
  } catch (err) {
    const error = err as Error;
    if (error.name === "AbortError") {
      return {
        kind: "violation",
        violation: {
          type: "TIMEOUT_VIOLATION",
          message: "callee timed out"
        }
      };
    }
    return {
      kind: "violation",
      violation: {
        type: "UNAVAILABLE_VIOLATION",
        message: "callee unavailable",
        details: { error: error.message }
      }
    };
  } finally {
    clearTimeout(timeout);
  }
}

function shouldRetry(policy: CacpContract["retry_policy"], reason: ViolationType | "RETRYABLE_STATUS"): boolean {
  if (reason === "TIMEOUT_VIOLATION") {
    return policy.retry_on.includes("TIMEOUT");
  }
  if (reason === "UNAVAILABLE_VIOLATION") {
    return (
      policy.retry_on.includes("UNAVAILABLE") ||
      policy.retry_on.includes("HTTP_5XX") ||
      policy.retry_on.includes("HTTP_429")
    );
  }
  if (reason === "OUTPUT_SCHEMA_VIOLATION") {
    return policy.retry_on.includes("OUTPUT_SCHEMA_VIOLATION");
  }
  if (reason === "SEMANTIC_VIOLATION") {
    return policy.retry_on.includes("SEMANTIC_VIOLATION");
  }
  if (reason === "RETRYABLE_STATUS") {
    return policy.retry_on.includes("RETRYABLE_STATUS");
  }
  return false;
}

function computeBackoff(policy: CacpContract["retry_policy"], attempt: number): number {
  let delay = 0;
  if (policy.backoff.type === "constant") {
    delay = policy.backoff.base_ms;
  } else {
    delay = policy.backoff.base_ms * Math.pow(2, attempt - 1);
  }
  delay = Math.min(delay, policy.backoff.max_ms);
  if (policy.jitter.enabled) {
    const deterministicJitter = Math.floor((policy.jitter.min_ms + policy.jitter.max_ms) / 2);
    delay += deterministicJitter;
  }
  return delay;
}

function buildCompensationContext(contract: CacpContract, envelope: InvocationEnvelope): Record<string, unknown> {
  return {
    invocation_id: envelope.invocation_id,
    contract_name: contract.name,
    contract_version: contract.version,
    caller_id: envelope.caller_id,
    callee_id: envelope.callee_id ?? "",
    request_payload: envelope.request_payload,
    context: envelope.context
  };
}

async function emitReceipt(endpoint: string | undefined, receipt: Record<string, unknown>): Promise<void> {
  if (!endpoint) {
    return;
  }
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(receipt)
    });
  } catch {
    // best-effort only; enforcement must not depend on receipts
  }
}
