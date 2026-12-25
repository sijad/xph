//! The Rust half of the template benchmark: xph's Rust target, MiniJinja configured as
//! Laravel for Rust's default HTML views, and Inertia for Rust rendering through the
//! Inertia SSR server. Run by `../run.mjs`, which prints the results.
//!
//! It times one engine, so that none affects another.
//!
//! Usage: `xph-bench <xph|minijinja|inertia> <fixtures.json> <ssr url> <warmup ms> <iterations> <samples> <renders> <sample ms>`

mod views;

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use http::{HeaderMap, Method, Uri};
use inertia::{Config, Inertia, Request, ssr::HttpGateway};
use minijinja::{AutoEscape, Environment, Output, State, UndefinedBehavior, Value};
use serde_json::json;
use xph::{Component, Data, FromData};

type Render = Box<dyn Fn() -> String>;

/// Typed props for a component, deserialized once like a handler's data, and its render.
fn xph<C: Component + 'static>(data: &serde_json::Value) -> Render {
    let data: Data = serde_json::from_value(data.clone()).expect("fixture data");
    let props = C::Props::from_data(data).expect("valid fixture props");
    Box::new(move || xph::block_on(C::render(&props)).expect("xph render").into())
}

fn xph_renderer(name: &str, data: &serde_json::Value) -> Render {
    match name {
        "static" => xph::<views::Static>(data),
        "escaped" => xph::<views::Escaped>(data),
        "list-100" => xph::<views::List100>(data),
        "control-flow-100" => xph::<views::ControlFlow100>(data),
        "dashboard-nested" => xph::<views::DashboardNested>(data),
        _ => panic!("unknown fixture {name}"),
    }
}

/// Laravel for Rust's HTML escaping (`laravel_core::html::escape`).
fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    let mut start = 0;
    for (index, byte) in text.bytes().enumerate() {
        let entity = match byte {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            b'\'' => "&#039;",
            _ => continue,
        };
        escaped.push_str(&text[start..index]);
        escaped.push_str(entity);
        start = index + 1;
    }
    escaped.push_str(&text[start..]);
    escaped
}

/// Laravel for Rust's MiniJinja formatter, without its attribute-bag case.
fn format(
    output: &mut Output<'_>,
    state: &State<'_, '_>,
    value: &Value,
) -> Result<(), minijinja::Error> {
    if value.is_none() {
        return Ok(());
    }
    if value.kind() == minijinja::value::ValueKind::Bool {
        return Ok(output.write_str(if value.is_true() { "true" } else { "false" })?);
    }
    if state.auto_escape() != AutoEscape::Html || value.is_safe() {
        return minijinja::escape_formatter(output, state, value);
    }
    match value.as_str() {
        Some(text) => Ok(output.write_str(&escape(text))?),
        None => minijinja::escape_formatter(output, state, value),
    }
}

/// A MiniJinja environment configured as Laravel for Rust configures its view engine.
fn environment() -> Environment<'static> {
    let mut environment = Environment::new();
    environment.set_auto_escape_callback(|_| AutoEscape::Html);
    environment.set_formatter(format);
    environment.set_undefined_behavior(UndefinedBehavior::SemiStrict);
    environment
}

fn measure(count: usize, mut operation: impl FnMut()) -> f64 {
    let start = Instant::now();
    for _ in 0..count {
        operation();
    }
    start.elapsed().as_secs_f64() * 1e6 / count as f64
}

/// How long to warm an operation up, and how often and how long to measure it.
#[derive(Clone, Copy)]
struct Plan {
    warmup: Duration,
    samples: usize,
    sample: Duration,
}

impl Plan {
    /// How many operations fit in a sample, at most `limit`, given those done in the warmup.
    fn count(&self, warmed: usize, limit: usize) -> usize {
        let fit = warmed as f64 * self.sample.as_secs_f64() / self.warmup.as_secs_f64();
        limit.min(fit.ceil() as usize)
    }
}

