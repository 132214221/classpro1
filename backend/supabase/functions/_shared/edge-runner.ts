import {
    HttpError,
    buildCorsHeaders,
    getAllowedOrigins,
    isOriginAllowed,
    jsonError,
    mapPgError,
} from './http.ts';
import { createMemoryRateLimiter, enforceRateLimit, type RateLimiter } from './rate-limit.ts';

export interface EdgeHandlerOptions {
    allowedOrigins?: Set<string>;
    limiter?: RateLimiter;
    rateLimitScope?: string;
    maxRequestsPerMinute?: number;
}

export function getEnv(name: string): string | undefined {
    const denoObj = (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno;
    if (denoObj?.env) return denoObj.env.get(name);
    if (typeof process !== 'undefined' && process.env) return process.env[name];
    return undefined;
}

export function createEdgeHandler(
    routeFn: (req: Request, requestId: string, corsHeaders: Record<string, string>) => Promise<Response>,
    options: EdgeHandlerOptions = {},
): (req: Request) => Promise<Response> {
    const allowedOrigins = options.allowedOrigins ?? getAllowedOrigins(getEnv('ALLOWED_ORIGINS'));
    const limiter = options.limiter ?? createMemoryRateLimiter();
    const scope = options.rateLimitScope ?? 'api';
    const maxReq = options.maxRequestsPerMinute ?? 120;

    return async (req: Request): Promise<Response> => {
        const requestId = crypto.randomUUID();
        const corsHeaders = buildCorsHeaders(req, allowedOrigins);

        if (req.method === 'OPTIONS') {
            if (!isOriginAllowed(req, allowedOrigins)) {
                return jsonError(403, 'ORIGIN_NOT_ALLOWED', '來源網域未經授權', requestId, corsHeaders);
            }
            return new Response(null, { status: 204, headers: corsHeaders });
        }

        if (!isOriginAllowed(req, allowedOrigins)) {
            return jsonError(403, 'ORIGIN_NOT_ALLOWED', '來源網域未經授權', requestId, corsHeaders);
        }

        try {
            await enforceRateLimit(limiter, req, scope, maxReq, 60_000);
            return await routeFn(req, requestId, corsHeaders);
        } catch (error) {
            if (error instanceof HttpError) {
                return jsonError(error.status, error.code, error.message, requestId, corsHeaders, error.fields);
            }
            const mapped = mapPgError(error);
            return jsonError(mapped.status, mapped.code, mapped.message, requestId, corsHeaders, mapped.fields);
        }
    };
}

export function extractSubPath(req: Request, functionName: string): string {
    const pathname = new URL(req.url).pathname;
    const prefix = `/${functionName}`;
    const idx = pathname.indexOf(prefix);
    if (idx === -1) return pathname || '/';
    const rest = pathname.slice(idx + prefix.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
}

export function serveIfDeno(handler: (req: Request) => Promise<Response>): void {
    const denoObj = (globalThis as { Deno?: { serve: (h: (req: Request) => Promise<Response>) => void } }).Deno;
    if (denoObj?.serve) {
        denoObj.serve(handler);
    }
}
