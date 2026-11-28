//! Design mode: exporting a finished design and preparing placed images.

use std::fs;
use std::path::Path;

use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use imaginify_core::*;

const W: u32 = 64;
const H: u32 = 48;

fn tmpdir() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}

/// A gradient design with the given alpha per pixel.
fn pixels(w: u32, h: u32, alpha: impl Fn(u32, u32) -> u8) -> Vec<u8> {
    RgbaImage::from_fn(w, h, |x, y| Rgba([(x * 7) as u8, (y * 5) as u8, 128, alpha(x, y)])).into_raw()
}

fn opaque() -> Vec<u8> {
    pixels(W, H, |_, _| 255)
}

fn settings(format: DesignFormat, name: &str) -> DesignExport {
    DesignExport {
        width: W,
        height: H,
        format,
        quality: 85,
        name: name.into(),
    }
}

fn export(rgba: Vec<u8>, e: &DesignExport, out: &Path) -> DesignSaved {
    export_design(rgba, e, out).unwrap_or_else(|err| panic!("{err:#}"))
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn exports_every_format() {
    for (format, ext, kind) in [
        (DesignFormat::Png, "png", ImageFormat::Png),
        (DesignFormat::Jpeg, "jpg", ImageFormat::Jpeg),
        (DesignFormat::Webp, "webp", ImageFormat::WebP),
    ] {
        let dir = tmpdir();
        let saved = export(opaque(), &settings(format, "Banner"), dir.path());
        assert_eq!(saved.out, dir.path().join(format!("Banner.{ext}")));
        let bytes = fs::read(&saved.out).unwrap();
        assert_eq!(saved.size, bytes.len() as u64);
        assert_eq!(image::guess_format(&bytes).unwrap(), kind, "{ext}");
        assert_eq!(image::load_from_memory(&bytes).unwrap().dimensions(), (W, H), "{ext}");
    }
}

#[test]
fn png_export_is_pixel_exact() {
    let dir = tmpdir();
    let rgba = pixels(W, H, |x, _| if x < W / 2 { 255 } else { 120 });
    let saved = export(rgba.clone(), &settings(DesignFormat::Png, "Exact"), dir.path());
    assert_eq!(image::open(&saved.out).unwrap().to_rgba8().into_raw(), rgba);
}

#[test]
fn opaque_design_is_saved_without_alpha() {
    let dir = tmpdir();
    for format in [DesignFormat::Png, DesignFormat::Webp] {
        let saved = export(opaque(), &settings(format, "Opaque"), dir.path());
        assert!(!image::open(&saved.out).unwrap().color().has_alpha(), "{format:?}");
    }
}

#[test]
fn png_and_webp_keep_transparency() {
    let dir = tmpdir();
    let rgba = pixels(W, H, |x, _| if x < W / 2 { 0 } else { 255 });
    for format in [DesignFormat::Png, DesignFormat::Webp] {
        let mut e = settings(format, "Clear");
        e.quality = 100; // lossless WebP, so the exact alpha survives
        let saved = export(rgba.clone(), &e, dir.path());
        let img = image::open(&saved.out).unwrap().to_rgba8();
        assert_eq!(img.get_pixel(1, 1).0[3], 0, "{format:?}");
        assert_eq!(img.get_pixel(W - 2, 1).0[3], 255, "{format:?}");
    }
}

#[test]
fn transparent_design_flattens_to_white_for_jpeg() {
    let dir = tmpdir();
    let rgba = RgbaImage::from_pixel(W, H, Rgba([0, 0, 0, 0])).into_raw();
    let saved = export(rgba, &settings(DesignFormat::Jpeg, "White"), dir.path());
    let img = image::open(&saved.out).unwrap().to_rgb8();
    assert!(
        img.pixels().all(|p| p.0.iter().all(|&c| c >= 250)),
        "transparent areas must become white"
    );
}

#[test]
fn jpeg_quality_changes_the_size() {
    let dir = tmpdir();
    let noisy = RgbaImage::from_fn(256, 256, |x, y| {
        let v = (x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503)) as u8;
        Rgba([v, v.wrapping_mul(3), v.wrapping_mul(7), 255])
    })
    .into_raw();
    let mut e = settings(DesignFormat::Jpeg, "Q");
    e.width = 256;
    e.height = 256;
    e.quality = 10;
    let low = export(noisy.clone(), &e, dir.path()).size;
    e.quality = 95;
    let high = export(noisy, &e, dir.path()).size;
    assert!(low < high, "quality 10 ({low} B) should be smaller than 95 ({high} B)");
}

