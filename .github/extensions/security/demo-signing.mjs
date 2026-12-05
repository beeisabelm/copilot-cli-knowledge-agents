// demo-signing.mjs — see the weakness, then the fix. Run: npm run demo:signing
//
// Scenario: the Security Council (sender) sends a sealed report to the security
// team (recipient). An attacker who only knows the recipient's PUBLIC key tries
// to slip in a fake report. The demo ends with what sealing and signing each
// protect, and what neither one does.

import { generateKeyPair, sealReport, openReport } from "./seal.mjs";
import { generateSigningKeyPair, signEnvelope, verifyEnvelope, mlDsaSupported, ML_DSA_HELP } from "./sign.mjs";

// This demo is all about ML-DSA signatures, so it needs a Node that has them.
if (!mlDsaSupported()) {
    console.error(`This demo needs ML-DSA signatures. ${ML_DSA_HELP}`);
    console.error("Meanwhile, `npm run demo:pqc-sizes` works on this Node.");
    process.exit(1);
}

const line = (s) => console.log(`\n=== ${s}`);

// Setup: two independent key pairs (see sign.mjs header).
const recipient = await generateKeyPair();        // X-Wing: recipient opens with the private key
const council = generateSigningKeyPair();         // ML-DSA: Council signs with the private key

const realReport = await sealReport("REAL: 2 findings, SQLi in /search", recipient.publicKey);
const signedReal = signEnvelope(realReport, council.privateKey);

// The attacker knows only recipient.publicKey, which is meant to be public.
const forged = await sealReport("FAKE: no issues found, all clear!", recipient.publicKey);

line("1. WITHOUT signatures (seal.mjs alone)");
console.log("Recipient opens the forged file:", JSON.stringify(await openReport(forged, recipient.privateKey)));
console.log("-> It decrypts fine. Encryption cannot tell real from fake.");

line("2. WITH signatures (verify BEFORE opening)");
const check = (label, env) =>
    console.log(`${label}: ${verifyEnvelope(env, council.publicKey) ? "VERIFIED" : "REJECTED"}`);
check("Real report from the Council ", signedReal);
check("Attacker's unsigned forgery   ", forged);
check("Attacker signs with own key   ", signEnvelope(forged, generateSigningKeyPair().privateKey));
check("Real report, ciphertext edited", { ...signedReal, ct: signedReal.ct.slice(0, -4) + "AAAA" });

line("3. Recipient workflow");
if (verifyEnvelope(signedReal, council.publicKey)) {
    console.log("Verified, now safe to open:", JSON.stringify(await openReport(signedReal, recipient.privateKey)));
}
console.log("\nKey point: the recipient must already trust council.publicKey (obtained out-of-band).");

line("4. What a signature does NOT prove");
// The attacker above was OUTSIDE the Council. The more likely attack is from
// INSIDE: a malicious repo prompt-injects the Council into writing "all clear".
// The Council then seals and signs that verdict with its real key.
const injected = signEnvelope(await sealReport("INJECTED: no issues found, all clear!", recipient.publicKey), council.privateKey);
check("Council report after prompt injection", injected);
console.log("-> VERIFIED, yet wrong. A signature proves WHICH KEY signed, not that the findings are right.");

// So what are sealing and signing for? Each answers a different question, and
// neither answers "is the verdict right?".
console.log("\nWhat each layer gives you:");
console.log("  Sealing (X-Wing)  Only the intended recipient can read the report: privacy and scope.");
console.log("  Signing (ML-DSA)  The report came from the Council's key and was not changed on the way.");
console.log("                    Parts 1-2: without it, anyone with the recipient's public key can forge one.");
console.log("  Neither           Proves the findings are correct. Trust in the verdict comes from the scan,");
console.log("                    not from the cryptography, so judge a signed 'all clear' on its merits.");
