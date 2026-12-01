#!/usr/bin/env node
/* =============================================
   Vngroup Tourist - enquiry service
   ---------------------------------------------
   Receives the contact, booking and "plan my trip" forms, so a
   visitor's request reaches the team without depending on the
   visitor's email app.

     POST /api/inquiry     store a request, then notify the team
     GET  /api/health      is the service up and can it write
     GET  /admin/          list of requests (password protected)
     GET  /admin/leads.csv the same as a spreadsheet

   Requests are appended to <DATA_DIR>/leads.jsonl, one JSON object per
   line, so nothing is lost if notifications are not set up or fail.

   Settings (environment, normally /code/vngt-ib/.env):
     PORT, HOST              listen address (default 127.0.0.1:3100)
     DATA_DIR                where leads.jsonl lives (default ./.data)
     ADMIN_USER              admin login (default "admin")
     ADMIN_PASSWORD_HASH     set with deploy/set-admin-password.sh; no admin page without it
     SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, NOTIFY_EMAIL
                             email the team and send the visitor a confirmation
     TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
                             post new requests to a Telegram chat
     STATIC_DIR              local development only: also serve the built site
   ============================================= */

import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || '.data');
const LEADS = path.join(DATA_DIR, 'leads.jsonl');
const SITE_URL = (process.env.SITE_URL || 'https://vngrouptourist.com').replace(/\/+$/, '');
const STATIC_DIR = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : '';

const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- What a request may contain ---------- */

// field -> max length. Anything else sent is ignored.
const FIELDS = {
    type: 20, name: 120, email: 160, phone: 40, country: 80,
    date: 20, adults: 3, children: 3, trip_length: 40, budget: 60, hotel_level: 40,
    destinations: 400, interests: 400, topic: 80,
    tour_id: 12, tour: 200, tour_link: 300, hotel: 200, message: 4000,
    page: 300, referrer: 300, landing: 300,
    utm_source: 150, utm_medium: 150, utm_campaign: 150, utm_term: 150, utm_content: 150, gclid: 150, fbclid: 150,
};
const TYPES = {
    booking: 'Booking request',
    custom: 'Plan my trip',
    contact: 'Contact message',
};
const LABELS = {
    type: 'Type', name: 'Name', email: 'Email', phone: 'Phone / WhatsApp', country: 'Country',
    tour: 'Tour', tour_link: 'Tour page', date: 'Date', adults: 'Adults', children: 'Children',
    trip_length: 'Trip length', destinations: 'Destinations', interests: 'Interests',
    hotel_level: 'Hotels', budget: 'Budget per person', hotel: 'Hotel / pick-up', topic: 'About',
    message: 'Message', page: 'Sent from', landing: 'First page', referrer: 'Came from',
    utm_source: 'utm_source', utm_medium: 'utm_medium', utm_campaign: 'utm_campaign',
};
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

function clean(body) {
    const out = {};
    for (const [k, max] of Object.entries(FIELDS)) {
        let v = body[k];
        if (Array.isArray(v)) v = v.join(', ');
        if (v == null) continue;
        v = String(v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
        if (v) out[k] = v.slice(0, max);
    }
    return out;
}

function validate(lead) {
    if (!TYPES[lead.type]) return 'Unknown form.';
    if (!lead.name) return 'Please enter your name.';
    if (!lead.email && !lead.phone) return 'Please give us an email address or a phone/WhatsApp number.';
    if (lead.email && !EMAIL_RE.test(lead.email)) return 'Please check your email address.';
    if (lead.type !== 'contact' && !lead.date) return 'Please choose a date.';
    if (lead.type === 'contact' && !lead.message) return 'Please write a message.';
    return '';
}

/* ---------- Abuse limits ---------- */

const hits = new Map();
// true when this key has been seen more than `max` times in `windowMs`
function limited(key, max, windowMs) {
    const now = Date.now();
    const list = (hits.get(key) || []).filter(t => now - t < windowMs);
    list.push(now);
    hits.set(key, list);
    return list.length > max;
}
setInterval(() => {
    const now = Date.now();
    for (const [k, list] of hits) if (!list.some(t => now - t < 3600_000)) hits.delete(k);
}, 600_000).unref();

/* ---------- Storage ---------- */

async function store(lead) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.appendFile(LEADS, JSON.stringify(lead) + '\n', { mode: 0o600 });
}

