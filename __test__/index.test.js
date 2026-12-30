'use strict'
const test = require('node:test')
const assert = require('node:assert')
const Fuse = require('..')

const books = [
  { title: 'The Great Gatsby', author: { name: 'F. Scott Fitzgerald' }, tags: ['classic', 'fiction'] },
  { title: 'Clean Code', author: { name: 'Robert Martin' }, tags: ['programming', 'software'] },
  { title: 'The Pragmatic Programmer', author: { name: 'Andrew Hunt' }, tags: ['programming', 'craft'] },
  { title: 'Old Man and the Sea', author: { name: 'Ernest Hemingway' }, tags: ['classic', 'sea'] },
  { title: 'Café Society', author: { name: 'José Álvarez' }, tags: ['history'] },
]

test('Damerau-Levenshtein transposition counts as 1 edit', () => {
  // 'raect' vs 'react' = 1 swap = 1/5 = 0.2
  assert.equal(new Fuse(['react'], { threshold: 0.2 }).search('raect').length, 1)
  assert.equal(new Fuse(['react'], { threshold: 0.15 }).search('raect').length, 0)
  assert.equal(new Fuse(['react', 'vue']).search('reakt')[0].item, 'react')
})

test('exact and shorter ranks first without distorting scores', () => {
  const f = new Fuse(['react-router', 'react'], { includeScore: true })
  const res = f.search('react')
  assert.equal(res[0].item, 'react')
  assert.equal(res[1].item, 'react-router')
  assert.ok(res[0].score <= res[1].score)
})

test('nested keys, array keys, weights, and arrays of strings', () => {
  const f = new Fuse(books, {
    keys: [
      { name: 'title', weight: 2 },
      ['author', 'name'],
      { name: 'tags', weight: 0.5 },
    ],
    includeScore: true,
  })
  assert.equal(f.search('martin')[0].refIndex, 1)
  assert.equal(f.search('classic')[0].item.tags.includes('classic'), true)
})

test('multi-word AND query matches across keys', () => {
  const f = new Fuse(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.4 })
  const res = f.search('gatsby fitzgerald')
  assert.equal(res.length, 1)
  assert.equal(res[0].refIndex, 0)
})

test('extended search operators match Fuse.js semantics', () => {
  const f = new Fuse(books, {
    keys: ['title', 'author.name', 'tags'],
    useExtendedSearch: true,
  })
  assert.equal(f.search('="Clean Code"').length, 1)
  assert.equal(f.search('^Old')[0].refIndex, 3)
  assert.equal(f.search('Sea$')[0].refIndex, 3)
  assert.equal(f.search('!^The classic')[0].refIndex, 3)
  assert.equal(f.search('programming !Hunt')[0].refIndex, 1)
  assert.equal(f.search('="Clean Code" | Sea$').length, 2)
  assert.equal(f.search('"Great Gatsby"')[0].refIndex, 0)
  assert.equal(f.search("'Pragmatic")[0].refIndex, 2)
})

test('logical queries ($and, $or, $path, $val, key shorthand)', () => {
  const f = new Fuse(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.4 })
  const res = f.search({
    $and: [
      { tags: 'programming' },
      {
        $or: [
          { title: 'clean' },
          { $path: ['author', 'name'], $val: 'hunt' },
        ],
      },
    ],
  })
  assert.equal(res.length, 2)
})

test('highlight offsets survive emoji and return multiple ranges', () => {
  const [hit] = new Fuse(['🚀 Rocket League'], { includeMatches: true }).search('rocket')
  const [[a, b]] = hit.matches[0].indices
  assert.equal(hit.matches[0].value.slice(a, b + 1), 'Rocket')

  const [fuzzyHit] = new Fuse(['javascript'], { includeMatches: true, threshold: 0.4 }).search('javscrpt')
  assert.ok(fuzzyHit.matches[0].indices.length >= 1)

  const [allHit] = new Fuse(['foo bar foo baz foo'], {
    includeMatches: true,
    findAllMatches: true,
  }).search('foo')
  assert.equal(allHit.matches[0].indices.length, 3)
})

