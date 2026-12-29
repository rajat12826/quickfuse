import initWasm, { WasmIndex, WasmOptions, matchSingle } from '../wasm/quickfuse.js'

const ALL = 0xffffffff
let initialized = false
let initPromise = null

/**
 * Initialize the WebAssembly Rust engine. Safe to call multiple times (idempotent).
 * Accepts an optional URL, Request, Response, BufferSource, or WebAssembly.Module.
 */
export async function init(moduleOrPath) {
  if (initialized) return
  if (!initPromise) {
    const arg = moduleOrPath !== undefined ? { module_or_path: moduleOrPath } : undefined
    initPromise = initWasm(arg).then(() => {
      initialized = true
    })
  }
  await initPromise
}

function assertInit() {
  if (!initialized) {
    throw new Error("quickfuse/wasm is not initialized yet. Call `await init()` before using Fuse.")
  }
}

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
    if (typeof k === 'string') return { name: k, path: k.split('.'), weight: 1, getFn: globalGetFn }
    if (Array.isArray(k)) return { name: k.join('.'), path: k, weight: 1, getFn: globalGetFn }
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
  for (const k of parsed) k.weight = total > 0 ? k.weight / total : 1 / parsed.length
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

function makeWasmOptions(opts) {
  return new WasmOptions(
    opts.threshold ?? 0.6,
    opts.distance ?? 100,
    opts.location ?? 0,
    !!opts.ignoreLocation,
    !!opts.ignoreFieldNorm,
    opts.fieldNormWeight ?? 1,
    Math.max(1, opts.minMatchCharLength ?? 1),
    !!opts.findAllMatches,
    opts.shouldSort !== false,
    !!opts.useExtendedSearch,
    !!opts.useTokenSearch,
    opts.tokenMatch === 'all',
    !!opts.isCaseSensitive,
    !!opts.ignoreDiacritics,
  )
}

