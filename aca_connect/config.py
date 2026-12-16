"""ACA target extracted from the aca-connect v0.2.0 configuration module."""
from __future__ import annotations

import re
import uuid
from dataclasses import dataclass

API_VERSION = "2026-02-01-preview"


@dataclass(frozen=True)
class Target:
    subscription_id: str
    resource_group: str
    sandbox_group: str
    location: str
    api_version: str = API_VERSION

    def __post_init__(self):
        uuid.UUID(self.subscription_id)
        for name in ("resource_group", "sandbox_group"):
            value = getattr(self, name)
            if not value or len(value) > 90 or not re.fullmatch(r"[A-Za-z0-9_.()-]+", value):
                raise ValueError(f"Invalid {name}: use Azure ASCII resource names without spaces or slashes")
        if not re.fullmatch(r"[a-z][a-z0-9]{1,31}", self.location):
            raise ValueError("Location must be an Azure public-cloud region name, such as eastus2")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:-preview)?", self.api_version):
            raise ValueError("Invalid ACA API version")
