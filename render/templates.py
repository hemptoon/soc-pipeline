# Post templates for BlokVolt and Evolako: HTML -> JPEG (Playwright). Text and brand are code, the photo is a plain file.
# luk 1080x1350 (Instagram/Facebook feed), naslov 1200x675 (X, LinkedIn), podaci 1080x1350 (data card, about 1 in 5-7).
import base64, html as H
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
FONTS = HERE / 'fonts'
BOLT = 'M27 10 14 36h12l-4 18 20-28H30l4-16z'

BRANDS = {
    'bv': dict(ink='#0D111A', bg='#F4F3EE', acc='#D9F45B', acc_ink='#0D111A', muted='#5C6270', site='blokvolt.rs',
               wm='<span class="wm-mark"><svg viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0D111A"/><path d="%s" fill="#D9F45B"/></svg></span><span>blok<b>volt</b></span>' % BOLT,
               wm_dark='<span class="wm-mark"><svg viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#D9F45B"/><path d="%s" fill="#0D111A"/></svg></span><span>blok<b>volt</b></span>' % BOLT),
    'evo': dict(ink='#0B1220', bg='#F5F7FB', acc='#2E6BFF', acc_ink='#FFFFFF', muted='#5B6478', site='evolako.rs',
                wm='<span><span class="evo">evo</span><b>lako</b></span>', wm_dark='<span><span class="evo">evo</span><b>lako</b></span>'),
}

FONT = """@font-face{font-family:Onest;font-weight:100 900;src:url('%s') format('woff2');unicode-range:U+0000-00FF,U+2000-206F,U+2212;}
@font-face{font-family:Onest;font-weight:100 900;src:url('%s') format('woff2');unicode-range:U+0100-02BA,U+1E00-1EFF;}
*{margin:0;padding:0;box-sizing:border-box}""" % ((FONTS / 'onest-latin-wght-normal.woff2').as_uri(), (FONTS / 'onest-latin-ext-wght-normal.woff2').as_uri())


def _img(p):
    p = Path(p)
    mime = 'image/webp' if p.suffix == '.webp' else 'image/png' if p.suffix == '.png' else 'image/jpeg'
    return 'data:%s;base64,%s' % (mime, base64.b64encode(p.read_bytes()).decode())


def _mark(text, word):
    """Escape text; wrap the first occurrence of `word` in <u>; keep '%' glued to its number."""
    t = H.escape(text)
    if word:
        w = H.escape(word)
        i = t.find(w)
        if i >= 0:
            t = t[:i] + '<u>' + w + '</u>' + t[i + len(w):]
    return _glue(t).replace('\n', '<br>')


GLUE = (' %', ' RSD', ' kWh', ' kW', ' km', ' °C', ' A ', ' min')


def _glue(t):
    """Keep numbers and their units on one line."""
    for g in GLUE:
        t = t.replace(g, '&nbsp;' + g[1:])
    return t


def _nb(s):
    return _glue(H.escape(s))


WM_CSS = """.wm{display:flex;align-items:center;gap:12px;letter-spacing:-.03em} .wm b{font-weight:800} .wm .evo{font-weight:350}
.wm-mark svg{display:block}"""


