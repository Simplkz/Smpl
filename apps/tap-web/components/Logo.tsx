// The Klick logo (TAP-073): a K of two arms - white for price requests, yellow for distributors - and the word.
// The same drawing is in apps/rfq-web/index.html, apps/landing and docs/brand; the app icons (public/icons,
// scripts/make-icons.ps1) carry the mark alone.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 0 144 40" aria-hidden="true" focusable="false">
        <rect width="40" height="40" rx="12" fill="#4668ec" />
        <path d="M13.6 11.4v17.2M20.6 18.6l6.6-6.8" fill="none" stroke="#ffffff" strokeWidth="5.4" strokeLinecap="round" />
        <path d="m20.6 21.4 6.6 6.8" fill="none" stroke="#edc75b" strokeWidth="5.4" strokeLinecap="round" />
        <path fill="currentColor" d="M52 6h6v11.4L67.7 6h7.5L63.8 19.3 75.9 34h-7.6L58 21.2V34h-6ZM79 6h6v28h-6ZM90 14h6v20h-6ZM93 4.4a3.7 3.7 0 1 0 0 7.4 3.7 3.7 0 0 0 0-7.4ZM122 6h6v16.2l7.6-8.2h7.4l-9 9.6L143.6 34h-7.2l-6.5-7.9L128 28v6h-6Z" />
        <path d="M115.7 18.8a7.3 7.3 0 1 0 0 10.4" fill="none" stroke="currentColor" strokeWidth="6" />
      </svg>
    </a>
  );
}
