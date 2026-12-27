//! HTML serialization shared by generated templates. The rules mirror the PHP runtime and the
//! compiler's static serialization, so a component renders the same HTML on every target.

use std::fmt::Write;

use crate::data::{Data, ToData};
use crate::value::{Value, ValueRef, truthy, truthy_ref};
use crate::{Error, Html, Result};

/// Attribute serialization modes; the compiler passes these for attribute names it classified.
pub mod kind {
    /// Booleans are `"true"` and `"false"`.
    pub const TEXT: u8 = 0;
    /// The name alone for a truthy value, and nothing for a falsy one.
    pub const BOOLEAN: u8 = 1;
    /// The name alone for `true`, nothing for `false`, and otherwise text.
    pub const OPTIONAL: u8 = 2;
    pub const URL: u8 = 3;
    pub const URL_LIST: u8 = 4;
    pub const STYLE: u8 = 5;
    /// On `<set>` and `<animate>`, values for another attribute, which may be a URL.
    pub const ANIMATION: u8 = 6;
}

const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];
const URL_ATTRIBUTES: [&str; 13] = [
    "href",
    "src",
    "action",
    "formaction",
    "poster",
    "data",
    "background",
    "cite",
    "longdesc",
    "manifest",
    "codebase",
    "profile",
    "xlink:href",
];
const URL_LISTS: [&str; 4] = ["srcset", "imagesrcset", "ping", "archive"];
const ANIMATION_VALUES: [&str; 4] = ["to", "from", "by", "values"];
const BOOLEAN_ATTRIBUTES: [&str; 28] = [
    "allowfullscreen",
    "async",
    "autofocus",
    "autoplay",
    "checked",
    "controls",
    "default",
    "defer",
    "disabled",
    "disablepictureinpicture",
    "disableremoteplayback",
    "formnovalidate",
    "inert",
    "ismap",
    "itemscope",
    "loop",
    "multiple",
    "muted",
    "nomodule",
    "novalidate",
    "open",
    "playsinline",
    "readonly",
    "required",
    "reversed",
    "scoped",
    "seamless",
    "selected",
];
const UNSAFE_ELEMENTS: [&str; 12] = [
    "script",
    "style",
    "base",
    "meta",
    "object",
    "embed",
    "iframe",
    "xmp",
    "plaintext",
    "noscript",
    "noembed",
    "noframes",
];

/// Append `text` to `out` with HTML special characters escaped.
pub fn escape_into(out: &mut String, text: &str) {
    let mut last = 0;
    for (i, byte) in text.bytes().enumerate() {
        let entity = match byte {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            b'\'' => "&#039;",
            _ => continue,
        };
        out.push_str(&text[last..i]);
        out.push_str(entity);
        last = i + 1;
    }
    out.push_str(&text[last..]);
}

/// `text` with HTML special characters escaped.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    escape_into(&mut out, text);
    out
}

/// Append JavaScript's `Number.prototype.toString()` of `value`.
fn number_into(out: &mut String, value: f64) {
    let abs = value.abs();
    // Writing to a string does not fail.
    let _ = if abs <= 9_007_199_254_740_992.0 && value.trunc() == value {
        // Up to 2^53, where integers are exact, digits need no formatting. This covers -0 too.
        write!(out, "{}", value as i64)
    } else if value.is_nan() {
        out.write_str("NaN")
    } else if value.is_infinite() {
        out.write_str(if value < 0.0 { "-Infinity" } else { "Infinity" })
    } else if (1e-6..1e21).contains(&abs) {
        // The shortest digits that round-trip, as JavaScript prints.
        write!(out, "{value}")
    } else if abs < 1.0 {
        write!(out, "{value:e}")
    } else {
        // JavaScript writes the sign of a positive exponent, and Rust does not.
        let text = format!("{value:e}");
        out.write_str(&text.replace('e', "e+"))
    };
}

