//! Coordinates, headings and distances, formatted the way surveyors read them.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CoordFormat {
    /// 28.62710° N  77.36530° E
    #[default]
    Decimal,
    /// 28°37'37.6" N  77°21'55.1" E
    Dms,
}

const EARTH_RADIUS_M: f64 = 6_371_008.8;

/// "28.62710° N  77.36530° E" (or degrees, minutes and seconds).
pub fn format_coords(lat: f64, lon: f64, fmt: CoordFormat) -> String {
    let ns = if lat >= 0.0 { 'N' } else { 'S' };
    let ew = if lon >= 0.0 { 'E' } else { 'W' };
    match fmt {
        CoordFormat::Decimal => format!("{:.5}° {}  {:.5}° {}", lat.abs(), ns, lon.abs(), ew),
        CoordFormat::Dms => format!("{} {}  {} {}", dms(lat.abs()), ns, dms(lon.abs()), ew),
    }
}

/// 28°37'37.6" for 28.62711 (rounded to a tenth of a second, carrying over).
pub fn dms(deg: f64) -> String {
    let tenths = (deg * 36_000.0).round() as u64;
    let d = tenths / 36_000;
    let m = (tenths % 36_000) / 600;
    let s = (tenths % 600) as f64 / 10.0;
    format!("{}°{:02}'{:04.1}\"", d, m, s)
}

/// Degrees, minutes and seconds as numbers, for EXIF.
pub fn dms_parts(deg: f64) -> (u32, u32, f64) {
    let deg = deg.abs();
    let hundredths = (deg * 360_000.0).round() as u64;
    let d = hundredths / 360_000;
    let m = (hundredths % 360_000) / 6_000;
    let s = (hundredths % 6_000) as f64 / 100.0;
    (d as u32, m as u32, s)
}

/// 16-point compass name for a heading in degrees (0 = north, clockwise).
pub fn compass_point(heading: f64) -> &'static str {
    const POINTS: [&str; 16] = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
    ];
    let h = normalize_deg(heading);
    POINTS[((h / 22.5).round() as usize) % 16]
}

/// "Facing 47° NE".
pub fn facing(heading: f64) -> String {
    let h = normalize_deg(heading).round() as u32 % 360;
    format!("Facing {}° {}", h, compass_point(h as f64))
}

pub fn normalize_deg(d: f64) -> f64 {
    let r = d % 360.0;
    if r < 0.0 {
        r + 360.0
    } else {
        r
    }
}

/// Great-circle distance in metres.
pub fn distance_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = (lat2 - lat1).to_radians();
    let dl = (lon2 - lon1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_M * a.sqrt().atan2((1.0 - a).sqrt())
}

/// Initial bearing from point 1 to point 2, degrees clockwise from north.
pub fn bearing_deg(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dl = (lon2 - lon1).to_radians();
    let y = dl.sin() * p2.cos();
    let x = p1.cos() * p2.sin() - p1.sin() * p2.cos() * dl.cos();
    normalize_deg(y.atan2(x).to_degrees())
}

/// "12 m", "850 m", "1.4 km".
pub fn format_distance(m: f64) -> String {
    if m < 1000.0 {
        format!("{} m", m.round() as i64)
    } else if m < 10_000.0 {
        format!("{:.1} km", m / 1000.0)
    } else {
        format!("{} km", (m / 1000.0).round() as i64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coords_formats() {
        assert_eq!(format_coords(28.6271, 77.3653, CoordFormat::Decimal), "28.62710° N  77.36530° E");
        assert_eq!(format_coords(-33.8568, -151.2153, CoordFormat::Decimal), "33.85680° S  151.21530° W");
        assert_eq!(dms(28.6271), "28°37'37.6\"");
        assert_eq!(dms(10.999999), "11°00'00.0\"");
        let (d, m, s) = dms_parts(77.3653);
        assert_eq!((d, m), (77, 21));
        assert!((s - 55.08).abs() < 0.01);
    }

    #[test]
    fn headings() {
        assert_eq!(compass_point(47.0), "NE");
        assert_eq!(compass_point(359.0), "N");
        assert_eq!(compass_point(-90.0), "W");
        assert_eq!(facing(47.4), "Facing 47° NE");
        assert_eq!(facing(359.7), "Facing 0° N");
    }

    #[test]
    fn distances() {
        // One degree of latitude is about 111.2 km.
        let d = distance_m(28.0, 77.0, 29.0, 77.0);
        assert!((d - 111_195.0).abs() < 100.0, "{d}");
        assert!((bearing_deg(28.0, 77.0, 29.0, 77.0) - 0.0).abs() < 1e-6);
        assert!((bearing_deg(0.0, 0.0, 0.0, 1.0) - 90.0).abs() < 1e-6);
        assert_eq!(format_distance(12.4), "12 m");
        assert_eq!(format_distance(1440.0), "1.4 km");
    }
}