async function readLeads() {
    if (!existsSync(LEADS)) return [];
    const text = await fs.readFile(LEADS, 'utf8');
    return text.split('\n').filter(Boolean).map(l => {
        try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
}

/* ---------- Notifications ---------- */

const vnTime = iso => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh' });

function summary(lead) {
    return Object.keys(LABELS)
        .filter(k => lead[k] && k !== 'type')
        .map(k => (k === 'message' ? `\n${LABELS[k]}:\n${lead[k]}\n` : `${LABELS[k]}: ${lead[k]}`))
        .join('\n');
}

const emailReady = () => process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS;
const telegramReady = () => process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID;

let transport = null;
async function mailer() {
    if (!transport) {
        const nodemailer = (await import('nodemailer')).default;
        const port = Number(process.env.SMTP_PORT || 465);
        transport = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure: port === 465,
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });
    }
    return transport;
}

async function notify(lead) {
    const title = `${TYPES[lead.type]} - ${lead.name}${lead.tour ? ' - ' + lead.tour : ''}`;
    const text = `${title}\nReceived ${vnTime(lead.received_at)} (Vietnam time), ref ${lead.id}\n\n${summary(lead)}\n\nAll requests: ${SITE_URL}/admin/`;
    const jobs = [];

    if (emailReady()) {
        const from = process.env.SMTP_FROM || process.env.SMTP_USER;
        jobs.push(mailer().then(t => t.sendMail({
            from,
            to: process.env.NOTIFY_EMAIL || process.env.SMTP_USER,
            replyTo: lead.email || undefined,
            subject: `[Website] ${title}`,
            text,
        })));
        // Confirmation for the visitor, so they know it arrived.
        if (lead.email) {
            jobs.push(mailer().then(t => t.sendMail({
                from,
                to: lead.email,
                subject: 'We have received your request - Vngroup Tourist',
                text: `Hi ${lead.name},\n\nThank you for contacting Vngroup Tourist. We have received your request `
                    + `(ref ${lead.id}) and our team will reply within 24 hours, Monday to Saturday.\n\n`
                    + `What you sent us:\n\n${summary({ ...lead, page: '', landing: '', referrer: '', utm_source: '', utm_medium: '', utm_campaign: '' })}\n\n`
                    + `If anything is urgent, call our hotline +84 818 002 728 or message us on WhatsApp/Zalo at +84 931 867 376, or reply to this email.\n\n`
                    + `Vngroup Tourist\n93/8 Pham Van Hai, Tan Son Hoa Ward, Ho Chi Minh City, Vietnam\n${SITE_URL}\n`,
            })));
        }
    }
    if (telegramReady()) {
        jobs.push(fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), disable_web_page_preview: true }),
        }).then(r => { if (!r.ok) throw new Error('Telegram HTTP ' + r.status); }));
    }
    const results = await Promise.allSettled(jobs);
    results.filter(r => r.status === 'rejected').forEach(r => log('notify failed', lead.id, r.reason?.message || r.reason));
}

/* ---------- Admin ---------- */

