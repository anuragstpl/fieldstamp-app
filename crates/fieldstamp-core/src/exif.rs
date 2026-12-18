//! Writes standard EXIF tags (time, GPS position, altitude, direction) into a JPEG,
//! so gallery apps, Google Photos and GIS tools can read where a photo was taken.
//!
//! The stamp burned into the pixels is for people; these tags are for software.

use crate::time::{civil, Civil};

#[derive(Debug, Clone, Default)]
pub struct ExifMeta {
    /// When the photo was taken, Unix epoch milliseconds.
    pub taken_ms: i64,
    /// The phone's offset from UTC at that moment, in minutes (India: 330).
    pub tz_offset_min: i32,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// Metres above sea level.
    pub alt: Option<f64>,
    /// Direction the camera faced, degrees from true north.
    pub heading: Option<f64>,
    /// Horizontal GPS accuracy in metres.
    pub accuracy: Option<f64>,
    /// Address and note, for ImageDescription.
    pub description: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum JpegError {
    NotJpeg,
    Truncated,
    TooLarge,
}

impl std::fmt::Display for JpegError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            JpegError::NotJpeg => write!(f, "not a JPEG image"),
            JpegError::Truncated => write!(f, "the JPEG image is cut short"),
            JpegError::TooLarge => write!(f, "the EXIF block is too large"),
        }
    }
}

impl std::error::Error for JpegError {}

// TIFF field types.
const BYTE: u16 = 1;
const ASCII: u16 = 2;
const SHORT: u16 = 3;
const LONG: u16 = 4;
const RATIONAL: u16 = 5;
const UNDEFINED: u16 = 7;

struct Entry {
    tag: u16,
    kind: u16,
    count: u32,
    data: Vec<u8>, // little-endian value bytes
}

fn ascii(tag: u16, s: &str) -> Entry {
    let mut data = s.as_bytes().to_vec();
    data.push(0);
    Entry { tag, kind: ASCII, count: data.len() as u32, data }
}

fn short(tag: u16, v: u16) -> Entry {
    Entry { tag, kind: SHORT, count: 1, data: v.to_le_bytes().to_vec() }
}

fn long(tag: u16, v: u32) -> Entry {
    Entry { tag, kind: LONG, count: 1, data: v.to_le_bytes().to_vec() }
}

fn bytes(tag: u16, kind: u16, v: &[u8]) -> Entry {
    Entry { tag, kind, count: v.len() as u32, data: v.to_vec() }
}

fn rationals(tag: u16, vals: &[(u32, u32)]) -> Entry {
    let mut data = Vec::with_capacity(vals.len() * 8);
    for (n, d) in vals {
        data.extend_from_slice(&n.to_le_bytes());
        data.extend_from_slice(&d.to_le_bytes());
    }
    Entry { tag, kind: RATIONAL, count: vals.len() as u32, data }
}

fn rational(v: f64, denom: u32) -> (u32, u32) {
    let n = (v.abs() * denom as f64).round();
    (n.min(u32::MAX as f64) as u32, denom)
}

fn ifd_size(entries: &[Entry]) -> usize {
    let data: usize = entries.iter().filter(|e| e.data.len() > 4).map(|e| (e.data.len() + 1) & !1).sum();
    2 + entries.len() * 12 + 4 + data
}

/// Serialises one IFD at `offset` (relative to the TIFF header); `next` is the next IFD's offset or 0.
fn write_ifd(out: &mut Vec<u8>, offset: usize, entries: &mut [Entry], next: u32) {
    entries.sort_by_key(|e| e.tag);
    debug_assert_eq!(out.len(), offset);
    let mut data_at = offset + 2 + entries.len() * 12 + 4;
    let mut data_area = Vec::new();
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    for e in entries.iter() {
        out.extend_from_slice(&e.tag.to_le_bytes());
        out.extend_from_slice(&e.kind.to_le_bytes());
        out.extend_from_slice(&e.count.to_le_bytes());
        if e.data.len() <= 4 {
            let mut v = e.data.clone();
            v.resize(4, 0);
            out.extend_from_slice(&v);
        } else {
            out.extend_from_slice(&(data_at as u32).to_le_bytes());
            data_area.extend_from_slice(&e.data);
            if e.data.len() % 2 == 1 {
                data_area.push(0);
            }
            data_at += (e.data.len() + 1) & !1;
        }
    }
    out.extend_from_slice(&next.to_le_bytes());
    out.extend_from_slice(&data_area);
}

fn exif_datetime(c: &Civil) -> String {
    format!("{:04}:{:02}:{:02} {:02}:{:02}:{:02}", c.year, c.month, c.day, c.hour, c.minute, c.second)
}

