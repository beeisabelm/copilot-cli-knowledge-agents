// sign.mjs — fixes the "who sealed this?" gap in seal.mjs with a post-quantum signature.
//
// ─── The problem this solves ────────────────────────────────────────────────
// seal.mjs gives CONFIDENTIALITY: only the private-key holder can read a report.
// But the recipient public key is public, so ANYONE can create a sealed file
// that opens fine. Encryption alone says nothing about who made it.
//
// ─── The fix: sign what you seal ────────────────────────────────────────────
// A digital signature gives AUTHENTICITY and INTEGRITY:
//     Sign(senderPrivateKey, message)              -> signature
//     Verify(senderPublicKey, message, signature)  -> true / false
// Only the holder of senderPrivateKey can produce a signature that verifies, so
// the recipient (who has the Council's public signing key) can tell real
// reports from forgeries.
//
// Two separate key pairs are involved. Do not mix them up:
//     Encryption pair (X-Wing):  recipient's keys. Public seals, private opens.
//     Signing pair (ML-DSA):     sender's keys.    Private signs, public verifies.
//
// ─── Why ML-DSA? ────────────────────────────────────────────────────────────
// RSA and ECDSA signatures are broken by a large quantum computer (Shor's
// algorithm). ML-DSA (NIST FIPS 204, formerly CRYSTALS-Dilithium) is built on
// lattice problems believed to resist quantum attacks. We use ML-DSA-65
// (NIST security category 3). It is built into Node's crypto module (Node 24.7+),
// so there is no extra dependency. Tradeoff: signatures are big (~3.3 KB)
// versus 64 bytes for Ed25519. Fine for a report; matters for tiny messages.
//
// ─── Design choice: encrypt-then-sign ───────────────────────────────────────
// We sign the SEALED envelope (suite + enc + ct), not the plaintext. The
// recipient can therefore verify BEFORE decrypting, and reject a forgery
// without feeding attacker-controlled bytes into the HPKE code at all.
// (The alternative, sign-then-encrypt, hides who signed from outsiders but
// forces you to decrypt untrusted data first. Pick based on your threat model.)
//
// Reading: NIST FIPS 204 (ML-DSA), RFC 9180 section on "Authentication".

import { generateKeyPairSync, createPublicKey, createPrivateKey, sign, verify } from "node:crypto";
import { metaBytes } from "./envelope-meta.mjs";

export const SIG_ALG = "ML-DSA-65";

const b64 = (buf) => Buffer.from(buf).toString("base64");

// Does this Node have ML-DSA? Test the feature rather than the version number:
// a Node built against another crypto library (some Linux distro packages)
// can lack it even when the version is new enough.
export function mlDsaSupported() {
    try {
        generateKeyPairSync("ml-dsa-65");
        return true;
    } catch {
        return false;
    }
}

export const ML_DSA_HELP =
    `ML-DSA needs Node.js 24.7 or newer (this is Node ${process.version}). ` +
    `See "Which Node.js version do I need?" in docs/SEALED_REPORTS.md.`;

// Fail closed on older Node versions: there is deliberately NO fallback to an
// unsigned or weaker signature. A report that was asked to be signed is either
// signed with ML-DSA or not produced at all.
function assertSupported() {
    if (!mlDsaSupported()) {
        const err = new Error(`Cannot sign: ${ML_DSA_HELP} There is no unsigned fallback.`);
        err.name = "SigningUnavailable"; // lets callers show this safe message verbatim
        throw err;
    }
}

// Create a sender key pair. Keys are exported as base64 DER (SPKI for public,
// PKCS#8 for private), the standard interchange formats.
export function generateSigningKeyPair() {
    assertSupported();
    const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
    return {
        publicKey: b64(publicKey.export({ format: "der", type: "spki" })),
        privateKey: b64(privateKey.export({ format: "der", type: "pkcs8" })),
    };
}

// The exact bytes that get signed. We cover every field that affects the
// outcome (version, suite, meta, enc, ct) so none can be swapped or stripped.
// A length-prefixed join avoids ambiguity between fields (e.g. "ab"+"c" vs "a"+"bc").
function signedBytes(envelope) {
    const parts = [String(envelope.v), envelope.suite, metaBytes(envelope.meta), envelope.enc, envelope.ct];
    return Buffer.from(parts.map((p) => `${p.length}:${p}`).join("|"), "utf-8");
}

// Returns a NEW envelope with a `sig` field. `null` algorithm means ML-DSA
// signs the message directly (no separate hash is chosen by the caller).
export function signEnvelope(envelope, signerPrivateKeyB64) {
    assertSupported();
    const key = createPrivateKey({ key: Buffer.from(signerPrivateKeyB64, "base64"), format: "der", type: "pkcs8" });
    const value = sign(null, signedBytes(envelope), key);
    return { ...envelope, sig: { alg: SIG_ALG, value: b64(value) } };
}

// Returns true only if the envelope carries a valid signature from the holder
// of the matching private key. Never throws on bad input; a malformed
// signature is simply "not verified".
export function verifyEnvelope(envelope, signerPublicKeyB64) {
    try {
        if (!envelope.sig || envelope.sig.alg !== SIG_ALG) return false;
        const key = createPublicKey({ key: Buffer.from(signerPublicKeyB64, "base64"), format: "der", type: "spki" });
        return verify(null, signedBytes(envelope), key, Buffer.from(envelope.sig.value, "base64"));
    } catch {
        return false;
    }
}
