// Connections and publishing: Instagram + Facebook (Meta Graph API) and X. LinkedIn waits for the API approval.
// Tokens are stored in D1 `settings` encrypted with a key derived from ADMIN_PASSWORD (AES-GCM), so a read of the
// table shows no usable token. Changing ADMIN_PASSWORD means connecting the networks again.

import { esc, text, redirect, page, NETS, BRANDS } from './index.js';

const GRAPH = 'https://graph.facebook.com/v23.0';
const FB_DIALOG = 'https://www.facebook.com/v23.0/dialog/oauth';
const X_API = 'https://api.x.com';
const X_AUTHORIZE = 'https://x.com/i/oauth2/authorize';
// OAuth 2.0 client of the X app «2115592983957651923blokvolt» (pay-per-use balance is on @blokvolt); public client, PKCE
export const X_CLIENT_ID = 'X0o4Z1FseWdOQ05Ha181aUFDMlM6MTpjaQ';
const X_SCOPES = 'tweet.read tweet.write users.read media.write offline.access';
export const DEFAULT_META_APP_ID = '1137932408927121';
// Facebook Login for Business configuration «soc-pipeline objave» (user token; 6 permissions below), made 04.12.2026
export const DEFAULT_META_CONFIG_ID = '1687685009808394';
const META_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'business_management',
  'instagram_basic', 'instagram_content_publish'];
const SPACING_H = 3;        // at most one post per brand and network every 3 hours (spreads a backlog)
const QUIET = [23, 8];      // no automatic posts from 23:00 to 08:00 Belgrade time (a late backlog waits for the morning)
const MAX_TRIES = 3;        // per post and network, then it waits for a look on the page
const RETRY_MIN = 20;       // minutes between tries

const base = env => (env.GRAPH_BASE || GRAPH);
const xbase = env => (env.X_BASE || X_API);

// ---------- settings + encryption ----------

export async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}
export async function setSetting(env, key, value) {
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now')) " +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(key, value).run();
}
async function delSetting(env, key) { await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run(); }

async function aesKey(env) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.ADMIN_PASSWORD), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('soc-pipeline/tokens/v1'), info: new Uint8Array() },
    raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const b64url = u8 => b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function putSecret(env, key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), new TextEncoder().encode(JSON.stringify(obj))));
  await setSetting(env, key, 'v1:' + b64(iv) + ':' + b64(ct));
}
export async function getSecret(env, key) {
  const v = await getSetting(env, key);
  if (!v || !v.startsWith('v1:')) return null;
  const [, iv, ct] = v.split(':');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env), unb64(ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch { return null; }   // password changed: treat as not connected
}

// ---------- time ----------

// 'YYYY-MM-DDTHH:MM' in Europe/Belgrade -> epoch ms
export function belgradeToMs(slot) {
  const m = String(slot || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const g = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const shown = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute);
  return guess - (shown - guess);
}
const fmtBg = ms => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

// ---------- Meta ----------

async function graph(env, path, params, method = 'GET') {
  const u = new URL(base(env) + path);
  let init = { method };
  if (method === 'GET') for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
  else init.body = new URLSearchParams(params);
  const r = await fetch(u, init);
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (!r.ok || j.error) {
    const e = new Error((j.error && (j.error.error_user_msg || j.error.message)) || ('HTTP ' + r.status));
    e.code = j.error && j.error.code;
    throw e;
  }
  return j;
}

function brandOf(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('evolako')) return 'evo';
  if (n.includes('blokvolt') || n.includes('blok volt')) return 'bv';
  return null;
}

// A user token (any length) -> long-lived user token -> page tokens (they do not expire) + linked Instagram accounts.
async function connectMetaWithUserToken(env, userToken) {
  const app = await getSecret(env, 'meta_app') || {};
  let long = userToken;
  if (app.secret) {
    try {
      const x = await graph(env, '/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: app.id || DEFAULT_META_APP_ID,
        client_secret: app.secret, fb_exchange_token: userToken });
      long = x.access_token || userToken;
    } catch { /* already long-lived or no secret: use as is */ }
  }
  const pages = await graph(env, '/me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '50', access_token: long });
  const out = { at: new Date().toISOString(), brands: {}, other: [] };
  for (const p of pages.data || []) {
    const b = brandOf(p.name);
    const entry = { page_id: p.id, page_name: p.name, page_token: p.access_token,
      ig_id: p.instagram_business_account && p.instagram_business_account.id,
      ig_username: p.instagram_business_account && p.instagram_business_account.username };
    if (b && !out.brands[b]) out.brands[b] = entry; else out.other.push(p.name);
  }
  await putSecret(env, 'meta_conn', out);
  return out;
}

