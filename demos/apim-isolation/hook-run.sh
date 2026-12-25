#!/usr/bin/env bash
# Trusted operator. Use only the empty, tagged, two-group foundation from webhook.md.
set -eu
umask 077
cd "$(dirname "$0")/../.."
lab=demos/apim-isolation
[[ ${run:-} =~ ^[a-f0-9]{12}$ && ${sub:-} =~ ^[a-f0-9-]{36}$ ]]
mode=${1:-entra}
[[ "$mode" = synthetic || "$mode" = entra ]] || { echo 'Use entra or synthetic.' >&2; exit 2; }
dir=tests/results/hook-proof-$run
mkdir -p tests/results
mkdir "$dir"  # Never overwrite a partial run.
mi="/subscriptions/$sub/resourceGroups/rg-ahp-pilot-$run/providers/Microsoft.ManagedIdentity/userAssignedIdentities/hook-$run"
field() {
    node -e 'let data=require("./"+process.argv[1]);for (const key of process.argv[2].split(".")) data=data[key];
        if(typeof data!=="string"||!/^([a-f0-9-]{36}|[a-f0-9]{40})$/.test(data)) process.exit(1);
        console.log(data)' "$1" "$2"
}
case "$mode" in
    entra)
        record=tests/results/hook-entra-$run.json
        owner=$(field "$record" owner)
        audience=$(field "$record" hook.appId)
        fixture_app=$(field "$record" fixture.appId)
        client_app=$(field "$record" client.appId)
        resource="api://$audience"
        node "$lab/hook-fixture.mts" create "$owner" "$fixture_app" "$client_app" > "$dir/fixture.json"
        ;;
    synthetic)
        node "$lab/hook-synthetic.mts" > "$dir/fixture.json"
        owner=$(field "$dir/fixture.json" owner)
        audience=subscription
        resource=subscription
        ;;
esac
fixture=$(field "$dir/fixture.json" id)
main=$(field "$dir/fixture.json" commit)
node "$lab/hook-aca.mts" create client "$mi" > "$dir/client.json"
client=$(field "$dir/client.json" id)
node "$lab/hook-aca.mts" create peer "$mi" > "$dir/peer.json"
peer=$(field "$dir/peer.json" id)
deadline=$(node -p 'Date.now()+2*60*60*1000')
gateway() { node "$lab/hook-gateway.mts" "$1" "$owner" "$client" "$fixture" "$audience" "$deadline"; }
bind_guest() { node "$lab/hook-aca.mts" bind "$1" "$mi" "$fixture" "$resource" /pilot/git "$2"; }
operate() { local id="$1"; shift; node "$lab/hook-aca.mts" git "$id" "$mi" "$fixture" "$@"; }
snapshot() { node "$lab/hook-fixture.mts" "$1" "$fixture" "$owner" > "$dir/$2.json"; }
audit() {
    if [[ "$mode" = entra ]]; then
        node "$lab/hook-audit.mts" "$owner" "$client" "$peer" "$fixture" "$mi" "$audience" "$1" > "$dir/inspection-$1.json"
    fi
}
close_grant() {
    gateway deny || echo 'Revoke the gateway grant manually.' >&2
    node "$lab/hook-aca.mts" close "$client" "$mi" || echo 'Check client policy.' >&2
    node "$lab/hook-aca.mts" close "$peer" "$mi" || echo 'Check peer policy.' >&2
}
trap close_grant EXIT
gateway deny
if [[ "$mode" = synthetic ]]; then node "$lab/hook-proof.mts" create; fi
bind_guest "$client" read
bind_guest "$peer" read
operate "$client" deny-read > "$dir/closed.json"
gateway read
sleep 8
operate "$client" clone "$main" > "$dir/clone.json"
operate "$peer" deny-read > "$dir/peer-denied.json"
operate "$client" deny-push > "$dir/write-denied.json"
snapshot advance before
audit read
for attempt in 1 2 3; do
    snapshot verify expired
    remaining=$(node -e 'const {auth:a}=require("./"+process.argv[1]+"/expired.json");
        const previous=require("./"+process.argv[1]+"/before.json").auth;
        if(a.refreshes!==previous.refreshes || a.last.expiresAt!==previous.last.expiresAt ||
            a.issued?.expiresAt!==previous.issued?.expiresAt) process.exit(1);
        const end=Math.max(a.first.expiresAt,a.last.expiresAt,a.refs.expiresAt,a.upload.expiresAt,a.issued?.expiresAt||0);
        if(!Number.isSafeInteger(end)||!Number.isSafeInteger(a.now)||end-a.now>6300)process.exit(1);
        console.log(Math.max(0,end-a.now+3))' "$dir")
    if [[ "$remaining" = 0 ]]; then break; fi
    if [[ "$attempt" = 3 ]] || (( $(date +%s) + remaining + 90 >= deadline / 1000 )); then
        echo 'Expiry cannot be verified within the authorized interval.' >&2
        exit 1
    fi
    echo "Leaving Git idle for $remaining seconds."
    sleep "$remaining"
done
advanced=$(field "$dir/before.json" commit)
operate "$client" pull "$advanced" > "$dir/pull.json"
snapshot verify pulled
gateway write
bind_guest "$client" write
operate "$client" push > "$dir/push.json"
snapshot verify after
gateway deny
sleep 8
operate "$client" deny-read > "$dir/revoked.json"
audit deny
node "$lab/hook-evidence.mts" "$dir" "$owner"
node "$lab/hook-aca.mts" close "$client" "$mi"
node "$lab/hook-aca.mts" close "$peer" "$mi"
trap - EXIT
echo "Verified. Remove the disposable foundation and directory resources as described in webhook.md."
