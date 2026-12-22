const NUMBER_FORMAT = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 });
const SVG_NS = 'http://www.w3.org/2000/svg';
const ALLOWED_ICONS = new Set([
    'book', 'search', 'sliders', 'calendar', 'plus', 'x', 'check',
    'download', 'trash', 'arrow', 'back', 'alert', 'info',
]);

export const DAYS = ['', '一', '二', '三', '四', '五', '六', '日'];

export const el = id => document.getElementById(id);

export const formatNumber = value => NUMBER_FORMAT.format(Number(value ?? 0));

export function termLabel(value) {
    const str = String(value ?? '');
    if (str.length < 4) return str;
    return `${str.slice(0, 3)}年${str.endsWith('1') ? '上' : '下'}學期`;
}

export function meetingText({ weekday, day, periods, weeks_text, weeksText, classroom, room }) {
    const d = weekday ?? day;
    const wText = weeks_text ?? weeksText ?? '';
    const rText = classroom ?? room ?? '';
    return `週${DAYS[d] ?? ''} 第${(periods ?? []).join('、')}節${wText ? `（${wText}）` : ''}${rText ? ` · ${rText}` : ''}`;
}

export function node(tag, options = {}, ...children) {
    const element = document.createElement(tag);
    if (typeof options === 'string') {
        element.textContent = options;
        return element;
    }
    const { className, text, attrs, dataset, on } = options;
    if (className) element.className = className;
    if (text !== undefined) element.textContent = String(text);
    if (attrs) {
        for (const [key, val] of Object.entries(attrs)) {
            if (val !== undefined && val !== null && val !== false) {
                element.setAttribute(key, val === true ? '' : String(val));
            }
        }
    }
    if (dataset) {
        for (const [key, val] of Object.entries(dataset)) {
            if (val !== undefined && val !== null) element.dataset[key] = String(val);
        }
    }
    if (on) {
        for (const [eventName, handler] of Object.entries(on)) {
            element.addEventListener(eventName, handler);
        }
    }
    for (const child of children) {
        if (child === null || child === undefined || child === false) continue;
        element.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return element;
}

export function iconSvg(name) {
    const safeName = ALLOWED_ICONS.has(name) ? name : 'info';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `assets/icons.svg#${safeName}`);
    svg.append(use);
    return svg;
}

export function optionEl(value, label = value, selected = false) {
    return new Option(label, value, false, selected);
}

export function openDialog(id) {
    const dialog = el(id);
    if (dialog && !dialog.open) dialog.showModal();
}

let spreadsheetPromise = null;

export function loadSpreadsheet() {
    if (globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
    if (spreadsheetPromise) return spreadsheetPromise;
    spreadsheetPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'assets/vendor/spreadsheet-file-reader.min.js';
        script.async = true;
        script.addEventListener('load', () => {
            if (globalThis.XLSX) {
                resolve(globalThis.XLSX);
            } else {
                spreadsheetPromise = null;
                reject(new Error('試算表元件載入失敗，請重新整理頁面。'));
            }
        });
        script.addEventListener('error', () => {
            spreadsheetPromise = null;
            reject(new Error('無法載入試算表元件，請檢查網路後重試。'));
        });
        document.head.append(script);
    });
    return spreadsheetPromise;
}

export function downloadFile(bytes, filename, mimeType = 'application/vnd.ms-excel') {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function askConfirm(title, message, confirmLabel = '確認') {
    const dialog = el('confirm-dialog');
    if (!dialog) return Promise.resolve(false);
    el('confirm-dialog-title').textContent = title;
    el('confirm-dialog-message').textContent = message;
    const okBtn = el('confirm-dialog-ok');
    okBtn.textContent = confirmLabel;

    return new Promise(resolve => {
        const cleanup = result => {
            dialog.removeEventListener('close', onClose);
            okBtn.removeEventListener('click', onConfirm);
            if (dialog.open) dialog.close();
            resolve(result);
        };
        const onConfirm = () => cleanup(true);
        const onClose = () => cleanup(false);
        okBtn.addEventListener('click', onConfirm);
        dialog.addEventListener('close', onClose);
        dialog.showModal();
    });
}

const CSRF_STORAGE_KEY = 'classpro:auth:nonce';

export function issueFormCsrfToken(form, { rotate = false } = {}) {
    const input = form?.elements?.csrf_token;
    if (!input) return;
    let nonce = rotate ? '' : (sessionStorage.getItem(CSRF_STORAGE_KEY) || '');
    if (!nonce) {
        nonce = crypto.randomUUID();
        sessionStorage.setItem(CSRF_STORAGE_KEY, nonce);
    }
    input.value = nonce;
}

export function verifyFormCsrfToken(form) {
    const input = form?.elements?.csrf_token;
    if (!input) return;
    const expected = sessionStorage.getItem(CSRF_STORAGE_KEY);
    if (!expected || input.value !== expected) {
        throw new Error('表單驗證逾時，請重新整理頁面。');
    }
}
