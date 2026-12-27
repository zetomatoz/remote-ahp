<!-- Used for enrollment status and the ACA callback. Only APIM ever sees the
     platform assertion. Never extract identity from a downstream access token. -->
<choose>
    <when condition='@("{{ahp-foundry-app}}" != "none" &amp;&amp; Regex.IsMatch((string)context.Variables["owner"], @"\A[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\z"))'>
        <get-authorization-context provider-id="remote-ahp-foundry"
            authorization-id='@("dev-" + (string)context.Variables["owner"])'
            context-variable-name="platform" identity-type="managed" ignore-error="true" />
        <choose>
            <when condition='@(context.Variables.ContainsKey("platform") &amp;&amp; !String.IsNullOrEmpty(((Authorization)context.Variables["platform"])?.AccessToken))'>
                <validate-azure-ad-token tenant-id="{{ahp-tenant}}" token-value='@(((Authorization)context.Variables["platform"]).AccessToken)'
                    failed-validation-httpcode="403" output-token-variable-name="assertion">
                    <client-application-ids><application-id>{{ahp-foundry-client}}</application-id></client-application-ids>
                    <audiences><audience>api://{{ahp-foundry-app}}</audience></audiences>
                    <required-claims>
                        <claim name="ver"><value>1.0</value></claim>
                        <claim name="tid"><value>{{ahp-tenant}}</value></claim>
                        <claim name="scp" match="any" separator=" "><value>Inference.Use</value></claim>
                    </required-claims>
                </validate-azure-ad-token>
                <choose>
                    <when condition='@(String.Equals(((Jwt)context.Variables["assertion"]).Claims.GetValueOrDefault("oid",""), (string)context.Variables["owner"], StringComparison.OrdinalIgnoreCase))'>
                        <set-variable name="clientSecret" value="{{ahp-foundry-secret}}" />
                        <!-- Retry only a transient token exchange, never a model request or denial. -->
                        <retry condition='@{
                            var r = context.Variables.GetValueOrDefault&lt;IResponse&gt;("exchange", null);
                            return context.Elapsed.TotalMilliseconds &lt; 6000 &amp;&amp; (r == null || r.StatusCode &gt;= 500);
                        }' count="1" interval="1">
                            <send-request mode="new" response-variable-name="exchange" timeout="2" ignore-error="true">
                                <set-url>https://login.microsoftonline.com/{{ahp-tenant}}/oauth2/v2.0/token</set-url>
                                <set-method>POST</set-method>
                                <set-header name="Content-Type" exists-action="override"><value>application/x-www-form-urlencoded</value></set-header>
                                <set-body>@("client_id={{ahp-foundry-app}}&amp;grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer"
                                    + "&amp;requested_token_use=on_behalf_of&amp;scope=https%3A%2F%2Fcognitiveservices.azure.com%2F.default"
                                    + "&amp;client_secret=" + Uri.EscapeDataString((string)context.Variables["clientSecret"])
                                    + "&amp;assertion=" + Uri.EscapeDataString(((Authorization)context.Variables["platform"]).AccessToken))</set-body>
                            </send-request>
                        </retry>
                        <set-variable name="foundryVerified" value='@{
                            var r = context.Variables.GetValueOrDefault&lt;IResponse&gt;("exchange", null);
                            if (r == null || r.StatusCode != 200) { return false; }
                            var token = r.Body.As&lt;JObject&gt;(preserveContent:true);
                            return (string)token["token_type"] == "Bearer" &amp;&amp; !String.IsNullOrWhiteSpace((string)token["access_token"])
                                &amp;&amp; ((long?)token["expires_in"] ?? 0L) &gt; 30L;
                        }' />
                    </when>
                </choose>
            </when>
        </choose>
    </when>
</choose>