#[test]
fn quality_out_of_range_is_clamped() {
    let dir = tmpdir();
    for q in [0, 255] {
        let mut e = settings(DesignFormat::Jpeg, "Clamp");
        e.quality = q;
        export(opaque(), &e, dir.path());
    }
}

#[test]
fn refuses_pixels_that_do_not_match_the_size() {
    let dir = tmpdir();
    let rgba = opaque();
    for bad in [
        rgba[..rgba.len() - 1].to_vec(),
        [rgba.clone(), vec![0; 4]].concat(),
        Vec::new(),
    ] {
        let err = export_design(bad, &settings(DesignFormat::Png, "Bad"), dir.path()).unwrap_err();
        assert!(format!("{err:#}").contains("do not match"), "{err:#}");
    }
    assert!(
        files_in(dir.path()).is_empty(),
        "nothing may be written for a refused design"
    );
}

#[test]
fn refuses_bad_sizes_before_reading_pixels() {
    let dir = tmpdir();
    for (w, h) in [
        (0, 10),
        (10, 0),
        (MAX_DESIGN_SIDE + 1, 1),
        (1, MAX_DESIGN_SIDE + 1),
        (u32::MAX, u32::MAX),
    ] {
        let mut e = settings(DesignFormat::Png, "Big");
        e.width = w;
        e.height = h;
        // A tiny buffer: the size check must fail first, without allocating for the claimed size.
        assert!(export_design(vec![0; 16], &e, dir.path()).is_err(), "{w} x {h}");
    }
    assert!(files_in(dir.path()).is_empty());
}

#[test]
fn pixel_length_is_checked_against_the_size() {
    let len = (W * H * 4) as usize;
    assert!(check_design_pixels(W, H, len).is_ok());
    for bad in [0, len - 1, len + 1, len + 4, usize::MAX] {
        let err = check_design_pixels(W, H, bad).unwrap_err();
        assert!(format!("{err:#}").contains("do not match"), "{bad}: {err:#}");
    }
    // A huge body claiming a tiny size is refused on the length, before anything is copied.
    assert!(check_design_pixels(1, 1, 1 << 30).is_err());
    // A bad size is refused before the length is looked at.
    let err = check_design_pixels(MAX_DESIGN_SIDE + 1, 1, 4).unwrap_err();
    assert!(format!("{err:#}").contains("too big"), "{err:#}");
}

#[test]
fn size_limits() {
    assert!(check_design_size(1, 1).is_ok());
    assert!(check_design_size(MAX_DESIGN_SIDE, MAX_DESIGN_SIDE).is_ok());
    assert!(check_design_size(MAX_DESIGN_SIDE + 1, 1).is_err());
    assert!(check_design_size(1, MAX_DESIGN_SIDE + 1).is_err());
    assert!(check_design_size(0, 1).is_err());
    assert_eq!(
        MAX_DESIGN_PIXELS,
        u64::from(MAX_DESIGN_SIDE) * u64::from(MAX_DESIGN_SIDE)
    );
}

#[test]
fn never_replaces_an_existing_file() {
    let dir = tmpdir();
    let existing = dir.path().join("Banner.png");
    fs::write(&existing, b"keep me").unwrap();
    let first = export(opaque(), &settings(DesignFormat::Png, "Banner"), dir.path());
    let second = export(opaque(), &settings(DesignFormat::Png, "Banner"), dir.path());
    assert_eq!(first.out, dir.path().join("Banner (2).png"));
    assert_eq!(second.out, dir.path().join("Banner (3).png"));
    assert_eq!(fs::read(&existing).unwrap(), b"keep me");
}

#[test]
fn creates_a_missing_output_folder() {
    let dir = tmpdir();
    let out = dir.path().join("new").join("folder");
    let saved = export(opaque(), &settings(DesignFormat::Png, "Here"), &out);
    assert_eq!(saved.out, out.join("Here.png"));
}

