// envelope-meta.mjs — canonical bytes for a sealed report's metadata.
//
// A sealed envelope carries `meta`: plain, NOT encrypted facts about the report,
// such as when it was made and which commit was scanned. Anyone can read them,
// so never put secrets here. They are still tamper-proof:
//   - seal.mjs puts these bytes in the AEAD's `aad`, so editing `meta` makes
//     decryption fail, even for an unsigned report;
//   - sign.mjs puts them in the signed bytes, so editing `meta` breaks the signature.
// That stops an attacker re-sending an old, genuinely signed "all clear" as if
// it were about today's code: the recipient sees the real date and commit.
//
// Shared by seal.mjs and sign.mjs so both always encode `meta` the same way.

// Sorted keys and length-prefixed fields: the same metadata always gives the
// same bytes, whatever order the JSON file lists the keys in, and no two
// different `meta` objects give the same bytes.
export function metaBytes(meta = {}) {
    return Object.keys(meta)
        .sort()
        .map((k) => `${k}=${String(meta[k])}`)
        .map((p) => `${p.length}:${p}`)
        .join("|");
}
