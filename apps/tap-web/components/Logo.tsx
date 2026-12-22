// Offerme logo. The mark: an "O" left open at the top right, with a dot flying out of the gap - a new offer arriving.
// Design v7 (TAP-047): a round-cornered tile in the signal colour with a deep blue glyph, as in the working interface;
// the header and the footer are deep blue, so the word is always light.
// The same drawing is in public/icons/logo.svg and scripts/make-icons.ps1 (app icons).

export function LogoGlyph() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <path d="M26.93 18.75A9.5 9.5 0 1 1 21.25 13.07" fill="none" stroke="currentColor" strokeWidth="4.8" strokeLinecap="round" />
      <circle cx="28.6" cy="11.4" r="3.6" fill="currentColor" />
    </svg>
  );
}

export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href}>
      <span className="logo-mark"><LogoGlyph /></span>
      <span className="logo-word">Offer<span className="logo-me">me</span></span>
    </a>
  );
}