test('minMatchCharLength filters short match spans', () => {
  const [hit] = new Fuse(['abcdefgh'], {
    includeMatches: true,
    minMatchCharLength: 3,
    threshold: 0.5,
  }).search('abXefgh')
  for (const [a, b] of hit.matches[0].indices) {
    assert.ok(b - a + 1 >= 3)
  }
})

test('case sensitivity and diacritic folding', () => {
  assert.equal(new Fuse(['React'], { isCaseSensitive: true, threshold: 0 }).search('react').length, 0)
  assert.equal(new Fuse(['React'], { isCaseSensitive: true, threshold: 0 }).search('React').length, 1)
  const f = new Fuse(books, { keys: ['title', 'author.name'], ignoreDiacritics: true })
  assert.equal(f.search('cafe')[0].refIndex, 4)
  assert.equal(f.search('jose alvarez')[0].refIndex, 4)
})

test('custom getFn, sortFn, shouldSort, and fieldNorm', () => {
  const items = [{ meta: { label: 'short' } }, { meta: { label: 'a very long description with short in it' } }]
  const f = new Fuse(items, {
    keys: [{ name: 'label', getFn: (o) => o.meta.label }],
    ignoreLocation: true,
    includeScore: true,
  })
  assert.equal(f.search('short')[0].refIndex, 0)

  const unsorted = new Fuse(['zebra', 'apple', 'apricot'], { shouldSort: false, threshold: 0.2 })
  const uRes = unsorted.search('ap')
  assert.equal(uRes[0].refIndex, 1)
  assert.equal(uRes[1].refIndex, 2)

  const rev = new Fuse(['a', 'aa'], {
    includeScore: true,
    sortFn: (a, b) => b.refIndex - a.refIndex,
  })
  assert.equal(rev.search('a')[0].refIndex, 1)
})

test('createIndex, serialize, parseIndex, setCollection', () => {
  const idx = Fuse.createIndex(['title', 'author.name'], books)
  const roundTripped = Fuse.parseIndex(JSON.parse(JSON.stringify(idx.serialize())))
  const f = new Fuse(books, { keys: ['title', 'author.name'] }, roundTripped)
  assert.equal(f.search('gatsby')[0].refIndex, 0)

  f.setCollection(['delta', 'echo'])
  assert.equal(f.size, 2)
})

test('add, remove(predicate), removeAt, async, batch, limits, >64 char queries', async () => {
  const f = new Fuse(['apple'])
  f.add('banana')
  f.add('bandana')
  assert.equal(f.size, 3)
  assert.equal((await f.searchAsync('banana'))[0].item, 'banana')

  const batch = f.searchBatch(['apple', 'banana'])
  assert.equal(batch[0][0].item, 'apple')
  assert.equal(batch[1][0].item, 'banana')

  const batchAsync = await f.searchBatchAsync(['apple', 'bandana'])
  assert.equal(batchAsync[0][0].item, 'apple')
  assert.equal(batchAsync[1][0].item, 'bandana')

  const removed = f.remove((d) => d.startsWith('ban'))
  assert.deepEqual(removed, ['banana', 'bandana'])
  assert.equal(f.size, 1)

  f.add('cherry')
  assert.equal(f.removeAt(1), 'cherry')
  assert.equal(f.search('apple', { limit: 0 }).length, 0)
  assert.equal(f.search('').length, 0)

  // >64 char query now works cleanly without throwing
  const longText = 'abcdefghijklmnopqrstuvwxyz'.repeat(4)
  const lf = new Fuse([longText, 'unrelated'])
  const longRes = lf.search(longText.slice(0, 75))
  assert.equal(longRes[0].item, longText)
})

test('zero weights do not produce NaN', () => {
  const f = new Fuse(books, {
    keys: [
      { name: 'title', weight: 0 },
      { name: 'author.name', weight: 0 },
    ],
    includeScore: true,
  })
  const res = f.search('gatsby')
  assert.equal(res.length, 1)
  assert.ok(Number.isFinite(res[0].score))
})

test('concurrent searchAsync with add and removeAt never throws borrow error', async () => {
  const data = Array.from({ length: 20000 }, (_, i) => 'item-' + i)
  const f = new Fuse(data, { includeMatches: true })
  const p = Promise.all([
    f.searchAsync('item-1234', { limit: 5 }),
    f.searchAsync('item-9999', { limit: 5 }),
  ])
  f.add('brand-new')
  f.removeAt(0)
  const [a, b] = await p
  assert.equal(a[0].item, 'item-1234')
  assert.equal(a[0].refIndex, 1234)
  assert.equal(b[0].item, 'item-9999')
  assert.equal(b[0].refIndex, 9999)
  assert.equal(f.search('brand-new')[0].item, 'brand-new')
})

