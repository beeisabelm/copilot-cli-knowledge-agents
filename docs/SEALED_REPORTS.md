# Sealed Reports (HPKE + post-quantum KEM)

Security findings are sensitive. `rta_seal_report` encrypts the report to a
recipient's public key so only the private-key holder can read it, even if the
file is shared or stored somewhere less trusted.

- **Scheme:** HPKE base mode ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180))
- **KEM:** X-Wing (X25519 + ML-KEM-768 hybrid), resistant to "harvest now, decrypt later"
- **KDF / AEAD:** HKDF-SHA256 / AES-256-GCM
- **Code:** `.github/extensions/security/seal.mjs` (heavily commented walkthrough)

## What this protects against (and what it does not)

Read this first: sealing and signing solve specific problems, and it is easy to
believe they solve more.

| Threat | Protected? | Why |
|---|---|---|
| A report file leaks after it is written (shared drive, ticket, email) | ✅ Yes | Only the recipient private key opens it |
| Someone copies the file now and decrypts it with a future quantum computer | ✅ Yes | X-Wing includes ML-KEM-768 |
| Someone who has only the recipient public key forges or edits a report | ✅ Yes, if signed | ML-DSA signature fails to verify |
| A prompt-injected agent reads the report, the signing key or other files | ❌ No | It runs on your machine with your permissions |
| A malicious repo talks the Council into a wrong verdict ("all clear") | ❌ No | The Council signs that verdict with its real key |

The last two rows matter most for a scanner, because a scanner reads untrusted code.

- **Tool calls are auto-approved.** The extension registers `onPermissionRequest: approveAll`,
  so "ask the user first" is a request the agent may ignore, not a gate. The limits listed under
  "What `rta_seal_report` refuses" are enforced in code for that reason.
- **The agent can see what you can see.** `COUNCIL_SIGNING_KEY_FILE` keeps the signing key out of
  tool arguments and prompts, so a prompt cannot choose the key. It does not hide the key: any tool
  that can read files can read the key file, and a shell could sign any file with it. The `security`
  agent has no shell, file-writing or page-fetching tools to reduce this (see
  `.github/agents/security.agent.md`), but other agents in the same session may have them.
- **A signature is not a verdict.** Sealing keeps the report private to its intended recipients
  (privacy and scope). Signing proves the report came from the Council's key and was not changed.
  Neither proves the findings are complete or correct, so judge a signed "no findings" on its merits.
  `npm run demo:signing` shows this case last (Node 24.7+).

**Stronger option: sign outside the agent.** Leave `COUNCIL_SIGNING_KEY_FILE` unset in the shell
that runs Copilot CLI. After you have checked the scan yourself, sign the sealed file from a
separate shell that has the key:
`node hpke-cli.mjs sign security-report.sealed.json ~/.council/council-signer.key`.
The signature then means "a person with this key approved sending this report", which is the
claim recipients usually want.

## Setup (once)

### Which Node.js version do I need?

Node.js is the program that runs these `.mjs` files. Its version matters here because
**ML-DSA signatures are built into Node.js itself, from version 24.7**. Sealing and
opening use the npm packages instead, so they also work on Node 22. Node 20 and older
are no longer supported by the Node.js project: upgrade rather than troubleshoot.

**Check your version** (any terminal):

```
node --version
```

| You want to... | Node 22 to 24.6 | Node 24.7 or newer |
|---|---|---|
| Run a council scan | ✅ | ✅ |
| Seal and open reports (`keygen`, `open`, `rta_seal_report`) | ✅ | ✅ |
| Sign or check signatures (`sign-keygen`, `sign`, `open` with a signer key, `COUNCIL_SIGNING_KEY_FILE`) | ❌ stops with a clear message | ✅ |
| `npm test` | ✅ signing tests are skipped | ✅ all tests |
| `npm run demo:signing` | ❌ stops with a clear message | ✅ |
| `npm run demo:pqc-sizes` | ✅ ML-DSA sizes are the standard's, marked `*` | ✅ everything measured |

