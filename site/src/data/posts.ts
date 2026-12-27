// The blog's posts, newest first. The list page, each post's own page and the feed read them here.
export interface Post { slug: string; title: string; headline: string; description: string; published: string }

export const posts: Post[] = [
  {
    slug: 'waiting-agents-cpu',
    title: 'Why waiting coding agents used 43% CPU in Electron',
    headline: 'How twelve waiting agents used 43% CPU, and how we cut it to 15%',
    description: 'A pulsing "needs you" mark kept the GPU re-blurring glass tiles while nothing happened. What we measured, and the two changes that fixed it.',
    published: '2026-12-27',
  },
];

export const post = (slug: string): Post => {
  const found = posts.find((p) => p.slug === slug);
  if (!found) throw new Error(`blog: no post called ${slug} in src/data/posts.ts`);
  return found;
};
