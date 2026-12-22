// CR-001 / TAP-058: the parts of Proffer beside the free RFQ. Each is off unless switched on, and the server decides:
// a part that is off is not loaded, so its addresses answer 404 as if they had never existed.
const on = (value: string | undefined) => ['on', 'true', '1', 'yes'].includes((value ?? '').trim().toLowerCase());
const off = (value: string | undefined) => ['', 'off', 'false', '0', 'no'].includes((value ?? '').trim().toLowerCase());

/** Named in the change request, but nothing is built behind them: switching one on is a mistake in the settings. */
export const notBuilt = ['CONSUMER_ENABLED', 'INTEGRATIONS_ENABLED', 'ADVANCED_ORDERING_ENABLED'] as const;

export function wholesaleEnabled(env: NodeJS.ProcessEnv = process.env) {
  return on(env.WHOLESALE_ENABLED);
}

/** Why the API must not start with these settings, or undefined. */
export function moduleRefusal(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const wrong = notBuilt.filter((name) => !off(env[name]));
  if (wrong.length) return `These modules are not built and must stay off: ${wrong.join(', ')}`;
  if (!on(env.WHOLESALE_ENABLED) && !off(env.WHOLESALE_ENABLED)) return 'WHOLESALE_ENABLED must be on or off';
  if (on(env.WHOLESALE_ENABLED) && env.NODE_ENV === 'production') {
    return 'WHOLESALE_ENABLED must not be on in production: the gates in docs/cr001/BACKLOG.md are not passed';
  }
  return undefined;
}
