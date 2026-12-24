//! [`Data`], xph's dynamic value, and the [`ToData`]/[`FromData`] conversions that generated
//! types implement. Rendering uses them wherever a value's static type is erased: spreads,
//! `class:list`, style objects, slot arguments, `any`/`unknown`, and converting a value into
//! the type another component declares for it. Unlike JSON, `Data` keeps `NaN` and
//! `±Infinity`, as PHP and JavaScript do.
//!
//! Conversion errors use serde's wording (`missing field `title``, `unknown variant …`), so
//! they read the same as the serde derives that `rust: { serde: true }` adds.

use std::fmt::Write as _;

use indexmap::IndexMap;

use crate::html::number_text;
use crate::value::{Value, ValueRef, index};
use crate::{Error, Html, Result};

/// A dynamic value: JSON's shapes, with any `f64`, in insertion order.
#[derive(Debug, Clone, Default, PartialEq)]
pub enum Data {
    #[default]
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    List(Vec<Data>),
    Map(IndexMap<String, Data>),
}

static NULL: Data = Data::Null;

impl Data {
    pub fn is_null(&self) -> bool {
        matches!(self, Data::Null)
    }

    /// `value[key]`: an object key, or an array index for a numeric key; `null` otherwise.
    pub fn at(&self, key: &(impl Value + ?Sized)) -> &Data {
        let found = match (self, key.value()) {
            (Data::List(items), ValueRef::Num(number)) => index(number).and_then(|i| items.get(i)),
            (Data::Map(map), _) => map.get(&crate::key(key)),
            _ => None,
        };
        found.unwrap_or(&NULL)
    }

    /// How serde describes a value in "invalid type" errors.
    fn describe(&self) -> String {
        match self {
            Data::Null => "null".to_owned(),
            Data::Bool(value) => format!("boolean `{value}`"),
            Data::Num(value) if value.is_finite() && value.fract() == 0.0 => {
                format!("integer `{value}`")
            }
            Data::Num(value) => format!("floating point `{value}`"),
            Data::Str(value) => format!("string {value:?}"),
            Data::List(_) => "sequence".to_owned(),
            Data::Map(_) => "map".to_owned(),
        }
    }
}

impl std::ops::Index<&str> for Data {
    type Output = Data;

    fn index(&self, key: &str) -> &Data {
        match self {
            Data::Map(map) => map.get(key).unwrap_or(&NULL),
            _ => &NULL,
        }
    }
}

impl Value for Data {
    fn value(&self) -> ValueRef<'_> {
        match self {
            Data::Null => ValueRef::Null,
            Data::Bool(value) => ValueRef::Bool(*value),
            Data::Num(value) => ValueRef::Num(*value),
            Data::Str(value) => ValueRef::Str(value),
            Data::List(_) | Data::Map(_) => ValueRef::Other,
        }
    }
}

impl From<&str> for Data {
    fn from(value: &str) -> Self {
        Data::Str(value.to_owned())
    }
}
impl From<String> for Data {
    fn from(value: String) -> Self {
        Data::Str(value)
    }
}
impl From<f64> for Data {
    fn from(value: f64) -> Self {
        Data::Num(value)
    }
}
impl From<bool> for Data {
    fn from(value: bool) -> Self {
        Data::Bool(value)
    }
}

/// An island's data written as an object literal: an entry with `omit` is left out when its
/// value is missing.
pub fn public_object<const N: usize>(entries: [(&str, Data, bool); N]) -> Data {
    Data::Map(
        entries
            .into_iter()
            .filter(|(_, value, omit)| !(*omit && value.is_null()))
            .map(|(key, value, _)| (key.to_owned(), value))
            .collect(),
    )
}

/// The JSON text of an island's data, as JavaScript writes it: `NaN` is `null`. `±Infinity` is
/// `±1e999`, which JavaScript reads as such.
pub fn json(data: &Data) -> String {
    let mut out = String::new();
    write_json(&mut out, data);
    out
}

fn write_json(out: &mut String, data: &Data) {
    match data {
        Data::Null => out.push_str("null"),
        Data::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        Data::Num(value) if value.is_finite() => out.push_str(&number_text(*value)),
        Data::Num(value) if value.is_nan() => out.push_str("null"),
        Data::Num(value) => out.push_str(if *value > 0.0 { "1e999" } else { "-1e999" }),
        Data::Str(value) => write_json_string(out, value),
        Data::List(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(out, item);
            }
            out.push(']');
        }
        Data::Map(map) => {
            out.push('{');
            for (i, (key, value)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_string(out, key);
                out.push(':');
                write_json(out, value);
            }
            out.push('}');
        }
    }
}

