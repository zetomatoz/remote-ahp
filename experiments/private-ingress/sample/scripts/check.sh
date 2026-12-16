#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-local}
fail() { echo "FAIL $*" >&2; exit 1; }

case "$mode" in
  local) ;;
  host|probe|container)
    [[ -r .proof/challenge && -r .proof/host-ns ]] || fail "run the engine probe on the sandbox first"
    challenge=$(cat .proof/challenge)
    host_ns=$(cat .proof/host-ns)
    here=$(readlink /proc/self/ns/mnt)
    [[ "$challenge" =~ ^[0-9a-f-]{36}$ && -n "$host_ns" && -n "$here" ]] || fail "missing placement evidence"
    if [[ "$mode" == host ]]; then
      [[ "$here" == "$host_ns" && -z "${TUNNEL_SAMPLE_CONTAINER:-}" ]] || fail "expected the source host"
    else
      [[ "$here" != "$host_ns" && -f /.dockerenv ]] || fail "expected a distinct Docker mount namespace"
      [[ "$(id -u)" != 0 && -w .proof ]] || fail "check the non-root workspace ownership"
      [[ ! -S /var/run/docker.sock && -z "${SSH_AUTH_SOCK:-}" && -z "${GPG_AGENT_INFO:-}" ]] ||
        fail "unexpected forwarded socket or agent"
      if [[ "$mode" == container ]]; then
        [[ "${TUNNEL_SAMPLE_CONTAINER:-}" == managed ]] || fail "missing devcontainer.json marker"
      else
        [[ -z "${TUNNEL_SAMPLE_CONTAINER:-}" ]] || fail "probe must be independent of the managed child"
      fi
    fi
    echo "mode=$mode challenge=$challenge mount=$here"
    ;;
  *) fail "usage: bash scripts/check.sh [local|host|probe|container]" ;;
esac

# Keep SDK caches, compilation outputs and per-user state out of the bind mount.
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export DOTNET_CLI_HOME="$scratch" NUGET_PACKAGES="$scratch/packages"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 DOTNET_GENERATE_ASPNET_CERTIFICATE=false
export DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE=1
dotnet --version
dotnet restore TunnelSample.slnx --configfile NuGet.Config --artifacts-path "$scratch/out"
dotnet build TunnelSample.slnx --no-restore --artifacts-path "$scratch/out" --disable-build-servers
dotnet "$scratch/out/bin/TunnelSample/debug/TunnelSample.dll"

if [[ "$mode" == probe || "$mode" == container ]]; then
  printf '%s %s\n' "$challenge" "$here" > ".proof/$mode"
fi
echo "PASS $mode"
