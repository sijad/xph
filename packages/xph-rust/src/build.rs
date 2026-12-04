//! Build xph components from a Cargo build script, so a crate renders them without a separate
//! `xph build` step or generated files in `src/`. Needs the `build` feature, which only the
//! build dependency has to enable:
//!
//! ```toml
//! [dependencies]
//! xph = "0.1"
//!
//! [build-dependencies]
//! xph = { version = "0.1.1", features = ["build"] }
//! ```
//!
//! ```ignore
//! // build.rs
//! fn main() {
//!     xph::build::Builder::new().build();
//! }
//! ```
//!
//! ```ignore
//! // src/main.rs
//! include!(concat!(env!("OUT_DIR"), "/xph.rs")); // declares `mod views`
//! ```
//!
//! The build script runs the `xph` CLI, which needs Node.js and the `xph` npm package installed in
//! the crate or one of its parent directories. Cargo reruns it when the config, a component or a
//! file a component imports changes.

use std::env;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Configures and runs an xph build into `OUT_DIR`.
#[derive(Debug, Clone)]
pub struct Builder {
    config: Option<PathBuf>,
    module: String,
    program: Option<PathBuf>,
}

impl Default for Builder {
    fn default() -> Self {
        Self::new()
    }
}

impl Builder {
    /// A build of `xph.config.ts` in the crate root into a module named `views`.
    pub fn new() -> Self {
        Self {
            config: None,
            module: "views".into(),
            program: None,
        }
    }

    /// The config file, relative to the crate root. Defaults to `xph.config.ts`.
    pub fn config(mut self, path: impl Into<PathBuf>) -> Self {
        self.config = Some(path.into());
        self
    }

    /// The name of the module that `xph.rs` declares. Defaults to `views`.
    pub fn module(mut self, name: impl Into<String>) -> Self {
        self.module = name.into();
        self
    }

    /// The `xph` executable. Defaults to `$XPH_BIN`, else `node_modules/.bin/xph` in the crate
    /// root or the nearest parent directory that has one, else `npx xph`.
    pub fn program(mut self, path: impl Into<PathBuf>) -> Self {
        self.program = Some(path.into());
        self
    }

    /// Run the build, panicking with xph's diagnostics when it fails, as build scripts do.
    pub fn build(self) {
        if let Err(message) = self.try_build() {
            panic!("{message}");
        }
    }

    /// Run the build and return xph's diagnostics as the error.
    pub fn try_build(self) -> Result<PathBuf, String> {
        let manifest_dir = PathBuf::from(env_var("CARGO_MANIFEST_DIR")?);
        let out_dir = PathBuf::from(env_var("OUT_DIR")?);
        if !is_ident(&self.module) {
            return Err(format!("xph: {:?} is not a module name", self.module));
        }
        let config = manifest_dir.join(self.config.as_deref().unwrap_or("xph.config.ts".as_ref()));
        let target = out_dir.join("xph").join(&self.module);

        println!("cargo::rerun-if-env-changed=XPH_BIN");
        println!("cargo::rerun-if-changed={}", config.display());
        let mut command = self.command(&manifest_dir);
        command
            .current_dir(&manifest_dir)
            .arg("build")
            .arg(&config)
            .arg(flag("--out-dir=", &target))
            .arg("--cargo");
        let output = command
            .output()
            .map_err(|error| format!("xph: could not run {command:?}: {error}"))?;
        // The CLI prints rerun-if-changed and warning directives for Cargo on stdout.
        print!("{}", String::from_utf8_lossy(&output.stdout));
        if !output.status.success() {
            return Err(format!(
                "xph build failed:\n{}",
                String::from_utf8_lossy(&output.stderr).trim_end()
            ));
        }

        let module = target.join("mod.rs");
        let mut include = String::new();
        // An absolute #[path] works from an include!d file, which a relative one would not.
        let _ = writeln!(
            include,
            "#[path = {:?}]\npub mod {};",
            module.to_str().ok_or("xph: OUT_DIR is not valid UTF-8")?,
            self.module
        );
        let file = out_dir.join("xph.rs");
        if fs::read_to_string(&file).ok().as_deref() != Some(include.as_str()) {
            fs::write(&file, include).map_err(|error| format!("xph: {error}"))?;
        }
        Ok(file)
    }

    fn command(&self, manifest_dir: &Path) -> Command {
        let program = self
            .program
            .clone()
            .or_else(|| env::var_os("XPH_BIN").map(PathBuf::from))
            .or_else(|| local_bin(manifest_dir));
        match program {
            Some(program) => Command::new(program),
            None => {
                let mut command = Command::new(if cfg!(windows) { "npx.cmd" } else { "npx" });
                command.arg("--no").arg("xph");
                command
            }
        }
    }
}

/// `node_modules/.bin/xph` in `dir` or its nearest ancestor with one.
fn local_bin(dir: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "xph.cmd" } else { "xph" };
    dir.ancestors()
        .map(|dir| dir.join("node_modules").join(".bin").join(name))
        .find(|path| path.is_file())
}

fn flag(name: &str, path: &Path) -> OsString {
    let mut flag = OsString::from(name);
    flag.push(path);
    flag
}

fn env_var(name: &str) -> Result<String, String> {
    env::var(name).map_err(|_| format!("xph: {name} is not set; call xph::build from build.rs"))
}

fn is_ident(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn module_names() {
        assert!(is_ident("views"));
        assert!(is_ident("_v2"));
        assert!(!is_ident("2v"));
        assert!(!is_ident("my-views"));
        assert!(!is_ident(""));
    }

    #[test]
    fn finds_local_bin_in_ancestors() {
        let root = env::temp_dir().join(format!("xph-build-test-{}", std::process::id()));
        let bin = root.join("node_modules/.bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join(if cfg!(windows) { "xph.cmd" } else { "xph" }), "").unwrap();
        let nested = root.join("a/b");
        fs::create_dir_all(&nested).unwrap();
        assert_eq!(local_bin(&nested).unwrap().parent().unwrap(), bin);
        fs::remove_dir_all(root).unwrap();
    }
}
