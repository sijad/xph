export interface Post {
  slug: string;
  title: string;
  body: string;
}

/** Stands in for a database: KV or D1, read through `env` from "cloudflare:workers". */
const posts: Post[] = [
  {
    slug: "hello-world",
    title: "Hello, world",
    body: "This page is src/pages/blog/[slug].xph.",
  },
  {
    slug: "file-based-routing",
    title: "File-based routing",
    body: "Add a file to src/pages and it has a URL.",
  },
];

export async function allPosts(): Promise<Post[]> {
  return posts;
}

export async function findPost(slug: string): Promise<Post | undefined> {
  return posts.find((post) => post.slug === slug);
}
