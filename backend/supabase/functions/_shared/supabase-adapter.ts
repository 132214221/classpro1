import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthContext, AuthProfile } from './auth.ts';
import { getEnv } from './edge-runner.ts';
import { HttpError } from './http.ts';

let cachedClient: SupabaseClient | null = null;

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
        async getUserFromToken(token: string) {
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
