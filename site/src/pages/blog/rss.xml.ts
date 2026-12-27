// The blog as a feed, from the same list as the blog page.
import { posts } from '../../data/posts';
import { address } from '../../lib/site';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function GET() {
  const items = posts.map((p) => {
    const url = address(`blog/${p.slug}/`);
    return `    <item>
      <title>${escape(p.headline)}</title>
      <link>${url}</link>
      <guid>${url}</guid>
      <pubDate>${new Date(`${p.published}T00:00:00Z`).toUTCString()}</pubDate>
      <description>${escape(p.description)}</description>
    </item>`;
  });
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Hivemind blog</title>
    <link>${address('blog/')}</link>
    <atom:link href="${address('blog/rss.xml')}" rel="self" type="application/rss+xml" />
    <description>Engineering notes on running coding agents side by side.</description>
    <language>en</language>
${items.join('\n')}
  </channel>
</rss>
`, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } });
}
