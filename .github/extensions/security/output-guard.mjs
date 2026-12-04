// output-guard.mjs — safety checks for files the Security Council writes.
//
// rta_seal_report takes model-supplied arguments, and the model reads untrusted
// repo content, so a prompt injection could try to steer where a file lands or
// which key it is sealed to. The host auto-approves tool calls, so these checks
// live in code instead of relying on a confirmation prompt.

import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve, relative, isAbsolute, basename } from "node:path";

export const SEALED_SUFFIX = ".sealed.json";

// Directories a report must never be written into (could corrupt CI or git state).
const PROTECTED_SEGMENTS = new Set([".git", ".github", "node_modules"]);

// Returns { path } on success or { error } with a safe message.
export function resolveSealedOutputPath(requested, cwd = process.cwd()) {
    const name = requested || `security-report${SEALED_SUFFIX}`;
    if (!name.toLowerCase().endsWith(SEALED_SUFFIX)) {
        return { error: `outputPath must end with ${SEALED_SUFFIX}` };
    }
    const target = resolve(cwd, name);
    const segments = relative(cwd, target).split(/[\\/]/);
    if (segments.some((s) => PROTECTED_SEGMENTS.has(s.toLowerCase()))) {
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
    return { path: join(realParent, basename(target)) };
}

// A short fingerprint lets the user see WHICH key a report was sealed to and
// spot a swapped key at a glance.
export function keyFingerprint(publicKeyB64) {
    return createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex").slice(0, 16);
}