/// JavaScript's `Number.prototype.toString()`.
pub fn number_text(value: f64) -> String {
    let mut text = String::new();
    number_into(&mut text, value);
    text
}

/// Names as written in HTML, including Alpine's, such as `@click.prevent`.
fn is_attribute_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || matches!(c, '_' | '@' | ':'))
        && chars
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | ':' | '@' | '%'))
}

/// Classify a validated, lowercase attribute name.
pub fn attribute_kind(lower: &str, tag: &str) -> u8 {
    if lower == "style" {
        kind::STYLE
    } else if URL_ATTRIBUTES.contains(&lower) {
        kind::URL
    } else if URL_LISTS.contains(&lower) {
        kind::URL_LIST
    } else if ANIMATION_VALUES.contains(&lower) {
        kind::ANIMATION
    } else if tag.contains('-') && lower != "popover" {
        // Custom elements define what their attributes mean; `popover` is the browser's own.
        kind::TEXT
    } else if matches!(lower, "hidden" | "download" | "popover") {
        kind::OPTIONAL
    } else if BOOLEAN_ATTRIBUTES.contains(&lower) {
        kind::BOOLEAN
    } else {
        kind::TEXT
    }
}

fn is_c0_or_space(c: char) -> bool {
    c <= '\u{20}'
}

/// Reject `javascript:`, `vbscript:` and `data:` URLs, except base64 images in `<img src>`.
pub fn safe_url(value: &str, name: &str, tag: &str) -> Result<()> {
    // Without a colon there is no scheme to check.
    if !value.contains(':') {
        return Ok(());
    }
    let url: String = value
        .chars()
        .filter(|c| !matches!(c, '\t' | '\r' | '\n'))
        .collect();
    let url = url.trim_matches(is_c0_or_space);
    let Some(colon) = url.find(':') else {
        return Ok(());
    };
    let scheme = &url[..colon];
    let mut chars = scheme.chars();
    let valid = matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    if !valid {
        return Ok(());
    }
    let scheme = scheme.to_ascii_lowercase();
    if scheme == "data" && tag == "img" && name == "src" {
        let lower = url.to_ascii_lowercase();
        let image = ["png", "jpeg", "gif", "webp", "avif", "bmp", "x-icon"]
            .iter()
            .find_map(|format| lower.strip_prefix(&format!("data:image/{format};base64,")));
        if let Some(data) = image {
            if data.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(
                        c,
                        '+' | '/' | '=' | '\t' | '\n' | '\x0b' | '\x0c' | '\r' | ' '
                    )
            }) {
                return Ok(());
            }
        }
    }
    if matches!(scheme.as_str(), "javascript" | "vbscript" | "data") {
        return Err(Error::new(format!("Unsafe URL scheme in {name}")));
    }
    Ok(())
}

fn scalar_text(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Str(value) => value.to_owned(),
        ValueRef::Num(value) => number_text(value),
        ValueRef::Bool(true) => "1".to_owned(),
        _ => String::new(),
    }
}

/// Common URLs that cannot carry a scheme, or carry http(s): paths, fragments, queries and web links.
fn obviously_safe_url(url: &str) -> bool {
    let bytes = url.as_bytes();
    matches!(bytes.first(), Some(b'/' | b'#' | b'?' | b'.'))
        || bytes
            .get(..8)
            .is_some_and(|p| p.eq_ignore_ascii_case(b"https://"))
        || bytes
            .get(..7)
            .is_some_and(|p| p.eq_ignore_ascii_case(b"http://"))
}

