'use strict'
const {
  parseFuseRecords,
  prepare,
  normLimit,
  mapRangesToOriginal,
  validateIndex,
} = require('./browser.js')
let NativeIndex, matchSingle
try {
  ;({ NativeIndex, matchSingle } = require('../binding.js'))
} catch (err) {
  if (typeof process !== 'undefined' && typeof process.emitWarning === 'function') {
    process.emitWarning(
      `quickfuse native binding failed to load (${err && err.message ? err.message : err}); falling back to pure-JS js/browser.js (reduced feature set). Use quickfuse/wasm for full Rust feature parity.`,
      { code: 'QUICKFUSE_NATIVE_FALLBACK' },
    )
  }
  module.exports = require('./browser.js')
  return
}
const pkg = require('../package.json')

const ALL = 0xffffffff

const DEFAULT_CONFIG = Object.freeze({
  isCaseSensitive: false,
  ignoreDiacritics: false,
  includeScore: false,
  includeMatches: false,
  minMatchCharLength: 1,
  shouldSort: true,
  findAllMatches: false,
  keys: [],
  location: 0,
  threshold: 0.6,
  distance: 100,
  useExtendedSearch: false,
  useTokenSearch: false,
  tokenize: undefined,
  tokenMatch: 'any',
  ignoreLocation: false,
  ignoreFieldNorm: false,
  fieldNormWeight: 1,
  getFn: defaultGetFn,
  sortFn: undefined,
})

/**
 * Default nested property extractor matching Fuse.js behavior (supports dot paths,
 * array paths, arrays of objects, numbers, booleans).
 */
function defaultGetFn(obj, path) {
  const parts = Array.isArray(path) ? path : String(path).split('.')
  let cur = [obj]
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const next = []
    for (let j = 0; j < cur.length; j++) {
      const v = cur[j]
      if (v == null) continue
      const val = v[part]
      if (Array.isArray(val)) {
        for (let k = 0; k < val.length; k++) next.push(val[k])
      } else if (val != null) {
        next.push(val)
      }
    }
    cur = next
  }
  const out = []
  for (let i = 0; i < cur.length; i++) {
    const v = cur[i]
    if (typeof v === 'string') out.push(v)
    else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v))
  }
  return out
}

function normalizeKeys(rawKeys, globalGetFn) {
  if (!rawKeys || !rawKeys.length) return []
  const parsed = rawKeys.map((k) => {
    if (typeof k === 'string') {
      return { name: k, path: k.split('.'), weight: 1, getFn: globalGetFn }
    }
    if (Array.isArray(k)) {
      return { name: k.join('.'), path: k, weight: 1, getFn: globalGetFn }
    }
    const name = Array.isArray(k.name) ? k.name.join('.') : String(k.name)
    const path = Array.isArray(k.name) ? k.name : name.split('.')
    const w = k.weight == null ? 1 : Number(k.weight)
    return {
      name,
      path,
      weight: Number.isFinite(w) && w > 0 ? w : 0,
      getFn: k.getFn || globalGetFn,
    }
  })
  const total = parsed.reduce((s, k) => s + k.weight, 0)
  if (total <= 0) {
    const eq = 1 / parsed.length
    for (const k of parsed) k.weight = eq
  } else {
    for (const k of parsed) k.weight = k.weight / total
  }
  return parsed
}

function toStringArray(val) {
  if (val == null) return []
  if (Array.isArray(val)) {
    const out = []
    for (let i = 0; i < val.length; i++) {
      const v = val[i]
      if (typeof v === 'string') out.push(v)
      else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v))
    }
    return out
  }
  if (typeof val === 'string') return [val]
  if (typeof val === 'number' || typeof val === 'boolean') return [String(val)]
  return []
}

