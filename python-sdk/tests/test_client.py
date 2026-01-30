import re
from cacp_sdk import CacpClient


def test_generate_idempotency_key():
    client = CacpClient("http://localhost:3000", "token")
    key = client.generate_idempotency_key()
    assert re.match(r"^[0-9a-f-]{36}$", key)


def test_create_invocation():
    client = CacpClient("http://localhost:3000", "token")
    invocation = client.create_invocation(caller_id="caller", callee_url="http://example.com", request_payload={}, context={})
    assert "invocation_id" in invocation
