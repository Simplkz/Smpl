// The Klick wordmark (TAP-093): letters drawn for this project, cut along one line, the lower half moved a little; a lime dot.
// The same drawing is in apps/rfq-web/index.html, apps/landing and docs/brand; the app icons (public/icons,
// scripts/make-icons.ps1) carry its first letter, a word does not fit into a browser tab.
export function Logo({ href }: { href: string }) {
  return (
    <a className="logo" href={href} aria-label="Klick">
      <svg className="logo-img" viewBox="0 0 122 32" preserveAspectRatio="xMinYMid slice" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="7.5" fill="#dff532"/><path fill="#12302d" d="M7.5 7.6A1.6 1.6 0 0 1 9.1 6h2.3A1.6 1.6 0 0 1 13 7.6v16.8a1.6 1.6 0 0 1-1.6 1.6H9.1a1.6 1.6 0 0 1-1.6-1.6ZM14 16l8-8.6 3.7 3.4L20.8 16l4.9 5.2-3.7 3.4Z"/><path fill="currentColor" d="M41 4h5.7v12.6L51.3 11h6.8l-6.6 7.5L58.6 27h-7l-4.9-6.2V27H41ZM61 4h5.7v23H61ZM69.8 11h5.7v16h-5.7ZM69.8 4h5.7v4.8h-5.7ZM92.8 13.7A8.4 8.4 0 1 0 92.8 24.3L88.8 21A3.2 3.2 0 1 1 88.8 17ZM96.6 4h5.7v12.6l4.6-5.6h6.8l-6.6 7.5 7.1 8.5h-7l-4.9-6.2V27h-5.7Z"/><circle fill="#dff532" cx="118.6" cy="24" r="3"/></svg>
    </a>
  );
}