async function publishMeta(env, post, net, conn, state = {}) {
  const a = conn.brands[post.brand];
  if (!a) throw new Error('страница ' + BRANDS[post.brand] + ' не подключена');
  const caps = JSON.parse(post.captions || '{}');
  const img = env.PUBLIC_BASE + '/m/' + post.img_feed;
  if (net === 'fb') {
    const r = await graph(env, '/' + a.page_id + '/photos', { url: img, caption: caps.fb || caps.ig || '', alt_text_custom: post.alt_feed || '',
      access_token: a.page_token }, 'POST');
    const pid = r.post_id || r.id;
    return { id: pid, url: 'https://www.facebook.com/' + pid };
  }
  if (!a.ig_id) throw new Error('к странице ' + a.page_name + ' не привязан Instagram');
  // Instagram processes the image first: reuse a container from an earlier try (they live 24 h), wait up to ~12 s for it
  let cid = state.container && state.container_at && Date.now() - Date.parse(state.container_at) < 20 * 3600000 ? state.container : null;
  if (!cid) {
    const params = { image_url: img, caption: caps.ig || '', alt_text: post.alt_feed || '', access_token: a.page_token };
    let c;
    try { c = await graph(env, '/' + a.ig_id + '/media', params, 'POST'); }
    catch (e) { if (/alt_text/i.test(e.message)) { delete params.alt_text; c = await graph(env, '/' + a.ig_id + '/media', params, 'POST'); } else throw e; }
    cid = c.id;
  }
  let st = '';
  for (let i = 0; i < 6; i++) {
    try { st = (await graph(env, '/' + cid, { fields: 'status_code', access_token: a.page_token })).status_code || ''; } catch { st = ''; }
    if (st === 'FINISHED' || st === 'ERROR' || st === 'EXPIRED') break;
    await new Promise(r => setTimeout(r, 2000));
  }
  if (st === 'ERROR' || st === 'EXPIRED') { const e = new Error('Instagram не принял картинку (' + st + ')'); throw e; }
  if (st !== 'FINISHED') { const e = new Error('Instagram ещё обрабатывает картинку, следующая попытка через 20 минут'); e.container = cid; throw e; }
  const p = await graph(env, '/' + a.ig_id + '/media_publish', { creation_id: cid, access_token: a.page_token }, 'POST');
  let url = '';
  try { url = (await graph(env, '/' + p.id, { fields: 'permalink', access_token: a.page_token })).permalink || ''; } catch { /* link is optional */ }
  return { id: p.id, url };
}

// ---------- X (OAuth 1.0a, user context) ----------

const pct = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export async function oauth1Header(method, url, params, consumer, token) {
  const o = { oauth_consumer_key: consumer.key, oauth_nonce: crypto.randomUUID().replace(/-/g, ''), oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0' };
  if (token && token.token) o.oauth_token = token.token;
  Object.assign(o, params.oauth || {});
  return signOauth1(method, url, { ...o }, params.query || {}, consumer.secret, (token && token.secret) || '');
}

// exported for the test with the example of the X docs
export async function signOauth1(method, url, oauth, query, consumerSecret, tokenSecret) {
  const all = { ...query, ...oauth };
  const u = new URL(url);
  for (const [k, v] of u.searchParams) all[k] = v;
  const norm = Object.keys(all).map(k => [pct(k), pct(all[k])]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => k + '=' + v).join('&');
  const baseStr = method.toUpperCase() + '&' + pct(u.origin + u.pathname) + '&' + pct(norm);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pct(consumerSecret) + '&' + pct(tokenSecret)),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(baseStr))));
  oauth.oauth_signature = sig;
  return 'OAuth ' + Object.keys(oauth).sort().map(k => pct(k) + '="' + pct(oauth[k]) + '"').join(', ');
}

