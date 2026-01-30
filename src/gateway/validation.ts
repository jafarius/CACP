import fs from "fs";
import path from "path";
import Ajv, { ErrorObject } from "ajv";
import addFormats from "ajv-formats";
import { CacpContract } from "./types.js";

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

const schemaPath = path.resolve("schema", "cacp.contract.schema.json");
const rawSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const validateContractSchema = ajv.compile(rawSchema);

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateContract(contract: CacpContract): ValidationResult {
  const errors: string[] = [];
  const schemaValid = validateContractSchema(contract) as boolean;
  if (!schemaValid && validateContractSchema.errors) {
    errors.push(...formatErrors(validateContractSchema.errors));
  }

  if (contract.hedging_policy?.enabled) {
    errors.push("hedging_policy enabled is not supported by this gateway");
  }

  if (contract.valid_from && contract.valid_to) {
    if (new Date(contract.valid_from).getTime() > new Date(contract.valid_to).getTime()) {
      errors.push("valid_from must be before valid_to");
    }
  }

  if (contract.criticality !== "TRIVIAL" && !contract.compensation.compensation_required) {
    if (!contract.compensation.irreversible_allowed) {
      errors.push("compensation_required must be true for non-trivial criticality unless irreversible_allowed");
    }
    if (!contract.compensation.irreversible_escalation_actions?.length) {
      errors.push("irreversible_escalation_actions required when compensation_required is false");
    }
  }

  if (contract.compensation.compensation_required && !contract.compensation.compensation_actions.length) {
    errors.push("compensation_actions must be non-empty when compensation_required is true");
  }

  if (contract.retry_policy.backoff.base_ms > contract.retry_policy.backoff.max_ms) {
    errors.push("retry_policy.backoff.base_ms must be <= max_ms");
  }
  if (contract.retry_policy.jitter.min_ms > contract.retry_policy.jitter.max_ms) {
    errors.push("retry_policy.jitter.min_ms must be <= max_ms");
  }

  const inputSchemaCheck = validateJsonSchema(contract.inputs.input_schema);
  if (!inputSchemaCheck.valid) {
    errors.push("inputs.input_schema is not a valid JSON Schema");
  }
  const outputSchemaCheck = validateJsonSchema(contract.outputs.output_schema);
  if (!outputSchemaCheck.valid) {
    errors.push("outputs.output_schema is not a valid JSON Schema");
  }

  for (const action of contract.compensation.compensation_actions) {
    const actionValidator = ajv.compile(action.input_schema);
    if (!(actionValidator(action.input) as boolean)) {
      errors.push(`compensation action ${action.action_id} input does not match input_schema`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function validateJsonSchema(schema: Record<string, unknown>): ValidationResult {
  try {
    ajv.compile(schema);
    return { valid: true, errors: [] };
  } catch (err) {
    return { valid: false, errors: [String(err)] };
  }
}

function formatErrors(errors: ErrorObject[]): string[] {
  return errors.map((err) => `${err.instancePath || "<root>"} ${err.message || "invalid"}`.trim());
}
