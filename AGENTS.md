# Maintaining Remote AHP

## C# changes

- Prefer simple control flow and composition. Add an abstraction or dependency when it solves a concrete problem in this codebase.
- Keep argument handling in `Commands` and startup wiring in `Program.cs`. Preserve the short `connect NAME` path for ACA and VS Code. A direct `connect URL` must work without Azure credentials or a session map.
- Keep Azure identity and private ingress separate from AHP messages and WebSocket forwarding. Keep trial provisioning and relays out of the shipped client.
- Preserve cancellation, disposal and shutdown behavior. Keep host tokens and private endpoint URLs out of logs and error messages.
- Keep NativeAOT enabled for the default client. Investigate trimming and AOT warnings before adding suppressions.
- Before substantial refactoring, run the relevant checks and add coverage for any behavior they miss. Keep behavior changes separate from mechanical cleanup.

## Dependencies and validation

- Put direct NuGet versions in [Directory.Packages.props](Directory.Packages.props). Use versionless package references in the consuming projects. Keep the broker conditional. The sandbox receives a copy of the same props file.
- Run `dotnet build RemoteAHP.slnx` and `dotnet format RemoteAHP.slnx --verify-no-changes --no-restore`. Build changed file-based apps separately with `dotnet build path/to/file.cs`.
- For client changes, run the [native build and offline checks](docs/connect.md#native-build). The bridge and CLI checks are executable programs.
- The solution includes a deliberate failure in `trial/fixture`. A solution-wide `dotnet test` runs that demonstration. Preserve the expected 401 versus actual 200 in `AnonymousGet`. Building the trial tools requires no live Azure resources.
