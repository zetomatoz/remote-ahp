// APIM sees a webhook with destination metadata, never the original Git HTTP request.
// This disposable pilot has one fixed owner and grant. The guest supplies neither.
import { strict as assert } from 'node:assert';
import { path } from './git-policy.mts';

type Grant = {
    sub: string;
    run: string;
    tenant: string;
    audience: string;
    client: string;
    principal: string;
    sandbox: string;
    fixture: string;
    owner: string;
    deadline: number;
    mode: 'read' | 'write' | 'deny';
};
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const xml = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const reply = (body: string) => `<return-response>
    <set-status code="200" reason="Decision"/>
    <set-header name="Cache-Control" exists-action="override"><value>no-store</value></set-header>
    <set-header name="Content-Type" exists-action="override"><value>application/json</value></set-header>
    <set-body>${xml(body)}</set-body>
</return-response>`;
const deny = reply('{"decision":{"type":"Deny"},"cacheTtlSeconds":0}');

export function hookXml(g: Grant) {
    assert(
        [g.sub, g.tenant, g.client, g.principal, g.sandbox, g.fixture, g.owner].every((id) => guid.test(id))
    );
    assert(g.audience === 'subscription' || guid.test(g.audience));
    assert(
        g.fixture !== g.sandbox && /^[a-f0-9]{12}$/.test(g.run) && ['read', 'write', 'deny'].includes(g.mode)
    );
    const now = Date.now();
    assert(Number.isSafeInteger(g.deadline) && g.deadline > now && g.deadline <= now + 10800000);
    const armId =
        '/subscriptions/' +
        g.sub +
        '/resourceGroups/rg-ahp-pilot-' +
        g.run +
        '/providers/Microsoft.App/sandboxGroups/ahpsg' +
        g.run;
    const active = 'DateTime.UtcNow.Ticks / 10000L - 62135596800000L < ' + g.deadline + 'L';
    const allowed = `@{
        var h = context.Request.Body.As<JObject>();
        var r = (JObject)h["request"];
        if (!String.Equals((string)h["armSandboxGroupResourceId"], "${armId}", StringComparison.OrdinalIgnoreCase)
           || (string)h["sandboxId"] != "${g.sandbox}" || r == null
           || (string)r["protocol"] != "http" || (string)r["scheme"] != "https"
           || (string)r["host"] != "${g.fixture}--8080.eastus2.adcproxy.io") { return false; }
        var method = (string)r["method"];
        var path = (string)r["path"];
        return (${active}) && ((method == "GET" && path == "${path}/info/refs")
           || (method == "POST" && path == "${path}/git-upload-pack")
           ${g.mode === 'write' ? '|| (method == "POST" && path == "' + path + '/git-receive-pack")' : ''});
    }`;
    const transform = `@{
        var bearer = ((Authorization)context.Variables["connection"]).AccessToken;
        if (String.IsNullOrEmpty(bearer) || !(${active})) { throw new Exception("Denied"); }
        return new JObject(
            new JProperty("cacheTtlSeconds", 0),
            new JProperty("decision", new JObject(
                new JProperty("type", "Transform"),
                new JProperty("headers", new JArray(
                    new JObject(new JProperty("operation","Remove"),new JProperty("name","Authorization")),
                    new JObject(new JProperty("operation","Remove"),new JProperty("name","Cookie")),
                    new JObject(new JProperty("operation","Set"),new JProperty("name","x-pilot-git"),new JProperty("value","Bearer " + bearer))
                ))
            ))
        ).ToString(Newtonsoft.Json.Formatting.None);
    }`;
    const issue = `<choose><when condition='${xml(allowed)}'>
      <get-authorization-context provider-id="direct-${g.owner}" authorization-id="owner-${g.owner}" context-variable-name="connection" identity-type="managed" ignore-error="false" />
      ${reply(transform)}
    </when><otherwise>${deny}</otherwise></choose>`;
    const authenticate =
        g.audience === 'subscription'
            ? `<choose><when condition='@(context.Subscription == null || context.Subscription.Id != "proxy-${g.run}")'>${deny}</when></choose>`
            : `<validate-azure-ad-token tenant-id="${g.tenant}" failed-validation-httpcode="401">
      <client-application-ids><application-id>${g.client}</application-id></client-application-ids>
      <audiences><audience>api://${g.audience}</audience></audiences>
      <required-claims>
        <claim name="tid"><value>${g.tenant}</value></claim>
        <claim name="oid"><value>${g.principal}</value></claim>
      </required-claims>
    </validate-azure-ad-token>`;
    return `<policies><inbound><base/>
    ${authenticate}
    ${g.mode === 'deny' ? deny : issue}
    </inbound><backend><base/></backend><outbound><base/></outbound><on-error>${deny}</on-error></policies>`;
}
