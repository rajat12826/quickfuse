//! Typo-tolerant substring matching: Hyyrö bit-parallel OSA (Damerau-Levenshtein)
//! for patterns <= 64 chars (with a zero-branch ASCII byte fast path), exact OSA DP
//! fallback for patterns > 64 chars, character-bitmap prefilter, and exact range tracing.
use std::collections::HashMap;

pub const MAX_FAST_PATTERN: usize = 64;

/// Map common precomposed accented Latin characters to their ASCII base (1-to-1 so indices align).
#[inline]
pub fn strip_diacritic(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' | 'ȁ' | 'ȃ' => 'a',
        'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'Ā' | 'Ă' | 'Ą' | 'Ǎ' | 'Ȁ' | 'Ȃ' => 'A',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
        'Ç' | 'Ć' | 'Ĉ' | 'Ċ' | 'Č' => 'C',
        'ď' | 'đ' => 'd',
        'Ď' | 'Đ' => 'D',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' | 'ȅ' | 'ȇ' => 'e',
        'È' | 'É' | 'Ê' | 'Ë' | 'Ē' | 'Ĕ' | 'Ė' | 'Ę' | 'Ě' | 'Ȅ' | 'Ȇ' => 'E',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
        'Ĝ' | 'Ğ' | 'Ġ' | 'Ģ' => 'G',
        'ĥ' | 'ħ' => 'h',
        'Ĥ' | 'Ħ' => 'H',
        'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' | 'ǐ' | 'ȉ' | 'ȋ' => 'i',
        'Ì' | 'Í' | 'Î' | 'Ï' | 'Ĩ' | 'Ī' | 'Ĭ' | 'Į' | 'İ' | 'Ǐ' | 'Ȉ' | 'Ȋ' => 'I',
        'ĵ' => 'j',
        'Ĵ' => 'J',
        'ķ' => 'k',
        'Ķ' => 'K',
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
        'Ĺ' | 'Ļ' | 'Ľ' | 'Ŀ' | 'Ł' => 'L',
        'ñ' | 'ń' | 'ņ' | 'ň' | 'ŉ' => 'n',
        'Ñ' | 'Ń' | 'Ņ' | 'Ň' => 'N',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'ǒ' | 'ȍ' | 'ȏ' => 'o',
        'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'Ō' | 'Ŏ' | 'Ő' | 'Ǒ' | 'Ȍ' | 'Ȏ' => 'O',
        'ŕ' | 'ŗ' | 'ř' | 'ȑ' | 'ȓ' => 'r',
        'Ŕ' | 'Ŗ' | 'Ř' | 'Ȑ' | 'Ȓ' => 'R',
        'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => 's',
        'Ś' | 'Ŝ' | 'Ş' | 'Š' | 'Ș' => 'S',
        'ţ' | 'ť' | 'ŧ' | 'ț' => 't',
        'Ţ' | 'Ť' | 'Ŧ' | 'Ț' => 'T',
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ǔ' | 'ȕ' | 'ȗ' => 'u',
        'Ù' | 'Ú' | 'Û' | 'Ü' | 'Ũ' | 'Ū' | 'Ŭ' | 'Ů' | 'Ű' | 'Ų' | 'Ǔ' | 'Ȕ' | 'Ȗ' => 'U',
        'ŵ' => 'w',
        'Ŵ' => 'W',
        'ý' | 'ÿ' | 'ŷ' => 'y',
        'Ý' | 'Ÿ' | 'Ŷ' => 'Y',
        'ź' | 'ż' | 'ž' => 'z',
        'Ź' | 'Ż' | 'Ž' => 'Z',
        _ => c,
    }
}

