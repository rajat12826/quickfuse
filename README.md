# quickfuse

Blazing-fast, typo-tolerant fuzzy search for Node.js, written in Rust with **Fuse.js v7 feature parity** plus async, batch search, Damerau-Levenshtein transpositions, and flat contiguous byte arenas.

## Install

```bash
npm install @rajatparihar26/quickfuse
```

Works with zero Rust toolchain required (pre-built native binaries for Linux x64/ARM64/musl, macOS x64/ARM64, and Windows x64).

## Quick start

```js
const Fuse = require('@rajatparihar26/quickfuse')
// or ESM:
// import Fuse from '@rajatparihar26/quickfuse'

const fuse = new Fuse(books, {
  keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'],
  includeScore: true,
  includeMatches: true,
})

fuse.search('gatsbi', { limit: 5 })
await fuse.searchAsync('great fitzgerald')
fuse.searchBatch(['gatsby', 'martin', 'classic'], { limit: 5 })
```

## Full Feature Parity with Fuse.js (and Beyond)

| Feature | Fuse.js | quickfuse |
|---|---|---|
| Nested keys & array keys (`'author.name'`, `['author', 'name']`) | Yes | Yes |
| Weighted keys & custom `getFn` (global and per-key) | Yes | Yes |
| `threshold` (default `0.6`), `distance`, `location`, `ignoreLocation` | Yes | Yes |
| `ignoreFieldNorm`, `fieldNormWeight` | Yes | Yes |
| `isCaseSensitive`, `ignoreDiacritics` | Yes | Yes |
| `minMatchCharLength`, `findAllMatches`, `shouldSort`, `sortFn` | Yes | Yes |
| `includeScore`, `includeMatches` (all matched ranges, UTF-16 safe) | Yes | Yes |
| Multi-word AND queries across keys | Partial | Yes |
| Extended search (`'`, `=`, `^`, `!^`, `$`, `!$`, `!`, `"phrase"`, `\|`) | Yes | Yes |
| Token search (`useTokenSearch`, `tokenize`, `tokenMatch`, BM25-IDF) | Yes | Yes |
| Logical queries (`$and`, `$or`, `$path`, `$val`, `{ key: value }`, raw strings) | Yes | Yes |
| `Fuse.match`, `Fuse.version`, `Fuse.config`, `Fuse.parseQuery`, `Fuse.use` | Yes | Yes |
| `createIndex`, `parseIndex` (supports **both** QuickFuse CSR & Fuse.js JSON) | Yes | Yes |
| `add`, `remove(predicate)`, `removeAt`, `setCollection` | Yes | Yes |
| Browser / edge runtime support (pure-JS fallback, zero deps) | Yes | Yes |
| Damerau-Levenshtein transposition (swap = 1 edit) | No | **Yes** |
| Unlimited query length (fast `u64` bit-parallel <= 64, exact DP > 64) | Slow | **Yes** |
| Off-main-thread `searchAsync` (libuv + Arc snapshot) | No | **Yes** |
| Parallel `searchBatch` / `searchBatchAsync` | No | **Yes** |
| Multi-core search via Rayon | No | **Yes** |

## Benchmarks

Measured on Linux x64 (Node 22.21, release build) against `fuse.js` v7:

### Flat strings (fuzzy typo `"servr"`, `limit: 10`)

| Items | quickfuse search | fuse.js search | Speedup | quickfuse build | fuse.js build |
|---:|---:|---:|---:|---:|---:|
| 1k | 0.23 ms | 1.19 ms | **5.3×** | 0.16 ms | 0.75 ms |
| 10k | 1.04 ms | 10.92 ms | **10.5×** | 1.33 ms | 0.94 ms |
| 100k | 4.44 ms | 112.65 ms | **25.4×** | 14.15 ms | 8.07 ms |

### Structured objects (`title` weight 2, `author.name`, `tags`)

| Items | Fuzzy `"servr"` | Multi-word `"react router"` | Build |
|---:|---|---|---|
| 1k | 0.27 ms vs 3.16 ms (**11.7×**) | 0.26 ms vs 8.02 ms (**31.3×**) | **1.03 ms** vs 1.17 ms |
| 10k | 0.94 ms vs 37.60 ms (**39.8×**) | 0.66 ms vs 83.21 ms (**125.9×**) | **7.14 ms** vs 7.93 ms |
| 50k | 3.01 ms vs 190.21 ms (**63.2×**) | 2.23 ms vs 450.33 ms (**201.9×**) | **36.60 ms** vs 37.96 ms |

### Memory (100k structured objects, post-GC)

| Library | Total RSS Delta | V8 Heap Delta |
|---|---:|---:|
| **quickfuse** | **+50.1 MB** | **+3.2 MB** |
| fuse.js | +67.3 MB | +64.9 MB |

### Extended search & batch (10k items)

| Workload | quickfuse | fuse.js | Speedup |
|---|---:|---:|---:|
| Extended `"^react !cache"` | 0.20 ms | 1.39 ms | **7.0×** |
| Batch (8 queries) | 2.26 ms | 71.55 ms | **31.7×** |

## Scoring

- **Transposition counts as 1 edit** (Hyyrö bit-parallel OSA Damerau-Levenshtein): `"raect"` vs `"react"` is 1 edit (`1/5 = 0.2`).
- Per field: `score = errors / queryLength + |start - location| / distance` (location term omitted with `ignoreLocation`), kept when `score <= threshold`.
- Field-length tie-breaking is tracked separately from `score`, so short exact matches (`"react"`) outrank longer ones (`"react-router"`) without distorting weighted multi-key scores.
- Across keys: multiplicative weighted score `score ^ (normalizedWeight * fieldNorm ^ fieldNormWeight)`. Lower is better.

## Develop

Needs Rust and Node 18+.

```bash
npm install
npm run build
cargo test --release
npm test
npm run bench
```

## Architecture

- [src/matcher.rs](src/matcher.rs): Hyyrö bit-parallel OSA matcher (zero-branch ASCII byte fast path + Unicode path + >64-char DP fallback), sound character-bitmap prefilter, exact range tracing, diacritic folding, and extended search parser.
- [src/index.rs](src/index.rs): Flat contiguous arena index (`Vec<u8>` for ASCII fields, `Vec<char>` only for non-ASCII fields, no duplicate raw strings in Rust), CSR layout, precomputed field norms, Rayon parallelism, logical query engine, and 50-query golden ranking eval.
- [src/lib.rs](src/lib.rs): Thin N-API v3 binding layer with flat string/CSR constructors, async snapshot tasks, and batch search.
- [js/index.js](js/index.js), [js/index.mjs](js/index.mjs), [js/index.d.ts](js/index.d.ts): CJS + ESM wrapper and full TypeScript declarations.
