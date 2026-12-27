if (((string)vm["labels"]["inference"] ?? "none") != "{{ahp-foundry-revision}}") { return __DENY__; }
var ids = JObject.Parse(Encoding.UTF8.GetString(Convert.FromBase64String((string)context.Variables["inferenceMap"])));
var identities = (JArray)vm["identitySettings"];
if (identities == null || identities.Count != ids.Count + 1) { return __DENY__; }
var expectedIds = new JArray("{{ahp-proxy-id}}");
foreach (var pair in ids.Properties()) { expectedIds.Add((string)pair.Value); }
foreach (var expectedId in expectedIds) {
    var matches = 0;
    foreach (var setting in identities) {
        if (!String.Equals((string)setting["lifecycle"], "None", StringComparison.OrdinalIgnoreCase)) { return __DENY__; }
        if (String.Equals((string)setting["identity"], (string)expectedId, StringComparison.OrdinalIgnoreCase)) { matches++; }
    }
    if (matches != 1) { return __DENY__; }
}