/// The TIFF block (everything after "Exif\0\0") for these tags.
pub fn build_tiff(meta: &ExifMeta) -> Vec<u8> {
    let local = civil(meta.taken_ms + meta.tz_offset_min as i64 * 60_000);
    let utc = civil(meta.taken_ms);
    let stamp = exif_datetime(&local);
    let off = meta.tz_offset_min;
    let offset_str = format!("{}{:02}:{:02}", if off < 0 { '-' } else { '+' }, off.abs() / 60, off.abs() % 60);

    let mut ifd0 = vec![
        short(0x0112, 1), // orientation: pixels are already upright
        ascii(0x0131, "FieldStamp"),
        ascii(0x0132, &stamp),
        long(0x8769, 0), // Exif IFD pointer, patched below
    ];
    if let Some(d) = meta.description.as_deref().filter(|d| !d.trim().is_empty()) {
        ifd0.push(ascii(0x010E, d.trim()));
    }

    let mut exif = vec![
        bytes(0x9000, UNDEFINED, b"0232"),
        ascii(0x9003, &stamp),
        ascii(0x9004, &stamp),
        ascii(0x9010, &offset_str),
        ascii(0x9011, &offset_str),
        short(0xA001, 1), // sRGB
    ];

    let mut gps: Vec<Entry> = Vec::new();
    if let (Some(lat), Some(lon)) = (meta.lat, meta.lon) {
        let dms = |v: f64| {
            let (d, m, s) = crate::geo::dms_parts(v);
            [(d, 1), (m, 1), rational(s, 10_000)]
        };
        gps.push(bytes(0x0000, BYTE, &[2, 3, 0, 0]));
        gps.push(ascii(0x0001, if lat >= 0.0 { "N" } else { "S" }));
        gps.push(rationals(0x0002, &dms(lat)));
        gps.push(ascii(0x0003, if lon >= 0.0 { "E" } else { "W" }));
        gps.push(rationals(0x0004, &dms(lon)));
        if let Some(alt) = meta.alt {
            gps.push(bytes(0x0005, BYTE, &[if alt < 0.0 { 1 } else { 0 }]));
            gps.push(rationals(0x0006, &[rational(alt, 100)]));
        }
        gps.push(rationals(
            0x0007,
            &[(utc.hour as u32, 1), (utc.minute as u32, 1), (utc.second as u32, 1)],
        ));
        if let Some(h) = meta.heading {
            gps.push(ascii(0x0010, "T"));
            gps.push(rationals(0x0011, &[rational(crate::geo::normalize_deg(h), 100)]));
        }
        gps.push(ascii(0x001D, &format!("{:04}:{:02}:{:02}", utc.year, utc.month, utc.day)));
        if let Some(acc) = meta.accuracy {
            gps.push(rationals(0x001F, &[rational(acc, 100)]));
        }
        ifd0.push(long(0x8825, 0)); // GPS IFD pointer, patched below
    }

    // Lay the IFDs out one after another, then point IFD0 at the other two.
    let ifd0_at = 8usize;
    let exif_at = ifd0_at + ifd_size(&ifd0);
    let gps_at = exif_at + ifd_size(&exif);
    for e in ifd0.iter_mut() {
        match e.tag {
            0x8769 => e.data = (exif_at as u32).to_le_bytes().to_vec(),
            0x8825 => e.data = (gps_at as u32).to_le_bytes().to_vec(),
            _ => {}
        }
    }

    let mut out = Vec::with_capacity(gps_at + ifd_size(&gps));
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    out.extend_from_slice(&(ifd0_at as u32).to_le_bytes());
    write_ifd(&mut out, ifd0_at, &mut ifd0, 0);
    write_ifd(&mut out, exif_at, &mut exif, 0);
    if !gps.is_empty() {
        write_ifd(&mut out, gps_at, &mut gps, 0);
    }
    out
}

/// Returns the JPEG with its EXIF block replaced by one holding `meta`.
/// Everything else (pixels, other metadata) is copied unchanged.
pub fn add_exif(jpeg: &[u8], meta: &ExifMeta) -> Result<Vec<u8>, JpegError> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return Err(JpegError::NotJpeg);
    }
    let tiff = build_tiff(meta);
    let seg_len = 2 + 6 + tiff.len();
    if seg_len > 0xFFFF {
        return Err(JpegError::TooLarge);
    }
    let mut app1 = Vec::with_capacity(seg_len + 2);
    app1.extend_from_slice(&[0xFF, 0xE1]);
    app1.extend_from_slice(&(seg_len as u16).to_be_bytes());
    app1.extend_from_slice(b"Exif\0\0");
    app1.extend_from_slice(&tiff);

    let mut out = Vec::with_capacity(jpeg.len() + app1.len());
    out.extend_from_slice(&jpeg[..2]);
    let mut i = 2;
    let mut inserted = false;
    loop {
        // Skip fill bytes before a marker.
        while i < jpeg.len() && jpeg[i] == 0xFF && i + 1 < jpeg.len() && jpeg[i + 1] == 0xFF {
            i += 1;
        }
        if i + 4 > jpeg.len() || jpeg[i] != 0xFF {
            return Err(JpegError::Truncated);
        }
        let marker = jpeg[i + 1];
        if marker == 0xDA || marker == 0xD9 {
            // Start of scan (or an empty image): the rest is image data.
            if !inserted {
                out.extend_from_slice(&app1);
            }
            out.extend_from_slice(&jpeg[i..]);
            return Ok(out);
        }
        let len = u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]) as usize;
        if len < 2 || i + 2 + len > jpeg.len() {
            return Err(JpegError::Truncated);
        }
        let seg = &jpeg[i..i + 2 + len];
        let is_exif = marker == 0xE1 && seg.len() >= 10 && &seg[4..10] == b"Exif\0\0";
        let is_jfif = marker == 0xE0;
        if !inserted && !is_jfif {
            out.extend_from_slice(&app1);
            inserted = true;
        }
        if !is_exif {
            out.extend_from_slice(seg);
        }
        if is_jfif && !inserted {
            out.extend_from_slice(&app1);
            inserted = true;
        }
        i += 2 + len;
    }
}

