// Disposable, operator-installed policies. A guest cannot select the destination,
// the owner, the Credential Manager connection, or the identity used for OBO.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

export type OboGrant = {
    tenant: string;
    groupId: string;
    sandbox: string;
    owner: string;
    account: string;
    audience: string;
    client: string;
    principal: string;
    middleTierId: string;
    authorizationClientId: string;
    providerId: string;
    connectionId: string;
    deadline: number; // epoch milliseconds
    revoked?: boolean;
    evidenceAccount?: string;
};
type Operator = { oid: string; client: string; audience: string; scope: string };

const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const group = /^\/subscriptions\/([a-f0-9-]+)\/resourceGroups\/[a-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/sandboxGroups\/[a-z0-9-]{1,64}$/i;
const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll("'", '&apos;');

function validate(g: OboGrant, operator?: Operator) {
    const ids = [g.tenant, g.sandbox, g.owner, g.audience, g.client, g.principal, g.middleTierId, g.authorizationClientId];
    if (operator) {
        ids.push(operator.oid, operator.client, operator.audience);
        assert(typeof operator.scope === 'string' && /^[a-zA-Z][a-zA-Z0-9.]{1,63}$/.test(operator.scope));
    }
    assert(ids.every((id) => typeof id === 'string' && guid.test(id)));
    assert(typeof g.groupId === 'string' && guid.test(group.exec(g.groupId)?.[1]?.toLowerCase() ?? ''));
    assert(typeof g.account === 'string' && /^[a-z][a-z0-9]{2,40}$/.test(g.account));
    assert([g.providerId, g.connectionId].every((v) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(v)));
    assert(g.middleTierId !== g.audience && g.middleTierId !== g.authorizationClientId);
    assert(g.owner !== g.principal);
    if (g.evidenceAccount !== undefined)
        assert(typeof g.evidenceAccount === 'string' && /^ahpobo[0-9a-f]{12}$/.test(g.evidenceAccount));
    assert(g.revoked === undefined || typeof g.revoked === 'boolean');
    const now = Date.now();
    assert(Number.isSafeInteger(g.deadline) && (g.revoked || (g.deadline > now && g.deadline <= now + 10800000)));
}

function reply(body: string) {
    return `<return-response>
        <set-status code="200" reason="OK" />
        <set-header name="Cache-Control" exists-action="override"><value>no-store</value></set-header>
        <set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header>
        <set-body>${xml(body)}</set-body>
    </return-response>`;
}

const deny = reply('{"decision":{"type":"Deny"},"cacheTtlSeconds":0}');
const unauthorized = '<return-response><set-status code="401" reason="Unauthorized" /></return-response>';
const transform = reply(`@{
    var result = ((IResponse)context.Variables["exchange"]).Body.As<JObject>();
    var headers = new JArray(
        new JObject(new JProperty("operation","Remove"),new JProperty("name","api-key")),
        new JObject(new JProperty("operation","Set"),new JProperty("name","Authorization"),
            new JProperty("value","Bearer " + (string)result["access_token"])));
    return new JObject(new JProperty("cacheTtlSeconds", 0),
        new JProperty("decision", new JObject(new JProperty("type","Transform"),
            new JProperty("headers",headers)))).ToString(Newtonsoft.Json.Formatting.None);
}`);

function caller(g: OboGrant, operator?: Operator) {
    return `<validate-azure-ad-token tenant-id="${g.tenant}" failed-validation-httpcode="401" output-token-variable-name="caller">
        <client-application-ids><application-id>${operator?.client ?? g.client}</application-id></client-application-ids>
        <audiences><audience>api://${operator?.audience ?? g.audience}</audience></audiences>
        <required-claims>
            <claim name="tid"><value>${g.tenant}</value></claim>
            <claim name="oid"><value>${operator?.oid ?? g.principal}</value></claim>
            ${operator ? `<claim name="scp" match="any" separator=" "><value>${operator.scope}</value></claim>` : ''}
        </required-claims>
    </validate-azure-ad-token>`;
}

function request(g: OboGrant, diagnostic: boolean) {
    const post = 'context.Request.Method == "POST" && context.Request.Url.Query.Count == 0';
    if (diagnostic)
        return xml(`@(${post} && (context.Request.Body == null || String.IsNullOrEmpty(context.Request.Body.As<string>())))`);
    return xml(`@{
        if (!(${post})) { return false; }
        var h = context.Request.Body.As<JObject>();
        var r = (JObject)h["request"];
        return String.Equals((string)h["armSandboxGroupResourceId"], "${g.groupId}", StringComparison.OrdinalIgnoreCase)
            && (string)h["sandboxId"] == "${g.sandbox}" && r != null
            && (string)r["protocol"] == "http" && (string)r["scheme"] == "https"
            && (string)r["host"] == "${g.account}.services.ai.azure.com"
            && (r["port"] == null || (int?)r["port"] == 443)
            && (string)r["method"] == "POST" && (string)r["path"] == "/openai/v1/responses";
    }`);
}

// The only JWT we inspect here is issued to the middle tier itself. The returned
// Cognitive Services access token stays opaque, even in the operator check.
const delegated = readFileSync(new URL('../../infra/enterprise/policies/verify-delegation.inc', import.meta.url), 'utf8');

function exchange(g: OboGrant, active: string) {
    // Exercise the same assertion validation, deadline and retry policy as Managed Mode.
    // Only the isolation test can deliberately select another developer's connection.
    const policy = delegated
        .replaceAll('{{ahp-tenant}}', g.tenant)
        .replaceAll('{{ahp-foundry-app}}', g.middleTierId)
        .replaceAll('{{ahp-foundry-client}}', g.authorizationClientId)
        .replaceAll('{{ahp-foundry-secret}}', '{{obo-secret}}')
        .replace('provider-id="remote-ahp-foundry"', 'provider-id="' + g.providerId + '"')
        .replace(/authorization-id='[^']*'/, 'authorization-id="' + g.connectionId + '"');
    return `<set-variable name="owner" value="${g.owner}" />
    <set-variable name="stage" value="connection" />
    ${policy}
    <set-variable name="serverTime" value='@(DateTimeOffset.UtcNow.ToUnixTimeSeconds())' />
    <set-variable name="ownerMatch" value='@(context.Variables.ContainsKey("assertion") &amp;&amp; String.Equals(((Jwt)context.Variables["assertion"]).Claims.GetValueOrDefault("oid",""), (string)context.Variables["owner"], StringComparison.OrdinalIgnoreCase))' />
    <set-variable name="stage" value='@{
        if (!context.Variables.ContainsKey("assertion")) { return "connection"; }
        if (!(bool)context.Variables["ownerMatch"]) { return "owner"; }
        if (!context.Variables.GetValueOrDefault&lt;bool&gt;("foundryVerified", false)) { return "obo"; }
        return ${active} ? "complete" : "expired";
    }' />`;
}

const timing = `
    var claims = ((Jwt)context.Variables["assertion"]).Claims;
    var data = ((IResponse)context.Variables["exchange"]).Body.As<JObject>(preserveContent:true);
    info["serverTime"] = (long)context.Variables["serverTime"];
    info["assertionIat"] = long.Parse(claims.GetValueOrDefault("iat","0"));
    info["assertionExp"] = long.Parse(claims.GetValueOrDefault("exp","0"));
    info["expiresIn"] = (long)data["expires_in"];
    info["extExpiresIn"] = (long?)data["ext_expires_in"] ?? 0L;`;

// Write before releasing the transform. No diagnostic call creates an evidence
// record, and neither the inbound headers nor the exchange response are copied.
function record(g: OboGrant) {
    if (!g.evidenceAccount) return '';
    return `<send-request mode="new" response-variable-name="stored" timeout="1" ignore-error="false">
        <set-url>@("https://${g.evidenceAccount}.blob.core.windows.net/evidence/" + ((long)context.Variables["serverTime"]).ToString() + "-" + context.RequestId.ToString() + ".json")</set-url>
        <set-method>PUT</set-method>
        <set-header name="x-ms-version" exists-action="override"><value>2023-11-03</value></set-header>
        <set-header name="x-ms-date" exists-action="override"><value>@(DateTime.UtcNow.ToString("R"))</value></set-header>
        <set-header name="x-ms-blob-type" exists-action="override"><value>BlockBlob</value></set-header>
        <set-header name="If-None-Match" exists-action="override"><value>*</value></set-header>
        <set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header>
        <set-body>@{
            var info = new JObject(new JProperty("sandbox","${g.sandbox}"));
            ${xml(timing)}
            return info.ToString(Newtonsoft.Json.Formatting.None);
        }</set-body>
        <authentication-managed-identity resource="https://storage.azure.com/" />
    </send-request>
    <choose><when condition='@(((IResponse)context.Variables["stored"]).StatusCode != 201)'>${deny}</when></choose>`;
}

const diagnostic = reply(`@{
    var stage = (string)context.Variables["stage"];
    var info = new JObject(
        new JProperty("status",stage == "complete" ? "ok" : "denied"),
        new JProperty("stage",stage),
        new JProperty("serverTime",DateTimeOffset.UtcNow.ToUnixTimeSeconds()),
        new JProperty("ownerMatch",context.Variables.GetValueOrDefault<bool>("ownerMatch",false)),
        new JProperty("aadsts",0));
    if (stage == "complete") {
        ${timing}
    } else if (stage == "obo" && context.Variables.GetValueOrDefault<IResponse>("exchange", null) != null) {
        var error = ((IResponse)context.Variables["exchange"]).Body.As<JObject>();
        var codes = (JArray)error["error_codes"];
        if (codes != null && codes.Count > 0) { info["aadsts"] = (long)codes[0]; }
    }
    return info.ToString(Newtonsoft.Json.Formatting.None);
}`);

function policy(g: OboGrant, operator?: Operator) {
    validate(g, operator);
    const active = `DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() &lt; ${g.deadline}L`;
    const issue = `<set-variable name="stage" value="request" />
    <choose><when condition='${request(g, !!operator)}'>
        <set-variable name="stage" value="expired" />
        <choose><when condition='@(${active})'>
            ${exchange(g, active)}
        </when></choose>
    </when></choose>`;
    const deliver = `<choose><when condition='@((string)context.Variables["stage"] == "complete")'>
        ${record(g)}
        <choose><when condition='@(${active})'>${transform}</when></choose>
    </when></choose>
    ${deny}`;
    const failed = operator
        ? `<choose><when condition='@(!context.Variables.ContainsKey("caller"))'>${unauthorized}</when></choose>
            ${reply(`@(new JObject(new JProperty("status","denied"),
                new JProperty("stage",context.Variables.GetValueOrDefault<string>("stage","request")),
                new JProperty("serverTime",DateTimeOffset.UtcNow.ToUnixTimeSeconds()),
                new JProperty("ownerMatch",context.Variables.GetValueOrDefault<bool>("ownerMatch",false)),
                new JProperty("aadsts",0)).ToString())`)}`
        : deny;
    const value = `<policies><inbound><base />
    ${caller(g, operator)}
    ${g.revoked ? '<set-variable name="stage" value="revoked" />' : issue}
    ${operator ? diagnostic : g.revoked ? deny : deliver}
    </inbound><backend><base /></backend><outbound><base /></outbound><on-error>${failed}</on-error></policies>`;
    assert(Buffer.byteLength(value) <= 16 * 1024);
    return value;
}

export function oboXml(g: OboGrant) {
    return policy(g);
}

export function oboCheckXml(g: OboGrant, operator: Operator) {
    assert(operator);
    return policy(g, operator);
}