async function xFetch(env, method, path, consumer, token, { query, oauth, body, form } = {}) {
  const url = new URL(xbase(env) + path);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const auth = await oauth1Header(method, url.toString(), { oauth, query: form || {} }, consumer, token);
  const init = { method, headers: { authorization: auth } };
  if (form) { init.body = new URLSearchParams(form); init.headers['content-type'] = 'application/x-www-form-urlencoded'; }
  else if (body instanceof FormData) init.body = body;
  else if (body) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const r = await fetch(url, init);
  const t = await r.text();
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try { const j = JSON.parse(t); msg = j.detail || j.title || (j.errors && j.errors[0] && (j.errors[0].message || j.errors[0].detail)) || msg; }
    catch { if (!/^\s*</.test(t)) msg += ' ' + t.slice(0, 160); }
    console.warn('x', method, path, r.status, t.slice(0, 300));
    throw new Error(msg);
  }
  return t;
}

// OAuth 2.0 user token: refreshed when it has less than 5 minutes left (X rotates the refresh token every time)
async function x2Token(env, brand) {
  const conn = await getSecret(env, 'x_conn') || {};
  const acc = conn[brand];
  if (!acc || acc.kind !== 'oauth2') throw new Error('X ' + BRANDS[brand] + ' не подключён');
  if (acc.exp - Date.now() > 5 * 60000) return acc;
  const r = await fetch(xbase(env) + '/2/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: acc.refresh, client_id: X_CLIENT_ID }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('X: токен не обновился (' + (j.error_description || j.error || r.status) + '), подключи заново');
  conn[brand] = { ...acc, access: j.access_token, refresh: j.refresh_token || acc.refresh, exp: Date.now() + (j.expires_in || 7200) * 1000 };
  await putSecret(env, 'x_conn', conn);
  return conn[brand];
}

async function x2Fetch(env, token, path, body) {
  const init = { method: 'POST', headers: { authorization: 'Bearer ' + token } };
  if (body instanceof FormData) init.body = body;
  else { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const r = await fetch(xbase(env) + path, init);
  const t = await r.text();
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try { const j = JSON.parse(t); msg = j.detail || j.title || (j.errors && j.errors[0] && (j.errors[0].message || j.errors[0].detail)) || msg; } catch { /* html */ }
    console.warn('x2', path, r.status, t.slice(0, 300));
    throw new Error(msg);
  }
  return JSON.parse(t || '{}');
}

async function publishX2(env, post) {
  const acc = await x2Token(env, post.brand);
  const caps = JSON.parse(post.captions || '{}');
  const obj = await env.MEDIA.get(post.img_wide || post.img_feed);
  if (!obj) throw new Error('нет картинки в R2');
  const fd = new FormData();
  fd.append('media', new Blob([await obj.arrayBuffer()], { type: 'image/jpeg' }), 'post.jpg');
  fd.append('media_category', 'tweet_image');
  const up = await x2Fetch(env, acc.access, '/2/media/upload', fd);
  const mediaId = up.data && up.data.id;
  if (!mediaId) throw new Error('X не вернул id картинки');
  if (post.alt_wide) {
    try { await x2Fetch(env, acc.access, '/2/media/metadata', { id: mediaId, metadata: { alt_text: { text: post.alt_wide.slice(0, 1000) } } }); }
    catch (e) { console.warn('x alt text:', e.message); }
  }
  const tw = await x2Fetch(env, acc.access, '/2/tweets', { text: caps.x || '', media: { media_ids: [mediaId] } });
  const id = tw.data && tw.data.id;
  return { id, url: 'https://x.com/' + (acc.screen_name || 'i') + '/status/' + id };
}

async function publishX(env, post, conn) {
  const acc = conn && conn[post.brand];
  if (acc && acc.kind === 'oauth2') return publishX2(env, post);
  const app = await getSecret(env, 'x_app');
  if (!app || !acc) throw new Error('X ' + BRANDS[post.brand] + ' не подключён');
  const consumer = { key: app.key, secret: app.secret };
  const token = { token: acc.token, secret: acc.secret };
  const caps = JSON.parse(post.captions || '{}');
  const obj = await env.MEDIA.get(post.img_wide || post.img_feed);
  if (!obj) throw new Error('нет картинки в R2');
  const fd = new FormData();
  fd.append('media', new Blob([await obj.arrayBuffer()], { type: 'image/jpeg' }), 'post.jpg');
  fd.append('media_category', 'tweet_image');
  const up = JSON.parse(await xFetch(env, 'POST', '/2/media/upload', consumer, token, { body: fd }));
  const mediaId = up.data && up.data.id;
  if (!mediaId) throw new Error('X не вернул id картинки');
  if (post.alt_wide) {
    try { await xFetch(env, 'POST', '/2/media/metadata', consumer, token, { body: { id: mediaId, metadata: { alt_text: { text: post.alt_wide.slice(0, 1000) } } } }); }
    catch (e) { console.warn('x alt text:', e.message); }
  }
  const tw = JSON.parse(await xFetch(env, 'POST', '/2/tweets', consumer, token, { body: { text: caps.x || '', media: { media_ids: [mediaId] } } }));
  const id = tw.data && tw.data.id;
  return { id, url: 'https://x.com/' + (acc.screen_name || 'i') + '/status/' + id };
}

// ---------- scheduler ----------

export async function runScheduler(env, now = Date.now()) {
  if ((await getSetting(env, 'publishing')) !== 'on') return { skipped: 'off' };
  const meta = await getSecret(env, 'meta_conn');
  const x = await getSecret(env, 'x_conn');
  // a network counts for a brand only when that brand's account is connected (nothing is tried, nothing is counted)
  const ready = (brand, net) => net === 'ig' ? !!(meta && meta.brands[brand] && meta.brands[brand].ig_id)
    : net === 'fb' ? !!(meta && meta.brands[brand]) : net === 'x' ? !!(x && x[brand]) : false;
  // one run at a time: a lock row in settings, taken atomically, stale after 10 minutes
  const lock = await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('sched_lock', ?1, strftime('%Y-%m-%dT%H:%M:%SZ','now')) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(settings.value AS INTEGER) < ?2")
    .bind(String(now), now - 10 * 60000).run();
  if (!lock.meta || lock.meta.changes !== 1) return { skipped: 'locked' };
  try { return await runLocked(env, now, meta, x, ready); }
  finally { await delSetting(env, 'sched_lock'); }
}

async function runLocked(env, now, meta, x, ready) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', hourCycle: 'h23' }).format(new Date(now)));
  if (h >= QUIET[0] || h < QUIET[1]) return { skipped: 'night' };
  const { results } = await env.DB.prepare("SELECT * FROM posts WHERE status IN ('approved','error') ORDER BY slot, sort").all();
  // last publish time per brand+network (for the spacing)
  const last = {};
  const { results: pubd } = await env.DB.prepare("SELECT brand, published FROM posts WHERE published <> '{}'").all();
  for (const r of pubd) {
    const p = JSON.parse(r.published || '{}');
    for (const [n, v] of Object.entries(p)) if (v && v.id && v.at) last[r.brand + n] = Math.max(last[r.brand + n] || 0, Date.parse(v.at));
  }
  for (const post of results) {
    const due = belgradeToMs(post.slot);
    if (!(due <= now)) continue;
    const pub = JSON.parse(post.published || '{}');
    const nets = JSON.parse(post.networks || '[]');
    for (const net of nets) {
      if (!ready(post.brand, net)) continue;
      const s = pub[net] || {};
      if (s.id) continue;
      if ((s.tries || 0) >= MAX_TRIES) continue;
      if (s.last_try && now - Date.parse(s.last_try) < RETRY_MIN * 60000) continue;
      if (last[post.brand + net] && now - last[post.brand + net] < SPACING_H * 3600000) continue;
      // one publish per run keeps every run small
      await publishOne(env, post, net, meta, x, now);
      return { post: post.id, net };
    }
  }
  return { idle: true };
}

