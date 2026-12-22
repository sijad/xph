//! Serves the Page component and its assets on http://localhost:8080, using only the standard
//! library. `cargo run -- --print` prints the page instead. In a web framework, render the same
//! way in a request handler and serve `views::MANIFEST.file(name)` under the config's `assetBase`.

// Declares `mod views`, the components compiled by build.rs.
include!(concat!(env!("OUT_DIR"), "/xph.rs"));

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};

use views::page;

/// Rendering is async, so server blocks can await. This server has no async runtime, so it
/// runs the render to completion with `xph::block_on`.
fn page() -> xph::Result<String> {
    xph::block_on(render_page())
}

async fn render_page() -> xph::Result<String> {
    let mut renderer = xph::Renderer::new(&views::MANIFEST);
    renderer.prepare(&["Page"])?;
    let body = renderer
        .render::<views::Page>(&page::Props {
            title: "Hello from xph".into(),
            items: vec![
                "Typed props".into(),
                "Scoped CSS".into(),
                "Native Rust".into(),
            ],
        })
        .await?;
    Ok(format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>xph</title>\n{}\n</head>\n<body>\n{body}\n{}\n</body>\n</html>\n",
        renderer.styles(),
        renderer.scripts(),
    ))
}

fn respond(mut stream: TcpStream) -> std::io::Result<()> {
    let mut request = String::new();
    BufReader::new(&stream).read_line(&mut request)?;
    let path = request.split_whitespace().nth(1).unwrap_or("/");
    let (status, content_type, body) = if path == "/" {
        match page() {
            Ok(html) => ("200 OK", "text/html; charset=utf-8", html.into_bytes()),
            Err(error) => ("500 Internal Server Error", "text/plain", error.to_string().into_bytes()),
        }
    } else if let Some(file) = path
        .strip_prefix("/assets/")
        .and_then(|name| views::MANIFEST.file(name))
    {
        ("200 OK", file.content_type, file.bytes.to_vec())
    } else {
        ("404 Not Found", "text/plain", b"Not found".to_vec())
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(&body)
}

fn main() -> std::io::Result<()> {
    if std::env::args().any(|arg| arg == "--print") {
        print!("{}", page().map_err(std::io::Error::other)?);
        return Ok(());
    }
    let listener = TcpListener::bind("127.0.0.1:8080")?;
    println!("Listening on http://localhost:8080");
    for stream in listener.incoming() {
        if let Err(error) = respond(stream?) {
            eprintln!("{error}");
        }
    }
    Ok(())
}
