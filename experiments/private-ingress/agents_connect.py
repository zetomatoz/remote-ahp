"""Prepare a freshly staged delegated task without issuing any managed-identity model requests."""

import os
from pathlib import Path
from attribution import verify
from desktop_toolbox import services_ip
from model import apply, inference, setup_tool, child
from sandbox_user import policy
from task import Task, locked, check


def connect(task_name="delegated", *, before_transport=None):
    os.umask(0o077)
    root = Path(os.environ["TRIALDIR"])
    with locked(root):
        t = Task(root)
        t.select(task_name)
        check(
            t.rec["phase"] == "staged" and not t.rec["principal"] and t.vnet == os.environ["FOUNDRY"],
            "Need the dedicated staged task",
        )
        sid = t.check_host()
        verify(t.sub, t.rg, t.vnet)
        pe = t.azure("network", "private-endpoint", "show", "-g", t.rg, "-n", t.vnet)
        ip = services_ip(t.azure("network", "nic", "show", "--ids", pe["networkInterfaces"][0]["id"]), t.vnet)
        host = t.vnet + ".services.ai.azure.com"
        check(not t.list(t.name)[0]["egressPolicy"].get("rules"), "Expected idle egress")
        t.remote(
            sid,
            """set -eu
cd /opt/acawss
docker exec acawss-dotnet cat /tmp/aca.crt | cmp /usr/local/share/ca-certificates/adc-proxy-ca.crt -
docker exec acawss-dotnet sh -ec '
 install -m 644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
 update-ca-certificates >/tmp/test-ca.log 2>&1'
docker exec acawss-dotnet /usr/sbin/sshd -t -f /opt/acawss/dev-sshd_config
""",
        )
        try:
            apply(t, sid, policy(host))
            check(
                child(
                    t,
                    sid,
                    f"import socket; print(set(x[4][0] for x in socket.getaddrinfo({host!r},443))=={{{ip!r}}})",
                ).strip()
                == "True",
                "Private DNS mismatch",
            )
            check(inference(t, sid).startswith(("401 ", "403 ")), "Expected anonymous denial")
            setup_tool(t, sid)
        finally:
            apply(t, sid, {"defaultAction": "Deny", "trafficInspection": "Full", "rules": []})
        path = Path(os.environ["TRACKDIR"])
        (path / "target").write_text(sid)
        (path / "ip").write_text(ip)
        print("Private DNS, anonymous denial, read-only MCP and isolated session configured", flush=True)
        if before_transport is not None:
            before_transport(t, sid, ip)
        t.start_transport(sid)


if __name__ == "__main__":
    connect()
