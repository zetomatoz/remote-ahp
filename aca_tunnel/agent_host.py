"""A small AHP 1.2 client for the optional Copilot model registration socket."""

import asyncio
import json
import re
from uuid import uuid4

ROOT = "ahp-root://"
SOURCE = "vscode.byok/copilotcli/customendpoint/ACA%20Foundry"
PROVIDER = "copilotcli"


class Client:
    """Single-reader client. Desktop frames use their own independent socket."""

    def __init__(self, socket):
        self.socket = socket
        self.request_id = 0
        self.client_seq = 0

    async def request(self, method, **params):
        self.request_id += 1
        await self.socket.send(
            json.dumps(dict(jsonrpc="2.0", method=method, params=params, id=self.request_id))
        )
        while True:
            message = json.loads(await self.socket.recv())
            if "method" not in message and message.get("id") == self.request_id:
                if message.get("jsonrpc") != "2.0" or "error" in message:
                    raise RuntimeError(f"AHP {method} failed")
                return message["result"]

    async def initialize(self):
        hello = await self.request(
            "initialize", channel=ROOT, clientId=str(uuid4()), protocolVersions=["1.2.0"]
        )
        if hello["protocolVersion"] != "1.2.0":
            raise RuntimeError("Expected AHP 1.2.0")

    async def state(self, channel):
        result = await self.request("subscribe", channel=channel)
        return result.get("snapshot", result).get("state", result)

    async def dispatch(self, channel, **action):
        self.client_seq += 1
        params = dict(channel=channel, action=action, clientSeq=self.client_seq)
        await self.socket.send(json.dumps(dict(jsonrpc="2.0", method="dispatchAction", params=params)))


def model_id(state):
    sources = [source["id"] for source in state.get("modelSources", [])]
    models = [
        model["id"]
        for agent in state.get("agents", [])
        if agent["provider"] == PROVIDER
        for model in agent.get("models", [])
        if re.fullmatch("modelsource~[a-f0-9]+/gpt-5-nano", model["id"])
    ]
    if sources == [SOURCE] and len(models) == 1:
        return models[0]
    return None


async def register(client, account):
    """Contribute a keyless endpoint to a fresh host for this connection's lifetime."""
    if not re.fullmatch("[a-z][a-z0-9]{2,40}", account):
        raise ValueError("invalid Foundry account")
    await client.initialize()
    if (await client.state(ROOT)).get("modelSources"):
        raise RuntimeError("Expected a host without existing model sources")
    endpoint = dict(
        type="openai", wireApi="responses", baseUrl=f"https://{account}.services.ai.azure.com/openai/v1"
    )
    model = dict(
        id="gpt-5-nano",
        name="ACA private nano",
        endpoint=endpoint,
        toolCalling=True,
        maxInputTokens=120000,
        maxOutputTokens=4096,
    )
    registration = {
        "format": "code.visualstudio.com/byok-endpoints@1",
        "definition": {"requiresCredential": False, "models": [model]},
    }
    await client.dispatch(
        ROOT,
        type="root/modelSourceRegisterRequested",
        modelSourceId=SOURCE,
        provider=PROVIDER,
        displayName="ACA Foundry",
        retention="contributingClient",
        registration=registration,
    )
    while True:
        await asyncio.sleep(0.5)
        if model_id(await client.state(ROOT)):
            return


async def maintain(client):
    """Surface a closed registration connection instead of leaving a stale model picker."""
    while True:
        await asyncio.sleep(7)
        if not model_id(await asyncio.wait_for(client.state(ROOT), 15)):
            raise RuntimeError("Lost Foundry model registration")
