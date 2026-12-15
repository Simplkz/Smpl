import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '../globals.css';
import { langs } from '@/lib/data.ts';
import { isLang, translator, href } from '@/lib/i18n.ts';
import { Nav, LangSwitch } from '@/components/Nav.tsx';

export const dynamicParams = false;
export function generateStaticParams() {
  return langs.map((lang) => ({ lang }));
}

export const metadata: Metadata = {
  title: 'TAP B2B — макет',
  robots: { index: false, follow: false },
};

// Static export cannot send headers, so the page carries its policy itself. Next.js needs inline
// scripts and styles; nothing may be loaded from or sent to another origin, and forms post nowhere.
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'self'; object-src 'none'";

export default async function Layout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  const { lang: raw } = await params;
  const lang = isLang(raw) ? raw : 'ru';
  const t = translator(lang);
  return (
    <html lang={lang}>
      <head>
        {process.env.NODE_ENV === 'production' && <meta httpEquiv="Content-Security-Policy" content={csp} />}
        <meta name="referrer" content="no-referrer" />
      </head>
      <body>
        <a className="skip" href="#main">{t('skip')}</a>
        <div className="demo-banner" role="note">{t('demoBanner')}</div>
        <header className="site-header">
          <div className="wrap header-row">
            <a className="logo" href={href(lang)}>TAP <span>B2B</span></a>
            <Nav lang={lang} labels={{ home: t('navHome'), buyer: t('navBuyer'), supplier: t('navSupplier') }} />
            <LangSwitch lang={lang} label={t('langLabel')} />
          </div>
        </header>
        <main id="main" className="wrap" tabIndex={-1}>{children}</main>
        <footer className="site-footer">
          <div className="wrap">
            <p>{t('footer')}</p>
            <p>
              <button type="button" className="btn btn-ghost" disabled aria-describedby="help-note">{t('help')}</button>{' '}
              <span id="help-note" className="small">{t('helpNote')}</span>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
