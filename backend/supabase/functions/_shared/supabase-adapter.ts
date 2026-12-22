import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthContext, AuthProfile } from './auth.ts';
import { getEnv } from './edge-runner.ts';
import { HttpError } from './http.ts';
import { UUID_PATTERN } from './validation.ts';

let cachedClient: SupabaseClient | null = null;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_RETRY_COOLDOWN_MS = 30_000;
const CLOCK_SKEW_SECONDS = 5;

interface CachedJwkEntry {
    key: CryptoKey;
    alg: string;
}

const jwksCache = new Map<string, { expiresAt: number; lastFetchAt: number; keys: Map<string, CachedJwkEntry> }>();

function decodeBase64UrlBytes(input: string): Uint8Array {
    const padded = input.replace(/-/gu, '+').replace(/_/gu, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
}

function decodeBase64UrlJson(input: string): Record<string, unknown> | null {
    try {
        const text = new TextDecoder().decode(decodeBase64UrlBytes(input));
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
    } catch {
        return null;
    }
}

function importAlgorithmForJwk(jwk: JsonWebKey & { alg?: string }): { importParams: EcKeyImportParams | RsaHashedImportParams; verifyParams: EcdsaParams | AlgorithmIdentifier; alg: string } | null {
    const alg = String(jwk.alg || (jwk.kty === 'EC' ? 'ES256' : jwk.kty === 'RSA' ? 'RS256' : ''));
    if (alg === 'ES256' && jwk.kty === 'EC') {
        return {
            alg,
            importParams: { name: 'ECDSA', namedCurve: 'P-256' },
            verifyParams: { name: 'ECDSA', hash: 'SHA-256' },
        };
    }
    if (alg === 'RS256' && jwk.kty === 'RSA') {
        return {
            alg,
            importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
            verifyParams: { name: 'RSASSA-PKCS1-v1_5' },
        };
    }
    return null;
}

async function fetchJwksKeys(issuerBase: string, forceRefresh = false): Promise<Map<string, CachedJwkEntry> | null> {
    const now = Date.now();
    const cached = jwksCache.get(issuerBase);
    if (cached && !forceRefresh && cached.expiresAt > now) {
        return cached.keys;
    }
    if (cached && forceRefresh && (now - cached.lastFetchAt) < JWKS_RETRY_COOLDOWN_MS) {
        return cached.keys;
    }

    const res = await fetch(`${issuerBase}/.well-known/jwks.json`, {
        headers: { Accept: 'application/json' },
    }).catch(() => null);
    if (!res?.ok) return cached?.keys ?? null;

    const body = await res.json().catch(() => null) as { keys?: Array<JsonWebKey & { kid?: string; alg?: string }> } | null;
    if (!body || !Array.isArray(body.keys)) return cached?.keys ?? null;

    const map = new Map<string, CachedJwkEntry>();
    for (const jwk of body.keys) {
        if (!jwk.kid) continue;
        const spec = importAlgorithmForJwk(jwk);
        if (!spec) continue;
        try {
            const key = await crypto.subtle.importKey('jwk', jwk, spec.importParams, false, ['verify']);
            map.set(jwk.kid, { key, alg: spec.alg });
        } catch {
            // 略過無法匯入的單一金鑰
        }
    }
    jwksCache.set(issuerBase, { expiresAt: now + JWKS_TTL_MS, lastFetchAt: now, keys: map });
    return map;
}

export interface JwtVerifyOutcome {
    status: 'verified' | 'invalid' | 'unsupported';
    user?: { id: string; email?: string };
}

export async function verifySupabaseJwtWithKeys(
    token: string,
    expectedIssuer: string,
    keyLookup: (kid: string, alg: string) => Promise<CachedJwkEntry | null>,
): Promise<JwtVerifyOutcome> {
    const parts = token.split('.');
    if (parts.length !== 3) return { status: 'invalid' };
    const header = decodeBase64UrlJson(parts[0]);
    const payload = decodeBase64UrlJson(parts[1]);
    if (!header || !payload) return { status: 'invalid' };

    const alg = String(header.alg ?? '');
    if (alg !== 'ES256' && alg !== 'RS256') {
        return { status: 'unsupported' };
    }
    const kid = String(header.kid ?? '');
    if (!kid) return { status: 'invalid' };

    const sub = String(payload.sub ?? '');
    const role = String(payload.role ?? '');
    const iss = String(payload.iss ?? '').replace(/\/+$/u, '');
    const exp = Number(payload.exp ?? 0);
    const nbf = payload.nbf !== undefined ? Number(payload.nbf) : null;
    const nowSec = Math.floor(Date.now() / 1000);

    if (!UUID_PATTERN.test(sub) || role !== 'authenticated' || iss !== expectedIssuer) {
        return { status: 'invalid' };
    }
    if (!Number.isFinite(exp) || exp <= nowSec) {
        return { status: 'invalid' };
    }
    if (nbf !== null && (!Number.isFinite(nbf) || nbf > nowSec + CLOCK_SKEW_SECONDS)) {
        return { status: 'invalid' };
    }

    const entry = await keyLookup(kid, alg);
    if (!entry || entry.alg !== alg) return { status: 'unsupported' };

    const verifyParams: EcdsaParams | AlgorithmIdentifier = alg === 'ES256'
        ? { name: 'ECDSA', hash: 'SHA-256' }
        : { name: 'RSASSA-PKCS1-v1_5' };

    const sigBytes = decodeBase64UrlBytes(parts[2]);
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const ok = await crypto.subtle.verify(verifyParams, entry.key, sigBytes, signingInput).catch(() => false);
    if (!ok) return { status: 'invalid' };

    return {
        status: 'verified',
        user: {
            id: sub,
            email: typeof payload.email === 'string' ? payload.email : undefined,
        },
    };
}

export function getServiceClient(): SupabaseClient {
    if (cachedClient) return cachedClient;
    const url = getEnv('SUPABASE_URL')?.trim();
    const serviceRoleKey = getEnv('SUPABASE_SERVICE_ROLE_KEY')?.trim();
    if (!url || !serviceRoleKey) {
        throw new HttpError(500, 'SERVER_CONFIG_MISSING', '後端尚未完成 SUPABASE_URL 或伺服器金鑰設定');
    }
    cachedClient = createClient(url, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
    });
    return cachedClient;
}