function makeTokenizer(tokenize, caseSensitive, ignoreDiacritics) {
  if (!tokenize) return null
  const prep = (s) => {
    let out = s
    if (ignoreDiacritics) out = out.normalize('NFD').replace(/\p{M}/gu, '')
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

function charPairsToUtf16(str, flatPairs, isAscii) {
  const pairCount = flatPairs.length >> 1
  const out = new Array(pairCount)
  if (isAscii) {
    for (let i = 0; i < pairCount; i++) {
      out[i] = [flatPairs[i * 2], flatPairs[i * 2 + 1]]
    }
    return out
  }
  const utf16Starts = []
  const utf16Ends = []
  let pos = 0
  for (const ch of str) {
    utf16Starts.push(pos)
    pos += ch.length
    utf16Ends.push(pos - 1)
  }
  for (let i = 0; i < pairCount; i++) {
    const a = flatPairs[i * 2]
    const b = flatPairs[i * 2 + 1]
    out[i] = [utf16Starts[a] ?? 0, utf16Ends[Math.min(b, utf16Ends.length - 1)] ?? 0]
  }
  return out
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

function parseFuseRecords(data) {
  const keys = (data.keys || []).map((k) => {
    const id = k.id || (Array.isArray(k.path) ? k.path.join('.') : typeof k === 'string' ? k : k.name)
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
        if (entry == null) counts[d * numKeys + k] = 0
        else if (Array.isArray(entry)) {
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

function parseQueryAst(query) {
  if (typeof query === 'string') return { keyId: null, pattern: query }
  if (query == null || typeof query !== 'object') return { keyId: null, pattern: '' }
  if (Array.isArray(query.$and)) return { operator: '$and', children: query.$and.map(parseQueryAst) }
  if (Array.isArray(query.$or)) return { operator: '$or', children: query.$or.map(parseQueryAst) }
  if (query.$path !== undefined && query.$val !== undefined) {
    const keyId = Array.isArray(query.$path) ? query.$path.join('.') : String(query.$path)
    return { keyId, pattern: String(query.$val) }
  }
  const entries = Object.entries(query)
  if (entries.length === 1) return { keyId: entries[0][0], pattern: String(entries[0][1]) }
  return { operator: '$and', children: entries.map(([k, v]) => ({ keyId: k, pattern: String(v) })) }
}

export class QuickFuseIndex {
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

export class Fuse {
  #docs
  #keys
  #wasm
  #matches
  #score
  #getFn
  #sortFn
  #shouldSort
  #opts
  #isFlatString
  #keyIndexByName
  #tokenizer

  static version = '0.2.0'
  static config = DEFAULT_CONFIG
  static parseQuery = parseQueryAst
  static use = () => {}

  static match(pattern, text, options = {}) {
    assertInit()
    if (options && options.useTokenSearch) {
      throw new Error(
        'Fuse.match does not support useTokenSearch: token search requires corpus-level statistics (df, fieldCount) that a one-off string comparison does not have. Use new Fuse(...).search(...) instead.',
      )
    }
    if (typeof pattern !== 'string' || typeof text !== 'string') {
      return { isMatch: false, score: 1, indices: [] }
    }
    const res = matchSingle(pattern, text, makeWasmOptions(options))
    return {
      isMatch: res.isMatch,
      score: res.score,
      indices: charPairsToUtf16(text, res.indices, res.isAscii),
    }
  }

  static createIndex(keys, docs, { getFn = defaultGetFn } = {}) {
    const normKeys = normalizeKeys(keys, getFn)
    const { counts, values, numKeys } = extractCsr(docs, normKeys, getFn)
    return new QuickFuseIndex({ keys: normKeys, counts, values, numKeys })
  }

  static parseIndex(data, { getFn = defaultGetFn } = {}) {
    if (data && Array.isArray(data.records)) {
      const parsed = parseFuseRecords(data)
      return new QuickFuseIndex({
        keys: normalizeKeys(parsed.keys, getFn),
        counts: parsed.counts,
        values: parsed.values,
        numKeys: parsed.numKeys,
      })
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

  constructor(docs, options = {}, index = undefined) {
    assertInit()
    this.options = { ...DEFAULT_CONFIG, ...options }
    this.#opts = options
    this.#getFn = options.getFn || defaultGetFn
    this.#sortFn = options.sortFn || null
    this.#shouldSort = options.shouldSort !== false
    this.#matches = !!options.includeMatches
    this.#score = !!options.includeScore
    this.#keys = normalizeKeys(options.keys, this.#getFn)
    this.#keyIndexByName = new Map(this.#keys.map((k, i) => [k.name, i]))
    this.#tokenizer = this.options.useTokenSearch
      ? makeTokenizer(options.tokenize, this.options.isCaseSensitive, this.options.ignoreDiacritics)
      : null
    this.#docs = Array.isArray(docs) ? docs.slice() : []
    this.#isFlatString = !this.#keys.length && this.#docs.every((d) => typeof d === 'string')
    this.#wasm = null
    this.#buildWasm(index)
  }

  #buildWasm(index) {
    if (this.#wasm) {
      this.#wasm.free()
      this.#wasm = null
    }
    const wo = makeWasmOptions(this.#opts)
    if (index instanceof QuickFuseIndex) {
      const weights = new Float64Array(this.#keys.length ? this.#keys.map((k) => k.weight) : [1])
      this.#wasm = WasmIndex.fromCsr(index.numKeys, weights, index.counts, index.values, wo)
      this.#isFlatString = false
      if (this.#tokenizer) this.#uploadCustomTokens(index.values)
    } else if (this.#isFlatString) {
      if (!this.#docs.length) {
        this.#wasm = new WasmIndex(1, new Float64Array([1]), wo)
      } else {
        const idx = WasmIndex.fromJoined(this.#docs.join('\0'), wo)
        if (idx.len === this.#docs.length) {
          this.#wasm = idx
        } else {
          idx.free()
          this.#wasm = WasmIndex.fromFlat(this.#docs, makeWasmOptions(this.#opts))
        }
      }
      if (this.#tokenizer) this.#uploadCustomTokens(this.#docs)
    } else {
      const { counts, values, numKeys, hasNull } = extractCsr(this.#docs, this.#keys, this.#getFn)
      const weights = new Float64Array(this.#keys.length ? this.#keys.map((k) => k.weight) : [1])
      this.#wasm = hasNull
        ? WasmIndex.fromCsr(numKeys, weights, counts, values, wo)
        : WasmIndex.fromCsrJoined(numKeys, weights, counts, values.join('\0'), wo)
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
    this.#wasm.setCustomTokens(tokenCounts, flatTokens)
  }

  get size() { return this.#docs.length }

  /** Free underlying WASM linear memory when finished with this index (optional). */
  dispose() {
    if (this.#wasm) {
      this.#wasm.free()
      this.#wasm = null
    }
  }

  getIndex() {
    const { counts, values, numKeys } = extractCsr(this.#docs, this.#keys, this.#getFn)
    return new QuickFuseIndex({ keys: this.#keys, counts, values, numKeys })
  }

  #extractDoc(doc) {
    if (!this.#keys.length) return [typeof doc === 'string' ? [doc] : toStringArray(doc)]
    return this.#keys.map((k) => toStringArray((k.getFn || this.#getFn)(doc, k.path)))
  }

  #compileLogical(query) {
    const nodes = []
    const visit = (expr) => {
      if (typeof expr === 'string') {
        const id = nodes.length
        nodes.push({ kind: 3, key: 0, query: expr, children: [] })
        return id
      }
      if (expr == null || typeof expr !== 'object') return -1
      if (Array.isArray(expr.$and)) {
        const children = expr.$and.map(visit).filter((i) => i >= 0)
        const id = nodes.length
        nodes.push({ kind: 1, key: 0, query: '', children })
        return id
      }
      if (Array.isArray(expr.$or)) {
        const children = expr.$or.map(visit).filter((i) => i >= 0)
        const id = nodes.length
        nodes.push({ kind: 2, key: 0, query: '', children })
        return id
      }
      if (expr.$path !== undefined && expr.$val !== undefined) {
        const name = Array.isArray(expr.$path) ? expr.$path.join('.') : String(expr.$path)
        const keyIdx = this.#keyIndexByName.get(name)
        if (keyIdx === undefined) return -1
        const id = nodes.length
        nodes.push({ kind: 0, key: keyIdx, query: String(expr.$val), children: [] })
        return id
      }
      const entries = Object.entries(expr)
      if (!entries.length) return -1
      const leaves = []
      for (const [name, val] of entries) {
        const keyIdx = this.#keyIndexByName.get(name)
        if (keyIdx === undefined) continue
        const id = nodes.length
        nodes.push({ kind: 0, key: keyIdx, query: String(val), children: [] })
        leaves.push(id)
      }
      if (!leaves.length) return -1
      if (leaves.length === 1) return leaves[0]
      const id = nodes.length
      nodes.push({ kind: 1, key: 0, query: '', children: leaves })
      return id
    }
    const root = visit(query)
    return { nodes, root }
  }

  #format(hits, docs = this.#docs, limit = ALL) {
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
          const match = { value, indices: charPairsToUtf16(value, s.indices, s.isAscii) }
          if (this.#keys.length) match.key = this.#keys[s.key].name
          if (values[s.key] && values[s.key].length > 1) match.refIndex = s.value
          return match
        })
      }
      results[i] = out
    }
    if (this.#shouldSort && this.#sortFn) {
      const scoreByDoc = new Map()
      for (let i = 0; i < hits.length; i++) scoreByDoc.set(hits[i].doc, hits[i].score)
      results.sort((a, b) => this.#sortFn(
        { idx: a.refIndex, refIndex: a.refIndex, item: a.item, score: a.score ?? scoreByDoc.get(a.refIndex) ?? 0, matches: a.matches },
        { idx: b.refIndex, refIndex: b.refIndex, item: b.item, score: b.score ?? scoreByDoc.get(b.refIndex) ?? 0, matches: b.matches },
      ))
      if (limit < results.length) results.length = limit
    }
    return results
  }

  search(query, { limit = ALL } = {}) {
    if (limit === 0 || !this.#wasm) return []
    const nativeLimit = this.#sortFn ? ALL : limit
    if (query != null && typeof query === 'object') {
      const { nodes, root } = this.#compileLogical(query)
      if (root < 0) return []
      return this.#format(this.#wasm.searchLogical(nodes, root, nativeLimit, this.#matches), this.#docs, limit)
    }
    if (typeof query !== 'string' || !query.length) return []
    if (this.#tokenizer) {
      return this.#format(this.#wasm.searchTokens(this.#tokenizer(query), nativeLimit, this.#matches), this.#docs, limit)
    }
    return this.#format(this.#wasm.search(query, nativeLimit, this.#matches), this.#docs, limit)
  }

  async searchAsync(query, opts) { return this.search(query, opts) }

  searchBatch(queries, { limit = ALL } = {}) {
    if (limit === 0 || !Array.isArray(queries) || !queries.length || !this.#wasm) return []
    const nativeLimit = this.#sortFn ? ALL : limit
    return this.#wasm.searchBatch(queries, nativeLimit, this.#matches).map((hits) => this.#format(hits, this.#docs, limit))
  }

  async searchBatchAsync(queries, opts) { return this.searchBatch(queries, opts) }

  setCollection(docs, index = undefined) {
    this.#docs = Array.isArray(docs) ? docs.slice() : []
    this.#isFlatString = !this.#keys.length && this.#docs.every((d) => typeof d === 'string')
    this.#buildWasm(index)
  }

  add(doc) {
    if (doc == null || !this.#wasm) return
    const docIdx = this.#docs.length
    if (this.#isFlatString && typeof doc === 'string') {
      this.#wasm.addFlat(doc)
      if (this.#tokenizer) this.#wasm.addCustomTokens(docIdx, 0, 0, this.#tokenizer(doc))
    } else {
      this.#isFlatString = false
      const extracted = this.#extractDoc(doc)
      this.#wasm.add(extracted)
      if (this.#tokenizer) {
        for (let k = 0; k < extracted.length; k++) {
          for (let v = 0; v < extracted[k].length; v++) {
            this.#wasm.addCustomTokens(docIdx, k, v, this.#tokenizer(extracted[k][v]))
          }
        }
      }
    }
    this.#docs.push(doc)
  }

  removeAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.#docs.length || !this.#wasm) return undefined
    this.#wasm.removeAt(i)
    return this.#docs.splice(i, 1)[0]
  }

  remove(predicate = () => false) {
    const toRemove = []
    const removed = []
    for (let i = 0; i < this.#docs.length; i++) {
      if (predicate(this.#docs[i], i)) {
        toRemove.push(i)
        removed.push(this.#docs[i])
      }
    }
    if (!toRemove.length || !this.#wasm) return removed
    this.#wasm.removeMany(Uint32Array.from(toRemove))
    const remaining = []
    let r = 0
    for (let i = 0; i < this.#docs.length; i++) {
      if (r < toRemove.length && toRemove[r] === i) r++
      else remaining.push(this.#docs[i])
    }
    this.#docs = remaining
    return removed
  }
}

export default Fuse
