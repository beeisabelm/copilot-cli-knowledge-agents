// Tests for output-guard.mjs: where rta_seal_report may write, and which key it seals to.
// Run from .github/extensions/security with: npm test   (no dependencies needed)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { resolveSealedOutputPath, resolveRecipientKey, writeNewFile, gitHead, isGitIgnored } from "../output-guard.mjs";

// "junction" lets Windows create directory links without admin rights; other OSes ignore it.
const linkDir = (target, path) => symlinkSync(target, path, "junction");

let root, repo, outside;

before(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "council-guard-")));
    repo = join(root, "repo");
    outside = join(root, "outside");
    for (const d of [".git/hooks", ".github/workflows", "node_modules", "reports", "..notes"]) {
        mkdirSync(join(repo, d), { recursive: true });
    }
    mkdirSync(outside);
    linkDir(outside, join(repo, "escape"));                    // leads out of the repo
    linkDir(join(repo, ".git"), join(repo, "innocent"));      // leads into .git
    linkDir(join(repo, ".github", "workflows"), join(repo, "wf")); // leads into .github
    writeFileSync(join(repo, "reports", "exists.sealed.json"), "{}");
});

after(() => rmSync(root, { recursive: true, force: true }));

const refused = (requested, pattern) => {
    const r = resolveSealedOutputPath(requested, repo);
    assert.ok(r.error, `expected "${requested}" to be refused, got ${r.path}`);
    assert.equal(r.path, undefined);
    if (pattern) assert.match(r.error, pattern);
};

describe("resolveSealedOutputPath", () => {
    test("accepts a new file inside the working directory", () => {
        assert.deepEqual(resolveSealedOutputPath("reports/new.sealed.json", repo), {
            path: join(repo, "reports", "new.sealed.json"),
        });
    });

    test("uses security-report.sealed.json by default", () => {
        assert.equal(resolveSealedOutputPath(undefined, repo).path, join(repo, "security-report.sealed.json"));
    });

    test("refuses ../ traversal", () => refused("../x.sealed.json", /inside the current working directory/));

    test("accepts a folder whose name merely starts with two dots", () => {
        assert.equal(resolveSealedOutputPath("..notes/x.sealed.json", repo).path, join(repo, "..notes", "x.sealed.json"));
    });

    test("refuses an absolute path outside the working directory", () =>
        refused(join(outside, "x.sealed.json"), /inside the current working directory/));

    test("refuses a symlink that leads out of the repo", () =>
        refused("escape/x.sealed.json", /inside the current working directory/));

    test("refuses a symlink that leads into .git", () => {
        refused("innocent/x.sealed.json", /through a symlink/);
        refused("innocent/hooks/x.sealed.json", /through a symlink/);
    });

    test("refuses a symlink that leads into .github", () => refused("wf/x.sealed.json", /through a symlink/));

    test("refuses protected folders named directly, in any letter case", () => {
        refused(".git/x.sealed.json", /\.git/);
        refused(".GIT/x.sealed.json", /\.git/);
        refused(".GitHub/workflows/x.sealed.json", /\.github/);
        refused("node_modules/x.sealed.json", /node_modules/);
    });

    test("refuses a wrong suffix", () => {
        refused("reports/x.json", /must end with/);
        refused("reports/x.sealed.json.yml", /must end with/);
    });

    test("refuses a folder that does not exist", () => refused("missing/x.sealed.json", /does not exist/));
});

describe("writeNewFile", () => {
    test("never overwrites an existing file", () => {
        // The path check alone allows it; the create-only write is what stops it.
        const r = resolveSealedOutputPath("reports/exists.sealed.json", repo);
        assert.throws(() => writeNewFile(r.path, "new"), { code: "EEXIST" });
        assert.equal(readFileSync(r.path, "utf-8"), "{}");
    });

    test("refuses to write through a symlink placed at the final path", (t) => {
        const decoy = join(repo, "reports", "decoy.sealed.json");
        try {
            symlinkSync(join(outside, "target.sealed.json"), decoy); // dangling link out of the repo
        } catch (err) {
            if (err.code === "EPERM") return t.skip("file symlinks need Developer Mode on Windows");
            throw err;
        }
        assert.throws(() => writeNewFile(decoy, "x"), { code: "EEXIST" });
    });
});

describe("resolveRecipientKey (key pinning)", () => {
    const PINNED = "UElOTkVELUtFWQ=="; // stand-in base64; format is checked later by HPKE
    const OTHER = "QVRUQUNLRVItS0VZ";
    let pinFile;

    before(() => {
        pinFile = join(root, "recipient.pub");
        writeFileSync(pinFile, `${PINNED}\n`);
    });

    test("refuses a key that differs from the pinned one", () => {
        const r = resolveRecipientKey(OTHER, pinFile);
        assert.equal(r.key, undefined);
        assert.match(r.error, /differs from the pinned/);
    });

    test("accepts the pinned key when the prompt repeats it (whitespace ignored)", () => {
        assert.deepEqual(resolveRecipientKey(`  ${PINNED}\n`, pinFile), { key: PINNED });
    });

    test("uses the pinned key when the prompt gives none", () => {
        assert.deepEqual(resolveRecipientKey(undefined, pinFile), { key: PINNED });
    });

    test("fails closed when the pin file cannot be read", () => {
        assert.match(resolveRecipientKey(PINNED, join(root, "missing.pub")).error, /Cannot read/);
    });

    test("fails closed when the pin file is empty", () => {
        const empty = join(root, "empty.pub");
        writeFileSync(empty, "\n");
        assert.match(resolveRecipientKey(PINNED, empty).error, /empty/);
    });

    test("without a pin, uses the prompt's key, and refuses when there is none", () => {
        assert.deepEqual(resolveRecipientKey(OTHER, ""), { key: OTHER });
        assert.match(resolveRecipientKey("", "").error, /No recipient public key/);
    });
});

let noGit = false;
try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
    noGit = "git not installed";
}

describe("repo context", { skip: noGit }, () => {
    let gitRepo;
    const run = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: gitRepo, stdio: "ignore" });

    before(() => {
        gitRepo = join(root, "gitrepo");
        mkdirSync(gitRepo);
        run("init", "-q");
        writeFileSync(join(gitRepo, ".gitignore"), "*.sealed.json\n");
        mkdirSync(join(gitRepo, "kept"));
        writeFileSync(join(gitRepo, "kept", ".gitignore"), "!*.sealed.json\n");
    });

    test("gitHead is null before the first commit, then the commit id", () => {
        assert.equal(gitHead(gitRepo), null);
        run("commit", "-q", "--allow-empty", "-m", "init");
        assert.match(gitHead(gitRepo), /^[0-9a-f]{40,64}$/);
    });

    test("isGitIgnored: true when ignored, false when it would be committed, null outside a repo", () => {
        assert.equal(isGitIgnored(join(gitRepo, "r.sealed.json"), gitRepo), true);
        assert.equal(isGitIgnored(join(gitRepo, "kept", "r.sealed.json"), gitRepo), false);
        assert.equal(isGitIgnored(join(outside, "r.sealed.json"), outside), null);
    });
});