function checkPassword(header) {
    const stored = process.env.ADMIN_PASSWORD_HASH || '';
    const [scheme, salt, hash] = stored.split(':');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const m = /^Basic (.+)$/.exec(header || '');
    if (!m) return false;
    const decoded = Buffer.from(m[1], 'base64').toString();
    const i = decoded.indexOf(':');
    const user = decoded.slice(0, i), pass = decoded.slice(i + 1);
    if (user !== (process.env.ADMIN_USER || 'admin')) return false;
    const got = crypto.scryptSync(pass, Buffer.from(salt, 'hex'), 64);
    const want = Buffer.from(hash, 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function adminPage(leads, filter) {
    const shown = leads.filter(l => !filter || l.type === filter).reverse();
    const count = t => leads.filter(l => l.type === t).length;
    const tab = (t, label) => `<a href="/admin/${t ? '?type=' + t : ''}" class="${(filter || '') === t ? 'on' : ''}">${label}</a>`;
    const rows = shown.slice(0, 500).map(l => `
      <tr>
        <td class="nowrap">${h(vnTime(l.received_at))}<br><span class="muted">${h(l.id)}</span></td>
        <td><span class="tag ${h(l.type)}">${h(TYPES[l.type] || l.type)}</span></td>
        <td><strong>${h(l.name)}</strong><br>${l.email ? `<a href="mailto:${h(l.email)}">${h(l.email)}</a><br>` : ''}${l.phone ? `<a href="tel:${h(l.phone)}">${h(l.phone)}</a><br>` : ''}<span class="muted">${h(l.country)}</span></td>
        <td>${l.tour_link ? `<a href="${h(l.tour_link)}" target="_blank" rel="noopener">${h(l.tour)}</a>` : h(l.tour || l.topic || '')}
            ${l.date ? `<br>Date: ${h(l.date)}` : ''}${l.adults ? `<br>Adults: ${h(l.adults)}` : ''}${l.children ? `, children: ${h(l.children)}` : ''}
            ${l.trip_length ? `<br>Length: ${h(l.trip_length)}` : ''}${l.budget ? `<br>Budget: ${h(l.budget)}` : ''}${l.hotel_level ? `<br>Hotels: ${h(l.hotel_level)}` : ''}
            ${l.destinations ? `<br>Where: ${h(l.destinations)}` : ''}${l.interests ? `<br>Likes: ${h(l.interests)}` : ''}${l.hotel ? `<br>Pick-up: ${h(l.hotel)}` : ''}</td>
        <td class="msg">${h(l.message)}</td>
        <td class="muted small">${h(l.page)}${l.utm_source ? `<br>${h(l.utm_source)} / ${h(l.utm_medium || '')} / ${h(l.utm_campaign || '')}` : ''}${l.referrer ? `<br>${h(l.referrer)}` : ''}</td>
      </tr>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Website requests | Vngroup Tourist</title>
<style>
 :root{--red:#BC342E;--ink:#2A2622;--muted:#8A8078;--line:#E8DDD2;--bg:#FAF6F1}
 body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:var(--bg)}
 header{padding:20px 24px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
 h1{margin:0;font-size:20px} nav a{margin-right:6px;padding:6px 12px;border-radius:999px;text-decoration:none;color:var(--ink);background:#fff;border:1px solid var(--line)}
 nav a.on{background:var(--red);color:#fff;border-color:var(--red)} .btn{background:var(--ink);color:#fff;padding:8px 14px;border-radius:999px;text-decoration:none}
 .wrap{overflow-x:auto;padding:0 24px 40px} table{border-collapse:collapse;width:100%;background:#fff;min-width:980px}
 th,td{text-align:left;vertical-align:top;padding:10px 12px;border-bottom:1px solid var(--line)} th{background:#F5EFE8;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
 .muted{color:var(--muted)} .small{font-size:12px} .nowrap{white-space:nowrap} .msg{white-space:pre-wrap;max-width:360px}
 .tag{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:#EFE7DD}
 .tag.booking{background:#FCEFED;color:#8A221D} .tag.custom{background:#E8F5EF;color:#145440}
 a{color:var(--red)} .empty{padding:40px;text-align:center;color:var(--muted)}
</style></head><body>
<header><h1>Website requests</h1>
<nav>${tab('', `All (${leads.length})`)}${tab('booking', `Booking (${count('booking')})`)}${tab('custom', `Plan my trip (${count('custom')})`)}${tab('contact', `Contact (${count('contact')})`)}</nav>
<a class="btn" href="/admin/leads.csv">Download CSV</a></header>
<div class="wrap">${shown.length ? `<table><thead><tr><th>Received (VN)</th><th>Type</th><th>Customer</th><th>Trip</th><th>Message</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">No requests yet.</div>'}</div>
</body></html>`;
}

function csv(leads) {
    const cols = ['id', 'received_at', 'type', ...Object.keys(FIELDS).filter(k => k !== 'type')];
    const cell = v => {
        const s = String(v == null ? '' : v);
        // Keep spreadsheet apps from running a cell as a formula ("+44 ..." phone numbers too);
        // a leading tab is invisible, unlike an apostrophe.
        const safe = /^[=+\-@]/.test(s) ? '\t' + s : s;
        return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return '﻿' + [cols.join(','), ...leads.map(l => cols.map(c => cell(c === 'received_at' ? vnTime(l[c]) : l[c])).join(','))].join('\r\n');
}

/* ---------- HTTP ---------- */

function send(res, status, body, headers = {}) {
    const isText = typeof body === 'string';
    res.writeHead(status, {
        'Content-Type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers,
    });
    res.end(isText ? body : JSON.stringify(body));
}

function readBody(req, limit = 32 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const clientIp = req => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');

async function inquiry(req, res) {
    const ip = clientIp(req);
    if (limited('post:' + ip, 6, 10 * 60_000)) return send(res, 429, { ok: false, error: 'Too many requests. Please try again in a few minutes.' });

    let body;
    try {
        const raw = await readBody(req);
        body = /json/.test(req.headers['content-type'] || '') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    } catch (e) {
        return send(res, e.status || 400, { ok: false, error: 'Could not read the form.' });
    }

    // Bots fill the hidden "website" field or post within a second or two of loading
    // the page. They get the normal answer, and nothing is stored.
    const elapsed = Number(body.elapsed || 0);
    if (body.website || (elapsed && elapsed < 2500)) {
        log('dropped likely spam', ip);
        return send(res, 200, { ok: true, id: 'L0' });
    }

    const lead = clean(body);
    const problem = validate(lead);
    if (problem) return send(res, 400, { ok: false, error: problem });

    lead.id = 'L' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
    lead.received_at = new Date().toISOString();
    try {
        await store(lead);
    } catch (e) {
        log('store failed', e.message);
        return send(res, 500, { ok: false, error: 'Could not save your request.' });
    }
    log('lead', lead.id, lead.type);
    send(res, 200, { ok: true, id: lead.id });
    notify(lead).catch(e => log('notify crashed', e.message));
}

async function admin(req, res, url) {
    const ip = clientIp(req);
    if (!process.env.ADMIN_PASSWORD_HASH) return send(res, 503, 'Admin login is not set up yet. Run deploy/set-admin-password.sh on the server.');
    if (limited('admin-fail:' + ip, 10, 15 * 60_000) && !checkPassword(req.headers.authorization)) {
        return send(res, 429, 'Too many attempts. Try again later.');
    }
    if (!checkPassword(req.headers.authorization)) {
        return send(res, 401, 'Login required.', { 'WWW-Authenticate': 'Basic realm="Vngroup requests", charset="UTF-8"' });
    }
    hits.delete('admin-fail:' + ip);
    const leads = await readLeads();
    const noindex = { 'X-Robots-Tag': 'noindex, nofollow' };
    if (url.pathname === '/admin/leads.csv') {
        return send(res, 200, csv(leads), {
            ...noindex,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="vngt-requests-${new Date().toISOString().slice(0, 10)}.csv"`,
        });
    }
    const filter = TYPES[url.searchParams.get('type')] ? url.searchParams.get('type') : '';
    return send(res, 200, adminPage(leads, filter), { ...noindex, 'Content-Type': 'text/html; charset=utf-8' });
}