fn attribute_value(
    out: &mut String,
    name: &str,
    value: ValueRef<'_>,
    kind: u8,
    tag: &str,
    spread: bool,
) -> Result<()> {
    if matches!(kind, kind::TEXT | kind::OPTIONAL)
        || (kind == kind::URL && matches!(value, ValueRef::Str(text) if obviously_safe_url(text)))
    {
        if let ValueRef::Str(text) = value {
            out.push(' ');
            out.push_str(name);
            out.push_str("=\"");
            escape_into(out, text);
            out.push('"');
            return Ok(());
        }
    }
    let value = match value {
        ValueRef::Undefined | ValueRef::Null => return Ok(()),
        ValueRef::Other => {
            return Err(Error::new(if spread {
                "Spread attributes require scalar values"
            } else {
                "HTML attributes require scalar values"
            }));
        }
        value => value,
    };
    if kind == kind::URL {
        safe_url(
            &scalar_text(value),
            &name.to_ascii_lowercase(),
            &tag.to_ascii_lowercase(),
        )?;
    } else if kind == kind::URL_LIST {
        let lower = name.to_ascii_lowercase();
        let tag = tag.to_ascii_lowercase();
        let text = scalar_text(value);
        for url in text
            .split(|c: char| c.is_ascii_whitespace() || c == ',' || c == '\x0b')
            .filter(|url| !url.is_empty())
        {
            safe_url(url, &lower, &tag)?;
        }
    } else if kind == kind::ANIMATION
        && (tag.eq_ignore_ascii_case("set") || tag.eq_ignore_ascii_case("animate"))
    {
        for url in scalar_text(value).split(';') {
            safe_url(url, &name.to_ascii_lowercase(), &tag.to_ascii_lowercase())?;
        }
    }
    let text = match (kind, value) {
        (kind::BOOLEAN, _) | (kind::OPTIONAL, ValueRef::Bool(_)) => {
            if truthy_ref(value) {
                out.push(' ');
                out.push_str(name);
            }
            return Ok(());
        }
        (_, ValueRef::Bool(value)) => value.to_string(),
        (_, ValueRef::Str(text)) => escape(text),
        (_, value) => scalar_text(value),
    };
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    out.push_str(&text);
    out.push('"');
    Ok(())
}

/// A CSS declaration list from a style object; numeric values get no units.
pub fn style_string(styles: &indexmap::IndexMap<String, Data>) -> Result<String> {
    let mut parts = Vec::new();
    for (key, value) in styles {
        let text = match value {
            Data::Null => continue,
            Data::Str(text) if text.trim().is_empty() => continue,
            Data::Str(text) => text.clone(),
            Data::Num(number) => number_text(*number),
            _ => return Err(Error::new("Style properties require strings or numbers")),
        };
        let name = if key.starts_with("--") {
            key.clone()
        } else {
            let mut name = String::with_capacity(key.len());
            for c in key.chars() {
                if c.is_ascii_uppercase() {
                    name.push('-');
                    name.push(c.to_ascii_lowercase());
                } else {
                    name.push(c);
                }
            }
            name
        };
        parts.push(format!("{name}:{text}"));
    }
    Ok(parts.join(";"))
}

/// A `style` attribute value: a string, or a CSS property object.
pub fn style(value: &(impl ToData + ?Sized)) -> Result<Option<String>> {
    match value.to_data() {
        Data::Null => Ok(None),
        Data::Str(text) => Ok(Some(text)),
        Data::Map(styles) => style_string(&styles).map(Some),
        _ => Err(Error::new("Style requires a string or CSS property object")),
    }
}

/// Validate a dynamic element name, such as `<Tag>` or `<props.tag>`.
pub fn element_name(value: &(impl Value + ?Sized)) -> Result<String> {
    let ValueRef::Str(name) = value.value() else {
        return Err(Error::new("Invalid dynamic element name."));
    };
    let mut chars = name.chars();
    let valid = matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'));
    if !valid {
        return Err(Error::new("Invalid dynamic element name."));
    }
    if UNSAFE_ELEMENTS.contains(&name.to_ascii_lowercase().as_str()) {
        return Err(Error::new("Unsafe dynamic element name."));
    }
    Ok(name.to_owned())
}

