using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace VoiceCallMCP
{
    internal static class Program
    {
        internal const string Product = "Voice Call MCP";
        internal const string OpenEvent = @"Local\VoiceCallMCP.ShowMenu";
        internal const string ExitEvent = @"Local\VoiceCallMCP.ExitMenu";
        internal const string ExitedEvent = @"Local\VoiceCallMCP.MenuExited";

        private static bool Signal(string name)
        {
            try { using (var handle = EventWaitHandle.OpenExisting(name)) return handle.Set(); }
            catch (WaitHandleCannotBeOpenedException) { return false; }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Contains("--shutdown-menu"))
            {
                try
                {
                    using (var exited = EventWaitHandle.OpenExisting(ExitedEvent))
                    {
                        if (Signal(ExitEvent)) exited.WaitOne(TimeSpan.FromSeconds(5));
                    }
                }
                catch (WaitHandleCannotBeOpenedException) { }
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var removalOnly = args.Contains("--uninstall");
            if (removalOnly)
            {
                using (var removal = new Tray(false))
                {
                    removal.OpenRemoval();
                    if (!removal.Finished) Application.Run(removal);
                }
                return;
            }

            bool owner;
            using (var singleton = new Mutex(true, @"Local\VoiceCallMCP.Tray", out owner))
            {
                if (!owner) { if (!args.Contains("--login")) Signal(OpenEvent); return; }
                using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, OpenEvent))
                using (var exit = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEvent))
                using (var exited = new EventWaitHandle(false, EventResetMode.ManualReset, ExitedEvent))
                using (var tray = new Tray(true))
                {
                    tray.WatchHost(open, exit);
                    Manager.StartDaemon();
                    if (!args.Contains("--login") && !args.Contains("--updated")) tray.Show();
                    Application.Run(tray);
                    exited.Set();
                }
            }
        }
    }

    internal sealed class Tray : ApplicationContext
    {
        private readonly Color accent = Color.FromArgb(87, 62, 176);
        private readonly Form window;
        private readonly FlowLayoutPanel setup;
        private readonly FlowLayoutPanel controls;
        private readonly Label subtitle;
        private readonly Label detail;
        private readonly Label feedback;
        private readonly Label importLabel;
        private readonly Label installFeedback;
        private readonly ComboBox channel;
        private readonly LinkLabel downloadPodman;
        private readonly CheckBox loginAfterSetup;
        private readonly Button install;
        private readonly Button cancel;
        private readonly Button open;
        private readonly Button start;
        private readonly Button stop;
        private readonly Button restart;
        private readonly Button update;
        private readonly NotifyIcon tray;
        private readonly ContextMenuStrip menu;
        private readonly System.Windows.Forms.Timer timer;

        private RegisteredWaitHandle showWait;
        private RegisteredWaitHandle quitWait;
        private Status status;
        private bool loading;
        private bool busy;
        private bool installing;
        private bool cancelling;
        private string restoreSource;
        private string restorePassphrase;

        public bool Finished { get; private set; }

        public Tray(bool showTray)
        {
            window = new Form { Text = Program.Product, Width = 570, Height = 470, MinimumSize = new Size(495, 430),
                StartPosition = FormStartPosition.CenterScreen, AutoScaleMode = AutoScaleMode.Dpi,
                BackColor = Color.White, Font = new Font("Segoe UI", 10f), ShowInTaskbar = showTray, Icon = SystemIcons.Application };
            window.FormClosing += (sender, e) => { if (!Finished && showTray) { e.Cancel = true; window.Hide(); } };
            var body = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false,
                AutoScroll = true, Padding = new Padding(22, 18, 22, 18) };
            window.Controls.Add(body);
            var title = Note(Program.Product, 18f);
            title.Font = new Font(title.Font, FontStyle.Bold);
            title.ForeColor = accent;
            body.Controls.Add(title);
            subtitle = Note("Checking installation…", 11f);
            body.Controls.Add(subtitle);
            detail = Note("");
            body.Controls.Add(detail);

            setup = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Visible = false };
            var release = Row();
            release.Controls.Add(Note("Release channel"));
            channel = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 135, AccessibleName = "Release channel" };
            channel.Items.AddRange(new object[] { "Stable", "Beta", "Development" });
            release.Controls.Add(channel);
            setup.Controls.Add(release);
            var restore = Row();
            var pick = Action("Restore existing data…", ChooseRestore);
            restore.Controls.Add(pick);
            importLabel = Note("");
            restore.Controls.Add(importLabel);
            setup.Controls.Add(restore);
            loginAfterSetup = new CheckBox { Text = "Start at login once setup is complete", AutoSize = true };
            setup.Controls.Add(loginAfterSetup);
            var setupActions = Row();
            install = Action("Install Voice Call MCP", StartInstall);
            install.BackColor = accent;
            install.ForeColor = Color.White;
            install.FlatStyle = FlatStyle.Flat;
            setupActions.Controls.Add(install);
            cancel = Action("Cancel setup", CancelInstall);
            cancel.Visible = false;
            setupActions.Controls.Add(cancel);
            setup.Controls.Add(setupActions);
            downloadPodman = new LinkLabel { Text = "Download Podman manually", AutoSize = true };
            downloadPodman.LinkClicked += (sender, args) =>
            {
                try { System.Diagnostics.Process.Start(status.PodmanDownload); }
                catch (System.ComponentModel.Win32Exception) { feedback.Text = "Open " + status.PodmanDownload; }
            };
            setup.Controls.Add(downloadPodman);
            installFeedback = Note("");
            setup.Controls.Add(installFeedback);
            body.Controls.Add(setup);

            controls = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Visible = false };
            var service = Row();
            open = Action("Open dashboard", () => Perform("Opening dashboard…", new[] { "open" }));
            start = Action("Start", StartService);
            stop = Action("Stop", () => Perform("Stopping service…", new[] { "stop" }));
            restart = Action("Restart", () => Perform("Restarting service…", new[] { "restart" }));
            service.Controls.AddRange(new Control[] { open, start, stop, restart });
            controls.Controls.Add(service);
            var maintenance = Row();
            update = Action("Check for updates", Updates);
            maintenance.Controls.AddRange(new Control[] { Action("Repair…", Repair), Action("Logs…", Logs), update });
            controls.Controls.Add(maintenance);
            var data = Row();
            data.Controls.AddRange(new Control[] { Action("Export data…", Export), Action("Uninstall…", OpenRemoval) });
            controls.Controls.Add(data);
            body.Controls.Add(controls);
            feedback = Note("");
            body.Controls.Add(feedback);

            // Create the handle before background host events are connected.
            var handle = window.Handle;
            menu = new ContextMenuStrip();
            menu.Opening += (sender, args) => BuildMenu();
            tray = new NotifyIcon { Icon = SystemIcons.Application, Text = Program.Product, ContextMenuStrip = menu, Visible = showTray };
            tray.DoubleClick += (sender, args) => Show();
            timer = new System.Windows.Forms.Timer { Interval = 10000 };
            timer.Tick += (sender, args) => RefreshStatus();
            if (showTray) { timer.Start(); RefreshStatus(); }
        }

        private static Label Note(string text, float size = 10f)
        {
            return new Label { Text = text, AutoSize = true, MaximumSize = new Size(460, 0),
                Margin = new Padding(0, 4, 0, 7), Font = new Font("Segoe UI", size) };
        }

        private static Button Action(string label, Action click)
        {
            var button = new Button { Text = label, AutoSize = true, Padding = new Padding(8, 4, 8, 4) };
            button.Click += (sender, args) => click();
            return button;
        }

        private static FlowLayoutPanel Row()
        {
            return new FlowLayoutPanel { AutoSize = true, WrapContents = true, MaximumSize = new Size(475, 0), Margin = new Padding(0, 5, 0, 5) };
        }

        public void WatchHost(EventWaitHandle show, EventWaitHandle exit)
        {
            showWait = ThreadPool.RegisterWaitForSingleObject(show, (state, timeout) => Dispatch(Show), null, -1, false);
            quitWait = ThreadPool.RegisterWaitForSingleObject(exit, (state, timeout) => Dispatch(ExitThread), null, -1, true);
        }

        private void Dispatch(Action action)
        {
            if (window.IsDisposed) return;
            try { window.BeginInvoke(action); }
            catch (InvalidOperationException) { }
        }

        public void Show()
        {
            if (!window.Visible) window.Show();
            if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
            window.Activate();
            RefreshStatus();
        }

        private async void RefreshStatus()
        {
            if (loading || busy) return;
            loading = true;
            var reply = await Task.Run(() => Manager.Run(new[] { "status", "--json" }, null, null));
            loading = false;
            if (Finished || busy) return;
            var result = Status.Read(reply);
            if (result != null) status = result;
            else if (status == null) feedback.Text = reply.Error();
            Render();
        }

        private void Render()
        {
            subtitle.Text = status == null ? "Checking installation…" : status.Headline + (status.Version.Length == 0 ? "" : "   " + status.Version);
            tray.Text = Program.Product + " · " + (status == null ? "Checking" : status.Headline);
            setup.Visible = status != null && !status.Installed;
            controls.Visible = status != null && status.Installed;
            if (status == null) return;
            detail.Text = status.Message + (status.Running && status.Dashboard.Length > 0 ? Environment.NewLine + status.Dashboard : "");
            if (!status.Installed && status.Message.Length == 0)
                detail.Text = status.EngineState == "missing" ? "Setup will install Podman." : status.EngineName;
            if (!status.Installed && status.Retained && status.DataPath.Length > 0)
                detail.Text += Environment.NewLine + "Previous installation data is available at " + status.DataPath;
            install.Text = status.EngineState == "missing" ? "Install Podman and continue" : status.EngineState == "stopped" ?
                "Start engine and continue" : status.EngineState == "unavailable" ? "Check again" : "Install Voice Call MCP";
            downloadPodman.Visible = status.PodmanDownload.Length > 0;
            downloadPodman.Enabled = !busy;
            install.Enabled = !busy;
            cancel.Visible = installing;
            cancel.Enabled = installing && !cancelling;
            controls.Enabled = !busy;
            open.Enabled = status.Running;
            start.Text = status.EngineState == "stopped" ? "Start engine and service" : "Start";
            start.Enabled = !status.Running;
            stop.Enabled = status.Running;
            restart.Enabled = status.Running;
            update.Text = status.UpdateAvailable ? "Install update…" : "Check for updates";
            if (channel.SelectedIndex < 0 || status.Retained)
                channel.SelectedIndex = status.Channel == "development" ? 2 : status.Channel == "beta" ? 1 : 0;
            channel.Enabled = !busy && !status.Retained;
            loginAfterSetup.Enabled = !busy;
        }

        private void MenuAction(string title, Action action, bool enabled = true)
        {
            var item = new ToolStripMenuItem(title) { Enabled = enabled };
            item.Click += (sender, args) => action();
            menu.Items.Add(item);
        }

        private void BuildMenu()
        {
            var previous = menu.Items.Cast<ToolStripItem>().ToArray();
            menu.Items.Clear();
            foreach (var item in previous) item.Dispose();
            MenuAction(status == null ? "Checking installation…" : status.Headline, () => { }, false);
            MenuAction(status != null && status.Installed ? "Show controls…" : "Open setup…", Show);
            if (status != null && status.Installed)
            {
                menu.Items.Add(new ToolStripSeparator());
                MenuAction("Open dashboard", () => Perform("Opening dashboard…", new[] { "open" }), !busy && status.Running);
                MenuAction(status.EngineState == "stopped" ? "Start engine and service" : "Start", StartService, !busy && !status.Running);
                MenuAction("Stop", () => Perform("Stopping service…", new[] { "stop" }), !busy && status.Running);
                MenuAction("Restart", () => Perform("Restarting service…", new[] { "restart" }), !busy && status.Running);
                MenuAction("Repair…", Repair, !busy);
                MenuAction("Show logs…", Logs, !busy);
                menu.Items.Add(new ToolStripSeparator());
                var login = new ToolStripMenuItem("Start at login") { Checked = status.Startup, Enabled = !busy };
                login.Click += (sender, args) => Perform("Updating start at login…", new[] { "startup", status.Startup ? "off" : "on" });
                menu.Items.Add(login);
                MenuAction(status.UpdateAvailable ? "Install update…" : "Check for updates…", Updates, !busy);
                MenuAction("Uninstall…", OpenRemoval, !busy);
            }
            menu.Items.Add(new ToolStripSeparator());
            MenuAction("Quit tray app (keep manager running)", ExitThread, !busy);
        }

        private void StartInstall()
        {
            if (status == null) return;
            if (status.EngineState == "unavailable") { RefreshStatus(); return; }
            var args = new List<string> { "install", "--channel", ((string)channel.SelectedItem).ToLowerInvariant(), "--progress" };
            if (status.EngineState == "missing") args.Add("--install-engine");
            if (status.EngineState == "stopped") args.Add("--start-engine");
            if (restoreSource != null) args.AddRange(new[] { "--source", restoreSource });
            Perform("Preparing Voice Call MCP…", args, restorePassphrase, true);
        }

        private async void CancelInstall()
        {
            if (!installing || cancelling) return;
            cancelling = true;
            installFeedback.Text = "Cancelling setup…";
            Render();
            var result = await Task.Run(() => Manager.Run(new[] { "cancel-install", "--json" }, null, null));
            if (Finished || !installing || result.ExitCode == 0) return;
            cancelling = false;
            installFeedback.Text = result.Error();
            Render();
        }

        private async void Perform(string label, IEnumerable<string> values, string passphrase = null, bool firstInstall = false)
        {
            if (busy || Finished) return;
            var args = values.Concat(new[] { "--json" }).ToArray();
            busy = true;
            installing = firstInstall;
            feedback.Text = firstInstall ? "" : label;
            installFeedback.Text = firstInstall ? label : "";
            Render();
            IProgress<string> progress = new Progress<string>(stage => { if (installing && !cancelling) installFeedback.Text = stage; });
            var reply = await Task.Run(() => Manager.Run(args, passphrase, firstInstall ? progress : null));
            if (Finished) return;
            var result = Status.Read(reply);
            busy = installing = cancelling = false;
            installFeedback.Text = "";
            if (result != null) status = result;
            if (reply.ExitCode != 0) feedback.Text = reply.Error();
            else if (args[0] == "uninstall")
            {
                if (result != null && result.Retained && result.DataPath.Length > 0)
                    MessageBox.Show(window, "Your saved data is available for reinstall at " + result.DataPath, Program.Product);
                ExitThread();
                return;
            }
            else if (firstInstall && result != null && result.Running)
            {
                restoreSource = restorePassphrase = null;
                Manager.StartDaemon();
                busy = true;
                feedback.Text = "Opening dashboard…";
                Render();
                if (loginAfterSetup.Checked) await Task.Run(() => Manager.Run(new[] { "startup", "on", "--json" }, null, null));
                var opened = await Task.Run(() => Manager.Run(new[] { "open", "--json" }, null, null));
                if (Finished) return;
                feedback.Text = opened.ExitCode == 0 ? "" : opened.Error();
                busy = false;
            }
            else if (args[0] == "check-update") feedback.Text = status != null && status.UpdateAvailable ? "An update is available." : "No update is available.";
            else if (args[0] == "export") feedback.Text = "Your data was exported to " + args[2];
            else feedback.Text = "";
            Render();
            RefreshStatus();
        }

        private void Repair() { Show(); Perform("Repairing Voice Call MCP…", new[] { "repair" }); }

        private void StartService()
        {
            Perform("Starting service…", status != null && status.EngineState == "stopped" ? new[] { "start", "--start-engine" } : new[] { "start" });
        }

        private void Updates()
        {
            Show();
            if (status != null && status.UpdateAvailable) Perform("Preparing verified updates…", new[] { "update", "--component", "all" });
            else Perform("Checking for updates…", new[] { "check-update" });
        }

        private async void Logs()
        {
            if (busy) return;
            var reply = await Task.Run(() => Manager.Run(new[] { "logs" }, null, null));
            if (Finished) return;
            var output = new Form { Text = "Voice Call MCP diagnostics", Width = 660, Height = 360, StartPosition = FormStartPosition.CenterScreen };
            output.Controls.Add(new TextBox { Text = reply.ExitCode == 0 ? reply.Output : reply.Error(), Dock = DockStyle.Fill,
                Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, MaxLength = 0,
                WordWrap = false, Font = new Font(FontFamily.GenericMonospace, 10f) });
            output.Show();
        }

        private void ChooseRestore()
        {
            if (busy) return;
            var options = new ContextMenuStrip();
            if (status != null && status.Checkout.Length > 0)
                options.Items.Add("Use detected checkout", null, (sender, args) => SetRestore(status.Checkout, null));
            options.Items.Add("Stopped installation folder…", null, (sender, args) =>
            {
                using (var dialog = new FolderBrowserDialog { Description = "Choose a stopped Voice Call MCP installation.", ShowNewFolderButton = false })
                    if (dialog.ShowDialog(window) == DialogResult.OK) SetRestore(dialog.SelectedPath, null);
            });
            options.Items.Add("Encrypted export…", null, (sender, args) =>
            {
                using (var dialog = new OpenFileDialog { Filter = "Voice Call MCP export (*.tar.age)|*.tar.age", CheckFileExists = true })
                    if (dialog.ShowDialog(window) == DialogResult.OK)
                    {
                        var key = Passphrase(window, false);
                        if (key != null) SetRestore(dialog.FileName, key);
                    }
            });
            options.Items.Add("Clear source", null, (sender, args) => SetRestore(null, null));
            options.Closed += (sender, args) => options.Dispose();
            options.Show(Cursor.Position);
        }

        private void SetRestore(string source, string passphrase)
        {
            restoreSource = source;
            restorePassphrase = passphrase;
            importLabel.Text = source == null ? "" : Path.GetFileName(source);
        }

        private void Export()
        {
            using (var path = new SaveFileDialog { Filter = "Encrypted export (*.tar.age)|*.tar.age",
                FileName = "Voice Call MCP data.tar.age", AddExtension = true })
                if (path.ShowDialog(window) == DialogResult.OK)
                {
                    var key = Passphrase(window, true);
                    if (key != null) Perform("Exporting your data…", new[] { "export", "--output", path.FileName }, key);
                }
        }

        private static string Passphrase(IWin32Window owner, bool confirm)
        {
            using (var dialog = Prompt(confirm ? "Encrypt your export" : "Unlock your export", confirm ? 235 : 196))
            {
                var body = (FlowLayoutPanel)dialog.Controls[0];
                var first = new TextBox { UseSystemPasswordChar = true, Width = 300, AccessibleName = "Passphrase", MaxLength = 1024 };
                var second = new TextBox { UseSystemPasswordChar = true, Width = 300, AccessibleName = "Confirm passphrase", MaxLength = 1024 };
                body.Controls.Add(Note("Passphrase (at least 12 characters)"));
                body.Controls.Add(first);
                if (confirm) { body.Controls.Add(Note("Confirm passphrase")); body.Controls.Add(second); }
                var footer = Row();
                var done = Action("Continue", () =>
                {
                    if (first.Text.Length < 12 || (confirm && first.Text != second.Text))
                        MessageBox.Show(dialog, "Use at least 12 characters and enter the same passphrase in both fields when exporting.", Program.Product);
                    else dialog.DialogResult = DialogResult.OK;
                });
                var cancel = Action("Cancel", () => dialog.DialogResult = DialogResult.Cancel);
                footer.Controls.AddRange(new Control[] { cancel, done });
                body.Controls.Add(footer);
                dialog.AcceptButton = done;
                dialog.CancelButton = cancel;
                var key = dialog.ShowDialog(owner) == DialogResult.OK ? first.Text : null;
                first.Clear(); second.Clear();
                return key;
            }
        }

        private static Form Prompt(string title, int height)
        {
            var form = new Form { Text = title, Width = 440, Height = height, FormBorderStyle = FormBorderStyle.FixedDialog,
                StartPosition = FormStartPosition.CenterParent, MaximizeBox = false, MinimizeBox = false, ShowInTaskbar = false, Font = new Font("Segoe UI", 10f) };
            form.Controls.Add(new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown,
                WrapContents = false, Padding = new Padding(16), AutoScroll = true });
            return form;
        }

        public void OpenRemoval()
        {
            if (busy) return;
            Show();
            using (var form = Prompt("Uninstall Voice Call MCP?", 212))
            {
                var body = (FlowLayoutPanel)form.Controls[0];
                var description = Note("Remove the phone service and tray app. Your saved data stays available for reinstall unless you choose to delete it.");
                description.MaximumSize = new Size(365, 0);
                body.Controls.Add(description);
                var purge = new CheckBox { Text = "Permanently delete stored data", AutoSize = true };
                body.Controls.Add(purge);
                var footer = Row();
                var cancel = Action("Cancel", () => form.DialogResult = DialogResult.Cancel);
                var remove = Action("Uninstall", () => form.DialogResult = DialogResult.OK);
                footer.Controls.AddRange(new Control[] { cancel, remove });
                body.Controls.Add(footer);
                form.AcceptButton = cancel;
                form.CancelButton = cancel;
                if (form.ShowDialog(window) == DialogResult.OK)
                    Perform("Uninstalling Voice Call MCP…", purge.Checked ? new[] { "uninstall", "--confirm", "--purge-data" } : new[] { "uninstall", "--confirm" });
                else if (!tray.Visible) ExitThread();
            }
        }

        protected override void ExitThreadCore()
        {
            Finished = true;
            timer.Stop();
            tray.Visible = false;
            window.Close();
            base.ExitThreadCore();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (showWait != null) showWait.Unregister(null);
                if (quitWait != null) quitWait.Unregister(null);
                timer.Dispose();
                tray.Dispose();
                menu.Dispose();
                window.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
