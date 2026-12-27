//! JavaScript-like views of typed values, used by generated templates for text, attributes,
//! truthiness and comparisons. TypeScript has already checked each operation when the
//! component compiled, so these helpers only reproduce JavaScript semantics at runtime.

use std::collections::BTreeMap;

use crate::data::{Data, FromData, ToData, de};
use crate::{Error, Result, html::number_text};

/// A borrowed scalar view of a value.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ValueRef<'a> {
    /// `undefined`, including a missing optional value.
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Str(&'a str),
    /// Arrays and objects.
    Other,
}

/// A value that templates can render, test or compare.
///
/// Generated structs and enums implement it; arrays and objects are [`ValueRef::Other`].
pub trait Value {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Other
    }
}

impl<T: Value + ?Sized> Value for &T {
    fn value(&self) -> ValueRef<'_> {
        (**self).value()
    }
}
impl<T: Value + ?Sized> Value for Box<T> {
    fn value(&self) -> ValueRef<'_> {
        (**self).value()
    }
}
impl Value for str {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Str(self)
    }
}
impl Value for String {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Str(self)
    }
}
impl Value for std::borrow::Cow<'_, str> {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Str(self)
    }
}
impl Value for f64 {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Num(*self)
    }
}
impl Value for bool {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Bool(*self)
    }
}
impl Value for () {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Null
    }
}
impl<T: Value> Value for Option<T> {
    fn value(&self) -> ValueRef<'_> {
        match self {
            Some(value) => value.value(),
            None => ValueRef::Undefined,
        }
    }
}
impl<T> Value for Vec<T> {}
impl<T> Value for [T] {}
impl<K, V> Value for BTreeMap<K, V> {}
impl<K, V, S> Value for indexmap::IndexMap<K, V, S> {}
impl Value for ValueRef<'_> {
    fn value(&self) -> ValueRef<'_> {
        *self
    }
}

/// JavaScript `undefined` in an expression, such as `props.title ?? undefined`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Undefined;

impl Value for Undefined {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Undefined
    }
}
impl ToData for Undefined {
    fn to_data(&self) -> Data {
        Data::Null
    }
}

/// JavaScript `null` in an expression.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Null;

impl Value for Null {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Null
    }
}
impl ToData for Null {
    fn to_data(&self) -> Data {
        Data::Null
    }
}

/// A value of a mixed scalar union, such as `string | number`.
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(untagged)
)]
pub enum Scalar {
    Bool(bool),
    Num(f64),
    Str(String),
}

impl Value for Scalar {
    fn value(&self) -> ValueRef<'_> {
        match self {
            Scalar::Bool(value) => ValueRef::Bool(*value),
            Scalar::Num(value) => ValueRef::Num(*value),
            Scalar::Str(value) => ValueRef::Str(value),
        }
    }
}
impl ToData for Scalar {
    fn to_data(&self) -> Data {
        match self {
            Scalar::Bool(value) => Data::Bool(*value),
            Scalar::Num(value) => Data::Num(*value),
            Scalar::Str(value) => Data::Str(value.clone()),
        }
    }
}
impl FromData for Scalar {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Bool(value) => Ok(Scalar::Bool(value)),
            Data::Num(value) => Ok(Scalar::Num(value)),
            Data::Str(value) => Ok(Scalar::Str(value)),
            _ => Err(de::no_variant("Scalar")),
        }
    }
}
impl From<&str> for Scalar {
    fn from(value: &str) -> Self {
        Scalar::Str(value.to_owned())
    }
}
impl From<String> for Scalar {
    fn from(value: String) -> Self {
        Scalar::Str(value)
    }
}
impl From<f64> for Scalar {
    fn from(value: f64) -> Self {
        Scalar::Num(value)
    }
}
impl From<bool> for Scalar {
    fn from(value: bool) -> Self {
        Scalar::Bool(value)
    }
}

/// An owned scalar of a defined value; `None` for `null` and `undefined`.
pub fn scalar(value: &(impl Value + ?Sized)) -> Option<Scalar> {
    match value.value() {
        ValueRef::Bool(value) => Some(Scalar::Bool(value)),
        ValueRef::Num(value) => Some(Scalar::Num(value)),
        ValueRef::Str(value) => Some(Scalar::Str(value.to_owned())),
        _ => None,
    }
}

/// Like [`scalar`], for a value that TypeScript proved defined.
pub fn defined_scalar(value: &(impl Value + ?Sized)) -> Result<Scalar> {
    scalar(value).ok_or_else(|| Error::new("Expected a defined scalar value"))
}

/// JavaScript truthiness.
pub fn truthy(value: &(impl Value + ?Sized)) -> bool {
    truthy_ref(value.value())
}