/// Warms an operation up, then measures it.
fn sample(plan: Plan, limit: usize, mut operation: impl FnMut()) -> Vec<f64> {
    let start = Instant::now();
    let mut warmed = 0;
    while start.elapsed() < plan.warmup {
        operation();
        warmed += 1;
    }
    let count = plan.count(warmed, limit);
    (0..plan.samples)
        .map(|_| measure(count, &mut operation))
        .collect()
}

async fn measure_async<F: Future<Output = String>>(count: usize, operation: impl Fn() -> F) -> f64 {
    let start = Instant::now();
    for _ in 0..count {
        operation().await;
    }
    start.elapsed().as_secs_f64() * 1e6 / count as f64
}

/// The server-rendered page inside Inertia's root element.
fn inertia_app(document: &str) -> String {
    let open = "<div data-server-rendered=\"true\" id=\"app\">";
    let start = document.find(open).expect("a server-rendered page") + open.len();
    let end = start
        + document[start..]
            .rfind("</div>")
            .expect("the root element's end");
    document[start..end].to_owned()
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [
        _,
        engine,
        fixtures,
        ssr,
        warmup,
        iterations,
        samples,
        renders,
        sample_ms,
    ] = args.as_slice()
    else {
        panic!(
            "usage: xph-bench <engine> <fixtures.json> <ssr url> <warmup ms> <iterations> <samples> <renders> <sample ms>"
        );
    };
    let count = |value: &str| value.parse::<usize>().expect("a positive count");
    let plan = Plan {
        warmup: Duration::from_millis(count(warmup) as u64),
        samples: count(samples),
        sample: Duration::from_millis(count(sample_ms) as u64),
    };
    let (iterations, renders) = (count(iterations), count(renders));
    let fixtures: Vec<serde_json::Value> =
        serde_json::from_str(&std::fs::read_to_string(fixtures).expect("fixtures"))
            .expect("fixtures JSON");

    let mut results = BTreeMap::new();
    for fixture in &fixtures {
        let name = fixture["name"].as_str().expect("a fixture name");
        let data = &fixture["data"];
        let (html, compile_times, render_times) = match engine.as_str() {
            "xph" => {
                let render = xph_renderer(name, data);
                let html = render();
                (html, Vec::new(), sample(plan, renders, || drop(render())))
            }
            "minijinja" => {
                let source = fixture["jinja"].as_str().expect("a MiniJinja template");
                let mut templates = environment();
                templates
                    .add_template_owned(name.to_owned(), source.to_owned())
                    .expect("a valid template");
                let template = templates.get_template(name).expect("the template");
                let context = Value::from_serialize(data);
                let render = || template.render(&context).expect("MiniJinja render");
                let compiler = environment();
                let compile = || {
                    compiler
                        .template_from_str(source)
                        .expect("a valid template");
                };
                let html = render();
                // Set to measure memory, which compiling would add to.
                let compile_times = if std::env::var_os("BENCH_RENDER_ONLY").is_some() {
                    Vec::new()
                } else {
                    sample(plan, iterations, compile)
                };
                (
                    html,
                    compile_times,
                    sample(plan, renders, || drop(render())),
                )
            }
            "inertia" => {
                let gateway = HttpGateway::new().url(ssr.as_str()).watch(false);
                let config = Arc::new(Config::new().ssr(gateway));
                let request =
                    || Request::new(Method::GET, &Uri::from_static("/"), HeaderMap::new());
                let render = || async {
                    let response = Inertia::new(config.clone(), request())
                        .render(name, data)
                        .into_http()
                        .await;
                    assert!(
                        response.status().is_success(),
                        "Inertia responded {}",
                        response.status()
                    );
                    inertia_app(response.body())
                };
                let html = render().await;
                let start = Instant::now();
                let mut warmed = 0;
                while start.elapsed() < plan.warmup {
                    render().await;
                    warmed += 1;
                }
                let count = plan.count(warmed, renders);
                let mut times = Vec::new();
                for _ in 0..plan.samples {
                    times.push(measure_async(count, render).await);
                }
                (html, Vec::new(), times)
            }
            _ => panic!("unknown engine {engine}"),
        };
        results.insert(
            name.to_owned(),
            json!({ "html": html, "compile": compile_times, "render": render_times }),
        );
    }
    println!("{}", json!(results));
}
