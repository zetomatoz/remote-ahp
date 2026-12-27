// Shared checks for the foundation and gateway. Entra object IDs are the only keys
// the gateway accepts. Values are local UAMI names, never user-supplied ARM paths.
@export()
type identityMap = { *: string }

func hex(value string) bool => empty(filter(range(0, length(value)), i => !contains('0123456789abcdef', substring(value, i, 1))))
@export()
func isGuid(value string) bool => join(map(split(value, '-'), part => string(length(part))), '-') == '8-4-4-4-12' && hex(replace(value, '-', ''))
func identityName(value string) bool => !contains([
  length(value) >= 3 && length(value) <= 128
  !contains('_-', take(value, 1))
  empty(filter(range(0, length(value)), i => !contains('abcdefghijklmnopqrstuvwxyz0123456789_-', toLower(substring(value, i, 1)))))
], false)
func distinct(names array) bool => length(union(names, names)) == length(names)

@export()
func checkedIdentities(identities identityMap, proxy string) object => contains([
  length(identities) <= 8
  identityName(proxy)
  empty(filter(items(identities), entry => !isGuid(entry.key) || !identityName(entry.value)))
  distinct(concat([toLower(proxy)], map(items(identities), entry => toLower(entry.value))))
], false) ? fail('Use up to eight developer object IDs and a unique managed identity per developer, separate from the webhook identity.') : identities