test('useTokenSearch with TF-IDF, tokenMatch any/all, highlights, and custom tokenize', async () => {
  const docs = [
    { title: 'rust systems programming', tags: ['low-level'] },
    { title: 'javascript web programming', tags: ['browser'] },
    { title: 'rust web server tokio', tags: ['backend', 'async'] },
  ]
  const anyFuse = new Fuse(docs, {
    keys: ['title', 'tags'],
    useTokenSearch: true,
    tokenMatch: 'any',
    threshold: 0,
    includeScore: true,
    includeMatches: true,
  })
  const anyRes = anyFuse.search('rust web')
  assert.equal(anyRes.length, 3)
  assert.equal(anyRes[0].refIndex, 2)
  assert.ok(anyRes[0].matches.length >= 1)

  const allFuse = new Fuse(docs, {
    keys: ['title', 'tags'],
    useTokenSearch: true,
    tokenMatch: 'all',
    threshold: 0,
  })
  const allRes = allFuse.search('rust web')
  assert.equal(allRes.length, 1)
  assert.equal(allRes[0].refIndex, 2)

  // Fuzzy token search parity with Fuse.js v7 (default threshold 0.6)
  const Fz = require('fuse.js')
  const pDocs = [
    { title: 'rust systems programming' },
    { title: 'javascript web programming' },
    { title: 'rust web server' },
  ]
  const qfTok = new Fuse(pDocs, { keys: ['title'], useTokenSearch: true, tokenMatch: 'all' })
  const fzTok = new Fz(pDocs, { keys: ['title'], useTokenSearch: true, tokenMatch: 'all' })
  assert.deepEqual(
    qfTok.search('rust web').map((r) => r.refIndex).sort(),
    fzTok.search('rust web').map((r) => r.refIndex).sort(),
  )

  // Async token search + mutation
  const asyncRes = await allFuse.searchAsync('rust tokio')
  assert.equal(asyncRes.length, 1)
  assert.equal(asyncRes[0].refIndex, 2)
  allFuse.add({ title: 'rust web assembly', tags: ['wasm'] })
  assert.equal(allFuse.search('rust web').length, 2)
  allFuse.remove((d) => d.title.includes('assembly'))
  assert.equal(allFuse.search('rust web').length, 1)

  // Custom RegExp and Function tokenizers
  const reFuse = new Fuse(['foo_bar-baz', 'qux_quux'], {
    useTokenSearch: true,
    tokenize: /[a-z]+/g,
  })
  assert.equal(reFuse.search('bar')[0].item, 'foo_bar-baz')

  const fnFuse = new Fuse(['alpha:beta', 'gamma:delta'], {
    useTokenSearch: true,
    tokenize: (s) => s.split(':'),
  })
  assert.equal(fnFuse.search('beta')[0].item, 'alpha:beta')
})

test('static Fuse.match, version, config, parseQuery, use, and string leaves in logical queries', async () => {
  assert.equal(typeof Fuse.version, 'string')
  assert.equal(typeof Fuse.config, 'object')
  assert.doesNotThrow(() => Fuse.use({}))
  assert.equal(Fuse.parseQuery('react').pattern, 'react')

  const m = Fuse.match('raect', 'react')
  assert.equal(m.isMatch, true)
  assert.ok(m.score <= 0.25)
  assert.ok(m.indices.length >= 1)
  assert.equal(Fuse.match('zzzzz', 'react').isMatch, false)

  const f = new Fuse(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.4 })
  assert.equal(typeof f.options, 'object')
  const res = f.search({ $and: ['gatsby', { 'author.name': 'fitzgerald' }] })
  assert.equal(res.length, 1)
  assert.equal(res[0].refIndex, 0)

  const asyncRes = await f.searchAsync({ $or: ['clean code', 'gatsby'] })
  assert.equal(asyncRes.length, 2)

  // Default threshold matches Fuse.js v7 (0.6)
  assert.equal(Fuse.config.threshold, 0.6)
  // Fuse.match throws on useTokenSearch just like Fuse.js v7
  assert.throws(() => Fuse.match('a', 'b', { useTokenSearch: true }), /useTokenSearch/)
})

