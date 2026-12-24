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
const {author, repository, checkout, feeds, copilot, postCreateCommand} = JSON.parse(fs.readFileSync(0, "utf8"));
const home = process.env.HOME;
function config(name, value) {
    const path = home + "/" + name;
    fs.mkdirSync(require("node:path").dirname(path), {recursive:true, mode:0o700});
    fs.writeFileSync(path, value, {mode:0o600});
}
config(".copilot/settings.json", JSON.stringify(copilot));
if (feeds.length) config(".nuget/NuGet/NuGet.Config", "<configuration><packageSources><clear/>" +
    feeds.map((url, i) => "<add key=\"source" + i + "\" value=\"" + url + "\" />").join("") +
    "</packageSources></configuration>");
if (checkout) {
    const azure = checkout.git.startsWith("https://dev.azure.com/");
    if (azure) {
        // The private fetch has finished and the temporary listener has exited.
        if (fs.readdirSync(".").join() !== ".git") throw Error();
    } else {
        if (fs.readdirSync(".").length) throw Error();
        run("git","init","-q","-b","main");
    }
    run("git","remote","add","origin",checkout.git);
    if (!azure) run("git","-c","http.followRedirects=false","fetch","--no-tags","--depth=1","origin",checkout.commit);
    const head = require("node:child_process").execFileSync("git",["rev-parse","FETCH_HEAD"],{encoding:"utf8"}).trim();
    if (head !== checkout.commit) throw Error();
    if (azure) fs.unlinkSync(".git/FETCH_HEAD");
    run("git","checkout","-q","-B","main",head);
    if (checkout.subdirectory) {
        const path = require("node:path").resolve(checkout.subdirectory);
        if (fs.realpathSync(path) !== path) throw Error();
        process.chdir(path);
    }
} else if (repository && !fs.readdirSync(".").length) {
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
