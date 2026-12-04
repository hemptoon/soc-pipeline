// soc-pipeline: closed review page for Evolako and BlokVolt social posts + public media for the networks.
// Login: password from the Worker secret ADMIN_PASSWORD (set from the GitHub secret of the same name).
// Publishing: src/publish.js (Instagram + Facebook via Meta, X; LinkedIn after the API approval), cron every 5 minutes.

import { handleConnect, runScheduler, netChips } from './publish.js';

const COOKIE = 'soc_s';
const SESSION_DAYS = 30;
const MAX_FAILS = 8;           // failed logins per IP ...
const FAIL_WINDOW = 15 * 60;   // ... within 15 minutes
export const NETS = { ig: 'Instagram', fb: 'Facebook', x: 'X', li: 'LinkedIn' };
export const BRANDS = { bv: 'BlokVolt', evo: 'Evolako' };
const STATUS = {
  draft: 'Ждёт ответа', approved: 'Одобрено', changes: 'Нужна правка',
  published: 'Опубликовано', error: 'Ошибка',
};

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduler(env).then(r => console.log('scheduler', JSON.stringify(r))).catch(e => console.error('scheduler', e && e.stack || e)));
  },
  async fetch(req, env) {
    try {
      return await route(req, env);
    } catch (e) {
      console.error(e && e.stack || e);
      return text('Ошибка сервера', 500);
    }
  },
};

async function route(req, env) {
  const url = new URL(req.url);
  const p = url.pathname;

  if (p.startsWith('/m/') && (req.method === 'GET' || req.method === 'HEAD')) return media(env, p.slice(3), req);
  if (p === '/robots.txt') return text('User-agent: *\nDisallow: /\n');
  if (p === '/favicon.ico') return new Response(null, { status: 204 });

  if (!env.ADMIN_PASSWORD) return page('Закрыто', '<main class="box"><h1>Страница закрыта</h1><p>Пароль ещё не задан: добавь секрет ADMIN_PASSWORD в репозиторий и перезапусти деплой.</p></main>', 503);

  if (p === '/login') {
    if (req.method === 'POST') return login(req, env);
    return loginPage();
  }
  if (p === '/logout') return redirect('/login', clearCookie());

  const authed = await checkSession(req, env);
  if (!authed) {
    if (p.startsWith('/api/')) return json({ error: 'auth' }, 401);
    return redirect('/login');
  }

  if (p === '/' && req.method === 'GET') return reviewPage(env, url);
  if (p === '/connect' || p.startsWith('/connect/')) {
    if (req.method === 'POST' && !sameOrigin(req, url)) return text('origin', 403);
    return handleConnect(req, env, url);
  }
  if (p === '/api/review' && req.method === 'POST') {
    if (!sameOrigin(req, url)) return json({ error: 'origin' }, 403);
    return saveReview(req, env);
  }
  return text('Не найдено', 404);
}

// ---------- media ----------

async function media(env, key, req) {
  if (!/^[a-z0-9][a-z0-9/_.-]{3,200}$/.test(key) || key.includes('..')) return text('Не найдено', 404);
  const obj = await env.MEDIA.get(key);
  if (!obj) return text('Не найдено', 404);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag);
  h.set('cache-control', 'public, max-age=31536000, immutable');
  h.set('x-content-type-options', 'nosniff');
  h.set('x-robots-tag', 'noindex');
  return new Response(req.method === 'HEAD' ? null : obj.body, { headers: h });
}

// ---------- auth ----------

async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function checkSession(req, env) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([0-9]+)\\.([0-9a-f]{64})'));
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > Date.now() / 1000)) return false;
  return safeEqual(m[2], await hmac(env.ADMIN_PASSWORD, 'session:' + exp));
}

async function login(req, env) {
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const now = Math.floor(Date.now() / 1000);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_fail WHERE ip = ? AND ts > ?').bind(ip, now - FAIL_WINDOW).first();
  if (n >= MAX_FAILS) return loginPage('Слишком много попыток. Подожди 15 минут.', 429);

  const form = await req.formData();
  const pw = String(form.get('password') || '');
  // Compare HMACs, not the raw strings, so length and timing say nothing about the password.
  const ok = safeEqual(await hmac('pw-check', pw), await hmac('pw-check', env.ADMIN_PASSWORD));
  if (!ok) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO login_fail (ip, ts) VALUES (?, ?)').bind(ip, now),
      env.DB.prepare('DELETE FROM login_fail WHERE ts < ?').bind(now - 86400),
    ]);
    return loginPage('Неверный пароль.', 401);
  }
  const exp = now + SESSION_DAYS * 86400;
  const val = exp + '.' + await hmac(env.ADMIN_PASSWORD, 'session:' + exp);
  return redirect('/', `${COOKIE}=${val}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`);
}

