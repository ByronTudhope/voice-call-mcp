# Voice Call MCP

Branch from `development` and open one focused PR against it. For changes larger than a bug fix,
agree on an approach in an issue first. Report vulnerabilities privately via [SECURITY.md](SECURITY.md).

## Conventions

- Node runs `bridge/src/` directly. Use strict TypeScript, ES modules and `.ts` imports.
  Keep dependencies minimal.
- Edit `asterisk/templates/`. Treat `asterisk/etc/` as generated output.
- For setting changes, update `.env.example`, the relevant docs and `CHANGELOG.md` under `Unreleased`.

## Protect callers

- Use synthetic test data. Keep secrets, real numbers and transcripts out of logs, commits and PRs.
  Log phone numbers through `maskNumber`.
- Preserve MCP authentication, call confirmation, dialling restrictions and per-call context isolation.
- Keep tests off live phone lines, production PBXs and real webhooks.

## Verification

- For bridge changes, run `npm ci && npm run typecheck && npm test` in `bridge/` with Node 24.
- For call logic, add regression coverage in `bridge/test/` and run the
  [isolated mock suite](CONTRIBUTING.md#development).
- Render changed templates and load them in a disposable Asterisk instance.
  For `site/`, follow the [preview steps](CONTRIBUTING.md#landing-page).
- Explain what changed, why and what you tested. Resolve review threads and wait for CI before merging.
