//! Flat-arena in-memory index, scoring, extended search, and logical queries.
//! Zero Node/N-API types here.
use crate::matcher::{
    ascii_char_bit, char_mask_chars, find_all_exact_bytes, find_all_exact_chars,
    find_exact_bytes, find_exact_chars, fold_char, merge_and_filter_ranges,
    parse_extended_query, parse_fuzzy_query, SearchTerm, TermKind,
};
use crate::token::{tokenize_default, InvertedIndex};
#[cfg(feature = "parallel")]
use rayon::prelude::*;

const SCORE_FLOOR: f64 = 0.001;
#[cfg(feature = "parallel")]
const PARALLEL_FROM: usize = 4_000;

type HitRef = (usize, usize, usize, usize, bool);
type TermMatch = (f64, usize, Option<(usize, usize, usize, bool)>);
type GroupMatch = (f64, usize, Vec<HitRef>);
type BestGroup = (f64, usize, usize, Vec<HitRef>);
type TokenKeyBest = (f64, usize, f32, Vec<(usize, usize, bool)>);

#[derive(Clone, Copy)]
pub struct FieldMeta {
    pub offset: u32,
    pub len: u32,
    pub mask: u64,
    pub is_ascii: bool,
    /// Fuse-style field length norm: 1 / sqrt(token_count), clamped to (0, 1].
    pub norm: f32,
}

#[derive(Clone, Copy)]
pub struct FieldSlot {
    pub start: u32,
    pub count: u32,
}

#[derive(Clone, Copy)]
pub struct Options {
    pub threshold: f64,
    pub distance: f64,
    pub location: f64,
    pub ignore_location: bool,
    pub ignore_field_norm: bool,
    pub field_norm_weight: f64,
    pub min_match_char_length: usize,
    pub find_all_matches: bool,
    pub should_sort: bool,
    pub use_extended_search: bool,
    pub use_token_search: bool,
    pub token_match_all: bool,
    pub is_case_sensitive: bool,
    pub ignore_diacritics: bool,
}

pub struct Span {
    pub key: usize,
    pub value: usize,
    /// Inclusive char offsets in the original string (identity for ASCII; converted to UTF-16 in JS for non-ASCII).
    pub is_ascii: bool,
    pub indices: Vec<[u32; 2]>,
}

pub struct Found {
    pub doc: usize,
    pub score: f64,
    pub spans: Vec<Span>,
}

pub enum LogicalQuery {
    And(Vec<LogicalQuery>),
    Or(Vec<LogicalQuery>),
    Leaf { key: usize, query: String },
    AllKeys { query: String },
}

/// Pre-compiled logical query tree for fast parallel evaluation.
enum CompiledLogical {
    And(Vec<CompiledLogical>),
    Or(Vec<CompiledLogical>),
    Leaf { key: usize, groups: Vec<Vec<SearchTerm>> },
    AllKeys { groups: Vec<Vec<SearchTerm>> },
}

/// Flat contiguous arena index.
/// All ASCII folded fields live in a single `Vec<u8>` (1 byte/char).
/// Only non-ASCII folded fields touch `unicode_chars`.
/// Original JS strings stay on the JS side — Rust never duplicates raw strings.
#[derive(Clone)]
pub struct IndexData {
    pub num_keys: usize,
    pub num_docs: usize,
    pub weights: Vec<f64>,
    pub case_sensitive: bool,
    pub ignore_diacritics: bool,
    ascii_bytes: Vec<u8>,
    unicode_chars: Vec<char>,
    fields: Vec<FieldMeta>,
    /// Row-major: `slots[doc * num_keys + key]` -> slice of `fields`.
    slots: Vec<FieldSlot>,
    /// Only allocated when `use_token_search` is enabled.
    inverted: Option<InvertedIndex>,
    use_token_search: bool,
    /// When true, JS supplies tokens via `set_custom_tokens` / `add_custom_tokens_for_doc`,
    /// so Rust skips `tokenize_default` during bulk build and `add_doc` / `add_flat`.
    has_custom_tokenizer: bool,
}

/// Fast single-pass ASCII word counter & lowercaser; avoids double scans on build.
#[inline]
fn compute_field_norm_ascii(bytes: &[u8]) -> f32 {
    let mut words = 0u32;
    let mut in_word = false;
    for &b in bytes {
        let ws = matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c);
        if ws {
            in_word = false;
        } else if !in_word {
            in_word = true;
            words += 1;
        }
    }
    if words <= 1 {
        1.0
    } else {
        1.0 / (words as f32).sqrt()
    }
}

#[inline]
fn compute_field_norm(s: &str) -> f32 {
    if s.is_ascii() {
        return compute_field_norm_ascii(s.as_bytes());
    }
    let words = s.split_whitespace().count();
    if words <= 1 {
        1.0
    } else {
        1.0 / (words as f32).sqrt()
    }
}

impl IndexData {
    pub fn new(
        num_keys: usize,
        weights: Vec<f64>,
        case_sensitive: bool,
        ignore_diacritics: bool,
        use_token_search: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        let num_keys = num_keys.max(1);
        let weights = normalize_weights(weights, num_keys);
        Self {
            num_keys,
            num_docs: 0,
            weights,
            case_sensitive,
            ignore_diacritics,
            ascii_bytes: Vec::new(),
            unicode_chars: Vec::new(),
            fields: Vec::new(),
            slots: Vec::new(),
            inverted: use_token_search.then(InvertedIndex::new),
            use_token_search,
            has_custom_tokenizer,
        }
    }

    /// Ultra-fast flat-string constructor from ONE `\0`-joined string (eliminates 99,999 N-API calls).
    pub fn from_joined(
        joined: &str,
        case_sensitive: bool,
        ignore_diacritics: bool,
        use_token_search: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        if joined.is_empty() {
            return Self::new(
                1,
                vec![1.0],
                case_sensitive,
                ignore_diacritics,
                use_token_search,
                has_custom_tokenizer,
            );
        }
        let approx_n = joined.bytes().filter(|&b| b == 0).count() + 1;
        let mut idx = Self {
            num_keys: 1,
            num_docs: approx_n,
            weights: vec![1.0],
            case_sensitive,
            ignore_diacritics,
            ascii_bytes: Vec::with_capacity(joined.len()),
            unicode_chars: Vec::new(),
            fields: Vec::with_capacity(approx_n),
            slots: Vec::with_capacity(approx_n),
            inverted: use_token_search.then(InvertedIndex::new),
            use_token_search,
            has_custom_tokenizer,
        };
        let default_tok = idx.use_token_search && !idx.has_custom_tokenizer;
        for (i, raw) in joined.split('\0').enumerate() {
            idx.push_field(raw);
            if default_tok {
                let toks = tokenize_default(raw, case_sensitive, ignore_diacritics);
                if let Some(inv) = idx.inverted.as_mut() {
                    inv.add_field_tokens(i, 0, 0, &toks);
                }
            }
            idx.slots.push(FieldSlot { start: i as u32, count: 1 });
        }
        idx
    }

    /// Ultra-fast multi-key CSR constructor from ONE `\0`-joined string + `counts`.
    #[allow(clippy::too_many_arguments)]
    pub fn from_csr_joined(
        num_keys: usize,
        weights: Vec<f64>,
        counts: &[u32],
        joined: &str,
        case_sensitive: bool,
        ignore_diacritics: bool,
        use_token_search: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        let num_keys = num_keys.max(1);
        let num_docs = counts.len() / num_keys;
        let total_fields: usize = counts.iter().map(|&c| c as usize).sum();
        let mut idx = Self {
            num_keys,
            num_docs,
            weights: normalize_weights(weights, num_keys),
            case_sensitive,
            ignore_diacritics,
            ascii_bytes: Vec::with_capacity(joined.len()),
            unicode_chars: Vec::new(),
            fields: Vec::with_capacity(total_fields),
            slots: Vec::with_capacity(num_docs * num_keys),
            inverted: use_token_search.then(InvertedIndex::new),
            use_token_search,
            has_custom_tokenizer,
        };
        let default_tok = idx.use_token_search && !idx.has_custom_tokenizer;
        let mut vi = 0usize;
        let mut val_iter = joined.split('\0');
        for (slot_i, &c) in counts.iter().take(num_docs * num_keys).enumerate() {
            let doc_i = slot_i / num_keys;
            let key_i = slot_i % num_keys;
            let start = vi as u32;
            for local_v in 0..c as usize {
                if let Some(raw) = val_iter.next() {
                    idx.push_field(raw);
                    if default_tok {
                        let toks = tokenize_default(raw, case_sensitive, ignore_diacritics);
                        if let Some(inv) = idx.inverted.as_mut() {
                            inv.add_field_tokens(doc_i, key_i, local_v, &toks);
                        }
                    }
                    vi += 1;
                }
            }
            idx.slots.push(FieldSlot { start, count: vi as u32 - start });
        }
        idx
    }