test('parses official Fuse.js v7 serialized JSON index, handles NUL bytes, and browser fallback works', () => {
  const Fz = require('fuse.js')
  const fzIdx = Fz.createIndex(['title', 'author.name', 'tags'], books)
  const parsed = Fuse.parseIndex(JSON.parse(JSON.stringify(fzIdx.toJSON())))
  const qf = new Fuse(books, { keys: ['title', 'author.name', 'tags'] }, parsed)
  assert.equal(qf.search('gatsby')[0].refIndex, 0)
  assert.equal(qf.search('martin')[0].refIndex, 1)

  // Strings containing embedded NUL bytes fall back cleanly from join('\0')
  const withNul = new Fuse(['alpha\0one', 'beta\0two'])
  assert.equal(withNul.size, 2)
  assert.equal(withNul.search('beta')[0].refIndex, 1)

  // Pure-JS browser fallback works with zero native bindings
  const BrowserFuse = require('../js/browser.js')
  const bf = new BrowserFuse(['react', 'vue'])
  assert.equal(bf.search('raect')[0].item, 'react')
  assert.equal(BrowserFuse.config.threshold, 0.6)
})

test('browser.js throws clear errors for unsupported features and handles normLimit + diacritics', () => {
  const BrowserFuse = require('../js/browser.js')
  assert.throws(() => new BrowserFuse(['a'], { useExtendedSearch: true }), /quickfuse\/wasm/)
  assert.throws(() => new BrowserFuse(books, { keys: ['title'] }, BrowserFuse.createIndex(['title'], books)), /quickfuse\/wasm/)
  const bf = new BrowserFuse(books, { keys: ['title'] })
  assert.throws(() => bf.search({ title: 'gatsby' }), /quickfuse\/wasm/)
  assert.throws(() => bf.setCollection(books, BrowserFuse.createIndex(['title'], books)), /quickfuse\/wasm/)

  const list = ['apple', 'apricot', 'app', 'application']
  const bl = new BrowserFuse(list)
  assert.equal(bl.search('ap', { limit: NaN }).length, 4)
  assert.equal(bl.search('ap', { limit: Infinity }).length, 4)
  assert.equal(bl.search('ap', { limit: -1 }).length, 4)
  assert.equal(bl.search('ap', { limit: 0 }).length, 0)
  assert.equal(bl.search('ap', { limit: 0.2 }).length, 1)

  const bdiac = new BrowserFuse(['Nguyễn', 'Αθήνα', 'Łódź', 'Straße'], {
    ignoreDiacritics: true,
    includeMatches: true,
  })
  assert.equal(bdiac.search('nguyen')[0].item, 'Nguyễn')
  assert.equal(bdiac.search('αθηνα')[0].item, 'Αθήνα')
  assert.equal(bdiac.search('lodz')[0].item, 'Łódź')
  const [sz] = bdiac.search('strasse')
  assert.equal(sz.item, 'Straße')
  assert.equal(sz.matches[0].value.slice(sz.matches[0].indices[0][0], sz.matches[0].indices[0][1] + 1), 'Straße')
})

test('normLimit and sortFn + shouldSort:false respect Fuse.js v7.5.0 semantics', () => {
  const list = ['alpha', 'alphabet', 'alpine', 'alps']
  const f = new Fuse(list, { threshold: 0.4 })
  assert.equal(f.search('alp', { limit: NaN }).length, 4)
  assert.equal(f.search('alp', { limit: Infinity }).length, 4)
  assert.equal(f.search('alp', { limit: -1 }).length, 4)
  assert.equal(f.search('alp', { limit: 0 }).length, 0)
  assert.equal(f.search('alp', { limit: 0.2 }).length, 1)

  // sortFn must be ignored when shouldSort is false, AND limit must still apply
  const fs = new Fuse(list, {
    shouldSort: false,
    threshold: 0.4,
    sortFn: (a, b) => b.refIndex - a.refIndex,
  })
  const res = fs.search('alp', { limit: 1 })
  assert.equal(res.length, 1)
  assert.equal(res[0].refIndex, 0)
})

