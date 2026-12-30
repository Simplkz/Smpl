// The Klick logo (TAP-188): a lime tile with a K, the word and a period; the same drawing as in apps/rfq-web/index.html and apps/landing.
// The app icons (public/icons) carry the tile alone.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 0 31 31" aria-hidden="true" focusable="false"><rect width="31" height="31" rx="7" fill="#dff532"/><rect x="8" y="6" width="5" height="19" rx="1.5" fill="#12302d"/><path transform="rotate(-45 18.5 13.5)" d="M14 8h10v4h-7v7h-4V9a1 1 0 0 1 1-1Z" fill="#12302d"/></svg>
      <span className="logo-word" aria-hidden="true">klick<i>.</i></span>
    </a>
  );
}
