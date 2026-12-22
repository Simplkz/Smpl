// The specification keeps every feature below off. Nothing behind these names is built or approved, so switching one on
// is a mistake in the settings, and the API refuses to start.
export const offFeatures = ['E_SIGN_IDENTITY', 'PILOT_REAL_IMPORT', 'WHATSAPP', 'TELEGRAM', 'THIRD_PARTY_PUSH', 'FOREIGN_AI_OR_ANALYTICS',
  'PAYMENTS', 'PUBLIC_PERSONAL_PROFILES', 'REGULATED_CATEGORIES', 'DIRECT_CONTRACTS'] as const;

export function switchedOnFeatures(env: NodeJS.ProcessEnv = process.env) {
  return offFeatures.filter((name) => {
    const value = (env[`FEATURE_${name}`] ?? '').trim().toLowerCase();
    return value !== '' && !['off', 'false', '0', 'no'].includes(value);
  });
}