test('custom tokenizer add() matches bulk build scores and searchBatch respects tokenize', async () => {
  const tok = (s) => s.split(/[_-]+/).filter(Boolean)
  const docs = ['foo_bar-baz', 'qux_bar', 'alpha-beta']
  const opts = { useTokenSearch: true, tokenize: tok, includeScore: true, threshold: 0 }

  const bulk = new Fuse(docs, opts)
  const inc = new Fuse([], opts)
  for (const d of docs) inc.add(d)

  const bRes = bulk.search('bar')
  const iRes = inc.search('bar')
  assert.deepEqual(iRes.map((r) => r.refIndex), bRes.map((r) => r.refIndex))
  for (let i = 0; i < bRes.length; i++) {
    assert.ok(Math.abs(iRes[i].score - bRes[i].score) < 1e-12, `score drift at ${i}: ${iRes[i].score} vs ${bRes[i].score}`)
  }

  // searchBatch and searchBatchAsync must use custom tokenizer
  const batch = bulk.searchBatch(['bar', 'beta'])
  assert.equal(batch[0].length, 2)
  assert.equal(batch[1][0].item, 'alpha-beta')
  const batchAsync = await bulk.searchBatchAsync(['bar', 'beta'])
  assert.equal(batchAsync[0].length, 2)
  assert.equal(batchAsync[1][0].item, 'alpha-beta')
})

test('NFC normalization, full diacritic folding, highlight remapping, and Hindi virama tokenization', () => {
  const items = ['Nguyễn', 'Αθήνα', 'Łódź', 'Straße', 'cafe\u0301']
  const f = new Fuse(items, { ignoreDiacritics: true, includeMatches: true, threshold: 0.2 })
  assert.equal(f.search('nguyen')[0].item, 'Nguyễn')
  assert.equal(f.search('αθηνα')[0].item, 'Αθήνα')
  assert.equal(f.search('lodz')[0].item, 'Łódź')
  const [strHit] = f.search('strasse')
  assert.equal(strHit.item, 'Straße')
  const [sa, sb] = strHit.matches[0].indices[0]
  assert.equal(strHit.matches[0].value.slice(sa, sb + 1), 'Straße')

  // NFD <-> NFC with ignoreDiacritics: true
  const [nfdHit] = f.search('caf\u00e9')
  assert.equal(nfdHit.item, 'cafe\u0301')
  const [na, nb] = nfdHit.matches[0].indices[0]
  assert.equal(nfdHit.matches[0].value.slice(na, nb + 1), 'cafe\u0301')

  // NFD <-> NFC with ignoreDiacritics: false (macOS filenames regression test)
  const fNfc = new Fuse(['cafe\u0301', 'caf\u00e9'], { ignoreDiacritics: false, includeMatches: true, threshold: 0.0 })
  const nfcHits = fNfc.search('caf\u00e9')
  assert.equal(nfcHits.length, 2)
  for (const h of nfcHits) {
    const [a, b] = h.matches[0].indices[0]
    assert.equal(h.matches[0].value.slice(a, b + 1).normalize('NFC'), 'café')
  }

  // Static Fuse.match remaps NFD/diacritic highlights cleanly
  const m = Fuse.match('strasse', 'Straße', { ignoreDiacritics: true })
  assert.equal(m.isMatch, true)
  assert.equal('Straße'.slice(m.indices[0][0], m.indices[0][1] + 1), 'Straße')

  // Hindi virama / combining marks stay inside a single token in default Rust tokenizer
  const hi = new Fuse(['नमस्ते भारत', 'प्रोग्रामिंग विश्वविद्यालय'], {
    useTokenSearch: true,
    threshold: 0,
  })
  assert.equal(hi.search('नमस्ते').length, 1)
  assert.equal(hi.search('विश्वविद्यालय').length, 1)
  assert.equal(hi.search('प्रोग्रामिंग').length, 1)
})

