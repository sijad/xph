//! Runtime for [xph](https://xph.js.org/) components compiled to Rust.
//!
//! `xph build` with `target: 'rust'` writes a Rust module: one submodule per component with
//! typed `Props` (and `Server`) structs, shared types in `types`, and a [`Manifest`] named
//! `MANIFEST` that lists every component with its stylesheets and scripts.
//!
//! ```ignore
//! mod views; // the generated module
//!
//! let html = views::page::render(&views::page::Props { title: "Hello".into() }).await?;
//!
//! // Collect the assets of everything rendered for one response.
//! let mut renderer = xph::Renderer::new(&views::MANIFEST);
//! let body = renderer.render::<views::page::Page>(&props).await?;
//! let head = renderer.styles();
//! ```
//!
//! The crate has no web-framework dependencies; integrations build on [`Component`],
//! [`Manifest`] and [`Renderer`].
//!
//! With the `build` feature, [`build::Builder`] compiles the components from a build script.

#[cfg(feature = "build")]
pub mod build;
mod data;
mod date;
mod html;
mod value;

use std::collections::HashSet;
use std::fmt;
use std::future::Future;

pub use data::{Data, FromData, ToData};
#[doc(hidden)]
pub use data::{de, invalid, json, public_object, unknown_variant};
pub use date::Date;
pub use html::{
    Out, Props, class_list, class_props, element_name, escape, escape_into, is_void, kind, merge,
    number_text, object, props, safe_url, scoped_class_props, style, style_string,
};
/// Dictionaries keep insertion order, as JavaScript objects and PHP arrays do.
pub use indexmap::IndexMap;
/// serde, for the derives that `rust: { serde: true }` adds to generated types.
#[cfg(feature = "serde")]
#[doc(hidden)]
pub use serde;
pub use value::{
    Null, Scalar, Undefined, Value, ValueRef, arg, args, at, boolean, cast, concat, data_at,
    defined_scalar, index, key, len, lookup, narrow, num, pow, scalar, strict_equal, string,
    to_data, truthy,
};

/// A render failure, with the components it passed through, innermost first.
///
/// Like the PHP target outside debug mode, its `Display` does not repeat the original message
/// once the error has passed through a component: it is `Render failed for component X.xph`,
/// naming the outermost one, so details such as server data don't leak into pages or logs by
/// accident. [`Error::message`] and [`Error::components`] keep the details, as PHP's
/// `getPrevious()` does.
#[derive(Debug, Clone, PartialEq)]
pub struct Error(Details);

/// What an [`Error`] holds, as its source: errors that wrap an [`Error`], such as anyhow's, may
/// give access only to its source. Its `Display` doesn't have the message either.
#[derive(Debug, Clone, PartialEq)]
struct Details {
    message: String,
    components: Vec<&'static str>,
    code: Option<&'static str>,
}

impl fmt::Display for Details {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.code, self.components.first()) {
            (Some(code), _) => f.write_str(code),
            (None, Some(component)) => write!(f, "in {component}.xph"),
            (None, None) => Ok(()),
        }
    }
}

