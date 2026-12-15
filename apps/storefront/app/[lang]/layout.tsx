import '../globals.css';
import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Header } from '@/components/header';
import { api, type Category } from '@/lib/api';
import { dictionary, isLocale, locales, type Locale } from '@/lib/i18n';
import { siteUrl } from '@/lib/site';

// Only /ru and /kk belong to the storefront; any other first segment (/cart, /orders, ...)
// is not matched here and falls through to the existing interface.
export const dynamicParams = false;
export function generateStaticParams() {
  return locales.map((lang) => ({ lang }));
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#f4f4ed' };

export async function generateMetadata({ params }: LayoutProps<'/[lang]'>): Promise<Metadata> {
  const { lang } = await params;
  const t = dictionary(isLocale(lang) ? lang : 'ru');
  return { metadataBase: new URL(siteUrl), title: { default: `Smpl — ${t.tagline}`, template: '%s · Smpl' } };
}

async function loadCategories(): Promise<Category[]> {
  try {
    return await api.categories();
  } catch {
    return [];
  }
}

export default async function RootLayout({ children, params }: LayoutProps<'/[lang]'>) {
  await connection();
  const { lang } = await params;
  // proxy.ts never routes other first segments here; this guards direct access to the Next server.
  if (!isLocale(lang)) notFound();
  const locale: Locale = lang;
  const t = dictionary(locale);
  return (
    <html lang={t.htmlLang}>
      <body>
        <a className="skip-link" href="#content">{t.skipLink}</a>
        <Header locale={locale} categories={await loadCategories()} />
        <main id="content" className="shell">{children}</main>
        <footer className="site-footer">
          <div className="shell"><span>{t.footer}</span></div>
        </footer>
      </body>
    </html>
  );
}
