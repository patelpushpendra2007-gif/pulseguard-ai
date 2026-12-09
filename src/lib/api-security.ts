import { NextResponse } from 'next/server';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const rateLimitBuckets = new Map<string, RateLimitBucket>();

export function getBearerToken(request: Request): string | null {
  const match = /^Bearer\s+([^\s]+)$/i.exec(request.headers.get('authorization') || '');
  const token = match?.[1];
  return token && token.length <= 4_096 ? token : null;
}

// Client IP for rate limiting. Only headers the hosting platform overwrites can be trusted:
// on Vercel x-real-ip is set by the edge. Elsewhere x-real-ip is client-controlled, so use
// the hop appended by the nearest proxy (the last x-forwarded-for entry) instead.
function getClientIp(request: Request): string {
  if (process.env.VERCEL) {
    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;
  }
  return request.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || 'unknown';
}

// In-memory limits are per server instance; use a shared store for cross-instance quotas.
// Pass `identity` (for example a verified user id) to key the limit on it instead of the IP.
export function enforceRateLimit(
  request: Request,
  route: string,
  limit: number,
  windowMs = 60_000,
  identity?: string
): NextResponse | null {
  const now = Date.now();
  const key = `${route}:${identity ? `user:${identity}` : getClientIp(request)}`;

  if (rateLimitBuckets.size > 4096) {
    for (const [bucketKey, bucket] of rateLimitBuckets) {
      if (bucket.resetAt <= now) rateLimitBuckets.delete(bucketKey);
    }
    if (rateLimitBuckets.size > 4096) {
      const oldestKey = rateLimitBuckets.keys().next().value;
      if (oldestKey) rateLimitBuckets.delete(oldestKey);
    }
  }

  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }

  if (bucket.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return NextResponse.json(
      { error: 'Too many requests. Please retry shortly.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(retryAfter),
          'RateLimit-Limit': String(limit),
          'RateLimit-Remaining': '0',
        },
      }
    );
  }

  bucket.count += 1;
  return null;
}

export async function readJsonBody(
  request: Request,
  maxBytes: number
): Promise<{ value: unknown; error: NextResponse | null }> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      return {
        value: null,
        error: NextResponse.json({ error: 'Invalid Content-Length header.' }, { status: 400 }),
      };
    }
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      return {
        value: null,
        error: NextResponse.json({ error: 'Invalid Content-Length header.' }, { status: 400 }),
      };
    }
    if (declaredLength > maxBytes) {
      return {
        value: null,
        error: NextResponse.json({ error: 'Request body is too large.' }, { status: 413 }),
      };
    }
  }

  if (!request.body) {
    return {
      value: null,
      error: NextResponse.json({ error: 'A JSON request body is required.' }, { status: 400 }),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return {
          value: null,
          error: NextResponse.json({ error: 'Request body is too large.' }, { status: 413 }),
        };
      }
      chunks.push(value);
    }
  } catch {
    return {
      value: null,
      error: NextResponse.json({ error: 'Could not read request body.' }, { status: 400 }),
    };
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), error: null };
  } catch {
    return {
      value: null,
      error: NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 }),
    };
  }
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}