#[test]
fn a_name_cannot_leave_the_output_folder() {
    let dir = tmpdir();
    let out = dir.path().join("out");
    for name in [
        "../escape",
        "..\\escape",
        "/etc/passwd",
        "C:\\Windows\\x",
        "sub/dir/name",
    ] {
        let saved = export(opaque(), &settings(DesignFormat::Png, name), &out);
        assert_eq!(saved.out.parent().unwrap(), out, "{name}");
    }
    assert!(!dir.path().join("escape.png").exists());
}

#[test]
fn file_names_are_made_safe() {
    for (input, expected) in [
        ("Winter sale", "Winter sale"),
        ("Café ☕ 2026", "Café ☕ 2026"),
        ("a/b\\c:d*e?f\"g<h>i|j", "abcdefghij"),
        ("  .hidden. ", "hidden"),
        ("name. . .", "name"),
        ("tab\there", "tabhere"),
        ("", "Design"),
        ("   ", "Design"),
        ("...", "Design"),
        ("/\\:*?", "Design"),
        ("CON", "_CON"),
        ("con", "_con"),
        ("nul.backup", "_nul.backup"),
        ("COM1", "_COM1"),
        ("LPT9 ", "_LPT9"),
        ("COM0", "_COM0"),
        ("COM\u{b9}", "_COM\u{b9}"),
        ("lpt\u{b3}.old", "_lpt\u{b3}.old"),
        ("CONIN$", "_CONIN$"),
        ("conout$", "_conout$"),
        ("COM10", "COM10"),
        ("Console", "Console"),
        ("CONTENT", "CONTENT"),
    ] {
        assert_eq!(design_file_base(input), expected, "{input:?}");
    }
    let long = design_file_base(&"x".repeat(300));
    assert_eq!(long.chars().count(), 120);
    let long_with_dots = design_file_base(&format!("{}.....tail", "y".repeat(119)));
    assert!(!long_with_dots.ends_with('.'), "{long_with_dots}");
}

fn write_png(path: &Path, img: &DynamicImage) {
    img.save_with_format(path, ImageFormat::Png).unwrap();
}

#[test]
fn design_source_scales_down_and_keeps_alpha() {
    let dir = tmpdir();
    let src = dir.path().join("logo.png");
    write_png(
        &src,
        &DynamicImage::ImageRgba8(RgbaImage::from_fn(400, 200, |x, _| {
            Rgba([200, 30, 30, if x < 200 { 0 } else { 255 }])
        })),
    );
    let p = design_source(&src, 100).unwrap();
    assert_eq!((p.width, p.height), (400, 200), "reports the full image size");
    assert_eq!(p.mime, "image/png");
    assert_eq!(image::guess_format(&p.data).unwrap(), ImageFormat::Png);
    let small = image::load_from_memory(&p.data).unwrap();
    assert_eq!(small.dimensions(), (100, 50));
    assert!(small.color().has_alpha());
    assert_eq!(small.to_rgba8().get_pixel(5, 25).0[3], 0);
}

#[test]
fn design_source_never_enlarges() {
    let dir = tmpdir();
    let src = dir.path().join("small.png");
    write_png(
        &src,
        &DynamicImage::ImageRgba8(RgbaImage::from_pixel(40, 30, Rgba([1, 2, 3, 255]))),
    );
    let p = design_source(&src, 4000).unwrap();
    assert_eq!(image::load_from_memory(&p.data).unwrap().dimensions(), (40, 30));
}

#[test]
fn design_source_max_side_is_clamped() {
    let dir = tmpdir();
    let src = dir.path().join("wide.png");
    write_png(
        &src,
        &DynamicImage::ImageRgba8(RgbaImage::from_pixel(40, 20, Rgba([1, 2, 3, 255]))),
    );
    let p = design_source(&src, 0).unwrap();
    assert_eq!(image::load_from_memory(&p.data).unwrap().dimensions(), (1, 1));
}

#[test]
fn design_source_refuses_a_non_image() {
    let dir = tmpdir();
    let src = dir.path().join("notes.png");
    fs::write(&src, b"not an image at all").unwrap();
    assert!(design_source(&src, 100).is_err());
}
