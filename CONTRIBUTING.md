# Contributing

Thanks for helping. Bug reports, docs fixes and small focused pull requests are the most useful.

## Before you start

- You can start work and submit a PR without opening an issue. If you’d like early feedback,
  [open an issue](https://github.com/ByronTudhope/voice-call-mcp/issues/new/choose) to discuss your idea.
- Never include real phone numbers, transcripts, `.env` contents, API keys or tokens in issues, PRs, logs or tests.
  Use documentation numbers such as `+447700900123` or `+14155550123`.

## Development

### Managed installation on macOS

With Colima, the Docker CLI, Go, Node.js and the Xcode Command Line Tools installed,
double-click [dev-mac.command](scripts/dev-mac.command) to build and open Voice Call MCP.
Choose a password in the browser. For a phone server, use **Settings → Phone server/PBX →
Create phone server**. Use the Mac’s LAN address for phones on the same network.
Select the extension in **Overview** to see the address and sign-in details.

The launcher runs the native manager under launchd for this login session. It uses the
distribution image and stores a separate installation in
`~/Library/Application Support/Voice Call MCP Development`. It imports no checkout data.
Opening the launcher again starts the existing installation and opens the dashboard.

Run `./scripts/dev-mac.command rebuild` to apply changes without opening a browser.
Refresh your existing dashboard tab after the update. The launcher restarts the
manager in place and checks that it owns the SIP port when a managed PBX is
installed. If the address has changed, correct it under **Phone server/PBX**.
Use `status` to see the dashboard address and `stop` to stop the installation.
The build signs its release manifest with a new in-memory key and passes the signed
files to the manager with `--release-dir`. This exercises installation and upgrades
before publishing a release. GitHub downloads, native installer signing and menu bar
installation require separate release testing.

### Automated checks

For offline checks, use the Node version in the [CI `bridge` job](.github/workflows/ci.yml).
The isolated call suite uses the production Node version in the [bridge Dockerfile](bridge/Dockerfile).

```bash
cd bridge
npm ci
npm run typecheck
npm test                 # offline checks: callers, privacy rules, screening, webhooks, handoff, outbound gate, call_ended webhook, say tool, stdio wrapper
```

To run the same Docker and SIP tests as CI on Linux, start from the repository root with Docker Compose v2,
`jq`, Perl and OpenSSL installed. The script creates a temporary Asterisk instance, mock voice service and
test phone on an isolated loopback network. It uses the production image and removes the test stack on exit.

```bash
docker build --pull --tag voice-call-mcp:ci ./bridge
./scripts/ci-mock-calls.sh voice-call-mcp:ci
```

Use a [disposable mock stack](docs/setup.md#isolated-end-to-end-check) for the following checks.
They register a test phone, place calls and modify local state. Keep them off your personal PBX.

```bash
node test/e2e.ts
node test/inbound-hangup.ts
node test/inbound-delay.ts
```

Asterisk templates: after editing `asterisk/templates/*.tmpl`, render into a temp folder and load the result in a
throwaway Asterisk container before opening a PR:

```bash
ENV_FILE=.env OUT_DIR=/tmp/ast-etc ./scripts/render-config.sh
```

## Pull requests

Start a topic branch from `development` and open your PR against `development`.
Merge only if you have permission, CI passes and all review threads are resolved.

Maintainers promote changes by opening a PR from this repository's `development` branch into `main`
and merging it with a merge commit. Publish Pages and tag releases from `main`.

Dependabot checks for routine updates on Mondays after a seven-day cooldown.
Docker images and GitHub Actions each have their own group. Major npm upgrades
are grouped separately from minor and patch updates. Security fixes can arrive
individually without waiting for the weekly schedule or cooldown. All target
`development`. Promote security fixes promptly to `main`.

- One change per PR, with a short description of what and why, and how you tested it.
- Add or update a test in `bridge/test` when you change call logic.
- Update the docs and `.env.example` when you add or change a setting, and add a line to `CHANGELOG.md` under
  "Unreleased".
- Keep secrets out of logs. Phone numbers in logs must go through `maskNumber`.

## Style

- TypeScript, ES modules, no build step. Keep dependencies to a minimum.
- Plain, short comments that explain why, not what.

By contributing you agree that your contributions are licensed under the MIT licence.

## Landing page

Use Python 3.9+ from the repository root and choose a new output directory outside the checkout.
For a fork or another branch, substitute its repository name and branch in the build command.

```bash
python3 scripts/build-site.py ByronTudhope/voice-call-mcp main ../voice-site-preview
python3 -m http.server 4173 --bind 127.0.0.1 --directory ../voice-site-preview
```

Open `http://127.0.0.1:4173/`. Stop the server with Ctrl+C and remove the generated preview
directory when finished. The HTML in `site/` is a template. The build checks page anchors,
repository targets and linked headings, then writes only the HTML, stylesheet and handset illustration.

Set the Pages source to GitHub Actions. The [Pages workflow](https://github.com/ByronTudhope/voice-call-mcp/actions/workflows/pages.yml)
builds and deploys the site on every push to `main`, including merged pull requests. To redeploy, run it manually from `main`.
The default project URL after deployment is `https://byrontudhope.github.io/voice-call-mcp/`.
The build uses the selected repository and branch for GitHub links and the clone command.
