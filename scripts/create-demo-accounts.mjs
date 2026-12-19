import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'node:url';

function requiredEnv(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`缺少必要環境變數：${name}（請透過受控環境注入，絕不可寫死於程式碼）`);
    return value;
}

async function findUserByEmail(supabase, email) {
    const target = email.toLowerCase();
    let page = 1;
    while (page <= 20) {
        const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw error;
        const found = data.users.find(u => (u.email || '').toLowerCase() === target);
        if (found) return found;
        if (data.users.length < 200) break;
        page += 1;
    }
    return null;
}

async function ensureAuthUser(supabase, { email, password, fullName, accountId }) {
    const existing = await findUserByEmail(supabase, email);
    if (existing) {
        const { error } = await supabase.auth.admin.updateUserById(existing.id, {
            password,
            email_confirm: true,
            user_metadata: { full_name: fullName, account_id: accountId },
        });
        if (error) throw error;
        return existing.id;
    }
    const { data, error } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName, account_id: accountId },
    });
    if (error) throw error;
    return data.user.id;
}

export async function provisionDemoAccounts() {
    const supabaseUrl = requiredEnv('SUPABASE_URL');
    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const studentEmail = requiredEnv('DEMO_STUDENT_EMAIL');
    const studentPassword = requiredEnv('DEMO_STUDENT_PASSWORD');
    const studentAccountId = (process.env.DEMO_STUDENT_ACCOUNT_ID || studentEmail.split('@')[0]).trim();
    const adminEmail = requiredEnv('DEMO_ADMIN_EMAIL');
    const adminPassword = requiredEnv('DEMO_ADMIN_PASSWORD');
    const adminAccountId = (process.env.DEMO_ADMIN_ACCOUNT_ID || adminEmail.split('@')[0]).trim();

    if (studentPassword.length < 8 || adminPassword.length < 8) {
        throw new Error('帳號密碼長度至少須為 8 字元。');
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false },
    });

    const studentId = await ensureAuthUser(supabase, {
        email: studentEmail,
        password: studentPassword,
        fullName: `示範學生 (${studentAccountId})`,
        accountId: studentAccountId,
    });
    const adminId = await ensureAuthUser(supabase, {
        email: adminEmail,
        password: adminPassword,
        fullName: `系統管理員 (${adminAccountId})`,
        accountId: adminAccountId,
    });

    const { error: studentUpdateErr } = await supabase.rpc('rpc_provision_demo_profile', {
        p_user_id: studentId,
        p_full_name: `示範學生 (${studentAccountId})`,
        p_role: 'student',
        p_department_code: '22140',
        p_admission_year: 113,
        p_account_id: studentAccountId,
    });
    if (studentUpdateErr) throw studentUpdateErr;

    const { error: adminUpdateErr } = await supabase.rpc('rpc_provision_demo_profile', {
        p_user_id: adminId,
        p_full_name: `系統管理員 (${adminAccountId})`,
        p_role: 'admin',
        p_department_code: null,
        p_admission_year: null,
        p_account_id: adminAccountId,
    });
    if (adminUpdateErr) throw adminUpdateErr;

    return { studentId, adminId };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    try {
        const result = await provisionDemoAccounts();
        console.log(`示範帳號建立／更新完成（studentId=${result.studentId}, adminId=${result.adminId}）。`);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
