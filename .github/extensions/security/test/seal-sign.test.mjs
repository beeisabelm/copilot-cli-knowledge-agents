// Tests for seal.mjs (HPKE + X-Wing) and sign.mjs (ML-DSA-65): the demo's claims as assertions.
// Needs the optional dependencies (npm ci --omit=dev --ignore-scripts).
// Signing tests need Node 24.7+ and are skipped on older Node.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

let seal, sign, depsMissing = false;
try {
    seal = await import("../seal.mjs");
    sign = await import("../sign.mjs");
} catch {
    depsMissing = "HPKE dependencies not installed (npm ci --omit=dev --ignore-scripts)";
}

let noMlDsa = false;
try {
    generateKeyPairSync("ml-dsa-65");
} catch {
    noMlDsa = `ML-DSA needs Node 24.7+ (running ${process.version})`;
}

describe("seal.mjs", { skip: depsMissing }, () => {
    test("round trip: only the private key holder can open", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("<p>2 findings</p>", kp.publicKey);
        assert.equal(await seal.openReport(env, kp.privateKey), "<p>2 findings</p>");
    });

    test("sealing twice gives different ciphertexts (fresh encapsulation)", async () => {
        const kp = await seal.generateKeyPair();
        const a = await seal.sealReport("same", kp.publicKey);
        const b = await seal.sealReport("same", kp.publicKey);
        assert.notEqual(a.enc, b.enc);
        assert.notEqual(a.ct, b.ct);
    });

    test("the wrong private key cannot open", async () => {
        const kp = await seal.generateKeyPair();
        const other = await seal.generateKeyPair();
        const env = await seal.sealReport("secret", kp.publicKey);
        await assert.rejects(seal.openReport(env, other.privateKey));
    });

    test("an edited ciphertext is rejected", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("secret", kp.publicKey);
        await assert.rejects(seal.openReport({ ...env, ct: env.ct.slice(0, -4) + "AAAA" }, kp.privateKey));
    });

    test("an unknown suite is refused", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("secret", kp.publicKey);
        await assert.rejects(seal.openReport({ ...env, suite: "HPKE-Base/X25519/..." }, kp.privateKey), /Unsupported/);
    });
});

describe("sign.mjs", { skip: depsMissing || noMlDsa }, () => {
    test("a signed envelope verifies; forgeries and edits do not", async () => {
        const recipient = await seal.generateKeyPair();
        const council = sign.generateSigningKeyPair();
        const signed = sign.signEnvelope(await seal.sealReport("real", recipient.publicKey), council.privateKey);
        assert.equal(sign.verifyEnvelope(signed, council.publicKey), true);

        const forged = await seal.sealReport("fake", recipient.publicKey);
        assert.equal(sign.verifyEnvelope(forged, council.publicKey), false, "unsigned forgery");
        const attackerKey = sign.generateSigningKeyPair().privateKey;
        assert.equal(sign.verifyEnvelope(sign.signEnvelope(forged, attackerKey), council.publicKey), false, "wrong signer");
        assert.equal(sign.verifyEnvelope({ ...signed, ct: signed.ct.slice(0, -4) + "AAAA" }, council.publicKey), false, "edited");
    });

    test("verifyEnvelope never throws on garbage", () => {
        const council = sign.generateSigningKeyPair();
        assert.equal(sign.verifyEnvelope({ sig: { alg: "ML-DSA-65", value: "!!" } }, council.publicKey), false);
        assert.equal(sign.verifyEnvelope({}, "not-a-key"), false);
    });
});