fn write_json_string(out: &mut String, text: &str) {
    out.push('"');
    for char in text.chars() {
        match char {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0'..='\u{1f}' => {
                let _ = write!(out, "\\u{:04x}", char as u32);
            }
            _ => out.push(char),
        }
    }
    out.push('"');
}

/// A value as [`Data`]. Generated types implement it.
pub trait ToData {
    fn to_data(&self) -> Data;
}

/// A value from [`Data`], checked against the type. Generated types implement it.
pub trait FromData: Sized {
    fn from_data(data: Data) -> Result<Self>;

    /// The value of a struct field that is absent: an error, except for optional types.
    #[doc(hidden)]
    fn missing(field: &str) -> Result<Self> {
        Err(Error::new(format!("missing field `{field}`")))
    }
}

/// An "invalid type" error in serde's wording.
pub fn invalid(data: &Data, expected: &str) -> Error {
    Error::new(format!(
        "invalid type: {}, expected {expected}",
        data.describe()
    ))
}

/// An "unknown variant" error in serde's wording.
pub fn unknown_variant(value: &str, expected: &[&str]) -> Error {
    let mut message = format!("unknown variant `{value}`, expected ");
    match expected {
        [] => message.push_str("nothing"),
        [one] => {
            let _ = write!(message, "`{one}`");
        }
        [a, b] => {
            let _ = write!(message, "`{a}` or `{b}`");
        }
        _ => {
            message.push_str("one of ");
            let list: Vec<String> = expected.iter().map(|v| format!("`{v}`")).collect();
            message.push_str(&list.join(", "));
        }
    }
    Error::new(message)
}

impl<T: ToData + ?Sized> ToData for &T {
    fn to_data(&self) -> Data {
        (**self).to_data()
    }
}
impl<T: ToData + ?Sized> ToData for Box<T> {
    fn to_data(&self) -> Data {
        (**self).to_data()
    }
}
impl<T: FromData> FromData for Box<T> {
    fn from_data(data: Data) -> Result<Self> {
        T::from_data(data).map(Box::new)
    }
}

impl ToData for Data {
    fn to_data(&self) -> Data {
        self.clone()
    }
}
impl FromData for Data {
    fn from_data(data: Data) -> Result<Self> {
        Ok(data)
    }
    fn missing(_: &str) -> Result<Self> {
        Ok(Data::Null)
    }
}

impl ToData for str {
    fn to_data(&self) -> Data {
        Data::Str(self.to_owned())
    }
}
impl ToData for String {
    fn to_data(&self) -> Data {
        Data::Str(self.clone())
    }
}
impl FromData for String {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Str(value) => Ok(value),
            other => Err(invalid(&other, "a string")),
        }
    }
}
impl ToData for std::borrow::Cow<'_, str> {
    fn to_data(&self) -> Data {
        Data::Str(self.to_string())
    }
}

impl ToData for f64 {
    fn to_data(&self) -> Data {
        Data::Num(*self)
    }
}
impl FromData for f64 {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Num(value) => Ok(value),
            other => Err(invalid(&other, "f64")),
        }
    }
}

impl ToData for bool {
    fn to_data(&self) -> Data {
        Data::Bool(*self)
    }
}
impl FromData for bool {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Bool(value) => Ok(value),
            other => Err(invalid(&other, "a boolean")),
        }
    }
}

impl ToData for () {
    fn to_data(&self) -> Data {
        Data::Null
    }
}
impl FromData for () {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Null => Ok(()),
            other => Err(invalid(&other, "unit")),
        }
    }
    fn missing(_: &str) -> Result<Self> {
        Ok(())
    }
}

impl<T: ToData> ToData for Option<T> {
    fn to_data(&self) -> Data {
        match self {
            Some(value) => value.to_data(),
            None => Data::Null,
        }
    }
}
impl<T: FromData> FromData for Option<T> {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Null => Ok(None),
            data => T::from_data(data).map(Some),
        }
    }
    fn missing(_: &str) -> Result<Self> {
        Ok(None)
    }
}