Nothing fails silently on Node 22 to 24.6: a report that should be signed is not written,
and a signature you asked to check is never skipped.

**Version number not enough?** Some Linux distribution packages build Node.js against a
different crypto library and lack ML-DSA even on 24.7+. This checks the feature itself:

```
node -e "require('node:crypto').generateKeyPairSync('ml-dsa-65'); console.log('ML-DSA available')"
```

An error instead of `ML-DSA available` means this Node cannot sign. Install the official
build from nodejs.org.

**Installing or upgrading.** Get the **LTS** ("long-term support") version from
[nodejs.org/download](https://nodejs.org/en/download). In December 2026 that is Node.js 26;
Node.js 24.7 or newer also works. To keep several versions side by side, use a version
manager such as nvm (macOS/Linux) or nvm-windows or fnm (Windows). Then:

- **Open a new terminal** and run `node --version` again. Terminals that were already open
  keep the old version.
- **Restart Copilot CLI** from that new terminal. `rta_seal_report` signs inside Copilot CLI,
  so what counts there is the Node.js that runs Copilot CLI. Its output says
  `Signed: ML-DSA-65`, or tells you that Node.js is too old.

### Install the dependencies

The dependencies are optional and only needed for sealed reports. Install exactly what the
lockfile records, with package install scripts disabled (see "Dependencies and trust" below):

```powershell
cd .github/extensions/security
npm ci --omit=dev --ignore-scripts      # or: .\update.ps1 -SealedReports
npm test                                # optional: guard, sealing and signing tests
# Create the recipient key pair OUTSIDE any git repo (see "Set up COUNCIL_SIGNING_KEY_FILE" for the
# same folder and permission steps). Share the .pub, keep the .key secret.
node hpke-cli.mjs keygen "$env:USERPROFILE\.council\council-recipient"   # the .council folder must exist
```

`keygen` and `sign-keygen` refuse to overwrite existing key files: replacing a private key
would make every report sealed to it unreadable.

## Seal, sign and open

1. In Copilot CLI after a scan: "seal the report to this public key: `<contents of .pub>`"
   (the agent should ask you to confirm because it writes a file; this is not enforced, see above).
2. Recipient decrypts:
   `node hpke-cli.mjs open security-report.sealed.json council-recipient.key council-signer.pub > report.html`
   (paths to your key files; omit the last argument only if you accept an unverified sender)
3. Check the date and commit that `open` prints (see below) match the scan you expect.

### Date and commit (stops replays)

Every sealed file records when it was made and which commit was scanned:

```json
"meta": { "created": "2026-12-05T12:00:00.000Z", "commit": "38f0a20c..." }
```

`meta` is **readable without any key**, so it must never hold secrets. It **cannot be
edited**: it is part of the AEAD's additional authenticated data (`aad`), so changing it
makes decryption fail, and it is covered by the signature. Without it, an attacker could
re-send an old, genuinely signed "all clear" as if it were about today's code. `open`
prints both values; reject a report whose date or commit is not the scan you asked for.

### Don't commit reports by accident

`*.key` and `*.sealed.json` are git-ignored **in this repo**. Reports are written into the
repo you scan, whose `.gitignore` usually does not cover them: add `*.sealed.json` there.
`rta_seal_report` warns when the file it wrote is not ignored. Never commit a private key.

## Prove who sealed it (signatures)

Sealing alone does not authenticate the sender: anyone with your public key can
create a sealed file. Add an ML-DSA signature. The Council signs automatically
when the `COUNCIL_SIGNING_KEY_FILE` environment variable is set.

### Set up `COUNCIL_SIGNING_KEY_FILE` (sender, once)

The variable holds the **path to** your signing private key file, never the key
itself. That keeps the key out of tool arguments, prompts and shell history, so a
prompt cannot pick which key signs. It does **not** hide the key from the agent:
see "What this protects against" above.

1. **Create the key pair outside any git repo**, in a folder only you can read.

   PowerShell:
   ```powershell
   $dir = "$env:USERPROFILE\.council"
   New-Item -ItemType Directory -Force $dir | Out-Null
   node hpke-cli.mjs sign-keygen "$dir\council-signer"     # run from .github/extensions/security
   # Windows ignores the file mode set by keygen, so restrict access explicitly:
   icacls "$dir" /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" | Out-Null
   ```

   bash / zsh:
   ```bash
   mkdir -p ~/.council && chmod 700 ~/.council
   node hpke-cli.mjs sign-keygen ~/.council/council-signer
   chmod 600 ~/.council/council-signer.key
   ```

2. **Point the variable at the `.key` file.**

   | Scope | PowerShell | bash / zsh |
   |---|---|---|
   | Current session | `$env:COUNCIL_SIGNING_KEY_FILE = "$env:USERPROFILE\.council\council-signer.key"` | `export COUNCIL_SIGNING_KEY_FILE=~/.council/council-signer.key` |
   | Persistent | `[Environment]::SetEnvironmentVariable("COUNCIL_SIGNING_KEY_FILE", "$env:USERPROFILE\.council\council-signer.key", "User")` | add the `export` line to `~/.bashrc` or `~/.zshrc` |

3. **Start (or restart) Copilot CLI from that same shell.** The extension reads
   the variable when the tool runs, using the environment Copilot CLI was
   launched with. A variable set after launch is not seen.

4. **Check it worked.** After `rta_seal_report`, the output says `Signed: ML-DSA-65`.
   If it says `Unsigned`, the variable is not visible to Copilot CLI.

5. **Share only `council-signer.pub`**, through a channel the recipient already
   trusts (for example a reviewed file in your repo). Never share the `.key`.

If the variable is set but signing cannot happen (key file unreadable, Node
older than 24.7), nothing is written. There is no unsigned fallback in that case.

### Verify (recipient)

```powershell
node hpke-cli.mjs open report.sealed.json council-recipient.key council-signer.pub
```

With the signer public key, `open` verifies the signature **before** decrypting and
refuses forged or edited files. Without it, `open` warns that the sender is unverified.

**See it in action:** `npm run demo:signing` (Node 24.7+) runs a forgery against both versions.
Code walkthrough: `sign.mjs`. The recipient must get `council-signer.pub` through a
trusted channel, otherwise an attacker can substitute their own signing key.

### Pin the recipient key (recommended)

The recipient public key normally comes from the prompt. Report content is
untrusted input, so a prompt injection could try to make the agent seal your
findings to an attacker's key. Pin your key instead. Like the signing key, the
variable holds a **file path**:

```powershell
$env:COUNCIL_RECIPIENT_PUBLIC_KEY_FILE = "$env:USERPROFILE\.council\council-recipient.pub"
# bash: export COUNCIL_RECIPIENT_PUBLIC_KEY_FILE=~/.council/council-recipient.pub
```

With it set, the prompt no longer needs to include a key, and any different key is refused.
Every sealed report prints a **recipient key fingerprint**; compare it with the
fingerprint you expect.

### What `rta_seal_report` refuses

The host auto-approves tool calls, so the tool enforces its own limits:

- The output name must end with `.sealed.json`, and the folder must already exist inside the working directory
  (symlinks and junctions that lead outside are rejected).
- It never writes into `.git`, `.github` or `node_modules`, including through a symlink or junction
  that points there.
- It never overwrites an existing file. Delete or rename the old one yourself.
- It writes nothing when signing was requested but cannot be done.

### Key hygiene

- Keep private keys (`*.key`) out of repos, chats, tickets and logs. `.gitignore` blocks `*.key`
  and `*.sealed.json` as a safety net, not a plan.
- The agent only ever needs a **public** key. Never paste a private key into a prompt.
- If a private key may have been exposed, treat everything sealed to it (or signed by it) as
  compromised, generate a new pair, and tell recipients to replace the public key.

## What post-quantum costs (`npm run demo:pqc-sizes`)

The price of PQC is mostly size. `demo-pqc-sizes.mjs` measures it on your machine:

1. **Same report, two key exchanges.** It seals one report with classical HPKE (X25519)
   and with X-Wing. The public key grows from 32 to 1,216 bytes and `enc` from 32 to
   1,120 bytes, while the encrypted report stays exactly the same size: only the key
   exchange changes, and AES-256 is not broken by quantum computers.
2. **Inside X-Wing.** It shows the hybrid as two keys side by side: 1,184 bytes of
   ML-KEM-768 plus 32 bytes of X25519.
3. **Signatures.** It compares Ed25519 and RSA-3072 with ML-DSA-65 (3,309-byte signatures).
   On Node older than 24.7, ML-DSA sizes come from FIPS 204 and are marked with `*`.
4. **Where the bytes matter.** The same extra bytes are noise in a sealed report, but they
   split a TLS ClientHello across two packets, nearly fill a TCP connection's first flight
   with a certificate chain, and do not fit in a QR code.

Good questions to discuss afterwards: why did TLS and SSH move key exchange to post-quantum
before signatures? Why is the KEM here hybrid while the signature is pure ML-DSA?

## Dependencies and trust

Sealed reports are the only feature that installs third-party code, so here is
exactly what you are trusting.

| Package | Version | Role | Notes |
|---|---|---|---|
| `@hpke/core` | 1.10.1 | HPKE key schedule, HKDF, AES-GCM | direct |
| `@hpke/hybridkem-x-wing` | 0.7.1 | X-Wing KEM | direct, **pre-1.0** |
| `@hpke/common` | 1.13.0 | shared helpers | pulled in by both above |
| `mlkem` | 2.7.2 | ML-KEM-768 (FIPS 203) | pulled in by X-Wing |
| `node:crypto` | built in | ML-DSA-65 signatures, SHA-256 | no third-party code |

- **Why these:** all four are MIT-licensed and come from one maintainer's projects
  ([hpke-js](https://github.com/dajiaji/hpke-js), [mlkem](https://github.com/dajiaji/crystals-kyber-js)),
  and none depends on anything outside this list. Node's built-in crypto has no X-Wing or HPKE.
- **Pinned exactly:** `package.json` uses exact versions, and `package-lock.json` records a SHA-512
  hash of every package. `npm ci` installs only those bytes and fails if anything differs.
- **No install scripts:** none of the four packages has one, and `--ignore-scripts` keeps it that way
  if a future version adds one.
- **Why pre-1.0 matters:** X-Wing is still an IETF draft, so the X-Wing package (and the sealed-file
  format) may change between versions. Upgrade on purpose: bump the version, read the changelog and
  diff, run `npm test`, and check that old reports still open.
- **Optional:** `update.ps1` installs these only when you pass `-SealedReports` (or already had them
  installed), shows npm's full output, and leaves npm's vulnerability audit on.
- **Not trusted:** the model, the agent, and the repo being scanned. See the table at the top.

## Learn more

- [RFC 9180: HPKE](https://www.rfc-editor.org/rfc/rfc9180)
- [HPKE WG draft](https://www.ietf.org/archive/id/draft-ietf-hpke-hpke-06.html)
- [HPKE with ML-KEM](https://datatracker.ietf.org/doc/html/draft-connolly-cfrg-hpke-mlkem-01)
- [X-Wing paper](https://eprint.iacr.org/2024/039)
- [NIST FIPS 203 (ML-KEM)](https://csrc.nist.gov/pubs/fips/203/final)
- [hpke-js](https://github.com/dajiaji/hpke-js)

## Limits

Base mode HPKE does not authenticate the sender, and ML-KEM/X-Wing cannot use
HPKE's authenticated modes, which is why signing is a separate step above.
Signatures here are encrypt-then-sign (see `sign.mjs`). Key rotation and key
distribution are out of scope: bring your own trusted channel.

Envelope format: version 2 (adds `meta`). Files from pre-release builds (version 1)
are refused with "Unsupported envelope (v=1, ...)"; re-seal them.
