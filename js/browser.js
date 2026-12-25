'use strict'
// Pure-JS zero-dependency Fuse.js-compatible fallback for browsers, edge runtimes,
// and platforms without a pre-built native Rust binary.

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

const TOKEN_RE = /[\p{L}\p{M}\p{N}_]+/gu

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
      if (Array.isArray(val)) for (let k = 0; k < val.length; k++) next.push(val[k])
      else if (val != null) next.push(val)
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

function foldStr(s, caseSensitive, ignoreDiacritics) {
  let out = s
  if (ignoreDiacritics) out = out.normalize('NFD').replace(/\p{M}/gu, '')
  return caseSensitive ? out : out.toLowerCase()
}

function normalizeKeys(rawKeys, globalGetFn) {
  if (!rawKeys || !rawKeys.length) return []
  const parsed = rawKeys.map((k) => {
    if (typeof k === 'string') return { name: k, path: k.split('.'), weight: 1, getFn: globalGetFn }
    if (Array.isArray(k)) return { name: k.join('.'), path: k, weight: 1, getFn: globalGetFn }
    const name = Array.isArray(k.name) ? k.name.join('.') : String(k.name)
    const path = Array.isArray(k.name) ? k.name : name.split('.')
    const w = k.weight == null ? 1 : Number(k.weight)
    return { name, path, weight: Number.isFinite(w) && w > 0 ? w : 0, getFn: k.getFn || globalGetFn }
  })
  const total = parsed.reduce((s, k) => s + k.weight, 0)
  for (const k of parsed) k.weight = total > 0 ? k.weight / total : 1 / parsed.length
  return parsed
}

function osaFind(p, t, maxErr) {
  const m = p.length
  const n = t.length
  if (!m || !n) return null
  let prev2 = new Uint32Array(m + 1)
  let prev1 = new Uint32Array(m + 1)
  let curr = new Uint32Array(m + 1)
  for (let i = 0; i <= m; i++) prev1[i] = i
  let bestErr = maxErr + 1
  let bestEnd = 0
  for (let j = 0; j < n; j++) {
    curr[0] = 0
    const tc = t[j]
    for (let i = 1; i <= m; i++) {
      const pc = p[i - 1]
      let v = prev1[i - 1] + (pc === tc ? 0 : 1)
      const del = prev1[i] + 1
      const ins = curr[i - 1] + 1
      if (del < v) v = del
      if (ins < v) v = ins
      if (i > 1 && j > 0 && pc === t[j - 1] && p[i - 2] === tc) {
        const tr = prev2[i - 2] + 1
        if (tr < v) v = tr
      }
      curr[i] = v
    }
    if (curr[m] < bestErr) {
      bestErr = curr[m]
      bestEnd = j
      if (bestErr === 0) break
    }
    const tmp = prev2; prev2 = prev1; prev1 = curr; curr = tmp
  }
  return bestErr <= maxErr ? { errors: bestErr, end: bestEnd } : null
}

function matchSingle(pattern, text, opts = {}) {
  if (opts.useTokenSearch) {
    throw new Error('Fuse.match does not support useTokenSearch: token search requires corpus-level statistics (df, fieldCount) that a one-off string comparison does not have. Use new Fuse(...).search(...) instead.')
  }
  if (!pattern || !text) return { isMatch: false, score: 1, indices: [] }
  const cs = !!opts.isCaseSensitive
  const id = !!opts.ignoreDiacritics
  const p = foldStr(pattern, cs, id)
  const t = foldStr(text, cs, id)
  const threshold = opts.threshold ?? 0.6
  const maxErr = threshold >= 1 ? p.length : Math.floor(threshold * p.length + 1e-9)
  const hit = osaFind(p, t, maxErr)
  if (!hit) return { isMatch: false, score: 1, indices: [] }
  const start = Math.max(0, hit.end + 1 - p.length)
  let score = hit.errors / p.length
  if (!opts.ignoreLocation) {
    score += Math.abs(start - (opts.location ?? 0)) / Math.max(1, opts.distance ?? 100)
  }
  if (score > threshold) return { isMatch: false, score: 1, indices: [] }
  return { isMatch: true, score: Math.max(0.001, score), indices: [[start, hit.end]] }
}