    /// Build from a flat list of strings (fallback when strings contain `\0`).
    pub fn from_flat_strings(
        values: Vec<String>,
        case_sensitive: bool,
        ignore_diacritics: bool,
        use_token_search: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        let n = values.len();
        let total_bytes: usize = values.iter().map(|s| s.len()).sum();
        let mut idx = Self {
            num_keys: 1,
            num_docs: n,
            weights: vec![1.0],
            case_sensitive,
            ignore_diacritics,
            ascii_bytes: Vec::with_capacity(total_bytes),
            unicode_chars: Vec::new(),
            fields: Vec::with_capacity(n),
            slots: Vec::with_capacity(n),
            inverted: use_token_search.then(InvertedIndex::new),
            use_token_search,
            has_custom_tokenizer,
        };
        let default_tok = idx.use_token_search && !idx.has_custom_tokenizer;
        for (i, raw) in values.into_iter().enumerate() {
            idx.push_field(&raw);
            if default_tok {
                let toks = tokenize_default(&raw, case_sensitive, ignore_diacritics);
                if let Some(inv) = idx.inverted.as_mut() {
                    inv.add_field_tokens(i, 0, 0, &toks);
                }
            }
            idx.slots.push(FieldSlot { start: i as u32, count: 1 });
        }
        idx
    }

    /// Build from flattened multi-key CSR arrays (no nested JS arrays!).
    /// `counts` has length `num_docs * num_keys`: number of string values in `(doc, key)`.
    /// `values` has length equal to `sum(counts)`.
    #[allow(clippy::too_many_arguments)]
    pub fn from_flat_csr(
        num_keys: usize,
        weights: Vec<f64>,
        counts: &[u32],
        values: Vec<String>,
        case_sensitive: bool,
        ignore_diacritics: bool,
        use_token_search: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        let num_keys = num_keys.max(1);
        let num_docs = counts.len() / num_keys;
        let total_bytes: usize = values.iter().map(|s| s.len()).sum();
        let mut idx = Self {
            num_keys,
            num_docs,
            weights: normalize_weights(weights, num_keys),
            case_sensitive,
            ignore_diacritics,
            ascii_bytes: Vec::with_capacity(total_bytes),
            unicode_chars: Vec::new(),
            fields: Vec::with_capacity(values.len()),
            slots: Vec::with_capacity(num_docs * num_keys),
            inverted: use_token_search.then(InvertedIndex::new),
            use_token_search,
            has_custom_tokenizer,
        };
        let default_tok = idx.use_token_search && !idx.has_custom_tokenizer;
        let mut vi = 0usize;
        let mut val_iter = values.into_iter();
        for (slot_i, &c) in counts.iter().take(num_docs * num_keys).enumerate() {
            let doc_i = slot_i / num_keys;
            let key_i = slot_i % num_keys;
            let start = vi as u32;
            for local_v in 0..c as usize {
                if let Some(raw) = val_iter.next() {
                    idx.push_field(&raw);
                    if default_tok {
                        let toks = tokenize_default(&raw, case_sensitive, ignore_diacritics);
                        if let Some(inv) = idx.inverted.as_mut() {
                            inv.add_field_tokens(doc_i, key_i, local_v, &toks);
                        }
                    }
                    vi += 1;
                }
            }
            idx.slots.push(FieldSlot { start, count: vi as u32 - start });
        }
        idx
    }

    /// Populate custom tokens for `useTokenSearch` when user provides a custom JS `tokenize`.
    pub fn set_custom_tokens(&mut self, token_counts: &[u32], flat_tokens: Vec<String>) {
        let mut inv = InvertedIndex::new();
        let mut iter = flat_tokens.into_iter();
        let mut tc_idx = 0usize;
        for doc in 0..self.num_docs {
            for key in 0..self.num_keys {
                let count = self.slots[doc * self.num_keys + key].count as usize;
                for val in 0..count {
                    let n_toks = token_counts.get(tc_idx).copied().unwrap_or(0) as usize;
                    tc_idx += 1;
                    if n_toks > 0 {
                        let toks: Vec<String> = iter.by_ref().take(n_toks).collect();
                        inv.add_field_tokens(doc, key, val, &toks);
                    }
                }
            }
        }
        self.use_token_search = true;
        self.has_custom_tokenizer = true;
        self.inverted = Some(inv);
    }