impl<T: ToData> ToData for [T] {
    fn to_data(&self) -> Data {
        Data::List(self.iter().map(ToData::to_data).collect())
    }
}
impl<T: ToData> ToData for Vec<T> {
    fn to_data(&self) -> Data {
        self.as_slice().to_data()
    }
}
impl<T: FromData> FromData for Vec<T> {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::List(items) => items.into_iter().map(T::from_data).collect(),
            other => Err(invalid(&other, "a sequence")),
        }
    }
}

impl<T: ToData, S> ToData for IndexMap<String, T, S> {
    fn to_data(&self) -> Data {
        Data::Map(
            self.iter()
                .map(|(key, value)| (key.clone(), value.to_data()))
                .collect(),
        )
    }
}
impl<T: FromData> FromData for IndexMap<String, T> {
    fn from_data(data: Data) -> Result<Self> {
        match data {
            Data::Map(map) => map
                .into_iter()
                .map(|(key, value)| T::from_data(value).map(|value| (key, value)))
                .collect(),
            other => Err(invalid(&other, "a map")),
        }
    }
}

impl ToData for Html {
    fn to_data(&self) -> Data {
        Data::Str(self.as_str().to_owned())
    }
}

/// Helpers for generated `FromData` impls.
#[doc(hidden)]
pub mod de {
    use super::*;

    /// The entries of an object, or a serde-worded error naming the expected type.
    pub fn object(data: Data, expected: &str) -> Result<IndexMap<String, Data>> {
        match data {
            Data::Map(map) => Ok(map),
            other => Err(invalid(&other, expected)),
        }
    }

    /// Take a struct field out of `map`; an absent field uses [`FromData::missing`].
    pub fn field<T: FromData>(map: &mut IndexMap<String, Data>, name: &str) -> Result<T> {
        match map.shift_remove(name) {
            Some(data) => T::from_data(data),
            None => T::missing(name),
        }
    }

    /// The fields left in `map`, for a struct's index-signature keys.
    pub fn rest<T: FromData>(map: IndexMap<String, Data>) -> Result<IndexMap<String, T>> {
        IndexMap::<String, T>::from_data(Data::Map(map))
    }

    /// The string of a unit variant or a tag.
    pub fn variant(data: Data) -> Result<String> {
        match data {
            Data::Str(value) => Ok(value),
            other => Err(invalid(&other, "variant identifier")),
        }
    }

    /// The error when no variant of an untagged union matches.
    pub fn no_variant(name: &str) -> Error {
        Error::new(format!(
            "data did not match any variant of untagged enum {name}"
        ))
    }
}