impl std::error::Error for Details {}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self(Details {
            message: message.into(),
            components: Vec::new(),
            code: None,
        })
    }

    /// The error a server block returned. An [`Error`] is kept as it is. Any other, such as
    /// anyhow's, becomes one with its message and those of its sources, and keeps the
    /// message, components and code of an [`Error`] among them.
    pub fn from_server(error: Box<dyn std::error::Error + 'static>) -> Self {
        match error.downcast::<Error>() {
            Ok(error) => *error,
            Err(error) => {
                let mut text = error.to_string();
                // Some errors include their source in their own message.
                let add = |text: &mut String, message: &str| {
                    if !text.contains(message) {
                        text.push_str(&format!(": {message}"));
                    }
                };
                let mut source = error.source();
                while let Some(error) = source {
                    let inner = match error.downcast_ref::<Error>() {
                        Some(error) => Some(error.clone()),
                        None => error.downcast_ref::<Details>().cloned().map(Error),
                    };
                    if let Some(Error(mut inner)) = inner {
                        // The error's `Display`, which hides its message, may be there already.
                        let shown = Error(inner.clone()).to_string();
                        if let Some(start) = text.strip_suffix(&shown) {
                            text = format!("{start}{}", inner.message);
                        } else {
                            add(&mut text, &inner.message);
                        }
                        inner.message = text;
                        return Error(inner);
                    }
                    add(&mut text, &error.to_string());
                    source = error.source();
                }
                Self::new(text)
            }
        }
    }

    /// Tag the error with a code that survives rendering, such as `not_found`, for the code
    /// that answers the request.
    #[must_use]
    pub fn with_code(mut self, code: &'static str) -> Self {
        self.0.code = Some(code);
        self
    }

    pub fn code(&self) -> Option<&'static str> {
        self.0.code
    }

    /// The message and the component chain, such as `Missing value (in Child.xph < Page.xph)`.
    pub fn details(&self) -> String {
        let mut text = self.0.message.clone();
        if let Some(component) = self.0.components.first() {
            text.push_str(&format!(" (in {component}.xph"));
            for parent in &self.0.components[1..] {
                text.push_str(&format!(" < {parent}.xph"));
            }
            text.push(')');
        }
        text
    }

    /// Record a component the error passed through.
    #[must_use]
    pub fn in_component(mut self, id: &'static str) -> Self {
        self.0.components.push(id);
        self
    }

    pub fn message(&self) -> &str {
        &self.0.message
    }

    /// Component ids from the failing component outward.
    pub fn components(&self) -> &[&'static str] {
        &self.0.components
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0.components.last() {
            Some(outermost) => {
                write!(f, "Render failed for component {outermost}.xph")
            }
            _ => f.write_str(&self.details()),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        // Only when there is more to know than the error's `Display`.
        (self.0.code.is_some() || !self.0.components.is_empty()).then_some(&self.0 as _)
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

/// Rendered, trusted HTML.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct Html(String);

impl Html {
    /// Wrap markup that is already safe to output.
    pub fn from_trusted(markup: impl Into<String>) -> Self {
        Self(markup.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn into_string(self) -> String {
        self.0
    }
}

impl fmt::Display for Html {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<Html> for String {
    fn from(html: Html) -> Self {
        html.0
    }
}

impl AsRef<str> for Html {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl Value for Html {
    fn value(&self) -> ValueRef<'_> {
        ValueRef::Str(&self.0)
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for Html {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

/// Slot content a component receives. Generated code passes [`SlotSet`]s and [`NoSlots`].
///
/// Components are generic over their slots and call each other directly, so rendering
/// allocates no futures, and a page's future is `Send` exactly when everything it awaits is.
pub trait Slots {
    /// Whether content was supplied for the slot.
    fn has(&self, name: &str) -> bool;

    /// Render a slot into `out`; `false` when no content was supplied for it.
    fn render(
        &self,
        out: &mut Out,
        name: &str,
        args: Vec<Data>,
    ) -> impl Future<Output = Result<bool>>;

    /// Render a slot to a string; empty when no content was supplied for it.
    fn render_to_string(
        &self,
        name: &str,
        args: Vec<Data>,
    ) -> impl Future<Output = Result<String>> {
        async move {
            let mut out = Out::new();
            self.render(&mut out, name, args).await?;
            Ok(out.into_string())
        }
    }
}

/// No slot content.
#[derive(Debug, Clone, Copy, Default)]
pub struct NoSlots;

impl Slots for NoSlots {
    fn has(&self, _: &str) -> bool {
        false
    }

    async fn render(&self, _: &mut Out, _: &str, _: Vec<Data>) -> Result<bool> {
        Ok(false)
    }
}

/// The name of the slot being rendered, as [`SlotSet`] content receives it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SlotName(pub &'static str);

/// Slot content: the slots it fills, and a function that renders one of them. The function
/// takes the output by value and returns it, so content writes straight into the page.
pub struct SlotSet<F> {
    names: &'static [&'static str],
    content: F,
}

/// Slot content for the slots `names`, rendered by `content`.
pub fn slots<F, Fut>(names: &'static [&'static str], content: F) -> SlotSet<F>
where
    F: Fn(SlotName, Vec<Data>, Out) -> Fut,
    Fut: Future<Output = Result<Out>>,
{
    SlotSet { names, content }
}

impl<F, Fut> Slots for SlotSet<F>
where
    F: Fn(SlotName, Vec<Data>, Out) -> Fut,
    Fut: Future<Output = Result<Out>>,
{
    fn has(&self, name: &str) -> bool {
        self.names.contains(&name)
    }

    async fn render(&self, out: &mut Out, name: &str, args: Vec<Data>) -> Result<bool> {
        let Some(&name) = self.names.iter().find(|item| **item == name) else {
            return Ok(false);
        };
        let buffer = std::mem::take(out);
        *out = (self.content)(SlotName(name), args, buffer).await?;
        Ok(true)
    }
}

impl<F> fmt::Debug for SlotSet<F> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.names).finish()
    }
}

/// Slot content behind a pointer, for a component that passes slot content to itself (directly
/// or through others): its slots would otherwise nest into a new type at every level. Its
/// futures are not `Send`.
pub struct DynSlots<'a>(&'a dyn ErasedSlots);

impl<'a> DynSlots<'a> {
    pub fn new(slots: &'a impl Slots) -> Self {
        Self(slots)
    }
}

trait ErasedSlots {
    fn has(&self, name: &str) -> bool;
    fn render_boxed<'a>(
        &'a self,
        out: &'a mut Out,
        name: &'a str,
        args: Vec<Data>,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<bool>> + 'a>>;
}

impl<S: Slots> ErasedSlots for S {
    fn has(&self, name: &str) -> bool {
        Slots::has(self, name)
    }

    fn render_boxed<'a>(
        &'a self,
        out: &'a mut Out,
        name: &'a str,
        args: Vec<Data>,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<bool>> + 'a>> {
        Box::pin(self.render(out, name, args))
    }
}

impl Slots for DynSlots<'_> {
    fn has(&self, name: &str) -> bool {
        self.0.has(name)
    }

    async fn render(&self, out: &mut Out, name: &str, args: Vec<Data>) -> Result<bool> {
        self.0.render_boxed(out, name, args).await
    }
}

