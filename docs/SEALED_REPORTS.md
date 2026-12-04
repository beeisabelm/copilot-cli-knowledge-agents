# Sealed Reports (HPKE + post-quantum KEM)

Security findings are sensitive. `rta_seal_report` encrypts the report to a
recipient's public key so only the private-key holder can read it, even if the
file is shared or stored somewhere less trusted.

- **Scheme:** HPKE base mode ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180))
- **KEM:** X-Wing (X25519 + ML-KEM-768 hybrid), resistant to "harvest now, decrypt later"
- **KDF / AEAD:** HKDF-SHA256 / AES-256-GCM
- **Code:** `.github/extensions/security/seal.mjs` (heavily commented walkthrough)

## Setup (once)

Requirements: the `@hpke` packages declare Node.js 16+ (tested here on Node 26). **Signing needs Node.js 24.7+**, because ML-DSA is built into `node:crypto` from that version.

```powershell
cd .github/extensions/security
npm install
# Create the recipient key pair OUTSIDE any git repo (see "Set up COUNCIL_SIGNING_KEY_FILE" for the
# same folder and permission steps). Share the .pub, keep the .key secret.
node hpke-cli.mjs keygen "$env:USERPROFILE\.council\council-recipient"   # the .council folder must exist
```

## Seal, sign and open

1. In Copilot CLI after a scan: "seal the report to this public key: `<contents of .pub>`"
   (the agent asks you to confirm because it writes a file).
2. Recipient decrypts:
   `node hpke-cli.mjs open security-report.sealed.json council-recipient.key council-signer.pub > report.html`
   (paths to your key files; omit the last argument only if you accept an unverified sender)

`*.key` and `*.sealed.json` are git-ignored. Never commit a private key.

## Prove who sealed it (signatures)

Sealing alone does not authenticate the sender: anyone with your public key can
create a sealed file. Add an ML-DSA signature. The Council signs automatically
when the `COUNCIL_SIGNING_KEY_FILE` environment variable is set.

### Set up `COUNCIL_SIGNING_KEY_FILE` (sender, once)

The variable holds the **path to** your signing private key file, never the key
itself. That keeps the key out of tool arguments, the model's context and shell
history.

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

**See it in action:** `npm run demo:signing` runs a forgery against both versions.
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
- It never writes into `.git`, `.github` or `node_modules`.
- It never overwrites an existing file. Delete or rename the old one yourself.
- It writes nothing when signing was requested but cannot be done.

### Key hygiene

- Keep private keys (`*.key`) out of repos, chats, tickets and logs. `.gitignore` blocks `*.key`
  and `*.sealed.json` as a safety net, not a plan.
- The agent only ever needs a **public** key. Never paste a private key into a prompt.
- If a private key may have been exposed, treat everything sealed to it (or signed by it) as
  compromised, generate a new pair, and tell recipients to replace the public key.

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
