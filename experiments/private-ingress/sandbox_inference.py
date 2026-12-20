"""Experiment B. Run inside the test sandbox. No sign-in or model credential in this process."""

import http.client
import ipaddress
import json
import socket
import ssl
import sys
from datetime import timezone
from email.utils import parsedate_to_datetime
from uuid import uuid4


def probe(host, expected_ip, sample):
    if not ipaddress.ip_address(expected_ip).is_private or {
        r[4][0] for r in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    } != {expected_ip}:
        raise RuntimeError("Unexpected private DNS result")
    client = http.client.HTTPSConnection(host, context=ssl.create_default_context(), timeout=40)
    fresh = str(uuid4())
    payload = {
        "model": "gpt-5-nano",
        "input": "Return only OK. " + "green " * sample,
        "store": False,
        "max_output_tokens": 96,
        "reasoning": {"effort": "minimal"},
    }
    try:
        client.connect()
        if client.sock.getpeername()[0] != expected_ip:
            raise RuntimeError("Unexpected destination")
        tls = client.sock.version()
        client.request(
            "POST",
            "/openai/v1/responses",
            body=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json", "x-ms-client-request-id": fresh},
        )
        resp = client.getresponse()
        ids = {
            k: resp.getheader(k)
            for k in ("apim-request-id", "x-request-id", "x-ms-request-id")
            if resp.getheader(k)
        }
        row = dict(
            status=resp.status,
            time=parsedate_to_datetime(resp.getheader("date")).astimezone(timezone.utc).isoformat(),
            ids=ids,
            client_id=fresh,
            tls=tls,
            private_peer=True,
        )
        if resp.status == 200:
            data = json.load(resp)
            usage = data["usage"]
            row.update(
                input=usage["input_tokens"],
                output=usage["output_tokens"],
                total=usage["total_tokens"],
                completed=data.get("status") == "completed",
                cached=(usage.get("input_tokens_details") or {}).get("cached_tokens", 0),
            )
        return row
    finally:
        client.close()


if __name__ == "__main__":
    print(json.dumps(probe(sys.argv[1], sys.argv[2], int(sys.argv[3]))))
