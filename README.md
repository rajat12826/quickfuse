# quickfuse

**Fast, mostly drop-in Fuse.js v7-compatible typo-tolerant fuzzy search for Node.js & browsers — powered by Rust (N-API v3 + WebAssembly).**

[![npm version](https://img.shields.io/npm/v/quickfuse.svg)](https://www.npmjs.com/package/quickfuse)
[![npm downloads](https://img.shields.io/npm/dw/quickfuse.svg)](https://www.npmjs.com/package/quickfuse)
[![CI](https://github.com/rajat12826/quickfuse/actions/workflows/release.yml/badge.svg)](https://github.com/rajat12826/quickfuse/actions/workflows/release.yml)
[![node](https://img.shields.io/node/v/quickfuse.svg)](https://www.npmjs.com/package/quickfuse)
[![license](https://img.shields.io/npm/l/quickfuse.svg)](LICENSE)

> **5×–185× faster search** on Linux x64 desktop Node.js, **faster structured-object indexing**, and **~20× lower V8 heap usage** than `fuse.js` v7 — with zero runtime dependencies and pre-built native binaries (no Rust toolchain required).

---

## Install

```bash
npm install quickfuse
```

Pre-built native binaries are shipped automatically for:
- **Linux**: `x64-gnu`, `x64-musl` (Alpine), `arm64-gnu`
- **macOS**: `arm64` (Apple Silicon), `x64` (Intel)
- **Windows**: `x64-msvc`

*(Zero Rust or C++ build tools needed. Includes TypeScript types, CJS, ESM, WebAssembly, and pure-JS browser fallback.)*

---

## Migrate from Fuse.js in 1 line

```diff
- import Fuse from 'fuse.js'
+ import Fuse from 'quickfuse'
```

or CommonJS:

```diff
- const Fuse = require('fuse.js')
+ const Fuse = require('quickfuse')
```

Your existing `keys`, weights, nested paths, `threshold` (default `0.6`), `useExtendedSearch`, `useTokenSearch`, logical queries (`$and` / `$or`), `includeMatches`, `createIndex` / `parseIndex` JSON dumps, `getFn`, `sortFn`, and `Fuse.match` keep working.

---

## Quick Start (Node.js)

```js
import Fuse from 'quickfuse' // or: const Fuse = require('quickfuse')

const books = [
  { title: 'The Great Gatsby', author: { name: 'F. Scott Fitzgerald' }, tags: ['classic'] },
  { title: 'Clean Code', author: { name: 'Robert Martin' }, tags: ['programming'] },
]

const fuse = new Fuse(books, {
  keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'],
  includeScore: true,
  includeMatches: true,
})

// Fuzzy typo & swap tolerant search ("raect" -> "react" counts as 1 edit)
fuse.search('gatsbi', { limit: 5 })

// Multi-word AND across keys
fuse.search('gatsby fitzgerald')

// Off-main-thread async search (libuv pool + lock-free Arc snapshot)
await fuse.searchAsync('clean code')

// Parallel batch search across multiple queries in one native call
fuse.searchBatch(['gatsby', 'martin', 'classic'], { limit: 5 })
```

## Browser & Edge Runtimes

### Full Rust Speed via WebAssembly (`quickfuse/wasm`)

Runs the exact same Rust engine (OSA Damerau-Levenshtein, extended search, BM25-IDF token search, logical queries, `>64`-char queries, and exact highlight ranges) in browsers, Web Workers, and edge runtimes.

`wasm-bindgen --target web` uses `WebAssembly.instantiateStreaming`, so browsers stream-compile and reuse compiled modules automatically when your server sends `Cache-Control: public, max-age=31536000, immutable` on content-hashed `.wasm` assets (bundlers like Vite hash the filename automatically).

```js
import Fuse, { init } from 'quickfuse/wasm'

const wasm = await init() // idempotent; returns { memory } for linear memory inspection

const fuse = new Fuse(books, {
  keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'],
  includeScore: true,
  includeMatches: true,
})

fuse.search('gatsbi', { limit: 5 })
fuse.dispose() // eager cleanup (wasm-bindgen also registers FinalizationRegistry)
```

> **WASM memory note:** `FinalizationRegistry` cleans up unreachable indices automatically on modern runtimes, but calling `fuse.dispose()` in React `useEffect` cleanups or index swaps avoids temporary spikes. WASM linear memory lives outside the V8 heap (`wasm.memory.buffer.byteLength`, **not** `process.memoryUsage().arrayBuffers`) and never shrinks below its high-water mark. In browsers, WASM runs single-threaded — move large indexes or heavy fuzzy queries into a Web Worker if you need to protect 16 ms frames.

### Synchronous Pure-JS Fallback (`js/browser.js`)

Importing bare `quickfuse` in a browser currently resolves to [js/browser.js](js/browser.js) (`exports["."].browser`) — a reduced zero-dependency pure-JS fallback covering core fuzzy/token/index APIs synchronously without `await init()`. It throws clear errors pointing to `quickfuse/wasm` when asked to run `useExtendedSearch`, logical queries (`$and`/`$or`/`$path`), or pre-built `QuickFuseIndex` instances. *(Planned for `v0.3.0`: switch `exports["."].browser` to WASM as a breaking change.)*

---

## Advanced Usage

### Extended Search
```js
const fuse = new Fuse(books, { keys: ['title', 'author.name'], useExtendedSearch: true })
fuse.search('^Clean')                    // prefix
fuse.search('Gatsby$')                   // suffix
fuse.search('="Clean Code"')             // exact match
fuse.search("'Pragmatic")                // exact include
fuse.search('Code !Gatsby')              // AND + NOT
fuse.search('="Clean Code" | Gatsby$')   // OR
```

### Logical Queries
```js
fuse.search({
  $and: [
    { tags: 'programming' },
    { $or: [{ title: 'clean' }, { $path: ['author', 'name'], $val: 'martin' }] },
  ],
})
```

### BM25-IDF Token Search
```js
const fuse = new Fuse(docs, {
  keys: ['title', 'body'],
  useTokenSearch: true,
  tokenMatch: 'all', // 'any' (default) or 'all'
  tokenize: (text) => text.split(/\s+/), // optional custom tokenizer
})
```

### Pre-Built & Existing Fuse.js Indexes
```js
// Build & serialize
const index = Fuse.createIndex(['title', 'author.name'], books)
const saved = JSON.stringify(index.serialize())

// Load either QuickFuse CSR JSON OR existing Fuse.js v7 { keys, records } JSON
const loaded = Fuse.parseIndex(JSON.parse(saved))
const fuse = new Fuse(books, { keys: ['title', 'author.name'] }, loaded)
```

---

## Feature Comparison

| Feature | Fuse.js v7 | quickfuse (Node) | quickfuse/wasm |
|---|:---:|:---:|:---:|
| Nested keys, array paths & weighted keys | Yes | Yes | Yes |
| Custom `getFn` (global & per-key) and `sortFn` | Yes | Yes | Yes |
| `threshold` (`0.6`), `distance`, `location`, `ignoreLocation` | Yes | Yes | Yes |
| `ignoreFieldNorm`, `fieldNormWeight` | Yes | Yes | Yes |
| `isCaseSensitive`, `ignoreDiacritics` | Yes | Yes | Yes |
| `minMatchCharLength`, `findAllMatches`, `shouldSort` | Yes | Yes | Yes |
| `includeScore`, `includeMatches` (UTF-16 / emoji safe) | Yes | Yes | Yes |
| Multi-word AND queries across keys | Partial | Yes | Yes |
| Extended search (`'`, `=`, `^`, `!^`, `$`, `!$`, `!`, `"phrase"`, `\|`) | Yes | Yes | Yes |
| Token search (`useTokenSearch`, `tokenize`, `tokenMatch`, BM25-IDF) | Yes | Yes | Yes |
| Logical queries (`$and`, `$or`, `$path`, `$val`, raw strings) | Yes | Yes | Yes |
| `Fuse.match`, `version`, `config`, `parseQuery`, `use` | Yes | Yes | Yes |
| `createIndex` / `parseIndex` (QuickFuse CSR **&** Fuse.js JSON) | Yes | Yes | Yes |
| `add`, `remove(predicate)`, `removeAt`, `setCollection` | Yes | Yes | Yes |
| Damerau-Levenshtein transpositions (swap = 1 edit) | No | **Yes** | **Yes** |
| Unlimited query length (fast `u64` `<= 64`, exact DP `> 64`) | Slow | **Yes** | **Yes** |
| Lock-free `searchAsync` (libuv + `Arc` snapshot) | No | **Yes** | Yes |
| Parallel `searchBatch` / `searchBatchAsync` | No | **Yes** | Yes |
| Multi-core search via Rayon | No | **Yes** | Single-threaded |

---

## Benchmarks

Apples-to-apples against `fuse.js` v7 (`threshold: 0.4`, `limit: 10`) on **Linux x64 desktop Node.js 22.21** (release build). Reproduce with `npm run bench`. For separate WASM `compile` / `instantiate` / build / search / peak linear-memory numbers on Node, run `npm run bench:wasm` (after building `wasm/`).

### Flat strings (fuzzy typo `"servr"`)

| Items | quickfuse search | fuse.js search | Speedup | quickfuse build | fuse.js build |
|---:|---:|---:|---:|---:|---:|
| 1k | 0.12 ms | 1.06 ms | **9.1×** | **0.13 ms** | 0.59 ms |
| 10k | 0.34 ms | 9.56 ms | **28.4×** | 1.22 ms | 0.84 ms |
| 100k | 2.13 ms | 99.54 ms | **46.7×** | 14.72 ms | 8.28 ms |

### Structured objects (`title` weight 2, `author.name`, `tags`)

| Items | Fuzzy `"servr"` | Multi-word `"react router"` | Build |
|---:|---|---|---|
| 1k | 0.26 ms vs 3.49 ms (**13.4×**) | 0.29 ms vs 9.54 ms (**32.4×**) | 1.16 ms vs 1.09 ms |
| 10k | 0.89 ms vs 31.67 ms (**35.5×**) | 0.51 ms vs 86.70 ms (**168.6×**) | **7.20 ms** vs 8.97 ms |
| 50k | 3.19 ms vs 188.26 ms (**58.9×**) | 2.48 ms vs 460.32 ms (**185.8×**) | **36.45 ms** vs 47.43 ms |

### Memory (100k structured objects, post-GC)

| Library | Total RSS Delta | V8 Heap Delta |
|---|---:|---:|
| **quickfuse** | **+50.1 MB** | **+3.2 MB** |
| fuse.js | +67.3 MB | +64.9 MB |

### Extended search & batch (10k items)

| Workload | quickfuse | fuse.js | Speedup |
|---|---:|---:|---:|
| Extended `"^react !cache"` | 0.33 ms | 1.66 ms | **5.0×** |
| Batch (8 queries) | 2.90 ms | 91.46 ms | **31.6×** |

### Mobile Browser WASM (`quickfuse/wasm` vs `fuse.js@7.5.0`)

Measured on **Google Pixel 7a** (Android 17, Chrome 159, single-threaded WASM, `251.6 KB` raw served with gzip + `Cache-Control: public, max-age=31536000, immutable` over local Wi-Fi; median of 3 builds / 5 searches). *Budget/older phones will be slower; for 50k+ items, run `quickfuse/wasm` inside a Web Worker.*

| Visit | `fetch` | `compile` | `instantiate` | Total | Init WASM mem |
|---|---:|---:|---:|---:|---:|
| Cold | 68.5 ms | 8.2 ms | 2.5 ms | 79.2 ms | 1.06 MB |
| Warm (cached) | **9.3 ms** | **5.2 ms** | **1.7 ms** | **16.2 ms** | 1.06 MB |

| Items | Peak WASM mem | Build (cold / warm) | Fuzzy `"servr"` search (cold / warm) |
|---:|---:|---|---|
| 1k | 1.31 MB | 3.1 vs 4.0 ms (1.3×) / 6.4 vs 6.5 ms (1.0×) | **1.20 vs 5.00 ms (4.2×)** / **1.90 vs 6.10 ms (3.2×)** |
| 10k | 2.88 MB | **9.0 vs 12.4 ms (1.4×)** / 12.7 vs 14.0 ms (1.1×) | **4.00 vs 30.30 ms (7.6×)** / **5.10 vs 30.20 ms (5.9×)** |
| 50k | 11.38 MB | **40.2 vs 61.5 ms (1.5×)** / 55.5 vs 64.3 ms (1.2×) | **19.40 vs 148.80 ms (7.7×)** / **19.60 vs 152.10 ms (7.8×)** |

---

## Scoring

- **Transposition = 1 edit** (Hyyrö bit-parallel OSA Damerau-Levenshtein): `"raect"` vs `"react"` is 1 edit (`1/5 = 0.2`).
- Per field: `score = errors / queryLength + |start - location| / distance` (location term omitted with `ignoreLocation`), kept when `score <= threshold`.
- Field-length tie-breaking is tracked separately from `score`, so short exact matches (`"react"`) outrank longer ones (`"react-router"`) without distorting weighted multi-key scores.
- Across keys: multiplicative weighted score `score ^ (normalizedWeight * coverage * fieldNorm ^ fieldNormWeight)`. Lower is better.

## Compatibility Notes

- **Intentional difference — cross-key multi-word AND:** `"great fitzgerald"` matches `{ title: 'The Great Gatsby', author: { name: 'F. Scott Fitzgerald' } }` across both keys (`['author.name', 'title']`). At `threshold: 0.2`, `quickfuse` returns 1 hit while `fuse.js@7.5.0` returns 0 hits (and at `0.4` `fuse.js` only matches `author.name` fuzzily).
- **Unicode & diacritics:** All text is normalized to NFC before matching (fixes macOS NFD filenames/paste, with highlights remapped back to original UTF-16 slices). `ignoreDiacritics: true` uses the diacritic-folding table adapted from `fuse.js` v7.5.0 (Apache-2.0 License), covering Vietnamese (`Nguyễn`), Greek (`Αθήνα`), `Ł`, `ß`, and combining marks.
- **Public servers & query length:** Queries `<= 64` chars use the fast `u64` bit-parallel matcher; queries `> 64` chars fall back to exact OSA dynamic programming. Cap maximum query length on public-facing endpoints to prevent CPU spikes.
- **Scores:** Raw floating-point `score` values differ slightly from Fuse.js's Bitap algorithm (because swaps count as 1 edit and coverage weighting improves ranking). Differential tests verify exact top-1 on exact queries and ≥4/5 top-5 membership overlap on typos against `fuse.js@7.5.0`.
- **Frozen config & internals:** `Fuse.config` is frozen (read-only) to avoid cross-instance mutation, and private underscore properties (`_myIndex`, `_docs`, `_keyStore`) are not exposed.
- **Thread & mutation safety:** Concurrent `searchAsync` + `add` / `remove` / `removeAt` are safe via `Mutex<Arc<IndexData>>` snapshots. Dead arena bytes are automatically compacted when unreferenced fields exceed live fields.
- **Browser bare import:** `exports["."].browser` currently points to `js/browser.js` (throws clear errors for `useExtendedSearch`, logical queries, and pre-built `QuickFuseIndex`); import `quickfuse/wasm` for full Rust parity.

---

## Architecture

- [src/matcher.rs](src/matcher.rs): Hyyrö bit-parallel OSA matcher (zero-branch ASCII byte fast path, Unicode char path, `>64`-char exact DP fallback), sound character-bitmap prefilter, exact range tracing, diacritic folding, and extended search parser.
- [src/index.rs](src/index.rs): Flat contiguous byte/char arenas (no duplicate raw strings in Rust), CSR layout, `\0`-joined single-string constructors, precomputed field norms, optional Rayon parallelism, logical query engine, and 50-query golden ranking eval.
- [src/token.rs](src/token.rs): Inverted index, Unicode word tokenizer, and Fuse.js-compatible BM25-IDF scoring.
- [src/lib.rs](src/lib.rs): Thin N-API v3 binding layer with lock-free async snapshots and batch search.
- [src/wasm.rs](src/wasm.rs): Zero-`serde` `wasm-bindgen` binding layer for browsers and edge runtimes.
- [js/index.js](js/index.js), [js/index.mjs](js/index.mjs), [js/index.d.ts](js/index.d.ts): Node.js CJS + ESM wrapper and strict TypeScript definitions.
- [js/wasm.mjs](js/wasm.mjs), [js/wasm.d.ts](js/wasm.d.ts): Browser / edge WebAssembly entrypoint.
- [js/browser.js](js/browser.js): Zero-dependency synchronous pure-JS browser fallback.

## Develop & Test

Requires Rust and Node.js 18+.

```bash
npm install
npm run build
cargo test --release   # 13 Rust unit tests incl. 30k OSA brute-force + 50-query golden eval
npm test               # 17 Node.js integration tests (+ WASM parity test when built)
npm run bench          # side-by-side benchmark vs fuse.js v7
```

## Contributing & Issues

Found a bug or ranking edge case? Open an issue at https://github.com/rajat12826/quickfuse/issues — pull requests are welcome!

## License

[MIT](LICENSE)

Diacritic folding table (`NON_DECOMPOSABLE_MAP` and combining-mark regex) adapted from [`fuse.js` v7.5.0](https://github.com/krisk/Fuse) under the Apache-2.0 License.
