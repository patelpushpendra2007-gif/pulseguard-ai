import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

// Browser-side Supabase calls (REST, auth, realtime websocket) go straight to the
// project configured in the environment, so only that origin is allowed.
function supabaseOrigins(): string[] {
  const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!configuredUrl) return [];
  try {
    const { protocol, host } = new URL(configuredUrl);
    if (protocol !== 'https:' && protocol !== 'http:') return [];
    const wsProtocol = protocol === 'https:' ? 'wss:' : 'ws:';
    return [`${protocol}//${host}`, `${wsProtocol}//${host}`];
  } catch {
    return [];
  }
}

// Without per-request nonces (which would force every page to render dynamically),
// Next.js needs 'unsafe-inline' for its hydration scripts. The policy still blocks
// scripts from other origins, plugins, <base> hijacking, framing, form posts to other
// sites, and network calls to anything but the origins listed here.
function contentSecurityPolicy(): string {
  const supabase = supabaseOrigins();
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org', ...supabase.slice(0, 1)],
    'font-src': ["'self'", 'data:'],
    'connect-src': [
      "'self'",
      ...supabase,
      'https://router.project-osrm.org',
      ...(isDev ? ['ws:'] : []),
    ],
    'frame-src': ['https://www.openstreetmap.org'],
    'media-src': ["'self'", 'data:', 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };

  const policy = Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`);
  // Upgrading requests would break plain-http localhost during development.
  if (!isDev) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
  async rewrites() {
    // Only proxy to the project configured in the environment. A hardcoded fallback
    // would silently forward traffic to someone else's Supabase project.
    const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
    if (!configuredUrl || !/^https?:\/\//i.test(configuredUrl)) return [];
    const supabaseUrl = configuredUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');

    return [
      {
        source: '/supabase-proxy/:path*',
        destination: `${supabaseUrl}/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: contentSecurityPolicy(),
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Permissions-Policy',
            value:
              'camera=(self), microphone=(self), geolocation=(self), bluetooth=(self), accelerometer=(self), gyroscope=(self), magnetometer=(self), payment=(), usb=()',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-cache, no-store, must-revalidate',
          },
          {
            key: 'Service-Worker-Allowed',
            value: '/',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