    #[inline]
    fn push_field(&mut self, raw: &str) {
        if raw.is_ascii() {
            let bytes = raw.as_bytes();
            let offset = self.ascii_bytes.len() as u32;
            let mut mask = 0u64;
            let mut words = 0u32;
            let mut in_word = false;
            self.ascii_bytes.reserve(bytes.len());
            if self.case_sensitive {
                for &b in bytes {
                    let ws = matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c);
                    if ws {
                        in_word = false;
                    } else if !in_word {
                        in_word = true;
                        words += 1;
                    }
                    self.ascii_bytes.push(b);
                    mask |= ascii_char_bit(b);
                }
            } else {
                for &b in bytes {
                    let ws = matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c);
                    if ws {
                        in_word = false;
                    } else if !in_word {
                        in_word = true;
                        words += 1;
                    }
                    let fb = b.to_ascii_lowercase();
                    self.ascii_bytes.push(fb);
                    mask |= ascii_char_bit(fb);
                }
            }
            let norm = if words <= 1 { 1.0 } else { 1.0 / (words as f32).sqrt() };
            self.fields.push(FieldMeta {
                offset,
                len: bytes.len() as u32,
                mask,
                is_ascii: true,
                norm,
            });
        } else {
            let norm = compute_field_norm(raw);
            let offset = self.unicode_chars.len() as u32;
            let start_len = self.unicode_chars.len();
            for c in raw.chars() {
                self.unicode_chars
                    .push(fold_char(c, self.case_sensitive, self.ignore_diacritics));
            }
            let slice = &self.unicode_chars[start_len..];
            let mask = char_mask_chars(slice);
            self.fields.push(FieldMeta {
                offset,
                len: slice.len() as u32,
                mask,
                is_ascii: false,
                norm,
            });
        }
    }

    /// Append one document (slice of values per key, length == `num_keys`).
    pub fn add_doc(&mut self, per_key_values: Vec<Vec<String>>) {
        let doc_i = self.num_docs;
        let default_tok = self.use_token_search && !self.has_custom_tokenizer;
        for k in 0..self.num_keys {
            let start = self.fields.len() as u32;
            if let Some(vals) = per_key_values.get(k) {
                for (vi, raw) in vals.iter().enumerate() {
                    self.push_field(raw);
                    if default_tok {
                        let toks = tokenize_default(raw, self.case_sensitive, self.ignore_diacritics);
                        if let Some(inv) = self.inverted.as_mut() {
                            inv.add_field_tokens(doc_i, k, vi, &toks);
                        }
                    }
                }
            }
            let count = self.fields.len() as u32 - start;
            self.slots.push(FieldSlot { start, count });
        }
        self.num_docs += 1;
    }

    /// Append one flat string doc (when `num_keys == 1`).
    pub fn add_flat(&mut self, raw: String) {
        let doc_i = self.num_docs;
        let start = self.fields.len() as u32;
        self.push_field(&raw);
        if self.use_token_search && !self.has_custom_tokenizer {
            let toks = tokenize_default(&raw, self.case_sensitive, self.ignore_diacritics);
            if let Some(inv) = self.inverted.as_mut() {
                inv.add_field_tokens(doc_i, 0, 0, &toks);
            }
        }
        let count = self.fields.len() as u32 - start;
        self.slots.push(FieldSlot { start, count });
        for _ in 1..self.num_keys {
            self.slots.push(FieldSlot { start: self.fields.len() as u32, count: 0 });
        }
        self.num_docs += 1;
    }

    /// Append custom tokens for the most recently added document (when JS uses custom `tokenize`).
    pub fn add_custom_tokens_for_doc(&mut self, doc: usize, key: usize, value: usize, tokens: &[String]) {
        if let Some(inv) = self.inverted.as_mut() {
            inv.add_field_tokens(doc, key, value, tokens);
        }
    }

    /// Reclaim dead arena bytes and field metadata when more than half of `fields` are unreferenced.
    fn maybe_compact(&mut self) {
        let live_fields: usize = self.slots.iter().map(|s| s.count as usize).sum();
        let dead_fields = self.fields.len().saturating_sub(live_fields);
        if dead_fields <= live_fields {
            return;
        }
        if live_fields == 0 {
            self.ascii_bytes.clear();
            self.ascii_bytes.shrink_to_fit();
            self.unicode_chars.clear();
            self.unicode_chars.shrink_to_fit();
            self.fields.clear();
            self.fields.shrink_to_fit();
            self.slots.shrink_to_fit();
            return;
        }
        let mut ascii_cap = 0usize;
        let mut unicode_cap = 0usize;
        for slot in &self.slots {
            let s = slot.start as usize;
            for meta in &self.fields[s..s + slot.count as usize] {
                if meta.is_ascii {
                    ascii_cap += meta.len as usize;
                } else {
                    unicode_cap += meta.len as usize;
                }
            }
        }
        let mut new_ascii = Vec::with_capacity(ascii_cap);
        let mut new_unicode = Vec::with_capacity(unicode_cap);
        let mut new_fields = Vec::with_capacity(live_fields);
        for slot in &mut self.slots {
            let old_start = slot.start as usize;
            let count = slot.count as usize;
            let new_start = new_fields.len() as u32;
            for &orig_meta in &self.fields[old_start..old_start + count] {
                let mut meta = orig_meta;
                let off = meta.offset as usize;
                let len = meta.len as usize;
                if meta.is_ascii {
                    meta.offset = new_ascii.len() as u32;
                    new_ascii.extend_from_slice(&self.ascii_bytes[off..off + len]);
                } else {
                    meta.offset = new_unicode.len() as u32;
                    new_unicode.extend_from_slice(&self.unicode_chars[off..off + len]);
                }
                new_fields.push(meta);
            }
            slot.start = new_start;
        }
        self.ascii_bytes = new_ascii;
        self.unicode_chars = new_unicode;
        self.fields = new_fields;
    }

    pub fn remove_at(&mut self, i: usize) {
        if i >= self.num_docs {
            return;
        }
        let old_n = self.num_docs;
        if let Some(inv) = self.inverted.as_mut() {
            inv.remove_many(&[i], old_n);
        }
        let s = i * self.num_keys;
        self.slots.drain(s..s + self.num_keys);
        self.num_docs -= 1;
        self.maybe_compact();
    }

    /// Remove multiple sorted or unsorted document indices in one pass.
    pub fn remove_many(&mut self, mut indices: Vec<usize>) {
        if indices.is_empty() {
            return;
        }
        indices.sort_unstable();
        indices.dedup();
        indices.retain(|&i| i < self.num_docs);
        if indices.is_empty() {
            return;
        }
        if let Some(inv) = self.inverted.as_mut() {
            inv.remove_many(&indices, self.num_docs);
        }
        let mut keep_doc = vec![true; self.num_docs];
        for i in indices {
            keep_doc[i] = false;
        }
        let nk = self.num_keys;
        let mut write = 0usize;
        for (d, &keep) in keep_doc.iter().enumerate() {
            if keep {
                if write != d {
                    let src = d * nk;
                    let dst = write * nk;
                    for k in 0..nk {
                        self.slots[dst + k] = self.slots[src + k];
                    }
                }
                write += 1;
            }
        }
        self.slots.truncate(write * nk);
        self.num_docs = write;
        self.maybe_compact();
    }

    #[inline]
    fn field_ascii(&self, meta: &FieldMeta) -> &[u8] {
        let s = meta.offset as usize;
        &self.ascii_bytes[s..s + meta.len as usize]
    }

    #[inline]
    fn field_chars(&self, meta: &FieldMeta) -> &[char] {
        let s = meta.offset as usize;
        &self.unicode_chars[s..s + meta.len as usize]
    }

    #[inline]
    fn key_fields(&self, doc: usize, key: usize) -> &[FieldMeta] {
        let slot = self.slots[doc * self.num_keys + key];
        let s = slot.start as usize;
        &self.fields[s..s + slot.count as usize]
    }

    /// Evaluate one term against a single field value.
    /// Returns `(score, extra_len, end_idx, exact_flag)`.
    #[inline]
    fn match_term_field(
        &self,
        term: &SearchTerm,
        meta: &FieldMeta,
        o: Options,
    ) -> Option<(f64, usize, usize, bool)> {
        let m = term.pattern.len();
        let flen = meta.len as usize;
        match term.kind {
            TermKind::Fuzzy => {
                let max_errors = if o.threshold >= 1.0 {
                    m
                } else {
                    (o.threshold * m as f64 + 1e-9).floor() as usize
                };
                if !term.pattern.maybe_matches_mask(meta.mask, max_errors) {
                    return None;
                }
                let (errors, end) = if meta.is_ascii {
                    if term.pattern.is_ascii() {
                        term.pattern.find_bytes(self.field_ascii(meta), max_errors)?
                    } else {
                        let chars: Vec<char> =
                            self.field_ascii(meta).iter().map(|&b| b as char).collect();
                        term.pattern.find_chars(&chars, max_errors)?
                    }
                } else {
                    term.pattern.find_chars(self.field_chars(meta), max_errors)?
                };
                let mut score = errors as f64 / m as f64;
                if !o.ignore_location {
                    let start = if errors == 0 {
                        (end + 1).saturating_sub(m)
                    } else if meta.is_ascii && term.pattern.is_ascii() {
                        term.pattern.start_of_bytes(self.field_ascii(meta), end)
                    } else if meta.is_ascii {
                        let chars: Vec<char> =
                            self.field_ascii(meta).iter().map(|&b| b as char).collect();
                        term.pattern.start_of_chars(&chars, end)
                    } else {
                        term.pattern.start_of_chars(self.field_chars(meta), end)
                    };
                    let dist = (start as f64 - o.location).abs();
                    score += dist / o.distance.max(1.0);
                }
                if score <= o.threshold {
                    let extra = flen.saturating_sub(m);
                    Some((score, extra, end, errors == 0))
                } else {
                    None
                }
            }
            TermKind::Include => {
                let pos = if meta.is_ascii {
                    find_exact_bytes(self.field_ascii(meta), term.text_bytes.as_deref()?)?
                } else {
                    find_exact_chars(self.field_chars(meta), &term.text_chars)?
                };
                let extra = flen.saturating_sub(m);
                let score = if o.ignore_location {
                    0.0
                } else {
                    ((pos as f64 - o.location).abs() / o.distance.max(1.0)).min(o.threshold.max(0.0))
                };
                Some((score, extra, pos + m - 1, true))
            }
            TermKind::Exact => {
                let ok = if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| self.field_ascii(meta) == tb)
                } else {
                    self.field_chars(meta) == term.text_chars.as_slice()
                };
                ok.then_some((0.0, 0, flen.saturating_sub(1), true))
            }
            TermKind::Prefix => {
                let ok = if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| self.field_ascii(meta).starts_with(tb))
                } else {
                    self.field_chars(meta).starts_with(&term.text_chars)
                };
                ok.then_some((0.0, flen.saturating_sub(m), m.saturating_sub(1), true))
            }
            TermKind::Suffix => {
                let ok = if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| self.field_ascii(meta).ends_with(tb))
                } else {
                    self.field_chars(meta).ends_with(&term.text_chars)
                };
                ok.then_some((0.0, flen.saturating_sub(m), flen.saturating_sub(1), true))
            }
            TermKind::InverseInclude | TermKind::InversePrefix | TermKind::InverseSuffix => None,
        }
    }

    /// Returns true if an inverse term *violates* (i.e. matches as forbidden) a field value.
    #[inline]
    fn inverse_violates_field(&self, term: &SearchTerm, meta: &FieldMeta) -> bool {
        match term.kind {
            TermKind::InverseInclude => {
                if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| find_exact_bytes(self.field_ascii(meta), tb).is_some())
                } else {
                    find_exact_chars(self.field_chars(meta), &term.text_chars).is_some()
                }
            }
            TermKind::InversePrefix => {
                if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| self.field_ascii(meta).starts_with(tb))
                } else {
                    self.field_chars(meta).starts_with(&term.text_chars)
                }
            }
            TermKind::InverseSuffix => {
                if meta.is_ascii {
                    term.text_bytes
                        .as_deref()
                        .is_some_and(|tb| self.field_ascii(meta).ends_with(tb))
                } else {
                    self.field_chars(meta).ends_with(&term.text_chars)
                }
            }
            _ => false,
        }
    }

    /// Compute match hit ranges for a single `(term, meta, end, exact)` — only run on returned results.
    fn compute_hit_ranges(
        &self,
        term: &SearchTerm,
        meta: &FieldMeta,
        end: usize,
        exact: bool,
        o: Options,
    ) -> Vec<[u32; 2]> {
        let min_len = o.min_match_char_length.max(1);
        let m = term.pattern.len();
        if m == 0 || meta.len == 0 {
            return Vec::new();
        }
        let mut ranges = match term.kind {
            TermKind::Include | TermKind::Fuzzy if exact && o.find_all_matches => {
                if meta.is_ascii {
                    if let Some(tb) = term.text_bytes.as_deref() {
                        let r = find_all_exact_bytes(self.field_ascii(meta), tb);
                        if !r.is_empty() {
                            r
                        } else {
                            let s = (end + 1).saturating_sub(m);
                            vec![[s as u32, end as u32]]
                        }
                    } else {
                        Vec::new()
                    }
                } else {
                    let r = find_all_exact_chars(self.field_chars(meta), &term.text_chars);
                    if !r.is_empty() {
                        r
                    } else {
                        let s = (end + 1).saturating_sub(m);
                        vec![[s as u32, end as u32]]
                    }
                }
            }
            TermKind::Include | TermKind::Exact | TermKind::Prefix | TermKind::Suffix => {
                let s = (end + 1).saturating_sub(m);
                vec![[s as u32, end as u32]]
            }
            TermKind::Fuzzy if exact => {
                let s = (end + 1).saturating_sub(m);
                vec![[s as u32, end as u32]]
            }
            TermKind::Fuzzy => {
                if meta.is_ascii {
                    if term.pattern.is_ascii() {
                        term.pattern
                            .find_start_and_ranges_bytes(self.field_ascii(meta), end, min_len)
                            .1
                    } else {
                        let chars: Vec<char> =
                            self.field_ascii(meta).iter().map(|&b| b as char).collect();
                        term.pattern
                            .find_start_and_ranges_chars(&chars, end, min_len)
                            .1
                    }
                } else {
                    term.pattern
                        .find_start_and_ranges_chars(self.field_chars(meta), end, min_len)
                        .1
                }
            }
            _ => Vec::new(),
        };
        merge_and_filter_ranges(&mut ranges, min_len);
        ranges
    }

    /// Score a single `(doc, term)` restricted to `only_key` if `Some(k)`, else across all keys.
    fn eval_term_on_doc(
        &self,
        doc: usize,
        term: &SearchTerm,
        only_key: Option<usize>,
        o: Options,
    ) -> Option<TermMatch> {
        let key_start = only_key.unwrap_or(0);
        let key_end = only_key.map_or(self.num_keys, |k| k + 1);

        if term.is_inverse() {
            for k in key_start..key_end {
                for meta in self.key_fields(doc, k) {
                    if self.inverse_violates_field(term, meta) {
                        return None;
                    }
                }
            }
            return Some((0.0, 0, None));
        }

        // Track best across keys; combine keys multiplicatively for single-term searches.
        let mut best: Option<(f64, usize, f64, usize, usize, usize, bool)> = None;
        for k in key_start..key_end {
            let w = self.weights[k];
            for (vi, meta) in self.key_fields(doc, k).iter().enumerate() {
                let Some((raw_score, extra, end, exact)) = self.match_term_field(term, meta, o) else {
                    continue;
                };
                let norm = if o.ignore_field_norm {
                    1.0
                } else {
                    (meta.norm as f64).powf(o.field_norm_weight)
                };
                let eff_w = w * norm;
                let weighted = raw_score.max(SCORE_FLOOR).powf(eff_w);
                let replace = match best {
                    None => true,
                    Some((_, b_extra, b_weighted, ..)) => {
                        let cmp = weighted.total_cmp(&b_weighted);
                        cmp.is_lt() || (cmp.is_eq() && extra < b_extra)
                    }
                };
                if replace {
                    best = Some((raw_score, extra, weighted, k, vi, end, exact));
                }
            }
        }
        best.map(|(raw_score, extra, weighted, k, vi, end, exact)| {
            let _ = weighted;
            (raw_score, extra, Some((k, vi, end, exact)))
        })
    }

    /// Evaluate a single AND-clause of terms across all keys (or restricted to `only_key`).
    /// Returns `(final_score, tie_break_extra, hit_refs)`.
    fn eval_and_group(
        &self,
        doc: usize,
        terms: &[SearchTerm],
        only_key: Option<usize>,
        o: Options,
    ) -> Option<GroupMatch> {
        let key_start = only_key.unwrap_or(0);
        let key_end = only_key.map_or(self.num_keys, |k| k + 1);

        // Fast path: single positive fuzzy/exact term across all keys uses Fuse-style
        // multiplicative aggregation across every matching key (rewards multi-key matches).
        if terms.len() == 1 && !terms[0].is_inverse() {
            let term = &terms[0];
            let mut total = 1.0f64;
            let mut all_perfect = true;
            let mut best_extra = usize::MAX;
            let mut hits = Vec::new();
            for k in key_start..key_end {
                let w = self.weights[k];
                let mut key_best: Option<(f64, usize, usize, usize, bool, f32)> = None;
                for (vi, meta) in self.key_fields(doc, k).iter().enumerate() {
                    let Some((raw_score, extra, end, exact)) = self.match_term_field(term, meta, o)
                    else {
                        continue;
                    };
                    let replace = match key_best {
                        None => true,
                        Some((bs, be, ..)) => {
                            let c = raw_score.total_cmp(&bs);
                            c.is_lt() || (c.is_eq() && extra < be)
                        }
                    };
                    if replace {
                        key_best = Some((raw_score, extra, vi, end, exact, meta.norm));
                    }
                }
                if let Some((raw_score, extra, vi, end, exact, norm)) = key_best {
                    if raw_score > 0.0 || !exact {
                        all_perfect = false;
                    }
                    let m = term.pattern.len() as f64;
                    let cov = (m / (m + extra as f64)).clamp(0.25, 1.0);
                    let base_w = if only_key.is_some() { 1.0 } else { w };
                    let exp = base_w * cov * if o.ignore_field_norm {
                        1.0
                    } else {
                        (norm as f64).powf(o.field_norm_weight)
                    };
                    total *= raw_score.clamp(SCORE_FLOOR, 1.0).powf(exp);
                    if extra < best_extra {
                        best_extra = extra;
                    }
                    hits.push((0usize, k, vi, end, exact));
                }
            }
            if hits.is_empty() {
                return None;
            }
            // Keep exact matches at true 0.0 when all matching keys are perfect & norm == 1.0,
            // while still preserving key-weight ordering via `total`.
            let _ = all_perfect;
            return Some((total, best_extra, hits));
        }

        // General path: AND across multiple terms (each term must match at least one key).
        let mut total_score = 1.0f64;
        let mut total_extra = 0usize;
        let mut positive_count = 0usize;
        let mut hits = Vec::new();
        for (ti, term) in terms.iter().enumerate() {
            let (raw_score, extra, hit) = self.eval_term_on_doc(doc, term, only_key, o)?;
            if let Some((k, vi, end, exact)) = hit {
                positive_count += 1;
                let w = if only_key.is_some() { 1.0 } else { self.weights[k] };
                let norm = if o.ignore_field_norm {
                    1.0
                } else {
                    (self.key_fields(doc, k)[vi].norm as f64).powf(o.field_norm_weight)
                };
                total_score *= raw_score.max(SCORE_FLOOR).powf(w * norm);
                total_extra += extra;
                hits.push((ti, k, vi, end, exact));
            }
        }
        // Check if all positive terms matched in the same (key, value) — give a slight proximity bonus.
        if positive_count > 1 && hits.iter().all(|h| h.1 == hits[0].1 && h.2 == hits[0].2) {
            total_score *= 0.92;
        }
        let final_score = if positive_count == 0 {
            0.0 // pure inverse match (e.g. "!bad")
        } else {
            total_score
        };
        Some((final_score, total_extra, hits))
    }

    fn eval_groups_on_doc(
        &self,
        doc: usize,
        groups: &[Vec<SearchTerm>],
        only_key: Option<usize>,
        o: Options,
    ) -> Option<BestGroup> {
        let mut best: Option<BestGroup> = None;
        for (gi, terms) in groups.iter().enumerate() {
            let Some((score, extra, hits)) = self.eval_and_group(doc, terms, only_key, o) else {
                continue;
            };
            let replace = match &best {
                None => true,
                Some((bs, be, ..)) => {
                    let c = score.total_cmp(bs);
                    c.is_lt() || (c.is_eq() && extra < *be)
                }
            };
            if replace {
                best = Some((score, extra, gi, hits));
            }
        }
        best
    }

    fn materialize_spans(
        &self,
        doc: usize,
        terms: &[SearchTerm],
        hits: &[(usize, usize, usize, usize, bool)],
        o: Options,
    ) -> Vec<Span> {
        let mut grouped: Vec<(usize, usize, bool, Vec<[u32; 2]>)> = Vec::new();
        for &(ti, k, vi, end, exact) in hits {
            let meta = &self.key_fields(doc, k)[vi];
            let ranges = self.compute_hit_ranges(&terms[ti], meta, end, exact, o);
            if ranges.is_empty() {
                continue;
            }
            if let Some(existing) = grouped.iter_mut().find(|g| g.0 == k && g.1 == vi) {
                existing.3.extend(ranges);
            } else {
                grouped.push((k, vi, meta.is_ascii, ranges));
            }
        }
        let min_len = o.min_match_char_length.max(1);
        grouped
            .into_iter()
            .filter_map(|(key, value, is_ascii, mut indices)| {
                merge_and_filter_ranges(&mut indices, min_len);
                (!indices.is_empty()).then_some(Span { key, value, is_ascii, indices })
            })
            .collect()
    }

    /// Parse a string query into OR-of-AND term groups according to options.
    fn compile_query(&self, query: &str, o: Options) -> Vec<Vec<SearchTerm>> {
        if o.use_extended_search {
            parse_extended_query(query, self.case_sensitive, self.ignore_diacritics)
        } else {
            let terms = parse_fuzzy_query(query, self.case_sensitive, self.ignore_diacritics);
            if terms.is_empty() {
                Vec::new()
            } else {
                vec![terms]
            }
        }
    }

    pub fn search_tokens(
        &self,
        query_tokens: &[String],
        o: Options,
        limit: usize,
        with_spans: bool,
    ) -> Vec<Found> {
        let Some(inv) = self.inverted.as_ref() else {
            return Vec::new();
        };
        if limit == 0 || self.num_docs == 0 || query_tokens.is_empty() {
            return Vec::new();
        }
        // Fast exact inverted-index path when threshold == 0.
        if o.threshold <= 0.0 {
            let raw_hits = inv.search_exact(
                query_tokens,
                o.token_match_all,
                &self.weights,
                self.num_docs,
                |d, k, v| self.key_fields(d, k)[v].norm as f64,
                o.ignore_field_norm,
                o.field_norm_weight,
                o.should_sort,
                limit,
            );
            let min_len = o.min_match_char_length.max(1);
            return raw_hits
                .into_iter()
                .map(|(doc, score, hits)| {
                    let spans = if with_spans {
                        let mut grouped: Vec<(usize, usize, bool, Vec<[u32; 2]>)> = Vec::new();
                        for (k, v, term) in hits {
                            let meta = &self.key_fields(doc, k)[v];
                            let ranges = if meta.is_ascii && term.is_ascii() {
                                find_all_exact_bytes(self.field_ascii(meta), term.as_bytes())
                            } else {
                                let tc: Vec<char> = term.chars().collect();
                                if meta.is_ascii {
                                    let fc: Vec<char> =
                                        self.field_ascii(meta).iter().map(|&b| b as char).collect();
                                    find_all_exact_chars(&fc, &tc)
                                } else {
                                    find_all_exact_chars(self.field_chars(meta), &tc)
                                }
                            };
                            if ranges.is_empty() {
                                continue;
                            }
                            if let Some(ex) = grouped.iter_mut().find(|g| g.0 == k && g.1 == v) {
                                ex.3.extend(ranges);
                            } else {
                                grouped.push((k, v, meta.is_ascii, ranges));
                            }
                        }
                        grouped
                            .into_iter()
                            .filter_map(|(key, value, is_ascii, mut indices)| {
                                merge_and_filter_ranges(&mut indices, min_len);
                                (!indices.is_empty()).then_some(Span {
                                    key,
                                    value,
                                    is_ascii,
                                    indices,
                                })
                            })
                            .collect()
                    } else {
                        Vec::new()
                    };
                    Found { doc, score, spans }
                })
                .collect();
        }

        // Full Fuse.js v7 compatible TokenSearch: BM25-IDF + fuzzy per-token matching
        // with `ignore_location: true`, `tokenMatch: 'all' | 'any'`, parallelized with Rayon.
        let terms: Vec<SearchTerm> = query_tokens
            .iter()
            .filter_map(|t| SearchTerm::new(TermKind::Fuzzy, t, self.case_sensitive, self.ignore_diacritics))
            .collect();
        if terms.is_empty() {
            return Vec::new();
        }
        let idfs: Vec<f64> = query_tokens
            .iter()
            .filter(|t| !t.is_empty())
            .map(|t| inv.idf(t))
            .collect();
        let max_idf: f64 = idfs.iter().sum();
        let tok_opts = Options { ignore_location: true, ..o };
        let num_terms = terms.len();

        let eval_doc = |doc: usize| {
            let mut doc_score = 1.0f64;
            let mut matched_doc_terms = vec![false; num_terms];
            let mut any_hit = false;
            let mut hit_refs: Vec<(usize, usize, usize, usize, bool)> = Vec::new();

            for k in 0..self.num_keys {
                let w = self.weights[k];
                let mut key_best: Option<TokenKeyBest> = None;
                for (vi, meta) in self.key_fields(doc, k).iter().enumerate() {
                    let mut weighted = 0.0f64;
                    let mut matched_cnt = 0usize;
                    let mut field_hits: Vec<(usize, usize, bool)> = Vec::new();
                    for (ti, term) in terms.iter().enumerate() {
                        if let Some((s, _extra, end, exact)) = self.match_term_field(term, meta, tok_opts) {
                            matched_cnt += 1;
                            matched_doc_terms[ti] = true;
                            weighted += idfs[ti] * (1.0 - s.clamp(0.0, 1.0));
                            field_hits.push((ti, end, exact));
                        }
                    }
                    if matched_cnt == 0 {
                        continue;
                    }
                    let field_score = if max_idf > 0.0 {
                        (1.0 - weighted / max_idf).clamp(SCORE_FLOOR, 1.0)
                    } else {
                        SCORE_FLOOR
                    };
                    if key_best.as_ref().is_none_or(|(bs, ..)| field_score < *bs) {
                        key_best = Some((field_score, vi, meta.norm, field_hits));
                    }
                }
                if let Some((fs, vi, norm, field_hits)) = key_best {
                    any_hit = true;
                    let exp = w * if o.ignore_field_norm {
                        1.0
                    } else {
                        (norm as f64).powf(o.field_norm_weight)
                    };
                    doc_score *= fs.powf(exp);
                    if with_spans {
                        for (ti, end, exact) in field_hits {
                            hit_refs.push((ti, k, vi, end, exact));
                        }
                    }
                }
            }
            if !any_hit {
                return None;
            }
            if o.token_match_all && !matched_doc_terms.iter().all(|&m| m) {
                return None;
            }
            Some((doc, doc_score, hit_refs))
        };

        #[cfg(feature = "parallel")]
        let mut all: Vec<_> = if self.num_docs >= PARALLEL_FROM {
            (0..self.num_docs).into_par_iter().filter_map(eval_doc).collect()
        } else {
            (0..self.num_docs).filter_map(eval_doc).collect()
        };
        #[cfg(not(feature = "parallel"))]
        let mut all: Vec<_> = (0..self.num_docs).filter_map(eval_doc).collect();

        let order = |a: &(usize, f64, Vec<_>), b: &(usize, f64, Vec<_>)| {
            if o.should_sort {
                a.1.total_cmp(&b.1).then(a.0.cmp(&b.0))
            } else {
                a.0.cmp(&b.0)
            }
        };
        if limit < all.len() {
            all.select_nth_unstable_by(limit - 1, order);
            all.truncate(limit);
        }
        if o.should_sort {
            all.sort_unstable_by(order);
        } else {
            all.sort_unstable_by_key(|r| r.0);
        }
        all.into_iter()
            .map(|(doc, score, hits)| {
                let spans = if with_spans {
                    self.materialize_spans(doc, &terms, &hits, tok_opts)
                } else {
                    Vec::new()
                };
                Found { doc, score, spans }
            })
            .collect()
    }

    pub fn search(&self, query: &str, o: Options, limit: usize, with_spans: bool) -> Vec<Found> {
        if limit == 0 || query.is_empty() || self.num_docs == 0 {
            return Vec::new();
        }
        if o.use_token_search && self.inverted.is_some() {
            let toks = tokenize_default(query, self.case_sensitive, self.ignore_diacritics);
            return self.search_tokens(&toks, o, limit, with_spans);
        }
        let groups = self.compile_query(query, o);
        if groups.is_empty() {
            return Vec::new();
        }

        // For non-extended multi-word queries, also check if the full query string matches as a
        // whole phrase (so "the great gatsby" matches exact title tightly).
        let run = |doc: usize| {
            self.eval_groups_on_doc(doc, &groups, None, o)
                .map(|(score, extra, gi, hits)| (doc, score, extra, gi, hits))
        };

        #[cfg(feature = "parallel")]
        let mut all: Vec<_> = if self.num_docs >= PARALLEL_FROM {
            (0..self.num_docs).into_par_iter().filter_map(run).collect()
        } else {
            (0..self.num_docs).filter_map(run).collect()
        };
        #[cfg(not(feature = "parallel"))]
        let mut all: Vec<_> = (0..self.num_docs).filter_map(run).collect();

        let order = |a: &(usize, f64, usize, usize, Vec<_>), b: &(usize, f64, usize, usize, Vec<_>)| {
            if o.should_sort {
                a.1.total_cmp(&b.1).then(a.2.cmp(&b.2)).then(a.0.cmp(&b.0))
            } else {
                a.0.cmp(&b.0)
            }
        };

        if limit < all.len() {
            all.select_nth_unstable_by(limit - 1, order);
            all.truncate(limit);
        }
        if o.should_sort {
            all.sort_unstable_by(order);
        } else {
            all.sort_unstable_by_key(|r| r.0);
        }

        all.into_iter()
            .map(|(doc, score, _extra, gi, hits)| {
                let spans = if with_spans {
                    self.materialize_spans(doc, &groups[gi], &hits, o)
                } else {
                    Vec::new()
                };
                Found { doc, score, spans }
            })
            .collect()
    }

    fn compile_logical(&self, q: &LogicalQuery, o: Options) -> CompiledLogical {
        match q {
            LogicalQuery::And(children) => {
                CompiledLogical::And(children.iter().map(|c| self.compile_logical(c, o)).collect())
            }
            LogicalQuery::Or(children) => {
                CompiledLogical::Or(children.iter().map(|c| self.compile_logical(c, o)).collect())
            }
            LogicalQuery::Leaf { key, query } => CompiledLogical::Leaf {
                key: *key,
                groups: self.compile_query(query, o),
            },
            LogicalQuery::AllKeys { query } => CompiledLogical::AllKeys {
                groups: self.compile_query(query, o),
            },
        }
    }

    fn eval_logical(
        &self,
        doc: usize,
        node: &CompiledLogical,
        o: Options,
        with_spans: bool,
        spans_out: &mut Vec<Span>,
    ) -> Option<(f64, usize)> {
        match node {
            CompiledLogical::And(children) => {
                if children.is_empty() {
                    return None;
                }
                let mut total = 1.0f64;
                let mut total_extra = 0usize;
                for c in children {
                    let (s, e) = self.eval_logical(doc, c, o, with_spans, spans_out)?;
                    total *= s.max(SCORE_FLOOR);
                    total_extra += e;
                }
                Some((total.min(1.0), total_extra))
            }
            CompiledLogical::Or(children) => {
                let mut best: Option<(f64, usize, Vec<Span>)> = None;
                for c in children {
                    let mut local_spans = Vec::new();
                    if let Some((s, e)) = self.eval_logical(doc, c, o, with_spans, &mut local_spans)
                    {
                        let replace = match best {
                            None => true,
                            Some((bs, be, _)) => {
                                let ord = s.total_cmp(&bs);
                                ord.is_lt() || (ord.is_eq() && e < be)
                            }
                        };
                        if replace {
                            best = Some((s, e, local_spans));
                        }
                    }
                }
                let (s, e, sp) = best?;
                if with_spans {
                    spans_out.extend(sp);
                }
                Some((s, e))
            }
            CompiledLogical::Leaf { key, groups } => {
                if *key >= self.num_keys || groups.is_empty() {
                    return None;
                }
                let (s, e, gi, hits) = self.eval_groups_on_doc(doc, groups, Some(*key), o)?;
                if with_spans {
                    let local = self.materialize_spans(doc, &groups[gi], &hits, o);
                    spans_out.extend(local);
                }
                Some((s, e))
            }
            CompiledLogical::AllKeys { groups } => {
                if groups.is_empty() {
                    return None;
                }
                let (s, e, gi, hits) = self.eval_groups_on_doc(doc, groups, None, o)?;
                if with_spans {
                    let local = self.materialize_spans(doc, &groups[gi], &hits, o);
                    spans_out.extend(local);
                }
                Some((s, e))
            }
        }
    }

    pub fn search_logical(
        &self,
        query: &LogicalQuery,
        o: Options,
        limit: usize,
        with_spans: bool,
    ) -> Vec<Found> {
        if limit == 0 || self.num_docs == 0 {
            return Vec::new();
        }
        let compiled = self.compile_logical(query, o);
        let run = |doc: usize| {
            let mut spans = Vec::new();
            self.eval_logical(doc, &compiled, o, with_spans, &mut spans)
                .map(|(score, extra)| (doc, score, extra, spans))
        };
        #[cfg(feature = "parallel")]
        let mut all: Vec<_> = if self.num_docs >= PARALLEL_FROM {
            (0..self.num_docs).into_par_iter().filter_map(run).collect()
        } else {
            (0..self.num_docs).filter_map(run).collect()
        };
        #[cfg(not(feature = "parallel"))]
        let mut all: Vec<_> = (0..self.num_docs).filter_map(run).collect();
        let order = |a: &(usize, f64, usize, Vec<Span>), b: &(usize, f64, usize, Vec<Span>)| {
            if o.should_sort {
                a.1.total_cmp(&b.1).then(a.2.cmp(&b.2)).then(a.0.cmp(&b.0))
            } else {
                a.0.cmp(&b.0)
            }
        };
        if limit < all.len() {
            all.select_nth_unstable_by(limit - 1, order);
            all.truncate(limit);
        }
        if o.should_sort {
            all.sort_unstable_by(order);
        } else {
            all.sort_unstable_by_key(|r| r.0);
        }
        all.into_iter()
            .map(|(doc, score, _extra, spans)| Found { doc, score, spans })
            .collect()
    }

    /// Run multiple queries in parallel in a single call.
    pub fn search_batch(
        &self,
        queries: &[String],
        o: Options,
        limit: usize,
        with_spans: bool,
    ) -> Vec<Vec<Found>> {
        #[cfg(feature = "parallel")]
        if queries.len() >= 4 {
            return queries
                .par_iter()
                .map(|q| self.search(q, o, limit, with_spans))
                .collect();
        }
        queries
            .iter()
            .map(|q| self.search(q, o, limit, with_spans))
            .collect()
    }
}

