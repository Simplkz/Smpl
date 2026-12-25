// The Klick wordmark (TAP-093): letters drawn for this project, cut along one line, the lower half moved a little; a lime dot.
// The same drawing is in apps/rfq-web/index.html, apps/landing and docs/brand; the app icons (public/icons,
// scripts/make-icons.ps1) carry its first letter, a word does not fit into a browser tab.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 1 104 36" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M0 2h7.8v21.25h-7.8ZM15.96 12H25.96L18.31 23.25H8.31ZM28.56 2h7.8v21.25h-7.8ZM39.56 13.6h7.8v9.65h-7.8ZM50.38 23.25A12 12 0 0 1 72.13 17.03L65.86 21.5A4.3 4.3 0 0 0 58.13 23.25ZM74.53 2h7.8v21.25h-7.8ZM90.49 12H100.49L92.84 23.25H82.84ZM3 24.75h7.8v11.25h-7.8ZM11.31 24.75H21.31L28.96 36H18.96ZM31.56 24.75h7.8v11.25h-7.8ZM42.56 24.75h7.8v11.25h-7.8ZM53.38 24.75A12 12 0 0 0 75.13 30.97L68.86 26.5A4.3 4.3 0 0 1 61.13 24.75ZM77.53 24.75h7.8v11.25h-7.8ZM85.84 24.75H95.84L103.49 36H93.49Z"/>
        <circle cx="43.46" cy="6.6" r="4.6" fill="#dff532" stroke="currentColor" strokeWidth="1.6"/>
      </svg>
    </a>
  );
}
