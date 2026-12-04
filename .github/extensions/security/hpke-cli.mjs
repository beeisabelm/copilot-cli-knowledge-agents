// hpke-cli.mjs — tiny helper for the sealed-report workflow.
//
//   node hpke-cli.mjs keygen [prefix]                     encryption keys (X-Wing): <prefix>.pub / <prefix>.key
//   node hpke-cli.mjs sign-keygen [prefix]                signing keys (ML-DSA):    <prefix>.pub / <prefix>.key
//   node hpke-cli.mjs sign <sealed.json> <signing-key>    add a signature to a sealed file
//   node hpke-cli.mjs open <sealed.json> <key> [signer.pub]
//                                                         decrypt to stdout; with signer.pub the
//                                                         signature is verified BEFORE decrypting
//
// Typical flow: security team runs `keygen`, shares only the .pub file, and
// keeps the .key file private. Anyone with the .pub can seal; only the .key
// holder can open. To prove who sealed, the sender also runs `sign-keygen`,
// shares that .pub, and signs (see sign.mjs for why).

import { readFileSync, writeFileSync } from "node:fs";
import { generateKeyPair, openReport } from "./seal.mjs";
import { generateSigningKeyPair, signEnvelope, verifyEnvelope } from "./sign.mjs";

const [cmd, a, b, c] = process.argv.slice(2);
const readKey = (path) => readFileSync(path, "utf-8").trim();

function writeKeyPair(prefix, { publicKey, privateKey }) {
    writeFileSync(`${prefix}.pub`, publicKey + "\n");
    // mode 0o600: owner read/write only. Effective on macOS/Linux; Windows ignores it,
    // so restrict the folder with icacls (see docs/SEALED_REPORTS.md).
    writeFileSync(`${prefix}.key`, privateKey + "\n", { mode: 0o600 });
    console.log(`Wrote ${prefix}.pub (share) and ${prefix}.key (KEEP SECRET, never commit)`);
}

if (cmd === "keygen") {
    writeKeyPair(a || "council-recipient", await generateKeyPair());
} else if (cmd === "sign-keygen") {
    writeKeyPair(a || "council-signer", generateSigningKeyPair());
} else if (cmd === "sign" && a && b) {
    const signed = signEnvelope(JSON.parse(readFileSync(a, "utf-8")), readKey(b));
    writeFileSync(a, JSON.stringify(signed, null, 2));
    console.log(`Signed ${a} (${signed.sig.alg})`);
} else if (cmd === "open" && a && b) {
    const envelope = JSON.parse(readFileSync(a, "utf-8"));
    if (c) {
        // Verify first: reject forgeries before running any decryption code.
        if (!verifyEnvelope(envelope, readKey(c))) {
            console.error("❌ Signature missing or invalid. Refusing to open.");
            process.exit(2);
        }
        console.error("✅ Signature verified.");
    } else {
        console.error("⚠️ No signer key given: sender NOT verified (anyone with your public key could have sealed this).");
    }
    process.stdout.write(await openReport(envelope, readKey(b)));
} else {
    console.error(
        "Usage:\n  node hpke-cli.mjs keygen [prefix]\n  node hpke-cli.mjs sign-keygen [prefix]\n" +
        "  node hpke-cli.mjs sign <sealed.json> <signing-key-file>\n" +
        "  node hpke-cli.mjs open <sealed.json> <private-key-file> [signer-public-key-file]"
    );
    process.exit(1);
}
