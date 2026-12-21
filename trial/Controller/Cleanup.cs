using System.Text.Json.Nodes;

namespace RemoteAHP.Trial;

// Recheck the ownership markers before deleting any resource. Try each cleanup independently.
public sealed partial class SandboxTrial
{
    private JsonArray Clients() =>
        Az("container", "list", "-g", rg, "--query", $"[?name=='{client}'].tags").AsArray();

    private JsonArray Deployments() =>
        Az("deployment", "group", "list", "-g", rg, "--query", $"[?name=='{deployment}'].name").AsArray();

    private bool Cleanup()
    {
        var errors = new List<string>();

        void Attempt(string what, Action action)
        {
            try
            {
                Phase("Removing " + what);
                action();
            }
            catch
            {
                errors.Add(what);
            }
        }

        Attempt("temporary client", RemoveClient);
        Attempt("trial sandbox", RemoveSandbox);
        Attempt("trial deployment", RemoveDeployment);

        if (errors.Count == 0)
        {
            Attempt("local host key", () =>
            {
                if (Directory.Exists(dir) && new DirectoryInfo(dir).LinkTarget == null)
                    File.Delete(Path.Combine(dir, "host.key"));
            });
        }

        if (errors.Count > 0)
        {
            Console.Error.WriteLine($"Cleanup incomplete for {run}. Inspect: {string.Join(", ", errors)}.");
            return false;
        }

        Console.WriteLine($"PASS cleanup {run}");
        return true;
    }

    private void RemoveClient()
    {
        foreach (var item in Clients())
        {
            Check(item!["acawssRun"]!.ToString() == run);
            Az("container", "delete", "-g", rg, "-n", client, "--yes");
        }
        Check(Clients().Count == 0);
    }

    private void RemoveSandbox()
    {
        var rows = Rows();
        Check(rows.Count <= 1);
        foreach (var item in rows)
        {
            var id = Guid.Parse(item!["id"]!.ToString()).ToString();
            Check((sid == null || id == sid) && item["labels"]!["trial"]!.ToString() == label);
            Sandbox("delete", "--id", id, "--yes", "--wait-timeout", "90");
        }
        Check(Rows().Count == 0);
    }

    private void RemoveDeployment()
    {
        if (Deployments().Count > 0)
        {
            var record = Az("deployment", "group", "show", "-g", rg, "-n", deployment);
            Check(record["properties"]!["parameters"]!["runId"]!["value"]!.ToString() == run);
            Az("deployment", "group", "delete", "-g", rg, "-n", deployment);
        }

        Check(Deployments().Count == 0);
    }
}
