#!/bin/bash
# Trusted image preparation only. No guest identity, host key, user session, project checkout or open port.
set -euo pipefail
umask 022
cd /opt/ahp
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
test -x /usr/local/share/dotnet/dotnet
if ! id -u acadev >/dev/null 2>&1; then useradd -m -U -s /bin/bash -p '*' acadev; fi
test "$(id -Gn acadev)" = acadev
test "$(getent passwd acadev | cut -d: -f6)" = /home/acadev
install -d -m700 -o acadev -g acadev /workspace /home/acadev/.copilot
as_dev() {
    setpriv --reuid=acadev --regid=acadev --clear-groups --no-new-privs env -i \
        HOME=/home/acadev USER=acadev LANG=C.UTF-8 PATH=/opt/ahp:/usr/local/share/dotnet:/usr/local/bin:/usr/bin:/bin \
        DOTNET_ROOT=/usr/local/share/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 "$@"
}
fetch() {
    echo "$1" > step
    curl -qfsSL --proto '=https' --proto-redir '=https' --max-time 150 --retry 2 \
        --cacert /usr/local/share/ca-certificates/adc-proxy-ca.crt "$2" -o "$1"
    echo "$3  $1" | sha256sum -c -
    chmod 644 "$1"
}
case "$1" in
    downloads)
        commit=$2
        fetch cli.tgz "https://update.code.visualstudio.com/commit:$commit/cli-linux-x64/stable" "$3"
        fetch server.tgz "https://update.code.visualstudio.com/commit:$commit/server-linux-x64/stable" "$4"
        ;;
    offline)
        echo extract > step
        as_dev bash -seu -- "$2" <<'STAGE'
base="$HOME/.vscode"
srv="$base/cli/servers/Stable-$1/server"
mkdir -p "$srv"
tar -xzf cli.tgz -C "$base" code
mv "$base/code" "$base/code-$1"
tar -xzf server.tgz -C "$srv" --strip-components=1
test -x "$srv/bin/code-server"
# The pinned Agent Host ships Copilot. Never install or update an agent from a checkout.
test -r "$srv/out/vs/platform/agentHost/node/agentHostMain.js"
test -r "$srv/node_modules/@microsoft/copilot-sdk/package.json"
runtime="$srv/node_modules/@microsoft/copilot-sdk-linux-x64/prebuilds/linux-x64"
test -x "$runtime/copilot-launcher"
test -x "$runtime/copilot-runtime"
test -r /usr/local/share/ca-certificates/adc-proxy-ca.crt
printf '["Stable-%s"]\n' "$1" > "$base/cli/servers/lru.json"
"$base/code-$1" --version | grep -F "$1"
printf '%s\n' '{"includeCoAuthoredBy":true,"disableAllHooks":true}' > "$HOME/.copilot/settings.json"
STAGE
        install -m755 "/home/acadev/.vscode/cli/servers/Stable-$2/server/node" node
        ./node --check ingress.mjs
        as_dev git --version
        as_dev dotnet --list-sdks | grep .
        test -z "$(ls -A /workspace)"
        rm -f cli.tgz server.tgz
        ;;
    *) exit 1 ;;
esac