/// Whether an element has no closing tag.
pub fn is_void(name: &str) -> bool {
    VOID.contains(&name.to_ascii_lowercase().as_str())
}

/// Flatten class values with clsx semantics: strings, arrays of class values, and objects
/// mapping class names to conditions.
pub fn class_list(value: &Data, object: bool) -> String {
    match value {
        Data::Bool(_) | Data::Null => String::new(),
        Data::Str(text) => text.clone(),
        Data::Num(value) => {
            if *value == 0.0 || value.is_nan() {
                String::new()
            } else {
                number_text(*value)
            }
        }
        Data::List(items) if !object => items
            .iter()
            .map(|item| class_list(item, false))
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
        Data::List(items) => items
            .iter()
            .enumerate()
            .filter(|(_, item)| truthy(*item))
            .map(|(i, _)| i.to_string())
            .collect::<Vec<_>>()
            .join(" "),
        Data::Map(entries) => entries
            .iter()
            .filter(|(_, item)| truthy(*item))
            .map(|(key, _)| key.clone())
            .collect::<Vec<_>>()
            .join(" "),
    }
}

/// Attribute or prop values by name, in source order.
pub type Props = indexmap::IndexMap<String, Data>;

/// A group of named attributes.
pub fn props<const N: usize>(entries: [(&str, Data); N]) -> Props {
    entries
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect()
}

/// A spread object as an attribute group.
pub fn object(value: Data) -> Result<Props> {
    match value {
        Data::Map(props) => Ok(props),
        Data::Null => Ok(Props::new()),
        _ => Err(Error::new("Spread attributes require an object.")),
    }
}

/// Merge attribute groups in source order; later values win and keep the first position.
pub fn merge<const N: usize>(groups: [Props; N]) -> Props {
    let mut merged = Props::new();
    for group in groups {
        for (name, value) in group {
            merged.insert(name, value);
        }
    }
    merged
}

fn combine_classes(mut props: Props, scope: Option<&str>) -> Props {
    // `class={false}` is text, as other attributes are, but `class:list={[false]}` adds nothing.
    let class = match props.get("class").cloned().unwrap_or_default() {
        Data::Bool(value) => Data::Str(value.to_string()),
        class => class,
    };
    let mut values = vec![class, props.get("class:list").cloned().unwrap_or_default()];
    if let Some(scope) = scope {
        values.push(Data::Str(scope.to_owned()));
    }
    let classes = class_list(&Data::List(values), false);
    props.shift_remove("class:list");
    props.insert(
        "class".to_owned(),
        if classes.is_empty() {
            Data::Null
        } else {
            Data::Str(classes)
        },
    );
    props
}

/// Merge groups and combine `class` with the `class:list` directive.
pub fn class_props<const N: usize>(groups: [Props; N]) -> Props {
    combine_classes(merge(groups), None)
}

/// Like [`class_props`], appending a scoped-style class.
pub fn scoped_class_props<const N: usize>(scope: &str, groups: [Props; N]) -> Props {
    combine_classes(merge(groups), Some(scope))
}

/// Rendered HTML being written by a component.
#[derive(Debug, Default)]
pub struct Out {
    buffer: String,
}

impl Out {
    pub fn new() -> Self {
        Self::default()
    }

    /// Append trusted markup.
    pub fn raw(&mut self, markup: &str) {
        self.buffer.push_str(markup);
    }

    /// Append an escaped value; `null`, `undefined` and booleans render nothing.
    pub fn text(&mut self, value: &(impl Value + ?Sized)) {
        match value.value() {
            ValueRef::Str(text) => escape_into(&mut self.buffer, text),
            ValueRef::Num(value) => number_into(&mut self.buffer, value),
            _ => {}
        }
    }

    /// Append a value unescaped, as `set:html` does.
    pub fn html(&mut self, value: &(impl Value + ?Sized)) {
        match value.value() {
            ValueRef::Str(markup) => self.buffer.push_str(markup),
            ValueRef::Num(value) => number_into(&mut self.buffer, value),
            ValueRef::Bool(true) => self.buffer.push('1'),
            _ => {}
        }
    }

