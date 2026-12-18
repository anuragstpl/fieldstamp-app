//! A small PDF writer for site reports: text pages and full-page photos.
//!
//! Photos are embedded as they are (JPEG, `DCTDecode`), so a report is about as big as
//! its photos and builds in milliseconds even on a slow phone.

/// One photo page.
pub struct PdfPhoto {
    pub jpeg: Vec<u8>,
    /// Lines under the photo (time, coordinates, address, note...).
    pub caption: Vec<String>,
}

pub struct PdfReport {
    pub title: String,
    pub subtitle: Vec<String>,
    /// Rows for the index pages: (number, time, place).
    pub index: Vec<(String, String, String)>,
    pub photos: Vec<PdfPhoto>,
    /// Footer text on every page, e.g. "Sector 62 site · FieldStamp".
    pub footer: String,
}

const PAGE_W: f64 = 595.28; // A4
const PAGE_H: f64 = 841.89;
const MARGIN: f64 = 40.0;

/// WinAnsi bytes as a PDF hex string, so no escaping is needed.
fn pdf_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2 + 2);
    out.push('<');
    for ch in s.chars() {
        let b: u8 = match ch {
            ' '..='~' => ch as u8,
            '€' => 0x80,
            '‚' => 0x82,
            '…' => 0x85,
            '‘' => 0x91,
            '’' => 0x92,
            '“' => 0x93,
            '”' => 0x94,
            '•' => 0x95,
            '–' => 0x96,
            '—' => 0x97,
            '\u{a0}'..='\u{ff}' => ch as u32 as u8,
            '\t' => b' ',
            _ => b'?',
        };
        out.push_str(&format!("{:02X}", b));
    }
    out.push('>');
    out
}

/// Rough Helvetica advance width (em fraction) for line wrapping.
fn char_w(ch: char) -> f64 {
    match ch {
        'i' | 'j' | 'l' | '\'' | '.' | ',' | ':' | ';' | '!' | '|' | 'I' => 0.25,
        'f' | 't' | 'r' | ' ' | '(' | ')' | '[' | ']' | '-' => 0.33,
        'm' | 'w' | 'M' | 'W' | '@' => 0.85,
        'A'..='Z' | '0'..='9' => 0.64,
        _ => 0.54,
    }
}

pub fn text_width(s: &str, size: f64) -> f64 {
    s.chars().map(char_w).sum::<f64>() * size
}

/// Word-wraps `s` to `width` points; long words are cut.
pub fn wrap(s: &str, size: f64, width: f64) -> Vec<String> {
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in s.split_whitespace() {
        let candidate = if line.is_empty() { word.to_string() } else { format!("{line} {word}") };
        if text_width(&candidate, size) <= width {
            line = candidate;
            continue;
        }
        if !line.is_empty() {
            lines.push(std::mem::take(&mut line));
        }
        let mut w = String::new();
        for ch in word.chars() {
            w.push(ch);
            if text_width(&w, size) > width {
                w.pop();
                lines.push(std::mem::take(&mut w));
                w.push(ch);
            }
        }
        line = w;
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines
}

fn truncate(s: &str, size: f64, width: f64) -> String {
    if text_width(s, size) <= width {
        return s.to_string();
    }
    let mut out = String::new();
    for ch in s.chars() {
        out.push(ch);
        if text_width(&out, size) + text_width("...", size) > width {
            out.pop();
            break;
        }
    }
    out + "..."
}

struct Doc {
    objects: Vec<Vec<u8>>, // object bodies; object n is objects[n - 1]
}

impl Doc {
    fn add(&mut self, body: Vec<u8>) -> usize {
        self.objects.push(body);
        self.objects.len()
    }
    fn set(&mut self, n: usize, body: Vec<u8>) {
        self.objects[n - 1] = body;
    }
    fn stream(dict: &str, data: &[u8]) -> Vec<u8> {
        let mut v = format!("<< {} /Length {} >>\nstream\n", dict, data.len()).into_bytes();
        v.extend_from_slice(data);
        v.extend_from_slice(b"\nendstream");
        v
    }
    fn finish(self, root: usize) -> Vec<u8> {
        let mut out = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
        let mut offsets = Vec::with_capacity(self.objects.len());
        for (i, body) in self.objects.iter().enumerate() {
            offsets.push(out.len());
            out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            out.extend_from_slice(body);
            out.extend_from_slice(b"\nendobj\n");
        }
        let xref = out.len();
        out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", self.objects.len() + 1).as_bytes());
        for o in offsets {
            out.extend_from_slice(format!("{:010} 00000 n \n", o).as_bytes());
        }
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root {} 0 R /Info << /Producer (FieldStamp) >> >>\nstartxref\n{}\n%%EOF\n",
                self.objects.len() + 1,
                root,
                xref
            )
            .as_bytes(),
        );
        out
    }
}