function clearCookie() { return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`; }

function sameOrigin(req, url) {
  const o = req.headers.get('origin');
  return !!o && o === url.origin;
}

// ---------- review ----------

async function saveReview(req, env) {
  let body;
  try { body = await req.json(); } catch { return json({ error: 'json' }, 400); }
  const items = Array.isArray(body && body.items) ? body.items.slice(0, 200) : [];
  const now = new Date().toISOString();
  const stmts = [];
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || it.id.length > 120) continue;
    const comment = String(it.comment || '').slice(0, 4000).trim();
    const status = it.approve ? 'approved' : (comment ? 'changes' : 'draft');
    stmts.push(env.DB.prepare(
      "UPDATE posts SET status = ?, comment = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status NOT IN ('published')"
    ).bind(status, comment, now, now, it.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, saved: stmts.length });
}

async function reviewPage(env, url) {
  const st = url.searchParams.get('s') || 'open';
  const br = url.searchParams.get('b') || 'all';
  const { results: all } = await env.DB.prepare('SELECT * FROM posts ORDER BY slot, sort, id').all();

  const counts = { open: 0, approved: 0, changes: 0, published: 0, all: all.length };
  for (const r of all) {
    if (r.status === 'draft' || r.status === 'error') counts.open++;
    else if (counts[r.status] !== undefined) counts[r.status]++;
  }
  const rows = all.filter(r =>
    (br === 'all' || r.brand === br) &&
    (st === 'all' || (st === 'open' ? (r.status === 'draft' || r.status === 'error') : r.status === st)));

  const tab = (key, label) => `<a class="chip${st === key ? ' on' : ''}" href="?s=${key}&b=${br}">${label} <b>${counts[key]}</b></a>`;
  const btab = (key, label) => `<a class="chip sm${br === key ? ' on' : ''}" href="?s=${st}&b=${key}">${label}</a>`;

  const cards = rows.map(card).join('') ||
    '<p class="empty">Здесь пусто. Новые посты появятся после следующей пачки.</p>';

  const body = `
<header class="top">
  <div class="ttl"><h1>Посты на согласование</h1>
  <p class="note">Галочка — пост одобрен. Комментарий без галочки — нужна правка. Одобренные посты выходят в своё время, когда сети подключены и публикация включена.</p></div>
  <span class="out"><a href="/connect">Подключения</a> · <a href="/logout">Выйти</a></span>
</header>
${url.searchParams.get('m') ? `<p class="flash">${esc(url.searchParams.get('m'))}</p>` : ''}
<nav class="tabs">${tab('open', 'Ждут ответа')}${tab('changes', 'Нужна правка')}${tab('approved', 'Одобрено')}${tab('published', 'Опубликовано')}${tab('all', 'Все')}</nav>
<nav class="tabs">${btab('all', 'Оба бренда')}${btab('bv', 'BlokVolt')}${btab('evo', 'Evolako')}
  ${rows.some(r => r.status !== 'published') ? '<button type="button" class="chip sm" id="checkAll">Отметить все на экране</button>' : ''}</nav>
<main id="list">${cards}</main>
<div class="bar" id="bar" hidden><span id="barTxt"></span><button type="button" id="save">Сохранить</button></div>`;
  return page('Посты на согласование', body, 200, SCRIPT);
}

function card(r) {
  const caps = parse(r.captions, {});
  const nets = parse(r.networks, []);
  const pub = parse(r.published, {});
  const locked = r.status === 'published';
  const tabs = nets.map((n, i) => `<button type="button" class="nt${i === 0 ? ' on' : ''}" data-n="${n}">${NETS[n] || n}</button>`).join('');
  const panes = nets.map((n, i) => {
    const t = caps[n] || '';
    const lim = n === 'x' ? 280 : n === 'li' ? 3000 : 2200;
    const over = t.length > lim ? ' over' : '';
    const pubLink = pub[n] && pub[n].url ? ` · <a href="${esc(pub[n].url)}" target="_blank" rel="noopener">в сети</a>` : '';
    return `<div class="cap${i === 0 ? ' on' : ''}" data-n="${n}"><pre>${esc(t)}</pre><small class="len${over}">${t.length} зн.${pubLink}</small></div>`;
  }).join('');
  const img = (k, cls, alt) => k ? `<a href="/m/${esc(k)}" target="_blank" rel="noopener" class="${cls}"><img src="/m/${esc(k)}" alt="${esc(alt || '')}" loading="lazy"></a>` : '';
  return `
<article id="${esc(r.id)}" class="card st-${esc(r.status)}" data-id="${esc(r.id)}" data-status="${esc(r.status)}">
  <div class="imgs">${img(r.img_feed, 'feed', r.alt_feed)}${img(r.img_wide, 'wide', r.alt_wide)}</div>
  <div class="info">
    <div class="meta"><span class="brand b-${esc(r.brand)}">${BRANDS[r.brand] || esc(r.brand)}</span>
      <span>${esc(fmtSlot(r.slot))}</span><span class="stat">${STATUS[r.status] || esc(r.status)}</span>${r.rev > 1 ? `<span>версия ${r.rev}</span>` : ''}</div>
    <h2>${esc(r.topic || r.id)}</h2>
    <div class="chips">${netChips(r)}</div>
    ${r.url ? `<a class="url" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url.replace(/^https:\/\/(www\.)?/, ''))}</a>` : ''}
    <div class="nets">${tabs}</div>${panes}
    <details class="alt"><summary>Описание картинок (alt)</summary><p><b>Лента:</b> ${esc(r.alt_feed || '—')}</p><p><b>Широкая:</b> ${esc(r.alt_wide || '—')}</p></details>
    ${r.prev_comment ? `<p class="prev"><b>Прошлый комментарий:</b> ${esc(r.prev_comment)}</p>` : ''}
    <label class="ok"><input type="checkbox" class="appr"${r.status === 'approved' || r.status === 'error' || locked ? ' checked' : ''}${locked ? ' disabled' : ''}> Одобрить</label>
    <textarea class="cmt" rows="2" placeholder="Комментарий: что поправить"${locked ? ' disabled' : ''}>${esc(r.comment || '')}</textarea>
  </div>
</article>`;
}

function fmtSlot(s) {
  if (!s) return 'время не задано';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return s;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const wd = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][d.getUTCDay()];
  return `${wd} ${m[3]}.${m[2]} · ${m[4]}:${m[5]}`;
}

// ---------- html ----------

const CSS = `
:root{--ink:#0B1220;--bg:#F5F7FB;--card:#fff;--line:#E3E7EF;--mute:#5B6478;--blue:#2E6BFF;--lime:#D9F45B;--ok:#1F8A4C;--warn:#B54708}
@media (prefers-color-scheme:dark){:root{--ink:#E8ECF4;--bg:#0B1220;--card:#121A2B;--line:#243049;--mute:#9AA4B8;--ok:#4CC47F;--warn:#F5A04A}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Onest,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:0 16px 96px}
a{color:var(--blue)}h1{font-size:24px;margin:0 0 4px;letter-spacing:-.02em}
.top{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;max-width:1180px;margin:24px auto 12px}
.note{color:var(--mute);margin:0;max-width:720px}.out{white-space:nowrap}
.tabs{display:flex;flex-wrap:wrap;gap:8px;max-width:1180px;margin:8px auto}
.chip{display:inline-flex;gap:6px;align-items:center;border:1px solid var(--line);background:var(--card);color:var(--ink);text-decoration:none;border-radius:999px;padding:6px 14px;font:inherit;cursor:pointer}
.chip.on{background:var(--ink);color:var(--bg);border-color:var(--ink)}.chip.sm{font-size:14px;padding:5px 12px}.chip b{font-weight:700}
main{max-width:1180px;margin:16px auto;display:grid;gap:16px}
.card{display:grid;grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:20px;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px}
.card.st-approved{border-color:var(--ok)}.card.st-changes{border-color:var(--warn)}.card.dirty{box-shadow:0 0 0 3px rgba(46,107,255,.35)}
.imgs{display:grid;gap:10px;align-content:start}.imgs img{display:block;width:100%;height:auto;border-radius:10px;border:1px solid var(--line)}
.meta{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;color:var(--mute);font-size:14px}
.brand{font-weight:700;border-radius:6px;padding:2px 8px}.b-bv{background:var(--lime);color:#0D111A}.b-evo{background:var(--blue);color:#fff}
.st-approved .stat{color:var(--ok);font-weight:600}.st-changes .stat{color:var(--warn);font-weight:600}
h2{font-size:19px;margin:8px 0 2px;letter-spacing:-.01em}.url{font-size:14px;word-break:break-all}
.nets{display:flex;gap:6px;margin:12px 0 8px;flex-wrap:wrap}
.nt{border:1px solid var(--line);background:transparent;color:var(--ink);border-radius:8px;padding:4px 10px;font:inherit;font-size:14px;cursor:pointer}.nt.on{background:var(--ink);color:var(--bg)}
.cap{display:none}.cap.on{display:block}.cap pre{white-space:pre-wrap;font:inherit;margin:0;background:var(--bg);border-radius:10px;padding:12px}
.len{color:var(--mute)}.len.over{color:var(--warn);font-weight:700}
.alt{margin:10px 0;color:var(--mute);font-size:14px}.alt p{margin:6px 0}.prev{font-size:14px;color:var(--mute)}
.ok{display:flex;gap:10px;align-items:center;font-weight:700;font-size:17px;margin:14px 0 8px;cursor:pointer}.ok input{width:22px;height:22px;accent-color:var(--ok)}
textarea{width:100%;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px;resize:vertical}
.bar[hidden]{display:none}
.bar{position:fixed;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:16px;align-items:center;padding:12px 16px;background:var(--ink);color:var(--bg)}
.bar button,.box button{font:inherit;font-weight:700;border:0;border-radius:999px;padding:10px 22px;background:var(--blue);color:#fff;cursor:pointer}
.empty{color:var(--mute);text-align:center;padding:48px 0}
.card.one{display:block}.card.one h2{margin-top:0}.card ul{padding-left:20px}
.pill{font-size:13px;font-weight:600;border-radius:999px;padding:2px 10px;background:var(--line);vertical-align:middle}.pill.on{background:var(--ok);color:#fff}
.flash{max-width:1180px;margin:8px auto;background:var(--card);border:1px solid var(--blue);border-radius:12px;padding:12px 16px}
.grid{display:grid;gap:10px;max-width:520px;margin:12px 0}.grid label{display:grid;gap:4px;font-size:14px;color:var(--mute)}
.grid input{font:inherit;padding:9px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
.grid button,.card.one form button,.btn{justify-self:start;font:inherit;font-weight:700;border:0;border-radius:999px;padding:9px 18px;background:var(--blue);color:#fff;cursor:pointer;text-decoration:none;display:inline-block}
.warn{color:var(--warn)}code{font-size:13px;word-break:break-all}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.chipn{font-size:13px;border-radius:8px;padding:2px 8px;background:var(--bg);color:var(--mute);text-decoration:none}
.pn{display:inline}.pn button{border:1px solid var(--line);cursor:pointer;font:inherit;font-size:13px}
.chipn.ok{background:var(--ok);color:#fff}.chipn.bad{background:var(--warn);color:#fff}
.box{max-width:380px;margin:12vh auto;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:24px}
.box input{width:100%;font:inherit;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink);margin:12px 0}
.err{color:var(--warn)}
@media (max-width:760px){.card{grid-template-columns:1fr}.top{flex-direction:column}}
`;

const SCRIPT = `
const dirty=new Map();const bar=document.getElementById('bar'),txt=document.getElementById('barTxt'),btn=document.getElementById('save');
function mark(c){const id=c.dataset.id;dirty.set(id,{id,approve:c.querySelector('.appr').checked,comment:c.querySelector('.cmt').value});c.classList.add('dirty');show();}
function show(){bar.hidden=dirty.size===0;txt.textContent='Изменено: '+dirty.size;}
document.querySelectorAll('.card').forEach(c=>{
  c.querySelectorAll('.nt').forEach(b=>b.addEventListener('click',()=>{c.querySelectorAll('.nt,.cap').forEach(e=>e.classList.toggle('on',e.dataset.n===b.dataset.n));}));
  const a=c.querySelector('.appr'),t=c.querySelector('.cmt');if(a&&!a.disabled){a.addEventListener('change',()=>mark(c));t.addEventListener('input',()=>mark(c));}
});
const all=document.getElementById('checkAll');if(all)all.addEventListener('click',()=>{document.querySelectorAll('.card').forEach(c=>{const a=c.querySelector('.appr');if(a&&!a.disabled&&!a.checked&&!c.querySelector('.cmt').value.trim()){a.checked=true;mark(c);}});});
btn.addEventListener('click',async()=>{btn.disabled=true;txt.textContent='Сохраняю…';
  try{const r=await fetch('/api/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({items:[...dirty.values()]})});
    if(!r.ok)throw new Error(r.status);location.reload();}
  catch(e){txt.textContent='Не сохранилось ('+e.message+'). Попробуй ещё раз.';btn.disabled=false;}});
window.addEventListener('beforeunload',e=>{if(dirty.size){e.preventDefault();e.returnValue='';}});
`;

function loginPage(msg, status = 200) {
  return page('Вход', `<main class="box"><h1>Посты на согласование</h1>
<form method="post" action="/login"><label for="pw">Пароль</label>
<input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
${msg ? `<p class="err">${esc(msg)}</p>` : ''}<button type="submit">Войти</button></form></main>`, status);
}

export function page(title, body, status = 200, script = '') {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Onest:wght@400;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>${body}${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

// ---------- helpers ----------

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function parse(s, d) { try { return JSON.parse(s); } catch { return d; } }
export function text(s, status = 200) { return new Response(s, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }); }
export function json(o, status = 200) { return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); }
export function redirect(to, cookie) {
  const h = { location: to, 'cache-control': 'no-store' };
  if (cookie) h['set-cookie'] = cookie;
  return new Response(null, { status: 303, headers: h });
}
