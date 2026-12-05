// demo-pqc-sizes.mjs — what post-quantum cryptography costs, in bytes. Run: npm run demo:pqc-sizes
//
// The price of PQC is mostly SIZE. This demo measures it with the same code
// the Council uses, next to the classical algorithms PQC replaces, then shows
// where the extra bytes start to hurt.
//
//   1. Same report, two key exchanges: classical HPKE (X25519) vs post-quantum HPKE (X-Wing)
//   2. Inside X-Wing: the hybrid is two keys side by side
//   3. Signatures: Ed25519 and RSA-3072 vs ML-DSA-65
//   4. Where the bytes matter: this report vs a TLS handshake vs a QR code
//
// Everything printed is measured on your machine, except ML-DSA-65 on Node
// older than 24.7, where the FIPS 204 sizes are shown and marked with *.

import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { generateKeyPairSync, sign } from "node:crypto";
import { generateKeyPair, sealReport } from "./seal.mjs";

// ─── Helpers ────────────────────────────────────────────────────────────────

const B = (n) => `${n.toLocaleString("en-US")} B`;
const times = (small, big) => (big === small ? "same" : `${(big / small).toFixed(big / small < 10 ? 1 : 0)}x`);
const len = (b64) => Buffer.from(b64, "base64").length;
const heading = (s) => console.log(`\n=== ${s}\n`);
const table = (rows) => {
    const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
    for (const r of rows) console.log("  " + r.map((c, i) => String(c).padEnd(widths[i] + 3)).join("").trimEnd());
};

// Size of the key itself inside a SubjectPublicKeyInfo (its BIT STRING), so
// every signature algorithm is measured the same way, without the ASN.1 wrapper.
function spkiKeyBytes(publicKey) {
    const der = publicKey.export({ format: "der", type: "spki" });
    let pos = 0;
    const readTagAndLength = () => {
        pos++; // tag
        let length = der[pos++];
        if (length & 0x80) { // long form: the low bits say how many length bytes follow
            const n = length & 0x7f;
            length = 0;
            for (let i = 0; i < n; i++) length = length * 256 + der[pos++];
        }
        return length;
    };
    readTagAndLength();                      // SEQUENCE   SubjectPublicKeyInfo
    const algorithmLength = readTagAndLength(); // SEQUENCE AlgorithmIdentifier...
    pos += algorithmLength;                  // ...skipped (two steps: `pos += read()` would use the old pos)
    return readTagAndLength() - 1;           // BIT STRING minus its "unused bits" byte
}

// A stand-in report: 10,000 characters of HTML.
const REPORT = "<html><body><h1>Security Council Report</h1>".padEnd(10_000, ".");

// ─── 1. Same report, two key exchanges ─────────────────────────────────────
//
// HPKE has three parts: KEM (agree on a secret), KDF, AEAD (encrypt the data).
// Only the KEM is swapped here. Shor's algorithm breaks X25519; it does not
// break AES-256 (Grover's algorithm only halves its strength, leaving 128 bits),
// so the AEAD, and therefore the ciphertext, stays exactly the same.

heading("1. Same report, two key exchanges (only the KEM changes)");

const classical = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
const cKeys = await classical.kem.generateKeyPair();
const cPub = (await classical.kem.serializePublicKey(cKeys.publicKey)).byteLength;
const cSender = await classical.createSenderContext({ recipientPublicKey: cKeys.publicKey });
const cEnc = cSender.enc.byteLength;
const cCt = (await cSender.seal(new TextEncoder().encode(REPORT))).byteLength;

const pqKeys = await generateKeyPair();
const pqEnvelope = await sealReport(REPORT, pqKeys.publicKey);
const pqPub = len(pqKeys.publicKey);
const pqEnc = len(pqEnvelope.enc);
const pqCt = len(pqEnvelope.ct);

table([
    ["", "Classical (X25519)", "Post-quantum (X-Wing)", "Growth"],
    ["Recipient public key", B(cPub), B(pqPub), times(cPub, pqPub)],
    ["Encapsulation (enc)", B(cEnc), B(pqEnc), times(cEnc, pqEnc)],
    ["Encrypted report (ct)", B(cCt), B(pqCt), times(cCt, pqCt)],
]);
console.log(`\n-> The key exchange grows ${times(cEnc, pqEnc)} to ${times(cPub, pqPub)}. The encrypted report itself does not change at all.`);

// ─── 2. Inside X-Wing ───────────────────────────────────────────────────────
//
// X-Wing = ML-KEM-768 (post-quantum) + X25519 (classical), per
// draft-connolly-cfrg-xwing-kem: public key = ML-KEM key || X25519 key, and
// enc = ML-KEM ciphertext || X25519 ephemeral key. The shared secret hashes
// both secrets together (SHA3-256), so an attacker must break BOTH.
//
// Why is an ML-KEM-768 key 1,184 bytes? It is 3 polynomials of 256
// coefficients, 12 bits each (3 x 256 x 12 / 8 = 1,152 B), plus a 32-byte seed.
// Lattice keys are vectors of numbers; an X25519 key is one number on a curve.

heading("2. Inside X-Wing: the hybrid is two keys side by side");

