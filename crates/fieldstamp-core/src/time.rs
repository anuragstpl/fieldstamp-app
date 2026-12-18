//! Calendar dates from Unix time, without a time-zone database: the phone tells us its
//! UTC offset at the moment of the shot, which is all a stamp needs.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Civil {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
}

/// Splits epoch milliseconds (already shifted to local time if wanted) into a date and time.
pub fn civil(ms: i64) -> Civil {
    let secs = ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400) as u32;
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    Civil {
        year: (if m <= 2 { y + 1 } else { y }) as i32,
        month: m,
        day: d,
        hour: rem / 3600,
        minute: rem % 3600 / 60,
        second: rem % 60,
    }
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// "18 Dec 2026 · 21:12" in the phone's local time.
pub fn format_local(ms: i64, tz_offset_min: i32) -> String {
    let c = civil(ms + tz_offset_min as i64 * 60_000);
    format!("{} {} {} · {:02}:{:02}", c.day, MONTHS[(c.month - 1) as usize], c.year, c.hour, c.minute)
}

/// "GMT+05:30".
pub fn format_offset(tz_offset_min: i32) -> String {
    let sign = if tz_offset_min < 0 { '-' } else { '+' };
    let a = tz_offset_min.abs();
    format!("GMT{}{:02}:{:02}", sign, a / 60, a % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(civil(0), Civil { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 });
        // 2024-02-29 23:59:59 UTC (leap day)
        assert_eq!(
            civil(1_709_251_199_000),
            Civil { year: 2024, month: 2, day: 29, hour: 23, minute: 59, second: 59 }
        );
        assert_eq!(civil(-1000).year, 1969);
        assert_eq!(format_local(1_797_609_120_000, 330), "18 Dec 2026 · 21:22");
        assert_eq!(format_offset(330), "GMT+05:30");
        assert_eq!(format_offset(-210), "GMT-03:30");
    }
}
