// seal.mjs — post-quantum "sealed envelope" for Security Council reports.
//
// WHY: findings describe real weaknesses. If a report file leaks, it is a
// roadmap for attackers. Sealing means only the holder of a private key can
// read it, even if the file sits on a shared drive or in a ticket attachment.
//
// ─── Concepts (read this first) ─────────────────────────────────────────────
//
// KEM (Key Encapsulation Mechanism)
//   Public-key primitive with two operations:
//     Encapsulate(publicKey)         -> (sharedSecret, enc)   [sender side]
//     Decapsulate(privateKey, enc)   -> sharedSecret          [recipient side]
//   Unlike classic "encrypt with RSA", a KEM never encrypts your data. It only
//   lets two parties arrive at the same random secret. `enc` is safe to send
//   in the clear; only the private-key holder can turn it back into the secret.
//
// HPKE (Hybrid Public Key Encryption, RFC 9180)
//   A recipe that wraps a KEM into real encryption:
//     1. KEM  -> shared secret between sender and recipient
//     2. KDF  -> (HKDF-SHA256) stretches that secret into an encryption key,
//                mixing in `info` so keys are bound to this specific use
//     3. AEAD -> (AES-256-GCM) encrypts the data and authenticates it, and
//                also authenticates `aad` (extra data that is NOT encrypted
//                but must match on decrypt, or decryption fails)
//   "Hybrid" here means public-key + symmetric crypto, not post-quantum.
//
// Why X-Wing for the KEM?
//   A future quantum computer breaks X25519 (elliptic curve). ML-KEM-768 (NIST
//   FIPS 203) resists quantum attacks but is newer and less battle-tested.
//   X-Wing runs BOTH and combines the secrets, so an attacker must break both.
//   This also defends against "harvest now, decrypt later": someone copying
//   the sealed file today and waiting for a quantum computer.
//
// Reading: RFC 9180 (HPKE), FIPS 203 (ML-KEM), draft-connolly-cfrg-hpke-mlkem,
//          and the X-Wing paper (https://eprint.iacr.org/2024/039).

import { Aes256Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";
import { XWing } from "@hpke/hybridkem-x-wing";
import { metaBytes } from "./envelope-meta.mjs";

// One suite = one (KEM, KDF, AEAD) triple. Sender and recipient must agree on
// it, so the envelope records its name and we refuse to open unknown ones.
const SUITE_NAME = "HPKE-Base/X-Wing/HKDF-SHA256/AES-256-GCM";

// Envelope format version. v2 added `meta` (see envelope-meta.mjs).
export const ENVELOPE_VERSION = 2;

function makeSuite() {
    return new CipherSuite({
        kem: new XWing(),
        kdf: new HkdfSha256(),
        aead: new Aes256Gcm(),
    });
}

// Context bound into the key derivation (`info`) and authenticated alongside
// the ciphertext (`aad`). A ciphertext sealed for one purpose therefore cannot
// be replayed as if it were meant for another.
//
// `aad` also carries the envelope's `meta` (date, commit). This is what AAD is
// for: data that must stay readable but must not be changed. Edit one byte of
// `meta` in the file and decryption fails, exactly as if `ct` were edited.
const INFO = new TextEncoder().encode("security-council-report-v1");
const aadFor = (meta) => new TextEncoder().encode(`security-council-report-v2|${metaBytes(meta)}`);

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));

// Create a recipient key pair. The public key can be shared freely (put it in
// a repo, email it); the private key must stay secret and is never needed to
// seal, only to open.
export async function generateKeyPair() {
    const suite = makeSuite();
    const kp = await suite.kem.generateKeyPair();
    return {
        publicKey: b64(await suite.kem.serializePublicKey(kp.publicKey)),
        privateKey: b64(await suite.kem.serializePrivateKey(kp.privateKey)),
    };
}

// Seal `plaintext` (string) to a recipient public key. Returns a JSON-safe
// envelope. Each call uses a fresh ephemeral encapsulation, so sealing the
// same report twice produces different `enc` and `ct` values.
// `meta` holds readable, tamper-proof facts such as { created, commit }.
export async function sealReport(plaintext, recipientPublicKeyB64, meta = {}) {
    const suite = makeSuite();
    const recipientPublicKey = await suite.kem.deserializePublicKey(unb64(recipientPublicKeyB64));

    // createSenderContext runs KEM Encapsulate + the key schedule (KDF).
    // `sender.enc` is the KEM ciphertext the recipient needs to derive the key.
    const sender = await suite.createSenderContext({ recipientPublicKey, info: INFO });
    const ct = await sender.seal(new TextEncoder().encode(plaintext), aadFor(meta));

    return { v: ENVELOPE_VERSION, suite: SUITE_NAME, meta, enc: b64(sender.enc), ct: b64(new Uint8Array(ct)) };
}

// Open an envelope with the recipient private key. Throws if the key is wrong,
// or if `enc`, `ct`, `meta`, `info` or `aad` were modified (AEAD tag check fails).
export async function openReport(envelope, privateKeyB64) {
    if (envelope.v !== ENVELOPE_VERSION || envelope.suite !== SUITE_NAME) {
        throw new Error(`Unsupported envelope (v=${envelope.v}, suite=${envelope.suite})`);
    }
    const suite = makeSuite();
    const recipientKey = await suite.kem.deserializePrivateKey(unb64(privateKeyB64));

    // createRecipientContext runs KEM Decapsulate on `enc` to recover the same
    // shared secret, then repeats the key schedule to get the same AEAD key.
    const recipient = await suite.createRecipientContext({
        recipientKey,
        enc: unb64(envelope.enc),
        info: INFO,
    });
    const pt = await recipient.open(unb64(envelope.ct), aadFor(envelope.meta));
    return new TextDecoder().decode(pt);
}