// Local development: serve the built site from the same port.
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
    '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.xml': 'text/xml', '.txt': 'text/plain', '.ico': 'image/x-icon' };
function serveStatic(res, url) {
    let file = path.join(STATIC_DIR, decodeURIComponent(url.pathname));
    if (!file.startsWith(STATIC_DIR)) return send(res, 403, 'Forbidden');
    if (existsSync(file) && statSync(file).isDirectory()) {
        if (!url.pathname.endsWith('/')) return send(res, 301, '', { Location: url.pathname + '/' + url.search });
        file = path.join(file, 'index.html');
    }
    let status = 200;
    if (!existsSync(file)) { status = 404; file = path.join(STATIC_DIR, '404.html'); }
    res.writeHead(status, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
        if (url.pathname === '/api/inquiry') {
            if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' }, { Allow: 'POST' });
            return await inquiry(req, res);
        }
        if (url.pathname === '/api/health') {
            let writable = true;
            try { await fs.mkdir(DATA_DIR, { recursive: true }); await fs.access(DATA_DIR, fs.constants.W_OK); } catch { writable = false; }
            return send(res, 200, { ok: writable, email: !!emailReady(), telegram: !!telegramReady(), admin: !!process.env.ADMIN_PASSWORD_HASH });
        }
        if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(req, res, url);
        if (STATIC_DIR) return serveStatic(res, url);
        return send(res, 404, { ok: false, error: 'Not found' });
    } catch (e) {
        log('error', e.stack || e.message);
        if (!res.headersSent) send(res, 500, { ok: false, error: 'Server error' });
    }
});

server.listen(PORT, HOST, () => log(`enquiry service on http://${HOST}:${PORT}${STATIC_DIR ? ` (also serving ${STATIC_DIR})` : ''}, data in ${DATA_DIR}`));