async function publishOne(env, post, net, meta, x, now) {
  const pub = JSON.parse(post.published || '{}');
  const nets = JSON.parse(post.networks || '[]');
  const s = pub[net] || {};
  try {
    const r = net === 'x' ? await publishX(env, post, x) : await publishMeta(env, post, net, meta, s);
    pub[net] = { id: r.id, url: r.url, at: new Date(now).toISOString() };
  } catch (e) {
    pub[net] = { ...s, tries: (s.tries || 0) + 1, last_try: new Date(now).toISOString(), error: String(e.message || e).slice(0, 300) };
    if (e.container) { pub[net].container = e.container; pub[net].container_at = s.container === e.container ? s.container_at : new Date(now).toISOString(); }
  }
  const done = nets.filter(n => n !== 'li').every(n => pub[n] && pub[n].id);
  const failed = nets.some(n => pub[n] && !pub[n].id && (pub[n].tries || 0) >= MAX_TRIES);
  const status = done ? 'published' : failed ? 'error' : post.status === 'error' ? 'approved' : post.status;
  await env.DB.prepare("UPDATE posts SET published = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?")
    .bind(JSON.stringify(pub), status, post.id).run();
  return pub[net];
}

// «Выложить сейчас» on a card: one approved post to one network, now, whatever the slot and the switch say
async function publishNow(env, id, net) {
  const post = await env.DB.prepare("SELECT * FROM posts WHERE id = ? AND status IN ('approved','error')").bind(id).first();
  if (!post) return 'Пост не одобрен или уже вышел.';
  if (!JSON.parse(post.networks || '[]').includes(net) || net === 'li') return 'Эта сеть не для этого поста.';
  const pub = JSON.parse(post.published || '{}');
  if (pub[net] && pub[net].id) return 'Уже вышел в ' + NETS[net] + '.';
  const meta = await getSecret(env, 'meta_conn'), x = await getSecret(env, 'x_conn');
  if ((net === 'x' && !(x && x[post.brand])) || (net !== 'x' && !(meta && meta.brands[post.brand]))) return NETS[net] + ' ' + BRANDS[post.brand] + ' не подключён.';
  const now = Date.now();
  const lock = await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('sched_lock', ?1, strftime('%Y-%m-%dT%H:%M:%SZ','now')) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(settings.value AS INTEGER) < ?2")
    .bind(String(now), now - 10 * 60000).run();
  if (!lock.meta || lock.meta.changes !== 1) return 'Сейчас идёт другая публикация, попробуй через минуту.';
  try {
    const r = await publishOne(env, post, net, meta, x, now);
    return r.id ? 'Вышел в ' + NETS[net] + '.' : NETS[net] + ': ' + r.error;
  } finally { await delSetting(env, 'sched_lock'); }
}

