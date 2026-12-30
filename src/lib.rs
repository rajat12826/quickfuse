//! Thin native (N-API) and WebAssembly (wasm-bindgen) binding layers.
//! All matching and ranking logic lives in pure-Rust index.rs, matcher.rs, and token.rs.
mod index;
mod matcher;
mod token;

#[cfg(feature = "wasm")]
mod wasm;

#[cfg(feature = "napi")]
mod native_api {
use crate::index::{self, Found, IndexData, LogicalQuery, Options};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::{Arc, Mutex};

#[napi(object)]
#[derive(Clone, Copy)]
pub struct NativeOptions {
    pub threshold: f64,
    pub distance: f64,
    pub location: f64,
    pub ignore_location: bool,
    pub ignore_field_norm: bool,
    pub field_norm_weight: f64,
    pub min_match_char_length: u32,
    pub find_all_matches: bool,
    pub should_sort: bool,
    pub use_extended_search: bool,
    pub use_token_search: bool,
    pub token_match_all: bool,
    pub is_case_sensitive: bool,
    pub ignore_diacritics: bool,
    pub has_custom_tokenizer: bool,
}

impl From<NativeOptions> for Options {
    fn from(o: NativeOptions) -> Self {
        Self {
            threshold: o.threshold,
            distance: o.distance,
            location: o.location,
            ignore_location: o.ignore_location,
            ignore_field_norm: o.ignore_field_norm,
            field_norm_weight: o.field_norm_weight,
            min_match_char_length: o.min_match_char_length as usize,
            find_all_matches: o.find_all_matches,
            should_sort: o.should_sort,
            use_extended_search: o.use_extended_search,
            use_token_search: o.use_token_search,
            token_match_all: o.token_match_all,
            is_case_sensitive: o.is_case_sensitive,
            ignore_diacritics: o.ignore_diacritics,
        }
    }
}

#[napi(object)]
pub struct NativeSpan {
    pub key: u32,
    pub value: u32,
    pub is_ascii: bool,
    /// Flat `[start0, end0, start1, end1, ...]` inclusive char offsets.
    pub indices: Vec<u32>,
}

#[napi(object)]
pub struct NativeHit {
    pub doc: u32,
    pub score: f64,
    pub spans: Vec<NativeSpan>,
}

#[napi(object)]
pub struct NativeMatchResult {
    pub is_match: bool,
    pub score: f64,
    pub is_ascii: bool,
    pub indices: Vec<u32>,
}

/// Flat node representation for logical queries (`$and`, `$or`, leaf field query, all-keys leaf).
/// `kind`: 0 = Leaf (single key), 1 = And, 2 = Or, 3 = AllKeys (raw string expression).
#[napi(object)]
pub struct NativeLogicalNode {
    pub kind: u32,
    pub key: u32,
    pub query: String,
    pub children: Vec<u32>,
}

fn to_native_hit(f: Found) -> NativeHit {
    NativeHit {
        doc: f.doc as u32,
        score: f.score,
        spans: f
            .spans
            .into_iter()
            .map(|s| {
                let mut flat = Vec::with_capacity(s.indices.len() * 2);
                for [a, b] in s.indices {
                    flat.push(a);
                    flat.push(b);
                }
                NativeSpan {
                    key: s.key as u32,
                    value: s.value as u32,
                    is_ascii: s.is_ascii,
                    indices: flat,
                }
            })
            .collect(),
    }
}

fn build_logical(nodes: &[NativeLogicalNode], idx: usize) -> Option<LogicalQuery> {
    let n = nodes.get(idx)?;
    match n.kind {
        0 => Some(LogicalQuery::Leaf {
            key: n.key as usize,
            query: n.query.clone(),
        }),
        1 => Some(LogicalQuery::And(
            n.children
                .iter()
                .filter_map(|&c| build_logical(nodes, c as usize))
                .collect(),
        )),
        2 => Some(LogicalQuery::Or(
            n.children
                .iter()
                .filter_map(|&c| build_logical(nodes, c as usize))
                .collect(),
        )),
        3 => Some(LogicalQuery::AllKeys {
            query: n.query.clone(),
        }),
        _ => None,
    }
}

/// Static single-pair matcher for `Fuse.match(pattern, text, options)`.
#[napi]
pub fn match_single(pattern: String, text: String, o: NativeOptions) -> NativeMatchResult {
    let (is_match, score, is_ascii, pairs) = index::match_single(&pattern, &text, o.into());
    let mut indices = Vec::with_capacity(pairs.len() * 2);
    for [a, b] in pairs {
        indices.push(a);
        indices.push(b);
    }
    NativeMatchResult {
        is_match,
        score,
        is_ascii,
        indices,
    }
}

pub struct SearchTask {
    data: Arc<IndexData>,
    query: String,
    options: Options,
    limit: usize,
    spans: bool,
}

impl Task for SearchTask {
    type Output = Vec<NativeHit>;
    type JsValue = Vec<NativeHit>;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(self
            .data
            .search(&self.query, self.options, self.limit, self.spans)
            .into_iter()
            .map(to_native_hit)
            .collect())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct SearchTokensTask {
    data: Arc<IndexData>,
    tokens: Vec<String>,
    options: Options,
    limit: usize,
    spans: bool,
}

impl Task for SearchTokensTask {
    type Output = Vec<NativeHit>;
    type JsValue = Vec<NativeHit>;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(self
            .data
            .search_tokens(&self.tokens, self.options, self.limit, self.spans)
            .into_iter()
            .map(to_native_hit)
            .collect())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct SearchBatchTask {
    data: Arc<IndexData>,
    queries: Vec<String>,
    options: Options,
    limit: usize,
    spans: bool,
}

impl Task for SearchBatchTask {
    type Output = Vec<Vec<NativeHit>>;
    type JsValue = Vec<Vec<NativeHit>>;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(self
            .data
            .search_batch(&self.queries, self.options, self.limit, self.spans)
            .into_iter()
            .map(|hits| hits.into_iter().map(to_native_hit).collect())
            .collect())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct SearchLogicalTask {
    data: Arc<IndexData>,
    nodes: Vec<NativeLogicalNode>,
    root: usize,
    options: Options,
    limit: usize,
    spans: bool,
}

impl Task for SearchLogicalTask {
    type Output = Vec<NativeHit>;
    type JsValue = Vec<NativeHit>;

