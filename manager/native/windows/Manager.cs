using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace VoiceCallMCP
{
    internal sealed class ManagerReply
    {
        public int ExitCode;
        public string Output = "";

        public Dictionary<string, object> Json()
        {
            try { return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Output); }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        public string Error()
        {
            var json = Json();
            object error;
            if (json != null && json.TryGetValue("error", out error) && error is string) return (string)error;
            return "The manager could not complete this request.";
        }
    }

    internal sealed class Status
    {
        private readonly Dictionary<string, object> values;

        private Status(Dictionary<string, object> values) { this.values = values; }

        public static Status Read(ManagerReply response)
        {
            var value = response.Json();
            if (response.ExitCode != 0 || value == null) return null;
            var status = new Status(value);
            return status.Text("state").Length == 0 ? null : status;
        }

        private bool Flag(string key)
        {
            object value;
            return values.TryGetValue(key, out value) && value is bool && (bool)value;
        }

        private string Text(string key)
        {
            object value;
            return values.TryGetValue(key, out value) && value is string ? (string)value : "";
        }

        public bool Installed { get { return Flag("installed"); } }
        public bool Running { get { return Flag("running"); } }
        public bool Startup { get { return Flag("startup"); } }
        public bool UpdateAvailable { get { return Flag("updateAvailable"); } }
        public string EngineState { get { return Text("engineState"); } }
        public string PodmanDownload { get { return Text("podmanDownload"); } }
        public string Channel { get { return Text("channel"); } }
        public string Version { get { return Text("version"); } }
        public string Dashboard { get { return Text("dashboard"); } }
        public string Message { get { return Text("message"); } }
        public bool Retained { get { return Flag("retained"); } }
        public string DataPath { get { return Text("dataPath"); } }
        public string Checkout { get { return Text("checkout"); } }

        public string EngineName
        {
            get
            {
                var engine = Text("engine");
                return engine == "docker" ? "Docker Desktop" : engine.Length == 0 ? "Container engine" : engine;
            }
        }

        public string Headline
        {
            get
            {
                switch (Text("state"))
                {
                    case "running": return "Running";
                    case "stopped": return "Stopped";
                    case "unhealthy": return "Needs attention";
                    default: return "Ready to set up";
                }
            }
        }
    }

    internal static class Manager
    {
        private static readonly string Executable = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "voice-call-manager.exe");

        // Windows uses backslash escaping only before quotes and before the closing quote.
        private static string Quote(string value)
        {
            return "\"" + Regex.Replace(value, "(\\\\*)\"", "$1$1\\\"")
                .Replace("\0", "") + new string('\\', value.Length - value.TrimEnd('\\').Length) + "\"";
        }

        private static ProcessStartInfo ProcessInfo(IEnumerable<string> args)
        {
            var parts = new List<string>();
            foreach (var arg in args) parts.Add(Quote(arg));
            return new ProcessStartInfo(Executable, String.Join(" ", parts)) { UseShellExecute = false, CreateNoWindow = true };
        }

        public static void StartDaemon()
        {
            try
            {
                using (var process = Process.Start(ProcessInfo(new[] { "serve" }))) { }
            }
            catch (System.ComponentModel.Win32Exception) { /* The status request reports a missing manager. */ }
        }

        public static ManagerReply Run(IEnumerable<string> args, string passphrase, IProgress<string> progress)
        {
            var info = ProcessInfo(args);
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.RedirectStandardInput = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            using (var process = new Process { StartInfo = info })
            {
                if (progress != null) process.ErrorDataReceived += (sender, e) =>
                {
                    if (!String.IsNullOrEmpty(e.Data)) progress.Report(e.Data.Substring(0, Math.Min(e.Data.Length, 240)));
                };
                try
                {
                    process.Start();
                    process.BeginErrorReadLine();
                    if (passphrase != null)
                    {
                        var bytes = Encoding.UTF8.GetBytes(passphrase + "\n");
                        process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                        process.StandardInput.BaseStream.Flush();
                    }
                    process.StandardInput.Close();
                    var output = process.StandardOutput.ReadToEnd();
                    process.WaitForExit();
                    return new ManagerReply { ExitCode = process.ExitCode, Output = output };
                }
                catch (System.ComponentModel.Win32Exception) { return new ManagerReply { ExitCode = 1 }; }
                catch (IOException) { return new ManagerReply { ExitCode = 1 }; }
            }
        }
    }
}
