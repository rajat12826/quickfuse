//! Inverted index and Fuse.js-compatible BM25-IDF scoring for `useTokenSearch`.
use crate::matcher::fold_char;
use std::collections::{HashMap, HashSet};
use unicode_general_category::{get_general_category, GeneralCategory};

#[derive(Clone, Copy)]
pub struct Posting {
    pub doc: u32,
    pub key: u32,
    pub value: u32,
}

type ExactSearchHit = (usize, f64, Vec<(usize, usize, String)>);

#[derive(Clone, Default)]
pub struct InvertedIndex {
    postings: HashMap<String, Vec<Posting>>,
    /// Number of fields containing each distinct term (matches Fuse.js `df`).
    pub df: HashMap<String, u32>,
    /// Total indexed non-empty fields (matches Fuse.js `fieldCount`).
    pub field_count: u32,
}

#[inline]
fn is_token_char(c: char) -> bool {
    if c.is_ascii() {
        return c.is_ascii_alphanumeric() || c == '_';
    }
    matches!(
        get_general_category(c),
        GeneralCategory::UppercaseLetter
            | GeneralCategory::LowercaseLetter
            | GeneralCategory::TitlecaseLetter
            | GeneralCategory::ModifierLetter
            | GeneralCategory::OtherLetter
            | GeneralCategory::NonspacingMark
            | GeneralCategory::SpacingMark
            | GeneralCategory::EnclosingMark
            | GeneralCategory::DecimalNumber
            | GeneralCategory::LetterNumber
            | GeneralCategory::OtherNumber
    )
}

