"""Time-limited Mac experiment with a PUBLIC Azure management hop to the private ACI."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sys
import tempfile
import time

from pair_trial import HERE, NAMES, Trial, command, prepare, sources
from probe import check


@contextmanager
def ssh_include(folder):
    """Install one absolute Include for discovery, then remove only that exact line."""
    path = Path.home() / ".ssh/config"
    check(path.is_file() and not path.is_symlink() and path.stat().st_uid == os.getuid(),
          "Need an existing local SSH config")
    marker = f"Include {folder}/config\n".encode()
    def replace(old, new):
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            f.write(new)
            os.fchmod(f.fileno(), 0o600)
        try:
            check(path.read_bytes() == old, "SSH config changed concurrently")
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)
    original = path.read_bytes()
    check(marker not in original, "Unexpected existing Include")
    replace(original, marker + original)
    try:
        yield
    finally:
        now = path.read_bytes()
        check(now.count(marker) == 1, "Manually check temporary SSH Include")
        replace(now, now.replace(marker, b"", 1))
        print("Removed temporary SSH Include", flush=True)


COPILOT_HOSTS = ("api.github.com", "api.githubcopilot.com", "api.individual.githubcopilot.com",
                 "api.business.githubcopilot.com", "api.enterprise.githubcopilot.com")


class Mac(Trial):
    copilot = False

    def payload(self):
        content = sources()
        content["pair_client.py"] = Path("mac_client.py").read_text()
        return content

    def provision(self, name):
        info, key, base = super().provision(name)
        sid = info["sandbox_id"]
        self.upload(sid, HERE / "stage-code.sh", "stage-code.sh")
        self.sandbox("egress", "set", "--id", sid, "--default", "Deny",
                     "--rule", "update.code.visualstudio.com:Allow",
                     "--rule", "vscode.download.prss.microsoft.com:Allow")
        try:
            time.sleep(4)
            self.remote(sid, "cd /opt/acawss; nohup bash -c 'bash stage-code.sh; echo $? >.code-status' "
                             ">/tmp/acawss-code.log 2>&1 </dev/null & echo starting")
            for _ in range(80):
                status = self.remote(sid, "cat /opt/acawss/.code-status 2>/dev/null || echo pending")
                if status != "pending":
                    break
                time.sleep(4)
            if status != "0":
                print(name, "code staging issue", self.remote(sid, "tail -5 /tmp/acawss-code.log")[:400], flush=True)
            else:
                print(name, "VS Code staged", flush=True)
        finally:
            self.sandbox("egress", "set", "--id", sid, "--default", "Deny")
        check(status == "0", "VS Code did not finish staging")
        if self.copilot:
            # Before starting the Agent Host, verify GitHub by HTTPS inside this child.
            # Trust only the setup CA that matches the one the platform supplied.
            rules = [arg for h in COPILOT_HOSTS for arg in ("--rule", h + ":Allow")]
            self.sandbox("egress", "set", "--id", sid, "--default", "Deny", *rules)
            time.sleep(5)
            result = self.remote(sid, """set -eu
docker exec acawss-dotnet cat /tmp/aca.crt | cmp /usr/local/share/ca-certificates/adc-proxy-ca.crt -
docker exec acawss-dotnet sh -ec '
  install -m 644 /tmp/aca.crt /usr/local/share/ca-certificates/adc-proxy-ca.crt
  update-ca-certificates >/tmp/test-ca.log 2>&1'
docker exec -u acadev acawss-dotnet curl -qsS --retry 2 --max-time 10 -o /dev/null -w '%{http_code}' https://api.github.com/copilot_internal/user""")
            check(result == "401", "Expected verified GitHub TLS and anonymous HTTP 401")
            print(name, "GitHub policy endpoint TLS verified before Agent Host start", flush=True)
        return info, key, base

    def validate(self, pool, options):
        directory = self.folder
        check(re.fullmatch(r"[/a-zA-Z0-9._-]+", str(directory)), "Need a simple SSH path")
        target = dict(subscription=self.sub, rg=self.rg, run=self.run, region=self.region)
        (directory / "target.json").write_text(json.dumps(target))
        aliases, config, pins = {}, [], []
        for name in NAMES:
            command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", str(directory / name))
            alias = aliases[name] = f"aca-{self.run}-{name}"
            pin = options["pins"][name]
            pins.append(f"{alias} {pin}\n")
            config.append(f"""Host {alias}
    HostName {alias}
    User acadev
    IdentityFile {directory}/{name}
    IdentityAgent none
    IdentitiesOnly yes
    ForwardAgent no
    ForwardX11 no
    StrictHostKeyChecking yes
    UserKnownHostsFile {directory}/known_hosts
    GlobalKnownHostsFile /dev/null
    UpdateHostKeys no
    ControlMaster no
    ControlPath none
    ConnectTimeout 45
    ProxyCommand {sys.executable} -IB {directory}/mac_proxy.py --session {name} --target {directory}/target.json
""")
        (directory / "known_hosts").write_text("".join(pins))
        (directory / "config").write_text("".join(config))
        shutil.copyfile(HERE / "mac_proxy.py", directory / "mac_proxy.py")
        list(pool.map(self.start, NAMES))
        for _ in range(60):
            logs = self.logs()
            if "READY verified DNS and both private policies" in logs:
                break
            check("Traceback" not in logs, "Private client failed")
            time.sleep(4)
        else:
            raise RuntimeError("Private client did not confirm the DNS and anonymous denials")
        print("READY. Both private routes verified. SSH directory", directory, flush=True)
        with ssh_include(directory):
            for name, alias in aliases.items():
                config = command("ssh", "-G", "--", alias)
                check(f"--session {name} " in config and str(directory / "known_hosts") in config
                      and f"identityfile {directory}/{name}" in config, "Unexpected effective SSH config")
                print("Mac alias", alias, flush=True)
            for _ in range(240):
                if (directory / "stop").exists():
                    return
                time.sleep(5)


def main():
    os.chdir(HERE)
    os.umask(0o077)
    check(sys.argv[1:] in (["--temporary-mac-test"], ["--temporary-mac-test", "--copilot"]),
          "Requires approval for a public management hop and optional Copilot API access")
    check(Path("mac_proxy.py").is_file(), "Missing Mac proxy")
    check(command("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code", "--version")
          .splitlines()[1] == "b0a88f1ae0e77a6c2f8c67a67ff4f514ab307a97", "Review the pinned VS Code archives")
    check(os.access("/opt/homebrew/bin/az", os.X_OK) and
          Path(shutil.which("az") or "/").resolve() == Path("/opt/homebrew/bin/az").resolve(),
          "Expected the reviewed Homebrew Azure CLI")
    check(re.fullmatch(r"[/a-zA-Z0-9._-]+", sys.executable) and
          re.fullmatch(r"[/a-zA-Z0-9._-]+", str(Path.home())), "Expected simple absolute paths")
    command(sys.executable, "-IB", "-c", "import certifi, websocket")
    print("Original config fingerprint", hashlib.sha256((Path.home()/".ssh/config").read_bytes()).hexdigest()[:16])
    with tempfile.TemporaryDirectory(prefix="aca-mac-", dir=Path.home()/".ssh") as td:
        trial = Mac(Path(td))
        trial.copilot = "--copilot" in sys.argv
        prepare(Path(td))
        def stop(*args):
            raise SystemExit("Interrupted")
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
            signal.signal(sig, stop)
        signal.alarm(1800)
        try:
            trial.execute()
        finally:
            signal.alarm(0)
            trial.cleanup()


if __name__ == "__main__":
    main()
