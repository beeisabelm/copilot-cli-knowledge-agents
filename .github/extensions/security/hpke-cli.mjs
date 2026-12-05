// hpke-cli.mjs — tiny helper for the sealed-report workflow.
//
//   node hpke-cli.mjs keygen [prefix]                     encryption keys (X-Wing): <prefix>.pub / <prefix>.key
//   node hpke-cli.mjs sign-keygen [prefix]                signing keys (ML-DSA):    <prefix>.pub / <prefix>.key
//   node hpke-cli.mjs sign <sealed.json> <signing-key>    add a signature to a sealed file
//   node hpke-cli.mjs open <sealed.json> <key> [signer.pub]
//                                                         decrypt to stdout; with signer.pub the
//                                                         signature is verified BEFORE decrypting
//
// keygen and open work on any supported Node. Everything involving signatures
// (sign-keygen, sign, open with signer.pub) needs ML-DSA: Node 24.7 or newer.
//
// Typical flow: security team runs `keygen`, shares only the .pub file, and
// keeps the .key file private. Anyone with the .pub can seal; only the .key
// holder can open. To prove who sealed, the sender also runs `sign-keygen`,
// shares that .pub, and signs (see sign.mjs for why).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateKeyPair, openReport } from "./seal.mjs";
import { generateSigningKeyPair, signEnvelope, verifyEnvelope, mlDsaSupported, ML_DSA_HELP } from "./sign.mjs";

const [cmd, a, b, c] = process.argv.slice(2);
const readKey = (path) => readFileSync(path, "utf-8").trim();

// Never overwrite keys. Replacing a .key file silently makes every report
// sealed to the old key unreadable, or every old signature unverifiable.
// Checked BEFORE generating so a refused run changes nothing.
function refuseExistingKeys(prefix) {
    for (const f of [`${prefix}.pub`, `${prefix}.key`]) {
        if (existsSync(f)) {
            console.error(`❌ ${f} already exists. Keys are never overwritten: move it away or choose another prefix.`);
            process.exit(1);
        }
    }
}

// Explain a too-old Node in one line instead of a stack trace.
function requireMlDsa(action, exitCode = 1) {
    if (!mlDsaSupported()) {
        console.error(`❌ Cannot ${action}: ${ML_DSA_HELP}`);
        process.exit(exitCode);
    }
}

function writeKeyPair(prefix, { publicKey, privateKey }) {
    // flag "wx" = create only, so a file that appeared since the check is not replaced either.
    // mode 0o600: owner read/write only. Effective on macOS/Linux; Windows ignores it,
    // so restrict the folder with icacls (see docs/SEALED_REPORTS.md).
    writeFileSync(`${prefix}.key`, privateKey + "\n", { mode: 0o600, flag: "wx" });
    writeFileSync(`${prefix}.pub`, publicKey + "\n", { flag: "wx" });
    console.log(`Wrote ${prefix}.pub (share) and ${prefix}.key (KEEP SECRET, never commit)`);
}

if (cmd === "keygen") {
    const prefix = a || "council-recipient";
    refuseExistingKeys(prefix);
    writeKeyPair(prefix, await generateKeyPair());
} else if (cmd === "sign-keygen") {
    const prefix = a || "council-signer";
    requireMlDsa("create signing keys");
    refuseExistingKeys(prefix);
    writeKeyPair(prefix, generateSigningKeyPair());
} else if (cmd === "sign" && a && b) {
    requireMlDsa("sign");
    const signed = signEnvelope(JSON.parse(readFileSync(a, "utf-8")), readKey(b));
    writeFileSync(a, JSON.stringify(signed, null, 2));
    console.log(`Signed ${a} (${signed.sig.alg})`);
} else if (cmd === "open" && a && b) {
    const envelope = JSON.parse(readFileSync(a, "utf-8"));
    if (c) {
        // Without ML-DSA every signature would look invalid, so a genuine report
        // would look forged. Say what is really wrong, and still refuse to open:
        // a check that was asked for is never skipped.
        requireMlDsa("check the signature (leave out the signer key to open without checking)", 2);
        // Verify first: reject forgeries before running any decryption code.
        if (!verifyEnvelope(envelope, readKey(c))) {
            console.error("❌ Signature missing or invalid. Refusing to open.");
            process.exit(2);
        }
        console.error("✅ Signature verified.");
    } else {
        console.error("⚠️ No signer key given: sender NOT verified (anyone with your public key could have sealed this).");
    }
    let report;
    try {
        report = await openReport(envelope, readKey(b)); // also proves `meta` was not edited
    } catch (err) {
        const why = /Unsupported envelope/.test(err.message)
            ? err.message
            : "wrong private key, or the file was modified (ct, enc or meta)";
        console.error(`❌ Cannot open: ${why}.`);
        process.exit(2);
    }
    const { created = "unknown", commit = "unknown" } = envelope.meta || {};
    console.error(`   Created: ${created}  Commit: ${commit}  (reject it if this is not the scan you expect)`);
    process.stdout.write(report);
} else {
    console.error(
        "Usage:\n  node hpke-cli.mjs keygen [prefix]\n  node hpke-cli.mjs sign-keygen [prefix]\n" +
        "  node hpke-cli.mjs sign <sealed.json> <signing-key-file>\n" +
        "  node hpke-cli.mjs open <sealed.json> <private-key-file> [signer-public-key-file]\n" +
        "Signing commands and signature checks need Node.js 24.7 or newer."
    );
    process.exit(1);
}
