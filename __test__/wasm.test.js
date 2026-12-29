'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const wasmPath = path.join(__dirname, '..', 'wasm', 'quickfuse_bg.wasm')
const hasWasm = fs.existsSync(wasmPath)

test('quickfuse/wasm full feature parity with native Node engine', { skip: !hasWasm }, async () => {
  const { default: WasmFuse, init, QuickFuseIndex } = await import('../js/wasm.mjs')
  const NativeFuse = require('..')
  const Fz = require('fuse.js')

  const bytes = fs.readFileSync(wasmPath)
  await init(bytes)
  // Idempotent second call
  await init(bytes)

  const books = [
    { title: 'The Great Gatsby', author: { name: 'F. Scott Fitzgerald' }, tags: ['classic', 'fiction'] },
    { title: 'Clean Code', author: { name: 'Robert Martin' }, tags: ['programming', 'software'] },
    { title: 'The Pragmatic Programmer', author: { name: 'Andrew Hunt' }, tags: ['programming', 'craft'] },
    { title: 'Old Man and the Sea', author: { name: 'Ernest Hemingway' }, tags: ['classic', 'sea'] },
    { title: 'Café Society', author: { name: 'José Álvarez' }, tags: ['history'] },
    { title: '🚀 Rocket League', author: { name: 'Psyonix' }, tags: ['game'] },
  ]

  // 1. Transposition = 1 edit
  assert.equal(new WasmFuse(['react'], { threshold: 0.2 }).search('raect').length, 1)
  assert.equal(new WasmFuse(['react'], { threshold: 0.15 }).search('raect').length, 0)

  // 2. Identical ranking & scores vs native Node Rust engine
  const opts = { keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'], includeScore: true, includeMatches: true, threshold: 0.4 }
  const wf = new WasmFuse(books, opts)
  const nf = new NativeFuse(books, opts)
  for (const q of ['gatsbi', 'martin', 'great fitzgerald', 'programming', 'classic']) {
    const wr = wf.search(q)
    const nr = nf.search(q)
    assert.deepEqual(
      wr.map((r) => r.refIndex),
      nr.map((r) => r.refIndex),
      `refIndex mismatch for query ${q}`,
    )
    for (let i = 0; i < wr.length; i++) {
      assert.ok(Math.abs(wr[i].score - nr[i].score) < 1e-12, `score mismatch for ${q}`)
    }
  }

  // 3. Emoji UTF-16 highlights
  const [eh] = wf.search('rocket')
  const em = eh.matches[0]
  assert.equal(em.value.slice(em.indices[0][0], em.indices[0][1] + 1), 'Rocket')

  // 4. Diacritics & extended search
  const df = new WasmFuse(books, { keys: ['title', 'author.name'], ignoreDiacritics: true, threshold: 0.4 })
  assert.equal(df.search('cafe')[0].refIndex, 4)

  const ef = new WasmFuse(books, { keys: ['title', 'author.name', 'tags'], useExtendedSearch: true, threshold: 0.4 })
  assert.equal(ef.search('^Old')[0].refIndex, 3)
  assert.equal(ef.search('="Clean Code"').length, 1)
  assert.equal(ef.search('programming !Hunt')[0].refIndex, 1)

  // 5. Logical queries including raw string leaves
  const lf = new WasmFuse(books, { keys: ['title', 'author.name', 'tags'], threshold: 0.4 })
  assert.equal(lf.search({ $and: ['gatsby', { 'author.name': 'fitzgerald' }] })[0].refIndex, 0)

  // 6. Token search BM25-IDF parity with Fuse.js v7
  const pDocs = [
    { title: 'rust systems programming' },
    { title: 'javascript web programming' },
    { title: 'rust web server' },
  ]
  const wt = new WasmFuse(pDocs, { keys: ['title'], useTokenSearch: true, tokenMatch: 'all' })
  const ft = new Fz(pDocs, { keys: ['title'], useTokenSearch: true, tokenMatch: 'all' })
  assert.deepEqual(
    wt.search('rust web').map((r) => r.refIndex).sort(),
    ft.search('rust web').map((r) => r.refIndex).sort(),
  )

  // 7. Fuse.match + official Fuse.js JSON index import
  assert.equal(WasmFuse.match('raect', 'react').isMatch, true)
  assert.throws(() => WasmFuse.match('a', 'b', { useTokenSearch: true }), /useTokenSearch/)
  const fzIdx = Fz.createIndex(['title', 'author.name', 'tags'], books)
  const parsed = WasmFuse.parseIndex(JSON.parse(JSON.stringify(fzIdx.toJSON())))
  assert.ok(parsed instanceof QuickFuseIndex)
  assert.equal(new WasmFuse(books, { keys: ['title', 'author.name', 'tags'] }, parsed).search('gatsby')[0].refIndex, 0)

  // 8. >64 char queries, NUL bytes, batch, mutations, dispose
  const longText = 'abcdefghijklmnopqrstuvwxyz'.repeat(4)
  const longF = new WasmFuse([longText, 'other'])
  assert.equal(longF.search(longText.slice(0, 75))[0].item, longText)
  longF.dispose()

  const nulF = new WasmFuse(['alpha\0one', 'beta\0two'])
  assert.equal(nulF.size, 2)
  assert.equal(nulF.search('beta')[0].refIndex, 1)
  nulF.add('gamma')
  assert.equal(nulF.size, 3)
  assert.equal(nulF.removeAt(0), 'alpha\0one')
  assert.equal(nulF.remove((s) => s === 'gamma')[0], 'gamma')
  assert.equal(nulF.searchBatch(['beta'])[0][0].item, 'beta\0two')
  nulF.dispose()
})
