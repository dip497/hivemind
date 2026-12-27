// What every page of the site needs to know: its own address, the repository, the install commands.
const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** A path on this site, whatever folder it is served from. */
export const link = (path: string) => `${base}/${path}`;
/** The same path as a full address, for canonical links, feeds and structured data. */
export const address = (path: string) => new URL(link(path), import.meta.env.SITE).href;
/** A file to download: the server sends /download/<key> on to the current release (downloads.mjs). */
export const download = (key: string) => link(`download/${key}`);

export const repo = 'https://github.com/dip497/hivemind';
export const install = 'bash <(curl -fsSL https://hivemind.griiken.com/install.sh)';
export const installPs = 'irm https://hivemind.griiken.com/install.ps1 | iex';
export const cardAlt = 'Hivemind: every coding agent on one canvas you can share';

/** A question and its answer. Answers are HTML; structured data gets their text. */
export interface Question { q: string; a: string }

/** An answer's text, without tags. */
export const text = (html: string) => html.replace(/<[^>]*>|[<>]/g, '');

/** "2026-12-27" → "27 December 2026", the same on every machine that builds the site. */
export const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const organization = () => ({ '@type': 'Organization', '@id': `${address('')}#organization`, name: 'Hivemind', url: address('') });

export const faqData = (page: string, questions: Question[]) => ({
  '@type': 'FAQPage',
  '@id': `${page}#faq`,
  mainEntity: questions.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: text(a) } })),
});

/** The way to a page from the home page: [name, path] for each step, then the page's own [name, address]. */
export const crumbData = (steps: [string, string][], [name, item]: [string, string]) => ({
  '@type': 'BreadcrumbList',
  itemListElement: [
    ...[['Hivemind', ''], ...steps].map(([step, path]) => ({ name: step, item: address(path) })),
    { name, item },
  ].map((step, i) => ({ '@type': 'ListItem', position: i + 1, ...step })),
});

export const pageData = (type: string, page: string, { headline, description, published, updated }: {
  headline: string; description: string; published: string; updated: string;
}) => ({
  '@type': type,
  '@id': `${page}#${type === 'WebPage' ? 'page' : 'article'}`,
  ...(type === 'WebPage' ? { name: headline } : { headline }),
  description,
  url: page,
  inLanguage: 'en',
  datePublished: published,
  dateModified: updated,
  image: address('shots/og.jpg'),
  ...(type === 'WebPage' ? {} : { author: organization() }),
  publisher: organization(),
  about: { '@id': `${address('')}#software` },
});

/** Structured data as a script's text: "<" is escaped so no value can close the script. */
export const jsonLd = (graph: object[]) =>
  JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