// ---------- connections page + OAuth flows ----------

export async function connectionsPage(env, url, msg) {
  const meta = await getSecret(env, 'meta_conn');
  const metaApp = await getSecret(env, 'meta_app');
  const xApp = await getSecret(env, 'x_app');
  const xConn = await getSecret(env, 'x_conn') || {};
  const on = (await getSetting(env, 'publishing')) === 'on';
  const cb = env.PUBLIC_BASE;
  const row = (b) => {
    const a = meta && meta.brands[b];
    return `<li><b>${BRANDS[b]}</b>: ${a ? `Facebook «${esc(a.page_name)}»${a.ig_username ? ` · Instagram @${esc(a.ig_username)}` : ' · <span class="warn">Instagram не привязан к странице</span>'}` : '<span class="warn">не найдено</span>'}</li>`;
  };
  const body = `
<header class="top"><div class="ttl"><h1>Подключения</h1><p class="note"><a href="/">← Посты</a></p></div><a class="out" href="/logout">Выйти</a></header>
<main>
${msg ? `<p class="flash">${esc(msg)}</p>` : ''}
<section class="card one"><h2>Публикация ${on ? '<span class="pill on">включена</span>' : '<span class="pill">выключена</span>'}</h2>
<p class="note">Когда включена, каждые 5 минут выходит один одобренный пост, у которого наступило время: не чаще одного поста в 3 часа на бренд и сеть, ночью (23:00–08:00) ничего не выходит. Пропущенные даты догоняются по одному.</p>
<form method="post" action="/connect/publishing"><input type="hidden" name="on" value="${on ? '0' : '1'}"><button type="submit">${on ? 'Выключить публикацию' : 'Включить публикацию'}</button></form></section>

<section class="card one"><h2>Instagram и Facebook ${meta ? '<span class="pill on">подключено</span>' : '<span class="pill">не подключено</span>'}</h2>
${meta ? `<ul>${row('bv')}${row('evo')}</ul>${meta.other.length ? `<p class="note">Другие страницы (не используются): ${esc(meta.other.join(', '))}</p>` : ''}<p class="note">Подключено ${esc(fmtBg(Date.parse(meta.at)))}.</p>` : ''}
<form method="post" action="/connect/meta-app" class="grid">
<label>App ID<input name="id" value="${esc((metaApp && metaApp.id) || DEFAULT_META_APP_ID)}" inputmode="numeric" autocomplete="off"></label>
<label>App secret ${metaApp && metaApp.secret ? '<small>(сохранён)</small>' : ''}<input name="secret" type="password" autocomplete="off" placeholder="${metaApp && metaApp.secret ? 'оставь пустым, чтобы не менять' : 'вставь из настроек приложения Meta'}"></label>
<button type="submit">Сохранить</button></form>
<p><a class="btn" href="/connect/meta">Подключить Facebook и Instagram</a></p>
<p class="note">Адрес для настроек входа Facebook (Valid OAuth Redirect URIs): <code>${esc(cb)}/connect/meta/callback</code></p></section>

<section class="card one"><h2>X ${Object.keys(xConn).length ? '<span class="pill on">подключено</span>' : '<span class="pill">не подключено</span>'}</h2>
<ul>${Object.keys(BRANDS).map(b => `<li><b>${BRANDS[b]}</b>: ${xConn[b] ? '@' + esc(xConn[b].screen_name) : '<span class="warn">не подключён</span>'} · <a href="/connect/x?brand=${b}">${xConn[b] ? 'переподключить' : 'подключить'}</a></li>`).join('')}</ul>
<form method="post" action="/connect/x-app" class="grid">
<label>API Key (Consumer Key) ${xApp ? '<small>(сохранён)</small>' : ''}<input name="key" autocomplete="off" placeholder="${xApp ? 'оставь пустым, чтобы не менять' : ''}"></label>
<label>API Key Secret ${xApp ? '<small>(сохранён)</small>' : ''}<input name="secret" type="password" autocomplete="off"></label>
<button type="submit">Сохранить</button></form>
<p class="note">Перед «подключить» открой x.com под нужным аккаунтом: X подключит тот аккаунт, который сейчас открыт. Ключи ниже не нужны (вход через OAuth 2.0); они остались для старого способа.</p></section>

<section class="card one"><h2>LinkedIn <span class="pill">ждём одобрения API</span></h2><p class="note">Подключим, когда LinkedIn одобрит заявку «Evolako Objave».</p></section>
</main>`;
  return page('Подключения', body);
}

