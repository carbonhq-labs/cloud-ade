//! Text as strokes on the US keyboard a simulator has unless it is set to
//! another language.

const SHIFT: u32 = 0xE1;

/// The stroke for one character: `[usage]`, or `[usage, shift]`.
fn stroke(c: char) -> Option<Vec<u32>> {
    let plain = |usage: u32| Some(vec![usage]);
    let shifted = |usage: u32| Some(vec![usage, SHIFT]);
    if let Some(at) = "1234567890".find(c) {
        return plain(0x1E + at as u32);
    }
    if let Some(at) = "!@#$%^&*()".find(c) {
        return shifted(0x1E + at as u32);
    }
    // 0x31 is the backslash; 0x32 is its twin on other layouts.
    const MARKS: [(char, char, u32); 11] = [
        ('-', '_', 0x2D), ('=', '+', 0x2E), ('[', '{', 0x2F), (']', '}', 0x30), ('\\', '|', 0x31), (';', ':', 0x33),
        ('\'', '"', 0x34), ('`', '~', 0x35), (',', '<', 0x36), ('.', '>', 0x37), ('/', '?', 0x38),
    ];
    for (low, high, usage) in MARKS {
        if c == low {
            return plain(usage);
        }
        if c == high {
            return shifted(usage);
        }
    }
    match c {
        'a'..='z' => plain(0x04 + c as u32 - 'a' as u32),
        'A'..='Z' => shifted(0x04 + c as u32 - 'A' as u32),
        '\n' => plain(0x28),
        '\t' => plain(0x2B),
        ' ' => plain(0x2C),
        _ => None,
    }
}

/// Every character's stroke, or `None` where one has none and the text has to
/// be pasted instead.
pub fn strokes(text: &str) -> Option<Vec<Vec<u32>>> {
    text.chars().map(stroke).collect()
}

/// A named key's usage, for `carbon simulator press`.
pub fn named(name: &str) -> Option<u32> {
    Some(match name.to_ascii_lowercase().as_str() {
        "enter" | "return" => 0x28,
        "escape" | "esc" => 0x29,
        "backspace" | "delete" => 0x2A,
        "tab" => 0x2B,
        "space" => 0x2C,
        "arrowright" | "right" => 0x4F,
        "arrowleft" | "left" => 0x50,
        "arrowdown" | "down" => 0x51,
        "arrowup" | "up" => 0x52,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_becomes_us_strokes() {
        assert_eq!(strokes("aZ1!"), Some(vec![vec![0x04], vec![0x1D, SHIFT], vec![0x1E], vec![0x1E, SHIFT]]));
        assert_eq!(strokes("0)"), Some(vec![vec![0x27], vec![0x27, SHIFT]]));
        assert_eq!(strokes("/?"), Some(vec![vec![0x38], vec![0x38, SHIFT]]));
    }

    #[test]
    fn a_character_with_no_key_sends_the_whole_text_to_the_pasteboard() {
        assert_eq!(strokes("caf\u{e9}"), None);
    }
}
