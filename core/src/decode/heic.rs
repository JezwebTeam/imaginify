//! HEIC/HEIF input, decoded by the operating system: ImageIO on macOS, WIC on
//! Windows. Imaginify never bundles an HEVC decoder (patents, LGPL, and a large
//! C attack surface); the OS vendor licenses and maintains it. HEIC is never
//! written.

// Elsewhere (Linux CI only) the shared helpers below have no caller.
#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

use std::fs::File;
use std::io::Read;

use super::MAX_INPUT_BYTES;
use std::path::Path;

use anyhow::{bail, Context, Result};
use image::DynamicImage;

const INCOMPLETE: &str = "HEIC file is incomplete or damaged (was it fully copied or downloaded?)";
const SEVERAL_IMAGES: &str = "HEIC with several images: only the main one was kept";

/// Pixels from the OS decoder, before `normalise`.
pub(super) struct Raw {
    pub img: DynamicImage,
    /// Colour profile still to apply (Windows); `None` when already sRGB.
    pub icc: Option<Vec<u8>>,
    /// The RGBA samples are premultiplied by alpha (macOS).
    pub premultiplied: bool,
    pub note: Option<&'static str>,
}

/// HEIF from its content: an ISO-BMFF `ftyp` box naming an HEVC image brand,
/// or the generic HEIF brands without an AVIF one. AVIF is not accepted.
pub(super) fn is_heif(path: &Path) -> bool {
    let mut head = [0u8; 256];
    let Ok(mut f) = File::open(path) else {
        return false;
    };
    let mut n = 0;
    while n < head.len() {
        match f.read(&mut head[n..]) {
            Ok(0) | Err(_) => break,
            Ok(k) => n += k,
        }
    }
    is_heif_header(&head[..n])
}

fn is_heif_header(head: &[u8]) -> bool {
    if head.len() < 16 || &head[4..8] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
    let end = size.clamp(16, head.len());
    // Major brand, then (after the 4-byte minor version) the compatible brands.
    let brands = std::iter::once(&head[8..12]).chain(head[16..end].as_chunks::<4>().0.iter().map(|b| b.as_slice()));
    let (mut hevc, mut generic, mut avif) = (false, false, false);
    for b in brands {
        match b {
            b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" | b"hevm" | b"hevs" => hevc = true,
            b"mif1" | b"msf1" => generic = true,
            b"avif" | b"avis" => avif = true,
            _ => {}
        }
    }
    hevc || (generic && !avif)
}

/// Refuse a declared size before anything that large is allocated.
fn check_size(width: u64, height: u64, max_bytes: u64) -> Result<()> {
    if width == 0 || height == 0 {
        bail!("corrupt HEIC file (no image size)");
    }
    if width.saturating_mul(height).saturating_mul(4) > max_bytes {
        bail!(
            "image too large to open (over {} MB decoded)",
            max_bytes / (1024 * 1024)
        );
    }
    Ok(())
}

/// RGBA with every alpha at 255 becomes RGB (smaller, and JPEG-ready).
fn drop_opaque_alpha(rgba: Vec<u8>, width: u32, height: u32) -> Result<DynamicImage> {
    let img = image::RgbaImage::from_raw(width, height, rgba)
        .ok_or_else(|| anyhow::anyhow!("HEIC decoder returned a short buffer"))?;
    if img.as_raw().as_chunks::<4>().0.iter().all(|p| p[3] == 255) {
        Ok(DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(img).into_rgb8()))
    } else {
        Ok(DynamicImage::ImageRgba8(img))
    }
}

/// Read the file (its size is already capped by `MAX_INPUT_BYTES`), refuse a
/// truncated one, and hand the bytes to the OS decoder.
pub(super) fn decode(path: &Path, max_bytes: u64) -> Result<Raw> {
    let cannot_read = || format!("cannot read {}", path.display());
    // Bounded even if the file grew after the size check (still syncing).
    let mut bytes = Vec::new();
    File::open(path)
        .with_context(cannot_read)?
        .take(MAX_INPUT_BYTES + 1)
        .read_to_end(&mut bytes)
        .with_context(cannot_read)?;
    if bytes.len() as u64 > MAX_INPUT_BYTES {
        bail!("file too large to open (over {} MB)", MAX_INPUT_BYTES / (1024 * 1024));
    }
    check_complete(&bytes)?;
    os::decode(bytes, max_bytes)
}

