if (rules.Count != count + (inferenceId == "" ? 0 : 1)) { return __DENY__; }
if (inferenceId != "") {
    var model = rules[count];
    var target = model["match"];
    var action = model["action"];
    if ((string)model["name"] != "foundry-responses"
        || ((JArray)model["proxyActions"])?.Count &gt; 0
        || (string)target["host"] != "{{ahp-foundry-account}}.services.ai.azure.com"
        || (string)target["scheme"] != "https" || (string)target["path"] != "/openai/v1/responses"
        || (bool?)target["normalizePath"] == false
        || !JToken.DeepEquals(target["methods"], new JArray("POST"))) { return __DENY__; }
    if ("{{ahp-foundry-app}}" != "none") {
        var h = model["hookRef"];
        if (action != null || (string)h["endpoint"] != "{{ahp-inference-url}}"
            || (string)h["failBehavior"] != "Deny" || (int?)h["timeoutMs"] != 10000
            || ((string)h["routingMode"] ?? "Default") != ("{{ahp-vnet}}" == "none" ? "Default" : "Vnet")
            || ((JArray)h["requestHeaders"])?.Count &gt; 0 || ((JArray)h["authHeaders"]).Count != 1) { return __DENY__; }
        var a = h["authHeaders"][0];
        var m = a["valueRef"]["managedIdentityRef"];
        if (!String.Equals((string)a["name"], "Authorization", StringComparison.OrdinalIgnoreCase)
            || (string)a["operation"] != "Set" || a["value"] != null || a["valueRef"]["secretRef"] != null
            || (string)m["type"] != "UserAssigned" || (string)m["resource"] != "api://{{ahp-hook-api}}"
            || (string)m["format"] != "Bearer {value}"
            || !String.Equals((string)m["identityResourceId"], "{{ahp-proxy-id}}", StringComparison.OrdinalIgnoreCase)) { return __DENY__; }
    } else {
        if (model["hookRef"] != null || (string)action["type"] != "Transform" || action["host"] != null || action["scheme"] != null
            || action["path"] != null || action["forward"] != null || action["forwardProxy"] != null) { return __DENY__; }
        var headers = (JArray)action["headers"];
        if (headers.Count != 2 || !String.Equals((string)headers[0]["name"], "api-key", StringComparison.OrdinalIgnoreCase)
            || (string)headers[0]["operation"] != "Remove" || headers[0]["value"] != null || headers[0]["valueRef"] != null
            || !String.Equals((string)headers[1]["name"], "Authorization", StringComparison.OrdinalIgnoreCase)
            || (string)headers[1]["operation"] != "Set" || headers[1]["value"] != null
            || headers[1]["valueRef"]["secretRef"] != null) { return __DENY__; }
        var binding = headers[1]["valueRef"]["managedIdentityRef"];
        if ((string)binding["type"] != "UserAssigned" || (string)binding["format"] != "Bearer {value}"
            || (string)binding["resource"] != "https://cognitiveservices.azure.com"
            || !String.Equals((string)binding["identityResourceId"], inferenceId, StringComparison.OrdinalIgnoreCase)) { return __DENY__; }
    }
}
