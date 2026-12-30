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
  const initOut = await init(bytes)
  assert.ok(initOut && initOut.memory instanceof WebAssembly.Memory)
  // Idempotent second call returns same handle
  const initOut2 = await init(bytes)
  assert.equal(initOut2.memory, initOut.memory)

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

  // 9. normLimit + sortFn/shouldSort:false
  const list = ['alpha', 'alphabet', 'alpine', 'alps']
  const limF = new WasmFuse(list, { threshold: 0.4, shouldSort: false, sortFn: (a, b) => b.refIndex - a.refIndex })
  assert.equal(limF.search('alp', { limit: NaN }).length, 4)
  assert.equal(limF.search('alp', { limit: Infinity }).length, 4)
  assert.equal(limF.search('alp', { limit: -1 }).length, 4)
  assert.equal(limF.search('alp', { limit: 0.2 }).length, 1)
  assert.equal(limF.search('alp', { limit: 1 })[0].refIndex, 0)
  limF.dispose()

  // 10. NFC, full diacritic folding, highlight remapping, Hindi virama tokenization
  const uniF = new WasmFuse(['Nguyễn', 'Αθήνα', 'Łódź', 'Straße', 'cafe\u0301'], {
    ignoreDiacritics: true,
    includeMatches: true,
    threshold: 0.2,
  })
  assert.equal(uniF.search('nguyen')[0].item, 'Nguyễn')
  assert.equal(uniF.search('αθηνα')[0].item, 'Αθήνα')
  assert.equal(uniF.search('lodz')[0].item, 'Łódź')
  const [sz] = uniF.search('strasse')
  assert.equal(sz.matches[0].value.slice(sz.matches[0].indices[0][0], sz.matches[0].indices[0][1] + 1), 'Straße')
  const [nfd] = uniF.search('caf\u00e9')
  assert.equal(nfd.matches[0].value.slice(nfd.matches[0].indices[0][0], nfd.matches[0].indices[0][1] + 1), 'cafe\u0301')
  uniF.dispose()

  const hiF = new WasmFuse(['नमस्ते भारत', 'प्रोग्रामिंग विश्वविद्यालय'], { useTokenSearch: true, threshold: 0 })
  assert.equal(hiF.search('नमस्ते').length, 1)
  assert.equal(hiF.search('विश्वविद्यालय').length, 1)
  hiF.dispose()

  // 11. Custom tokenizer add() matches bulk score & searchBatch respects tokenize
  const tok = (s) => s.split(/[_-]+/).filter(Boolean)
  const tDocs = ['foo_bar-baz', 'qux_bar', 'alpha-beta']
  const tOpts = { useTokenSearch: true, tokenize: tok, includeScore: true, threshold: 0 }
  const tBulk = new WasmFuse(tDocs, tOpts)
  const tInc = new WasmFuse([], tOpts)
  for (const d of tDocs) tInc.add(d)
  assert.ok(Math.abs(tBulk.search('bar')[0].score - tInc.search('bar')[0].score) < 1e-12)
  assert.equal(tBulk.searchBatch(['bar', 'beta'])[1][0].item, 'alpha-beta')
  tBulk.dispose()
  tInc.dispose()

  // 12. QuickFuseIndex validation
  assert.throws(() => new WasmFuse(books.slice(0, 2), { keys: ['title', 'author.name', 'tags'] }, parsed), RangeError)
})
