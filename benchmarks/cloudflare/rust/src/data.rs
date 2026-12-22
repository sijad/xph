//! Built on every request, like rows from a database.
pub fn post(slug: &str) -> (String, String) {
    (format!("Post <{slug}>"), "Text with <tags>, & and quotes.".into())
}
pub fn list() -> Vec<(String, bool)> {
    (0..100).map(|i| (format!("Item <{i}> & value"), i % 2 == 0)).collect()
}
