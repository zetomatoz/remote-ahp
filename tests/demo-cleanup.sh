#!/bin/bash
# Run against the built demo controller with no real Azure executables on PATH.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export SUBSCRIPTION=aaaaaaaa-1111-4111-8111-111111111111
export GROUP=acawss-sg-1234567890123 RG=offline FOUNDRY=offline
export TMPDIR="$work"
cat > "$work/az" <<'FAKE'
#!/bin/bash
case "$1 $2" in
  "account show") echo "{\"id\":\"$SUBSCRIPTION\",\"environmentName\":\"AzureCloud\",\"tenantId\":\"offline\"}" ;;
  "container list") echo '[{"acawssRun":"another-run"}]' ;;
  "deployment group") echo '[]'; echo checked >> "$TMPDIR/deployments" ;;
  *) echo unexpected >> "$TMPDIR/unexpected"; exit 2 ;;
esac
FAKE
cat > "$work/aca" <<'FAKE'
#!/bin/bash
echo sensitive-test-output >&2
exit 1
FAKE
chmod +x "$work/az" "$work/aca"
exit_code=0
PATH="$work" "$1" down private-abcdef123456 > "$work/out" 2> "$work/err" || exit_code=$?
test "$exit_code" = 1
test ! -e "$work/unexpected"
test -s "$work/deployments"
grep -Fq 'temporary client, demo sandbox' "$work/err"
if grep -Eq 'sensitive-test-output|Unhandled exception' "$work/err"; then exit 1; fi
echo 'PASS demo cleanup ownership, independent attempts and redacted diagnostics'

# The default preflight must inspect the public group before any VNet or ACI command.
cat > "$work/az" <<'FAKE'
#!/bin/bash
case "$1 $2" in
  "account show") echo "{\"id\":\"$SUBSCRIPTION\",\"environmentName\":\"AzureCloud\",\"tenantId\":\"offline\"}" ;;
  "resource show") echo '{"location":"eastus2","properties":{"publicNetworkAccess":"Enabled","defaultDomain":"test.eastus2.azurecontainerapps.io"}}' ;;
  "cognitiveservices account") echo '{"properties":{"publicNetworkAccess":"Enabled","disableLocalAuth":true},"tags":{"acaTaskDemo":"offline"}}' ;;
  "identity show") echo '{"id":"identity","tags":{"acaTaskDemo":"offline"}}' ;;
  "ad signed-in-user") echo "$SUBSCRIPTION" ;;
  *) exit 2 ;;
esac
FAKE
cat > "$work/aca" <<'FAKE'
#!/bin/bash
[[ "$*" == *"sandbox list --selector demo=public-"* ]] || exit 2
echo '[]'
FAKE
PATH="$work" "$1" check > "$work/public"
grep -Fq 'PASS preflight' "$work/public"
PATH="$work" "$1" down public-abcdef123456 > "$work/public"
grep -Fq 'PASS cleanup public-abcdef123456' "$work/public"
echo 'PASS default demo preflight and cleanup without private networking'
