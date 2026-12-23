#!/bin/bash
# Only on a fresh disk, with all ACA ports closed. Configuration is data, never sourced.
set -euo pipefail
umask 077
echo tools > step
image=$(node -p 'require("./runtime.json").image')
user=$(node -p 'require("./runtime.json").user')
folder=$(node -p 'require("./runtime.json").folder')
home="/home/$user"
node -e 'for (const [key, value] of Object.entries(require("./runtime.json").containerEnv)) console.log(key+"="+value)' > container.env
echo pull > step
docker pull --platform linux/amd64 "$image" >/dev/null
echo container > step
docker run --name ahp-workspace -d --pull=never --security-opt=no-new-privileges \
  --env-file container.env --tmpfs /run/remote-ahp:rw,nosuid,nodev,noexec,size=16m \
  -w / -p 127.0.0.1:18080:8080 --user root --entrypoint /bin/sleep "$image" 3600
docker cp /usr/local/share/ca-certificates/adc-proxy-ca.crt ahp-workspace:/tmp/aca.crt
docker exec ahp-workspace bash -ec '
  install -m644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
  update-ca-certificates >/dev/null
  if ! id -u "$1" >/dev/null 2>&1; then useradd -m -U -s /bin/bash -p "*" "$1"; fi
  test "$(id -u "$1")" != 0
  test "$(getent passwd "$1" | cut -d: -f6)" = "/home/$1"
  install -d -m700 -o "$1" -g "$(id -gn "$1")" "$2" /run/remote-ahp/profile
' bash "$user" "$folder"
echo host > step
bash stage-host.sh "$user"
echo files > step
docker cp files/. "ahp-workspace:$folder/"
docker exec ahp-workspace bash -ec '
  chown -R "$1:$(id -gn "$1")" "$2"
  if ! command -v node >/dev/null; then
    install -m755 /home/"$1"/.vscode/cli/servers/Stable-*/server/node /usr/local/bin/node
  fi
' bash "$user" "$folder"
