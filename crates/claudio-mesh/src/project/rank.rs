//! Fractional ranks, the order of items inside a board column: the rules of the core's
//! `packages/core/src/work-item-rank.ts`, so a rank written by either side sorts the same way.
//! Strings compared byte by byte; a rank never ends in the lowest digit.

use anyhow::{Result, bail};

const DIGITS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE: usize = DIGITS.len();
/// Longer ranks are refused from peers: far past what appending or reordering by hand produces
pub const MAX_RANK: usize = 64;

fn digit(c: Option<u8>) -> Result<usize> {
    match c {
        None => Ok(0),
        Some(c) => match DIGITS.iter().position(|d| *d == c) {
            Some(v) => Ok(v),
            None => bail!("not a rank digit: {}", c as char),
        },
    }
}

fn ch(v: usize) -> char {
    DIGITS[v] as char
}

pub fn check(rank: &str) -> Result<()> {
    if rank.is_empty() || rank.len() > MAX_RANK {
        bail!("a rank has 1 to {MAX_RANK} digits");
    }
    for c in rank.bytes() {
        digit(Some(c))?;
    }
    Ok(())
}

fn midpoint(low: &[u8], high: Option<&[u8]>) -> Result<String> {
    if let Some(high) = high {
        // A shared prefix stays as it is; the middle is found in what follows it
        let mut n = 0;
        while n < high.len() && low.get(n).copied().unwrap_or(DIGITS[0]) == high[n] {
            n += 1;
        }
        if n > 0 {
            let rest_low = low.get(n..).unwrap_or(&[]);
            let tail = midpoint(rest_low, Some(&high[n..]))?;
            return Ok(String::from_utf8_lossy(&high[..n]).into_owned() + &tail);
        }
    }
    let a = digit(low.first().copied())?;
    let b = match high {
        None => BASE,
        Some(h) => digit(h.first().copied())?,
    };
    if b > a + 1 {
        // Math.round of a half rounds up, as in the core
        return Ok(ch((a + b).div_ceil(2)).to_string());
    }
    if let Some(h) = high
        && h.len() > 1
    {
        return Ok((h[0] as char).to_string());
    }
    Ok(ch(a).to_string() + &midpoint(low.get(1..).unwrap_or(&[]), None)?)
}

fn next(low: &[u8]) -> Result<String> {
    for (i, c) in low.iter().enumerate() {
        let d = digit(Some(*c))?;
        if d < BASE - 1 {
            return Ok(String::from_utf8_lossy(&low[..i]).into_owned() + &ch(d + 1).to_string());
        }
    }
    Ok(String::from_utf8_lossy(low).into_owned() + &ch(1).to_string())
}

/// A rank strictly between `before` and `after` (`None`: the start or the end of the column).
pub fn between(before: Option<&str>, after: Option<&str>) -> Result<String> {
    if let Some(b) = before {
        check(b)?;
    }
    if let Some(a) = after {
        check(a)?;
    }
    if let (Some(b), Some(a)) = (before, after)
        && b >= a
    {
        bail!("rank {b} is not before {a}");
    }
    let rank = match (before, after) {
        (Some(b), None) => next(b.as_bytes())?,
        _ => midpoint(before.unwrap_or("").as_bytes(), after.map(str::as_bytes))?,
    };
    if rank.is_empty()
        || before.is_some_and(|b| rank.as_str() <= b)
        || after.is_some_and(|a| rank.as_str() >= a)
    {
        bail!("no rank between {} and {}", before.unwrap_or("the start"), after.unwrap_or("the end"));
    }
    Ok(rank)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_sort_between_their_neighbours() {
        let mut ranks = vec![between(None, None).unwrap()];
        for _ in 0..200 {
            let last = ranks.last().unwrap().clone();
            ranks.push(between(Some(&last), None).unwrap());
        }
        for w in ranks.windows(2) {
            assert!(w[0] < w[1], "{} < {}", w[0], w[1]);
        }
        let mut lo = ranks[0].clone();
        for _ in 0..100 {
            let r = between(None, Some(&lo)).unwrap();
            assert!(r < lo);
            lo = r;
        }
        let (a, mut hi) = (ranks[10].clone(), ranks[11].clone());
        for _ in 0..100 {
            let m = between(Some(&a), Some(&hi)).unwrap();
            assert!(a < m && m < hi, "{a} < {m} < {hi}");
            hi = m;
        }
    }

    #[test]
    fn matches_the_cores_ranks() {
        // Worked out by hand from packages/core/src/work-item-rank.ts
        assert_eq!(between(None, None).unwrap(), "V");
        assert_eq!(between(Some("V"), None).unwrap(), "W");
        assert_eq!(between(None, Some("V")).unwrap(), "G");
        assert_eq!(between(Some("V"), Some("W")).unwrap(), "VV");
        assert_eq!(between(Some("z"), None).unwrap(), "z1");
        assert!(between(Some("W"), Some("V")).is_err());
        assert!(between(Some("A"), Some("A0")).is_err());
        assert!(check("a-b").is_err());
    }
}