    /// Append an attribute whose name the compiler validated and classified.
    pub fn attr(
        &mut self,
        name: &str,
        kind: u8,
        tag: &str,
        value: &(impl Value + ?Sized),
    ) -> Result<()> {
        attribute_value(&mut self.buffer, name, value.value(), kind, tag, false)
    }

    /// Append an attribute of a dynamically named element.
    pub fn attribute(
        &mut self,
        name: &str,
        tag: &str,
        value: &(impl Value + ?Sized),
    ) -> Result<()> {
        let lower = name.to_ascii_lowercase();
        if !is_attribute_name(name) || lower.starts_with("on") || lower == "srcdoc" {
            return Err(Error::new(format!("Unsupported HTML attribute: {name}")));
        }
        attribute_value(
            &mut self.buffer,
            name,
            value.value(),
            attribute_kind(&lower, tag),
            tag,
            false,
        )
    }

    /// Append merged attributes, such as those of spreads and `class:list`.
    pub fn attributes(&mut self, props: &Props, tag: &str) -> Result<()> {
        for (name, value) in props {
            let lower = name.to_ascii_lowercase();
            if !is_attribute_name(name) || lower.starts_with("on") || name == "slot" {
                return Err(Error::new("Unsupported spread attribute"));
            }
            if lower == "srcdoc" {
                if matches!(value, Data::List(_) | Data::Map(_)) {
                    return Err(Error::new("Spread attributes require scalar values"));
                }
                return Err(Error::new(format!("Unsupported HTML attribute: {name}")));
            }
            let kind = attribute_kind(&lower, tag);
            if let (kind::STYLE, Data::Map(styles)) = (kind, value) {
                let text = style_string(styles)?;
                attribute_value(
                    &mut self.buffer,
                    name,
                    ValueRef::Str(&text),
                    kind,
                    tag,
                    true,
                )?;
            } else {
                attribute_value(&mut self.buffer, name, value.value(), kind, tag, true)?;
            }
        }
        Ok(())
    }

    pub fn as_str(&self) -> &str {
        &self.buffer
    }

    pub fn into_string(self) -> String {
        self.buffer
    }

