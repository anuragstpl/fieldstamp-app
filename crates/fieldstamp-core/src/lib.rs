//! FieldStamp core, shared by the Android and iOS apps:
//!
//! - [`exif`]: GPS position, time and direction written into the photo's EXIF tags
//! - [`pdf`]: site reports (cover, index, one photo per page)
//! - [`store`]: projects and their photos
//! - [`geo`], [`time`]: the text on the stamp

pub mod exif;
pub mod geo;
pub mod pdf;
pub mod store;
pub mod time;

use geo::CoordFormat;
use store::{Photo, Project};

/// The lines printed under a photo in the report.
pub fn caption(p: &Photo, fmt: CoordFormat) -> Vec<String> {
    let mut lines = vec![format!("{}  {}", time::format_local(p.taken_ms, p.tz_offset_min), time::format_offset(p.tz_offset_min))];
    if let (Some(lat), Some(lon)) = (p.lat, p.lon) {
        let mut l = geo::format_coords(lat, lon, fmt);
        if let Some(acc) = p.accuracy {
            l.push_str(&format!("   ±{} m", acc.round() as i64));
        }
        lines.push(l);
    } else {
        lines.push("No GPS position".into());
    }
    let mut extra = Vec::new();
    if let Some(h) = p.heading {
        extra.push(geo::facing(h));
    }
    if let Some(a) = p.alt {
        extra.push(format!("Altitude {} m", a.round() as i64));
    }
    if !extra.is_empty() {
        lines.push(extra.join(" · "));
    }
    if !p.address.trim().is_empty() {
        lines.push(p.address.trim().to_string());
    }
    if !p.note.trim().is_empty() {
        lines.push(format!("Note: {}", p.note.trim()));
    }
    lines
}

/// A PDF report for a project. `load` reads each photo's medium copy.
pub fn project_report(
    project: &Project,
    load: impl Fn(&Photo) -> Option<Vec<u8>>,
    now_ms: i64,
    tz_offset_min: i32,
    fmt: CoordFormat,
) -> Vec<u8> {
    let photos = &project.photos;
    let mut subtitle = vec![format!(
        "{} photo{}",
        photos.len(),
        if photos.len() == 1 { "" } else { "s" }
    )];
    if let (Some(first), Some(last)) = (photos.first(), photos.last()) {
        let a = time::format_local(first.taken_ms, first.tz_offset_min);
        let b = time::format_local(last.taken_ms, last.tz_offset_min);
        subtitle.push(if photos.len() == 1 { a } else { format!("{a}  to  {b}") });
        // Spread of the site: the two photos furthest apart.
        let pts: Vec<(f64, f64)> = photos.iter().filter_map(|p| Some((p.lat?, p.lon?))).collect();
        let mut far = 0.0f64;
        for i in 0..pts.len() {
            for j in i + 1..pts.len() {
                far = far.max(geo::distance_m(pts[i].0, pts[i].1, pts[j].0, pts[j].1));
            }
        }
        if pts.len() > 1 {
            subtitle.push(format!("Photos spread over {}", geo::format_distance(far)));
        }
    }
    subtitle.push(format!("Report made {}", time::format_local(now_ms, tz_offset_min)));

    let index = photos
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let place = if !p.address.trim().is_empty() {
                p.address.trim().to_string()
            } else if let (Some(lat), Some(lon)) = (p.lat, p.lon) {
                geo::format_coords(lat, lon, fmt)
            } else {
                "No GPS position".into()
            };
            let place = if p.note.trim().is_empty() { place } else { format!("{} — {}", p.note.trim(), place) };
            ((i + 1).to_string(), time::format_local(p.taken_ms, p.tz_offset_min), place)
        })
        .collect();

    let report = pdf::PdfReport {
        title: project.name.clone(),
        subtitle,
        index,
        photos: photos
            .iter()
            .map(|p| pdf::PdfPhoto { jpeg: load(p).unwrap_or_default(), caption: caption(p, fmt) })
            .collect(),
        footer: format!("{} · FieldStamp", project.name),
    };
    pdf::build(&report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_for_a_project() {
        let jpeg = include_bytes!("../tests/fixtures/photo.jpg").to_vec();
        let mk = |id: &str, t: i64, lat: f64| Photo {
            id: id.into(),
            taken_ms: t,
            tz_offset_min: 330,
            lat: Some(lat),
            lon: Some(77.3653),
            accuracy: Some(3.6),
            alt: Some(201.0),
            heading: Some(47.0),
            address: "Plot 14, Sector 62, Noida".into(),
            note: if id == "a" { "boundary wall".into() } else { String::new() },
            file: format!("{id}.jpg"),
            thumb: format!("{id}.t.jpg"),
            gallery: None,
            width: 64,
            height: 48,
        };
        let project = Project {
            id: "p".into(),
            name: "Sector 62 site".into(),
            created_ms: 0,
            photos: vec![mk("a", 1_797_609_120_000, 28.6271), mk("b", 1_797_609_240_000, 28.6281)],
        };
        let cap = caption(&project.photos[0], CoordFormat::Decimal);
        assert_eq!(cap[0], "18 Dec 2026 · 21:22  GMT+05:30");
        assert_eq!(cap[1], "28.62710° N  77.36530° E   ±4 m");
        assert_eq!(cap[2], "Facing 47° NE · Altitude 201 m");
        assert_eq!(cap.last().unwrap(), "Note: boundary wall");

        let pdf = project_report(&project, |_| Some(jpeg.clone()), 1_797_610_200_000, 330, CoordFormat::Decimal);
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.contains("/Count 3"));
        assert_eq!(s.matches("/Subtype /Image").count(), 2);
    }
}
