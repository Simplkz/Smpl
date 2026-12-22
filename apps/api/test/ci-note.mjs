/** In GitHub Actions the name of a failed check becomes a public note of the run, readable without signing in. Synthetic data only. */
export function noteFailure(name, error) {
  if (!process.env.GITHUB_ACTIONS) return;
  const clean = (text) => String(text).replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A').replaceAll('::', ': :').slice(0, 1500);
  console.log(`::error::${clean(name)}: ${clean(error?.stack ?? error)}`);
}