function buildNativeOptions(opts, hasCustomTokenizer = false) {
  return {
    threshold: opts.threshold ?? 0.6,
    distance: opts.distance ?? 100,
    location: opts.location ?? 0,
    ignoreLocation: !!opts.ignoreLocation,
    ignoreFieldNorm: !!opts.ignoreFieldNorm,
    fieldNormWeight: opts.fieldNormWeight ?? 1,
    minMatchCharLength: Math.max(1, opts.minMatchCharLength ?? 1),
    findAllMatches: !!opts.findAllMatches,
    shouldSort: opts.shouldSort !== false,
    useExtendedSearch: !!opts.useExtendedSearch,
    useTokenSearch: !!opts.useTokenSearch,
    tokenMatchAll: opts.tokenMatch === 'all',
    isCaseSensitive: !!opts.isCaseSensitive,
    ignoreDiacritics: !!opts.ignoreDiacritics,
    hasCustomTokenizer: !!hasCustomTokenizer,
  }
}

function makeTokenizer(tokenize, caseSensitive, ignoreDiacritics) {
  if (!tokenize) return null
  const prep = (s) => {
    let out = prepare(s, ignoreDiacritics)
    if (!caseSensitive) out = out.toLowerCase()
    return out
  }
  if (typeof tokenize === 'function') {
    return (s) => {
      const res = tokenize(prep(s))
      return Array.isArray(res) ? res.map(String) : []
    }
  }
  if (tokenize instanceof RegExp) {
    const flags = tokenize.flags.includes('g') ? tokenize.flags : tokenize.flags + 'g'
    const re = new RegExp(tokenize.source, flags)
    return (s) => prep(s).match(re) || []
  }
  return null
}

function extractCsr(docs, keys, getFn) {
  const numDocs = docs.length
  const numKeys = Math.max(1, keys.length)
  const counts = new Uint32Array(numDocs * numKeys)
  const values = []
  let hasNull = false
  if (!keys.length) {
    for (let d = 0; d < numDocs; d++) {
      const doc = docs[d]
      const vals = typeof doc === 'string' ? [doc] : toStringArray(doc)
      counts[d] = vals.length
      for (let i = 0; i < vals.length; i++) {
        if (vals[i].indexOf('\0') !== -1) hasNull = true
        values.push(vals[i])
      }
    }
  } else {
    for (let d = 0; d < numDocs; d++) {
      const doc = docs[d]
      const base = d * numKeys
      for (let k = 0; k < numKeys; k++) {
        const key = keys[k]
        const fn = key.getFn || getFn
        const vals = toStringArray(fn(doc, key.path))
        counts[base + k] = vals.length
        for (let i = 0; i < vals.length; i++) {
          if (vals[i].indexOf('\0') !== -1) hasNull = true
          values.push(vals[i])
        }
      }
    }
  }
  return { counts, values, numKeys, hasNull }
}

function parseQueryAst(query) {
  if (typeof query === 'string') return { keyId: null, pattern: query }
  if (query == null || typeof query !== 'object') return { keyId: null, pattern: '' }
  if (Array.isArray(query.$and)) {
    return { operator: '$and', children: query.$and.map(parseQueryAst) }
  }
  if (Array.isArray(query.$or)) {
    return { operator: '$or', children: query.$or.map(parseQueryAst) }
  }
  if (query.$path !== undefined && query.$val !== undefined) {
    const keyId = Array.isArray(query.$path) ? query.$path.join('.') : String(query.$path)
    return { keyId, pattern: String(query.$val) }
  }
  const entries = Object.entries(query)
  if (entries.length === 1) {
    return { keyId: entries[0][0], pattern: String(entries[0][1]) }
  }
  return {
    operator: '$and',
    children: entries.map(([k, v]) => ({ keyId: k, pattern: String(v) })),
  }
}

/**
 * Pre-built, serializable index matching Fuse.createIndex / Fuse.parseIndex.
 */
class QuickFuseIndex {
  constructor({ keys, counts, values, numKeys }) {
    this.keys = keys
    this.counts = counts
    this.values = values
    this.numKeys = numKeys
  }