pub(crate) fn truthy_ref(value: ValueRef<'_>) -> bool {
    match value {
        ValueRef::Undefined | ValueRef::Null => false,
        ValueRef::Bool(value) => value,
        ValueRef::Num(value) => value != 0.0 && !value.is_nan(),
        ValueRef::Str(value) => !value.is_empty(),
        ValueRef::Other => true,
    }
}

/// JavaScript `Number(value)` for the scalar values TypeScript allows in arithmetic.
pub fn num(value: &(impl Value + ?Sized)) -> f64 {
    match value.value() {
        ValueRef::Num(value) => value,
        ValueRef::Bool(value) => f64::from(u8::from(value)),
        ValueRef::Null => 0.0,
        ValueRef::Str(value) => string_number(value),
        ValueRef::Undefined | ValueRef::Other => f64::NAN,
    }
}

/// JavaScript `StringToNumber`: decimal literals, `Infinity`, and unsigned `0x`, `0o`
/// and `0b` integers, with surrounding whitespace ignored. Anything else is NaN.
fn string_number(value: &str) -> f64 {
    let value = value.trim_matches(is_js_space);
    if value.is_empty() {
        return 0.0;
    }
    let radix = match value.get(..2) {
        Some("0x" | "0X") => 16,
        Some("0o" | "0O") => 8,
        Some("0b" | "0B") => 2,
        _ => 0,
    };
    if radix != 0 {
        let digits = &value[2..];
        // Checked first: `from_str_radix` would also accept a leading sign.
        if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
            return f64::NAN;
        }
        if let Ok(n) = u128::from_str_radix(digits, radix) {
            return n as f64;
        }
        // Too large for u128: accumulate.
        return digits.chars().fold(0.0, |n, c| {
            n * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0))
        });
    }
    let unsigned = value.strip_prefix(['+', '-']).unwrap_or(value);
    if unsigned == "Infinity" {
        return if value.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    // StrDecimalLiteral: digits with an optional fraction, then an optional exponent.
    let bytes = unsigned.as_bytes();
    let mut i = 0;
    let mut mantissa = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
        mantissa += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
            mantissa += 1;
        }
    }
    if mantissa == 0 {
        return f64::NAN;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    value.parse().unwrap_or(f64::NAN)
}

/// JavaScript `WhiteSpace` and `LineTerminator`: Unicode `White_Space` except U+0085 (NEL),
/// plus U+FEFF.
fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// JavaScript `Math.pow` (`**`): NaN when the exponent is NaN, or when the base is ±1 and the
/// exponent is infinite, where C `pow` (and `f64::powf`) gives 1.
pub fn pow(base: f64, exponent: f64) -> f64 {
    if exponent.is_nan() || (base.abs() == 1.0 && exponent.is_infinite()) {
        return f64::NAN;
    }
    base.powf(exponent)
}

/// A boolean value; non-booleans use JavaScript truthiness.
pub fn boolean(value: &(impl Value + ?Sized)) -> bool {
    match value.value() {
        ValueRef::Bool(value) => value,
        _ => truthy(value),
    }
}

/// JavaScript `String(value)`.
pub fn string(value: &(impl Value + ?Sized)) -> String {
    match value.value() {
        ValueRef::Str(value) => value.to_owned(),
        ValueRef::Num(value) => number_text(value),
        ValueRef::Bool(value) => value.to_string(),
        ValueRef::Undefined => "undefined".to_owned(),
        ValueRef::Null => "null".to_owned(),
        ValueRef::Other => "[object Object]".to_owned(),
    }
}

/// String concatenation, `a + b` for two strings.
pub fn concat(a: &(impl Value + ?Sized), b: &(impl Value + ?Sized)) -> String {
    let mut text = string(a);
    text.push_str(&string(b));
    text
}

/// Strict equality of scalar values. `null` and `undefined` are both "no value" in Rust,
/// so they compare equal to each other.
pub fn strict_equal(a: &(impl Value + ?Sized), b: &(impl Value + ?Sized)) -> bool {
    match (a.value(), b.value()) {
        (ValueRef::Num(a), ValueRef::Num(b)) => a == b,
        (ValueRef::Str(a), ValueRef::Str(b)) => a == b,
        (ValueRef::Bool(a), ValueRef::Bool(b)) => a == b,
        (ValueRef::Undefined | ValueRef::Null, ValueRef::Undefined | ValueRef::Null) => true,
        _ => false,
    }
}

/// The value of an optional that TypeScript narrowed to be present, such as `props.user`
/// inside `props.user && props.user.name`.
pub fn narrow<T>(value: &Option<T>) -> Result<&T> {
    value
        .as_ref()
        .ok_or_else(|| Error::new("A value narrowed by TypeScript was missing"))
}

