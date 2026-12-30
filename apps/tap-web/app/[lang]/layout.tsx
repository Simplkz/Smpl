import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '../globals.css';
import '../site.css';
import { categories, langs } from '@/lib/data.ts';
import { categoryPages, guides } from '@/lib/content.ts';
import { frontText } from '@/lib/front.ts';
import { isLang, translator, href } from '@/lib/i18n.ts';
import { GuestTabs, LangSwitch, Nav } from '@/components/Nav.tsx';
import { HeaderSearch } from '@/components/HeaderSearch.tsx';
import { AccountMenu, CreateLink, HeaderCta } from '@/components/AccountMenu.tsx';
import { CabinetHead } from '@/components/CabinetSide.tsx';
import { RemoveOldApp } from '@/components/Pwa.tsx';
import { Icon } from '@/components/Icons.tsx';
import { Logo } from '@/components/Logo.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: { params: Promise<{ lang: string }> }): Promise<Metadata> {
  const { lang } = await params;
  return {
    title: lang === 'en' ? 'Klick - mock-up' : 'Klick - макет',
    robots: { index: false, follow: false },
    icons: { icon: [{ url: '/icons/logo.svg', type: 'image/svg+xml' }, { url: '/icons/favicon-32.png', sizes: '32x32', type: 'image/png' }], apple: '/icons/apple-touch-icon.png' },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // One light theme (TAP-040).
  themeColor: '#12302d',
  colorScheme: 'light',
};

// Static export cannot send headers, so the page carries its policy itself. Next.js needs inline
// scripts and styles; nothing may be loaded from or sent to another origin, and forms post nowhere.
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; form-action 'none'; base-uri 'self'; object-src 'none'";

export default async function Layout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  const { lang: raw } = await params;
  const lang = isLang(raw) ? raw : 'ru';
  const t = translator(lang);
  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        {process.env.NODE_ENV === 'production' && <meta httpEquiv="Content-Security-Policy" content={csp} />}
        <meta name="referrer" content="no-referrer" />
      </head>
      <body>
        <a className="skip" href="#main">{t('skip')}</a>
        <div className="demo-banner" role="note">{t('demoBanner')}</div>
        <header className="site-header">
          <div className="wrap header-row">
            <Logo href={href(lang)} />
            <Nav lang={lang} labels={{ buyer: frontText[lang]['nav.buyer'], supplier: frontText[lang]['nav.supplier'], market: frontText[lang]['nav.market'], prices: frontText[lang]['nav.prices'], guides: frontText[lang]['nav.guides'], open: t('menuOpen'), close: t('menuClose') }} />
            <CabinetHead lang={lang} />
            <div className="header-tools">
              <HeaderCta lang={lang} />
              <LangSwitch lang={lang} label={t('langLabel')} />
              <AccountMenu lang={lang} />
            </div>
          </div>
          <HeaderSearch lang={lang} labels={{ catalog: t('navCatalog'), find: t('accFind'), go: t('accFindGo'), hint: t('accFindHint') }} />
        </header>
        <main id="main" className="wrap" tabIndex={-1}>{children}</main>
        <GuestTabs lang={lang} labels={{ name: t('cabMenu'), home: t('tabMain'), catalog: t('navCatalog'), prices: t('navPrices'), login: t('loginNav') }} />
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
                  <li><CreateLink lang={lang} label={t('ctaBuyer')} /></li>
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
                  <li><a href={href(lang, 'guides') + '#faq'}>{t('faqTitle')}</a></li>
                  <li><a href={href(lang, 'guides')}>{t('navGuides')}</a></li>
                  <li><a href={href(lang, 'pricing')}>{t('navPrices')}</a></li>
                  {categoryPages.map((page) => (
                    <li key={page.code}><a href={href(lang, `categories/${page.code}`)}>{categories.find((c) => c.code === page.code)?.name[lang]}</a></li>
                  ))}
                </ul>
              </div>
            </nav>
            </div>
            <div className="footer-bottom">
              <div>
                <p>{t('footer')}</p>
                <p className="footer-terms">{t('footerTerms')}</p>
                <p>© 2026, Simpl Labs. {t('footContact')} <a href="mailto:simplkz@yahoo.com">simplkz@yahoo.com</a></p>
              </div>
              <p className="footer-region"><Icon name="pin" />{t('regionOnly')}</p>
              <p className="help">
                <button type="button" className="btn btn-ghost btn-sm" disabled aria-describedby="help-note">{t('help')}</button>
                <span id="help-note" className="small">{t('helpNote')}</span>
              </p>
            </div>
          </div>
        </footer>
        <RemoveOldApp />
      </body>
    </html>
  );
}
