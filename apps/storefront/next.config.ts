import type { NextConfig } from 'next';

// Path ownership (storefront vs. existing API pages) is decided in proxy.ts locally
// and in infra/pilot/Caddyfile behind the pilot gateway.
const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The pilot image runs the traced standalone server; local builds keep `next start`.
  ...(process.env.SMPL_STANDALONE === '1' ? { output: 'standalone' as const } : {}),
};

export default config;
