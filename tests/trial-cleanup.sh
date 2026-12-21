#!/bin/bash
# Run against the built trial controller with no real Azure executables on PATH.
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
PATH="$work" "$1" down abcdef123456 > "$work/out" 2> "$work/err" || exit_code=$?
test "$exit_code" = 1
test ! -e "$work/unexpected"
test -s "$work/deployments"
grep -Fq 'temporary client, trial sandbox' "$work/err"
if grep -Eq 'sensitive-test-output|Unhandled exception' "$work/err"; then exit 1; fi
echo 'PASS trial cleanup ownership, independent attempts and redacted diagnostics'
