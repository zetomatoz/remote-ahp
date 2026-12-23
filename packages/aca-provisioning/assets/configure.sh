#!/bin/bash
# Run only after the download policy has been replaced and verified. No ingress yet.
set -euo pipefail
echo configure > step
user=$(node -p 'require("./runtime.json").user')
folder=$(node -p 'require("./runtime.json").folder')
docker exec -i -u "$user" -w "$folder" -e HOME="/home/$user" -e GIT_TERMINAL_PROMPT=0 \
  ahp-workspace node -e '
const fs = require("node:fs");
const run = (cmd, ...args) => require("node:child_process").execFileSync(cmd, args, {stdio:"ignore"});
const {author, repository, feeds, copilot, postCreateCommand} = JSON.parse(fs.readFileSync(0, "utf8"));
const home = process.env.HOME;
function config(name, value) {
    const path = home + "/" + name;
    fs.mkdirSync(require("node:path").dirname(path), {recursive:true, mode:0o700});
    fs.writeFileSync(path, value, {mode:0o600});
}
config(".copilot/settings.json", JSON.stringify(copilot));
config(".nuget/NuGet/NuGet.Config", "<configuration><packageSources><clear/>" +
    feeds.map((url, i) => "<add key=\"source" + i + "\" value=\"" + url + "\" />").join("") +
    "</packageSources></configuration>");
if (repository && !fs.readdirSync(".").length) {
    run("git","clone","--",repository,".");
} else {
    run("git","init","-q","-b","main");
    if (repository) run("git","remote","add","origin",repository);
}
run("git","config","--local","user.name",author.name);
run("git","config","--local","user.email",author.email);
run("git","config","--local","user.useConfigOnly","true");
if (postCreateCommand) {
    const [cmd,...args] = Array.isArray(postCreateCommand) ? postCreateCommand : ["/bin/sh","-c",postCreateCommand];
    run(cmd,...args);
}
' < runtime.json >/dev/null 2>&1