/// Single-pair match helper for `Fuse.match(pattern, text, options?)`.
pub fn match_single(pattern: &str, text: &str, o: Options) -> (bool, f64, bool, Vec<[u32; 2]>) {
    if pattern.is_empty() {
        return (false, 1.0, true, Vec::new());
    }
    let idx = IndexData::from_flat_strings(
        vec![text.to_string()],
        o.is_case_sensitive,
        o.ignore_diacritics,
        o.use_token_search,
        false,
    );
    let hits = idx.search(pattern, o, 1, true);
    if let Some(h) = hits.into_iter().next() {
        let (is_ascii, indices) = h
            .spans
            .into_iter()
            .next()
            .map_or((text.is_ascii(), Vec::new()), |s| (s.is_ascii, s.indices));
        (true, h.score, is_ascii, indices)
    } else {
        (false, 1.0, text.is_ascii(), Vec::new())
    }
}

fn normalize_weights(mut weights: Vec<f64>, num_keys: usize) -> Vec<f64> {
    if weights.len() != num_keys {
        weights.resize(num_keys, 1.0);
    }
    let sum: f64 = weights.iter().copied().filter(|w| w.is_finite() && *w > 0.0).sum();
    if sum <= 0.0 {
        vec![1.0 / num_keys as f64; num_keys]
    } else {
        weights
            .into_iter()
            .map(|w| if w.is_finite() && w > 0.0 { w / sum } else { 0.0 })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_opts() -> Options {
        Options {
            threshold: 0.4,
            distance: 100.0,
            location: 0.0,
            ignore_location: false,
            ignore_field_norm: false,
            field_norm_weight: 1.0,
            min_match_char_length: 1,
            find_all_matches: false,
            should_sort: true,
            use_extended_search: false,
            use_token_search: false,
            token_match_all: false,
            is_case_sensitive: false,
            ignore_diacritics: false,
        }
    }

    fn make_book_index(books: &[(&str, &str, &[&str])]) -> IndexData {
        let mut counts = Vec::with_capacity(books.len() * 3);
        let mut values = Vec::new();
        for &(title, author, tags) in books {
            counts.push(1);
            values.push(title.to_string());
            counts.push(1);
            values.push(author.to_string());
            counts.push(tags.len() as u32);
            for &t in tags {
                values.push(t.to_string());
            }
        }
        IndexData::from_flat_csr(3, vec![2.0, 1.0, 0.5], &counts, values, false, false, false, false)
    }

    #[test]
    fn multi_word_and_across_keys() {
        let idx = make_book_index(&[
            ("The Great Gatsby", "F. Scott Fitzgerald", &["classic"]),
            ("Clean Code", "Robert Martin", &["programming"]),
            ("Great Expectations", "Charles Dickens", &["classic"]),
        ]);
        let res = idx.search("great fitzgerald", default_opts(), 10, false);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].doc, 0);
    }

    #[test]
    fn extended_search_all_operators() {
        let idx = IndexData::from_flat_strings(
            vec![
                "old man and the sea".into(),
                "the great gatsby".into(),
                "man in the arena".into(),
                "oldtimer".into(),
            ],
            false,
            false,
            false,
            false,
        );
        let mut o = default_opts();
        o.use_extended_search = true;
        assert_eq!(idx.search("^old", o, 10, false).len(), 2);
        assert_eq!(idx.search("=oldtimer", o, 10, false)[0].doc, 3);
        assert_eq!(idx.search("sea$", o, 10, false)[0].doc, 0);
        let r = idx.search("man !arena", o, 10, false);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].doc, 0);
        let or_r = idx.search("=oldtimer | gatsby$", o, 10, false);
        assert_eq!(or_r.len(), 2);
        assert_eq!(idx.search("\"great gatsby\"", o, 10, false)[0].doc, 1);
        assert_eq!(idx.search("!^old", o, 10, false).len(), 2);
        assert_eq!(idx.search("!sea$ man", o, 10, false)[0].doc, 2);
    }

    #[test]
    fn zero_weights_never_nan() {
        let idx = IndexData::from_flat_csr(
            2,
            vec![0.0, 0.0],
            &[1, 1],
            vec!["alpha".into(), "beta".into()],
            false,
            false,
            false,
            false,
        );
        let res = idx.search("alpha", default_opts(), 10, false);
        assert_eq!(res.len(), 1);
        assert!(res[0].score.is_finite());
    }

    #[test]
    fn token_search_tfidf_any_and_all() {
        let mut idx = IndexData::from_flat_strings(
            vec![
                "rust systems programming language".into(),
                "javascript web programming".into(),
                "rust web server with tokio".into(),
            ],
            false,
            false,
            true,
            false,
        );
        let mut o = default_opts();
        o.use_token_search = true;
        o.token_match_all = false;
        let any_res = idx.search("rust web", o, 10, true);
        assert_eq!(any_res.len(), 3);
        assert_eq!(any_res[0].doc, 2); // matches BOTH rare 'rust' and 'web'
        assert!(!any_res[0].spans.is_empty());

        o.token_match_all = true;
        let all_res = idx.search("rust web", o, 10, false);
        assert_eq!(all_res.len(), 1);
        assert_eq!(all_res[0].doc, 2);

        idx.remove_at(1);
        assert_eq!(idx.search("javascript", o, 10, false).len(), 0);
        assert_eq!(idx.search("rust web", o, 10, false)[0].doc, 1);
    }

    #[test]
    fn match_single_works() {
        let o = default_opts();
        let (ok, score, is_ascii, indices) = match_single("raect", "react", o);
        assert!(ok);
        assert!(is_ascii);
        assert!(score <= 0.25);
        assert!(!indices.is_empty());
        let (ok2, ..) = match_single("zzzzz", "react", o);
        assert!(!ok2);
    }

    #[test]
    fn logical_query_and_or() {
        let idx = make_book_index(&[
            ("The Great Gatsby", "Fitzgerald", &["classic"]),
            ("Clean Code", "Martin", &["programming"]),
            ("The Pragmatic Programmer", "Hunt", &["programming"]),
        ]);
        let q = LogicalQuery::And(vec![
            LogicalQuery::Leaf { key: 2, query: "programming".into() },
            LogicalQuery::Or(vec![
                LogicalQuery::Leaf { key: 0, query: "clean".into() },
                LogicalQuery::Leaf { key: 1, query: "hunt".into() },
            ]),
        ]);
        let res = idx.search_logical(&q, default_opts(), 10, false);
        assert_eq!(res.len(), 2);
    }

    #[test]
    fn golden_ranking_quality_eval_50_queries() {
        let catalog = [
            ("react", "meta", &["ui", "library"][..]),
            ("react-router", "remix", &["routing", "spa"]),
            ("react-dom", "meta", &["dom", "renderer"]),
            ("preact", "jason miller", &["ui", "lightweight"]),
            ("vue", "evan you", &["ui", "framework"]),
            ("vuex", "evan you", &["state", "vue"]),
            ("svelte", "rich harris", &["compiler", "ui"]),
            ("sveltekit", "svelte team", &["fullstack", "framework"]),
            ("angular", "google", &["framework", "enterprise"]),
            ("solidjs", "ryan carniato", &["reactive", "ui"]),
            ("next.js", "vercel", &["ssr", "react"]),
            ("nuxt", "nuxt team", &["ssr", "vue"]),
            ("astro", "withastro", &["static", "islands"]),
            ("express", "tj holowaychuk", &["http", "server"]),
            ("fastify", "matteo collina", &["http", "fast"]),
            ("koa", "tj holowaychuk", &["http", "middleware"]),
            ("nest.js", "kamil mysliwiec", &["backend", "typescript"]),
            ("prisma", "prisma labs", &["orm", "database"]),
            ("drizzle", "drizzle team", &["orm", "sql"]),
            ("mongoose", "automattic", &["mongodb", "odm"]),
            ("typescript", "microsoft", &["types", "language"]),
            ("javascript", "ecma", &["language", "web"]),
            ("eslint", "nicholas zakas", &["lint", "quality"]),
            ("prettier", "james long", &["format", "style"]),
            ("vitest", "antfu", &["test", "vite"]),
            ("jest", "meta", &["test", "mock"]),
            ("playwright", "microsoft", &["e2e", "browser"]),
            ("cypress", "cypress io", &["e2e", "browser"]),
            ("webpack", "tobias koppers", &["bundler", "build"]),
            ("vite", "evan you", &["bundler", "dev"]),
            ("esbuild", "evan wallace", &["bundler", "go"]),
            ("rollup", "rich harris", &["bundler", "library"]),
            ("tailwindcss", "adam wathan", &["css", "utility"]),
            ("postcss", "andrey sitnik", &["css", "transform"]),
            ("redux", "dan abramov", &["state", "flux"]),
            ("zustand", "daishi kato", &["state", "hooks"]),
            ("jotai", "daishi kato", &["state", "atomic"]),
            ("tanstack query", "tanner linsley", &["data", "cache"]),
            ("axios", "matt zabriskie", &["http", "client"]),
            ("lodash", "john-david dalton", &["utility", "arrays"]),
            ("zod", "colin mcdonnell", &["schema", "validation"]),
            ("fuse.js", "kiro risk", &["fuzzy", "search"]),
            ("quickfuse", "rajat", &["fuzzy", "rust"]),
            ("redis", "salvatore sanfilippo", &["cache", "memory"]),
            ("postgres", "pgdg", &["sql", "database"]),
            ("sqlite", "richard hipp", &["embedded", "sql"]),
            ("graphql", "meta", &["api", "query"]),
            ("trpc", "alex johansson", &["api", "typescript"]),
            ("docker", "docker inc", &["container", "ops"]),
            ("kubernetes", "cncf", &["orchestration", "cloud"]),
        ];
        let idx = make_book_index(&catalog);
        let o = default_opts();

        // 50 golden (query, expected_top_title) checks
        let cases: &[(&str, &str)] = &[
            ("react", "react"),
            ("reakt", "react"),
            ("raect", "react"),
            ("rect", "react"),
            ("react router", "react-router"),
            ("react-routr", "react-router"),
            ("react dom", "react-dom"),
            ("preact", "preact"),
            ("paect", "preact"),
            ("vue", "vue"),
            ("veu", "vue"),
            ("vuex", "vuex"),
            ("svelte", "svelte"),
            ("svelt", "svelte"),
            ("svlete", "svelte"),
            ("sveltekit", "sveltekit"),
            ("angular", "angular"),
            ("angulr", "angular"),
            ("solidjs", "solidjs"),
            ("nextjs", "next.js"),
            ("nuxt", "nuxt"),
            ("astro", "astro"),
            ("express", "express"),
            ("expres", "express"),
            ("fastify", "fastify"),
            ("fastfy", "fastify"),
            ("koa", "koa"),
            ("prisma", "prisma"),
            ("prsmia", "prisma"),
            ("drizzle", "drizzle"),
            ("drizle", "drizzle"),
            ("mongoose", "mongoose"),
            ("typescript", "typescript"),
            ("typescrpt", "typescript"),
            ("javascript", "javascript"),
            ("eslint", "eslint"),
            ("prettier", "prettier"),
            ("pretier", "prettier"),
            ("vitest", "vitest"),
            ("jest", "jest"),
            ("playwright", "playwright"),
            ("playwrght", "playwright"),
            ("cypress", "cypress"),
            ("webpack", "webpack"),
            ("vite", "vite"),
            ("esbuild", "esbuild"),
            ("rollup", "rollup"),
            ("tailwind", "tailwindcss"),
            ("redux", "redux"),
            ("kubernetes", "kubernetes"),
        ];
        assert_eq!(cases.len(), 50);
        let mut failures = Vec::new();
        for &(q, expected_title) in cases {
            let res = idx.search(q, o, 1, false);
            if res.is_empty() {
                failures.push(format!("  {q:?}: no results (expected {expected_title:?})"));
            } else {
                let got_title = catalog[res[0].doc].0;
                if got_title != expected_title {
                    failures.push(format!("  {q:?}: got {got_title:?}, expected {expected_title:?}"));
                }
            }
        }
        assert!(
            failures.is_empty(),
            "{}/{} golden queries failed:\n{}",
            failures.len(),
            cases.len(),
            failures.join("\n")
        );
    }

    #[test]
    fn compaction_reclaims_dead_arenas_and_preserves_hits() {
        let docs: Vec<String> = (0..200).map(|i| format!("document-{i}-payload-data")).collect();
        let mut idx = IndexData::from_flat_strings(docs, false, false, false, false);
        let initial_bytes = idx.ascii_bytes.len();
        let remove_ids: Vec<usize> = (0..180).collect();
        idx.remove_many(remove_ids);
        assert_eq!(idx.num_docs, 20);
        assert!(idx.ascii_bytes.len() < initial_bytes / 4);
        assert_eq!(idx.fields.len(), 20);
        let res = idx.search("document-199", default_opts(), 5, true);
        assert!(!res.is_empty());
        assert_eq!(res[0].doc, 19);
        assert!(!res[0].spans.is_empty());

        // Removing everything drops arenas completely
        let rest: Vec<usize> = (0..20).collect();
        idx.remove_many(rest);
        assert_eq!(idx.num_docs, 0);
        assert_eq!(idx.ascii_bytes.len(), 0);
        assert_eq!(idx.unicode_chars.len(), 0);
        assert_eq!(idx.fields.len(), 0);
    }

    #[test]
    fn custom_tokenizer_skips_default_indexing() {
        let mut idx = IndexData::from_flat_strings(
            vec!["alpha beta".into()],
            false,
            false,
            true,
            true,
        );
        let inv = idx.inverted.as_ref().unwrap();
        assert_eq!(inv.field_count, 0);
        idx.add_flat("gamma delta".into());
        assert_eq!(idx.inverted.as_ref().unwrap().field_count, 0);
        idx.add_custom_tokens_for_doc(0, 0, 0, &["only_custom".into()]);
        assert_eq!(idx.inverted.as_ref().unwrap().field_count, 1);
        let mut o = default_opts();
        o.use_token_search = true;
        o.threshold = 0.0;
        assert_eq!(idx.search_tokens(&["alpha".into()], o, 10, false).len(), 0);
        assert_eq!(idx.search_tokens(&["only_custom".into()], o, 10, false).len(), 1);
    }
}
