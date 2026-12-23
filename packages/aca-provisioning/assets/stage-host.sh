#!/bin/bash
# Pin both public archives before extraction by the non-root container user.
set -euo pipefail
commit=b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97
stage=$(mktemp -d)
cd "$stage"
fetch() {
  curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 150 --retry 2 \
    --cacert /usr/local/share/ca-certificates/adc-proxy-ca.crt \
    "https://update.code.visualstudio.com/commit:$commit/$1/stable" -o "$1.tgz"
  echo "$2  $1.tgz" | sha256sum -c -
  chmod 644 "$1.tgz"
}
fetch cli-linux-x64 cf6b6f798f1a266dfdf2f080cbb0b9d8b14cb39814ab209d4ca10b3d60c49f21
fetch server-linux-x64 6f553208010a57d6ba8130ded99c4213379718b7fe0e87b2899f859844262041
for item in cli-linux-x64 server-linux-x64; do
  docker cp "$item.tgz" ahp-workspace:/tmp/
done
echo extract > /opt/acawss/step
docker exec -i -u "$1" -e HOME="/home/$1" ahp-workspace bash -seu -- "$commit" <<'CLI'
commit=$1
# Stage directly in the standalone CLI's cache. No link into a second server tree.
base="$HOME/.vscode"
srv="$base/cli/servers/Stable-$commit/server"
mkdir -p "$srv"
tar -xzf /tmp/cli-linux-x64.tgz -C "$base" code
mv "$base/code" "$base/code-$commit"
tar -xzf /tmp/server-linux-x64.tgz -C "$srv" --strip-components=1
test -x "$srv/bin/code-server"
printf '["Stable-%s"]\n' "$commit" > "$base/cli/servers/lru.json"
"$base/code-$commit" --version | grep -F "$commit"
"$srv/node" --version
CLI
echo 'PASS staged VS Code'