export function createSupabaseAuthContext(clientProvider: () => SupabaseClient = getServiceClient): AuthContext {
    return {
        async getUserFromToken(token: string, options: { live?: boolean } = {}) {
            const supabaseUrl = getEnv('SUPABASE_URL')?.trim().replace(/\/+$/u, '');
            if (!options.live && supabaseUrl?.startsWith('https://')) {
                const issuerBase = `${supabaseUrl}/auth/v1`;
                const outcome = await verifySupabaseJwtWithKeys(token, issuerBase, async kid => {
                    let keys = await fetchJwksKeys(issuerBase, false);
                    if (keys && !keys.has(kid)) {
                        keys = await fetchJwksKeys(issuerBase, true);
                    }
                    return keys?.get(kid) ?? null;
                });
                if (outcome.status === 'verified') return outcome.user ?? null;
                if (outcome.status === 'invalid') return null;
            }

            const client = clientProvider();
            const { data, error } = await client.auth.getUser(token);
            if (error || !data?.user) return null;
            return { id: data.user.id, email: data.user.email };
        },
        async getProfileById(userId: string): Promise<AuthProfile | null> {
            const client = clientProvider();
            const { data, error } = await client
                .from('profiles')
                .select('id, account_id, email, full_name, role, department_id, admission_year, is_active, version')
                .eq('id', userId)
                .maybeSingle();
            if (error) throw error;
            return data as AuthProfile | null;
        },
        async writeAuditDenied(actorId, action, target, requestId, reason) {
            const client = clientProvider();
            await client.rpc('rpc_write_audit_log', {
                p_actor_id: actorId,
                p_actor_role: 'student',
                p_action: action,
                p_target_table: target,
                p_target_id: actorId ?? 'anonymous',
                p_request_id: requestId,
                p_outcome: 'denied',
                p_details: { reason },
            });
        },
    };
}
