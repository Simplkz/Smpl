'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { langs, type Lang } from '@/lib/data.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';
import { Icon, type IconName } from '@/components/Icons.tsx';
import { initials } from '@/components/CabinetBar.tsx';
import { useThemeChoice, type ThemeChoice } from '@/components/Theme.tsx';

// The mock-up has no session: the cabinet pages stand for "signed in", every other page for "signed out".
export function useCabinet(): 'buyer' | 'supplier' | null {
  const section = (usePathname() ?? '').split('/')[2] ?? '';
  return section === 'buyer' || section === 'supplier' ? section : null;
}

// "Create a request" in the header only for a signed-in company (TAP-037).
export function HeaderCta({ lang, label }: { lang: Lang; label: string }) {
  if (!useCabinet()) return null;
  return <a className="btn btn-primary btn-sm header-cta" href={href(lang, 'buyer/new')}>{label}</a>;
}

// The footer link: straight to the form in a cabinet, through sign-in for a guest.
export function CreateLink({ lang, label }: { lang: Lang; label: string }) {
  return <a href={useCabinet() ? href(lang, 'buyer/new') : createHref(lang)}>{label}</a>;
}

const langNames: Record<Lang, [string, string]> = { ru: ['RU', 'Русский'], kk: ['KZ', 'Қазақша'], en: ['EN', 'English'] };

// One drop-down in the header (TAP-037): sign-in and sign-up for a guest; the cabinet, a new request, settings
// and sign-out for a signed-in company; the language and the theme for everyone. Escape, a click outside or
// moving focus out of it closes the panel.
export function AccountMenu({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const role = useCabinet();
  const path = usePathname() ?? `/${lang}/`;
  const inLang = (to: Lang) => path.replace(/^\/(ru|kk|en)(?=\/|$)/, '/' + to);
  const [theme, pickTheme] = useThemeChoice();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        document.getElementById(`${id}-button`)?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [open, id]);

  const themes: ReadonlyArray<readonly [ThemeChoice, string, IconName]> = [
    ['light', t('themeLight'), 'sun'], ['dark', t('themeDarkName'), 'moon'], ['system', t('accThemeAuto'), 'monitor'],
  ];
  const cabinetName = role === 'buyer' ? t('cabBuyer') : t('cabSupplier');

  return (
    <div className="acc" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className={'acc-toggle' + (role ? ' is-user' : '')} aria-expanded={open}
        aria-controls={`${id}-panel`} aria-label={t('accMenu')} onClick={() => setOpen((value) => !value)}>
        {role
          ? <span className="acc-avatar" aria-hidden="true">{initials[role][lang]}</span>
          : <><Icon name="user" /><span className="acc-label">{t('loginNav')}</span></>}
        <Icon name="chevron" className="icon acc-chevron" />
      </button>
      <div id={`${id}-panel`} className="acc-panel" role="region" aria-label={t('accMenu')} hidden={!open}>
        {role ? (
          <div className="acc-top acc-who">
            <span className="acc-avatar acc-avatar-lg" aria-hidden="true">{initials[role][lang]}</span>
            <span className="acc-who-text"><b>{cabinetName}</b><span>{role === 'buyer' ? t('buyerCompany') : t('supplierCompany')}</span></span>
          </div>
        ) : (
          <div className="acc-top">
            {/* "Find a purchase" (TAP-037): the words open the request feed; forms post nowhere, so the page moves itself. */}
            <form className="acc-find" role="search" aria-label={t('accFind')} onSubmit={(event) => {
              event.preventDefault();
              const words = String(new FormData(event.currentTarget).get('q') ?? '').trim().slice(0, 100);
              window.location.assign(href(lang, 'supplier') + (words ? '?q=' + encodeURIComponent(words) : ''));
            }}>
              <label htmlFor={`${id}-find`} className="acc-find-label">{t('accFind')}</label>
              <span className="acc-find-row">
                <input id={`${id}-find`} type="search" name="q" maxLength={100} autoComplete="off" placeholder={t('accFindHint')} />
                <button type="submit" className="btn btn-primary btn-sm" aria-label={t('accFindGo')} title={t('accFindGo')}><Icon name="search" /></button>
              </span>
            </form>
            <p className="acc-title">{t('accGuestTitle')}</p>
            <p className="acc-sub">{t('accSignupHint')}</p>
            <div className="acc-auth">
              <a className="btn btn-primary btn-sm" href={href(lang, 'login')}>{t('loginNav')}</a>
              <a className="btn btn-secondary btn-sm" href={href(lang, 'login') + '#no-account'}>{t('accSignup')}</a>
            </div>
          </div>
        )}
        {role && (
          <ul className="acc-list">
            <li><a href={href(lang, 'buyer/new')}><Icon name="plus" />{t('ctaBuyer')}</a></li>
            <li><a href={href(lang, role)}><Icon name="home" />{t('accCabinet')}</a></li>
            <li><a href={href(lang, `${role}/settings`)}><Icon name="cog" />{t('settingsNav')}</a></li>
          </ul>
        )}
        <div className="acc-list">
          <div className="acc-row">
            <span className="acc-row-label" id={`${id}-lang`}><Icon name="globe" />{t('langLabel')}</span>
            <ul className="acc-seg" aria-labelledby={`${id}-lang`}>
              {langs.map((code) => (
                <li key={code}>
                  <a href={inLang(code)} hrefLang={code} lang={code} aria-current={code === lang ? 'true' : undefined} title={langNames[code][1]}>
                    {langNames[code][0]}
                  </a>
                </li>
              ))}
            </ul>
          </div>
          <div className="acc-row">
            <span className="acc-row-label" id={`${id}-theme`}><Icon name={theme === 'dark' ? 'moon' : 'sun'} />{t('accTheme')}</span>
            <ul className="acc-seg" aria-labelledby={`${id}-theme`}>
              {themes.map(([value, label, icon]) => (
                <li key={value}>
                  <button type="button" aria-pressed={theme === value} aria-label={label} title={label} onClick={() => pickTheme(value)}><Icon name={icon} /></button>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {role && (
          <ul className="acc-list">
            <li><a href={href(lang, 'login') + '?role=' + role}><Icon name="back" />{t('logout')}</a></li>
          </ul>
        )}
      </div>
    </div>
  );
}