    fn compute(&mut self) -> Result<Self::Output> {
        let Some(tree) = build_logical(&self.nodes, self.root) else {
            return Ok(Vec::new());
        };
        Ok(self
            .data
            .search_logical(&tree, self.options, self.limit, self.spans)
            .into_iter()
            .map(to_native_hit)
            .collect())
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Thread-safe native index wrapper.
/// Wrapping `Arc<IndexData>` in a `Mutex` lets every method take `&self` so concurrent
/// `searchAsync` + `add` / `remove` / `removeAt` NEVER hit napi-rs mutable-borrow conflicts.
/// The mutex is held only for the ~10ns `Arc::clone` on search calls; searches run lock-free.
#[napi]
pub struct NativeIndex {
    data: Mutex<Arc<IndexData>>,
    options: Options,
}

#[napi]
impl NativeIndex {
    #[napi(constructor)]
    pub fn new(num_keys: u32, weights: Vec<f64>, o: NativeOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: Mutex::new(Arc::new(IndexData::new(
                num_keys as usize,
                weights,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ))),
            options,
        }
    }

    /// Ultra-fast flat-string constructor from one `\0`-joined string (single N-API transfer).
    #[napi(factory)]
    pub fn from_joined(joined: String, o: NativeOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: Mutex::new(Arc::new(IndexData::from_joined(
                &joined,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ))),
            options,
        }
    }

    /// Ultra-fast multi-key CSR constructor from one `\0`-joined string + `counts`.
    #[napi(factory)]
    pub fn from_csr_joined(
        num_keys: u32,
        weights: Vec<f64>,
        counts: Uint32Array,
        joined: String,
        o: NativeOptions,
    ) -> Self {
        let options: Options = o.into();
        Self {
            data: Mutex::new(Arc::new(IndexData::from_csr_joined(
                num_keys as usize,
                weights,
                counts.as_ref(),
                &joined,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ))),
            options,
        }
    }

    /// Ultra-fast constructor for string arrays (single JS array crosses N-API).
    #[napi(factory)]
    pub fn from_flat(values: Vec<String>, o: NativeOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: Mutex::new(Arc::new(IndexData::from_flat_strings(
                values,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ))),
            options,
        }
    }

    /// Fast multi-key constructor using flat CSR arrays (zero nested JS arrays).
    #[napi(factory)]
    pub fn from_csr(
        num_keys: u32,
        weights: Vec<f64>,
        counts: Uint32Array,
        values: Vec<String>,
        o: NativeOptions,
    ) -> Self {
        let options: Options = o.into();
        Self {
            data: Mutex::new(Arc::new(IndexData::from_flat_csr(
                num_keys as usize,
                weights,
                counts.as_ref(),
                values,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ))),
            options,
        }
    }