  size() {
    return this.numKeys > 0 ? this.counts.length / this.numKeys : 0
  }

  toJSON() {
    return {
      keys: this.keys.map((k) => ({ name: k.name, weight: k.weight })),
      numKeys: this.numKeys,
      counts: Array.from(this.counts),
      values: this.values,
    }
  }

  serialize() {
    return this.toJSON()
  }
}

class Fuse {
  #docs
  #keys
  #native
  #matches
  #score
  #getFn
  #sortFn
  #shouldSort
  #nativeOpts
  #isFlatString
  #keyIndexByName
  #tokenizer

  static version = pkg.version
  static config = DEFAULT_CONFIG
  static parseQuery = parseQueryAst
  static use = () => {}

  static match(pattern, text, options = {}) {
    if (options && options.useTokenSearch) {
      throw new Error(
        'Fuse.match does not support useTokenSearch: token search requires corpus-level statistics (df, fieldCount) that a one-off string comparison does not have. Use new Fuse(...).search(...) instead.',
      )
    }
    if (typeof pattern !== 'string' || typeof text !== 'string') {
      return { isMatch: false, score: 1, indices: [] }
    }
    const id = !!options.ignoreDiacritics
    const prepPat = prepare(pattern, id)
    const prepTxt = prepare(text, id)
    const res = matchSingle(prepPat, prepTxt, buildNativeOptions(options, false))
    return {
      isMatch: res.isMatch,
      score: res.score,
      indices: mapRangesToOriginal(text, res.indices, res.isAscii, id),
    }
  }

  constructor(docs, options = {}, index = undefined) {
    this.options = { ...DEFAULT_CONFIG, ...options }
    this.#getFn = options.getFn || defaultGetFn
    this.#sortFn = options.sortFn || null
    this.#shouldSort = options.shouldSort !== false
    this.#matches = !!options.includeMatches
    this.#score = !!options.includeScore
    this.#keys = normalizeKeys(options.keys, this.#getFn)
    this.#keyIndexByName = new Map(this.#keys.map((k, i) => [k.name, i]))
    const ignoreDiacritics = !!options.ignoreDiacritics
    const isCaseSensitive = !!options.isCaseSensitive
    this.#tokenizer = options.useTokenSearch
      ? makeTokenizer(options.tokenize, isCaseSensitive, ignoreDiacritics)
      : null
    this.#nativeOpts = buildNativeOptions(options, !!this.#tokenizer)
    this.#docs = Array.isArray(docs) ? docs.slice() : []
    this.#isFlatString = !this.#keys.length && this.#docs.every((d) => typeof d === 'string')

    this.#buildNative(index)
  }