/// An array index from a number: `None` for fractions, negatives and non-finite values.
pub fn index(value: f64) -> Option<usize> {
    (value.is_finite() && value >= 0.0 && value.fract() == 0.0).then_some(value as usize)
}

/// `array[index]`.
pub fn at<T>(items: &[T], position: f64) -> Option<&T> {
    index(position).and_then(|i| items.get(i))
}

/// `array.length`.
pub fn len<T>(items: &[T]) -> f64 {
    items.len() as f64
}

/// A dictionary key, as JavaScript converts property keys to strings.
pub fn key(value: &(impl Value + ?Sized)) -> String {
    string(value)
}

/// `value[key]` on an `any`/`unknown` value: an array index or an object key; anything else
/// is `null`, which templates treat like `undefined`.
pub fn data_at(value: &Data, position: &(impl Value + ?Sized)) -> Data {
    value.at(position).clone()
}

/// A value as [`Data`], for spreads, `class:list`, styles and slot arguments.
pub fn to_data(value: &(impl ToData + ?Sized)) -> Data {
    value.to_data()
}

/// Convert between two representations of the same data, such as a parent's prop value into
/// the type a child component declares for it.
pub fn cast<T: FromData>(value: &(impl ToData + ?Sized)) -> Result<T> {
    T::from_data(value.to_data())
        .map_err(|error| Error::new(format!("Invalid value: {}", error.message())))
}

/// `object[key]` for a dynamic key of an object with both properties and an index signature:
/// declared properties and extra keys are both found.
pub fn lookup<T: FromData>(value: &(impl ToData + ?Sized), key: &str) -> Result<Option<T>> {
    match value.to_data() {
        Data::Map(mut entries) => match entries.shift_remove(key) {
            None | Some(Data::Null) => Ok(None),
            Some(found) => T::from_data(found).map(Some).map_err(|error| {
                Error::new(format!("Invalid value of {key}: {}", error.message()))
            }),
        },
        _ => Ok(None),
    }
}

/// A positional slot callback argument.
pub fn arg<T: FromData>(args: &[Data], position: usize) -> Result<T> {
    let value = args.get(position).cloned().unwrap_or(Data::Null);
    T::from_data(value).map_err(|error| {
        Error::new(format!(
            "Invalid slot argument {position}: {}",
            error.message()
        ))
    })
}

/// Slot callback arguments from an array value.
pub fn args(value: &(impl ToData + ?Sized)) -> Result<Vec<Data>> {
    match value.to_data() {
        Data::List(items) => Ok(items),
        Data::Null => Ok(Vec::new()),
        _ => Err(Error::new("Slot arguments must be an array")),
    }
}

#[cfg(test)]
mod tests {
    use super::{pow, string_number};

    #[test]
    fn strings_convert_like_javascript_number() {
        let cases: &[(&str, f64)] = &[
            ("", 0.0),
            ("  42  ", 42.0),
            ("1.5e3", 1500.0),
            (".5", 0.5),
            ("5.", 5.0),
            ("-12", -12.0),
            ("0x10", 16.0),
            ("0B11", 3.0),
            ("0o17", 15.0),
            ("Infinity", f64::INFINITY),
            ("-Infinity", f64::NEG_INFINITY),
        ];
        for &(text, expected) in cases {
            assert_eq!(string_number(text), expected, "{text:?}");
        }
        for text in [
            "inf", "infinity", "nan", "NaN", "-0x10", "0x", "1e", "1_000", ".", "12px",
        ] {
            assert!(string_number(text).is_nan(), "{text:?}");
        }
    }

    #[test]
    fn string_numbers_follow_javascript() {
        assert_eq!(string_number(" 0x1F\n"), 31.0);
        assert_eq!(string_number("\u{feff}\u{2028}5\u{3000}"), 5.0);
        assert!(string_number("0x+1F").is_nan());
        assert!(string_number("0b-1").is_nan());
        assert!(string_number("\u{85} 5").is_nan());
        assert!(string_number("0x").is_nan());
        assert_eq!(
            string_number("0x100000000000000000000000000000000"),
            2f64.powi(128)
        );
    }

    #[test]
    fn pow_follows_javascript() {
        assert!(pow(1.0, f64::NAN).is_nan());
        assert!(pow(1.0, f64::INFINITY).is_nan());
        assert!(pow(-1.0, f64::NEG_INFINITY).is_nan());
        assert_eq!(pow(f64::NAN, 0.0), 1.0);
        assert_eq!(pow(2.0, 10.0), 1024.0);
        assert_eq!(pow(0.5, f64::INFINITY), 0.0);
    }
}