test('QuickFuseIndex validation rejects corrupt or mismatched indexes', () => {
  const idx = Fuse.createIndex(['title', 'author.name'], books)
  assert.throws(() => new Fuse(books.slice(0, 2), { keys: ['title', 'author.name'] }, idx), RangeError)
  assert.throws(() => new Fuse(books, { keys: ['title'] }, idx), RangeError)
  const f = new Fuse(books, { keys: ['title', 'author.name'] })
  assert.throws(() => f.setCollection(books.slice(0, 1), idx), RangeError)

  assert.throws(
    () => Fuse.parseIndex({ keys: [{ name: 'title', weight: 1 }], numKeys: 1, counts: [2, 1], values: ['only-one'] }),
    TypeError,
  )
  assert.throws(
    () => Fuse.parseIndex({ keys: [{ name: 'title', weight: 1 }], numKeys: 2, counts: [1, 1, 1], values: ['a', 'b', 'c'] }),
    TypeError,
  )
})

test('add/remove churn compacts arenas and concurrent async stress test stays safe', async () => {
  const f = new Fuse(Array.from({ length: 2000 }, (_, i) => `item-${i}`))
  f.remove(() => true)
  assert.equal(f.size, 0)
  f.add('fresh-entry')
  assert.equal(f.search('fresh-entry')[0].item, 'fresh-entry')

  const big = Array.from({ length: 10000 }, (_, i) => `record-${i}`)
  const sf = new Fuse(big, { includeMatches: true })
  const tasks = [
    sf.searchAsync('record-5000', { limit: 5 }),
    sf.searchBatchAsync(['record-100', 'record-2000', 'record-9999'], { limit: 3 }),
    sf.searchAsync('record-42', { limit: 5 }),
  ]
  for (let i = 0; i < 50; i++) sf.add(`added-${i}`)
  sf.removeAt(0)
  sf.remove((s) => s === 'record-10')
  const [r1, batch, r2] = await Promise.all(tasks)
  assert.equal(r1[0].item, 'record-5000')
  assert.equal(batch[2][0].item, 'record-9999')
  assert.equal(r2[0].item, 'record-42')
  assert.equal(sf.search('added-49')[0].item, 'added-49')
})

test('differential top-5 parity vs fuse.js v7.5.0 and documented cross-key AND difference', () => {
  const Fz = require('fuse.js')
  const fixture = [
    'javascript', 'typescript', 'java', 'coffeescript', 'livescript',
    'actionscript', 'ecmascript', 'react', 'react-router', 'react-dom',
    'preact', 'react-native', 'reactivity', 'vue', 'vuex', 'vuetify',
    'svelte', 'sveltekit', 'angular', 'angularjs', 'angular-cli', 'angular-router', 'angular-forms',
    'express', 'fastify', 'postgres', 'postgresql', 'postgrest', 'postman', 'postcss', 'sqlite',
  ]
  const opts = { threshold: 0.6, ignoreLocation: true }
  const qf = new Fuse(fixture, opts)
  const fz = new Fz(fixture, opts)

  // Exact queries: exact top-1 match
  for (const q of ['react', 'vue', 'svelte', 'angular', 'typescript', 'postgres']) {
    assert.equal(qf.search(q, { limit: 1 })[0].item, fz.search(q, { limit: 1 })[0].item, `top-1 mismatch for exact ${q}`)
  }

  // Typo queries with >= 5 clear matches: >= 4/5 top-5 membership overlap
  for (const q of ['scrpt', 'reac', 'postgr', 'angulr', 'javascrpt']) {
    const qTop = qf.search(q, { limit: 5 }).map((r) => r.item)
    const fTop = fz.search(q, { limit: 5 }).map((r) => r.item)
    assert.ok(fTop.length >= 5, `expected >= 5 fuse.js matches for ${q}`)
    const fSet = new Set(fTop)
    const overlap = qTop.filter((x) => fSet.has(x)).length
    assert.ok(overlap >= 4, `low top-5 overlap (${overlap}/5) for ${q}: quickfuse=${qTop} vs fuse.js=${fTop}`)
  }

  // Documented intentional difference: cross-key multi-word AND
  const qfBooks = new Fuse(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.2, includeMatches: true })
  const fzBooks = new Fz(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.2, includeMatches: true })
  const qfCross = qfBooks.search('great fitzgerald')
  assert.equal(qfCross.length, 1)
  assert.deepEqual(qfCross[0].matches.map((m) => m.key).sort(), ['author.name', 'title'])
  assert.equal(fzBooks.search('great fitzgerald').length, 0)
})