#[cfg(feature = "serde")]
mod serde_impls {
    use super::Data;
    use serde::de::{self, MapAccess, SeqAccess, Visitor};
    use serde::ser::{SerializeMap, SerializeSeq};
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    impl Serialize for Data {
        fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            match self {
                Data::Null => serializer.serialize_unit(),
                Data::Bool(value) => serializer.serialize_bool(*value),
                // Whole numbers as JavaScript prints them, `1000000`, not `1000000.0`, so
                // integer decoders read them.
                Data::Num(value)
                    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 =>
                {
                    serializer.serialize_i64(*value as i64)
                }
                Data::Num(value) => serializer.serialize_f64(*value),
                Data::Str(value) => serializer.serialize_str(value),
                Data::List(items) => {
                    let mut seq = serializer.serialize_seq(Some(items.len()))?;
                    for item in items {
                        seq.serialize_element(item)?;
                    }
                    seq.end()
                }
                Data::Map(entries) => {
                    let mut map = serializer.serialize_map(Some(entries.len()))?;
                    for (key, value) in entries {
                        map.serialize_entry(key, value)?;
                    }
                    map.end()
                }
            }
        }
    }

    struct DataVisitor;

    impl<'de> Visitor<'de> for DataVisitor {
        type Value = Data;

        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("any value")
        }
        fn visit_unit<E: de::Error>(self) -> Result<Data, E> {
            Ok(Data::Null)
        }
        fn visit_none<E: de::Error>(self) -> Result<Data, E> {
            Ok(Data::Null)
        }
        fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Data, D::Error> {
            Data::deserialize(d)
        }
        fn visit_bool<E: de::Error>(self, value: bool) -> Result<Data, E> {
            Ok(Data::Bool(value))
        }
        fn visit_i64<E: de::Error>(self, value: i64) -> Result<Data, E> {
            Ok(Data::Num(value as f64))
        }
        fn visit_u64<E: de::Error>(self, value: u64) -> Result<Data, E> {
            Ok(Data::Num(value as f64))
        }
        fn visit_f64<E: de::Error>(self, value: f64) -> Result<Data, E> {
            Ok(Data::Num(value))
        }
        fn visit_str<E: de::Error>(self, value: &str) -> Result<Data, E> {
            Ok(Data::Str(value.to_owned()))
        }
        fn visit_string<E: de::Error>(self, value: String) -> Result<Data, E> {
            Ok(Data::Str(value))
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Data, A::Error> {
            let mut items = Vec::new();
            while let Some(item) = seq.next_element()? {
                items.push(item);
            }
            Ok(Data::List(items))
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Data, A::Error> {
            let mut entries = indexmap::IndexMap::new();
            while let Some((key, value)) = map.next_entry::<String, Data>()? {
                entries.insert(key, value);
            }
            Ok(Data::Map(entries))
        }
    }

    impl<'de> Deserialize<'de> for Data {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Data, D::Error> {
            deserializer.deserialize_any(DataVisitor)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_non_finite_numbers_and_order() {
        let mut map = IndexMap::new();
        map.insert("b".to_owned(), f64::NAN.to_data());
        map.insert("a".to_owned(), f64::NEG_INFINITY.to_data());
        let data = Data::Map(map);
        let back = IndexMap::<String, f64>::from_data(data).unwrap();
        assert_eq!(back.keys().collect::<Vec<_>>(), ["b", "a"]);
        assert!(back["b"].is_nan());
        assert_eq!(back["a"], f64::NEG_INFINITY);
    }

    #[cfg(feature = "serde")]
    #[test]
    fn serializes_whole_numbers_as_javascript_does() {
        let data = Data::List(
            [1_000_000.0, -0.0, 0.5, 1e300, f64::NAN]
                .into_iter()
                .map(Data::Num)
                .collect(),
        );
        assert_eq!(
            serde_json::to_string(&data).unwrap(),
            "[1000000,0,0.5,1e+300,null]"
        );
    }

    #[test]
    fn writes_json_as_javascript_does() {
        let data = public_object([
            ("text", Data::Str("\"\\/\n\u{1}\u{2028}é".into()), false),
            ("left out", Data::Null, true),
            ("kept", Data::Null, false),
            ("nan", Data::Num(f64::NAN), false),
            ("inf", Data::Num(f64::NEG_INFINITY), false),
            (
                "list",
                Data::List(vec![Data::Num(-0.0), Data::Bool(true)]),
                false,
            ),
            ("empty", Data::Map(IndexMap::new()), false),
        ]);
        assert_eq!(
            json(&data),
            "{\"text\":\"\\\"\\\\/\\n\\u0001\u{2028}é\",\"kept\":null,\"nan\":null,\"inf\":-1e999,\"list\":[0,true],\"empty\":{}}"
        );
    }

    #[test]
    fn optional_values_accept_null_and_missing() {
        let mut map = IndexMap::new();
        map.insert("x".to_owned(), Data::Null);
        assert_eq!(de::field::<Option<f64>>(&mut map, "x").unwrap(), None);
        assert_eq!(de::field::<Option<f64>>(&mut map, "y").unwrap(), None);
        assert_eq!(
            de::field::<f64>(&mut map, "z").unwrap_err().message(),
            "missing field `z`"
        );
    }

    #[test]
    fn reports_errors_in_serde_wording() {
        assert_eq!(
            String::from_data(Data::Num(1.0)).unwrap_err().message(),
            "invalid type: integer `1`, expected a string"
        );
        assert_eq!(
            f64::from_data(Data::Str("x".into())).unwrap_err().message(),
            "invalid type: string \"x\", expected f64"
        );
        assert_eq!(
            unknown_variant("video", &["image", "text"]).message(),
            "unknown variant `video`, expected `image` or `text`"
        );
        assert_eq!(
            unknown_variant("x", &["a", "b", "c"]).message(),
            "unknown variant `x`, expected one of `a`, `b`, `c`"
        );
    }

    #[test]
    fn indexes_lists_and_maps() {
        let list = Data::List(vec![Data::from("a"), Data::from("b")]);
        assert_eq!(list.at(&1.0), &Data::from("b"));
        assert!(list.at(&1.5).is_null());
        let mut map = IndexMap::new();
        map.insert("k".to_owned(), Data::Bool(true));
        let map = Data::Map(map);
        assert_eq!(map.at("k"), &Data::Bool(true));
        assert_eq!(map["k"], Data::Bool(true));
        assert!(map["missing"].is_null());
    }
}