/// Fold a single char 1-to-1 so char positions stay aligned with the original string.
#[inline]
pub fn fold_char(c: char, case_sensitive: bool, ignore_diacritics: bool) -> char {
    let c = if ignore_diacritics { strip_diacritic(c) } else { c };
    if case_sensitive {
        c
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

/// Map an ASCII byte into a 0..64 bit index for the fast character-presence prefilter.
/// Every distinct mapped query char missing from a field's mask forces >= 1 edit.
#[inline]
pub fn ascii_char_bit(b: u8) -> u64 {
    let idx = if b.is_ascii_lowercase() {
        b - b'a'
    } else if b.is_ascii_digit() {
        26 + (b - b'0')
    } else if b.is_ascii_uppercase() {
        b - b'A'
    } else {
        36 + (b & 27)
    };
    1u64 << idx
}

#[inline]
pub fn char_mask_ascii(bytes: &[u8]) -> u64 {
    let mut m = 0u64;
    for &b in bytes {
        m |= ascii_char_bit(b);
    }
    m
}

#[inline]
pub fn char_mask_chars(chars: &[char]) -> u64 {
    let mut m = 0u64;
    for &c in chars {
        if c.is_ascii() {
            m |= ascii_char_bit(c as u8);
        } else {
            // Hash non-ASCII chars into top bits (still sound lower bound: collision can only
            // reduce missing-bit count, never cause a false negative).
            m |= 1u64 << (36 + ((c as u32) % 28));
        }
    }
    m
}

pub struct Pattern {
    chars: Vec<char>,
    bytes: Option<Vec<u8>>, // Some when pattern is pure ASCII
    // Bit-parallel masks for m <= 64
    ascii_masks: [u64; 256],
    other_masks: Option<HashMap<char, u64>>,
    /// Distinct ASCII/char bitmask for sound prefiltering.
    pub char_mask: u64,
    /// True if case-sensitive matching should be used.
    case_sensitive: bool,
}

impl Pattern {
    pub fn new(raw: &str, case_sensitive: bool, ignore_diacritics: bool) -> Option<Self> {
        let chars: Vec<char> = raw
            .chars()
            .map(|c| fold_char(c, case_sensitive, ignore_diacritics))
            .collect();
        if chars.is_empty() {
            return None;
        }
        let is_ascii = chars.iter().all(|c| c.is_ascii());
        let bytes: Option<Vec<u8>> = is_ascii.then(|| chars.iter().map(|&c| c as u8).collect());
        let mut ascii_masks = [0u64; 256];
        let mut other_map: Option<HashMap<char, u64>> = None;
        if chars.len() <= MAX_FAST_PATTERN {
            for (i, &c) in chars.iter().enumerate() {
                let bit = 1u64 << i;
                if c.is_ascii() {
                    ascii_masks[c as usize] |= bit;
                } else {
                    *other_map.get_or_insert_with(HashMap::new).entry(c).or_insert(0) |= bit;
                }
            }
        }
        let char_mask = if let Some(ref b) = bytes {
            char_mask_ascii(b)
        } else {
            char_mask_chars(&chars)
        };
        Some(Self {
            chars,
            bytes,
            ascii_masks,
            other_masks: other_map,
            char_mask,
            case_sensitive,
        })
    }

    /// Build a pattern from already-folded chars (used in unit tests).
    #[cfg(test)]
    pub fn from_chars(chars: Vec<char>) -> Option<Self> {
        let s: String = chars.into_iter().collect();
        Self::new(&s, true, false)
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.chars.len()
    }

    #[inline]
    pub fn is_ascii(&self) -> bool {
        self.bytes.is_some()
    }

    #[inline]
    pub fn as_chars(&self) -> &[char] {
        &self.chars
    }

    #[inline]
    pub fn as_bytes(&self) -> Option<&[u8]> {
        self.bytes.as_deref()
    }

    /// Sound lower-bound check: if the field is missing more distinct character buckets than
    /// `max_errors`, the true OSA edit distance MUST be strictly greater than `max_errors`.
    #[inline]
    pub fn maybe_matches_mask(&self, field_mask: u64, max_errors: usize) -> bool {
        // Only safe when case_sensitive is false and field_mask was built from folded chars,
        // or when case_sensitive matches how field_mask was built.
        if self.case_sensitive {
            return true;
        }
        let missing = (self.char_mask & !field_mask).count_ones() as usize;
        missing <= max_errors
    }

    /// Best (errors, end_index) over all substrings of ASCII byte slice `text`.
    /// `text` must already be case-folded if `!case_sensitive`, unless `case_sensitive` is true
    /// (in which case caller passes raw ASCII bytes).
    #[inline]
    pub fn find_bytes(&self, text: &[u8], max_errors: usize) -> Option<(usize, usize)> {
        if text.is_empty() {
            return None;
        }
        let m = self.chars.len();
        if m == 1 {
            let needle = self.bytes.as_ref()?[0];
            if let Some(pos) = text.iter().position(|&b| b == needle) {
                return Some((0, pos));
            }
            return if max_errors >= 1 { Some((1, 0)) } else { None };
        }
        if m <= MAX_FAST_PATTERN {
            // Hyyrö bit-parallel OSA Damerau-Levenshtein (zero branches on ASCII bytes).
            let high = 1u64 << (m - 1);
            let masks = &self.ascii_masks;
            let mut pv = !0u64;
            let mut mv = 0u64;
            let mut d0 = 0u64;
            let mut pm_prev = 0u64;
            let mut score = m;
            let mut best_err = max_errors + 1;
            let mut best_end = 0usize;
            for (j, &b) in text.iter().enumerate() {
                let pm = masks[b as usize];
                let d0_t = (((!d0) & pm) << 1) & pm_prev;
                let pm_eff = pm | d0_t;
                let xv = pm_eff | mv;
                let xh = ((pm_eff & pv).wrapping_add(pv) ^ pv) | pm_eff;
                let mut ph = mv | !(xh | pv);
                let mut mh = pv & xh;
                if ph & high != 0 {
                    score += 1;
                } else if mh & high != 0 {
                    score -= 1;
                }
                // Record real diagonal zero-delta (xh | mv) for next column's transposition check.
                d0 = xh | mv;
                pm_prev = pm;
                ph <<= 1; // no carry-in: match may start anywhere in text
                mh <<= 1;
                pv = mh | !(xv | ph);
                mv = ph & xv;
                if score < best_err {
                    best_err = score;
                    best_end = j;
                    if score == 0 {
                        break;
                    }
                }
            }
            (best_err <= max_errors).then_some((best_err, best_end))
        } else {
            let p_bytes = self.bytes.as_deref()?;
            self.find_bytes_dp(p_bytes, text, max_errors)
        }
    }

    /// Best (errors, end_index) over all substrings of `text` (Unicode chars).
    pub fn find_chars(&self, text: &[char], max_errors: usize) -> Option<(usize, usize)> {
        if text.is_empty() {
            return None;
        }
        let m = self.chars.len();
        if m == 1 {
            let needle = self.chars[0];
            if let Some(pos) = text.iter().position(|&c| c == needle) {
                return Some((0, pos));
            }
            return if max_errors >= 1 { Some((1, 0)) } else { None };
        }
        if m <= MAX_FAST_PATTERN {
            let high = 1u64 << (m - 1);
            let masks = &self.ascii_masks;
            let other = self.other_masks.as_ref();
            let mut pv = !0u64;
            let mut mv = 0u64;
            let mut d0 = 0u64;
            let mut pm_prev = 0u64;
            let mut score = m;
            let mut best_err = max_errors + 1;
            let mut best_end = 0usize;
            for (j, &c) in text.iter().enumerate() {
                let pm = if c.is_ascii() {
                    masks[c as usize]
                } else {
                    other.and_then(|h| h.get(&c).copied()).unwrap_or(0)
                };
                let d0_t = (((!d0) & pm) << 1) & pm_prev;
                let pm_eff = pm | d0_t;
                let xv = pm_eff | mv;
                let xh = ((pm_eff & pv).wrapping_add(pv) ^ pv) | pm_eff;
                let mut ph = mv | !(xh | pv);
                let mut mh = pv & xh;
                if ph & high != 0 {
                    score += 1;
                } else if mh & high != 0 {
                    score -= 1;
                }
                d0 = xh | mv;
                pm_prev = pm;
                ph <<= 1;
                mh <<= 1;
                pv = mh | !(xv | ph);
                mv = ph & xv;
                if score < best_err {
                    best_err = score;
                    best_end = j;
                    if score == 0 {
                        break;
                    }
                }
            }
            (best_err <= max_errors).then_some((best_err, best_end))
        } else {
            self.find_chars_dp(&self.chars, text, max_errors)
        }
    }

    /// Exact OSA DP fallback for patterns > 64 chars (ASCII bytes).
    fn find_bytes_dp(&self, p: &[u8], t: &[u8], max_errors: usize) -> Option<(usize, usize)> {
        let m = p.len();
        let mut prev2 = vec![0usize; m + 1];
        let mut prev1: Vec<usize> = (0..=m).collect();
        let mut curr = vec![0usize; m + 1];
        let mut best_err = max_errors + 1;
        let mut best_end = 0usize;
        let mut prev_t = 0u8;
        for (j, &tc) in t.iter().enumerate() {
            curr[0] = 0; // free start
            let mut row_min = m;
            for i in 1..=m {
                let pc = p[i - 1];
                let cost = usize::from(pc != tc);
                let mut v = (prev1[i - 1] + cost)
                    .min(prev1[i] + 1)
                    .min(curr[i - 1] + 1);
                if i > 1 && j > 0 && pc == prev_t && p[i - 2] == tc {
                    v = v.min(prev2[i - 2] + 1);
                }
                curr[i] = v;
                if v < row_min {
                    row_min = v;
                }
            }
            if curr[m] < best_err {
                best_err = curr[m];
                best_end = j;
                if best_err == 0 {
                    break;
                }
            }
            let _ = row_min;
            std::mem::swap(&mut prev2, &mut prev1);
            std::mem::swap(&mut prev1, &mut curr);
            prev_t = tc;
        }
        (best_err <= max_errors).then_some((best_err, best_end))
    }

    /// Exact OSA DP fallback for patterns > 64 chars (Unicode chars).
    fn find_chars_dp(&self, p: &[char], t: &[char], max_errors: usize) -> Option<(usize, usize)> {
        let m = p.len();
        let mut prev2 = vec![0usize; m + 1];
        let mut prev1: Vec<usize> = (0..=m).collect();
        let mut curr = vec![0usize; m + 1];
        let mut best_err = max_errors + 1;
        let mut best_end = 0usize;
        let mut prev_t = '\0';
        for (j, &tc) in t.iter().enumerate() {
            curr[0] = 0;
            for i in 1..=m {
                let pc = p[i - 1];
                let cost = usize::from(pc != tc);
                let mut v = (prev1[i - 1] + cost)
                    .min(prev1[i] + 1)
                    .min(curr[i - 1] + 1);
                if i > 1 && j > 0 && pc == prev_t && p[i - 2] == tc {
                    v = v.min(prev2[i - 2] + 1);
                }
                curr[i] = v;
            }
            if curr[m] < best_err {
                best_err = curr[m];
                best_end = j;
                if best_err == 0 {
                    break;
                }
            }
            std::mem::swap(&mut prev2, &mut prev1);
            std::mem::swap(&mut prev1, &mut curr);
            prev_t = tc;
        }
        (best_err <= max_errors).then_some((best_err, best_end))
    }

    /// Find all non-overlapping occurrences of `self` within `text` when `find_all` is true,
    /// returning `(errors, end)` pairs. Used only for highlighting returned hits.
    pub fn find_start_and_ranges_bytes(
        &self,
        text: &[u8],
        end: usize,
        min_match_len: usize,
    ) -> (usize, Vec<[u32; 2]>) {
        let p = self.bytes.as_deref().unwrap_or(&[]);
        if p.is_empty() || text.is_empty() || end >= text.len() {
            return (0, Vec::new());
        }
        let m = p.len();
        let start = self.start_of_generic(p, text, end, |a, b| a == b);
        let slice = &text[start..=end];
        let mut ranges = trace_matched_ranges(p, slice, start, |a, b| a == b);
        merge_and_filter_ranges(&mut ranges, min_match_len);
        let _ = m;
        (start, ranges)
    }

    pub fn find_start_and_ranges_chars(
        &self,
        text: &[char],
        end: usize,
        min_match_len: usize,
    ) -> (usize, Vec<[u32; 2]>) {
        if self.chars.is_empty() || text.is_empty() || end >= text.len() {
            return (0, Vec::new());
        }
        let start = self.start_of_generic(&self.chars, text, end, |a, b| a == b);
        let slice = &text[start..=end];
        let mut ranges = trace_matched_ranges(&self.chars, slice, start, |a, b| a == b);
        merge_and_filter_ranges(&mut ranges, min_match_len);
        (start, ranges)
    }

    /// Exact start index of a fuzzy match ending at `end` (only called when errors > 0 and location scoring is on).
    #[inline]
    pub fn start_of_bytes(&self, text: &[u8], end: usize) -> usize {
        match self.bytes.as_deref() {
            Some(p) if !p.is_empty() && !text.is_empty() && end < text.len() => {
                self.start_of_generic(p, text, end, |a, b| a == b)
            }
            _ => (end + 1).saturating_sub(self.chars.len()),
        }
    }

    #[inline]
    pub fn start_of_chars(&self, text: &[char], end: usize) -> usize {
        if !self.chars.is_empty() && !text.is_empty() && end < text.len() {
            self.start_of_generic(&self.chars, text, end, |a, b| a == b)
        } else {
            (end + 1).saturating_sub(self.chars.len())
        }
    }

    /// Exact start index of the best OSA alignment ending at `end`.
    /// Only executed for returned hits or rare fuzzy matches with location scoring.
    fn start_of_generic<T: Copy>(
        &self,
        p: &[T],
        text: &[T],
        end: usize,
        eq: impl Fn(T, T) -> bool,
    ) -> usize {
        let m = p.len();
        let mut prev2 = vec![0usize; m + 1];
        let mut prev1: Vec<usize> = (0..=m).collect();
        let mut curr = vec![0usize; m + 1];
        let (mut best, mut start) = (usize::MAX, end);
        let mut prev_t = text[end];
        for (n, j) in (0..=end).rev().take(2 * m).enumerate() {
            let tc = text[j];
            curr[0] = n + 1;
            for i in 1..=m {
                let pc = p[m - i];
                let cost = usize::from(!eq(pc, tc));
                let mut v = (prev1[i - 1] + cost)
                    .min(prev1[i] + 1)
                    .min(curr[i - 1] + 1);
                if i > 1 && n > 0 && eq(pc, prev_t) && eq(p[m - i + 1], tc) {
                    v = v.min(prev2[i - 2] + 1);
                }
                curr[i] = v;
            }
            if curr[m] < best || (curr[m] == best && best > 0 && eq(p[0], tc)) {
                best = curr[m];
                start = j;
                if best == 0 {
                    break;
                }
            }
            std::mem::swap(&mut prev2, &mut prev1);
            std::mem::swap(&mut prev1, &mut curr);
            prev_t = tc;
        }
        start
    }
}

/// Trace matching character positions (including transposed pairs) using OSA DP traceback.
fn trace_matched_ranges<T: Copy>(
    p: &[T],
    t: &[T],
    offset: usize,
    eq: impl Fn(T, T) -> bool,
) -> Vec<[u32; 2]> {
    let m = p.len();
    let n = t.len();
    let cols = m + 1;
    let mut dp = vec![0u32; (n + 1) * cols];
    for (i, cell) in dp.iter_mut().enumerate().take(m + 1) {
        *cell = i as u32;
    }
    for j in 1..=n {
        dp[j * cols] = j as u32;
        let tc = t[j - 1];
        for i in 1..=m {
            let pc = p[i - 1];
            let cost = u32::from(!eq(pc, tc));
            let mut v = (dp[(j - 1) * cols + (i - 1)] + cost)
                .min(dp[(j - 1) * cols + i] + 1)
                .min(dp[j * cols + (i - 1)] + 1);
            if i > 1 && j > 1 && eq(pc, t[j - 2]) && eq(p[i - 2], tc) {
                v = v.min(dp[(j - 2) * cols + (i - 2)] + 1);
            }
            dp[j * cols + i] = v;
        }
    }
    let mut positions: Vec<usize> = Vec::with_capacity(m);
    let (mut j, mut i) = (n, m);
    while i > 0 || j > 0 {
        if i > 1 && j > 1 && eq(p[i - 1], t[j - 2]) && eq(p[i - 2], t[j - 1])
            && dp[j * cols + i] == dp[(j - 2) * cols + (i - 2)] + 1
        {
            positions.push(offset + j - 1);
            positions.push(offset + j - 2);
            i -= 2;
            j -= 2;
        } else if i > 0 && j > 0 {
            let cost = u32::from(!eq(p[i - 1], t[j - 1]));
            if dp[j * cols + i] == dp[(j - 1) * cols + (i - 1)] + cost {
                if cost == 0 {
                    positions.push(offset + j - 1);
                }
                i -= 1;
                j -= 1;
            } else if dp[j * cols + i] == dp[(j - 1) * cols + i] + 1 {
                j -= 1;
            } else {
                i -= 1;
            }
        } else if j > 0 {
            j -= 1;
        } else {
            i -= 1;
        }
    }
    positions.sort_unstable();
    positions.dedup();
    let mut ranges: Vec<[u32; 2]> = Vec::new();
    for pos in positions {
        let p32 = pos as u32;
        if let Some(last) = ranges.last_mut() {
            if p32 == last[1] + 1 {
                last[1] = p32;
                continue;
            }
        }
        ranges.push([p32, p32]);
    }
    ranges
}

pub fn merge_and_filter_ranges(ranges: &mut Vec<[u32; 2]>, min_match_len: usize) {
    if ranges.is_empty() {
        return;
    }
    ranges.sort_unstable_by_key(|r| (r[0], r[1]));
    let mut merged: Vec<[u32; 2]> = Vec::with_capacity(ranges.len());
    for r in ranges.drain(..) {
        if let Some(last) = merged.last_mut() {
            if r[0] <= last[1] + 1 {
                if r[1] > last[1] {
                    last[1] = r[1];
                }
                continue;
            }
        }
        merged.push(r);
    }
    let min_len = min_match_len.max(1) as u32;
    merged.retain(|r| r[1] - r[0] + 1 >= min_len);
    *ranges = merged;
}

/// Exact substring search returning first match position (char/byte index) and length.
pub fn find_exact_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

pub fn find_exact_chars(haystack: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Find ALL exact occurrences (for `findAllMatches`).
pub fn find_all_exact_bytes(haystack: &[u8], needle: &[u8]) -> Vec<[u32; 2]> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i + needle.len() <= haystack.len() {
        if &haystack[i..i + needle.len()] == needle {
            out.push([i as u32, (i + needle.len() - 1) as u32]);
            i += needle.len();
        } else {
            i += 1;
        }
    }
    out
}

pub fn find_all_exact_chars(haystack: &[char], needle: &[char]) -> Vec<[u32; 2]> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i + needle.len() <= haystack.len() {
        if &haystack[i..i + needle.len()] == needle {
            out.push([i as u32, (i + needle.len() - 1) as u32]);
            i += needle.len();
        } else {
            i += 1;
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Extended search parser (Fuse.js compatible)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TermKind {
    Fuzzy,
    Include,
    Exact,
    Prefix,
    InversePrefix,
    Suffix,
    InverseSuffix,
    InverseInclude,
}

pub struct SearchTerm {
    pub kind: TermKind,
    pub pattern: Pattern,
    pub text_chars: Vec<char>,
    pub text_bytes: Option<Vec<u8>>,
}

impl SearchTerm {
    pub fn is_inverse(&self) -> bool {
        matches!(
            self.kind,
            TermKind::InversePrefix | TermKind::InverseSuffix | TermKind::InverseInclude
        )
    }

    pub fn new(kind: TermKind, text: &str, case_sensitive: bool, ignore_diacritics: bool) -> Option<Self> {
        let pattern = Pattern::new(text, case_sensitive, ignore_diacritics)?;
        let text_bytes = pattern.as_bytes().map(|b| b.to_vec());
        let text_chars = pattern.as_chars().to_vec();
        Some(Self { kind, pattern, text_chars, text_bytes })
    }
}

/// Split query by `|` outside quotes, then each OR clause by whitespace outside quotes.
pub fn tokenize_extended(query: &str) -> Vec<Vec<String>> {
    let mut or_groups: Vec<Vec<String>> = Vec::new();
    for or_part in split_outside_quotes(query, '|') {
        let mut and_terms = Vec::new();
        let chars: Vec<char> = or_part.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
            if i >= chars.len() {
                break;
            }
            let start = i;
            let mut in_quotes = false;
            while i < chars.len() {
                let c = chars[i];
                if c == '"' {
                    in_quotes = !in_quotes;
                } else if !in_quotes && c.is_whitespace() {
                    break;
                }
                i += 1;
            }
            let tok: String = chars[start..i].iter().collect();
            if !tok.is_empty() {
                and_terms.push(tok);
            }
        }
        if !and_terms.is_empty() {
            or_groups.push(and_terms);
        }
    }
    or_groups
}

fn split_outside_quotes(s: &str, sep: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut in_quotes = false;
    let mut start = 0;
    for (idx, c) in s.char_indices() {
        if c == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && c == sep {
            parts.push(&s[start..idx]);
            start = idx + c.len_utf8();
        }
    }
    parts.push(&s[start..]);
    parts
}

/// Parse a single Fuse.js extended search token into `(TermKind, unquoted_text)`.
pub fn parse_extended_token(tok: &str) -> (TermKind, String) {
    let strip_quotes = |s: &str| -> String {
        if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
            s[1..s.len() - 1].to_string()
        } else {
            s.replace('"', "")
        }
    };

    if let Some(rest) = tok.strip_prefix("!^") {
        (TermKind::InversePrefix, strip_quotes(rest))
    } else if let Some(rest) = tok.strip_prefix('!') {
        if let Some(inner) = rest.strip_suffix('$') {
            (TermKind::InverseSuffix, strip_quotes(inner))
        } else {
            (TermKind::InverseInclude, strip_quotes(rest))
        }
    } else if let Some(rest) = tok.strip_prefix('=') {
        (TermKind::Exact, strip_quotes(rest))
    } else if let Some(rest) = tok.strip_prefix('\'') {
        (TermKind::Include, strip_quotes(rest))
    } else if let Some(rest) = tok.strip_prefix('^') {
        (TermKind::Prefix, strip_quotes(rest))
    } else if let Some(rest) = tok.strip_suffix('$') {
        (TermKind::Suffix, strip_quotes(rest))
    } else if tok.starts_with('"') && tok.ends_with('"') && tok.len() >= 2 {
        (TermKind::Include, tok[1..tok.len() - 1].to_string())
    } else {
        (TermKind::Fuzzy, tok.to_string())
    }
}

pub fn parse_extended_query(
    query: &str,
    case_sensitive: bool,
    ignore_diacritics: bool,
) -> Vec<Vec<SearchTerm>> {
    tokenize_extended(query)
        .into_iter()
        .filter_map(|and_toks| {
            let terms: Vec<SearchTerm> = and_toks
                .into_iter()
                .filter_map(|tok| {
                    let (kind, text) = parse_extended_token(&tok);
                    SearchTerm::new(kind, &text, case_sensitive, ignore_diacritics)
                })
                .collect();
            (!terms.is_empty()).then_some(terms)
        })
        .collect()
}

/// Parse a normal (non-extended) query into whitespace-separated fuzzy terms.
pub fn parse_fuzzy_query(
    query: &str,
    case_sensitive: bool,
    ignore_diacritics: bool,
) -> Vec<SearchTerm> {
    query
        .split_whitespace()
        .filter_map(|tok| SearchTerm::new(TermKind::Fuzzy, tok, case_sensitive, ignore_diacritics))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Brute-force OSA (restricted Damerau-Levenshtein) semi-global substring edit distance.
    fn brute_osa(p: &[char], t: &[char]) -> usize {
        let m = p.len();
        let n = t.len();
        let mut prev2 = vec![0usize; m + 1];
        let mut prev1: Vec<usize> = (0..=m).collect();
        let mut curr = vec![0usize; m + 1];
        let mut best = usize::MAX;
        for j in 0..n {
            curr[0] = 0;
            for i in 1..=m {
                let cost = usize::from(p[i - 1] != t[j]);
                let mut v = (prev1[i - 1] + cost)
                    .min(prev1[i] + 1)
                    .min(curr[i - 1] + 1);
                if i > 1 && j > 0 && p[i - 1] == t[j - 1] && p[i - 2] == t[j] {
                    v = v.min(prev2[i - 2] + 1);
                }
                curr[i] = v;
            }
            best = best.min(curr[m]);
            std::mem::swap(&mut prev2, &mut prev1);
            std::mem::swap(&mut prev1, &mut curr);
        }
        best
    }

    #[test]
    fn osa_bit_parallel_matches_brute_force() {
        let mut seed = 1337u64;
        let mut rnd = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        for _ in 0..30_000 {
            let m = 1 + rnd(64) as usize;
            let n = 1 + rnd(100) as usize;
            let p_bytes: Vec<u8> = (0..m).map(|_| b'a' + rnd(4) as u8).collect();
            let t_bytes: Vec<u8> = (0..n).map(|_| b'a' + rnd(4) as u8).collect();
            let p_chars: Vec<char> = p_bytes.iter().map(|&b| b as char).collect();
            let t_chars: Vec<char> = t_bytes.iter().map(|&b| b as char).collect();

            let pat = Pattern::from_chars(p_chars.clone()).unwrap();
            let expected = brute_osa(&p_chars, &t_chars);
            let got_b = pat.find_bytes(&t_bytes, m).unwrap().0;
            let got_c = pat.find_chars(&t_chars, m).unwrap().0;
            assert_eq!(got_b, expected, "bytes mismatch: p={p_chars:?} t={t_chars:?}");
            assert_eq!(got_c, expected, "chars mismatch: p={p_chars:?} t={t_chars:?}");
        }
    }

    #[test]
    fn osa_long_pattern_over_64_matches_brute_force() {
        let mut seed = 9999u64;
        let mut rnd = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        for _ in 0..200 {
            let m = 65 + rnd(30) as usize;
            let n = 65 + rnd(60) as usize;
            let p_bytes: Vec<u8> = (0..m).map(|_| b'a' + rnd(4) as u8).collect();
            let t_bytes: Vec<u8> = (0..n).map(|_| b'a' + rnd(4) as u8).collect();
            let p_chars: Vec<char> = p_bytes.iter().map(|&b| b as char).collect();
            let t_chars: Vec<char> = t_bytes.iter().map(|&b| b as char).collect();
            let pat = Pattern::from_chars(p_chars.clone()).unwrap();
            let expected = brute_osa(&p_chars, &t_chars);
            assert_eq!(pat.find_bytes(&t_bytes, m).unwrap().0, expected);
            assert_eq!(pat.find_chars(&t_chars, m).unwrap().0, expected);
        }
    }

    #[test]
    fn transposition_counts_as_one_edit() {
        let pat = Pattern::new("react", false, false).unwrap();
        assert_eq!(pat.find_bytes(b"raect", 5), Some((1, 4)));
        assert_eq!(pat.find_bytes(b"reac", 5), Some((1, 3)));
        assert_eq!(pat.find_bytes(b"react", 5), Some((0, 4)));
    }

    #[test]
    fn prefilter_is_sound_no_false_negatives() {
        let mut seed = 2026u64;
        let mut rnd = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        for _ in 0..20_000 {
            let m = 1 + rnd(20) as usize;
            let n = 1 + rnd(40) as usize;
            let p_bytes: Vec<u8> = (0..m).map(|_| b'a' + rnd(26) as u8).collect();
            let t_bytes: Vec<u8> = (0..n).map(|_| b'a' + rnd(26) as u8).collect();
            let p_str = String::from_utf8(p_bytes).unwrap();
            let pat = Pattern::new(&p_str, false, false).unwrap();
            let field_mask = char_mask_ascii(&t_bytes);
            if let Some((err, _)) = pat.find_bytes(&t_bytes, m) {
                assert!(
                    pat.maybe_matches_mask(field_mask, err),
                    "false negative: p={p_str} err={err}"
                );
            }
        }
    }

    #[test]
    fn diacritics_and_case_folding() {
        let pat = Pattern::new("cafe", false, true).unwrap();
        let folded: Vec<char> = "Café".chars().map(|c| fold_char(c, false, true)).collect();
        assert_eq!(pat.find_chars(&folded, 1), Some((0, 3)));
    }

    #[test]
    fn extended_search_parser() {
        assert_eq!(parse_extended_token("'foo"), (TermKind::Include, "foo".into()));
        assert_eq!(parse_extended_token("=foo"), (TermKind::Exact, "foo".into()));
        assert_eq!(parse_extended_token("^foo"), (TermKind::Prefix, "foo".into()));
        assert_eq!(parse_extended_token("!^foo"), (TermKind::InversePrefix, "foo".into()));
        assert_eq!(parse_extended_token("foo$"), (TermKind::Suffix, "foo".into()));
        assert_eq!(parse_extended_token("!foo$"), (TermKind::InverseSuffix, "foo".into()));
        assert_eq!(parse_extended_token("!foo"), (TermKind::InverseInclude, "foo".into()));
        assert_eq!(parse_extended_token("\"hello world\""), (TermKind::Include, "hello world".into()));
        assert_eq!(parse_extended_token("react"), (TermKind::Fuzzy, "react".into()));
        let groups = tokenize_extended("\"foo bar\" baz | ^qux !bad");
        assert_eq!(groups, vec![vec!["\"foo bar\"", "baz"], vec!["^qux", "!bad"]]);
    }
}
