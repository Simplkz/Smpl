// A short device label for the list of sessions and security events ("Chrome, Windows"): the browser family and
// the system only. The full User-Agent string is not kept (it narrows down a person more than needed).
const browsers: Array<[RegExp, string]> = [
  [/YaBrowser\//, 'Yandex Browser'], [/Edg(A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
];
const systems: Array<[RegExp, string]> = [
  [/iPhone|iPad|iPod/, 'iOS'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux'],
];

export function deviceLabel(userAgent: unknown): string | null {
  if (typeof userAgent !== 'string' || userAgent.length === 0) return null;
  const agent = userAgent.slice(0, 512);
  const browser = browsers.find(([pattern]) => pattern.test(agent))?.[1];
  const system = systems.find(([pattern]) => pattern.test(agent))?.[1];
  const label = [browser, system].filter(Boolean).join(', ');
  return label || null;
}
