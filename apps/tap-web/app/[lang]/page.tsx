import type { Lang } from '@/lib/data.ts';
import { requests } from '@/lib/data.ts';
import { frontPage, frontText } from '@/lib/front.ts';
import { findCatalogItem } from '@/lib/catalog.ts';
import { formatDate, href } from '@/lib/i18n.ts';
import { Front } from '@/components/Front.tsx';

const esc = (x: string) => x.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

// The front page is the site's own (TAP-188). The three requests come from the invented data of the mock-ups; a guest sees
// the category, the city and the number of items, never the title, the buyer or a contact.
export default async function Home({ params }: { params: Promise<{ lang: Lang }> }) {
  const { lang } = await params;
  const t = frontText[lang];
  const cards = requests.filter((x) => x.status === 'open').slice(0, 3).map((r) => {
    const day = esc(formatDate(lang, r.offersDueAt));
    return '<article class="feature"><div class="now-top"><span class="badge badge-ok">' + t['now.open'] + '</span><small>' + (lang === 'kk' ? day + ' ' + t['now.until'] : t['now.until'] + ' ' + day)
      + '</small></div><h3>' + esc(findCatalogItem(r.category)?.item.name[lang] ?? '') + '</h3><p>' + esc(r.city[lang]) + ' · ' + t['now.items'] + ': ' + r.items.length + ' · ' + r.publicNo
      + '</p><a class="btn btn-secondary btn-sm" href="' + href(lang, 'supplier') + '">' + t['now.go'] + '<span class="sr-only">: ' + r.publicNo + '</span></a></article>';
  });
  return <Front lang={lang} html={frontPage[lang].replace(/(<div class="grid3" data-now-list>)(<\/div>)/, (_, a, b) => a + cards.join('') + b)} />;
}
