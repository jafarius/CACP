import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { validateContract } from "../src/gateway/validation.js";
import { evaluateSemantics } from "../src/gateway/semantics.js";

const validContract = JSON.parse(
  fs.readFileSync(path.resolve("examples", "contract.valid.json"), "utf8")
);
const invalidContract = JSON.parse(
  fs.readFileSync(path.resolve("examples", "contract.invalid.json"), "utf8")
);

describe("contract schema validation", () => {
  it("accepts valid contract", () => {
    const result = validateContract(validContract);
    expect(result.valid).toBe(true);
  });

  it("rejects invalid contract", () => {
    const result = validateContract(invalidContract);
    expect(result.valid).toBe(false);
  });
});

describe("semantic classification", () => {
  it("classifies success output", () => {
    const semantics = validContract.outputs.output_semantics;
    const payload = { status: "success", data: { ok: true } };
    const result = evaluateSemantics(payload, semantics);
    expect(result.ok).toBe(true);
    expect(result.classification).toBe("success");
  });

  it("flags semantic violation", () => {
    const semantics = validContract.outputs.output_semantics;
    const payload = { status: "unknown" };
    const result = evaluateSemantics(payload, semantics);
    expect(result.ok).toBe(false);
  });
});
