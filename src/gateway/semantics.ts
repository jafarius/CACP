import { OutputClassification, OutputSemantics } from "./types.js";
import { getByPath } from "./utils.js";

export interface SemanticsResult {
  ok: boolean;
  violations: string[];
  classification: OutputClassification;
}

export function evaluateSemantics(payload: unknown, semantics: OutputSemantics): SemanticsResult {
  const violations: string[] = [];

  if (semantics.required_fields) {
    for (const field of semantics.required_fields) {
      if (getByPath(payload, field) === undefined) {
        violations.push(`missing required field: ${field}`);
      }
    }
  }

  if (semantics.field_constraints) {
    for (const constraint of semantics.field_constraints) {
      const value = getByPath(payload, constraint.field);
      if (constraint.one_of && !constraint.one_of.includes(String(value))) {
        violations.push(`field ${constraint.field} not in allowed set`);
      }
      if (constraint.regex && typeof value === "string") {
        const re = new RegExp(constraint.regex);
        if (!re.test(value)) {
          violations.push(`field ${constraint.field} does not match regex`);
        }
      }
    }
  }

  if (semantics.conditional_requirements) {
    for (const rule of semantics.conditional_requirements) {
      const actual = getByPath(payload, rule.if.field);
      if (actual === rule.if.equals) {
        for (const required of rule.then_require) {
          if (getByPath(payload, required) === undefined) {
            violations.push(`conditional missing field: ${required}`);
          }
        }
        if (rule.then_forbid) {
          for (const forbidden of rule.then_forbid) {
            if (getByPath(payload, forbidden) !== undefined) {
              violations.push(`conditional forbidden field present: ${forbidden}`);
            }
          }
        }
      }
    }
  }

  const statusValue = getByPath(payload, semantics.status_field);
  let classification: OutputClassification = "unknown";
  if (semantics.classifications.success.includes(String(statusValue))) {
    classification = "success";
  } else if (semantics.classifications.retryable_error.includes(String(statusValue))) {
    classification = "retryable_error";
  } else if (semantics.classifications.terminal_error.includes(String(statusValue))) {
    classification = "terminal_error";
  } else {
    violations.push(`status value not classified: ${String(statusValue)}`);
  }

  return { ok: violations.length === 0, violations, classification };
}
