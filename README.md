# CACP Reference Implementation

Cross-Agent Contract Protocol (CACP) enforces contracts for agent-to-agent RPC calls via a deterministic gateway. Contracts define inputs, outputs, timeouts, retries, and mandatory compensation. The gateway validates and enforces those contracts even if agents misbehave.

## Quickstart

### 1) Install dependencies
```
npm install
```

### 2) Start the gateway
```
$env:CACP_GATEWAY_TOKEN = "dev-token"
$env:CACP_ADMIN_TOKEN = "dev-admin-token"
$env:CACP_GATEWAY_INTERNAL_TOKEN = "gateway-internal"

npm run dev:gateway
```

### 3) Start the mock callee
```
$env:CACP_GATEWAY_INTERNAL_TOKEN = "gateway-internal"

npm run demo:callee
```

### 4) Register the example contract
```
node -e "fetch('http://localhost:3000/contracts/register',{method:'POST',headers:{'authorization':'Bearer dev-admin-token','content-type':'application/json'},body:require('fs').readFileSync('examples/contract.valid.json','utf8')}).then(r=>r.text()).then(console.log)"
```

### 5) Run the demo scenarios
```
npm run demo:caller
```

### 6) View events
```
node -e "fetch('http://localhost:3000/events/<invocation_id>',{headers:{authorization:'Bearer dev-token'}}).then(r=>r.text()).then(console.log)"
```

## Tests

Node tests (vitest):
```
npm test
```

Python SDK tests (pytest):
```
cd python-sdk
python -m pytest
```

## Docs
- Protocol specification: `docs/cacp-rfc.md`
- Threat model: `docs/threat-model.md`
- Limitations: `docs/limitations.md`
- Roadmap: `docs/roadmap.md`

## SDKs
- Node SDK: `src/sdk/index.ts`
- Python SDK: `python-sdk/cacp_sdk/client.py`

## Notes
- The gateway is the enforcement point. Callers should not bypass it for non-trivial contracts.
- Hedging policy is rejected in this reference build.
- If `CACP_AAAP_ENDPOINT` is set, the gateway emits a best-effort receipt per invocation.
