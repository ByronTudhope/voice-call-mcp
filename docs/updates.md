# Updating the bridge

The host updater checks GitHub for bridge updates and leaves the local Git checkout, settings and separately
managed Asterisk installation in place. Run it in the checkout that starts the Compose services with Python
3.10 or later, Git and Docker Compose. On Docker Desktop, pass `--layout desktop`. On Windows, run it inside
the same WSL distribution as the Compose setup.

The current deployment must already support the maintenance lock. Use the normal
[setup steps](setup.md) for a one-time manual upgrade from an older deployment. Start with a clean Git checkout.
The updater uses the standard local Compose image and the bind-mounted `data/` directory.

## Check and apply

```bash
python3 scripts/update.py check
python3 scripts/update.py --track beta check
python3 scripts/update.py --track beta apply --commit <commit-from-check>
```

- **Stable** selects the newest published stable version tag.
- **Beta** selects the newest published beta version tag.
- **Development** selects the development head once its GitHub push CI run passes.

Keep `--track` the same for a check and its approval, or set `UPDATE_TRACK` in `.env` to use a track consistently.
The check prints the current version and target commit. For a bridge built outside the updater, it prints the
current image ID when a revision label is unavailable. Apply requires the full target commit from the check.
If GitHub's target has changed, check again before approving.
The last successful check is recorded in `data/update-status.json` with its timestamp, track, running
revision and target. Run another check after changing the image outside the updater.

The updater resolves published tags through GitHub, fetches and checks the exact Git objects, and builds
the bridge from that source. It starts the resulting image by content ID. Targets without data compatibility
metadata require manual installation. Set `GH_TOKEN` in the host environment to authenticate GitHub API requests
if needed. A later Compose run with `--build` can replace the installed image with a build of the local checkout.

## Scheduled checks

Run `python3 scripts/update.py scheduled` periodically through your host scheduler. Use the same flag for
Docker Desktop. For example, run this every hour at minute 15 in cron and use the absolute path to the checkout.

```cron
15 * * * * cd /path/to/voice-call-mcp && /usr/bin/python3 scripts/update.py scheduled
```

Scheduled runs check and report by default. To permit unattended installations, configure both settings in
`.env`. Times use the updater host's local clock and a window may cross midnight.

```dotenv
UPDATE_AUTO_INSTALL=true
UPDATE_MAINTENANCE_WINDOW=03:00-04:00
```

A scheduled install defers if the bridge is busy, Asterisk has active channels, the idle state is
unknown, or the window has closed. This includes calls ringing a phone directly.
Data migrations that require manual intervention need explicit approval through `apply`. The updater checks again after building
the candidate and takes a maintenance lock before stopping services. The lock briefly refuses new bridge calls.

## Recovery

The updater saves the application data required for rollback in a private host directory while the bridge is
stopped. A schema change snapshots the data directory. Routine updates save only the database and required
SQLite recovery files. It checks the exact running image, ARI health and expected data schema before admitting
calls. Docker Desktop's local mock and tunnel containers restart as needed to share the new bridge network.
Avoid editing application data or starting Compose from another console while an update is in progress.

A failed health or data check restores the previous image and application data, then verifies the
restored bridge. The private administrator and MCP access database retains password changes
and revocations through recovery.
Temporary recovery copies are removed after verification. If recovery cannot finish, the updater reports the
recovery path and previous image ID and leaves `data/.update-maintenance` in place. The marker also records
the snapshot and image once a recovery copy is ready. Keep the snapshot until the previous image and data are
restored and verified. Remove the marker to resume accepting calls once recovery is complete.