    fn snapshot(&self) -> Arc<IndexData> {
        self.data.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Replace the inverted index using custom JS-tokenized fields.
    #[napi]
    pub fn set_custom_tokens(&self, token_counts: Uint32Array, flat_tokens: Vec<String>) {
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).set_custom_tokens(token_counts.as_ref(), flat_tokens);
    }

    /// Append custom tokens for a specific `(doc, key, value)` field.
    #[napi]
    pub fn add_custom_tokens(&self, doc: u32, key: u32, value: u32, tokens: Vec<String>) {
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).add_custom_tokens_for_doc(
            doc as usize,
            key as usize,
            value as usize,
            &tokens,
        );
    }

    #[napi(getter)]
    pub fn len(&self) -> u32 {
        self.snapshot().num_docs as u32
    }

    #[napi(getter)]
    pub fn is_empty(&self) -> bool {
        self.snapshot().num_docs == 0
    }

    #[napi]
    pub fn search(&self, query: String, limit: u32, spans: bool) -> Vec<NativeHit> {
        self.snapshot()
            .search(&query, self.options, limit as usize, spans)
            .into_iter()
            .map(to_native_hit)
            .collect()
    }

    /// Runs on the libuv thread pool against a snapshot of the index.
    #[napi]
    pub fn search_async(&self, query: String, limit: u32, spans: bool) -> AsyncTask<SearchTask> {
        AsyncTask::new(SearchTask {
            data: self.snapshot(),
            query,
            options: self.options,
            limit: limit as usize,
            spans,
        })
    }

    #[napi]
    pub fn search_tokens(&self, tokens: Vec<String>, limit: u32, spans: bool) -> Vec<NativeHit> {
        self.snapshot()
            .search_tokens(&tokens, self.options, limit as usize, spans)
            .into_iter()
            .map(to_native_hit)
            .collect()
    }

    #[napi]
    pub fn search_tokens_async(
        &self,
        tokens: Vec<String>,
        limit: u32,
        spans: bool,
    ) -> AsyncTask<SearchTokensTask> {
        AsyncTask::new(SearchTokensTask {
            data: self.snapshot(),
            tokens,
            options: self.options,
            limit: limit as usize,
            spans,
        })
    }

    /// Runs multiple queries in parallel in one native call.
    #[napi]
    pub fn search_batch(
        &self,
        queries: Vec<String>,
        limit: u32,
        spans: bool,
    ) -> Vec<Vec<NativeHit>> {
        self.snapshot()
            .search_batch(&queries, self.options, limit as usize, spans)
            .into_iter()
            .map(|hits| hits.into_iter().map(to_native_hit).collect())
            .collect()
    }

    #[napi]
    pub fn search_batch_async(
        &self,
        queries: Vec<String>,
        limit: u32,
        spans: bool,
    ) -> AsyncTask<SearchBatchTask> {
        AsyncTask::new(SearchBatchTask {
            data: self.snapshot(),
            queries,
            options: self.options,
            limit: limit as usize,
            spans,
        })
    }

    /// Evaluate a Fuse.js logical query tree (`$and`, `$or`, field leaf, all-keys string leaf).
    #[napi]
    pub fn search_logical(
        &self,
        nodes: Vec<NativeLogicalNode>,
        root: u32,
        limit: u32,
        spans: bool,
    ) -> Vec<NativeHit> {
        let Some(tree) = build_logical(&nodes, root as usize) else {
            return Vec::new();
        };
        self.snapshot()
            .search_logical(&tree, self.options, limit as usize, spans)
            .into_iter()
            .map(to_native_hit)
            .collect()
    }

    #[napi]
    pub fn search_logical_async(
        &self,
        nodes: Vec<NativeLogicalNode>,
        root: u32,
        limit: u32,
        spans: bool,
    ) -> AsyncTask<SearchLogicalTask> {
        AsyncTask::new(SearchLogicalTask {
            data: self.snapshot(),
            nodes,
            root: root as usize,
            options: self.options,
            limit: limit as usize,
            spans,
        })
    }

    #[napi]
    pub fn add(&self, doc: Vec<Vec<String>>) {
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).add_doc(doc);
    }

    #[napi]
    pub fn add_flat(&self, value: String) {
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).add_flat(value);
    }

    #[napi]
    pub fn remove_at(&self, i: u32) {
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).remove_at(i as usize);
    }

    #[napi]
    pub fn remove_many(&self, indices: Uint32Array) {
        let idx: Vec<usize> = indices.as_ref().iter().map(|&i| i as usize).collect();
        let mut guard = self.data.lock().unwrap_or_else(|e| e.into_inner());
        Arc::make_mut(&mut guard).remove_many(idx);
    }
}
}

#[cfg(feature = "napi")]
pub use native_api::*;