def luk(s, b):
    """Photo in an arch, title below, key number in an accent capsule. 1080x1350."""
    c = BRANDS[b]
    return 1080, 1350, f"""<style>{FONT}{WM_CSS}
body{{width:1080px;height:1350px;background:{c['bg']};font-family:Onest;color:{c['ink']};position:relative;-webkit-font-smoothing:antialiased}}
.top{{position:absolute;left:72px;right:72px;top:64px;display:flex;justify-content:space-between;align-items:center}}
.wm{{font-size:38px}} .wm-mark svg{{width:48px;height:48px}}
.chip{{font-size:24px;font-weight:700;background:{c['ink']};color:#fff;border-radius:999px;padding:10px 22px}}
.ph{{position:absolute;left:72px;right:72px;top:160px;height:{s.get('ph_h', 690)}px;border-radius:300px 28px 28px 28px;background:url('{_img(s['photo'])}') {s.get('pos', '50% 50%')}/cover no-repeat}}
.txt{{position:absolute;left:72px;right:72px;top:{160 + s.get('ph_h', 690) + 60}px;bottom:130px;display:flex;flex-direction:column;justify-content:flex-start;gap:34px}}
h1{{font-size:{s.get('fs', 66)}px;font-weight:800;letter-spacing:-.035em;line-height:1.04;text-wrap:balance}}
.cap{{display:flex;align-items:center;gap:24px}}
.cap b{{font-size:{s.get('nfs', 54)}px;font-weight:800;background:{c['acc']};color:{c['acc_ink']};border-radius:999px;padding:12px 30px;white-space:nowrap;letter-spacing:-.02em}}
.cap span{{font-size:28px;line-height:1.3;color:{c['muted']}}}
.foot{{position:absolute;left:72px;right:72px;bottom:60px;display:flex;justify-content:space-between;font-size:26px;font-weight:700}}
.foot i{{font-style:normal;font-weight:500;color:{c['muted']}}}
</style>
<div class="top"><div class="wm">{c['wm']}</div><div class="chip">{H.escape(s['rubric'])}</div></div>
<div class="ph"></div>
<div class="txt"><h1>{_mark(s['title'], None)}</h1>
<div class="cap"><b>{_nb(s['number'])}</b><span>{_nb(s['number_note'])}</span></div></div>
<div class="foot"><span>{c['site']}</span><i>{H.escape(s.get('foot', 'Ceo vodič: link u opisu profila'))}</i></div>"""


def naslov(s, b, w=1200, h=675):
    """Full-bleed photo, big white title, one word underlined with an accent bar, rubric chip. 1200x675."""
    c = BRANDS[b]
    k = w / 1200
    return w, h, f"""<style>{FONT}{WM_CSS}
body{{width:{w}px;height:{h}px;font-family:Onest;color:#fff;position:relative;overflow:hidden;-webkit-font-smoothing:antialiased;
 background:url('{_img(s.get('photo_wide', s['photo']))}') {s.get('pos_wide', s.get('pos', '50% 50%'))}/cover no-repeat}}
.sh{{position:absolute;inset:0;background:linear-gradient(180deg,rgba(8,10,14,.55) 0%,rgba(8,10,14,.18) 16%,rgba(0,0,0,0) 28%,rgba(0,0,0,0) 34%,rgba(8,10,14,.6) 62%,rgba(8,10,14,.9) 100%)}}
.chip{{position:absolute;left:{56 * k}px;top:{48 * k}px;font-size:{22 * k}px;font-weight:700;background:{c['acc']};color:{c['acc_ink']};border-radius:999px;padding:{9 * k}px {20 * k}px}}
.wm{{position:absolute;right:{56 * k}px;top:{50 * k}px;font-size:{30 * k}px;color:#fff;gap:{10 * k}px;background:rgba(8,10,14,.42);border-radius:999px;padding:{6 * k}px {16 * k}px {6 * k}px {12 * k}px;top:{44 * k}px}} .wm-mark svg{{width:{38 * k}px;height:{38 * k}px}}
h1{{position:absolute;left:{56 * k}px;right:{56 * k}px;bottom:{56 * k}px;font-size:{s.get('fs_wide', 60) * k}px;font-weight:800;letter-spacing:-.035em;line-height:1.08;text-wrap:balance;text-shadow:0 2px 18px rgba(0,0,0,.35)}}
h1 u{{text-decoration:none;background:linear-gradient({c['acc']},{c['acc']}) 0 92%/100% .16em no-repeat;padding-bottom:.04em}}
</style>
<div class="sh"></div><div class="chip">{H.escape(s['rubric'])}</div><div class="wm">{c['wm_dark']}</div>
<h1>{_mark(s.get('title_wide', s['title']), s.get('underline'))}</h1>"""


