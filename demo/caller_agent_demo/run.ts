import fs from "fs";
import path from "path";
import { CacpClient } from "../../src/sdk/index.js";

const gatewayUrl = process.env.CACP_GATEWAY_URL || "http://localhost:3000";
const gatewayToken = process.env.CACP_GATEWAY_TOKEN || "dev-token";
const adminToken = process.env.CACP_ADMIN_TOKEN || "dev-admin-token";

const contractPath = path.resolve("examples", "contract.valid.json");
const contract = JSON.parse(fs.readFileSync(contractPath, "utf8"));

const client = new CacpClient({ baseUrl: gatewayUrl, token: gatewayToken, adminToken });

async function main() {
  try {
    await client.registerContract(contract);
    console.log("contract registered");
  } catch (err) {
    console.log("contract registration skipped:", String(err));
  }

  const baseEnvelope = {
    contract_name: contract.name,
    contract_version: contract.version,
    caller_id: "caller-demo",
    callee_id: "mock-callee",
    request_payload: { order_id: "order-123", amount: 1250, currency: "USD" },
    context: {
      trace_id: "trace-demo-001",
      span_id: "span-demo-001",
      parent_span_id: "span-root",
      user_id: "user-42"
    }
  };

  const scenarios = [
    { name: "success", mode: "success" },
    { name: "timeout", mode: "timeout" },
    { name: "invalid_output", mode: "invalid_output" }
  ];

  for (const scenario of scenarios) {
    const envelope = client.createInvocation({
      ...baseEnvelope,
      idempotency_key: client.generateIdempotencyKey(),
      callee_url: `http://localhost:4010/work?mode=${scenario.mode}`
    });

    const result = await client.invokeRaw(contract.name, contract.version, envelope);
    console.log(`scenario=${scenario.name} status=${result.status}`);
    console.log(JSON.stringify(result.body, null, 2));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