/// Default Unicode word tokenizer matching Fuse.js `/[\p{L}\p{M}\p{N}_]+/gu`.
pub fn tokenize_default(text: &str, case_sensitive: bool, ignore_diacritics: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for c in text.chars() {
        if is_token_char(c) {
            cur.push(fold_char(c, case_sensitive, ignore_diacritics));
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

impl InvertedIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_field_tokens(&mut self, doc: usize, key: usize, value: usize, tokens: &[String]) {
        if tokens.is_empty() {
            return;
        }
        let mut counts: HashMap<&str, u32> = HashMap::new();
        for t in tokens {
            if !t.is_empty() {
                *counts.entry(t.as_str()).or_insert(0) += 1;
            }
        }
        if counts.is_empty() {
            return;
        }
        self.field_count += 1;
        let doc_u32 = doc as u32;
        let key_u32 = key as u32;
        let val_u32 = value as u32;
        for term in counts.into_keys() {
            let list = self.postings.entry(term.to_string()).or_default();
            list.push(Posting {
                doc: doc_u32,
                key: key_u32,
                value: val_u32,
            });
            *self.df.entry(term.to_string()).or_insert(0) += 1;
        }
    }

    /// Exact Fuse.js BM25-style IDF weight: `ln(1 + (fieldCount - df + 0.5) / (df + 0.5))`.
    #[inline]
    pub fn idf(&self, term: &str) -> f64 {
        let df = *self.df.get(term).unwrap_or(&0) as f64;
        let fc = self.field_count.max(1) as f64;
        (1.0 + (fc - df + 0.5).max(0.0) / (df + 0.5)).ln()
    }

    pub fn remove_many(&mut self, removed_sorted: &[usize], old_num_docs: usize) {
        if removed_sorted.is_empty() {
            return;
        }
        let mut remap: Vec<u32> = Vec::with_capacity(old_num_docs);
        let mut r = 0usize;
        let mut next_id = 0u32;
        for d in 0..old_num_docs {
            if r < removed_sorted.len() && removed_sorted[r] == d {
                remap.push(u32::MAX);
                r += 1;
            } else {
                remap.push(next_id);
                next_id += 1;
            }
        }
        let df = &mut self.df;
        let mut new_field_count = 0u32;
        let mut seen_fields: HashSet<(u32, u32, u32)> = HashSet::new();
        self.postings.retain(|term, list| {
            list.retain_mut(|p| {
                let nd = remap[p.doc as usize];
                if nd == u32::MAX {
                    return false;
                }
                p.doc = nd;
                if seen_fields.insert((nd, p.key, p.value)) {
                    new_field_count += 1;
                }
                true
            });
            if list.is_empty() {
                df.remove(term);
                false
            } else {
                df.insert(term.clone(), list.len() as u32);
                true
            }
        });
        self.field_count = new_field_count;
    }

    /// Fast exact-only inverted index search (used when `threshold == 0`).
    /// Score follows Fuse.js convention: lower is better, in `[0.001, 1.0]`.
    #[allow(clippy::too_many_arguments)]
    pub fn search_exact<F>(
        &self,
        raw_query_tokens: &[String],
        match_all: bool,
        weights: &[f64],
        num_docs: usize,
        field_norm: F,
        ignore_field_norm: bool,
        field_norm_weight: f64,
        should_sort: bool,
        limit: usize,
    ) -> Vec<ExactSearchHit>
    where
        F: Fn(usize, usize, usize) -> f64,
    {
        if limit == 0 || num_docs == 0 || raw_query_tokens.is_empty() {
            return Vec::new();
        }
        let mut max_idf = 0.0f64;
        for t in raw_query_tokens {
            if !t.is_empty() {
                max_idf += self.idf(t);
            }
        }
        if max_idf <= 0.0 {
            return Vec::new();
        }

        let mut unique: Vec<(&str, f64)> = Vec::new();
        let mut seen: HashSet<&str> = HashSet::new();
        for t in raw_query_tokens {
            if !t.is_empty() && seen.insert(t.as_str()) {
                unique.push((t.as_str(), self.idf(t)));
            }
        }
        if unique.is_empty() {
            return Vec::new();
        }
        if match_all && unique.iter().any(|(t, _)| !self.postings.contains_key(*t)) {
            return Vec::new();
        }

        struct Acc {
            weighted: f64,
            matched_terms: HashSet<usize>,
            hits: Vec<(usize, usize, String)>,
        }
        let mut acc: HashMap<usize, Acc> = HashMap::new();

        for (ti, &(term, idf)) in unique.iter().enumerate() {
            let Some(list) = self.postings.get(term) else {
                continue;
            };
            for p in list {
                let d = p.doc as usize;
                let k = p.key as usize;
                let v = p.value as usize;
                let w = weights.get(k).copied().unwrap_or(1.0);
                let norm = if ignore_field_norm {
                    1.0
                } else {
                    field_norm(d, k, v).powf(field_norm_weight)
                };
                let entry = acc.entry(d).or_insert_with(|| Acc {
                    weighted: 0.0,
                    matched_terms: HashSet::new(),
                    hits: Vec::new(),
                });
                entry.weighted += idf * w * norm;
                entry.matched_terms.insert(ti);
                entry.hits.push((k, v, term.to_string()));
            }
        }

        let need = unique.len();
        let mut results: Vec<ExactSearchHit> = acc
            .into_iter()
            .filter_map(|(doc, a)| {
                if match_all && a.matched_terms.len() < need {
                    return None;
                }
                let normalized = (1.0 - (a.weighted / max_idf)).clamp(0.001, 1.0);
                Some((doc, normalized, a.hits))
            })
            .collect();

        let order = |a: &(usize, f64, Vec<_>), b: &(usize, f64, Vec<_>)| {
            if should_sort {
                a.1.total_cmp(&b.1).then(a.0.cmp(&b.0))
            } else {
                a.0.cmp(&b.0)
            }
        };
        if limit < results.len() {
            results.select_nth_unstable_by(limit - 1, order);
            results.truncate(limit);
        }
        if should_sort {
            results.sort_unstable_by(order);
        } else {
            results.sort_unstable_by_key(|r| r.0);
        }
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenize_keeps_combining_marks_and_hindi_virama() {
        assert_eq!(tokenize_default("नमस्ते भारत", false, false), vec!["नमस्ते", "भारत"]);
        assert_eq!(tokenize_default("प्रोग्रामिंग विश्वविद्यालय", false, false), vec!["प्रोग्रामिंग", "विश्वविद्यालय"]);
        assert_eq!(tokenize_default("hello_world 123!", false, false), vec!["hello_world", "123"]);
    }
}