const ML_KEM_768_PUB = 1184; // FIPS 203
const ML_KEM_768_CT = 1088;  // FIPS 203
const X25519 = 32;
if (pqPub !== ML_KEM_768_PUB + X25519 || pqEnc !== ML_KEM_768_CT + X25519) {
    throw new Error(`Unexpected X-Wing sizes (pub ${pqPub}, enc ${pqEnc}): has the library changed format?`);
}
const pqPubBytes = Buffer.from(pqKeys.publicKey, "base64");
table([
    ["Public key", `${B(pqPub)} =`, `ML-KEM-768 key ${B(ML_KEM_768_PUB)}`, `+ X25519 key ${B(X25519)}`],
    ["enc", `${B(pqEnc)} =`, `ML-KEM-768 ciphertext ${B(ML_KEM_768_CT)}`, `+ X25519 ephemeral key ${B(X25519)}`],
]);
console.log(`\n  The X25519 half of your key (last 32 bytes): ${pqPubBytes.subarray(ML_KEM_768_PUB).toString("hex").slice(0, 32)}...`);
console.log("-> Almost all the size is the post-quantum half. The classical half is kept as insurance");
console.log("   in case ML-KEM, which is much newer, turns out to have a weakness.");

// ─── 3. Signatures ──────────────────────────────────────────────────────────

heading("3. Signatures: classical vs post-quantum");

const message = Buffer.from(REPORT);
const measure = (type, options, hash) => {
    const { publicKey, privateKey } = generateKeyPairSync(type, options);
    return { pub: spkiKeyBytes(publicKey), sig: sign(hash, message, privateKey).length, measured: true };
};
const ed25519 = measure("ed25519", undefined, null);
const rsa3072 = measure("rsa", { modulusLength: 3072 }, "sha256");
let mlDsa65;
try {
    mlDsa65 = measure("ml-dsa-65", undefined, null); // node:crypto, Node 24.7+
} catch {
    mlDsa65 = { pub: 1952, sig: 3309, measured: false }; // FIPS 204 sizes
}
const star = mlDsa65.measured ? "" : " *";

table([
    ["", "Public key", "Signature", "Quantum-safe?"],
    ["Ed25519", B(ed25519.pub), B(ed25519.sig), "no (Shor's algorithm)"],
    ["RSA-3072", B(rsa3072.pub), B(rsa3072.sig), "no (Shor's algorithm)"],
    ["ML-DSA-65", B(mlDsa65.pub) + star, B(mlDsa65.sig) + star, "yes (FIPS 204)"],
]);
if (!mlDsa65.measured) console.log(`\n  * FIPS 204 sizes. Node ${process.version} has no ML-DSA; run on Node 24.7+ to measure.`);
console.log(`\n-> An ML-DSA-65 signature is ${times(ed25519.sig, mlDsa65.sig)} an Ed25519 signature and ${times(rsa3072.sig, mlDsa65.sig)} an RSA-3072 one.`);

// ─── 4. Where the bytes matter ──────────────────────────────────────────────

heading("4. Where the bytes matter");

// a) This project: what PQC adds to one sealed, signed report.
const added = pqEnc + mlDsa65.sig;
console.log(`  a) A sealed + signed Council report: X-Wing enc + ML-DSA signature = ${B(added)} extra.`);
console.log(`     Next to a ${B(REPORT.length)} report that is noise. Big, rare messages absorb PQC easily.\n`);

// b) TLS key exchange: browsers' hybrid X25519MLKEM768 key share has the same
//    1,184 + 32 byte layout as an X-Wing public key. Sources: Chrome's 2024
//    rollout post ("Advancing Our Amazing Bet on Asymmetric Cryptography") and https://tldr.fail/
console.log(`  b) TLS handshake: the hybrid key share in the first message grows from ${B(X25519)} to ${B(pqPub)}.`);
console.log("     The ClientHello no longer fits in one ~1,500-byte packet. When Chrome turned this on");
console.log("     in 2024, handshakes got ~4% slower (median, desktop), and servers and middleboxes");
console.log("     that assumed a one-packet ClientHello broke (see https://tldr.fail).\n");

// c) TLS certificates: a typical chain (leaf + intermediate) carries 2 public
//    keys and 2 signatures, and the handshake adds 1 more signature.
const chain = (alg) => 2 * alg.pub + 3 * alg.sig;
const INITIAL_WINDOW = 10 * 1460; // TCP initial congestion window, RFC 6928
console.log(`  c) TLS certificate chain (keys + signatures only): Ed25519 ${B(chain(ed25519))},`);
console.log(`     ML-DSA-65 ${B(chain(mlDsa65))}${star}. A new TCP connection may send about ${B(INITIAL_WINDOW)}`);
console.log(`     before it must wait for an acknowledgment; ML-DSA alone uses ${Math.round((100 * chain(mlDsa65)) / INITIAL_WINDOW)}% of that, so the rest`);
console.log("     of the certificates can cost an extra round trip.\n");

// d) QR codes: the largest QR code (version 40, low error correction) holds 2,953 bytes.
const QR_MAX = 2953;
console.log(`  d) QR code (max ${B(QR_MAX)}): an Ed25519 signature fits ${Math.floor(QR_MAX / ed25519.sig)} times.`);
console.log(`     One ML-DSA-65 signature (${B(mlDsa65.sig)}) does not fit at all.`);

console.log(`
Takeaways
  - PQC replaces key exchange and signatures. Symmetric encryption (AES-256) stays as it is.
  - Big, rare messages (reports, files, software updates) absorb the cost easily.
  - Small, frequent ones (handshakes, certificates, QR codes, IoT radios) feel it.
  - That is why SSH and TLS switched key exchange first: recorded traffic can be decrypted
    later ("harvest now, decrypt later"), while a signature only has to resist forgery
    at the moment it is checked. Post-quantum certificates are the harder, slower part.`);