struct Page {
    ops: String,
}

impl Page {
    fn new() -> Self {
        Page { ops: String::new() }
    }
    fn text(&mut self, x: f64, y: f64, size: f64, bold: bool, grey: f64, s: &str) {
        self.ops.push_str(&format!(
            "BT /{} {:.1} Tf {:.3} g {:.2} {:.2} Td {} Tj ET\n",
            if bold { "F2" } else { "F1" },
            size,
            grey,
            x,
            y,
            pdf_text(s)
        ));
    }
    fn rule(&mut self, x1: f64, y: f64, x2: f64, grey: f64) {
        self.ops.push_str(&format!("{:.3} G 0.6 w {:.2} {:.2} m {:.2} {:.2} l S\n", grey, x1, y, x2, y));
    }
    fn fill_rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64, g: f64, b: f64) {
        self.ops.push_str(&format!("{:.3} {:.3} {:.3} rg {:.2} {:.2} {:.2} {:.2} re f\n", r, g, b, x, y, w, h));
    }
    fn footer(&mut self, footer: &str, n: usize, total: usize) {
        self.rule(MARGIN, 34.0, PAGE_W - MARGIN, 0.8);
        self.text(MARGIN, 22.0, 8.0, false, 0.45, footer);
        let p = format!("{} / {}", n, total);
        self.text(PAGE_W - MARGIN - text_width(&p, 8.0), 22.0, 8.0, false, 0.45, &p);
    }
}

/// JPEG frame info needed to embed it: width, height, colour components.
fn jpeg_frame(jpeg: &[u8]) -> Option<(u32, u32, u8)> {
    let (w, h) = crate::exif::jpeg_size(jpeg)?;
    // Find the component count in the same SOF segment.
    let mut i = 2;
    while i + 9 < jpeg.len() {
        let marker = jpeg[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        let len = u16::from_be_bytes([jpeg[i + 2], jpeg[i + 3]]) as usize;
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            return Some((w, h, jpeg[i + 9]));
        }
        i += 2 + len;
    }
    None
}

const INDEX_ROWS: usize = 34;

