using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Probe
{
    [STAThread]
    static int Main(string[] args)
    {
        var result = 1;
        using var window = new Form();
        using var view = new WebView2 { Dock = DockStyle.Fill };
        window.Controls.Add(view);
        window.Shown += async (_, _) =>
        {
            try
            {
                var environment = await CoreWebView2Environment.CreateAsync(null, args[0]);
                Console.WriteLine($"WebView2 {environment.BrowserVersionString}");
                await view.EnsureCoreWebView2Async(environment);
                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = false;
                core.SetVirtualHostNameToFolderMapping("eme.test", Path.Join(AppContext.BaseDirectory, "site"),
                    CoreWebView2HostResourceAccessKind.Deny);
                core.NavigationCompleted += (_, e) => Console.WriteLine($"Navigation {e.WebErrorStatus}");
                core.Navigate("https://eme.test/index.html");
                for (int i = 0; i < 240; ++i)
                {
                    await Task.Delay(500);
                    var json = await core.ExecuteScriptAsync("window.probe && window.probe()");
                    if (json == "null") continue;
                    using var report = JsonDocument.Parse(json);
                    foreach (var line in report.RootElement.GetProperty("lines").EnumerateArray())
                        Console.WriteLine(line.GetString());
                    var state = report.RootElement.GetProperty("state").GetString();
                    if (state == "running") continue;
                    result = state == "played" ? 0 : 2;
                    break;
                }
                // Leave the runtime alive for a possible first-use component download.
                if (result == 2 && args.Length > 1) await Task.Delay(90000);
                if (result == 1) Console.WriteLine("Probe timed out");
            }
            catch (Exception e) { Console.Error.WriteLine(e); }
            window.Close();
        };
        Application.Run(window);
        return result;
    }
}