/// The error a server block returns: any error, so `?` works on every library's.
pub type ServerError = Box<dyn std::error::Error + 'static>;

/// Implemented by generated `Server` structs.
pub trait ServerData {}

/// What a server block ends in: `Server { … }`, which generated code wraps in `Ok`.
#[diagnostic::on_unimplemented(
    message = "end the server block in `Server {{ … }}`, not `{Self}`",
    label = "the block's value",
    note = "xph adds the `Ok` for you; only a `return` needs one: `return Ok(Server {{ … }})`, or `return Err(…)`"
)]
pub trait ServerValue<S> {
    fn into_server(self) -> std::result::Result<S, ServerError>;
}

impl<S: ServerData> ServerValue<S> for S {
    fn into_server(self) -> std::result::Result<S, ServerError> {
        Ok(self)
    }
}

/// The result of a server block that ends in a value: generated code wraps the block in it.
pub fn server_value<S, V: ServerValue<S>>(value: V) -> std::result::Result<S, ServerError> {
    value.into_server()
}

/// A compiled component. Generated modules implement it for a unit struct named after the
/// component, such as `page::Page`.
pub trait Component {
    type Props: ToData + FromData;
    /// The component id: its path in `srcDir` without `.xph`, such as `ui/Button`.
    const ID: &'static str;

    fn render_into(
        props: &Self::Props,
        slots: &impl Slots,
        out: &mut Out,
    ) -> impl Future<Output = Result<()>>;

    fn render(props: &Self::Props) -> impl Future<Output = Result<Html>> {
        async move {
            let mut out = Out::new();
            Self::render_into(props, &NoSlots, &mut out).await?;
            Ok(out.into_html())
        }
    }
}