def podaci(s, b):
    """Data card: headline + bar comparison. 1080x1350. Numbers only from the site page; every bar carries its figure."""
    c = BRANDS[b]
    mx = max(r[1] for r in s['rows'])
    hi = s.get('hi', None)

    def row(i, r):
        on = (i == hi) if hi is not None else (r[1] == mx)
        return f"""<div class="row"><div class="lbl">{H.escape(r[0])}</div><div class="bar{' hi' if on else ''}" style="width:{max(s.get('min_w', 18), r[1] / mx * 100):.0f}%">{_nb(r[2])}</div></div>"""
    rows = ''.join(row(i, r) for i, r in enumerate(s['rows']))
    return 1080, 1350, f"""<style>{FONT}{WM_CSS}
body{{width:1080px;height:1350px;background:{c['bg']};font-family:Onest;color:{c['ink']};position:relative;-webkit-font-smoothing:antialiased}}
.top{{position:absolute;left:72px;right:72px;top:64px;display:flex;justify-content:space-between;align-items:center}}
.wm{{font-size:38px}} .wm-mark svg{{width:48px;height:48px}}
.chip{{font-size:24px;font-weight:700;background:{c['ink']};color:#fff;border-radius:999px;padding:10px 22px}}
.head{{position:absolute;left:72px;right:72px;top:190px}}
h1{{font-size:{s.get('fs', 80)}px;font-weight:800;letter-spacing:-.04em;line-height:1.06;text-wrap:balance}}
h1 u{{text-decoration:none;background:{c['acc']};color:{c['acc_ink']};padding:0 10px;border-radius:12px;-webkit-box-decoration-break:clone}}
.sub{{margin-top:36px;font-size:34px;line-height:1.35;color:{c['muted']};text-wrap:pretty}}
.bars{{position:absolute;left:72px;right:72px;bottom:230px}}
.row{{display:grid;grid-template-columns:200px 1fr;align-items:center;gap:24px;margin-bottom:30px}}
.lbl{{font-size:38px;font-weight:700}}
.bar{{height:124px;border-radius:22px;background:{c['ink']};color:#fff;display:flex;align-items:center;justify-content:flex-end;padding:0 30px;font-size:48px;font-weight:800;white-space:nowrap;min-width:max-content}}
.bar.hi{{background:{c['acc']};color:{c['acc_ink']}}}
.unit{{font-size:28px;color:{c['muted']};margin-top:-4px}}
.src{{position:absolute;left:72px;right:72px;bottom:124px;font-size:24px;color:{c['muted']};line-height:1.4}}
.foot{{position:absolute;left:72px;right:72px;bottom:60px;display:flex;justify-content:space-between;font-size:26px;font-weight:700}}
.foot i{{font-style:normal;font-weight:500;color:{c['muted']}}}
</style>
<div class="top"><div class="wm">{c['wm']}</div><div class="chip">{H.escape(s['rubric'])}</div></div>
<div class="head"><h1>{_mark(s['title'], s.get('underline'))}</h1>
<div class="sub">{_nb(s['sub'])}</div></div>
<div class="bars">{rows}<div class="unit">{H.escape(s.get('unit', ''))}</div></div>
<div class="src">{H.escape(s['source'])}</div>
<div class="foot"><span>{c['site']}</span><i>{H.escape(s.get('foot', 'Ceo vodič: link u opisu profila'))}</i></div>"""


TEMPLATES = {'luk': luk, 'naslov': naslov, 'podaci': podaci}


def render(jobs, quality=90):
    """jobs: list of (template, brand, spec, out_path). Writes JPEGs."""
    with sync_playwright() as p:
        br = p.chromium.launch()
        for t, b, s, out in jobs:
            w, h, body = TEMPLATES[t](s, b)
            pg = br.new_page(viewport={'width': w, 'height': h})
            f = Path(out).with_suffix('.html')
            f.write_text('<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"></head><body>' + body + '</body></html>')
            pg.goto(f.as_uri())
            pg.evaluate('document.fonts.ready')
            pg.wait_for_timeout(300)
            pg.screenshot(path=str(out), type='jpeg', quality=quality)
            pg.close()
            f.unlink()
        br.close()
