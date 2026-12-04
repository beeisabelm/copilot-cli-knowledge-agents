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
node hpke-cli.mjs keygen council-recipient   # writes .pub (share) and .key (secret)
```

## Seal, sign and open

1. In Copilot CLI after a scan: "seal the report to this public key: `<contents of .pub>`"
   (the agent asks you to confirm because it writes a file).
2. Recipient decrypts:
   `node hpke-cli.mjs open security-report.sealed.json council-recipient.key > report.html`

`*.key` and `*.sealed.json` are git-ignored. Never commit a private key.

## Prove who sealed it (signatures)

Sealing alone does not authenticate the sender: anyone with your public key can
create a sealed file. Add an ML-DSA signature:

```powershell
node hpke-cli.mjs sign-keygen council-signer        # sender: .pub (share) and .key (secret)
$env:COUNCIL_SIGNING_KEY_FILE = "council-signer.key" # then run rta_seal_report: output is signed
node hpke-cli.mjs open report.sealed.json council-recipient.key council-signer.pub
```

With the signer public key, `open` verifies the signature **before** decrypting and
refuses forged or edited files. Without it, `open` warns that the sender is unverified.

**See it in action:** `npm run demo:signing` runs a forgery against both versions.
Code walkthrough: `sign.mjs`. The recipient must get `council-signer.pub` through a
trusted channel, otherwise an attacker can substitute their own signing key.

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
