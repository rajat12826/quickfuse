# Design decisions

| Decision | Why | Cost |
|---|---|---|
| Rust over Go | napi-rs gives bindings, TS types and per-platform packages. Go needs cgo plus a C shim, and brings its own runtime and GC | Slightly steeper Rust learning curve |
| Hyyrö bit-parallel OSA Damerau-Levenshtein (<= 64 chars) + exact OSA DP (> 64 chars) | Swaps count as 1 edit (`"raect"` -> `"react"` = 1), zero-branch ASCII byte path, and no hard 64-char query cap | Slightly more code than plain Myers |
| Flat contiguous byte/char arenas in Rust (no duplicate `raw` strings) | ASCII fields take 1 byte/char; zero per-field heap allocations; original JS strings stay in JS (UTF-16 offsets computed only on returned non-ASCII hits) | JS re-reads item on `includeMatches` |
| Flat JS -> Rust CSR arrays (`fromFlat` / `fromCsr`) | Eliminates nested JS array traversal across N-API; cuts build time dramatically | Slightly more glue code in `js/index.js` |
| Sound `u64` character-bitmap prefilter | Skips impossible fields in 2 CPU instructions with mathematically zero false negatives | Small per-field mask (`8` bytes) |
| Precomputed field length norm (`1 / sqrt(words)`) | Short exact matches naturally outrank long paragraphs with zero search-time cost | `4` bytes per field |
| Separate `score` from length tie-break | Exact `"react"` vs `"react-router"` preserves tie-break ordering without distorting weighted multi-key `powf` scores | Tracks one extra `usize` during top-k select |
| Extended search & logical query AST compiled to Rust | Full Fuse.js v7 feature parity at native Rust speed with Rayon parallelism | Flat node array encoding for logical queries |
| `Arc` snapshot for `searchAsync` / `searchBatchAsync` | Lock-free off-main-thread search on libuv pool | `add`/`remove` during an active async search clones the index |

## Scoring

- Per value: `score = errors / queryLength + |start - location| / distance` (location omitted with `ignoreLocation`), kept if `score <= threshold`.
- Length excess is tracked separately as a secondary tie-breaker.
- Across keys: product of `score.max(0.001) ^ (normalizedWeight * fieldNorm ^ fieldNormWeight)` over matching keys. Lower is better.
- Adjacent character swaps count as **1 edit** (OSA Damerau-Levenshtein).
