//! Thin WebAssembly (wasm-bindgen) binding layer.
//! Zero serde dependency — uses js-sys directly to keep the .wasm binary tiny and fast.
use crate::index::{self, Found, IndexData, LogicalQuery, Options};
use js_sys::{Array, Object, Reflect, Uint32Array};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
#[derive(Clone, Copy)]
pub struct WasmOptions {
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

#[wasm_bindgen]
impl WasmOptions {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        threshold: f64,
        distance: f64,
        location: f64,
        ignore_location: bool,
        ignore_field_norm: bool,
        field_norm_weight: f64,
        min_match_char_length: u32,
        find_all_matches: bool,
        should_sort: bool,
        use_extended_search: bool,
        use_token_search: bool,
        token_match_all: bool,
        is_case_sensitive: bool,
        ignore_diacritics: bool,
        has_custom_tokenizer: bool,
    ) -> Self {
        Self {
            threshold,
            distance,
            location,
            ignore_location,
            ignore_field_norm,
            field_norm_weight,
            min_match_char_length,
            find_all_matches,
            should_sort,
            use_extended_search,
            use_token_search,
            token_match_all,
            is_case_sensitive,
            ignore_diacritics,
            has_custom_tokenizer,
        }
    }
}

impl From<WasmOptions> for Options {
    fn from(o: WasmOptions) -> Self {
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

#[inline]
fn set_prop(obj: &Object, key: &str, val: &JsValue) {
    let _ = Reflect::set(obj, &JsValue::from_str(key), val);
}

fn hits_to_js(hits: Vec<Found>) -> Array {
    let out = Array::new_with_length(hits.len() as u32);
    for (i, f) in hits.into_iter().enumerate() {
        let obj = Object::new();
        set_prop(&obj, "doc", &JsValue::from_f64(f.doc as f64));
        set_prop(&obj, "score", &JsValue::from_f64(f.score));
        let spans = Array::new_with_length(f.spans.len() as u32);
        for (si, s) in f.spans.into_iter().enumerate() {
            let sp = Object::new();
            set_prop(&sp, "key", &JsValue::from_f64(s.key as f64));
            set_prop(&sp, "value", &JsValue::from_f64(s.value as f64));
            set_prop(&sp, "isAscii", &JsValue::from_bool(s.is_ascii));
            let mut flat = Vec::with_capacity(s.indices.len() * 2);
            for [a, b] in s.indices {
                flat.push(a);
                flat.push(b);
            }
            let arr = Uint32Array::from(flat.as_slice());
            set_prop(&sp, "indices", &arr.into());
            spans.set(si as u32, sp.into());
        }
        set_prop(&obj, "spans", &spans.into());
        out.set(i as u32, obj.into());
    }
    out
}

fn js_array_to_strings(arr: &Array) -> Vec<String> {
    let n = arr.length();
    let mut out = Vec::with_capacity(n as usize);
    for i in 0..n {
        if let Some(s) = arr.get(i).as_string() {
            out.push(s);
        } else {
            out.push(String::new());
        }
    }
    out
}

fn js_logical_to_tree(nodes: &Array, idx: u32) -> Option<LogicalQuery> {
    let val = nodes.get(idx);
    if !val.is_object() {
        return None;
    }
    let kind = Reflect::get(&val, &JsValue::from_str("kind"))
        .ok()
        .and_then(|v| v.as_f64())
        .unwrap_or(-1.0) as u32;
    match kind {
        0 => {
            let key = Reflect::get(&val, &JsValue::from_str("key"))
                .ok()
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0) as usize;
            let query = Reflect::get(&val, &JsValue::from_str("query"))
                .ok()
                .and_then(|v| v.as_string())
                .unwrap_or_default();
            Some(LogicalQuery::Leaf { key, query })
        }
        1 | 2 => {
            let children_val = Reflect::get(&val, &JsValue::from_str("children")).ok()?;
            let children_arr = Array::from(&children_val);
            let mut children = Vec::with_capacity(children_arr.length() as usize);
            for i in 0..children_arr.length() {
                if let Some(ci) = children_arr.get(i).as_f64() {
                    if let Some(node) = js_logical_to_tree(nodes, ci as u32) {
                        children.push(node);
                    }
                }
            }
            if kind == 1 {
                Some(LogicalQuery::And(children))
            } else {
                Some(LogicalQuery::Or(children))
            }
        }
        3 => {
            let query = Reflect::get(&val, &JsValue::from_str("query"))
                .ok()
                .and_then(|v| v.as_string())
                .unwrap_or_default();
            Some(LogicalQuery::AllKeys { query })
        }
        _ => None,
    }
}

#[wasm_bindgen(js_name = matchSingle)]
pub fn match_single(pattern: &str, text: &str, o: WasmOptions) -> Object {
    let (is_match, score, is_ascii, pairs) = index::match_single(pattern, text, o.into());
    let mut flat = Vec::with_capacity(pairs.len() * 2);
    for [a, b] in pairs {
        flat.push(a);
        flat.push(b);
    }
    let obj = Object::new();
    set_prop(&obj, "isMatch", &JsValue::from_bool(is_match));
    set_prop(&obj, "score", &JsValue::from_f64(score));
    set_prop(&obj, "isAscii", &JsValue::from_bool(is_ascii));
    set_prop(&obj, "indices", &Uint32Array::from(flat.as_slice()).into());
    obj
}

#[wasm_bindgen]
pub struct WasmIndex {
    data: IndexData,
    options: Options,
}

#[wasm_bindgen]
impl WasmIndex {
    #[wasm_bindgen(constructor)]
    pub fn new(num_keys: u32, weights: &[f64], o: WasmOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: IndexData::new(
                num_keys as usize,
                weights.to_vec(),
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ),
            options,
        }
    }

