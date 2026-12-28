//! Design's few sounds, synthesized rather than shipped and kept very quiet: two soft glass
//! notes when the welcome opens, a felt tap between its steps, a small double tap when an
//! agent connects, and the opening notes resolving at the end. Each is rendered once to a WAV in the temp folder and played by macOS's `afplay` on a
//! thread, so the interface never waits on audio. Elsewhere they are silent.

use std::f32::consts::TAU;

const RATE: u32 = 44_100;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cue {
    Bloom,
    Step,
    Connect,
    Finish,
}

impl Cue {
    fn name(self) -> &'static str {
        match self {
            Cue::Bloom => "bloom",
            Cue::Step => "step",
            Cue::Connect => "connect",
            Cue::Finish => "finish",
        }
    }

    /// Mono samples in -1..1.
    fn samples(self) -> Vec<f32> {
        let (secs, f): (f32, fn(f32) -> f32) = match self {
            Cue::Bloom => (1.6, bloom),
            Cue::Step => (0.25, step),
            Cue::Connect => (0.4, connect),
            Cue::Finish => (1.8, finish),
        };
        let n = (secs * RATE as f32) as usize;
        let mut out: Vec<f32> = (0..n).map(|i| f(i as f32 / RATE as f32)).collect();
        let peak = out.iter().fold(0.0_f32, |m, s| m.max(s.abs())).max(1e-6);
        let fade = (RATE as f32 * 0.006) as usize;
        let len = out.len();
        for (i, s) in out.iter_mut().enumerate() {
            // Peak at 0.6, with a few milliseconds of fade at each end so nothing clicks.
            let edge = (i.min(len - 1 - i) as f32 / fade as f32).min(1.0);
            *s = *s / peak * 0.6 * edge;
        }
        out
    }
}

/// A struck bell partial: a sine that dies away over `decay` seconds, starting at `at`.
fn bell(t: f32, at: f32, freq: f32, decay: f32) -> f32 {
    if t < at {
        return 0.0;
    }
    let t = t - at;
    (TAU * freq * t).sin() * (-t / decay).exp() * (1.0 - (-t * 400.0).exp())
}

/// A soft felt tap: a low body under a short, muted top. Barely there.
fn tap(t: f32, at: f32, pitch: f32) -> f32 {
    0.8 * bell(t, at, pitch, 0.045) + 0.35 * bell(t, at, pitch * 2.0, 0.02) + 0.5 * bell(t, at, pitch / 2.0, 0.06)
}

/// Two soft glass notes a fifth apart: the welcome arriving.
fn bloom(t: f32) -> f32 {
    0.7 * bell(t, 0.0, 659.25, 0.35) + 0.25 * bell(t, 0.0, 1318.5, 0.18) + 0.55 * bell(t, 0.11, 987.77, 0.45) + 0.18 * bell(t, 0.11, 1975.5, 0.2)
}

fn step(t: f32) -> f32 {
    tap(t, 0.0, 880.0)
}

fn connect(t: f32) -> f32 {
    tap(t, 0.0, 1046.5) + 0.8 * tap(t, 0.07, 1567.98)
}

/// The welcome settling: the opening notes resolved down onto the root.
fn finish(t: f32) -> f32 {
    0.6 * bell(t, 0.0, 987.77, 0.3) + 0.7 * bell(t, 0.09, 659.25, 0.5) + 0.2 * bell(t, 0.09, 1318.5, 0.25)
}

/// 16-bit mono PCM WAV bytes.
fn wav(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + data_len as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data_len).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16_u32.to_le_bytes());
    b.extend_from_slice(&1_u16.to_le_bytes());
    b.extend_from_slice(&1_u16.to_le_bytes());
    b.extend_from_slice(&RATE.to_le_bytes());
    b.extend_from_slice(&(RATE * 2).to_le_bytes());
    b.extend_from_slice(&2_u16.to_le_bytes());
    b.extend_from_slice(&16_u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        b.extend_from_slice(&((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).to_le_bytes());
    }
    b
}

/// Plays `cue` without blocking. A sound that cannot be written or played is skipped with a
/// note on stderr; nothing else depends on it.
pub fn play(cue: Cue) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let _ = std::thread::Builder::new().name("design-sound".into()).spawn(move || {
        let path = std::env::temp_dir().join("design-sounds").join(format!("{}-v2.wav", cue.name()));
        if !path.exists() {
            let written = path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&path, wav(&cue.samples())));
            if let Err(e) = written {
                eprintln!("[design] the {} sound could not be written to {} ({e}); it is skipped", cue.name(), path.display());
                return;
            }
        }
        match std::process::Command::new("afplay").arg("-v").arg("0.22").arg(&path).spawn() {
            Ok(mut child) => {
                let _ = child.wait();
            }
            Err(e) => eprintln!("[design] the {} sound could not be played ({e}); it is skipped", cue.name()),
        }
    });
}
