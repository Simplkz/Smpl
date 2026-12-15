import type { MetadataRoute } from 'next';
import { absolute } from '@/lib/site';

export const dynamic = 'force-dynamic';

// The closed pilot stays out of search engines until the owner opens it (SMPL_INDEXING=on).
export default function robots(): MetadataRoute.Robots {
  if (process.env.SMPL_INDEXING !== 'on') return { rules: { userAgent: '*', disallow: '/' } };
  return {
    rules: { userAgent: '*', allow: ['/ru/', '/kk/'], disallow: ['/v1/', '/cart', '/orders', '/notifications', '/favorites', '/audit'] },
    sitemap: absolute('/sitemap.xml'),
  };
}
