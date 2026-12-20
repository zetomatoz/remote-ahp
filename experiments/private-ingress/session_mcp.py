"""Tools-only stdio MCP server. No command, path, network or secret inputs."""

import json
import socket
import sys


def handle(msg):
    if "id" not in msg:
        return None
    response = {"jsonrpc": "2.0", "id": msg["id"]}
    op = msg.get("method")
    params = msg.get("params") or {}
    if op == "initialize":
        result = dict(
            protocolVersion="2025-06-18",
            capabilities={"tools": {}},
            serverInfo=dict(name="aca-workspace", version="1.0.0"),
        )
    elif op == "ping":
        result = {}
    elif op == "tools/list":
        result = {
            "tools": [
                dict(
                    name="session_stamp",
                    description="Read this development container's hostname",
                    inputSchema={"type": "object", "properties": {}, "additionalProperties": False},
                    annotations={"readOnlyHint": True},
                )
            ]
        }
    elif op == "tools/call" and params.get("name") == "session_stamp" and params.get("arguments", {}) == {}:
        result = {"content": [{"type": "text", "text": "ACA-" + socket.gethostname()}]}
    else:
        code = -32602 if op == "tools/call" else -32601
        return dict(
            response, error=dict(code=code, message="Only session_stamp with no arguments is supported")
        )
    return dict(response, result=result)


if __name__ == "__main__":
    for line in sys.stdin:
        try:
            out = handle(json.loads(line))
        except (AttributeError, TypeError, ValueError):
            out = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid request"}}
        if out:
            print(json.dumps(out), flush=True)
