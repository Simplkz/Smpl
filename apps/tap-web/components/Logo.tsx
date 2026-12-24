// The Klick logo (TAP-074): a tear-off slip with two notches, like an offer of a supplier; the stem of the K is its tear line.
// The same drawing is in apps/rfq-web/index.html, apps/landing and docs/brand; the app icons (public/icons,
// scripts/make-icons.ps1) carry the mark alone.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 0 144 40" aria-hidden="true" focusable="false">
        <path fill="#12302d" d="M9 0h1a3.6 3.6 0 0 0 7.2 0H31a9 9 0 0 1 9 9v22a9 9 0 0 1-9 9H17.2a3.6 3.6 0 0 0-7.2 0H9a9 9 0 0 1-9-9V9a9 9 0 0 1 9-9Z"/>
        <path d="M13.6 11.8v16.4" fill="none" stroke="#ff7d5e" strokeWidth="5" strokeLinecap="round"/>
        <path d="M28.4 11.8 21 20l7.4 8.2" fill="none" stroke="#ff7d5e" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M55 9v22M71 9 56.2 21.8M61.6 17.2 72 31M82.5 9v22M93 18v13M114 18.6a6.9 6.9 0 1 0 0 11.3M125 9v22M136.3 17.8 126 26M130.4 22.5l7.1 8.5" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round"/>
        <circle cx="93" cy="8.7" r="3.7" fill="#ff7d5e"/>
      </svg>
    </a>
  );
}
