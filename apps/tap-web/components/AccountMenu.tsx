'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Lang } from '@/lib/data.ts';
import { createHref, href, translator } from '@/lib/i18n.ts';
import { Icon } from '@/components/Icons.tsx';
import { noticesFor } from '@/lib/notifications.ts';
import { useReadIds } from '@/lib/read-state.ts';

// Avatar letter: "buyer" in each language for the demo buyer, "Alfa" for the demo supplier.
const initials = { buyer: { ru: 'П', kk: 'С', en: 'B' }, supplier: { ru: 'А', kk: 'А', en: 'A' } } as const;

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

// One drop-down in the header (TAP-037): sign-in and sign-up for a guest; for a signed-in company everything about the
// cabinet (TAP-046): which one is open, notifications, settings, the switch to the other cabinet and sign-out.
// The button shows the open cabinet and the unread count, which follows the feed on the same page. The language sits beside it (LangSwitch, TAP-040); there is one light theme.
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
  const read = useReadIds(role ?? 'buyer');
  const unread = role ? noticesFor(role).filter((n) => !read.includes(n.id)).length : 0;

  return (
    <div className="acc" ref={box}
      onBlur={(event) => { if (!box.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
      <button type="button" id={`${id}-button`} className={'acc-toggle' + (role ? ' is-user' : '')} aria-expanded={open}
        aria-controls={`${id}-panel`} aria-label={role ? undefined : `${t('loginNav')}, ${t('accMenu')}`} onClick={() => setOpen((value) => !value)}>
        {role
          ? <>
              <span className="acc-avatar" aria-hidden="true">{initials[role][lang]}</span><span className="acc-label" aria-hidden="true">{cabinetName}</span>
              <span className="sr-only">{`${cabinetName}, ${t('accMenu')}. ${t('ntfBell', { n: unread })}`}</span>{unread > 0 && <span className="acc-count" aria-hidden="true">{unread}</span>}
            </>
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
            <li>
              <a href={href(lang, `${role}/notifications`)}>
                <Icon name="bell" /><span aria-hidden="true">{t('ntfTitle')}</span><span className="sr-only">{t('ntfBell', { n: unread })}</span>
                {unread > 0 && <span className="acc-item-count" aria-hidden="true">{unread}</span>}
              </a>
            </li>
            <li><a href={href(lang, `${role}/settings`)}><Icon name="cog" />{t('settingsNav')}</a></li>
            <li><a href={href(lang, role === 'buyer' ? 'supplier' : 'buyer')}><Icon name="swap" />{t('switchCabinet')}</a></li>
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