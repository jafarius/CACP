import { createGatewayApp } from "./app.js";

const port = Number(process.env.CACP_GATEWAY_PORT || 3000);
const dataDir = process.env.CACP_DATA_DIR || "data";
const invocationToken = process.env.CACP_GATEWAY_TOKEN || "dev-token";
const adminToken = process.env.CACP_ADMIN_TOKEN || "dev-admin-token";
const gatewayInternalToken = process.env.CACP_GATEWAY_INTERNAL_TOKEN || "gateway-internal";
const aaapEndpoint = process.env.CACP_AAAP_ENDPOINT;

const app = createGatewayApp({
  dataDir,
  invocationToken,
  adminToken,
  gatewayInternalToken,
  aaapEndpoint,
  rateLimit: {
    windowMs: Number(process.env.CACP_RATE_WINDOW_MS || 60000),
    maxRequests: Number(process.env.CACP_RATE_MAX || 60)
  }
});

app.listen(port, () => {
  console.log(`CACP Gateway listening on port ${port}`);
});
