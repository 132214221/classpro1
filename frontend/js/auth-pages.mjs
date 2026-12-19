import { createActionRunner, createNotice } from './core/app-shell.mjs';
import { el } from './core/dom.mjs';
import {
    isSupabaseConfigured,
    sanitizeRedirectHash,
    signInWithAccountId,
} from './services/auth-service.mjs';

const notice = createNotice();
const run = createActionRunner(notice);

function getRedirectTarget() {
    const params = new URLSearchParams(location.search);
    return sanitizeRedirectHash(params.get('redirect') || '#student');
}

function initFormNonce(form) {
    const tokenEl = form.elements.csrf_token;
    if (!tokenEl) return () => {};
    const nonce = crypto.randomUUID();
    sessionStorage.setItem('classpro:auth:nonce', nonce);
    tokenEl.value = nonce;
    return () => {
        const expected = sessionStorage.getItem('classpro:auth:nonce');
        if (!expected || tokenEl.value !== expected) {
            throw new Error('表單驗證逾時，請重新整理頁面。');
        }
    };
}

function initLoginPage() {
    const form = el('login-form');
    if (!form) return;
    const banner = el('auth-config-warning');
    if (banner) banner.hidden = isSupabaseConfigured();
    const verifyNonce = initFormNonce(form);

    form.addEventListener('submit', event => {
        event.preventDefault();
        void run(async () => {
            verifyNonce();
            const f = event.currentTarget.elements;
            const btn = form.querySelector('button[type="submit"]');
            if (btn) {
                btn.disabled = true;
                btn.textContent = '登入中…';
            }
            try {
                const loginRes = await signInWithAccountId({ identifier: f.identifier.value, password: f.password.value });
                const targetHash = loginRes.userProfile?.role === 'admin' ? '#admin' : getRedirectTarget();
                location.href = `index.html${targetHash}`;
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = '登入';
                }
            }
        });
    });
}

initLoginPage();
