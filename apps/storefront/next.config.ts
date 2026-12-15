import type { NextConfig } from 'next';

// Path ownership (storefront vs. existing API pages) is decided in proxy.ts.
const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