function parseFuseRecords(data) {
  const keys = (data.keys || []).map((k) => {
    const id = k.id || (Array.isArray(k.path) ? k.path.join('.') : (typeof k === 'string' ? k : k.name))
    return { name: id, weight: k.weight ?? 1 }
  })
  const records = data.records || []
  const numKeys = Math.max(1, keys.length)
  const counts = new Uint32Array(records.length * numKeys)
  const values = []
  for (let d = 0; d < records.length; d++) {
    const rec = records[d]
    if (rec.v !== undefined) {
      counts[d * numKeys] = 1
      values.push(String(rec.v))
    } else if (rec.$) {
      for (let k = 0; k < numKeys; k++) {
        const entry = rec.$[k]
        if (entry == null) {
          counts[d * numKeys + k] = 0
        } else if (Array.isArray(entry)) {
          counts[d * numKeys + k] = entry.length
          for (const item of entry) values.push(String(item.v))
        } else {
          counts[d * numKeys + k] = 1
          values.push(String(entry.v))
        }
      }
    }
  }
  return { keys, counts, values, numKeys }
}

class QuickFuseIndex {
  constructor({ keys, counts, values, numKeys }) {
    this.keys = keys
    this.counts = counts
    this.values = values
    this.numKeys = numKeys
  }
  size() { return this.numKeys > 0 ? this.counts.length / this.numKeys : 0 }
  toJSON() {
    return {
      keys: this.keys.map((k) => ({ name: k.name, weight: k.weight })),
      numKeys: this.numKeys,
      counts: Array.from(this.counts),
      values: this.values,
    }
  }
  serialize() { return this.toJSON() }
}

function makeTokenizer(tokenize, cs, id) {
  if (typeof tokenize === 'function') return (s) => tokenize(foldStr(s, cs, id))
  if (tokenize instanceof RegExp) {
    const re = new RegExp(tokenize.source, tokenize.flags.includes('g') ? tokenize.flags : tokenize.flags + 'g')
    return (s) => foldStr(s, cs, id).match(re) || []
  }
  return (s) => foldStr(s, cs, id).match(TOKEN_RE) || []
}

class BrowserFuse {
  static version = '0.1.0'
  static config = DEFAULT_CONFIG
  static use = () => {}
  static match = matchSingle
  static parseQuery = (q) => (typeof q === 'string' ? { keyId: null, pattern: q } : q)

