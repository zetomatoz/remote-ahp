#!/bin/bash
# Run as root inside the fresh, time-limited .NET child. Use the sandbox's
# public inspection CA for Ubuntu APT only. Keep Ubuntu signature checks.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
sed -E 's#https?://(archive|security).ubuntu.com#https://archive.ubuntu.com#g' \
    /etc/apt/sources.list.d/ubuntu.sources >/tmp/acawss.sources
apt_opts=(-o Dir::Etc::sourcelist=/tmp/acawss.sources -o Dir::Etc::sourceparts=-
          -o Acquire::https::archive.ubuntu.com::CaInfo=/tmp/aca.crt -o Acquire::Retries=1)
printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d
chmod 755 /usr/sbin/policy-rc.d
apt-get "${apt_opts[@]}" update >/tmp/acawss-apt.log 2>&1 || { tail -10 /tmp/acawss-apt.log; exit 1; }
apt-get "${apt_opts[@]}" install -y --no-install-recommends openssh-server python3 >>/tmp/acawss-apt.log 2>&1 || { tail -10 /tmp/acawss-apt.log; exit 1; }
mkdir -p /run/sshd
useradd -m -s /bin/bash -p '*' acaprobe
test -x /usr/sbin/sshd
echo 'PASS OpenSSH installed inside the .NET child'
