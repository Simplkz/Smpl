// The Klick logo (TAP-074): a tear-off slip with two notches, like an offer of a supplier; the stem of the K is its tear line.
// The same drawing is in apps/rfq-web/index.html, apps/landing and docs/brand; the app icons (public/icons,
// scripts/make-icons.ps1) carry the mark alone.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 0 144 40" aria-hidden="true" focusable="false">
        <path fill="#0b6a5b" d="M9 0h1a3.6 3.6 0 0 0 7.2 0H31a9 9 0 0 1 9 9v22a9 9 0 0 1-9 9H17.2a3.6 3.6 0 0 0-7.2 0H9a9 9 0 0 1-9-9V9a9 9 0 0 1 9-9Z"/>
        <path d="M13.6 11.8v16.4" fill="none" stroke="#ffffff" strokeWidth="5" strokeLinecap="round"/>
        <path d="M28.4 11.8 21 20l7.4 8.2" fill="none" stroke="#ff7d5e" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/>
        <path fill="currentColor" d="M52 6h6v11.4L67.7 6h7.5L63.8 19.3 75.9 34h-7.6L58 21.2V34h-6ZM79 6h6v28h-6ZM90 14h6v20h-6ZM122 6h6v16.2l7.6-8.2h7.4l-9 9.6L143.6 34h-7.2l-6.5-7.9L128 28v6h-6Z"/>
        <circle cx="93" cy="8.1" r="3.7" fill="#ff7d5e"/>
        <path d="M115.7 18.8a7.3 7.3 0 1 0 0 10.4" fill="none" stroke="currentColor" strokeWidth="6"/>
      </svg>
    </a>
  );
}
