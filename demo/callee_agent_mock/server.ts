import express from "express";
import { pathToFileURL } from "url";

export function createCalleeApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  const expectedGatewayToken = process.env.CACP_GATEWAY_INTERNAL_TOKEN || "gateway-internal";

  app.post("/work", async (req, res) => {
    const mode = String(req.query.mode || req.headers["x-demo-mode"] || "success");
    const gatewayToken = req.headers["x-cacp-gateway-token"];
    if (gatewayToken !== expectedGatewayToken) {
      return res.status(403).json({ status: "terminal_error", error: "gateway_token_required" });
    }

    if (mode === "timeout") {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }

    if (mode === "invalid_output") {
      return res.json({ foo: "bar" });
    }

    if (mode === "partial") {
      res.setHeader("x-cacp-partial-work", "true");
      return res.json({ status: "success", partial_work: true });
    }

    if (mode === "retryable") {
      return res.json({ status: "retryable_error", error: { code: "TEMP" } });
    }

    return res.json({ status: "success", data: { processed: true, request: req.body } });
  });

  app.post("/compensate/notify", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/compensate/cancel", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/compensate/fallback", (_req, res) => {
    res.json({ ok: true, fallback: "invoked" });
  });

  return app;
}

const port = Number(process.env.CACP_CALLEE_PORT || 4010);
const isDirectRun = import.meta.url === pathToFileURL(process.argv[1] || "").href;

if (isDirectRun && process.env.CACP_CALLEE_RUN !== "false") {
  const app = createCalleeApp();
  app.listen(port, () => {
    console.log(`Mock callee agent listening on ${port}`);
  });
}