/// The header box (`meta`, or `moov` for a sequence) and the image data
/// (`mdat`) must each be present and whole. ImageIO decodes a cut-off HEIC as
/// a black picture and reports success, so a partial copy or download is
/// caught here instead. After both, anything that is not one of those boxes
/// (a vendor trailer - Samsung Gallery appends one - or a cut-short extra
/// box) is ignored: the picture itself is complete.
///
/// A HEIF that keeps all its pixels inside `meta` (an `idat` box, no `mdat`)
/// is refused: an `idat` alone cannot show the picture is all there (iPhone
/// grid photos keep their tile layout in one), and no camera or phone writes
/// such files.
fn check_complete(b: &[u8]) -> Result<()> {
    let len = b.len() as u64;
    let (mut header_box, mut mdat) = (false, false);
    let mut pos = 0u64;
    while pos < len {
        let complete = header_box && mdat;
        let rest = &b[pos as usize..];
        if rest.len() < 8 {
            if complete {
                break;
            }
            bail!(INCOMPLETE);
        }
        let kind = &rest[4..8];
        let essential = matches!(kind, b"meta" | b"moov" | b"mdat");
        let size32 = u32::from_be_bytes([rest[0], rest[1], rest[2], rest[3]]);
        let (size, header) = match size32 {
            0 => (len - pos, 8), // runs to the end of the file
            1 => match rest.get(8..16) {
                Some(large) => (u64::from_be_bytes(large.try_into()?), 16),
                None => (u64::MAX, 16), // header itself cut short
            },
            s => (u64::from(s), 8),
        };
        if size < header || size > len - pos {
            if complete && !essential {
                break;
            }
            bail!(INCOMPLETE);
        }
        match kind {
            b"meta" | b"moov" => header_box = true,
            b"mdat" => mdat = true,
            _ => {}
        }
        pos += size;
    }
    if !(header_box && mdat) {
        bail!(INCOMPLETE);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
mod os {
    use super::{check_size, drop_opaque_alpha, Raw, SEVERAL_IMAGES};
    use anyhow::{anyhow, Result};
    use objc2_core_foundation::{CFBoolean, CFData, CFDictionary, CFNumber, CFString, CFType, CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{
        kCGColorSpaceSRGB, CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo,
    };
    use objc2_image_io::{
        kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth, kCGImageSourceCreateThumbnailFromImageAlways,
        kCGImageSourceCreateThumbnailWithTransform, kCGImageSourceThumbnailMaxPixelSize, CGImageSource,
    };

    fn unreadable() -> anyhow::Error {
        anyhow!("macOS could not read this HEIC file")
    }

    pub fn decode(bytes: Vec<u8>, max_bytes: u64) -> Result<Raw> {
        // The file's bytes, ImageIO's copy of them and the source are all
        // dropped once the image is made, before the bitmap is allocated.
        let (img, note) = upright_image(bytes, max_bytes)?;
        let (w, h) = (CGImage::width(Some(&img)), CGImage::height(Some(&img)));
        check_size(w as u64, h as u64, max_bytes)?;
        let (w32, h32) = (u32::try_from(w)?, u32::try_from(h)?);

        let alpha = CGImage::alpha_info(Some(&img));
        let has_alpha = !matches!(
            alpha,
            CGImageAlphaInfo::None | CGImageAlphaInfo::NoneSkipLast | CGImageAlphaInfo::NoneSkipFirst
        );
        let info = if has_alpha {
            CGImageAlphaInfo::PremultipliedLast
        } else {
            CGImageAlphaInfo::NoneSkipLast
        };
        // Drawing into an sRGB bitmap converts from the file's colour space
        // (Display P3 on iPhones) and tone-maps HDR to SDR.
        // SAFETY: Apple's constant.
        let srgb = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB })).ok_or_else(unreadable)?;
        let mut buf = vec![0u8; w * h * 4];
        // SAFETY: `buf` holds h rows of w*4 bytes and outlives the context,
        // which is dropped before `buf` is read.
        let ctx = unsafe {
            CGBitmapContextCreate(
                buf.as_mut_ptr().cast(),
                w,
                h,
                8,
                w * 4,
                Some(&srgb),
                info.0, // default byte order: R, G, B, A in memory
            )
        }
        .ok_or_else(unreadable)?;
        CGContext::draw_image(
            Some(&ctx),
            CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64)),
            Some(&img),
        );
        drop(ctx);
        drop(img);

        if has_alpha {
            let img = drop_opaque_alpha(buf, w32, h32)?;
            let premultiplied = matches!(img, image::DynamicImage::ImageRgba8(_));
            return Ok(Raw {
                img,
                icc: None,
                premultiplied,
                note,
            });
        }
        // NoneSkipLast leaves the fourth byte undefined: pack to RGB in place.
        let pixels = w * h;
        for i in 1..pixels {
            let (src, dst) = (i * 4, i * 3);
            buf.copy_within(src..src + 3, dst);
        }
        buf.truncate(pixels * 3);
        buf.shrink_to_fit();
        let img = image::RgbImage::from_raw(w32, h32, buf).ok_or_else(unreadable)?;
        Ok(Raw {
            img: image::DynamicImage::ImageRgb8(img),
            icc: None,
            premultiplied: false,
            note,
        })
    }

    /// The primary image at full size, with the file's rotation/mirroring
    /// applied: the same upright picture Preview shows.
    fn upright_image(
        bytes: Vec<u8>,
        max_bytes: u64,
    ) -> Result<(objc2_core_foundation::CFRetained<CGImage>, Option<&'static str>)> {
        let data = CFData::from_bytes(&bytes);
        drop(bytes);
        // SAFETY: no options dictionary.
        let src = unsafe { CGImageSource::with_data(&data, None) }.ok_or_else(unreadable)?;
        // SAFETY: plain getters on a valid source.
        let kind = unsafe { src.r#type() }.map(|t| t.to_string()).unwrap_or_default();
        if !(kind.contains("heic") || kind.contains("heif")) {
            return Err(unreadable());
        }
        let count = unsafe { src.count() };
        if count == 0 {
            return Err(unreadable());
        }
        let index = match unsafe { src.primary_image_index() } {
            i if i < count => i,
            _ => 0,
        };
        let note = (count > 1).then_some(SEVERAL_IMAGES);
        let props = unsafe { src.properties_at_index(index, None) }.ok_or_else(unreadable)?;
        // SAFETY: image property dictionaries are keyed by CFString.
        let props: &CFDictionary<CFString, CFType> = unsafe { props.cast_unchecked() };
        let dim = |key: &CFString| -> u64 {
            props
                .get(key)
                .and_then(|v| v.downcast::<CFNumber>().ok())
                .and_then(|n| n.as_i64())
                .and_then(|v| u64::try_from(v).ok())
                .unwrap_or(0)
        };
        // SAFETY: ImageIO's exported key constants.
        let (width, height) = unsafe { (dim(kCGImagePropertyPixelWidth), dim(kCGImagePropertyPixelHeight)) };
        check_size(width, height, max_bytes)?;

        let side = CFNumber::new_i64(width.max(height) as i64);
        let (keys, values): ([&CFType; 3], [&CFType; 3]) = unsafe {
            (
                [
                    kCGImageSourceCreateThumbnailFromImageAlways.as_ref(),
                    kCGImageSourceCreateThumbnailWithTransform.as_ref(),
                    kCGImageSourceThumbnailMaxPixelSize.as_ref(),
                ],
                [
                    CFBoolean::new(true).as_ref(),
                    CFBoolean::new(true).as_ref(),
                    side.as_ref(),
                ],
            )
        };
        let opts = CFDictionary::<CFType, CFType>::from_slices(&keys, &values);
        // SAFETY: the options are ImageIO keys with values of the documented types.
        let img = unsafe { src.thumbnail_at_index(index, Some(opts.as_opaque())) }.ok_or_else(unreadable)?;
        Ok((img, note))
    }
}