/// Run a render to completion on the current thread, for code that is not async. A server
/// block that awaits something needs the runtime it was written for instead.
pub fn block_on<F: std::future::Future>(future: F) -> F::Output {
    use std::sync::Arc;
    use std::task::{Context, Poll, Wake, Waker};

    struct Thread(std::thread::Thread);
    impl Wake for Thread {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    thread_local! {
        // One per thread, made once: renders are short, and most never wait.
        static WAKER: Waker = Waker::from(Arc::new(Thread(std::thread::current())));
    }
    WAKER.with(|waker| {
        let mut context = Context::from_waker(waker);
        let mut future = std::pin::pin!(future);
        loop {
            match future.as_mut().poll(&mut context) {
                Poll::Ready(output) => return output,
                Poll::Pending => std::thread::park(),
            }
        }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AssetKind {
    Css,
    Js,
}

/// A stylesheet or browser script.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Asset {
    pub kind: AssetKind,
    pub url: &'static str,
}

impl Asset {
    /// The `<link>` or `<script>` tag that loads the asset.
    pub fn tag(&self) -> String {
        let mut out = Out::new();
        match self.kind {
            AssetKind::Css => {
                out.raw("<link rel=\"stylesheet\"");
                let _ = out.attr("href", kind::URL, "link", self.url);
                out.raw(">");
            }
            AssetKind::Js => {
                out.raw("<script type=\"module\"");
                let _ = out.attr("src", kind::URL, "script", self.url);
                out.raw("></script>");
            }
        }
        out.into_string()
    }
}

/// A built asset file, embedded so integrations can serve it without the build directory.
#[derive(Debug, Clone, Copy)]
pub struct File {
    /// The file name under the build's `assets` directory.
    pub name: &'static str,
    pub content_type: &'static str,
    pub bytes: &'static [u8],
}

/// A generated component entry.
#[derive(Clone, Copy)]
pub struct Entry {
    pub id: &'static str,
    /// Indexes into [`Manifest::assets`]: the component's and its dependencies' assets in load order.
    pub assets: &'static [usize],
}

impl fmt::Debug for Entry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Entry")
            .field("id", &self.id)
            .field("assets", &self.assets)
            .finish()
    }
}

/// Every component of a build, generated as `MANIFEST`.
#[derive(Debug, Clone, Copy)]
pub struct Manifest {
    pub components: &'static [Entry],
    pub assets: &'static [Asset],
    pub files: &'static [File],
}

impl Manifest {
    pub fn entry(&self, id: &str) -> Option<&'static Entry> {
        self.components.iter().find(|entry| entry.id == id)
    }

    pub fn contains(&self, id: &str) -> bool {
        self.entry(id).is_some()
    }

    pub fn ids(&self) -> impl Iterator<Item = &'static str> + use<> {
        self.components.iter().map(|entry| entry.id)
    }

    /// The assets a component needs, including its dependencies', in load order.
    pub fn assets(&self, id: &str) -> Result<Vec<Asset>> {
        let entry = self
            .entry(id)
            .ok_or_else(|| Error::new(format!("Unknown xph component: {id}")))?;
        Ok(entry
            .assets
            .iter()
            .map(|&index| self.assets[index])
            .collect())
    }

    /// An embedded asset file by name, such as the last segment of an asset URL.
    pub fn file(&self, name: &str) -> Option<&'static File> {
        self.files.iter().find(|file| file.name == name)
    }
}

/// The assets of several components, each once, in load order.
#[derive(Debug, Clone, Default)]
pub struct AssetCollection {
    records: Vec<Asset>,
    urls: HashSet<&'static str>,
}

impl AssetCollection {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn prepare(&mut self, manifest: &Manifest, ids: &[&str]) -> Result<()> {
        let mut next = self.clone();
        for id in ids {
            for asset in manifest.assets(id)? {
                if next.urls.insert(asset.url) {
                    next.records.push(asset);
                }
            }
        }
        *self = next;
        Ok(())
    }

    pub fn all(&self) -> &[Asset] {
        &self.records
    }
}