    #[wasm_bindgen(js_name = fromJoined)]
    pub fn from_joined(joined: &str, o: WasmOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: IndexData::from_joined(
                joined,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ),
            options,
        }
    }

    #[wasm_bindgen(js_name = fromCsrJoined)]
    pub fn from_csr_joined(
        num_keys: u32,
        weights: &[f64],
        counts: &[u32],
        joined: &str,
        o: WasmOptions,
    ) -> Self {
        let options: Options = o.into();
        Self {
            data: IndexData::from_csr_joined(
                num_keys as usize,
                weights.to_vec(),
                counts,
                joined,
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ),
            options,
        }
    }

    #[wasm_bindgen(js_name = fromFlat)]
    pub fn from_flat(values: &Array, o: WasmOptions) -> Self {
        let options: Options = o.into();
        Self {
            data: IndexData::from_flat_strings(
                js_array_to_strings(values),
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ),
            options,
        }
    }

    #[wasm_bindgen(js_name = fromCsr)]
    pub fn from_csr(
        num_keys: u32,
        weights: &[f64],
        counts: &[u32],
        values: &Array,
        o: WasmOptions,
    ) -> Self {
        let options: Options = o.into();
        Self {
            data: IndexData::from_flat_csr(
                num_keys as usize,
                weights.to_vec(),
                counts,
                js_array_to_strings(values),
                options.is_case_sensitive,
                options.ignore_diacritics,
                options.use_token_search,
                o.has_custom_tokenizer,
            ),
            options,
        }
    }

    #[wasm_bindgen(js_name = setCustomTokens)]
    pub fn set_custom_tokens(&mut self, token_counts: &[u32], flat_tokens: &Array) {
        self.data
            .set_custom_tokens(token_counts, js_array_to_strings(flat_tokens));
    }

    #[wasm_bindgen(js_name = addCustomTokens)]
    pub fn add_custom_tokens(&mut self, doc: u32, key: u32, value: u32, tokens: &Array) {
        let toks = js_array_to_strings(tokens);
        self.data
            .add_custom_tokens_for_doc(doc as usize, key as usize, value as usize, &toks);
    }

    #[wasm_bindgen(getter)]
    pub fn len(&self) -> u32 {
        self.data.num_docs as u32
    }

    #[wasm_bindgen(getter, js_name = isEmpty)]
    pub fn is_empty(&self) -> bool {
        self.data.num_docs == 0
    }

    pub fn search(&self, query: &str, limit: u32, spans: bool) -> Array {
        hits_to_js(self.data.search(query, self.options, limit as usize, spans))
    }

    #[wasm_bindgen(js_name = searchTokens)]
    pub fn search_tokens(&self, tokens: &Array, limit: u32, spans: bool) -> Array {
        let toks = js_array_to_strings(tokens);
        hits_to_js(
            self.data
                .search_tokens(&toks, self.options, limit as usize, spans),
        )
    }

    #[wasm_bindgen(js_name = searchBatch)]
    pub fn search_batch(&self, queries: &Array, limit: u32, spans: bool) -> Array {
        let qs = js_array_to_strings(queries);
        let batch = self.data.search_batch(&qs, self.options, limit as usize, spans);
        let out = Array::new_with_length(batch.len() as u32);
        for (i, hits) in batch.into_iter().enumerate() {
            out.set(i as u32, hits_to_js(hits).into());
        }
        out
    }

    #[wasm_bindgen(js_name = searchLogical)]
    pub fn search_logical(&self, nodes: &Array, root: u32, limit: u32, spans: bool) -> Array {
        let Some(tree) = js_logical_to_tree(nodes, root) else {
            return Array::new();
        };
        hits_to_js(
            self.data
                .search_logical(&tree, self.options, limit as usize, spans),
        )
    }

    pub fn add(&mut self, doc: &Array) {
        let n = doc.length();
        let mut per_key = Vec::with_capacity(n as usize);
        for i in 0..n {
            let sub = Array::from(&doc.get(i));
            per_key.push(js_array_to_strings(&sub));
        }
        self.data.add_doc(per_key);
    }

    #[wasm_bindgen(js_name = addFlat)]
    pub fn add_flat(&mut self, value: String) {
        self.data.add_flat(value);
    }

    #[wasm_bindgen(js_name = removeAt)]
    pub fn remove_at(&mut self, i: u32) {
        self.data.remove_at(i as usize);
    }

    #[wasm_bindgen(js_name = removeMany)]
    pub fn remove_many(&mut self, indices: &[u32]) {
        let idx: Vec<usize> = indices.iter().map(|&i| i as usize).collect();
        self.data.remove_many(idx);
    }
}
