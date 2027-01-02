// Strict wire subset of OpenShell v0.1.15 proto/{openshell,datamodel,sandbox}.proto.
// Credentials are write-only here. Reading a provider never decodes secret fields.
import { parse } from 'protobufjs';

const schema = parse(`syntax = "proto3";
message Empty {}
message Caller { string subject = 1; repeated string roles = 3; string identityProvider = 5; }
message Lookup { string name = 1; Scope workspaceScope = 2; }
message SandboxStatus { int32 phase = 6; }
message Sandbox { Meta metadata = 1; SandboxStatus status = 3; Spec spec = 2; }
message Workspace { Meta metadata = 1; }
message WorkspaceResult { Workspace workspace = 1; }
message WorkspaceCreate { string name = 1; map<string,string> labels = 2; string requestId = 3; }
message MemberRequest { Scope workspaceScope = 1; string principalSubject = 2; int32 role = 3; string requestId = 4; }
message MemberList { Scope workspaceScope = 1; int32 pageSize = 2; }
message Member { string principalSubject = 2; int32 role = 3; }
message Members { repeated Member members = 1; string nextPageToken = 2; }
message ListRequest { int32 pageSize = 1; Scope workspaceScope = 4; }
message Inventory { repeated Sandbox sandboxes = 1; string nextPageToken = 2; }
message Create { Spec spec = 1; string name = 2; map<string,string> labels = 3; Scope workspaceScope = 7; string requestId = 8; }
message Spec { map<string,string> environment = 5; Template template = 6; Policy policy = 7; repeated string providers = 8; repeated string command = 12; }
message Template { string image = 1; string runtimeClassName = 2; Struct resources = 7; }
message Struct { map<string,Value> fields = 1; }
message Value { string stringValue = 3; Struct structValue = 5; }
message SandboxResult { Sandbox sandbox = 1; }
message Target { string host = 1; uint32 port = 2; }
message Init { string sandbox = 1; string workspace = 3; Target tcp = 6; }
message Frame { Init init = 1; bytes data = 2; }
message Scope { string workspace=1; }
message ProfileLookup { string id=1; Scope workspaceScope=2; }
message Lint { repeated Item profiles=1; Scope workspaceScope=2; }
message LintResult { bool valid=2; bool supportsStablePlaceholder=3; }
message ImportProfiles { repeated Item profiles=1; Scope workspaceScope=2; string requestId=3; }
message Imported { bool imported=3; }
message Item { bytes profile=1; string source=2; }
message Profile { string id=1; string displayName=2; string description=3; int32 category=4; repeated Credential credentials=5; repeated Endpoint endpoints=6; repeated Binary binaries=7; bool inferenceCapable=8; bytes discovery=9; uint64 resourceVersion=10; string source=12; string scope=13; }
message Credential {string name=1; repeated string envVars=3; bool required=4; string authStyle=5; string headerName=6; bool stablePlaceholder=12; }
message Endpoint { string host=1; uint32 port=2; string protocol=3; int32 enforcement=5; repeated Rule rules=7; repeated string allowedIps=8; string path=15; }
message Rule { Allow allow=1; } message Allow { string method=1; string path=2; } message Binary { string path=1; }
message Meta {string id=1; string name=2; map<string,string> labels=4; uint64 resourceVersion=5; string workspace=7; }
message Stamp {int64 seconds=1;}
message WriteProvider { Meta metadata=1; string type=2; map<string,string> credentials=3; string profileWorkspace=6; }
message CreateProvider { WriteProvider provider=1; Scope workspaceScope=2; string requestId=3; }
message Update { WriteProvider provider=1; Scope workspaceScope=3; string requestId=4; map<string,Stamp> credentialExpirationTimes=102; }
message ReadProvider { Meta metadata=1; string type=2; map<string,string> config=4; string profileWorkspace=6; map<string,Stamp> credentialExpirationTimes=105; }
message ProviderResult {ReadProvider provider=1; repeated Receipt targetReceipts=2; string mutationId=3;}
message Receipt {string receiptId=1;string mutationId=2;string provider=3;string workspace=4;int32 kind=5; Desired desired=6;}
message Desired { string sandboxId=1; string sandbox=2;string attachmentEpoch=3; string providerId=4;uint64 providerResourceVersion=5;uint64 providerEnvRevision=6;uint64 configRevision=7;string policyHash=8; }
message ConfigRequest { string name=1; Scope workspaceScope=3; }
message Config { Policy policy=1; string policyHash=3; map<string,Effective> settings=4; uint64 configRevision=5; int32 policySource=6; uint64 providerEnvRevision=8; repeated bytes supervisorMiddlewareServices=9; string workspace=10; string policyValidationFailureMode=11; bool configurationAdmitted=13; string providerAttachmentEpoch=14; }
message Effective { message Value { string stringValue=1; } Value value=1; }
message Policy { uint32 version=1; Filesystem filesystem=2; Landlock landlock=3; Process process=4; map<string,NetworkRule> networkPolicies=5; map<string,bytes> networkMiddlewares=6; bytes cedarPolicy=7; map<string,NetworkRule> providerCredentialRules=8; repeated bytes endpointSettings=9; }
message Filesystem { bool includeWorkdir=1; repeated string readOnly=2; repeated string readWrite=3; }
message Landlock { string compatibility=1; } message Process { string runAsUser=1; string runAsGroup=2; }
message NetworkRule { string name=1; repeated NetworkEndpoint endpoints=2; repeated Binary binaries=3; }
message NetworkEndpoint { string host=1; uint32 port=2; string protocol=3; int32 tls=4; int32 enforcement=5; int32 access=6; repeated Rule rules=7; repeated string allowedIps=8; repeated uint32 ports=9; repeated bytes denyRules=10; bool allowEncodedSlash=11; string path=15; bool websocketCredentialRewrite=16; bool requestBodyCredentialRewrite=17; string credentialSigning=19; bytes credentialBinding=24; bool allowUninspectedCredentials=25; bool providerCredentialed=26; }
message Launch { string sandbox=1; repeated string command=2; bytes stdin=6; bool noLoginShell=10; string requestId=11; Scope workspaceScope=12; }
message Event { message Chunk { bytes data=1; } message Exit { int32 code=1; bool timedOut=2; } Chunk stdout=1; Chunk stderr=2; Exit exit=3; }
message StatusLookup { string sandbox=1;string provider=2;string receiptId=3;Scope workspaceScope=4; }
message StatusResult { Status status=1; }
message Status { Receipt receipt=1;int32 state=2;int32 reason=3;Observation observed=4; string networkInstanceId=5; }
message Observation {string sessionId=1;string attachmentEpoch=3;uint64 providerEnvRevision=4;uint64 configRevision=5;string policyHash=6;bool credentialsInstalled=7;bool policyActive=8; bool launchEnvironmentInstalled=9; string processInstanceId=10; int32 reason=11; }
`).root;

export function wire(type: string) {
    const message = schema.lookupType(type);
    return {
        encode: (data: object) => Buffer.from(message.encode(message.fromObject(data)).finish()),
        decode: (buf: Buffer) => message.toObject(message.decode(buf), { longs: String })
    };
}