/// Width and height from the JPEG's frame header.
pub fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 9 < jpeg.len() {
        if jpeg[i] != 0xFF {
            return None;
        }
        let marker = jpeg[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        let len = u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]) as usize;
        let is_sof = (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_sof {
            let h = u16::from_be_bytes([jpeg[i + 5], jpeg[i + 6]]) as u32;
            let w = u16::from_be_bytes([jpeg[i + 7], jpeg[i + 8]]) as u32;
            return Some((w, h));
        }
        if marker == 0xDA {
            return None;
        }
        i += 2 + len;
    }
    None
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A real 8x8 baseline JPEG (grey) with a JFIF header, like canvas.toBlob makes.
    pub fn tiny_jpeg() -> Vec<u8> {
        include_bytes!("../tests/fixtures/tiny.jpg").to_vec()
    }

    fn sample() -> ExifMeta {
        ExifMeta {
            taken_ms: 1_797_609_120_000, // 2026-12-18 15:52:00 UTC = 21:22 IST
            tz_offset_min: 330,
            lat: Some(28.6271),
            lon: Some(77.3653),
            alt: Some(201.5),
            heading: Some(47.0),
            accuracy: Some(4.2),
            description: Some("Plot 14, Sector 62, Noida".into()),
        }
    }

    #[test]
    fn size_from_header() {
        assert_eq!(jpeg_size(&tiny_jpeg()), Some((8, 8)));
    }

    #[test]
    fn writes_readable_gps_tags() {
        let out = add_exif(&tiny_jpeg(), &sample()).unwrap();
        assert_eq!(jpeg_size(&out), Some((8, 8)));
        // The image data is untouched: the file still ends with the same scan.
        assert!(out.ends_with(&tiny_jpeg()[tiny_jpeg().len() - 20..]));

        let exif = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(&out)).unwrap();
        let get = |tag| exif.get_field(tag, exif::In::PRIMARY).unwrap().display_value().to_string();
        assert_eq!(get(exif::Tag::GPSLatitudeRef), "N");
        assert_eq!(get(exif::Tag::GPSLongitudeRef), "E");
        assert_eq!(get(exif::Tag::DateTimeOriginal), "2026-12-18 21:22:00");
        assert_eq!(get(exif::Tag::OffsetTimeOriginal), "\"+05:30\"");
        assert_eq!(get(exif::Tag::GPSDateStamp), "2026-12-18");
        assert_eq!(get(exif::Tag::Software), "\"FieldStamp\"");

        let lat = exif.get_field(exif::Tag::GPSLatitude, exif::In::PRIMARY).unwrap();
        if let exif::Value::Rational(v) = &lat.value {
            let deg = v[0].to_f64() + v[1].to_f64() / 60.0 + v[2].to_f64() / 3600.0;
            assert!((deg - 28.6271).abs() < 1e-6, "{deg}");
        } else {
            panic!("latitude is not rational");
        }
        let dir = exif.get_field(exif::Tag::GPSImgDirection, exif::In::PRIMARY).unwrap();
        if let exif::Value::Rational(v) = &dir.value {
            assert!((v[0].to_f64() - 47.0).abs() < 1e-9);
        }
        let alt = exif.get_field(exif::Tag::GPSAltitude, exif::In::PRIMARY).unwrap();
        if let exif::Value::Rational(v) = &alt.value {
            assert!((v[0].to_f64() - 201.5).abs() < 1e-9);
        }
    }

    #[test]
    fn replaces_old_exif_and_handles_no_gps() {
        let first = add_exif(&tiny_jpeg(), &sample()).unwrap();
        let meta = ExifMeta { lat: None, lon: None, description: None, ..sample() };
        let second = add_exif(&first, &meta).unwrap();
        // Exactly one EXIF block, and it has no GPS position.
        assert_eq!(second.windows(6).filter(|w| w == b"Exif\0\0").count(), 1);
        let exif = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(&second)).unwrap();
        assert!(exif.get_field(exif::Tag::GPSLatitude, exif::In::PRIMARY).is_none());
        assert!(exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY).is_some());
    }

    #[test]
    fn rejects_non_jpeg() {
        assert_eq!(add_exif(b"\x89PNG\r\n", &sample()), Err(JpegError::NotJpeg));
        assert_eq!(add_exif(&tiny_jpeg()[..30], &sample()), Err(JpegError::Truncated));
    }
}