/// Builds the whole report: a cover with the index, then one page per photo.
pub fn build(report: &PdfReport) -> Vec<u8> {
    let mut doc = Doc { objects: Vec::new() };
    let catalog = doc.add(Vec::new());
    let pages = doc.add(Vec::new());
    let f1 = doc.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_vec());
    let f2 =
        doc.add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>".to_vec());

    let index_pages = report.index.len().div_ceil(INDEX_ROWS).max(1);
    let total = index_pages + report.photos.len();
    let mut page_ids = Vec::new();
    let content_w = PAGE_W - 2.0 * MARGIN;

    let mut add_page = |doc: &mut Doc, page: Page, xobjects: &str| {
        let content = doc.add(Doc::stream("", page.ops.as_bytes()));
        let id = doc.add(
            format!(
                "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 {:.2} {:.2}] /Resources << /Font << /F1 {} 0 R /F2 {} 0 R >>{} >> /Contents {} 0 R >>",
                pages, PAGE_W, PAGE_H, f1, f2, xobjects, content
            )
            .into_bytes(),
        );
        page_ids.push(id);
    };

    // Cover and index.
    for p in 0..index_pages {
        let mut page = Page::new();
        let mut y = PAGE_H - MARGIN - 10.0;
        if p == 0 {
            page.fill_rect(MARGIN, y + 2.0, 36.0, 4.0, 1.0, 0.824, 0.247);
            y -= 26.0;
            for line in wrap(&report.title, 24.0, content_w) {
                page.text(MARGIN, y, 24.0, true, 0.07, &line);
                y -= 30.0;
            }
            for line in &report.subtitle {
                page.text(MARGIN, y, 11.0, false, 0.3, line);
                y -= 16.0;
            }
            y -= 18.0;
        } else {
            page.text(MARGIN, y, 12.0, true, 0.07, "Photos (continued)");
            y -= 24.0;
        }
        page.text(MARGIN, y, 8.5, true, 0.35, "NO.");
        page.text(MARGIN + 36.0, y, 8.5, true, 0.35, "TAKEN");
        page.text(MARGIN + 150.0, y, 8.5, true, 0.35, "PLACE");
        y -= 7.0;
        page.rule(MARGIN, y, PAGE_W - MARGIN, 0.75);
        y -= 13.0;
        for (num, when, place) in report.index.iter().skip(p * INDEX_ROWS).take(INDEX_ROWS) {
            if y < 60.0 {
                break;
            }
            page.text(MARGIN, y, 9.0, true, 0.1, num);
            page.text(MARGIN + 36.0, y, 9.0, false, 0.2, when);
            page.text(MARGIN + 150.0, y, 9.0, false, 0.2, &truncate(place, 9.0, content_w - 150.0));
            y -= 17.5;
        }
        if report.index.is_empty() {
            page.text(MARGIN, y, 10.0, false, 0.4, "No photos in this project yet.");
        }
        page.footer(&report.footer, p + 1, total);
        add_page(&mut doc, page, "");
    }

    // One page per photo.
    for (k, photo) in report.photos.iter().enumerate() {
        let mut page = Page::new();
        let n = index_pages + k + 1;
        let top = PAGE_H - MARGIN;
        page.text(MARGIN, top - 8.0, 9.0, true, 0.1, &format!("Photo {} of {}", k + 1, report.photos.len()));

        let caption_lines: Vec<String> =
            photo.caption.iter().flat_map(|c| wrap(c, 10.0, content_w)).take(9).collect();
        let caption_h = caption_lines.len() as f64 * 14.5 + 10.0;
        let box_top = top - 20.0;
        let box_bottom = 44.0 + caption_h;
        let mut xobjects = String::new();
        let mut img_bottom = box_top;
        if let Some((w, h, comps)) = jpeg_frame(&photo.jpeg) {
            let space = match comps {
                1 => "/DeviceGray",
                4 => "/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]",
                _ => "/DeviceRGB",
            };
            let img = doc.add(Doc::stream(
                &format!(
                    "/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace {} /BitsPerComponent 8 /Filter /DCTDecode",
                    w, h, space
                ),
                &photo.jpeg,
            ));
            let avail_h = box_top - box_bottom;
            let scale = (content_w / w as f64).min(avail_h / h as f64);
            let (dw, dh) = (w as f64 * scale, h as f64 * scale);
            let x = MARGIN + (content_w - dw) / 2.0;
            let y = box_top - dh;
            page.ops.push_str(&format!("q {:.2} 0 0 {:.2} {:.2} {:.2} cm /Im1 Do Q\n", dw, dh, x, y));
            xobjects = format!(" /XObject << /Im1 {} 0 R >>", img);
            img_bottom = y;
        } else {
            page.text(MARGIN, box_top - 20.0, 10.0, false, 0.4, "This photo could not be read.");
            img_bottom = box_top - 30.0;
        }
        let mut y = img_bottom - 18.0;
        for (i, line) in caption_lines.iter().enumerate() {
            page.text(MARGIN, y, 10.0, i == 0, if i == 0 { 0.07 } else { 0.25 }, line);
            y -= 14.5;
        }
        page.footer(&report.footer, n, total);
        add_page(&mut doc, page, &xobjects);
    }

    let kids: Vec<String> = page_ids.iter().map(|id| format!("{} 0 R", id)).collect();
    doc.set(pages, format!("<< /Type /Pages /Kids [{}] /Count {} >>", kids.join(" "), page_ids.len()).into_bytes());
    doc.set(catalog, format!("<< /Type /Catalog /Pages {} 0 R >>", pages).into_bytes());
    doc.finish(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn photo() -> Vec<u8> {
        include_bytes!("../tests/fixtures/photo.jpg").to_vec()
    }

    #[test]
    fn text_is_winansi_hex() {
        assert_eq!(pdf_text("A°"), "<41B0>");
        assert_eq!(pdf_text("नमस्ते"), "<3F3F3F3F3F3F>");
    }

    #[test]
    fn wraps_long_text() {
        let lines = wrap("Plot 14, Sector 62, Noida, Uttar Pradesh 201309, India, near the boundary wall", 10.0, 150.0);
        assert!(lines.len() >= 3);
        assert!(lines.iter().all(|l| text_width(l, 10.0) <= 150.0));
        let cut = wrap("Averyveryveryveryverylongwordwithoutanyspaces", 10.0, 60.0);
        assert!(cut.len() > 1);
    }

    #[test]
    fn report_structure_is_valid() {
        let report = PdfReport {
            title: "Sector 62 site".into(),
            subtitle: vec!["2 photos · 18 Dec 2026".into()],
            index: vec![
                ("1".into(), "18 Dec 21:12".into(), "Plot 14, Sector 62".into()),
                ("2".into(), "18 Dec 21:14".into(), "Gate 2".into()),
            ],
            photos: vec![
                PdfPhoto { jpeg: photo(), caption: vec!["18 Dec 2026 · 21:12".into(), "28.62710° N".into()] },
                PdfPhoto { jpeg: b"not a jpeg".to_vec(), caption: vec!["broken".into()] },
            ],
            footer: "Sector 62 site · FieldStamp".into(),
        };
        let pdf = build(&report);
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.starts_with("%PDF-1.4"));
        assert!(s.contains("/Count 3"));
        assert!(s.contains("/Filter /DCTDecode"));
        // Every xref offset points at "n 0 obj" (checked on the raw bytes: photos are binary).
        let find = |hay: &[u8], needle: &[u8]| hay.windows(needle.len()).rposition(|w| w == needle);
        let sx = find(&pdf, b"startxref\n").unwrap() + 10;
        let end = sx + pdf[sx..].iter().position(|&b| b == b'\n').unwrap();
        let start: usize = std::str::from_utf8(&pdf[sx..end]).unwrap().parse().unwrap();
        assert!(pdf[start..].starts_with(b"xref"));
        let table = std::str::from_utf8(&pdf[start..]).unwrap();
        let rows: Vec<&str> = table.lines().skip(3).take_while(|l| l.ends_with(" n ")).collect();
        assert!(rows.len() >= 8);
        for (i, line) in rows.iter().enumerate() {
            let off: usize = line[..10].parse().unwrap();
            assert!(pdf[off..].starts_with(format!("{} 0 obj", i + 1).as_bytes()), "object {}", i + 1);
        }
    }

    #[test]
    fn many_photos_get_index_pages() {
        let index: Vec<_> = (1..=80).map(|i| (i.to_string(), "t".to_string(), "p".to_string())).collect();
        let report = PdfReport { title: "T".into(), subtitle: vec![], index, photos: vec![], footer: "f".into() };
        let s = String::from_utf8_lossy(&build(&report)).to_string();
        assert!(s.contains("/Count 3"), "80 rows need 3 index pages");
    }
}
