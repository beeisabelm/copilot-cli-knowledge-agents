// output-guard.mjs — safety checks for rta_seal_report.
//
// rta_seal_report takes model-supplied arguments, and the model reads untrusted
// repo content, so a prompt injection could try to steer where a file lands or
// which key it is sealed to. The host auto-approves tool calls, so these checks
// live in code instead of relying on a confirmation prompt. They are kept free
// of Copilot SDK imports so the unit tests in test/ can exercise them directly.

import { realpathSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve, relative, isAbsolute, basename } from "node:path";

export const SEALED_SUFFIX = ".sealed.json";

// Directories a report must never be written into (could corrupt CI or git state).
const PROTECTED_SEGMENTS = new Set([".git", ".github", "node_modules"]);

const hasProtectedSegment = (relPath) =>
    relPath.split(/[\\/]/).some((s) => PROTECTED_SEGMENTS.has(s.toLowerCase()));

// Returns { path } on success or { error } with a safe message.
export function resolveSealedOutputPath(requested, cwd = process.cwd()) {
    const name = requested || `security-report${SEALED_SUFFIX}`;
    if (!name.toLowerCase().endsWith(SEALED_SUFFIX)) {
        return { error: `outputPath must end with ${SEALED_SUFFIX}` };
    }
    const target = resolve(cwd, name);
    // First pass on the path as written: catches ".git/x" before touching disk.
    if (hasProtectedSegment(relative(cwd, target))) {
        return { error: "outputPath must not be inside .git, .github or node_modules" };
    }
    // Compare REAL paths so a symlink or junction inside the repo cannot lead
    // outside it. The parent folder must already exist.
    let realCwd, realParent;
    try {
        realCwd = realpathSync(cwd);
        realParent = realpathSync(dirname(target));
    } catch {
        return { error: "the output folder does not exist" };
    }
    const rel = relative(realCwd, realParent);
    if (rel.startsWith("..") || isAbsolute(rel)) {
        return { error: "outputPath must be inside the current working directory" };
    }
    // Second pass on the RESOLVED path: an innocent-looking folder such as
    // "reports" can be a symlink to .git, which the first pass cannot see.
    if (hasProtectedSegment(rel)) {
        return { error: "outputPath must not lead into .git, .github or node_modules (through a symlink)" };
    }
    return { path: join(realParent, basename(target)) };
}

// Decide which public key to seal to. Returns { key } or { error }.
// A key pinned by the user (env var holding a FILE PATH) wins, so an injected
// prompt cannot redirect the report to an attacker's key.
export function resolveRecipientKey(requestedKey, pinFile = process.env.COUNCIL_RECIPIENT_PUBLIC_KEY_FILE) {
    const requested = (requestedKey || "").trim();
    if (pinFile) {
        let pinned;
        try {
            pinned = readFileSync(pinFile, "utf-8").trim();
        } catch {
            return { error: "Cannot read the file named by COUNCIL_RECIPIENT_PUBLIC_KEY_FILE" };
        }
        if (!pinned) {
            return { error: "The file named by COUNCIL_RECIPIENT_PUBLIC_KEY_FILE is empty" };
        }
        if (requested && requested !== pinned) {
            return { error: "The requested recipient key differs from the pinned COUNCIL_RECIPIENT_PUBLIC_KEY_FILE" };
        }
        return { key: pinned };
    }
    if (!requested) {
        return { error: "No recipient public key given (and COUNCIL_RECIPIENT_PUBLIC_KEY_FILE is not set)" };
    }
    return { key: requested };
}

// "wx" = create only. It fails with EEXIST if the path already exists,
// including a symlink (even a dangling one), so nothing is ever overwritten.
export function writeNewFile(path, contents) {
    writeFileSync(path, contents, { flag: "wx" });
}

// A short fingerprint lets the user see WHICH key a report was sealed to and
// spot a swapped key at a glance.
export function keyFingerprint(publicKeyB64) {
    return createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex").slice(0, 16);
}
