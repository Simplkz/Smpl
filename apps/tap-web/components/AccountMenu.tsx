'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';
import { initials } from '@/components/CabinetSide.tsx';

// The mock-up has no session: the cabinet pages stand for "signed in", every other page for "signed out".
export function useCabinet(): 'buyer' | 'supplier' | null {
  const section = (usePathname() ?? '').split('/')[2] ?? '';
  return section === 'buyer' || section === 'supplier' ? section : null;
}

// The main action of the header, only for a signed-in company: a new purchase for a buyer, the requests for a supplier (TAP-182).
export function HeaderCta({ lang }: { lang: Lang }) {
  const role = useCabinet(), t = translator(lang);
  if (!role) return null;
  return role === 'buyer'
    ? <a className="btn btn-primary btn-sm header-cta" href={href(lang, 'buyer/new')}><Icon name="plus" />{t('newRequest')}</a>
    : <a className="btn btn-primary btn-sm header-cta" href={href(lang, 'supplier')}><Icon name="search" />{t('homeFeed')}</a>;
}

// The footer link: straight to the form in a cabinet, through sign-in for a guest.
export function CreateLink({ lang, label }: { lang: Lang; label: string }) {
  return <a href={useCabinet() ? href(lang, 'buyer/new') : createHref(lang)}>{label}</a>;
}

// One drop-down in the header (TAP-037): sign-in and sign-up for a guest; the cabinet, a new request, settings
// and sign-out for a signed-in company. The language sits beside it (LangSwitch, TAP-040); there is one light theme.
// Escape, a click outside or moving focus out of it closes the panel.
export function AccountMenu({ lang }: { lang: Lang }) {
  const t = translator(lang);
  const role = useCabinet();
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

  const cabinetName = role === 'buyer' ? t('cabBuyer') : t('cabSupplier');

  return (
    <div className="acc" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className={'acc-toggle' + (role ? ' is-user' : '')} aria-expanded={open}
        aria-controls={`${id}-panel`} aria-label={role ? t('accMenu') : `${t('loginNav')}, ${t('accMenu')}`} onClick={() => setOpen((value) => !value)}>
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
            {/* The request search moved from here to the header (TAP-039). */}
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
            <li><a href={href(lang, 'buyer/new')}><Icon name="plus" />{t('newRequest')}</a></li>
            <li><a href={href(lang, `${role}/home`)}><Icon name="home" />{t('accCabinet')}</a></li>
            <li><a href={href(lang, `${role}/settings`)}><Icon name="cog" />{t('settingsNav')}</a></li>
          </ul>
        )}
        {role && (
          <ul className="acc-list">
            <li><a href={href(lang, 'login') + '?role=' + role}><Icon name="back" />{t('logout')}</a></li>
          </ul>
        )}
      </div>
    </div>
  );
}