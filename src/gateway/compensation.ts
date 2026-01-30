import { CompensationAction, CacpContract, ViolationType } from "./types.js";
import { EventStore } from "./eventStore.js";
import { getByPath, interpolateTemplate, sleep } from "./utils.js";

interface CompensationResult {
  success: boolean;
  unresolved: boolean;
}

type CompensationFailureReason = "TIMEOUT" | "UNAVAILABLE" | "HTTP_5XX" | "HTTP_429" | "OTHER";

export async function runCompensation(
  contract: CacpContract,
  invocationId: string,
  violation: ViolationType,
  context: Record<string, unknown>,
  eventStore: EventStore
): Promise<CompensationResult> {
  eventStore.append(invocationId, "COMPENSATION_STARTED", { violation });
  const deadline = Date.now() + contract.compensation.compensation_deadline_ms;

  if (!contract.compensation.compensation_required) {
    eventStore.append(invocationId, "COMPENSATION_SKIPPED", { reason: "compensation_not_required" });
    return { success: true, unresolved: false };
  }

  if (!contract.compensation.compensation_triggers.includes(violation)) {
    eventStore.append(invocationId, "COMPENSATION_SKIPPED", {
      reason: "violation_not_in_triggers",
      violation
    });
    return { success: false, unresolved: true };
  }

  for (const action of contract.compensation.compensation_actions) {
    if (Date.now() > deadline) {
      eventStore.append(invocationId, "COMPENSATION_DEADLINE_EXCEEDED", {
        action_id: action.action_id
      });
      return { success: false, unresolved: true };
    }
    const result = await executeAction(action, invocationId, context, eventStore);
    if (!result) {
      eventStore.append(invocationId, "COMPENSATION_ACTION_FAILED", {
        action_id: action.action_id,
        action_type: action.action_type
      });
      await executeEscalation(action, invocationId, context, eventStore);
      return { success: false, unresolved: true };
    }
    eventStore.append(invocationId, "COMPENSATION_ACTION_SUCCEEDED", {
      action_id: action.action_id,
      action_type: action.action_type
    });
  }

  eventStore.append(invocationId, "COMPENSATION_COMPLETED", {});
  return { success: true, unresolved: false };
}

async function executeAction(
  action: CompensationAction,
  invocationId: string,
  context: Record<string, unknown>,
  eventStore: EventStore
): Promise<boolean> {
  const preparedInput = interpolateTemplate(action.input, context) as Record<string, unknown>;
  const maxAttempts = action.retry_policy.max_attempts;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await callTarget(action, preparedInput, invocationId, context);
    if (result.success) {
      return true;
    }
    const canRetry = attempt < maxAttempts && shouldRetryCompensation(action.retry_policy, result.reason);
    if (canRetry) {
      eventStore.append(invocationId, "COMPENSATION_ACTION_RETRY", {
        action_id: action.action_id,
        attempt,
        reason: result.reason
      });
      const delay = computeBackoff(action.retry_policy, attempt);
      await sleep(delay);
    } else {
      return false;
    }
  }
  return false;
}

async function executeEscalation(
  action: CompensationAction,
  invocationId: string,
  context: Record<string, unknown>,
  eventStore: EventStore
): Promise<void> {
  const escalation = action.failure_escalation;
  if (!escalation || escalation.action_type === "NONE") {
    return;
  }
  const payload = interpolateTemplate(escalation.input ?? {}, context) as Record<string, unknown>;
  const response = await callHttpTarget(escalation.target, payload, 5000, undefined);
  eventStore.append(invocationId, "COMPENSATION_ESCALATION", {
    action_id: action.action_id,
    escalation_action_type: escalation.action_type,
    success: response.success
  });
}

async function callTarget(
  action: CompensationAction,
  payload: Record<string, unknown>,
  invocationId: string,
  context: Record<string, unknown>
): Promise<{ success: boolean; reason: CompensationFailureReason }> {
  const idempotencyKey = action.idempotency.required
    ? String(interpolateTemplate(action.idempotency.key_template, { ...context, invocation_id: invocationId }))
    : undefined;
  const response = await callHttpTarget(action.target, payload, action.timeout_ms, idempotencyKey);

  if (!response.ok) {
    return { success: false, reason: response.errorType ?? "UNAVAILABLE" };
  }

  if (action.success_condition.type === "http_status") {
    const allowed = action.success_condition.http_status_in ?? [200, 201, 202, 204];
    return {
      success: allowed.includes(response.status ?? 0),
      reason: response.status === 429 ? "HTTP_429" : response.status && response.status >= 500 ? "HTTP_5XX" : "OTHER"
    };
  }

  if (action.success_condition.type === "json_field_equals") {
    const value = getByPath(response.body, action.success_condition.json_field ?? "");
    return {
      success: value === action.success_condition.equals,
      reason: response.status === 429 ? "HTTP_429" : response.status && response.status >= 500 ? "HTTP_5XX" : "OTHER"
    };
  }

  return { success: false, reason: "OTHER" };
}

async function callHttpTarget(
  target: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
  idempotencyKey?: string
): Promise<{ ok: boolean; status?: number; body?: unknown; errorType?: CompensationFailureReason }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {})
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { ok: true, status: response.status, body: parsed };
  } catch (err) {
    const name = (err as Error).name;
    if (name === "AbortError") {
      return { ok: false, errorType: "TIMEOUT" };
    }
    return { ok: false, errorType: "UNAVAILABLE" };
  } finally {
    clearTimeout(timeout);
  }
}

function shouldRetryCompensation(policy: CompensationAction["retry_policy"], reason: CompensationFailureReason): boolean {
  if (reason === "TIMEOUT") {
    return policy.retry_on.includes("TIMEOUT");
  }
  if (reason === "UNAVAILABLE") {
    return policy.retry_on.includes("UNAVAILABLE");
  }
  if (reason === "HTTP_5XX") {
    return policy.retry_on.includes("HTTP_5XX");
  }
  if (reason === "HTTP_429") {
    return policy.retry_on.includes("HTTP_429");
  }
  return false;
}

function computeBackoff(policy: CompensationAction["retry_policy"], attempt: number): number {
  let delay = 0;
  if (policy.backoff.type === "constant") {
    delay = policy.backoff.base_ms;
  } else {
    delay = policy.backoff.base_ms * Math.pow(2, attempt - 1);
  }
  delay = Math.min(delay, policy.backoff.max_ms);
  if (policy.jitter.enabled) {
    const min = policy.jitter.min_ms;
    const max = policy.jitter.max_ms;
    const deterministicJitter = Math.floor((min + max) / 2);
    delay += deterministicJitter;
  }
  return delay;
}
