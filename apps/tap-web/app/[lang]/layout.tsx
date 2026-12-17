import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '../globals.css';
import { categories, langs } from '@/lib/data.ts';
import { categoryPages, guides } from '@/lib/content.ts';
import { isLang, translator, href } from '@/lib/i18n.ts';
import { HeaderLogin, Nav, LangSwitch } from '@/components/Nav.tsx';
import { InstallButton, PwaRegister } from '@/components/Pwa.tsx';
import { ThemeToggle, themeInitScript } from '@/components/Theme.tsx';
import { Logo } from '@/components/Logo.tsx';
import { CityPicker } from '@/components/CityPicker.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  return {
    title: lang === 'en' ? 'Offerme — mock-up' : 'Offerme — макет',
    robots: { index: false, follow: false },
    // Installable app (PWA): manifest, icons and the iPhone home-screen settings.
    manifest: '/manifest.webmanifest',
    icons: { icon: [{ url: '/icons/logo.svg', type: 'image/svg+xml' }, { url: '/icons/favicon-32.png', sizes: '32x32', type: 'image/png' }], apple: '/icons/apple-touch-icon.png' },
    appleWebApp: { capable: true, title: 'Offerme', statusBarStyle: 'black-translucent' },
  };
}

// In the installed app the page reaches under the iPhone notch and home bar; globals.css pads content clear of them.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // Dark theme by default; the theme button switches to light (components/Theme.tsx updates this colour).
  themeColor: '#060a14',
  colorScheme: 'light dark',
};

// Static export cannot send headers, so the page carries its policy itself. Next.js needs inline
// scripts and styles; nothing may be loaded from or sent to another origin, and forms post nowhere.
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'none'; base-uri 'self'; object-src 'none'";

export default async function Layout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  const { lang: raw } = await params;
  const lang = isLang(raw) ? raw : 'ru';
  const t = translator(lang);
  return (
    <html lang={lang} data-theme="dark" suppressHydrationWarning>
      <head>
        {process.env.NODE_ENV === 'production' && <meta httpEquiv="Content-Security-Policy" content={csp} />}
        <meta name="referrer" content="no-referrer" />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <a className="skip" href="#main">{t('skip')}</a>
        <div className="demo-banner" role="note">{t('demoBanner')}</div>
        <header className="site-header">
          <div className="wrap header-row">
            <Logo href={href(lang)} />
            <Nav lang={lang} labels={{ home: t('navHome'), catalog: t('navCatalog'), buyer: t('navBuyer'), supplier: t('navSupplier'), guides: t('navGuides'), open: t('menuOpen'), close: t('menuClose'), login: t('loginNav') }} />
            <CityPicker lang={lang} />
            <div className="header-tools">
              <ThemeToggle label={t('themeDark')} />
              <LangSwitch lang={lang} label={t('langLabel')} />
              <HeaderLogin lang={lang} label={t('loginNav')} />
              <a className="btn btn-primary btn-sm header-cta" href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a>
            </div>
          </div>
        </header>
        <main id="main" className="wrap" tabIndex={-1}>{children}</main>
        <footer className="site-footer">
          <div className="wrap">
            <div className="footer-top">
            <div className="footer-brand">
              <Logo href={href(lang)} />
              <p>{t('footTagline')}</p>
            </div>
            <nav className="footer-cols" aria-label={t('footPlatform')}>
              <div>
                <h2>{t('footBuyers')}</h2>
                <ul>
                  <li><a href={href(lang, 'buyer/new')}>{t('ctaBuyer')}</a></li>
                  <li><a href={href(lang, 'buyer')}>{t('buyerTitle')}</a></li>
                  {guides.filter((g) => g.audience === 'buyer').map((g) => (
                    <li key={g.slug}><a href={href(lang, `guides/${g.slug}`)}>{g.title[lang]}</a></li>
                  ))}
                </ul>
              </div>
              <div>
                <h2>{t('footSuppliers')}</h2>
                <ul>
                  <li><a href={href(lang, 'supplier')}>{t('supplierTitle')}</a></li>
                  <li><a href={href(lang, 'supplier/offers')}>{t('myOffersTitle')}</a></li>
                  {guides.filter((g) => g.audience === 'supplier').map((g) => (
                    <li key={g.slug}><a href={href(lang, `guides/${g.slug}`)}>{g.title[lang]}</a></li>
                  ))}
                </ul>
              </div>
              <div>
                <h2>{t('footPlatform')}</h2>
                <ul>
                  <li><a href={href(lang, 'catalog')}>{t('catalogTitle')}</a></li>
                  <li><a href={href(lang) + '#faq'}>{t('faqTitle')}</a></li>
                  <li><a href={href(lang, 'guides')}>{t('navGuides')}</a></li>
                  {categoryPages.map((page) => (
                    <li key={page.code}><a href={href(lang, `categories/${page.code}`)}>{categories.find((c) => c.code === page.code)?.name[lang]}</a></li>
                  ))}
                </ul>
              </div>
            </nav>
            </div>
            <div className="footer-bottom">
              <p>{t('footer')}</p>
              <p className="help">
                <button type="button" className="btn btn-ghost btn-sm" disabled aria-describedby="help-note">{t('help')}</button>
                <span id="help-note" className="small">{t('helpNote')}</span>
              </p>
              <p className="install"><InstallButton label={t('installApp')} iosHint={t('installIos')} /></p>
            </div>
          </div>
        </footer>
        <PwaRegister />
      </body>
    </html>
  );
}
