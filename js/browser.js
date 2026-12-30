'use strict'
// Pure-JS zero-dependency Fuse.js-compatible fallback for browsers, edge runtimes,
// and platforms without a pre-built native Rust binary.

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

/** Normalize text to NFC (or strip diacritics when enabled), skipping pure ASCII strings. */
function prepare(s, ignoreDiacritics) {
  if (!NON_ASCII_RE.test(s)) return s
  return ignoreDiacritics ? stripDiacritics(s) : s.normalize('NFC')
}

/** Fuse.js v7.5.0-compatible limit normalization (NaN, Infinity, -1 return all). */
function normLimit(limit) {
  if (typeof limit !== 'number' || !(limit > -1)) return ALL
  return Math.min(Math.ceil(limit), ALL) || 0
}

/**
 * Map inclusive code-point ranges in `prepare(orig, ignoreDiacritics)` back to
 * inclusive UTF-16 code-unit ranges in `orig`.
 */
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
  const out = prepare(s, ignoreDiacritics)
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
  const p = Array.from(foldStr(pattern, cs, id))
  const t = Array.from(foldStr(text, cs, id))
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
  const isAscii = !NON_ASCII_RE.test(text)
  const indices = mapRangesToOriginal(text, [start, hit.end], isAscii, id)
  return { isMatch: true, score: Math.max(0.001, score), indices }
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

function assertBrowserSupported(options, index) {
  if (options && options.useExtendedSearch) {
    throw new Error(
      'quickfuse browser fallback (js/browser.js) does not support useExtendedSearch. Import quickfuse/wasm and call await init() for full Rust feature parity.',
    )
  }
  if (index !== undefined) {
    throw new Error(
      'quickfuse browser fallback (js/browser.js) does not support pre-built QuickFuseIndex. Import quickfuse/wasm and call await init() for full Rust feature parity.',
    )
  }
}

class BrowserFuse {
  static version = '0.2.1-rc.0'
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
      const idx = new QuickFuseIndex({ ...parsed, keys: normalizeKeys(parsed.keys, getFn) })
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
    assertBrowserSupported(options, index)
    this.options = { ...DEFAULT_CONFIG, ...options }
    this._getFn = options.getFn || defaultGetFn
    this._keys = normalizeKeys(options.keys, this._getFn)
    this._docs = Array.isArray(docs) ? docs.slice() : []
    this._tokenizer = makeTokenizer(options.tokenize, this.options.isCaseSensitive, this.options.ignoreDiacritics)
  }

  get size() { return this._docs.length }
  getIndex() { return BrowserFuse.createIndex(this._keys, this._docs, { getFn: this._getFn }) }
  setCollection(docs, index = undefined) {
    assertBrowserSupported(null, index)
    this._docs = Array.isArray(docs) ? docs.slice() : []
  }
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

  search(query, { limit = ALL } = {}) {
    if (query != null && typeof query === 'object') {
      throw new Error(
        'quickfuse browser fallback (js/browser.js) does not support logical queries ($and/$or/$path). Import quickfuse/wasm and call await init() for full Rust feature parity.',
      )
    }
    const lim = normLimit(limit)
    if (lim === 0 || !this._docs.length) return []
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
    if (this.options.shouldSort) {
      if (this.options.sortFn) {
        hits.sort((a, b) => this.options.sortFn(
          { idx: a.refIndex, refIndex: a.refIndex, item: a.item, score: a.score ?? 0, matches: a.matches },
          { idx: b.refIndex, refIndex: b.refIndex, item: b.item, score: b.score ?? 0, matches: b.matches },
        ))
      } else {
        hits.sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || a.refIndex - b.refIndex)
      }
    }
    return lim < hits.length ? hits.slice(0, lim) : hits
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
module.exports.NON_DECOMPOSABLE_MAP = NON_DECOMPOSABLE_MAP
module.exports.NON_DECOMPOSABLE_RE = NON_DECOMPOSABLE_RE
module.exports.stripDiacritics = stripDiacritics
module.exports.prepare = prepare
module.exports.normLimit = normLimit
module.exports.mapRangesToOriginal = mapRangesToOriginal
module.exports.validateIndex = validateIndex
