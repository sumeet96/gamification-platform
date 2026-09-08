# Gemini external review: unavailable through this account's CLI

Checked 8–9 September 2026. The user wanted cross-provider diff review only if it
could use their existing Gemini subscription without paid API tokens, and explicitly
said to omit it if unavailable.

Official Google documentation describes Google sign-in for AI Pro/Ultra and reuse of
cached login in headless mode. That established a possible route, not this account's
eligibility. The live check was decisive: Gemini CLI 0.58.0 returned
`IneligibleTierError`, reason `UNSUPPORTED_CLIENT`, with the message:

> This client is no longer supported for Gemini Code Assist for individuals.

The response suggested Antigravity. No migration, new service, API key, billing
activation or further provider workaround was attempted. The optional Gemini role
and executable helper created during this task were removed. The native 20-role
Astra/Terra/Sol/Luna roster remains the installed workflow. A reviewed, non-sensitive
diff can still be pasted manually into the user's existing Gemini chat, but that
manual route was not exercised here.

## Evidence and lessons

- Initial local preflight found CLI 0.19.4 and selected auth `oauth-personal`.
  During continuation the installed CLI changed to 0.58.0; Codex did not update it.
- The first synthetic control reached OAuth authorization rather than review.
  NO_BROWSER does not suppress console OAuth prompts: stdin can be consumed as an
  authorization code. The attempted helper was corrected to use literal argv and
  closed stdin before the current-version check.
- Current-version check enforced Google OAuth, disabled tools/hooks/MCP/extensions,
  used an isolated untrusted temporary workspace, and supplied synthetic code only.
  It failed with UNSUPPORTED_CLIENT; no successful model review was claimed.
- Native Sol review also hit a usage limit and produced no findings. A disclosed
  Terra fallback reviewed role configuration; it is not labelled as a Sol pass.
- No paid API fallback was used. Do not revive old API-billed Codex/Sol/Gemini bridges.

Local smoke artifacts are gitignored under `spike-data/gemini-review-smoke-*`.
They contain synthetic input and failure evidence, not student data. No app, DB or
production deployment changed.

Sources checked:
- https://geminicli.com/docs/get-started/authentication/
- https://geminicli.com/docs/resources/quota-and-pricing/
- https://geminicli.com/docs/cli/headless/

Future availability must be rechecked against the actual account; do not turn the
documentation into a claim that the rejected CLI currently works.