export async function handleConnect(req, env, url) {
  const p = url.pathname;
  if (req.method === 'POST' && p === '/connect/publishing') {
    const f = await req.formData();
    if (f.get('on') === '1') {
      const meta = await getSecret(env, 'meta_conn'), x = await getSecret(env, 'x_conn');
      if (!meta && !(x && Object.keys(x).length)) return connectionsPage(env, url, 'Сначала подключи хотя бы одну сеть.');
      await setSetting(env, 'publishing', 'on');
    } else await setSetting(env, 'publishing', 'off');
    return redirect('/connect');
  }
  if (req.method === 'POST' && p === '/connect/meta-app') {
    const f = await req.formData();
    const old = await getSecret(env, 'meta_app') || {};
    const id = String(f.get('id') || '').trim() || DEFAULT_META_APP_ID;
    const secret = String(f.get('secret') || '').trim() || old.secret || '';
    if (!/^\d{5,20}$/.test(id) || (secret && !/^[0-9a-f]{32}$/.test(secret))) return connectionsPage(env, url, 'App ID — только цифры, App secret — 32 символа 0–9 и a–f.');
    await putSecret(env, 'meta_app', { id, secret });
    return redirect('/connect');
  }
  if (req.method === 'POST' && p === '/connect/x-app') {
    const f = await req.formData();
    const old = await getSecret(env, 'x_app') || {};
    const key = String(f.get('key') || '').trim() || old.key || '';
    const secret = String(f.get('secret') || '').trim() || old.secret || '';
    if (!key || !secret) return connectionsPage(env, url, 'Нужны оба: API Key и API Key Secret.');
    await putSecret(env, 'x_app', { key, secret });
    return redirect('/connect');
  }
  if (p === '/connect/meta') {
    const app = await getSecret(env, 'meta_app');
    if (!app || !app.secret) return connectionsPage(env, url, 'Сначала сохрани App secret приложения Meta.');
    const state = crypto.randomUUID();
    await setSetting(env, 'oauth_state_meta', state + '|' + Date.now());
    const u = new URL(FB_DIALOG);
    u.searchParams.set('client_id', app.id);
    u.searchParams.set('redirect_uri', env.PUBLIC_BASE + '/connect/meta/callback');
    u.searchParams.set('state', state);
    // Business apps log in with a configuration (its permissions); scope stays as a fallback for other app types
    const cfg = app.config_id || (app.id === DEFAULT_META_APP_ID ? DEFAULT_META_CONFIG_ID : '');
    if (cfg) { u.searchParams.set('config_id', cfg); u.searchParams.set('override_default_response_type', 'true'); }
    else u.searchParams.set('scope', META_SCOPES.join(','));
    u.searchParams.set('response_type', 'code');
    return redirect(u.toString());
  }
  if (p === '/connect/meta/callback') {
    const saved = String(await getSetting(env, 'oauth_state_meta') || '').split('|');
    await delSetting(env, 'oauth_state_meta');
    if (!saved[0] || saved[0] !== url.searchParams.get('state') || Date.now() - Number(saved[1]) > 15 * 60000)
      return connectionsPage(env, url, 'Вход устарел или пришёл не отсюда. Нажми «Подключить» ещё раз.');
    if (url.searchParams.get('error')) return connectionsPage(env, url, 'Meta: ' + (url.searchParams.get('error_description') || url.searchParams.get('error')));
    const app = await getSecret(env, 'meta_app');
    try {
      const t = await graph(env, '/oauth/access_token', { client_id: app.id, client_secret: app.secret,
        redirect_uri: env.PUBLIC_BASE + '/connect/meta/callback', code: url.searchParams.get('code') || '' });
      const out = await connectMetaWithUserToken(env, t.access_token);
      const miss = Object.keys(BRANDS).filter(b => !out.brands[b]);
      return connectionsPage(env, url, miss.length ? 'Подключено, но не найдены страницы: ' + miss.map(b => BRANDS[b]).join(', ') + '. При входе отметь обе страницы и оба Instagram.' : 'Facebook и Instagram подключены.');
    } catch (e) { return connectionsPage(env, url, 'Meta: ' + e.message); }
  }
  if (p === '/connect/x' && url.searchParams.get('v') !== '1') {
    const brand = url.searchParams.get('brand');
    if (!BRANDS[brand]) return text('Не найдено', 404);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const state = crypto.randomUUID();
    await putSecret(env, 'oauth_x2_pending', { brand, verifier, state, at: Date.now() });
    const u = new URL(env.X_AUTHORIZE || X_AUTHORIZE);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: X_CLIENT_ID, redirect_uri: env.PUBLIC_BASE + '/connect/x/callback',
      scope: X_SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    return redirect(u.toString());
  }
  if (p === '/connect/x/callback' && (url.searchParams.has('code') || url.searchParams.has('error') && url.searchParams.has('state'))) {
    const pend = await getSecret(env, 'oauth_x2_pending');
    await delSetting(env, 'oauth_x2_pending');
    if (!pend || pend.state !== url.searchParams.get('state') || Date.now() - pend.at > 15 * 60000)
      return connectionsPage(env, url, 'Вход в X устарел. Нажми «подключить» ещё раз.');
    if (url.searchParams.get('error')) return connectionsPage(env, url, 'X: ' + (url.searchParams.get('error_description') || url.searchParams.get('error')));
    try {
      const r = await fetch(xbase(env) + '/2/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: env.PUBLIC_BASE + '/connect/x/callback',
          code_verifier: pend.verifier, client_id: X_CLIENT_ID }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.access_token) {
        await setSetting(env, 'x_debug', JSON.stringify({ at: new Date().toISOString(), token: r.status, err: j.error, desc: j.error_description }));
        throw new Error((j.error_description || j.error || 'HTTP ' + r.status));
      }
      const me = await fetch(xbase(env) + '/2/users/me', { headers: { authorization: 'Bearer ' + j.access_token } }).then(x => x.json()).catch(() => ({}));
      const conn = await getSecret(env, 'x_conn') || {};
      conn[pend.brand] = { kind: 'oauth2', access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (j.expires_in || 7200) * 1000,
        screen_name: (me.data && me.data.username) || '', at: new Date().toISOString() };
      await putSecret(env, 'x_conn', conn);
      return connectionsPage(env, url, 'X ' + BRANDS[pend.brand] + ' подключён: @' + conn[pend.brand].screen_name + '. Проверь, что это нужный аккаунт.');
    } catch (e) { return connectionsPage(env, url, 'X: ' + e.message); }
  }
  if (p === '/connect/x') {
    const brand = url.searchParams.get('brand');
    if (!BRANDS[brand]) return text('Не найдено', 404);
    const app = await getSecret(env, 'x_app');
    if (!app) return connectionsPage(env, url, 'Сначала сохрани API Key и API Key Secret приложения X.');
    try {
      const t = await xFetch(env, 'POST', '/oauth/request_token', app, null, { oauth: { oauth_callback: env.PUBLIC_BASE + '/connect/x/callback' } });
      const q = new URLSearchParams(t);
      await putSecret(env, 'oauth_x_pending', { brand, token: q.get('oauth_token'), secret: q.get('oauth_token_secret'), at: Date.now() });
      return redirect(xbase(env) + '/oauth/authorize?oauth_token=' + encodeURIComponent(q.get('oauth_token')));
    } catch (e) { return connectionsPage(env, url, 'X: ' + e.message); }
  }
  if (p === '/connect/x/callback') {
    const pend = await getSecret(env, 'oauth_x_pending');
    await delSetting(env, 'oauth_x_pending');
    if (!pend || pend.token !== url.searchParams.get('oauth_token') || Date.now() - pend.at > 15 * 60000)
      return connectionsPage(env, url, 'Вход в X устарел. Нажми «подключить» ещё раз.');
    if (url.searchParams.get('denied')) return connectionsPage(env, url, 'X: доступ не выдан.');
    const app = await getSecret(env, 'x_app');
    try {
      // X documents this call as POST oauth/access_token?oauth_token=…&oauth_verifier=… (no signature needed);
      // a signed request with the verifier is the fallback
      const ver = url.searchParams.get('oauth_verifier') || '';
      const tries = [
        async () => {
          const u = xbase(env) + '/oauth/access_token?oauth_token=' + encodeURIComponent(pend.token) + '&oauth_verifier=' + encodeURIComponent(ver);
          const r = await fetch(u, { method: 'POST' });
          const body = await r.text();
          if (!r.ok) throw new Error('plain HTTP ' + r.status + ' ' + body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 150));
          return body;
        },
        () => xFetch(env, 'POST', '/oauth/access_token', app, { token: pend.token, secret: pend.secret }, { query: { oauth_verifier: ver } }),
        () => xFetch(env, 'POST', '/oauth/access_token', app, { token: pend.token, secret: pend.secret }, { form: { oauth_verifier: ver } }),
      ];
      let t, lastErr;
      const errs = [];
      for (const f of tries) {
        try { t = await f(); if (t && t.includes('oauth_token=')) break; errs.push('no token: ' + String(t).slice(0, 120)); t = null; }
        catch (e) { lastErr = e; errs.push(String(e.message || e).slice(0, 200)); }
      }
      if (!t) { await setSetting(env, 'x_debug', JSON.stringify({ at: new Date().toISOString(), errs })); throw lastErr || new Error('X не вернул токен'); }
      const q = new URLSearchParams(t);
      const conn = await getSecret(env, 'x_conn') || {};
      conn[pend.brand] = { token: q.get('oauth_token'), secret: q.get('oauth_token_secret'), screen_name: q.get('screen_name'), at: new Date().toISOString() };
      await putSecret(env, 'x_conn', conn);
      return connectionsPage(env, url, 'X ' + BRANDS[pend.brand] + ' подключён: @' + q.get('screen_name') + '. Проверь, что это нужный аккаунт.');
    } catch (e) { return connectionsPage(env, url, 'X: ' + e.message); }
  }
  if (req.method === 'POST' && p === '/connect/publish-now') {
    const f = await req.formData();
    const msg = await publishNow(env, String(f.get('id') || ''), String(f.get('net') || ''));
    return redirect('/?s=all&m=' + encodeURIComponent(msg) + '#' + encodeURIComponent(String(f.get('id') || '')));
  }
  if (p === '/connect') return connectionsPage(env, url);
  return text('Не найдено', 404);
}

// chips for the review card: what happened per network
export function netChips(post) {
  const pub = JSON.parse(post.published || '{}');
  const nets = JSON.parse(post.networks || '[]');
  return nets.map(n => {
    const s = pub[n] || {};
    if (s.id) return `<a class="chipn ok" href="${esc(s.url || '#')}" target="_blank" rel="noopener">${NETS[n]} ✓</a>`;
    if (s.error) return `<span class="chipn bad" title="${esc(s.error)}">${NETS[n]}: ${esc(s.error.slice(0, 60))}${(s.tries || 0) >= MAX_TRIES ? ' (остановлено)' : ''}</span>`;
    if (n === 'li') return `<span class="chipn">${NETS[n]}: ждёт API</span>`;
    if (post.status === 'approved' || post.status === 'error')
      return `<form method="post" action="/connect/publish-now" class="pn"><input type="hidden" name="id" value="${esc(post.id)}"><input type="hidden" name="net" value="${n}"><button type="submit" class="chipn">Выложить сейчас: ${NETS[n]}</button></form>`;
    return '';
  }).join('');
}

