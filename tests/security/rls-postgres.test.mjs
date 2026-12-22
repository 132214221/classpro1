import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const containerName = `classpro-rls-test-${process.pid}`;

function spawnWithInput(cmd, args, input = '') {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', code => {
            if (code === 0) resolve({ stdout, stderr });
            else reject(Object.assign(new Error(stderr || `Command failed (${code})`), { code, stdout, stderr }));
        });
        child.stdin.end(input);
    });
}

async function psql(sql, { expectFail = false } = {}) {
    try {
        const res = await spawnWithInput('docker', [
            'exec', '-i', containerName, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-tA',
        ], sql);
        if (expectFail) throw new Error(`預期資料庫拒絕操作，但卻執行成功：\n${sql}`);
        return res.stdout.trim();
    } catch (error) {
        if (expectFail) return error.stderr || error.message;
        throw error;
    }
}

async function execSqlFile(relPath) {
    const content = await readFile(join(root, relPath), 'utf8');
    await spawnWithInput('docker', [
        'exec', '-i', containerName, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1',
    ], content);
}

test('PostgreSQL 實機驗證：RLS 隔離、角色防竄改、跨學期限制、衝堂檢查與正式修課紀錄交易', { timeout: 60_000 }, async t => {
    await exec('docker', [
        'run', '--rm', '--name', containerName,
        '-e', 'POSTGRES_PASSWORD=rls_test_only_pw',
        '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
        '-d', 'postgres:16-alpine',
    ]);
    t.after(async () => {
        await exec('docker', ['stop', containerName]).catch(() => undefined);
    });

    let ready = false;
    for (let i = 0; i < 40; i++) {
        try {
            await spawnWithInput('docker', [
                'exec', containerName, 'psql', '-h', '127.0.0.1', '-U', 'postgres', '-c', 'SELECT 1;',
            ]);
            ready = true;
            break;
        } catch {
            await new Promise(r => setTimeout(r, 300));
        }
    }
    assert.equal(ready, true, 'PostgreSQL 容器未在預期時間內就緒');

    // 建立 Supabase auth 模擬結構
    await psql(`
        CREATE SCHEMA IF NOT EXISTS auth;
        CREATE TABLE IF NOT EXISTS auth.users (
            id uuid PRIMARY KEY,
            email text,
            raw_user_meta_data jsonb DEFAULT '{}'::jsonb
        );
        CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
        $$;
    `);

    await execSqlFile('database/schema.sql');
    await execSqlFile('database/policies.sql');
    await execSqlFile('database/seed.sql');

    const stuA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const stuB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const adminId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    // 1. 註冊觸發器必須忽略 metadata 中的 role='admin'，強制建為 student，並寫入 account_id
    await psql(`
        INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
        ('${stuA}', 'stua@ntunhs.edu.tw', '{"full_name":"學生甲","account_id":"113214001","role":"admin","department_code":"22140","admission_year":"113"}'::jsonb),
        ('${stuB}', 'stub@ntunhs.edu.tw', '{"full_name":"學生乙","account_id":"113214002","department_code":"11120","admission_year":"114"}'::jsonb),
        ('${adminId}', 'admin@ntunhs.edu.tw', '{"full_name":"管理員"}'::jsonb);
    `);

    const rolesAfterSignup = await psql(`SELECT id || ':' || role || ':' || coalesce(account_id,'') FROM public.profiles ORDER BY email;`);
    assert.match(rolesAfterSignup, new RegExp(`${stuA}:student:113214001`));
    assert.match(rolesAfterSignup, new RegExp(`${adminId}:student:`));

    // 僅受信任後端維運 RPC 可提權示範管理員
    await psql(`
        BEGIN;
        SET LOCAL ROLE service_role;
        SELECT public.rpc_provision_demo_profile('${adminId}'::uuid, '管理員'::text, 'admin'::text, NULL::text, NULL::smallint, '123456789'::text);
        COMMIT;
    `);

    // 2. 寫入測試課程
    const deptId = await psql(`SELECT id FROM public.departments WHERE department_code = '22140';`);
    await psql(`
        SELECT public.rpc_admin_upsert_course(
            '${adminId}'::uuid, NULL::uuid, '1151'::text, 'C001-01'::text, 'C001'::text, '01'::text, '測試公開課'::text, 'Public Course'::text,
            '${deptId}'::uuid, 3::numeric, 3::numeric, '3'::text, '專業必修(系所)'::text, '1'::text, 'A0'::text, false,
            '[{"weekday":2,"periods":[3,4],"periods_text":"3,4","weeks":[1,2],"weeks_text":"第1~2週","classroom":"F601"}]'::jsonb
        );
        SELECT public.rpc_admin_upsert_course(
            '${adminId}'::uuid, NULL::uuid, '1151'::text, 'C002-01'::text, 'C002'::text, '01'::text, '測試衝堂課'::text, 'Conflict Course'::text,
            '${deptId}'::uuid, 2::numeric, 2::numeric, '7'::text, '專業選修(系所)'::text, '1'::text, 'A0'::text, false,
            '[{"weekday":2,"periods":[4,5],"periods_text":"4,5","weeks":[2,3],"weeks_text":"第2~3週","classroom":"F602"}]'::jsonb
        );
        SELECT public.rpc_admin_upsert_course(
            '${adminId}'::uuid, NULL::uuid, '1152'::text, 'C003-01'::text, 'C003'::text, '01'::text, '下學期課程'::text, 'Next Term'::text,
            '${deptId}'::uuid, 2::numeric, 2::numeric, '7'::text, '專業選修(系所)'::text, '1'::text, 'A0'::text, false, '[]'::jsonb
        );
    `);
    const pubCourseId = await psql(`SELECT id FROM public.courses WHERE course_key = '1151:C001-01';`);
    const conflictCourseId = await psql(`SELECT id FROM public.courses WHERE course_key = '1151:C002-01';`);
    const nextTermCourseId = await psql(`SELECT id FROM public.courses WHERE course_key = '1152:C003-01';`);

    // 3. 匿名角色 (anon) 權限驗證
    const anonVisible = await psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.courses; COMMIT;`);
    assert.equal(anonVisible, '3');
    await psql(`BEGIN; SET LOCAL ROLE anon; SELECT * FROM public.profiles; COMMIT;`, { expectFail: true });
    await psql(`BEGIN; SET LOCAL ROLE anon; SELECT * FROM public.completed_courses; COMMIT;`, { expectFail: true });

    // 下架課程對 anon 不可見
    await psql(`SELECT public.rpc_admin_set_course_archived('${adminId}', '${nextTermCourseId}', true);`);
    const anonAfterArchive = await psql(`BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.courses; COMMIT;`);
    assert.equal(anonAfterArchive, '2');
    await psql(`SELECT public.rpc_admin_set_course_archived('${adminId}', '${nextTermCourseId}', false);`);

    // 4. 學生甲權限隔離與防竄改驗證
    const stuACtx = `SET LOCAL ROLE authenticated; DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${stuA}', true); END $$;`;

    const stuASeesProfiles = await psql(`BEGIN; ${stuACtx} SELECT count(*) FROM public.profiles; COMMIT;`);
    assert.equal(stuASeesProfiles, '1');

    await psql(`BEGIN; ${stuACtx} UPDATE public.profiles SET role = 'admin' WHERE id = '${stuA}'; COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} UPDATE public.profiles SET account_id = '999999999' WHERE id = '${stuA}'; COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} UPDATE public.profiles SET admission_year = 99 WHERE id = '${stuA}'; COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} UPDATE public.profiles SET full_name = '王甲改名' WHERE id = '${stuA}'; COMMIT;`);

    await psql(`
        BEGIN;
        ${stuACtx}
        INSERT INTO public.completed_courses (user_id, subject_id, course_code, course_name, semester, credits, course_type, status, verified_by)
        VALUES ('${stuA}', (SELECT subject_id FROM public.courses WHERE id='${pubCourseId}'), 'C001', '作弊課', '1151', 3, 'required', 'passed', '${stuA}');
        COMMIT;
    `, { expectFail: true });

    const stuAReqCount = await psql(`BEGIN; ${stuACtx} SELECT count(*) FROM public.graduation_requirements; COMMIT;`);
    assert.equal(stuAReqCount, '1');

    // 學生不可越權呼叫管理員或 service_role 專用 RPC
    await psql(`BEGIN; ${stuACtx} SELECT public.rpc_admin_upsert_completed_course('${stuA}', NULL, '${stuA}', NULL, 'C001', '作弊課', '1151', 'regular', 3, 'required', 'major_required', '99', 'passed'); COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} SELECT public.rpc_get_catalog_options(); COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} SELECT public.rpc_get_semester_courses('1151'); COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${stuACtx} SELECT public.rpc_get_semester_course_details('1151'); COMMIT;`, { expectFail: true });

    // 5. 課表擁有權、跨學期 FK 防護與衝堂檢查
    const ttOut = await psql(`
        BEGIN;
        ${stuACtx}
        INSERT INTO public.timetables (user_id, name, semester) VALUES ('${stuA}', '甲的課表', '1151') RETURNING id;
        COMMIT;
    `);
    const ttId = ttOut.split('\n').find(line => /^[0-9a-f-]{36}$/i.test(line.trim()));
    assert.ok(ttId, `Expected timetable UUID, got: ${ttOut}`);

    const stuBCtx = `SET LOCAL ROLE authenticated; DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${stuB}', true); END $$;`;
    const stuBSeesTT = await psql(`BEGIN; ${stuBCtx} SELECT count(*) FROM public.timetables; COMMIT;`);
    assert.equal(stuBSeesTT, '0');

    await psql(`SELECT public.rpc_add_timetable_course('${stuA}', '${ttId}', '${pubCourseId}');`);
    await psql(`SELECT public.rpc_add_timetable_course('${stuA}', '${ttId}', '${conflictCourseId}');`, { expectFail: true });
    await psql(`SELECT public.rpc_add_timetable_course('${stuA}', '${ttId}', '${nextTermCourseId}');`, { expectFail: true });

    const adminCtx = `SET LOCAL ROLE authenticated; DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${adminId}', true); END $$;`;
    const adminSeesTT = await psql(`BEGIN; ${adminCtx} SELECT count(*) FROM public.timetables; COMMIT;`);
    assert.equal(adminSeesTT, '0');
    await psql(`BEGIN; ${adminCtx} INSERT INTO public.favorites (user_id, course_id) VALUES ('${adminId}', '${pubCourseId}'); COMMIT;`, { expectFail: true });
    await psql(`BEGIN; ${adminCtx} INSERT INTO public.timetables (user_id, name, semester) VALUES ('${adminId}', '管理員課表', '1152'); COMMIT;`, { expectFail: true });
    await psql(`SELECT public.rpc_add_timetable_course('${adminId}', '${ttId}', '${pubCourseId}');`, { expectFail: true });

    // 6. 管理員維護正式修課紀錄 RPC（新增、版本衝突防護、作廢）與高速目錄 RPC 驗證
    const recOut = await psql(`
        SELECT (public.rpc_admin_upsert_completed_course(
            '${adminId}', NULL, '${stuA}', NULL, 'C001', '測試公開課', '1151', 'regular', 3, 'required', 'major_required', '88', 'passed'
        )) ->> 'id';
    `);
    const recId = recOut.split('\n').find(line => /^[0-9a-f-]{36}$/i.test(line.trim()));
    assert.ok(recId, `Expected completed_course UUID, got: ${recOut}`);

    const completedCount = await psql(`BEGIN; ${stuACtx} SELECT count(*) FROM public.completed_courses; COMMIT;`);
    assert.equal(completedCount, '1');
    const stuBCompletedCount = await psql(`BEGIN; ${stuBCtx} SELECT count(*) FROM public.completed_courses; COMMIT;`);
    assert.equal(stuBCompletedCount, '0');

    await psql(`SELECT public.rpc_admin_void_completed_course('${adminId}', '${recId}', '測試作廢', 999);`, { expectFail: true });
    await psql(`SELECT public.rpc_admin_void_completed_course('${adminId}', '${recId}', '測試作廢', 1);`);
    const afterVoidCount = await psql(`BEGIN; ${stuACtx} SELECT count(*) FROM public.completed_courses; COMMIT;`);
    assert.equal(afterVoidCount, '0');

    const auditCount = await psql(`SELECT count(*) FROM public.audit_logs WHERE action IN ('completed_course.create', 'completed_course.void');`);
    assert.equal(auditCount, '2');

    const catalogOpts = await psql(`BEGIN; SET LOCAL ROLE service_role; SELECT (public.rpc_get_catalog_options() -> 'semesters')::text; COMMIT;`);
    assert.match(catalogOpts, /1151/u);

    const semDetails = await psql(`BEGIN; SET LOCAL ROLE service_role; SELECT jsonb_array_length(public.rpc_get_semester_course_details('1151')); COMMIT;`);
    assert.equal(semDetails, '2');
});
