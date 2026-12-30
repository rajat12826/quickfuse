import initWasm, { WasmIndex, WasmOptions, matchSingle } from '../wasm/quickfuse.js'

const ALL = 0xffffffff
const NON_ASCII_RE = /[^\x00-\x7f]/
const GRAPHEME_SEG =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

// Diacritic folding table and regex adapted from fuse.js v7.5.0 (Apache-2.0 License,
// Copyright Kiro Risk — https://github.com/krisk/Fuse).
const NON_DECOMPOSABLE_MAP = {
  'ł': 'l',
  'Ł': 'L',
  'đ': 'd',
  'Đ': 'D',
  'ø': 'o',
  'Ø': 'O',
  'ħ': 'h',
  'Ħ': 'H',
  'ŧ': 't',
  'Ŧ': 'T',
  'ı': 'i',
  'ß': 'ss',
}
const NON_DECOMPOSABLE_RE = new RegExp('[' + Object.keys(NON_DECOMPOSABLE_MAP).join('') + ']', 'g')
const stripDiacritics =
  typeof String.prototype.normalize === 'function'
    ? (str) =>
        str
          .normalize('NFD')
          .replace(
            /[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0711\u0730-\u074A\u07A6-\u07B0\u07EB-\u07F3\u07FD\u0816-\u0819\u081B-\u0823\u0825-\u0827\u0829-\u082D\u0859-\u085B\u08D3-\u08E1\u08E3-\u0903\u093A-\u093C\u093E-\u094F\u0951-\u0957\u0962\u0963\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB-\u09CD\u09D7\u09E2\u09E3\u09FE\u0A01-\u0A03\u0A3C\u0A3E-\u0A42\u0A47\u0A48\u0A4B-\u0A4D\u0A51\u0A70\u0A71\u0A75\u0A81-\u0A83\u0ABC\u0ABE-\u0AC5\u0AC7-\u0AC9\u0ACB-\u0ACD\u0AE2\u0AE3\u0AFA-\u0AFF\u0B01-\u0B03\u0B3C\u0B3E-\u0B44\u0B47\u0B48\u0B4B-\u0B4D\u0B56\u0B57\u0B62\u0B63\u0B82\u0BBE-\u0BC2\u0BC6-\u0BC8\u0BCA-\u0BCD\u0BD7\u0C00-\u0C04\u0C3E-\u0C44\u0C46-\u0C48\u0C4A-\u0C4D\u0C55\u0C56\u0C62\u0C63\u0C81-\u0C83\u0CBC\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5\u0CD6\u0CE2\u0CE3\u0D00-\u0D03\u0D3B\u0D3C\u0D3E-\u0D44\u0D46-\u0D48\u0D4A-\u0D4D\u0D57\u0D62\u0D63\u0D82\u0D83\u0DCA\u0DCF-\u0DD4\u0DD6\u0DD8-\u0DDF\u0DF2\u0DF3\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EB9\u0EBB\u0EBC\u0EC8-\u0ECD\u0F18\u0F19\u0F35\u0F37\u0F39\u0F3E\u0F3F\u0F71-\u0F84\u0F86\u0F87\u0F8D-\u0F97\u0F99-\u0FBC\u0FC6\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D\u135D-\u135F\u1712-\u1714\u1732-\u1734\u1752\u1753\u1772\u1773\u17B4-\u17D3\u17DD\u180B-\u180D\u1885\u1886\u18A9\u1920-\u192B\u1930-\u193B\u1A17-\u1A1B\u1A55-\u1A5E\u1A60-\u1A7C\u1A7F\u1AB0-\u1ABE\u1B00-\u1B04\u1B34-\u1B44\u1B6B-\u1B73\u1B80-\u1B82\u1BA1-\u1BAD\u1BE6-\u1BF3\u1C24-\u1C37\u1CD0-\u1CD2\u1CD4-\u1CE8\u1CED\u1CF2-\u1CF4\u1CF7-\u1CF9\u1DC0-\u1DF9\u1DFB-\u1DFF\u20D0-\u20F0\u2CEF-\u2CF1\u2D7F\u2DE0-\u2DFF\u302A-\u302F\u3099\u309A\uA66F-\uA672\uA674-\uA67D\uA69E\uA69F\uA6F0\uA6F1\uA802\uA806\uA80B\uA823-\uA827\uA880\uA881\uA8B4-\uA8C5\uA8E0-\uA8F1\uA8FF\uA926-\uA92D\uA947-\uA953\uA980-\uA983\uA9B3-\uA9C0\uA9E5\uAA29-\uAA36\uAA43\uAA4C\uAA4D\uAA7B-\uAA7D\uAAB0\uAAB2-\uAAB4\uAAB7\uAAB8\uAABE\uAABF\uAAC1\uAAEB-\uAAEF\uAAF5\uAAF6\uABE3-\uABEA\uABEC\uABED\uFB1E\uFE00-\uFE0F\uFE20-\uFE2F]/g,
            '',
          )
          .replace(NON_DECOMPOSABLE_RE, (ch) => NON_DECOMPOSABLE_MAP[ch])
    : (str) => str

