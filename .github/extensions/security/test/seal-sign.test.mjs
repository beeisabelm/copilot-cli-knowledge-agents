// Tests for seal.mjs (HPKE + X-Wing) and sign.mjs (ML-DSA-65): the demo's claims as assertions.
// Needs the optional dependencies (npm ci --omit=dev --ignore-scripts).
// Signing tests need Node 24.7+ and are skipped on older Node.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { metaBytes } from "../envelope-meta.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "hpke-cli.mjs");
const PQC_SIZES_DEMO = join(HERE, "..", "demo-pqc-sizes.mjs");
const SIGNING_DEMO = join(HERE, "..", "demo-signing.mjs");
const META = { created: "2026-12-05T12:00:00.000Z", commit: "38f0a20c5d7be823d17bd3d962f078a4965655f9" };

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

    test("meta travels in the clear and survives the round trip", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("secret", kp.publicKey, META);
        assert.deepEqual(env.meta, META);
        assert.equal(await seal.openReport(env, kp.privateKey), "secret");
    });

    test("editing meta makes decryption fail, even unsigned (meta is in the AAD)", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("all clear", kp.publicKey, META);
        const stale = { ...env, meta: { ...META, created: "2027-01-01T00:00:00.000Z" } };
        await assert.rejects(seal.openReport(stale, kp.privateKey));
        await assert.rejects(seal.openReport({ ...env, meta: {} }, kp.privateKey));
    });

    test("meta bytes do not depend on key order in the JSON file", async () => {
        assert.equal(metaBytes({ b: "2", a: "1" }), metaBytes({ a: "1", b: "2" }));
        assert.notEqual(metaBytes({ a: "1|b=2" }), metaBytes({ a: "1", b: "2" }));
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("x", kp.publicKey, { created: META.created, commit: META.commit });
        const reordered = JSON.parse(JSON.stringify({ ...env, meta: { commit: META.commit, created: META.created } }));
        assert.equal(await seal.openReport(reordered, kp.privateKey), "x");
    });

    test("a v1 envelope (no meta) is refused with a clear message", async () => {
        const kp = await seal.generateKeyPair();
        const env = await seal.sealReport("x", kp.publicKey);
        await assert.rejects(seal.openReport({ ...env, v: 1 }, kp.privateKey), /Unsupported envelope \(v=1/);
    });

    test("hpke-cli keygen never overwrites existing key files", () => {
        const dir = mkdtempSync(join(tmpdir(), "council-keygen-"));
        try {
            const prefix = join(dir, "recipient");
            execFileSync(process.execPath, [CLI, "keygen", prefix], { stdio: "ignore" });
            const original = readFileSync(`${prefix}.key`, "utf-8");
            assert.throws(
                () => execFileSync(process.execPath, [CLI, "keygen", prefix], { stdio: "pipe" }),
                (err) => err.status === 1 && /already exists/.test(err.stderr.toString()),
            );
            assert.equal(readFileSync(`${prefix}.key`, "utf-8"), original);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("demo:pqc-sizes runs and reports the X-Wing sizes from the spec", () => {
        // The demo also throws by itself if X-Wing stops being 1,184 + 32 / 1,088 + 32 bytes.
        const out = execFileSync(process.execPath, [PQC_SIZES_DEMO], { encoding: "utf-8" });
        assert.match(out, /Recipient public key\s+32 B\s+1,216 B\s+38x/);
        assert.match(out, /Encrypted report \(ct\)\s+10,016 B\s+10,016 B\s+same/);
        assert.match(out, /Ed25519\s+32 B\s+64 B/);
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

    test("the signature covers meta, so an old report cannot be re-dated", async () => {
        const recipient = await seal.generateKeyPair();
        const council = sign.generateSigningKeyPair();
        const signed = sign.signEnvelope(await seal.sealReport("all clear", recipient.publicKey, META), council.privateKey);
        assert.equal(sign.verifyEnvelope(signed, council.publicKey), true);
        const redated = { ...signed, meta: { ...META, created: "2027-01-01T00:00:00.000Z" } };
        assert.equal(sign.verifyEnvelope(redated, council.publicKey), false);
    });

    test("verifyEnvelope never throws on garbage", () => {
        const council = sign.generateSigningKeyPair();
        assert.equal(sign.verifyEnvelope({ sig: { alg: "ML-DSA-65", value: "!!" } }, council.publicKey), false);
        assert.equal(sign.verifyEnvelope({}, "not-a-key"), false);
    });
});

// Learners on an older Node should get one clear line, never a stack trace or a
// misleading "invalid signature". These run only where ML-DSA is missing.
describe("on a Node without ML-DSA", { skip: depsMissing || (!noMlDsa && "this Node has ML-DSA") }, () => {
    const run = (args) => {
        try {
            execFileSync(process.execPath, args, { stdio: "pipe" });
            return { status: 0, stderr: "" };
        } catch (err) {
            return { status: err.status, stderr: err.stderr.toString() };
        }
    };
    const assertClearVersionMessage = (stderr) => {
        assert.match(stderr, /needs Node\.js 24\.7 or newer/);
        assert.match(stderr, /Which Node\.js version do I need\?/);
        assert.doesNotMatch(stderr, /^\s+at /m, "no stack trace");
    };

    test("sign-keygen and demo:signing explain the version instead of crashing", () => {
        const dir = mkdtempSync(join(tmpdir(), "council-oldnode-"));
        try {
            const keygen = run([CLI, "sign-keygen", join(dir, "signer")]);
            assert.equal(keygen.status, 1);
            assertClearVersionMessage(keygen.stderr);
            const demo = run([SIGNING_DEMO]);
            assert.equal(demo.status, 1);
            assertClearVersionMessage(demo.stderr);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    test("open with a signer key says ML-DSA is missing, not that the signature is invalid", async () => {
        const dir = mkdtempSync(join(tmpdir(), "council-oldnode-"));
        try {
            const kp = await seal.generateKeyPair();
            writeFileSync(join(dir, "r.key"), kp.privateKey);
            writeFileSync(join(dir, "s.pub"), "any");
            writeFileSync(join(dir, "x.sealed.json"), JSON.stringify(await seal.sealReport("hi", kp.publicKey)));
            const open = run([CLI, "open", join(dir, "x.sealed.json"), join(dir, "r.key"), join(dir, "s.pub")]);
            assert.equal(open.status, 2, "still refuses to open");
            assertClearVersionMessage(open.stderr);
            assert.doesNotMatch(open.stderr, /Signature missing or invalid/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
