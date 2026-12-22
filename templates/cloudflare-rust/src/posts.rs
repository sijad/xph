//! Stands in for a database: KV or D1, read through `crate::router::env()` in server blocks.

pub struct Post {
    pub slug: &'static str,
    pub title: &'static str,
    pub body: &'static str,
}

pub static POSTS: &[Post] = &[
    Post {
        slug: "hello-world",
        title: "Hello, world",
        body: "This page is src/pages/blog/[slug].xph.",
    },
    Post {
        slug: "file-based-routing",
        title: "File-based routing",
        body: "Add a file to src/pages and it has a URL.",
    },
];

pub fn find(slug: &str) -> Option<&'static Post> {
    POSTS.iter().find(|post| post.slug == slug)
}
