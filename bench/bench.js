'use strict'
const Ours = require('..')
const FusePkg = require('fuse.js')
const Theirs = FusePkg.default ?? FusePkg

const words = [
  'react', 'server', 'cache', 'queue', 'router', 'search', 'index', 'stream', 'client', 'token',
  'gatsby', 'clean', 'code', 'martin', 'compiler', 'runtime', 'worker', 'bundle', 'schema', 'query',
]
let seed = 1
const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n
const time = (fn, runs) => {
  fn() // warm up
  const t = process.hrtime.bigint()
  for (let i = 0; i < runs; i++) fn()
  return Number(process.hrtime.bigint() - t) / 1e6 / runs
}
const fmt = (ms) => `${ms.toFixed(2)}ms`
const ratio = (fuseMs, oursMs) => `${(fuseMs / Math.max(oursMs, 0.0001)).toFixed(1)}x`

console.log('=== Flat Strings (fuzzy typo: "servr", limit: 10) ===')
for (const n of [1_000, 10_000, 100_000]) {
  const data = Array.from({ length: n }, (_, i) => `${words[rnd(20)]}-${words[rnd(20)]}-${i}`)
  const a = new Ours(data, { threshold: 0.4 })
  const b = new Theirs(data, { threshold: 0.4 })
  const runs = n > 10_000 ? 10 : 50
  const oBuild = time(() => new Ours(data, { threshold: 0.4 }), 5)
  const fBuild = time(() => new Theirs(data, { threshold: 0.4 }), 5)
  const oSearch = time(() => a.search('servr', { limit: 10 }), runs)
  const fSearch = time(() => b.search('servr', { limit: 10 }), runs)
  console.log(
    `n=${String(n).padEnd(6)} | build: ours ${fmt(oBuild)} fuse ${fmt(fBuild)} (${ratio(fBuild, oBuild)}) | ` +
    `search: ours ${fmt(oSearch)} fuse ${fmt(fSearch)} (${ratio(fSearch, oSearch)})`,
  )
}

console.log('\n=== Structured Objects (keys: title, author.name, tags; multi-word & fuzzy) ===')
for (const n of [1_000, 10_000, 50_000]) {
  const docs = Array.from({ length: n }, (_, i) => ({
    title: `${words[rnd(20)]} ${words[rnd(20)]} ${i}`,
    author: { name: `${words[rnd(20)]} ${words[rnd(20)]}` },
    tags: [words[rnd(20)], words[rnd(20)]],
  }))
  const opts = {
    keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'],
    threshold: 0.4,
  }
  const a = new Ours(docs, opts)
  const b = new Theirs(docs, opts)
  const runs = n > 10_000 ? 5 : 20
  const oBuild = time(() => new Ours(docs, opts), 3)
  const fBuild = time(() => new Theirs(docs, opts), 3)
  const oFuzzy = time(() => a.search('servr', { limit: 10 }), runs)
  const fFuzzy = time(() => b.search('servr', { limit: 10 }), runs)
  const oMulti = time(() => a.search('react router', { limit: 10 }), runs)
  const fMulti = time(() => b.search('react router', { limit: 10 }), runs)
  console.log(
    `n=${String(n).padEnd(6)} | build: ours ${fmt(oBuild)} fuse ${fmt(fBuild)} (${ratio(fBuild, oBuild)}) | ` +
    `fuzzy: ${fmt(oFuzzy)} vs ${fmt(fFuzzy)} (${ratio(fFuzzy, oFuzzy)}) | ` +
    `multi: ${fmt(oMulti)} vs ${fmt(fMulti)} (${ratio(fMulti, oMulti)})`,
  )
}

console.log('\n=== Extended Search & Batch (n=10,000) ===')
{
  const data = Array.from({ length: 10_000 }, (_, i) => `${words[rnd(20)]}-${words[rnd(20)]}-${i}`)
  const a = new Ours(data, { useExtendedSearch: true })
  const b = new Theirs(data, { useExtendedSearch: true, threshold: 0.4 })
  const oExt = time(() => a.search('^react !cache', { limit: 10 }), 30)
  const fExt = time(() => b.search('^react !cache', { limit: 10 }), 30)
  console.log(`ext "^react !cache": ours ${fmt(oExt)} fuse ${fmt(fExt)} (${ratio(fExt, oExt)})`)

  const queries = ['servr', 'raect', 'gatbsy', 'cach', 'roter', 'tokn', 'quey', 'schma']
  const a2 = new Ours(data)
  const b2 = new Theirs(data, { threshold: 0.4 })
  const oBatch = time(() => a2.searchBatch(queries, { limit: 10 }), 10)
  const fSeq = time(() => queries.map((q) => b2.search(q, { limit: 10 })), 10)
  console.log(`batch (8 queries):   ours ${fmt(oBatch)} fuse ${fmt(fSeq)} (${ratio(fSeq, oBatch)})`)
}
