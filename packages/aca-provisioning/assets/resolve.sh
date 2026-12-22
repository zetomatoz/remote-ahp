#!/bin/bash
# Check DNS from the same container as the agent.
set -euo pipefail
docker exec ahp-workspace getent ahostsv4 "$1" | awk '{print $1}' | sort -u
