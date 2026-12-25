# Voice Call MCP

Branch from `development` and target it with a focused PR. No issue is required.
Report vulnerabilities privately via [SECURITY.md](SECURITY.md).

## Conventions

- Use strict TypeScript, ES modules and `.ts` imports in `bridge/src/`. Node runs it directly.
  Minimise dependencies.
- Edit `asterisk/templates/`. Treat `asterisk/etc/` as generated output.
- For setting changes, update `.env.example`, the relevant docs and `CHANGELOG.md` under `Unreleased`.

## Protect callers

- Use synthetic test data. Keep secrets, real numbers and transcripts out of logs, commits and PRs.
  Log phone numbers through `maskNumber`.
- Preserve MCP authentication, call confirmation, dialling restrictions and per-call context isolation.
- Never test against live lines, production PBXs or real webhooks.

## Pull requests

- For bridge changes, run `npm ci && npm run typecheck && npm test` in `bridge/`
  with the Node version from the [CI `bridge` job](.github/workflows/ci.yml).
- Test call logic changes in `bridge/test/`. Run the [mock suite](CONTRIBUTING.md#development)
  against the [production image](bridge/Dockerfile).
- Render and load changed templates in a disposable Asterisk instance.
  For `site/`, follow the [preview steps](CONTRIBUTING.md#landing-page).
- Submit a PR with the change, rationale and test results.
- Merge only if you have permission, CI passes and all review threads are resolved.