    pub fn into_html(self) -> Html {
        Html::from_trusted(self.buffer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_numbers_like_javascript() {
        let cases = [
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (123456.789, "123456.789"),
            (-0.0, "0"),
            (f64::NAN, "NaN"),
            (f64::NEG_INFINITY, "-Infinity"),
            (2e-7, "2e-7"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (-42.0, "-42"),
            (9007199254740992.0, "9007199254740992"),
            (-9007199254740992.0, "-9007199254740992"),
            (1152921504606846976.0, "1152921504606847000"),
            (-123456789012345680000.0, "-123456789012345680000"),
            (-1.2345678901234567e-6, "-0.0000012345678901234567"),
            (9.99e-7, "9.99e-7"),
            (5e-324, "5e-324"),
            (-1.5e-10, "-1.5e-10"),
            (1.5e300, "1.5e+300"),
        ];
        for (value, text) in cases {
            assert_eq!(number_text(value), text, "{value}");
        }
    }

    #[test]
    fn escapes_html() {
        assert_eq!(
            escape(r#"<a href="x">'&'</a>"#),
            "&lt;a href=&quot;x&quot;&gt;&#039;&amp;&#039;&lt;/a&gt;"
        );
    }

    #[test]
    fn url_fast_path_keeps_the_policy() {
        let mut out = Out::new();
        for url in ["/a?b&c", "#top", "?q=1", "./x", "HTTPS://x", "http://x\"y"] {
            out.attr("href", kind::URL, "a", url).unwrap();
        }
        assert_eq!(
            out.as_str(),
            r##" href="/a?b&amp;c" href="#top" href="?q=1" href="./x" href="HTTPS://x" href="http://x&quot;y""##
        );
        for url in ["javascript:x", " JaVa\tScript:x", "data:text/html,x"] {
            assert!(
                Out::new().attr("href", kind::URL, "a", url).is_err(),
                "{url}"
            );
        }
    }

    #[test]
    fn serializes_attributes() {
        let mut out = Out::new();
        out.attr("disabled", kind::BOOLEAN, "button", &true)
            .unwrap();
        out.attr("hidden", kind::OPTIONAL, "div", &false).unwrap();
        out.attr("aria-hidden", kind::TEXT, "div", &true).unwrap();
        out.attr("title", kind::TEXT, "div", &Some("a\"b".to_owned()))
            .unwrap();
        out.attr("title", kind::TEXT, "div", &None::<String>)
            .unwrap();
        out.attr("width", kind::TEXT, "img", &2.5).unwrap();
        out.attribute("draggable", "a", &false).unwrap();
        out.attribute("download", "a", &true).unwrap();
        out.attribute("@click.once", "a", "b").unwrap();
        assert_eq!(
            out.as_str(),
            r#" disabled aria-hidden="true" title="a&quot;b" width="2.5" draggable="false" download @click.once="b""#
        );
    }

    #[test]
    fn rejects_unsafe_urls() {
        let mut out = Out::new();
        assert!(
            out.attr("href", kind::URL, "a", &" JaVa\tScript:alert(1)")
                .is_err()
        );
        assert!(
            out.attr("src", kind::URL, "img", &"data:image/png;base64,AAAA")
                .is_ok()
        );
        assert!(
            out.attr("src", kind::URL, "iframe", &"data:image/png;base64,AAAA")
                .is_err()
        );
        assert!(
            out.attr(
                "srcset",
                kind::URL_LIST,
                "img",
                &"a.png 1x, javascript:x 2x"
            )
            .is_err()
        );
        for tag in ["set", "Animate"] {
            assert!(
                out.attribute("values", tag, &"#a; javascript:x").is_err(),
                "{tag}"
            );
        }
        assert!(out.attribute("to", "x-range", &"javascript:x").is_ok());
    }

    fn map<const N: usize>(entries: [(&str, Data); N]) -> Data {
        Data::Map(
            entries
                .into_iter()
                .map(|(k, v)| (k.to_owned(), v))
                .collect(),
        )
    }

    #[test]
    fn merges_class_lists() {
        let props = class_props([
            props([("class", Data::from("a"))]),
            props([(
                "class:list",
                Data::List(vec![
                    Data::from("b"),
                    map([("c", Data::Bool(true)), ("d", Data::Bool(false))]),
                    Data::Num(0.0),
                    Data::from(""),
                    Data::Null,
                ]),
            )]),
        ]);
        assert_eq!(props.get("class"), Some(&Data::from("a b c")));
        assert!(!props.contains_key("class:list"));
        let scoped = scoped_class_props("xph-1", [Props::new()]);
        assert_eq!(scoped.get("class"), Some(&Data::from("xph-1")));
    }

    #[test]
    fn serializes_spread_attributes() {
        let mut out = Out::new();
        let props = props([
            ("id", Data::from("x")),
            (
                "style",
                map([
                    ("fontSize", Data::Num(12.0)),
                    ("--gap", Data::from("1rem")),
                    ("color", Data::Null),
                    ("width", Data::Num(f64::NAN)),
                ]),
            ),
            ("hidden", Data::Bool(true)),
        ]);
        out.attributes(&props, "div").unwrap();
        assert_eq!(
            out.as_str(),
            r#" id="x" style="font-size:12;--gap:1rem;width:NaN" hidden"#
        );
        assert!(
            Out::new()
                .attributes(&self::props([("onclick", Data::from("x"))]), "div")
                .is_err()
        );
    }
}