  #buildNative(index) {
    const id = this.#nativeOpts.ignoreDiacritics
    if (index instanceof QuickFuseIndex) {
      validateIndex(index, this.#docs.length, this.#keys.length)
      const prepValues = index.values.map((s) => prepare(s, id))
      this.#native = NativeIndex.fromCsr(
        index.numKeys,
        this.#keys.length ? this.#keys.map((k) => k.weight) : [1],
        index.counts,
        prepValues,
        this.#nativeOpts,
      )
      this.#isFlatString = false
      if (this.#tokenizer) this.#uploadCustomTokens(index.values)
    } else if (this.#isFlatString) {
      if (!this.#docs.length) {
        this.#native = new NativeIndex(1, [1], this.#nativeOpts)
      } else {
        const joined = prepare(this.#docs.join('\0'), id)
        const idx = NativeIndex.fromJoined(joined, this.#nativeOpts)
        if (idx.len === this.#docs.length) {
          this.#native = idx
        } else {
          this.#native = NativeIndex.fromFlat(
            this.#docs.map((s) => prepare(s, id)),
            this.#nativeOpts,
          )
        }
      }
      if (this.#tokenizer) this.#uploadCustomTokens(this.#docs)
    } else {
      const { counts, values, numKeys, hasNull } = extractCsr(this.#docs, this.#keys, this.#getFn)
      const weights = this.#keys.length ? this.#keys.map((k) => k.weight) : [1]
      this.#native = hasNull
        ? NativeIndex.fromCsr(
            numKeys,
            weights,
            counts,
            values.map((s) => prepare(s, id)),
            this.#nativeOpts,
          )
        : NativeIndex.fromCsrJoined(
            numKeys,
            weights,
            counts,
            prepare(values.join('\0'), id),
            this.#nativeOpts,
          )
      if (this.#tokenizer) this.#uploadCustomTokens(values)
    }
  }

  #uploadCustomTokens(values) {
    const tokenCounts = new Uint32Array(values.length)
    const flatTokens = []
    for (let i = 0; i < values.length; i++) {
      const toks = this.#tokenizer(values[i])
      tokenCounts[i] = toks.length
      for (let j = 0; j < toks.length; j++) flatTokens.push(toks[j])
    }
    this.#native.setCustomTokens(tokenCounts, flatTokens)
  }

  /** Number of indexed documents. */
  get size() {
    return this.#docs.length
  }

  static createIndex(keys, docs, { getFn = defaultGetFn } = {}) {
    const normKeys = normalizeKeys(keys, getFn)
    const { counts, values, numKeys } = extractCsr(docs, normKeys, getFn)
    return new QuickFuseIndex({ keys: normKeys, counts, values, numKeys })
  }

  static parseIndex(data, { getFn = defaultGetFn } = {}) {
    // Support official Fuse.js v7 serialized index JSON ({ keys, records })
    if (data && Array.isArray(data.records)) {
      const parsed = parseFuseRecords(data)
      const idx = new QuickFuseIndex({
        keys: normalizeKeys(parsed.keys, getFn),
        counts: parsed.counts,
        values: parsed.values,
        numKeys: parsed.numKeys,
      })
      validateIndex(idx)
      return idx
    }
    if (!data || !Array.isArray(data.counts) || !Array.isArray(data.values)) {
      throw new TypeError('Invalid serialized QuickFuse index')
    }
    const keys = normalizeKeys(data.keys || [], getFn)
    const idx = new QuickFuseIndex({
      keys,
      counts: Uint32Array.from(data.counts),
      values: data.values.map(String),
      numKeys: data.numKeys || Math.max(1, keys.length),
    })
    validateIndex(idx)
    return idx
  }

  getIndex() {
    const { counts, values, numKeys } = extractCsr(this.#docs, this.#keys, this.#getFn)
    return new QuickFuseIndex({ keys: this.#keys, counts, values, numKeys })
  }

  #extractDoc(doc) {
    if (!this.#keys.length) {
      return [typeof doc === 'string' ? [doc] : toStringArray(doc)]
    }
    return this.#keys.map((k) => toStringArray((k.getFn || this.#getFn)(doc, k.path)))
  }

  #compileLogical(query) {
    const id = this.#nativeOpts.ignoreDiacritics
    const nodes = []
    const visit = (expr) => {
      if (typeof expr === 'string') {
        const nodeId = nodes.length
        nodes.push({ kind: 3, key: 0, query: prepare(expr, id), children: [] })
        return nodeId
      }
      if (expr == null || typeof expr !== 'object') return -1
      if (Array.isArray(expr.$and)) {
        const children = expr.$and.map(visit).filter((i) => i >= 0)
        const nodeId = nodes.length
        nodes.push({ kind: 1, key: 0, query: '', children })
        return nodeId
      }
      if (Array.isArray(expr.$or)) {
        const children = expr.$or.map(visit).filter((i) => i >= 0)
        const nodeId = nodes.length
        nodes.push({ kind: 2, key: 0, query: '', children })
        return nodeId
      }
      if (expr.$path !== undefined && expr.$val !== undefined) {
        const name = Array.isArray(expr.$path) ? expr.$path.join('.') : String(expr.$path)
        const keyIdx = this.#keyIndexByName.get(name)
        if (keyIdx === undefined) return -1
        const nodeId = nodes.length
        nodes.push({ kind: 0, key: keyIdx, query: prepare(String(expr.$val), id), children: [] })
        return nodeId
      }
      const entries = Object.entries(expr)
      if (!entries.length) return -1
      const leaves = []
      for (const [name, val] of entries) {
        const keyIdx = this.#keyIndexByName.get(name)
        if (keyIdx === undefined) continue
        const nodeId = nodes.length
        nodes.push({ kind: 0, key: keyIdx, query: prepare(String(val), id), children: [] })
        leaves.push(nodeId)
      }
      if (!leaves.length) return -1
      if (leaves.length === 1) return leaves[0]
      const nodeId = nodes.length
      nodes.push({ kind: 1, key: 0, query: '', children: leaves })
      return nodeId
    }
    const root = visit(query)
    return { nodes, root }
  }

  #format(hits, docs = this.#docs, limit = ALL) {
    const id = this.#nativeOpts.ignoreDiacritics
    const results = new Array(hits.length)
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i]
      const item = docs[h.doc]
      const out = { item, refIndex: h.doc }
      if (this.#score) out.score = h.score
      if (this.#matches) {
        const values = this.#extractDoc(item)
        out.matches = h.spans.map((s) => {
          const value = values[s.key]?.[s.value] ?? ''
          const match = {
            value,
            indices: mapRangesToOriginal(value, s.indices, s.isAscii, id),
          }
          if (this.#keys.length) {
            match.key = this.#keys[s.key].name
          }
          if (values[s.key] && values[s.key].length > 1) {
            match.refIndex = s.value
          }
          return match
        })
      }
      results[i] = out
    }
    if (this.#shouldSort && this.#sortFn) {
      const scoreByDoc = new Map()
      for (let i = 0; i < hits.length; i++) scoreByDoc.set(hits[i].doc, hits[i].score)
      results.sort((a, b) => this.#sortFn(
        {
          idx: a.refIndex,
          refIndex: a.refIndex,
          item: a.item,
          score: a.score ?? scoreByDoc.get(a.refIndex) ?? 0,
          matches: a.matches,
        },
        {
          idx: b.refIndex,
          refIndex: b.refIndex,
          item: b.item,
          score: b.score ?? scoreByDoc.get(b.refIndex) ?? 0,
          matches: b.matches,
        },
      ))
      if (limit < results.length) results.length = limit
    }
    return results
  }

  search(query, { limit = ALL } = {}) {
    const lim = normLimit(limit)
    if (lim === 0) return []
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    if (query != null && typeof query === 'object') {
      const { nodes, root } = this.#compileLogical(query)
      if (root < 0) return []
      return this.#format(this.#native.searchLogical(nodes, root, nativeLimit, this.#matches), this.#docs, lim)
    }
    if (typeof query !== 'string' || !query.length) return []
    if (this.#tokenizer) {
      const toks = this.#tokenizer(query)
      return this.#format(this.#native.searchTokens(toks, nativeLimit, this.#matches), this.#docs, lim)
    }
    const q = prepare(query, this.#nativeOpts.ignoreDiacritics)
    return this.#format(this.#native.search(q, nativeLimit, this.#matches), this.#docs, lim)
  }

  async searchAsync(query, { limit = ALL } = {}) {
    const lim = normLimit(limit)
    if (lim === 0) return []
    const docs = this.#docs.slice()
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    if (query != null && typeof query === 'object') {
      const { nodes, root } = this.#compileLogical(query)
      if (root < 0) return []
      const hits = await this.#native.searchLogicalAsync(nodes, root, nativeLimit, this.#matches)
      return this.#format(hits, docs, lim)
    }
    if (typeof query !== 'string' || !query.length) return []
    if (this.#tokenizer) {
      const toks = this.#tokenizer(query)
      const hits = await this.#native.searchTokensAsync(toks, nativeLimit, this.#matches)
      return this.#format(hits, docs, lim)
    }
    const q = prepare(query, this.#nativeOpts.ignoreDiacritics)
    const hits = await this.#native.searchAsync(q, nativeLimit, this.#matches)
    return this.#format(hits, docs, lim)
  }

  searchBatch(queries, { limit = ALL } = {}) {
    const lim = normLimit(limit)
    if (lim === 0 || !Array.isArray(queries) || !queries.length) return []
    if (this.#tokenizer) {
      return queries.map((q) => this.search(q, { limit: lim }))
    }
    const id = this.#nativeOpts.ignoreDiacritics
    const prepQueries = queries.map((q) => (typeof q === 'string' ? prepare(q, id) : ''))
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    const allHits = this.#native.searchBatch(prepQueries, nativeLimit, this.#matches)
    return allHits.map((hits) => this.#format(hits, this.#docs, lim))
  }

  async searchBatchAsync(queries, { limit = ALL } = {}) {
    const lim = normLimit(limit)
    if (lim === 0 || !Array.isArray(queries) || !queries.length) return []
    if (this.#tokenizer) {
      return Promise.all(queries.map((q) => this.searchAsync(q, { limit: lim })))
    }
    const docs = this.#docs.slice()
    const id = this.#nativeOpts.ignoreDiacritics
    const prepQueries = queries.map((q) => (typeof q === 'string' ? prepare(q, id) : ''))
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    const allHits = await this.#native.searchBatchAsync(prepQueries, nativeLimit, this.#matches)
    return allHits.map((hits) => this.#format(hits, docs, lim))
  }

  setCollection(docs, index = undefined) {
    this.#docs = Array.isArray(docs) ? docs.slice() : []
    this.#isFlatString = !this.#keys.length && this.#docs.every((d) => typeof d === 'string')
    this.#buildNative(index)
  }

  add(doc) {
    if (doc == null) return
    const id = this.#nativeOpts.ignoreDiacritics
    const docIdx = this.#docs.length
    if (this.#isFlatString && typeof doc === 'string') {
      this.#native.addFlat(prepare(doc, id))
      if (this.#tokenizer) {
        this.#native.addCustomTokens(docIdx, 0, 0, this.#tokenizer(doc))
      }
    } else {
      this.#isFlatString = false
      const extracted = this.#extractDoc(doc)
      this.#native.add(extracted.map((arr) => arr.map((s) => prepare(s, id))))
      if (this.#tokenizer) {
        for (let k = 0; k < extracted.length; k++) {
          for (let v = 0; v < extracted[k].length; v++) {
            this.#native.addCustomTokens(docIdx, k, v, this.#tokenizer(extracted[k][v]))
          }
        }
      }
    }
    this.#docs.push(doc)
  }

  removeAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.#docs.length) return undefined
    this.#native.removeAt(i)
    return this.#docs.splice(i, 1)[0]
  }

  /** Remove all items matching `predicate(doc, idx)` and return removed items (Fuse.js parity). */
  remove(predicate = () => false) {
    const toRemove = []
    const removed = []
    for (let i = 0; i < this.#docs.length; i++) {
      if (predicate(this.#docs[i], i)) {
        toRemove.push(i)
        removed.push(this.#docs[i])
      }
    }
    if (!toRemove.length) return removed
    this.#native.removeMany(Uint32Array.from(toRemove))
    const remaining = []
    let r = 0
    for (let i = 0; i < this.#docs.length; i++) {
      if (r < toRemove.length && toRemove[r] === i) {
        r++
      } else {
        remaining.push(this.#docs[i])
      }
    }
    this.#docs = remaining
    return removed
  }
}

module.exports = Fuse
module.exports.default = Fuse
module.exports.Fuse = Fuse
module.exports.QuickFuseIndex = QuickFuseIndex
