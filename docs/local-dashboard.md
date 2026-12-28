# Dashboard on macOS

Run the bridge from the checkout with the installation's normal environment and Node 24. Set the data directory and dashboard port as shown below.

```sh
cd bridge
npm ci
MCP_LISTEN_PORT=48882 DATA_DIR="$PWD/.local-dashboard" DASHBOARD_PORT=48881 npm start
```

Open [http://localhost:48881](http://localhost:48881) and choose a password on first use. For an existing installation, use its administrator password. Press Ctrl+C to stop the foreground bridge. Use the same data directory when you restart to retain your saved records. The bridge uses the PBX and other services configured for the installation.

## Import a previous installation

Stop the previous installation so its databases and legacy files form a consistent snapshot. Pick the installation directory, or give its data directory directly. Add `--env /path/to/previous/.env` when the deployment environment file is elsewhere. Run the verification command before applying the import.

```sh
npm run import -- --source /path/to/previous/installation --dry-run
```

Apply to a new or empty destination directory. The apply command requires approval to store source phone, voice and notification credentials in private storage. It leaves source dashboard passwords, MCP tokens and host bootstrap settings in the original installation.

```sh
npm run import -- --source /path/to/previous/installation \
  --target /path/to/new/data --accept-source-credentials
```

Use the destination as `DATA_DIR` in the new deployment. Keep the installation's usual environment settings and use the imported phone revision shown by the command if the deployment selects a revision explicitly. Set up dashboard sign-in for the destination. A repeat of the same source keeps current destination edits. For a different snapshot, choose a separate empty directory.

The importer recognizes `voice.sqlite`, `phone-system.sqlite`, `dashboard-pending.sqlite`, `voice-keys.sqlite`, `.env` and legacy JSON and prompt files. It preserves installed and pending phone revisions independently. For previously migrated history, SQLite is authoritative. Dashboard-managed preferences take precedence over the source environment, followed by other SQLite preferences. The report contains record counts and unresolved link counts. If verification fails, the source and existing destination data remain available.