  static createIndex(keys, docs, { getFn = defaultGetFn } = {}) {
    const normKeys = normalizeKeys(keys, getFn)
    const numKeys = Math.max(1, normKeys.length)
    const counts = new Uint32Array(docs.length * numKeys)
    const values = []
    for (let d = 0; d < docs.length; d++) {
      if (!normKeys.length) {
        counts[d] = typeof docs[d] === 'string' ? 1 : 0
        if (typeof docs[d] === 'string') values.push(docs[d])
      } else {
        for (let k = 0; k < numKeys; k++) {
          const v = (normKeys[k].getFn || getFn)(docs[d], normKeys[k].path)
          const arr = Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)]
          counts[d * numKeys + k] = arr.length
          for (const s of arr) values.push(s)
        }
      }
    }
    return new QuickFuseIndex({ keys: normKeys, counts, values, numKeys })
  }

  static parseIndex(data, { getFn = defaultGetFn } = {}) {
    if (data && Array.isArray(data.records)) {
      const parsed = parseFuseRecords(data)
      return new QuickFuseIndex({ ...parsed, keys: normalizeKeys(parsed.keys, getFn) })
    }
    if (!data || !Array.isArray(data.counts) || !Array.isArray(data.values)) {
      throw new TypeError('Invalid serialized QuickFuse index')
    }
    const keys = normalizeKeys(data.keys || [], getFn)
    return new QuickFuseIndex({
      keys,
      counts: Uint32Array.from(data.counts),
      values: data.values.map(String),
      numKeys: data.numKeys || Math.max(1, keys.length),
    })
  }

  constructor(docs, options = {}) {
    this.options = { ...DEFAULT_CONFIG, ...options }
    this._getFn = options.getFn || defaultGetFn
    this._keys = normalizeKeys(options.keys, this._getFn)
    this._docs = Array.isArray(docs) ? docs.slice() : []
    this._tokenizer = makeTokenizer(options.tokenize, this.options.isCaseSensitive, this.options.ignoreDiacritics)
  }

  get size() { return this._docs.length }
  getIndex() { return BrowserFuse.createIndex(this._keys, this._docs, { getFn: this._getFn }) }
  setCollection(docs) { this._docs = Array.isArray(docs) ? docs.slice() : [] }
  add(doc) { if (doc != null) this._docs.push(doc) }
  removeAt(i) { return Number.isInteger(i) && i >= 0 && i < this._docs.length ? this._docs.splice(i, 1)[0] : undefined }
  remove(pred = () => false) {
    const removed = []
    const keep = []
    for (let i = 0; i < this._docs.length; i++) {
      if (pred(this._docs[i], i)) removed.push(this._docs[i])
      else keep.push(this._docs[i])
    }
    this._docs = keep
    return removed
  }

  _extract(doc) {
    if (!this._keys.length) return [typeof doc === 'string' ? [doc] : []]
    return this._keys.map((k) => {
      const v = (k.getFn || this._getFn)(doc, k.path)
      return Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)]
    })
  }

  search(query, { limit = Infinity } = {}) {
    if (limit === 0 || !this._docs.length) return []
    const q = typeof query === 'string' ? query : ''
    if (!q.trim()) return []
    const hits = []
    for (let i = 0; i < this._docs.length; i++) {
      const vals = this._extract(this._docs[i])
      let best = null
      let matches = []
      for (let k = 0; k < vals.length; k++) {
        const w = this._keys[k]?.weight ?? 1
        for (let v = 0; v < vals[k].length; v++) {
          const text = vals[k][v]
          const res = this.options.useTokenSearch
            ? this._searchTokenField(q, text)
            : matchSingle(q, text, this.options)
          if (res.isMatch) {
            const sc = Math.pow(Math.max(0.001, res.score), w)
            if (best == null || sc < best) best = sc
            if (this.options.includeMatches) {
              const m = { value: text, indices: res.indices }
              if (this._keys.length) m.key = this._keys[k].name
              if (vals[k].length > 1) m.refIndex = v
              matches.push(m)
            }
          }
        }
      }
      if (best != null) {
        const out = { item: this._docs[i], refIndex: i }
        if (this.options.includeScore) out.score = best
        if (this.options.includeMatches) out.matches = matches
        hits.push(out)
      }
    }
    if (this.options.shouldSort) hits.sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || a.refIndex - b.refIndex)
    return limit < hits.length ? hits.slice(0, limit) : hits
  }

  _searchTokenField(q, text) {
    const qTokens = this._tokenizer(q)
    if (!qTokens.length) return { isMatch: false, score: 1, indices: [] }
    let matched = 0
    let sum = 0
    const indices = []
    for (const t of qTokens) {
      const r = matchSingle(t, text, { ...this.options, ignoreLocation: true })
      if (r.isMatch) {
        matched++
        sum += r.score
        indices.push(...r.indices)
      }
    }
    if (!matched) return { isMatch: false, score: 1, indices: [] }
    if (this.options.tokenMatch === 'all' && matched < qTokens.length) return { isMatch: false, score: 1, indices: [] }
    return { isMatch: true, score: Math.max(0.001, sum / matched), indices }
  }

  async searchAsync(q, opts) { return this.search(q, opts) }
  searchBatch(qs, opts) { return qs.map((q) => this.search(q, opts)) }
  async searchBatchAsync(qs, opts) { return this.searchBatch(qs, opts) }
}

module.exports = BrowserFuse
module.exports.default = BrowserFuse
module.exports.Fuse = BrowserFuse
module.exports.QuickFuseIndex = QuickFuseIndex
module.exports.parseFuseRecords = parseFuseRecords
