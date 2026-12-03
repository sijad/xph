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
    match value.value() {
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
        ValueRef::Str(value) => {
            let value = value.trim();
            if value.is_empty() {
                0.0
            } else {
                value.parse().unwrap_or(f64::NAN)
            }
        }
        ValueRef::Undefined | ValueRef::Other => f64::NAN,
    }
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
