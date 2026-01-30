import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createGatewayApp } from "../src/gateway/app.js";
import { createCalleeApp } from "../demo/callee_agent_mock/server.js";

const adminToken = "admin-test-token";
const invocationToken = "invocation-test-token";
const gatewayInternalToken = "gateway-internal";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cacp-test-"));

const contract = JSON.parse(
  fs.readFileSync(path.resolve("examples", "contract.valid.json"), "utf8")
);

const gatewayApp = createGatewayApp({
  dataDir,
  invocationToken,
  adminToken,
  gatewayInternalToken,
  rateLimit: { windowMs: 60000, maxRequests: 100 }
});

const calleeApp = createCalleeApp();
const calleeServer = calleeApp.listen(0);
const calleePort = (calleeServer.address() as any).port;

beforeAll(async () => {
  await request(gatewayApp)
    .post("/contracts/register")
    .set("Authorization", `Bearer ${adminToken}`)
    .send(contract)
    .expect(201);
});

afterAll(async () => {
  calleeServer.close();
});

function baseEnvelope() {
  return {
    contract_name: contract.name,
    contract_version: contract.version,
    caller_id: "test-caller",
    callee_id: "mock-callee",
    callee_url: `http://localhost:${calleePort}/work?mode=success`,
    idempotency_key: `idem-${Date.now()}`,
    request_payload: { order_id: "order-1", amount: 42, currency: "USD" },
    context: {
      trace_id: "trace-1",
      span_id: "span-1",
      parent_span_id: "span-root",
      user_id: "user-1"
    }
  };
}

describe("gateway integration", () => {
  it("handles success path", async () => {
    const res = await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send({ ...baseEnvelope(), invocation_id: crypto.randomUUID() })
      .expect(200);
    expect(res.body.outcome).toBe("SUCCESS");
  });

  it("triggers compensation on timeout", async () => {
    const invocationId = crypto.randomUUID();
    const envelope = {
      ...baseEnvelope(),
      invocation_id: invocationId,
      callee_url: `http://localhost:${calleePort}/work?mode=timeout`
    };
    const res = await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send(envelope)
      .expect(502);
    expect(res.body.outcome).toBe("VIOLATION");

    const eventsRes = await request(gatewayApp)
      .get(`/events/${invocationId}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .expect(200);
    const eventTypes = eventsRes.body.events.map((event: any) => event.event_type);
    expect(eventTypes).toContain("COMPENSATION_STARTED");
    const dispatches = eventTypes.filter((eventType: string) => eventType === "DISPATCHED_TO_CALLEE");
    expect(dispatches.length).toBe(contract.retry_policy.max_attempts);
  });

  it("triggers compensation on invalid output", async () => {
    const invocationId = crypto.randomUUID();
    const envelope = {
      ...baseEnvelope(),
      invocation_id: invocationId,
      callee_url: `http://localhost:${calleePort}/work?mode=invalid_output`
    };
    const res = await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send(envelope)
      .expect(502);
    expect(res.body.outcome).toBe("VIOLATION");
  });

  it("honors idempotency cache", async () => {
    const invocationId = crypto.randomUUID();
    const idempotencyKey = "idem-same";
    const envelope = {
      ...baseEnvelope(),
      invocation_id: invocationId,
      idempotency_key: idempotencyKey
    };
    const first = await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send(envelope)
      .expect(200);
    const second = await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send({ ...envelope, invocation_id: crypto.randomUUID() })
      .expect(200);
    expect(second.body.outcome).toBe(first.body.outcome);
  });

  it("rejects mismatched contract version", async () => {
    await request(gatewayApp)
      .post(`/invoke/${contract.name}/9.9.9`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send({ ...baseEnvelope(), invocation_id: crypto.randomUUID() })
      .expect(404);
  });

  it("rejects disallowed callee_id", async () => {
    await request(gatewayApp)
      .post(`/invoke/${contract.name}/${contract.version}`)
      .set("Authorization", `Bearer ${invocationToken}`)
      .send({ ...baseEnvelope(), invocation_id: crypto.randomUUID(), callee_id: "evil-callee" })
      .expect(403);
  });
});

describe("adversarial", () => {
  it("rejects direct callee calls without gateway token", async () => {
    const res = await request(calleeApp).post("/work").send({ hello: "world" }).expect(403);
    expect(res.body.status).toBe("terminal_error");
  });
});
