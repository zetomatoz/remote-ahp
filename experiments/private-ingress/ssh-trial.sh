#!/usr/bin/env bash
# Existing acawss foundation only. One test at a time. Never delete the RG.
set -euo pipefail
cd "$(dirname "$0")"
: "${SUBSCRIPTION:?Set SUBSCRIPTION to the UUID}" "${RG:?Set RG to the foundation group}"
[[ ${1:-} == --run ]] || { echo 'Read SSH.md before using --run.' >&2; exit 2; }
umask 077
azure() { az "$@" --subscription "$SUBSCRIPTION" --only-show-errors; }
out() { azure deployment group show -g "$RG" -n "$1" --query "properties.outputs.$2.value" -o tsv; }
[[ $(az account show --query id -o tsv) == "$SUBSCRIPTION" ]]
SG=$(out acawss-network sandboxGroup)
[[ "$SG" =~ ^acawss-sg-[a-z0-9]{13}$ && "$SG" == "$(out acawss-sandbox sandboxGroup)" ]]
envId=$(out acawss-network environmentId)
groupInfo() {
  azure resource show -g "$RG" --resource-type Microsoft.App/sandboxGroups --api-version 2026-07-01 \
    -n "$SG" --query "$1" -o tsv
}
[[ $(groupInfo properties.environmentId) == "$envId" && $(groupInfo properties.publicNetworkAccess) == Disabled ]]
REGION=$(groupInfo location)
[[ -z "${EXISTING_SUBNET_ID:-}${EXISTING_DNS_ZONE_ID:-}" ]] || exit 2
ACAWSS_RUN=$(python3 -c 'import secrets; print(secrets.token_hex(6))')
export ACAWSS_RUN
client=acawss-ssh-$ACAWSS_RUN
echo "Trial $ACAWSS_RUN in $SG using client $client"
principal=$(out acawss-probe-id principalId)
identity=$(out acawss-probe-id identityId)
[[ $(azure identity show -g "$RG" -n acawss-probe --query principalId -o tsv) == "$principal" ]]
[[ $(azure container list -g "$RG" --query "length([?name=='$client'])" -o tsv) == 0 ]]
azure network private-endpoint list -g "$RG" --query '[].name' -o json | python3 -c '
import sys,json
sys.exit(any(n.lower()=="acawss-pe" for n in json.load(sys.stdin)))'
sandbox() { aca -s "$SUBSCRIPTION" -g "$RG" --region "$REGION" --sandbox-group "$SG" sandbox "$@"; }
sx() { sandbox exec --id "$SB" -c "$1"; }
sw() { sandbox fs write --id "$SB" --path "/opt/acawss/$2" --file "$1"; }
sandbox list -o json | python3 -c 'import sys,json; sys.exit(json.load(sys.stdin) != [])'
aca sandbox validate --file ssh-sandbox.yaml
work=$(mktemp -d)
SB=''
started=no
opening=no
creating=no
find_trial() {
  sandbox list --selector "trial=$ACAWSS_RUN" -o json | python3 -c '
import sys,json,uuid
data=json.load(sys.stdin)
if data:
    (s,)=data
    print(uuid.UUID(s["id"]))'
}
cleanup() {
  local code=$?
  trap - EXIT
  set +e
  if [[ $started == yes ]]; then
    if [[ $(azure container show -g "$RG" -n "$client" --query tags.acawssRun -o tsv) == "$ACAWSS_RUN" ]]; then
      azure container delete -g "$RG" -n "$client" --yes -o none || code=1
    else
      echo "No verified client to delete. Check $client." >&2
      code=1
    fi
  fi
  if [[ $creating == yes && -z "$SB" ]]; then
    SB=$(find_trial)
    [[ -n "$SB" ]] || echo "Inspect $SG for trial=$ACAWSS_RUN" >&2
  fi
  if [[ -n "$SB" ]]; then
    sandbox delete --id "$SB" --yes --wait-timeout 90 || code=1
  fi
  if [[ $opening == yes ]]; then bash endpoint.sh off || code=1; fi
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$work"
  echo "Check acawss-pe, $client and $SG if interrupted or cleanup fails. Never delete the shared resource group."
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
url=https://github.com/erebe/wstunnel/releases/download/v11.1.0/wstunnel_11.1.0_linux_amd64.tar.gz
curl -qfsSL --proto '=https' --proto-redir '=https' --retry 2 "$url" -o "$work/wstunnel.tar.gz"
hash=512edf4e7bb64fc133522220123514868fae75b5bae4124b53e396787276aa23
echo "$hash  $work/wstunnel.tar.gz" | shasum -a 256 -c -
python3 - "$work/sample.tar.gz" <<'PY'
import sys, tarfile
from pathlib import Path
root = Path('sample').resolve()
with tarfile.open(sys.argv[1], 'w:gz') as tar:
    for name in ['.devcontainer/devcontainer.json', 'NuGet.Config', 'TunnelSample.slnx',
                 'scripts/check.sh', 'src/TunnelSample/TunnelSample.csproj', 'src/TunnelSample/Program.cs']:
        f = root / name
        if f.resolve() != f or not f.is_file():
            raise SystemExit('Unexpected sample file')
        tar.add(f, arcname=name)
PY
opening=yes
bash endpoint.sh on
nic=$(azure network private-endpoint show -g "$RG" -n acawss-pe --query 'networkInterfaces[0].id' -o tsv)
ip=$(azure network nic show --ids "$nic" --query 'ipConfigurations[0].privateIPAddress' -o tsv)
cp ssh-sandbox.yaml "$work/trial.yaml"
printf 'labels:\n  trial: "%s"\n' "$ACAWSS_RUN" >> "$work/trial.yaml"
creating=yes
sandbox apply --file "$work/trial.yaml"
for _ in {1..10}; do
  SB=$(find_trial)
  [[ -n "$SB" ]] && break
  sleep 3
done
[[ -n "$SB" ]]
sx 'mkdir -p /opt/acawss'
sw "$work/sample.tar.gz" sample.tar.gz
sw "$work/wstunnel.tar.gz" wstunnel.tar.gz
for file in restrictions.yaml bootstrap.py start-child.sh prepare-container.sh sshd_config validate-command.sh; do sw "$file" "$file"; done
sx "set -eu; cd /opt/acawss; echo '$hash  wstunnel.tar.gz' | sha256sum -c -
tar -xzf wstunnel.tar.gz wstunnel; chmod 755 wstunnel; mkdir sample
tar -xzf sample.tar.gz -C sample; chmod -R a+rX sample; ssh-keygen -q -t ed25519 -N '' -f server-key"
hostKey=$(sx 'cut -d " " -f1-2 /opt/acawss/server-key.pub' | tr -d '\r')
[[ "$hostKey" =~ ^ssh-ed25519\ [a-zA-Z0-9+/]{68}$ ]]
host=$(python3 -B ingress.py --subscription "$SUBSCRIPTION" --rg "$RG" --group "$SG" --sandbox "$SB" \
  --endpoint acawss-pe --principal "$principal" --add)
sandbox egress set --id "$SB" --default Deny --rule archive.ubuntu.com:Allow \
  --rule mcr.microsoft.com:Allow --rule '*.data.mcr.microsoft.com:Allow' >/dev/null
sleep 4
sx 'cd /opt/acawss; nohup bash start-child.sh >/tmp/acawss-start.log 2>&1 </dev/null & echo "Waiting for nested image and OpenSSH"'
for _ in {1..50}; do
  ready=$(sx 'if test -f /opt/acawss/.launching/status; then cat /opt/acawss/.launching/status; else echo pending; fi' | tr -d '\r')
  [[ "$ready" == pending ]] || break
  sleep 4
done
sx 'tail -14 /tmp/acawss-start.log'
[[ "$ready" == 0 ]] || { echo 'Timed out or failed during child preparation.' >&2; exit 1; }
sandbox egress set --id "$SB" --default Deny >/dev/null
started=yes
azure deployment group create -g "$RG" -n "$client" --template-file ssh-client.bicep \
  --parameters runId="$ACAWSS_RUN" location="$REGION" hostKey="$hostKey" host="$host" endpointIp="$ip" \
    subnetId="$(out acawss-network probeSubnetId)" identityClientId="$(out acawss-probe-id clientId)" \
    userAssignedIdentityId="$identity" -o none
logs() { azure container logs -g "$RG" -n "$client" --container-name probe > "$work/log"; }
for _ in {1..30}; do
  if logs && grep '^CLIENT_KEY ' "$work/log" | cut -d' ' -f2-4 > "$work/client.pub"; then break; fi
  sleep 4
done
python3 - "$work/client.pub" <<'PY'
from pathlib import Path
import base64,re,sys
k = Path(sys.argv[1]).read_text()
if not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/]{68} probe\n', k) or len(base64.b64decode(k.split()[1], validate=True)) != 51:
    raise SystemExit('No unique ephemeral client key')
PY
sw "$work/client.pub" client.pub
sx 'set -eu; chmod 644 /opt/acawss/client.pub
docker exec acawss-dotnet /usr/sbin/sshd -f /opt/acawss/sshd_config -E /tmp/sshd.log
docker exec -d -u acaprobe acawss-dotnet bash -c "exec python3 /opt/acawss/bootstrap.py >/tmp/acawss.log 2>&1"'
for _ in {1..70}; do
  state=$(azure container show -g "$RG" -n "$client" --query 'containers[0].instanceView.currentState.state' -o tsv)
  [[ $state == Terminated ]] && break
  sleep 4
done
logs
grep -v '^CLIENT_KEY ' "$work/log"
[[ $state == Terminated && $(azure container show -g "$RG" -n "$client" --query 'containers[0].instanceView.currentState.exitCode' -o tsv) == 0 ]]
grep -q '^PASS authenticated private SSH and .NET' "$work/log"
