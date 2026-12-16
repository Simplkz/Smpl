'use client';

import { useId, useState } from 'react';
import type { Lang } from '@/lib/data.ts';
import { findRequest } from '@/lib/data.ts';
import { formatDate, href, translator, type Key } from '@/lib/i18n.ts';
import { eventsFor, kindIcon, kindKey, noticeLink, noticesFor, pushLine, type Role } from '@/lib/notifications.ts';
import { Icon } from '@/components/Icons.tsx';

// The notification feed and its settings. Everything lives in this page's memory:
// nothing is stored in the browser and nothing is sent (the mock-up has no server).
export function NotificationFeed({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang);
  const all = noticesFor(role);
  const [readIds, setReadIds] = useState<string[]>(all.filter((n) => n.read).map((n) => n.id));
  const [onlyUnread, setOnlyUnread] = useState(false);
  const unread = all.filter((n) => !readIds.includes(n.id));
  const shown = onlyUnread ? unread : all;

  return (
    <section className="card" aria-labelledby="ntf-feed">
      <div className="ntf-head">
        <h2 id="ntf-feed">{t('ntfTitle')} <span className="badge badge-brand">{unread.length}</span></h2>
        <div className="seg" role="group" aria-label={t('ntfTitle')}>
          <button type="button" aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>{t('ntfAll')}</button>
          <button type="button" aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>{t('ntfUnread')}</button>
        </div>
      </div>
      {shown.length === 0 ? <p className="muted">{t('ntfEmpty')}</p> : (
        <ul className="ntf-list" aria-live="polite">
          {shown.map((notice) => {
            const request = findRequest(notice.requestId);
            const isNew = !readIds.includes(notice.id);
            return (
              <li key={notice.id} className={isNew ? 'is-new' : undefined}>
                <span className={`ntf-icon ntf-${notice.kind}`}><Icon name={kindIcon[notice.kind]} /></span>
                <div className="ntf-body">
                  <div className="row">
                    <b>{t(kindKey(notice.kind))}</b>
                    {isNew && <span className="badge badge-ok">{t('ntfNew')}</span>}
                  </div>
                  <span className="muted small">{request?.publicNo} · {formatDate(lang, notice.at, true)}</span>
                  <span className="ntf-title">{request?.title[lang]}</span>
                  <a className="ntf-link" href={href(lang, noticeLink(notice))}
                    onClick={() => setReadIds((ids) => [...ids, notice.id])}>{t('ntfOpen')} <Icon name="arrow" /></a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="actions">
        <button type="button" className="btn btn-ghost btn-sm" disabled={unread.length === 0}
          onClick={() => setReadIds(all.map((n) => n.id))}><Icon name="check" />{t('ntfMarkAll')}</button>
      </div>
    </section>
  );
}

type Channel = 'site' | 'push' | 'email' | 'telegram' | 'whatsapp';
const channels: Array<{ code: Channel; icon: 'bell' | 'phone' | 'file' | 'share' | 'menu'; later?: boolean; fixed?: boolean }> = [
  { code: 'site', icon: 'bell', fixed: true },
  { code: 'push', icon: 'phone' },
  { code: 'email', icon: 'file' },
  { code: 'telegram', icon: 'share', later: true },
  { code: 'whatsapp', icon: 'share', later: true },
];

export function NotificationSettings({ lang, role }: { lang: Lang; role: Role }) {
  const t = translator(lang);
  const id = useId();
  const [on, setOn] = useState<Record<string, boolean>>({ site: true, push: true, email: false, quiet: true,
    ...Object.fromEntries(eventsFor[role].map((kind) => [kind, true])) });
  const flip = (key: string) => setOn((state) => ({ ...state, [key]: !state[key] }));
  const sample = noticesFor(role)[0];
  const preview = pushLine(lang, sample, t);
  const [tryState, setTryState] = useState<'' | 'shown' | 'denied' | 'unsupported'>('');

  // A local example: the service worker shows it on this device. No push server, nothing leaves the device.
  async function showExample() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) { setTryState('unsupported'); return; }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission !== 'granted') { setTryState('denied'); return; }
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) { setTryState('unsupported'); return; }
    await registration.showNotification(preview.title, {
      body: preview.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'tap-example',
      data: { url: href(lang, noticeLink(sample)) },
    });
    setTryState('shown');
  }

  const tryText: Record<typeof tryState, Key | null> = { '': null, shown: 'ntfTryShown', denied: 'ntfTryDenied', unsupported: 'ntfTryUnsupported' };

  return (
    <section className="card" aria-labelledby={`${id}-set`}>
      <h2 id={`${id}-set`}>{t('ntfSettings')}</h2>
      <p className="small muted">{t('ntfNotSaved')}</p>

      <h3 className="group-title">{t('ntfChannels')}</h3>
      <ul className="ntf-channels">
        {channels.map((channel) => (
          <li key={channel.code} className={channel.later ? 'is-later' : undefined}>
            <span className="ntf-icon"><Icon name={channel.icon} /></span>
            <span className="ntf-body">
              <b>{t(`ch_${channel.code}` as Key)}</b>
              <span className="muted small">{t(`ch_${channel.code}Hint` as Key)}</span>
            </span>
            {channel.later ? <span className="badge badge-muted">{t('ntfLater')}</span> : (
              <button type="button" role="switch" className="switch" aria-checked={on[channel.code]} disabled={channel.fixed}
                aria-label={t(`ch_${channel.code}` as Key)} onClick={() => flip(channel.code)}><span /></button>
            )}
          </li>
        ))}
      </ul>

      <h3 className="group-title">{t('ntfEvents')}</h3>
      <ul className="ntf-channels">
        {eventsFor[role].map((kind) => (
          <li key={kind}>
            <span className={`ntf-icon ntf-${kind}`}><Icon name={kindIcon[kind]} /></span>
            <span className="ntf-body"><b>{t(kindKey(kind))}</b></span>
            <button type="button" role="switch" className="switch" aria-checked={on[kind]} aria-label={t(kindKey(kind))} onClick={() => flip(kind)}><span /></button>
          </li>
        ))}
        <li>
          <span className="ntf-icon"><Icon name="moon" /></span>
          <span className="ntf-body"><b>{t('ntfQuiet')}</b></span>
          <button type="button" role="switch" className="switch" aria-checked={on.quiet} aria-label={t('ntfQuiet')} onClick={() => flip('quiet')}><span /></button>
        </li>
      </ul>

      <h3 className="group-title">{t('ntfPrivacyTitle')}</h3>
      <p className="small">{t('ntfPrivacy')}</p>
      <figure className="push-demo" aria-label={t('ntfPreview')}>
        <div className="push-card">
          <span className="push-app" aria-hidden="true">T</span>
          <span className="push-text">
            <span className="push-top"><b>TAP B2B</b><span>{t('ntfNow')}</span></span>
            <b>{preview.title}</b>
            <span>{preview.body}</span>
          </span>
        </div>
        <figcaption className="small muted">{t('ntfPreview')}</figcaption>
      </figure>
      <div className="actions">
        <button type="button" className="btn btn-secondary" onClick={showExample}><Icon name="bell" />{t('ntfTry')}</button>
      </div>
      <p className="small muted">{t('ntfTryHint')}</p>
      <p aria-live="polite" className={tryState === 'shown' ? 'notice notice-ok' : tryState ? 'notice notice-info' : 'sr-only'}>
        {tryText[tryState] ? t(tryText[tryState] as Key) : ''}
      </p>
    </section>
  );
}
