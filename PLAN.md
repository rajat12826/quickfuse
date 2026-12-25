# Plan

## Phase 0: working core (done)
Matcher, index, weighted and nested keys, highlights, async, add/remove, tests, benchmark, CI file.

## Phase 1: release hardening (done in repo; pending publish)
- MIT `LICENSE` file added
- `.github/workflows/release.yml` updated to publish platform sub-packages + Linux musl/ARM64 + Node 20/22 tests
- `package.json` updated with `exports`, ESM entry (`js/index.mjs`), `files`, keywords, and `napi.targets`
- Still to do (requires GitHub/npm credentials): create/push repo, add `NPM_TOKEN` secret, tag `v0.1.0`, verify `npm i` on a second OS

## Phase 2: full Fuse.js feature parity (done in code)
- Multi-word queries (AND across all keys, proximity bonus)
- Hyyrö bit-parallel OSA Damerau-Levenshtein (swap = 1 edit), verified against brute force
- All matched ranges (`includeMatches`), `minMatchCharLength`, `findAllMatches`, UTF-16 safe
- Queries > 64 chars (exact OSA DP fallback)
- Full extended search (`'`, `=`, `^`, `!^`, `$`, `!$`, `!`, `"phrase"`, `|`)
- Logical queries (`$and`, `$or`, `$path`, `$val`, `{ key: value }`)
- `getFn` (global & per-key), `sortFn`, `shouldSort`, `location`, `ignoreFieldNorm`, `fieldNormWeight`, `isCaseSensitive`, `ignoreDiacritics`
- `createIndex`, `parseIndex`, `toJSON`, `serialize`, `getIndex`, `setCollection`, `remove(predicate)`
- 50-query golden ranking eval suite in `cargo test`

## Phase 3: performance (done in code; benchmark once built)
- Flat contiguous arenas (`Vec<u8>` ASCII fast path, `Vec<char>` only for non-ASCII, no duplicate `raw` strings)
- Flat JS -> Rust bridge (`fromFlat` for string arrays, `fromCsr` with `Uint32Array` counts for objects)
- Sound `u64` character-bitmap prefilter
- Parallel `searchBatch` / `searchBatchAsync`
- Remaining: run `cargo test --release`, `npm test`, and `npm run bench` on target hardware; profile with flamegraph; compare with `uFuzzy` and `@stll/fuzzy-search`

## Phase 4: reach (future)
- WASM build for browsers (`wasm-bindgen` wrapper over pure-Rust `matcher.rs` + `index.rs`)
- Docs page with live comparison
