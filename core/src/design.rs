//! Design mode: the images placed on a design, and writing the finished design.
//!
//! The window draws a design on a canvas (the same code draws the screen and
//! the export) and sends the full-size pixels here as raw RGBA. This module
//! checks the size, encodes with the same encoders as the Optimise screen and
//! writes with `write_unique`, so nothing is ever replaced.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use image::{DynamicImage, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::{encode, output, scaled_first_frame, Codec, Preview};

/// Longest side of a design, in pixels. Phase 0 measured an 8192 x 8192 export
/// peaking at about 2 GB across the webview and the app on macOS.
pub const MAX_DESIGN_SIDE: u32 = 8192;

/// Most pixels in one design.
pub const MAX_DESIGN_PIXELS: u64 = MAX_DESIGN_SIDE as u64 * MAX_DESIGN_SIDE as u64;

/// Longest file name a design is saved under (characters, without extension).
const MAX_NAME_CHARS: usize = 120;

/// Device names Windows reserves, with or without an extension (Win32 also
/// treats the superscript-digit COM and LPT ports as devices).
const WINDOWS_RESERVED: &[&str] = &[
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "CONIN$",
    "CONOUT$",
    "COM0",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "COM\u{b9}",
    "COM\u{b2}",
    "COM\u{b3}",
    "LPT0",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
    "LPT\u{b9}",
    "LPT\u{b2}",
    "LPT\u{b3}",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DesignFormat {
    Png,
    Jpeg,
    Webp,
}

impl DesignFormat {
    fn codec(self) -> Codec {
        match self {
            Self::Png => Codec::Png,
            Self::Jpeg => Codec::Jpeg,
            Self::Webp => Codec::Webp,
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
        }
    }
}

/// How to save a design.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignExport {
    pub width: u32,
    pub height: u32,
    pub format: DesignFormat,
    /// 1-100. JPEG and WebP only; 100 on WebP means lossless.
    pub quality: u8,
    /// File name without extension, as the user typed it.
    pub name: String,
}

/// Where a design was saved.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSaved {
    pub out: PathBuf,
    pub size: u64,
}

/// Refuse a design size before anything is allocated for it.
pub fn check_design_size(width: u32, height: u32) -> Result<()> {
    if width == 0 || height == 0 {
        bail!("a design needs a width and a height of at least 1 px");
    }
    if width > MAX_DESIGN_SIDE || height > MAX_DESIGN_SIDE || u64::from(width) * u64::from(height) > MAX_DESIGN_PIXELS {
        bail!("{width} x {height} is too big for a design (at most {MAX_DESIGN_SIDE} px per side)");
    }
    Ok(())
}

/// Refuse a design's pixels unless they are exactly `width * height * 4` bytes
/// of RGBA, checking the size itself first. Callers run this before copying or
/// keeping the pixels.
pub fn check_design_pixels(width: u32, height: u32, len: usize) -> Result<()> {
    check_design_size(width, height)?;
    let expected = u64::from(width) * u64::from(height) * 4;
    if len as u64 != expected {
        bail!("the design's pixels do not match its size ({len} bytes for {width} x {height}, expected {expected})");
    }
    Ok(())
}

/// An image to place on a design: upright, sRGB, scaled down (never up) so its
/// longer side is at most `max_side`, as a lossless PNG so it is not softened
/// before the export encodes it. `width` / `height` are the full image's size.
pub fn design_source(path: &Path, max_side: u32) -> Result<Preview> {
    let (img, width, height) = scaled_first_frame(path, max_side.clamp(1, MAX_DESIGN_SIDE))?;
    Ok(Preview {
        width,
        height,
        mime: "image/png",
        data: encode::png_fast(&img)?,
    })
}

/// The name a design is saved under: the user's name without characters that
/// would make it a path or that Windows refuses, without leading dots (hidden
/// files) or trailing dots and spaces (Windows drops them), never a reserved
/// Windows device name, and never empty.
pub fn design_file_base(name: &str) -> String {
    let is_edge = |c: char| c == '.' || c.is_whitespace();
    let cleaned = output::sanitize_suffix(name);
    let short: String = cleaned.trim_matches(is_edge).chars().take(MAX_NAME_CHARS).collect();
    let base = short.trim_matches(is_edge);
    if base.is_empty() {
        return "Design".into();
    }
    let device = base.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    if WINDOWS_RESERVED.contains(&device.as_str()) {
        format!("_{base}")
    } else {
        base.to_owned()
    }
}

/// Encode a finished design and write it into `out_dir` under a name that does
/// not exist yet. `rgba` must be exactly `width * height * 4` bytes. It is
/// borrowed, so the caller's buffer (the IPC request body) is never copied
/// whole: an opaque design becomes RGB straight from it.
pub fn export_design(rgba: &[u8], e: &DesignExport, out_dir: &Path) -> Result<DesignSaved> {
    check_design_pixels(e.width, e.height, rgba.len())?;
    let mismatch = "the design's pixels do not match its size";
    // A fully opaque design drops its alpha channel: a smaller PNG and WebP,
    // and JPEG has nothing to flatten.
    let (px, _) = rgba.as_chunks::<4>(); // exact: the length was checked to be width x height x 4
    let img = if px.iter().all(|p| p[3] == 255) {
        let mut rgb = Vec::with_capacity(px.len() * 3);
        for p in px {
            rgb.extend_from_slice(&p[..3]);
        }
        DynamicImage::ImageRgb8(RgbImage::from_raw(e.width, e.height, rgb).context(mismatch)?)
    } else {
        DynamicImage::ImageRgba8(RgbaImage::from_raw(e.width, e.height, rgba.to_vec()).context(mismatch)?)
    };
    let data = encode::encode(&img, e.format.codec(), e.quality.clamp(1, 100))?;
    drop(img);
    fs::create_dir_all(out_dir).with_context(|| format!("cannot create {}", out_dir.display()))?;
    let out = output::write_unique(out_dir, &design_file_base(&e.name), e.format.extension(), &data)?;
    Ok(DesignSaved {
        out,
        size: data.len() as u64,
    })
}
