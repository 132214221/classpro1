import { HttpError } from './http.ts';

export interface AuthProfile {
    id: string;
    account_id?: string | null;
    email: string;
    full_name: string;
    role: 'student' | 'admin';
    department_id: string | null;
    admission_year: number | null;
    is_active: boolean;
    version: number;
}

export interface AuthContext {
    getUserFromToken(token: string, options?: { live?: boolean }): Promise<{ id: string; email?: string } | null>;
    getProfileById(userId: string): Promise<AuthProfile | null>;
    writeAuditDenied?(actorId: string | null, action: string, target: string, requestId: string, reason: string): Promise<void>;
}

export function extractBearerToken(req: Request): string {
    const header = req.headers.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
    if (!match || !match[1]) {
        throw new HttpError(401, 'UNAUTHORIZED', '請先登入系統以取得有效授權');
    }
    return match[1].trim();
}

export async function requireAuth(
    req: Request,
    authCtx: AuthContext,
    options: { live?: boolean } = {},
): Promise<AuthProfile> {
    const token = extractBearerToken(req);
    const user = await authCtx.getUserFromToken(token, options);
    if (!user?.id) {
        throw new HttpError(401, 'INVALID_TOKEN', '登入憑證無效或已過期，請重新登入');
    }
    const profile = await authCtx.getProfileById(user.id);
    if (!profile) {
        throw new HttpError(403, 'PROFILE_MISSING', '找不到對應的使用者基本資料');
    }
    if (!profile.is_active) {
        throw new HttpError(403, 'ACCOUNT_DISABLED', '此帳號目前已被停用，請洽管理員');
    }
    return profile;
}

export async function requireStudent(
    req: Request,
    authCtx: AuthContext,
    options: { live?: boolean } = {},
): Promise<AuthProfile> {
    const profile = await requireAuth(req, authCtx, options);
    if (profile.role !== 'student') {
        throw new HttpError(403, 'STUDENT_REQUIRED', '此功能僅限學生帳號使用');
    }
    return profile;
}

export async function requireAdmin(
    req: Request,
    authCtx: AuthContext,
    action: string,
    requestId: string,
    options: { live?: boolean } = {},
): Promise<AuthProfile> {
    const profile = await requireAuth(req, authCtx, { live: options.live ?? true });
    if (profile.role !== 'admin') {
        if (authCtx.writeAuditDenied) {
            await authCtx.writeAuditDenied(profile.id, action, 'admin_endpoint', requestId, 'role_not_admin')
                .catch(() => undefined);
        }
        throw new HttpError(403, 'ADMIN_REQUIRED', '此操作僅限管理員權限執行');
    }
    return profile;
}
