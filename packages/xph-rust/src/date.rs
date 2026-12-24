//! [`Date`], JavaScript's `Date` as islands receive it.

use std::fmt;
use std::str::FromStr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::data::{Data, FromData, ToData, invalid};
use crate::value::Value;
use crate::{Error, Result};

/// A moment, in milliseconds since 1970 like JavaScript's `Date`. It prints as `toISOString()`.
///
/// ```
/// let date = xph::Date::from_millis(1_704_164_645_006);
/// assert_eq!(date.to_string(), "2024-01-02T03:04:05.006Z");
/// ```
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Date(i64);

const DAY: i64 = 86_400_000;

impl Date {
    /// From milliseconds since 1970, such as chrono's `timestamp_millis()`.
    pub const fn from_millis(millis: i64) -> Self {
        Date(millis)
    }

    /// Milliseconds since 1970.
    pub const fn millis(self) -> i64 {
        self.0
    }
}

impl From<SystemTime> for Date {
    fn from(time: SystemTime) -> Self {
        let millis = |duration: Duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX);
        Date(match time.duration_since(UNIX_EPOCH) {
            Ok(after) => millis(after),
            Err(before) => -millis(before.duration()),
        })
    }
}

/// Days since 1970 of a date in the Gregorian calendar.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    // Years start in March, so that the leap day is the last.
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = era * 400 + year_of_era + i64::from(month <= 2);
    (year, month, day)
}

impl fmt::Display for Date {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (year, month, day) = civil_from_days(self.0.div_euclid(DAY));
        let time = self.0.rem_euclid(DAY);
        match year {
            0..=9999 => write!(f, "{year:04}")?,
            _ => write!(f, "{year:+07}")?,
        }
        write!(
            f,
            "-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
            time / 3_600_000,
            time / 60_000 % 60,
            time / 1_000 % 60,
            time % 1_000
        )
    }
}

/// Reads `2024-01-02T03:04:05Z`, with an optional fraction and `+01:00` for a time zone.
impl FromStr for Date {
    type Err = Error;

    fn from_str(text: &str) -> Result<Self> {
        parse(text).ok_or_else(|| Error::new(format!("invalid date: {text:?}")))
    }
}

fn parse(text: &str) -> Option<Date> {
    let (year_length, sign) = match text.as_bytes().first()? {
        b'+' => (7, 1),
        b'-' => (7, -1),
        _ => (4, 1),
    };
    let number = |text: &str| -> Option<i64> {
        text.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| text.parse().ok())?
    };
    let year = sign * number(text.get(usize::from(year_length == 7)..year_length)?)?;
    let rest = text.get(year_length..)?;
    // -01-02T03:04:05
    for (at, separator) in [(0, "-"), (3, "-"), (6, "T"), (9, ":"), (12, ":")] {
        if rest.get(at..at + 1)? != separator {
            return None;
        }
    }
    let part = |at: usize, low: i64, high: i64| -> Option<i64> {
        number(rest.get(at..at + 2)?).filter(|value| (low..=high).contains(value))
    };
    let (month, day) = (part(1, 1, 12)?, part(4, 1, 31)?);
    let seconds = part(7, 0, 23)? * 3_600 + part(10, 0, 59)? * 60 + part(13, 0, 59)?;
    let days = days_from_civil(year, month, day);
    // Such as February 30.
    if civil_from_days(days) != (year, month, day) {
        return None;
    }
    let mut zone = rest.get(15..)?;
    let mut millis = 0;
    if let Some(fraction) = zone.strip_prefix('.') {
        let length = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if length == 0 {
            return None;
        }
        millis = number(&format!("{:0<3}", &fraction[..length])[..3])?;
        zone = &fraction[length..];
    }
    let offset = match zone.as_bytes() {
        b"Z" => 0,
        [sign @ (b'+' | b'-'), _, _, b':', _, _] => {
            let minutes = number(&zone[1..3])? * 60 + number(&zone[4..6])?;
            if *sign == b'-' { -minutes } else { minutes }
        }
        _ => return None,
    };
    Some(Date(days * DAY + (seconds - offset * 60) * 1_000 + millis))
}

impl Value for Date {}
impl ToData for Date {
    fn to_data(&self) -> Data {
        Data::Str(self.to_string())
    }
}
impl FromData for Date {
    fn from_data(data: Data) -> Result<Self> {
        match &data {
            Data::Str(text) => parse(text).ok_or_else(|| invalid(&data, "a date")),
            _ => Err(invalid(&data, "a date")),
        }
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for Date {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}
#[cfg(feature = "serde")]
impl<'de> serde::Deserialize<'de> for Date {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        parse(&text).ok_or_else(|| serde::de::Error::custom(format!("invalid date: {text:?}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prints_and_reads_dates_as_javascript_does() {
        for (millis, text) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (-1, "1969-12-31T23:59:59.999Z"),
            (1_709_210_096_007, "2024-02-29T12:34:56.007Z"),
            (-62_198_755_200_000, "-000001-01-01T00:00:00.000Z"),
            (253_402_300_800_000, "+010000-01-01T00:00:00.000Z"),
        ] {
            assert_eq!(Date::from_millis(millis).to_string(), text);
            assert_eq!(text.parse::<Date>().unwrap().millis(), millis);
        }
        let zoned: Date = "2024-01-01T01:30:00.5+01:30".parse().unwrap();
        assert_eq!(zoned.to_string(), "2024-01-01T00:00:00.500Z");
        for text in [
            "",
            "2024-01-01",
            "2024-02-30T00:00:00Z",
            "2024-01-01T00:00:00",
            "é024-01-01T00:00:00Z",
        ] {
            assert!(text.parse::<Date>().is_err(), "{text}");
        }
        assert_eq!(Date::from(UNIX_EPOCH).millis(), 0);
        assert_eq!(Date::from_data(Date(5).to_data()).unwrap(), Date(5));
    }
}
