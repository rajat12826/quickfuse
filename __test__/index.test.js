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
