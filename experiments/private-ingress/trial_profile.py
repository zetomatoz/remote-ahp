"""Create a disposable Agents profile with exactly one non-secret Foundry provider."""

import argparse
import json
from pathlib import Path
import re


def config(account):
    if not re.fullmatch("[a-z][a-z0-9]{2,40}", account):
        raise ValueError("Invalid account name")
    settings = {
        "chat.agentHost.byokModels.enabled": True,
        "chat.agentHost.byokModels.directEndpoints.enabled": True,
        "telemetry.telemetryLevel": "off",
        "workbench.startupEditor": "none",
        "extensions.autoUpdate": False,
        "extensions.autoCheckUpdates": False,
        "update.mode": "none",
    }
    # Agent Host uses the OpenAI-compatible Responses API. Only ACA supplies authentication.
    model = dict(
        id="gpt-5-nano",
        name="ACA private nano",
        apiType="responses",
        url=f"https://{account}.services.ai.azure.com/openai/v1/responses",
        toolCalling=True,
        vision=False,
        streaming=True,
        thinking=True,
        maxInputTokens=120000,
        maxOutputTokens=4096,
    )
    return {
        "settings.json": settings,
        "chatLanguageModels.json": [
            dict(
                name="ACA Foundry",
                vendor="customendpoint",
                apiType="responses",
                models=[model],
            )
        ],
    }


def create(profile, account):
    contents = config(account)
    profile.mkdir(mode=0o700)
    user = profile / "User"
    user.mkdir(mode=0o700)
    for name, data in contents.items():
        (user / name).write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", type=Path)
    parser.add_argument("account")
    args = parser.parse_args()
    create(args.profile, args.account)