function prepare(s, ignoreDiacritics) {
  if (!NON_ASCII_RE.test(s)) return s
  return ignoreDiacritics ? stripDiacritics(s) : s.normalize('NFC')
}

function normLimit(limit) {
  if (typeof limit !== 'number' || !(limit > -1)) return ALL
  return Math.min(Math.ceil(limit), ALL) || 0
}

function mapRangesToOriginal(orig, flatPairs, isAscii, ignoreDiacritics) {
  const pairCount = flatPairs.length >> 1
  if (!pairCount) return []
  if (!NON_ASCII_RE.test(orig)) {
    const out = new Array(pairCount)
    for (let i = 0; i < pairCount; i++) {
      out[i] = [flatPairs[i * 2], flatPairs[i * 2 + 1]]
    }
    return out
  }
  const prepared = prepare(orig, ignoreDiacritics)
  if (prepared === orig) {
    if (isAscii) {
      const out = new Array(pairCount)
      for (let i = 0; i < pairCount; i++) {
        out[i] = [flatPairs[i * 2], flatPairs[i * 2 + 1]]
      }
      return out
    }
    const utf16Starts = []
    const utf16Ends = []
    let pos = 0
    for (const ch of orig) {
      utf16Starts.push(pos)
      pos += ch.length
      utf16Ends.push(pos - 1)
    }
    const out = new Array(pairCount)
    for (let i = 0; i < pairCount; i++) {
      const a = flatPairs[i * 2]
      const b = flatPairs[i * 2 + 1]
      out[i] = [utf16Starts[a] ?? 0, utf16Ends[Math.min(b, utf16Ends.length - 1)] ?? 0]
    }
    return out
  }
  const starts = []
  const ends = []
  if (GRAPHEME_SEG) {
    for (const { segment, index } of GRAPHEME_SEG.segment(orig)) {
      const mapped = prepare(segment, ignoreDiacritics)
      for (const _ of mapped) {
        starts.push(index)
        ends.push(index + segment.length - 1)
      }
    }
  } else {
    let pos = 0
    for (const ch of orig) {
      const mapped = prepare(ch, ignoreDiacritics)
      for (const _ of mapped) {
        starts.push(pos)
        ends.push(pos + ch.length - 1)
      }
      pos += ch.length
    }
  }
  if (!starts.length) return []
  const out = []
  for (let i = 0; i < pairCount; i++) {
    const aIdx = Math.min(flatPairs[i * 2], starts.length - 1)
    const bIdx = Math.min(flatPairs[i * 2 + 1], ends.length - 1)
    const a = starts[aIdx]
    const b = ends[bIdx]
    const last = out[out.length - 1]
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

function validateIndex(index, docsLen, keysLen) {
  const numKeys = index && index.numKeys
  if (!Number.isInteger(numKeys) || numKeys < 1) {
    throw new TypeError('Invalid QuickFuseIndex: numKeys must be a positive integer')
  }
  if (!(index.counts instanceof Uint32Array) || index.counts.length % numKeys !== 0) {
    throw new TypeError('Invalid QuickFuseIndex: counts length must be a multiple of numKeys')
  }
  let sum = 0
  for (let i = 0; i < index.counts.length; i++) sum += index.counts[i]
  if (!Array.isArray(index.values) || sum !== index.values.length) {
    throw new TypeError(
      `Invalid QuickFuseIndex: sum(counts) (${sum}) does not match values.length (${index.values ? index.values.length : 'missing'})`,
    )
  }
  if (docsLen !== undefined) {
    const expectedDocs = index.counts.length / numKeys
    if (expectedDocs !== docsLen) {
      throw new RangeError(
        `QuickFuseIndex document count (${expectedDocs}) does not match docs length (${docsLen})`,
      )
    }
  }
  if (keysLen !== undefined && keysLen > 0 && numKeys !== keysLen) {
    throw new RangeError(
      `QuickFuseIndex key count (${numKeys}) does not match options.keys length (${keysLen})`,
    )
  }
}

let initialized = false
let initPromise = null
let initOutput = null

/**
 * Initialize the WebAssembly Rust engine. Safe to call multiple times (idempotent).
 * Accepts an optional URL, Request, Response, BufferSource, or WebAssembly.Module.
 * Returns the wasm-bindgen init output (exposing `memory` for linear memory inspection).
 */
export async function init(moduleOrPath) {
  if (initialized) return initOutput
  if (!initPromise) {
    const arg = moduleOrPath !== undefined ? { module_or_path: moduleOrPath } : undefined
    initPromise = initWasm(arg).then((out) => {
      initOutput = out
      initialized = true
      return out
    })
  }
  return initPromise
}

function assertInit() {
  if (!initialized) {
    throw new Error('quickfuse/wasm is not initialized yet. Call `await init()` before using Fuse.')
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

function makeWasmOptions(opts, hasCustomTokenizer = false) {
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
    !!hasCustomTokenizer,
  )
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
  #ignoreDiacritics
  #isFlatString
  #keyIndexByName
  #tokenizer

  static version = '0.2.1-rc.0'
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
    const id = !!options.ignoreDiacritics
    const res = matchSingle(prepare(pattern, id), prepare(text, id), makeWasmOptions(options, false))
    return {
      isMatch: res.isMatch,
      score: res.score,
      indices: mapRangesToOriginal(text, res.indices, res.isAscii, id),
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

  constructor(docs, options = {}, index = undefined) {
    assertInit()
    this.options = { ...DEFAULT_CONFIG, ...options }
    this.#opts = options
    this.#ignoreDiacritics = !!options.ignoreDiacritics
    this.#getFn = options.getFn || defaultGetFn
    this.#sortFn = options.sortFn || null
    this.#shouldSort = options.shouldSort !== false
    this.#matches = !!options.includeMatches
    this.#score = !!options.includeScore
    this.#keys = normalizeKeys(options.keys, this.#getFn)
    this.#keyIndexByName = new Map(this.#keys.map((k, i) => [k.name, i]))
    this.#tokenizer = this.options.useTokenSearch
      ? makeTokenizer(options.tokenize, this.options.isCaseSensitive, this.#ignoreDiacritics)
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
    const id = this.#ignoreDiacritics
    const wo = makeWasmOptions(this.#opts, !!this.#tokenizer)
    if (index instanceof QuickFuseIndex) {
      validateIndex(index, this.#docs.length, this.#keys.length)
      const weights = new Float64Array(this.#keys.length ? this.#keys.map((k) => k.weight) : [1])
      this.#wasm = WasmIndex.fromCsr(
        index.numKeys,
        weights,
        index.counts,
        index.values.map((s) => prepare(s, id)),
        wo,
      )
      this.#isFlatString = false
      if (this.#tokenizer) this.#uploadCustomTokens(index.values)
    } else if (this.#isFlatString) {
      if (!this.#docs.length) {
        this.#wasm = new WasmIndex(1, new Float64Array([1]), wo)
      } else {
        const idx = WasmIndex.fromJoined(prepare(this.#docs.join('\0'), id), wo)
        if (idx.len === this.#docs.length) {
          this.#wasm = idx
        } else {
          idx.free()
          this.#wasm = WasmIndex.fromFlat(
            this.#docs.map((s) => prepare(s, id)),
            makeWasmOptions(this.#opts, !!this.#tokenizer),
          )
        }
      }
      if (this.#tokenizer) this.#uploadCustomTokens(this.#docs)
    } else {
      const { counts, values, numKeys, hasNull } = extractCsr(this.#docs, this.#keys, this.#getFn)
      const weights = new Float64Array(this.#keys.length ? this.#keys.map((k) => k.weight) : [1])
      this.#wasm = hasNull
        ? WasmIndex.fromCsr(
            numKeys,
            weights,
            counts,
            values.map((s) => prepare(s, id)),
            wo,
          )
        : WasmIndex.fromCsrJoined(
            numKeys,
            weights,
            counts,
            prepare(values.join('\0'), id),
            wo,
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
    const id = this.#ignoreDiacritics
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
    const id = this.#ignoreDiacritics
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
          const match = { value, indices: mapRangesToOriginal(value, s.indices, s.isAscii, id) }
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
    const lim = normLimit(limit)
    if (lim === 0 || !this.#wasm) return []
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    if (query != null && typeof query === 'object') {
      const { nodes, root } = this.#compileLogical(query)
      if (root < 0) return []
      return this.#format(this.#wasm.searchLogical(nodes, root, nativeLimit, this.#matches), this.#docs, lim)
    }
    if (typeof query !== 'string' || !query.length) return []
    if (this.#tokenizer) {
      return this.#format(this.#wasm.searchTokens(this.#tokenizer(query), nativeLimit, this.#matches), this.#docs, lim)
    }
    return this.#format(this.#wasm.search(prepare(query, this.#ignoreDiacritics), nativeLimit, this.#matches), this.#docs, lim)
  }

  async searchAsync(query, opts) { return this.search(query, opts) }

  searchBatch(queries, { limit = ALL } = {}) {
    const lim = normLimit(limit)
    if (lim === 0 || !Array.isArray(queries) || !queries.length || !this.#wasm) return []
    if (this.#tokenizer) {
      return queries.map((q) => this.search(q, { limit: lim }))
    }
    const id = this.#ignoreDiacritics
    const prepQueries = queries.map((q) => (typeof q === 'string' ? prepare(q, id) : ''))
    const nativeLimit = this.#sortFn && this.#shouldSort ? ALL : lim
    return this.#wasm.searchBatch(prepQueries, nativeLimit, this.#matches).map((hits) => this.#format(hits, this.#docs, lim))
  }

  async searchBatchAsync(queries, opts) { return this.searchBatch(queries, opts) }

  setCollection(docs, index = undefined) {
    this.#docs = Array.isArray(docs) ? docs.slice() : []
    this.#isFlatString = !this.#keys.length && this.#docs.every((d) => typeof d === 'string')
    this.#buildWasm(index)
  }

  add(doc) {
    if (doc == null || !this.#wasm) return
    const id = this.#ignoreDiacritics
    const docIdx = this.#docs.length
    if (this.#isFlatString && typeof doc === 'string') {
      this.#wasm.addFlat(prepare(doc, id))
      if (this.#tokenizer) this.#wasm.addCustomTokens(docIdx, 0, 0, this.#tokenizer(doc))
    } else {
      this.#isFlatString = false
      const extracted = this.#extractDoc(doc)
      this.#wasm.add(extracted.map((arr) => arr.map((s) => prepare(s, id))))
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