#[cfg(windows)]
mod os {
    //! Needs Microsoft's "HEIF Image Extensions" and "HEVC Video Extensions"
    //! (Microsoft Store). Untested on real hardware as of 2026-12-24: check
    //! orientation (no double rotation), Display P3 and the missing-extension
    //! messages on a Windows PC before relying on it.

    use super::{check_size, drop_opaque_alpha, Raw, SEVERAL_IMAGES};
    use anyhow::{anyhow, Result};
    use image::metadata::Orientation;
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::Foundation::WINCODEC_ERR_COMPONENTNOTFOUND;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatHeif, GUID_WICPixelFormat32bppRGBA, IWICBitmapFrameDecode,
        IWICColorContext, IWICImagingFactory, IWICPalette, WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom,
        WICColorContextProfile, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToUInt16, PROPVARIANT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };

    const NEEDS_EXTENSIONS: &str = "Windows can't open HEIC files yet: install \"HEIF Image Extensions\" and \"HEVC Video Extensions\" from the Microsoft Store, then try again";

    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            // SAFETY: paired with a successful CoInitializeEx on this thread.
            unsafe { CoUninitialize() };
        }
    }

    const NEEDS_HEVC: &str = "If \"HEVC Video Extensions\" is not installed, install it from the Microsoft Store";

    /// Media Foundation found no HEVC decoder (MF_E_TOPO_CODEC_NOT_FOUND).
    const MF_CODEC_NOT_FOUND: windows::core::HRESULT = windows::core::HRESULT(0xC00D5212_u32 as i32);

    /// Only a missing codec means "install the extensions"; anything else is
    /// reported as it is.
    fn open_error(e: windows::core::Error) -> anyhow::Error {
        match e.code() {
            WINCODEC_ERR_COMPONENTNOTFOUND => anyhow!(NEEDS_EXTENSIONS),
            MF_CODEC_NOT_FOUND => anyhow!("Windows could not decode this HEIC file. {NEEDS_HEVC}"),
            _ => anyhow!("Windows could not read this HEIC file ({e})"),
        }
    }

    pub fn decode(bytes: Vec<u8>, max_bytes: u64) -> Result<Raw> {
        // SAFETY: COM calls on interfaces WIC hands back; every buffer passed
        // is sized for the call. The stream reads `bytes`, a parameter, which
        // is dropped after every COM object here (they are locals).
        unsafe {
            // A thread already in another apartment (RPC_E_CHANGED_MODE) can
            // still create in-process WIC objects; only balance our own init.
            let _com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok().then_some(Com);
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            // Decoding from memory (not the path) avoids WIC's 260-character
            // path limit; the read was already size-checked.
            let stream = factory.CreateStream()?;
            stream.InitializeFromMemory(&bytes)?;
            let decoder = factory
                .CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)
                .map_err(open_error)?;
            if decoder.GetContainerFormat().ok() != Some(GUID_ContainerFormatHeif) {
                return Err(anyhow!(NEEDS_EXTENSIONS));
            }
            let note = (decoder.GetFrameCount().unwrap_or(1) > 1).then_some(SEVERAL_IMAGES);
            let frame = decoder.GetFrame(0).map_err(open_error)?;
            let (mut w, mut h) = (0u32, 0u32);
            frame.GetSize(&mut w, &mut h)?;
            check_size(w.into(), h.into(), max_bytes)?;
            let orientation = orientation(&frame);
            let icc = icc_profile(&factory, &frame);

            let conv = factory.CreateFormatConverter()?;
            conv.Initialize(
                &frame,
                &GUID_WICPixelFormat32bppRGBA,
                WICBitmapDitherTypeNone,
                None::<&IWICPalette>,
                0.0,
                WICBitmapPaletteTypeCustom,
            )
            .map_err(open_error)?;
            let mut buf = vec![0u8; w as usize * h as usize * 4];
            // Without the HEVC extension the decoder exists but cannot
            // produce pixels; that failure surfaces here.
            conv.CopyPixels(std::ptr::null(), w * 4, &mut buf)
                .map_err(|e| anyhow!("Windows could not decode this HEIC file ({e}). {NEEDS_HEVC}"))?;
            let mut img = drop_opaque_alpha(buf, w, h)?;
            img.apply_orientation(orientation);
            Ok(Raw {
                img,
                icc,
                premultiplied: false,
                note,
            })
        }
    }

    /// EXIF-style orientation (1-8) from the photo metadata policy.
    unsafe fn orientation(frame: &IWICBitmapFrameDecode) -> Orientation {
        let read = || -> Option<u16> {
            let reader = frame.GetMetadataQueryReader().ok()?;
            let mut value = PROPVARIANT::default();
            let name = HSTRING::from("System.Photo.Orientation");
            reader.GetMetadataByName(PCWSTR(name.as_ptr()), &mut value).ok()?;
            let v = PropVariantToUInt16(&value).ok();
            let _ = PropVariantClear(&mut value);
            v
        };
        read()
            .and_then(|v| u8::try_from(v).ok())
            .and_then(Orientation::from_exif)
            .unwrap_or(Orientation::NoTransforms)
    }

    /// The frame's embedded ICC profile, if it has one. The size queries pass
    /// NULL as documented (the safe wrappers would pass a dangling pointer).
    unsafe fn icc_profile(factory: &IWICImagingFactory, frame: &IWICBitmapFrameDecode) -> Option<Vec<u8>> {
        let mut count = 0u32;
        (Interface::vtable(frame).GetColorContexts)(Interface::as_raw(frame), 0, std::ptr::null_mut(), &mut count)
            .ok()
            .ok()?;
        if count == 0 || count > 16 {
            return None;
        }
        let mut contexts: Vec<Option<IWICColorContext>> = Vec::with_capacity(count as usize);
        for _ in 0..count {
            contexts.push(Some(factory.CreateColorContext().ok()?));
        }
        frame.GetColorContexts(&mut contexts, &mut count).ok()?;
        for ctx in contexts.iter().take(count as usize).flatten() {
            if ctx.GetType().ok() != Some(WICColorContextProfile) {
                continue;
            }
            let mut len = 0u32;
            (Interface::vtable(ctx).GetProfileBytes)(Interface::as_raw(ctx), 0, std::ptr::null_mut(), &mut len)
                .ok()
                .ok()?;
            if len == 0 || len > 16 * 1024 * 1024 {
                return None;
            }
            let mut bytes = vec![0u8; len as usize];
            ctx.GetProfileBytes(&mut bytes, &mut len).ok()?;
            bytes.truncate(len as usize);
            return Some(bytes);
        }
        None
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod os {
    use super::Raw;
    use anyhow::{bail, Result};

    pub fn decode(_bytes: Vec<u8>, _max_bytes: u64) -> Result<Raw> {
        bail!("HEIC files can only be opened on macOS and Windows")
    }
}

#[cfg(test)]
mod tests {
    use super::{check_complete, is_heif_header};

    fn bx(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut v = ((8 + body.len()) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(kind);
        v.extend_from_slice(body);
        v
    }

    #[test]
    fn complete_files_pass_the_box_walk() {
        let mut f = [
            bx(b"ftyp", b"heic\0\0\0\0mif1"),
            bx(b"meta", &[0; 20]),
            bx(b"mdat", &[1; 100]),
        ]
        .concat();
        assert!(check_complete(&f).is_ok());
        f.extend_from_slice(&[0, 0, 0]); // trailing zero padding
        assert!(check_complete(&f).is_ok());
        // 64-bit size, and size 0 = to the end of the file.
        let mut large = 1u32.to_be_bytes().to_vec();
        large.extend_from_slice(b"mdat");
        large.extend_from_slice(&(16u64 + 4).to_be_bytes());
        large.extend_from_slice(&[7; 4]);
        let f = [bx(b"ftyp", b"heic\0\0\0\0"), bx(b"meta", &[0; 8]), large].concat();
        assert!(check_complete(&f).is_ok());
        let mut to_end = 0u32.to_be_bytes().to_vec();
        to_end.extend_from_slice(b"mdat");
        to_end.extend_from_slice(&[7; 40]);
        let f = [bx(b"ftyp", b"heic\0\0\0\0"), bx(b"meta", &[0; 8]), to_end].concat();
        assert!(check_complete(&f).is_ok());
        // A vendor trailer, or a cut-short extra box, after a complete image.
        let base = [
            bx(b"ftyp", b"heic\0\0\0\0"),
            bx(b"meta", &[0; 8]),
            bx(b"mdat", &[1; 40]),
        ]
        .concat();
        assert!(check_complete(&[base.as_slice(), b"SEFHxxxxxxxxSEFT"].concat()).is_ok());
        assert!(check_complete(&[base.as_slice(), b"abc"].concat()).is_ok());
        assert!(check_complete(&[base.as_slice(), &bx(b"mpvd", &[2; 50])[..30]].concat()).is_ok());
    }

    #[test]
    fn truncated_files_fail_the_box_walk() {
        let f = [
            bx(b"ftyp", b"heic\0\0\0\0mif1"),
            bx(b"meta", &[0; 20]),
            bx(b"mdat", &[1; 100]),
        ]
        .concat();
        for cut in [f.len() - 1, f.len() - 50, 40, 10] {
            assert!(check_complete(&f[..cut]).is_err(), "cut at {cut}");
        }
        // Cut exactly between boxes: the image data is missing.
        let no_data = [bx(b"ftyp", b"heic\0\0\0\0"), bx(b"meta", &[0; 20])].concat();
        assert!(check_complete(&no_data).is_err());
        // An idat in meta (grid photos keep their tile layout there) does not
        // excuse a cut or missing mdat.
        let meta = [&[0u8; 4][..], &bx(b"idat", &[1; 8])].concat();
        let f = [bx(b"ftyp", b"heic\0\0\0\0"), bx(b"meta", &meta), bx(b"mdat", &[1; 100])].concat();
        assert!(check_complete(&f[..f.len() - 10]).is_err());
        let mdat_at = f.len() - 108;
        assert!(check_complete(&f[..mdat_at]).is_err(), "cut exactly before mdat");
        assert!(check_complete(&f[..mdat_at + 5]).is_err(), "cut inside the mdat header");
        // A second, cut-short mdat after a whole one still fails.
        let twice = [f.as_slice(), &bx(b"mdat", &[1; 100])[..50]].concat();
        assert!(check_complete(&twice).is_err());
        // A box smaller than its own header.
        let mut bad = f.clone();
        bad[0..4].copy_from_slice(&4u32.to_be_bytes());
        assert!(check_complete(&bad).is_err());
    }

    fn ftyp(major: &[u8; 4], compat: &[&[u8; 4]]) -> Vec<u8> {
        let size = 16 + 4 * compat.len();
        let mut v = (size as u32).to_be_bytes().to_vec();
        v.extend_from_slice(b"ftyp");
        v.extend_from_slice(major);
        v.extend_from_slice(&[0; 4]);
        for c in compat {
            v.extend_from_slice(*c);
        }
        v.extend_from_slice(&[0; 8]); // next box header
        v
    }

    #[test]
    fn recognises_heif_brands() {
        assert!(is_heif_header(&ftyp(b"heic", &[b"mif1", b"heic"])));
        assert!(is_heif_header(&ftyp(b"mif1", &[b"heic"])));
        assert!(is_heif_header(&ftyp(b"mif1", &[b"miaf"])));
        assert!(is_heif_header(&ftyp(b"hevc", &[])));
    }

    #[test]
    fn rejects_avif_and_video() {
        assert!(!is_heif_header(&ftyp(b"avif", &[b"mif1", b"miaf"])));
        assert!(!is_heif_header(&ftyp(b"mif1", &[b"avif"])));
        assert!(!is_heif_header(&ftyp(b"isom", &[b"mp41"])));
        assert!(!is_heif_header(b"\xff\xd8\xff\xe0 not an ftyp box"));
        assert!(!is_heif_header(b""));
    }
}
