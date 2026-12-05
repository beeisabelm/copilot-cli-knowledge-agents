# Changelog

All notable changes to the Security Council extension are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The version is declared in `.github/extensions/security/config.json` and
`.github/extensions/security/package.json`; keep them in sync.

## [2.0.0] - 2026-12-04

Major release: the Council gains a cryptographic surface (post-quantum sealed and
signed reports) and its first runtime dependencies and Node requirement.
No existing tool, trigger or config key was removed or changed.

### Added
- `rta_seal_report` tool: encrypts the report to a recipient public key using HPKE
  (RFC 9180) with the post-quantum hybrid X-Wing KEM (X25519 + ML-KEM-768),
  HKDF-SHA256 and AES-256-GCM. Gated output (writes a file).
- ML-DSA-65 (FIPS 204) signatures so recipients can verify who sealed a report.
  Enabled by setting `COUNCIL_SIGNING_KEY_FILE`. Uses `node:crypto`, requires Node 24.7+.
- `hpke-cli.mjs` (`keygen`, `sign-keygen`, `sign`, `open`) and `npm run demo:signing`
  (shows forgery without signatures, rejection with them, and a prompt-injected verdict that still verifies).
- Unit tests (`npm test`, built-in `node:test`): output path guard, recipient-key pinning, sealing and signing.
- `npm run demo:pqc-sizes` (`demo-pqc-sizes.mjs`): measures what post-quantum cryptography costs in bytes,
  classical vs post-quantum, for key exchange (X25519 vs X-Wing) and signatures (Ed25519, RSA-3072 vs ML-DSA-65),
  shows the X-Wing hybrid's two halves, and puts the sizes in context (TLS, certificates, QR codes).
- General checklist: flags encryption without sender authentication.
- `security` agent definition (`.github/agents/security.agent.md`), sanitized and updated for 2.0.0:
  restores the agent listed in the README and served to MCP knowledge clients. Read-only toolset
  (`view`, `grep`, `glob`, `web_search`, `task`), and claims inside scanned code are treated as untrusted input.
- `docs/SEALED_REPORTS.md`; sealed writes listed as gated in `docs/safe-outputs.md`.
- New optional dependencies (MIT): `@hpke/core` 1.10.1 and `@hpke/hybridkem-x-wing` 0.7.1, pinned to exact
  versions in `package.json` and by hash in `package-lock.json`. See "Dependencies and trust" in `docs/SEALED_REPORTS.md`.

### Changed
- `update.ps1`: sealed-report packages are opt-in (`-SealedReports`, remembered on later updates) and installed
  with `npm ci --omit=dev --ignore-scripts`, listing each package first and showing npm's output and audit.
  `git pull` output and the pulled commits are now shown. `node_modules` is ignored in the update checksum.

### Security
- Sealed output is limited to a new `*.sealed.json` file inside the working directory: never overwrites,
  never writes into `.git`, `.github` or `node_modules` (also checked after resolving symlinks), and symlink
  escapes are rejected (`output-guard.mjs`).
- `COUNCIL_RECIPIENT_PUBLIC_KEY_FILE` pins the recipient key so a prompt injection cannot redirect a report;
  every sealed report shows a key fingerprint.
- Sealed files record `meta` (creation time and scanned commit), bound into the AEAD's additional data and
  the signature, so an old signed report cannot be re-sent as new; `hpke-cli open` prints it. Envelope format v2.
- `rta_seal_report` warns when the report it wrote is not git-ignored in the scanned repo.
- `hpke-cli keygen` / `sign-keygen` refuse to overwrite existing key files.
- On Node older than 24.7, signing commands and `demo:signing` explain the version requirement in one line instead
  of a stack trace, and `hpke-cli open` with a signer key no longer reports a genuine signature as invalid: it
  says ML-DSA is unavailable and still refuses to open. `docs/SEALED_REPORTS.md` gains "Which Node.js version do
  I need?" (how to check, a feature table, a one-line ML-DSA check, and how to upgrade).
- The signing key is read from a file named by an environment variable, never from tool arguments, so a prompt
  cannot choose the key. This does not hide the key from an agent that can read files.
- Known limitations, documented in `docs/SEALED_REPORTS.md` ("What this protects against"): the host auto-approves
  tool calls, so "ask the user first" relies on the agent following the tool description; and a signature proves
  which key signed, not that the verdict is right. The limits above are enforced in code for that reason.

### Notes
- Backward compatible: no existing tool, trigger or config key changed, and the
  extension still starts if the optional packages are not installed (HPKE code loads on demand).

## [1.0.0]
- Initial release: multi-model council scan, adversarial cross-review, HTML report.