/// Renders components for one response and emits the `<link>` and `<script>` tags they need.
#[derive(Debug, Clone)]
pub struct Renderer<'m> {
    manifest: &'m Manifest,
    assets: AssetCollection,
    emitted: HashSet<&'static str>,
    styles_closed: bool,
}

impl<'m> Renderer<'m> {
    pub fn new(manifest: &'m Manifest) -> Self {
        Self {
            manifest,
            assets: AssetCollection::new(),
            emitted: HashSet::new(),
            styles_closed: false,
        }
    }

    /// Include components' assets before rendering them, such as every page component before
    /// the layout emits styles.
    pub fn prepare(&mut self, ids: &[&str]) -> Result<()> {
        let mut next = self.assets.clone();
        next.prepare(self.manifest, ids)?;
        if self.styles_closed
            && next
                .all()
                .iter()
                .any(|asset| asset.kind == AssetKind::Css && !self.emitted.contains(asset.url))
        {
            return Err(Error::new(
                "Cannot prepare new CSS after styles() has been called. Prepare components before emitting styles.",
            ));
        }
        self.assets = next;
        Ok(())
    }

    pub async fn render<C: Component>(&mut self, props: &C::Props) -> Result<Html> {
        self.prepare(&[C::ID])?;
        C::render(props).await
    }

    /// `<link>` tags for prepared stylesheets not emitted yet.
    pub fn styles(&mut self) -> String {
        self.styles_closed = true;
        self.tags(AssetKind::Css)
    }

    /// `<script>` tags for prepared scripts not emitted yet.
    pub fn scripts(&mut self) -> String {
        self.tags(AssetKind::Js)
    }

    /// Prepared assets, for integrations that place tags themselves.
    pub fn assets(&self) -> &[Asset] {
        self.assets.all()
    }

    fn tags(&mut self, kind: AssetKind) -> String {
        let mut tags = String::new();
        for asset in self.assets.all() {
            if asset.kind == kind && self.emitted.insert(asset.url) {
                tags.push_str(&asset.tag());
            }
        }
        tags
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context;

    fn from<E: Into<ServerError>>(error: E) -> Error {
        Error::from_server(error.into())
    }

    #[test]
    fn keeps_the_code_through_other_error_types() {
        let missing = || Error::new("No such post").with_code("not_found");
        assert_eq!(from(missing()), missing());
        assert_eq!(from(anyhow::Error::from(missing())), missing());
        let wrapped = from(Err::<(), _>(missing()).context("loading").unwrap_err());
        assert_eq!(wrapped.code(), Some("not_found"));
        assert_eq!(wrapped.message(), "loading: No such post");
    }

    #[test]
    fn keeps_what_failed_in_a_component() {
        let failed = || Error::new("no such table: posts").in_component("Card");
        assert_eq!(from(anyhow::Error::from(failed())), failed());
        let expected = "card: no such table: posts (in Card.xph)";
        let context = || Err::<(), _>(failed()).context("card").unwrap_err();
        assert_eq!(from(context()).details(), expected);
        assert_eq!(
            from(context().context("page")).details(),
            format!("page: {expected}")
        );
        let late = anyhow::Error::from(failed()).context("card");
        assert_eq!(from(late).details(), expected);
        // Only `details()` and `message()` have the message.
        assert_eq!(
            format!("{:#}", context()),
            "card: Render failed for component Card.xph: in Card.xph"
        );
        assert_eq!(
            from(context()).to_string(),
            "Render failed for component Card.xph"
        );
        let coded = from(anyhow::Error::from(failed().with_code("not_found")));
        assert_eq!(coded, failed().with_code("not_found"));
    }

    #[test]
    fn keeps_the_messages_of_sources() {
        let error = "x".parse::<i32>().context("reading the id").unwrap_err();
        let error = from(error);
        assert_eq!(error.code(), None);
        assert_eq!(
            error.message(),
            "reading the id: invalid digit found in string"
        );
        assert_eq!(from("text").message(), "text");
    }
}
