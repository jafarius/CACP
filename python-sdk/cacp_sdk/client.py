import uuid
from typing import Optional

import requests


class CacpClient:
    def __init__(self, base_url: str, token: str, admin_token: Optional[str] = None, timeout: float = 10.0):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.admin_token = admin_token
        self.timeout = timeout
        self.contract_cache: dict[str, dict] = {}

    def register_contract(self, contract: dict) -> dict:
        if not self.admin_token:
            raise ValueError("admin_token required to register contract")
        return self._request("/contracts/register", contract, self.admin_token)

    def get_contract(self, name: str, version: str, force: bool = False) -> dict:
        key = f"{name}@{version}"
        if not force and key in self.contract_cache:
            return self.contract_cache[key]
        contract = self._request(f"/contracts/{name}/{version}", None, self.token, method="GET")
        self.contract_cache[key] = contract
        return contract

    def clear_contract_cache(self) -> None:
        self.contract_cache.clear()

    def create_invocation(self, **kwargs) -> dict:
        invocation = dict(kwargs)
        invocation["invocation_id"] = str(uuid.uuid4())
        return invocation

    def generate_idempotency_key(self) -> str:
        return str(uuid.uuid4())

    def invoke(self, contract_name: str, version: str, envelope: dict) -> dict:
        return self._request(f"/invoke/{contract_name}/{version}", envelope, self.token)

    def invoke_raw(self, contract_name: str, version: str, envelope: dict) -> dict:
        response = requests.post(
            f"{self.base_url}/invoke/{contract_name}/{version}",
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
            json=envelope,
            timeout=self.timeout,
        )
        try:
            body = response.json()
        except ValueError:
            body = response.text
        return {"status": response.status_code, "body": body}

    def get_events(self, invocation_id: str) -> dict:
        return self._request(f"/events/{invocation_id}", None, self.token, method="GET")

    def _request(self, path: str, body: Optional[dict], token: str, method: str = "POST") -> dict:
        url = f"{self.base_url}{path}"
        headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        response = requests.request(method, url, headers=headers, json=body, timeout=self.timeout)
        if not response.ok:
            raise RuntimeError(f"request failed ({response.status_code}): {response.text}")
        return response.json() if response.text else {}
