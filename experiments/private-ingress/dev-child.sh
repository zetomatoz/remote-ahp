#!/usr/bin/env bash
# Prepare one temporary developer child. The operator starts sshd and wstunnel
# only after verifying private ingress and installing this session's public key.
set -euo pipefail
[[ $# == 1 && ( "$1" == fix || "$1" == tests ) ]] || { echo 'Usage: bash dev-child.sh fix|tests' >&2; exit 2; }
cd /opt/acawss
mkdir .launching 2>/dev/null || exit 0
trap 'rc=$?; echo "$rc" > .launching/status.tmp; mv .launching/status.tmp .launching/status' EXIT
[[ -f server-key && ! -L server-key && $(stat -c %u server-key) == 0 ]]
chmod 600 server-key
chmod 755 wstunnel
chmod 644 restrictions.yaml
chmod 711 /opt/acawss

image=mcr.microsoft.com/devcontainers/dotnet:2-10.0-noble
docker pull "$image" >/tmp/acawss-pull.log
docker run -d --pull=never --name acawss-dotnet --security-opt=no-new-privileges \
  --mount type=bind,src=/opt/acawss,dst=/opt/acawss,readonly \
  -w / -p 8080:8080 --user root "$image" sleep 5400
docker cp /usr/local/share/ca-certificates/adc-proxy-ca.crt acawss-dotnet:/tmp/aca.crt
docker exec acawss-dotnet bash /opt/acawss/prepare-container.sh
docker exec -i acawss-dotnet bash -seu <<'ROOT'
test ! -S /var/run/docker.sock
command -v git >/dev/null
useradd -m -U -s /bin/bash -p '*' acadev
test "$(id -Gn acadev)" = acadev
chmod 700 /home/acadev
install -d -m 700 -o acadev -g acadev /workspace
/usr/sbin/sshd -t -f /opt/acawss/dev-sshd_config
ROOT
docker exec -u acaprobe acawss-dotnet sh -ec '
  test ! -r /opt/acawss/server-key
  test ! -x /workspace
  test -x /opt/acawss/wstunnel
  test -r /opt/acawss/restrictions.yaml'

# Only the developer owns this copy. Normalized modes and fixed metadata ensure
# identical input files produce the same initial Git commit in both sandboxes.
docker exec -i -u acadev -e HOME=/home/acadev -w /workspace acawss-dotnet bash -seu -- "$1" <<'DEV'
umask 077
test ! -r /opt/acawss/server-key
test ! -w /opt/acawss
test -z "$(ls -A)"
cp -R /opt/acawss/sample/. .
find . -type f -exec chmod 600 {} +
chmod 700 scripts/check.sh
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
git init -q --initial-branch=main
git config user.name 'ACA trial'
git config user.email 'trial@example.invalid'
git add --all
GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
  git commit -qm 'Initial .NET sample'
git switch -qc "$1"
git rev-parse HEAD
git branch --show-current
DEV
docker exec acawss-dotnet readlink /proc/self/ns/mnt
readlink /proc/self/ns/mnt
