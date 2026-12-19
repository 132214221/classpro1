import { HttpError } from './http.ts';

export interface RateLimitDecision {
    allowed: boolean;
    retryAfterSeconds: number;
}

export interface RateLimiter {
    consume(key: string, maxRequests: number, windowMs: number): Promise<RateLimitDecision> | RateLimitDecision;
}

export function createMemoryRateLimiter(maxBuckets = 2000): RateLimiter {
    const buckets = new Map<string, { count: number; resetAt: number }>();

    return {
        consume(key: string, maxRequests: number, windowMs: number): RateLimitDecision {
            const now = Date.now();
            if (buckets.size >= maxBuckets) {
                for (const [k, v] of buckets.entries()) {
                    if (v.resetAt <= now) buckets.delete(k);
                }
            }
            const existing = buckets.get(key);
            if (!existing || existing.resetAt <= now) {
                buckets.set(key, { count: 1, resetAt: now + windowMs });
                return { allowed: true, retryAfterSeconds: 0 };
            }
            if (existing.count >= maxRequests) {
                return {
                    allowed: false,
                    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
                };
            }
            existing.count += 1;
            return { allowed: true, retryAfterSeconds: 0 };
        },
    };
}

export function clientRateKey(req: Request, scope: string): string {
    const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    const realIp = req.headers.get('x-real-ip')?.trim();
    const ip = forwarded || realIp || 'local';
    return `${scope}:${ip}`;
}

export async function enforceRateLimit(
    limiter: RateLimiter,
    req: Request,
    scope: string,
    maxRequests = 120,
    windowMs = 60_000,
): Promise<void> {
    const decision = await limiter.consume(clientRateKey(req, scope), maxRequests, windowMs);
    if (!decision.allowed) {
        throw new HttpError(
            429,
            'RATE_LIMITED',
            `請求過於頻繁，請於 ${decision.retryAfterSeconds} 秒後再試`,
        );
    }
}
