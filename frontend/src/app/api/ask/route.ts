import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DEFAULT_BACKEND_URL = 'https://dhruvil8-dharmapragya.hf.space';

const ASK_RATE_LIMIT = 12;
const ASK_WINDOW_MS = 60_000;
const askBuckets = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: Request): string {
  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',');
    return parts[parts.length - 1].trim() || 'unknown';
  }
  return 'unknown';
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  if (askBuckets.size > 1000) {
    for (const [k, v] of askBuckets) {
      if (now > v.resetAt) askBuckets.delete(k);
    }
  }
  const bucket = askBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    askBuckets.set(ip, { count: 1, resetAt: now + ASK_WINDOW_MS });
    return true;
  }
  if (bucket.count >= ASK_RATE_LIMIT) return false;
  bucket.count += 1;
  return true;
}

function isAllowedBrowserOrigin(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  const host = req.headers.get('host')?.toLowerCase() || '';
  const origin = req.headers.get('origin')?.toLowerCase() || '';
  const referer = req.headers.get('referer')?.toLowerCase() || '';
  const fetchSite = req.headers.get('sec-fetch-site')?.toLowerCase() || '';

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost === host) return true;
      // Explicitly allowlisted extra origins (comma-separated hosts or URLs
      // in ALLOWED_ORIGINS). NOTE: do NOT blanket-allow *.vercel.app here —
      // anyone can deploy their own Vercel app and impersonate that origin.
      const allowed = (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      return allowed.some((a) => {
        try {
          return new URL(a.includes('://') ? a : `https://${a}`).host.toLowerCase() === originHost;
        } catch {
          return a === originHost;
        }
      });
    } catch {
      return false;
    }
  }
  if (fetchSite === 'same-origin') return true;
  if (referer && host) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return false;
}

async function verifyTurnstile(token: unknown, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    // Fail closed in production: without a Turnstile secret key this public
    // endpoint is scriptable by bots and burns the AI provider quota/key.
    // Set TURNSTILE_SECRET_KEY (+ NEXT_PUBLIC_TURNSTILE_SITE_KEY) in Vercel.
    // Local dev and the explicit ALLOW_ASK_WITHOUT_TURNSTILE=true opt-out
    // remain allowed.
    return (
      process.env.NODE_ENV !== 'production' || process.env.ALLOW_ASK_WITHOUT_TURNSTILE === 'true'
    );
  }
  if (typeof token !== 'string' || !token) return false;
  try {
    const form = new URLSearchParams();
    form.set('secret', secret);
    form.set('response', token);
    if (ip && ip !== 'unknown') form.set('remoteip', ip);

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data.success === true;
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  if (!isAllowedBrowserOrigin(req)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const clientIp = getClientIp(req);
  if (!checkRateLimit(clientIp)) {
    return NextResponse.json(
      { error: 'Rate limit exceeded. Please wait a moment before asking again.' },
      { status: 429 },
    );
  }

  const backendUrl = process.env.BACKEND_URL || DEFAULT_BACKEND_URL;
  const secret = process.env.FRONTEND_SECRET || '';

  try {
    const body = await req.json();
    const { turnstileToken, ...forwardBody } = body ?? {};
    const turnstileOk = await verifyTurnstile(turnstileToken, clientIp);
    if (!turnstileOk) {
      return NextResponse.json(
        { error: 'Bot verification failed. Please wait a moment or refresh the page.' },
        { status: 403 },
      );
    }

    const isStreamRequested =
      forwardBody.stream === true || req.headers.get('accept')?.includes('text/event-stream');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-App-Token': secret,
    };

    if (isStreamRequested) {
      headers.Accept = 'text/event-stream';
      forwardBody.stream = true;
    }

    const res = await fetch(`${backendUrl}/api/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
    });

    if (!res.ok) {
      const errorText = await res.text();
      let safeMessage = 'AI assistant service temporarily unavailable';
      try {
        const parsed = JSON.parse(errorText);
        if (parsed.error && typeof parsed.error === 'string') {
          safeMessage = parsed.error;
        }
      } catch {
        if (
          errorText &&
          errorText.length < 120 &&
          !errorText.includes('key=') &&
          !errorText.includes('AIza') &&
          !errorText.includes('AQ.')
        ) {
          safeMessage = errorText.trim();
        }
      }
      return NextResponse.json({ error: safeMessage }, { status: res.status });
    }

    if (isStreamRequested && res.body) {
      return new Response(res.body, {
        status: res.status,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    const data = await res.json();
    return NextResponse.json(data);
  } catch {
    return NextResponse.json({ error: 'Failed to connect to AI service' }, { status: 500 });
  }
}
