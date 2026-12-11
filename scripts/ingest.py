#!/usr/bin/env python3
"""Load encrypted post bundles (batches/*.bundle.enc) into R2 and D1. Runs in the deploy job.

A bundle is tar.gz with batch.json + img/*.jpg, encrypted with openssl (AES-256-CBC, PBKDF2).
The key lives only in the D1 table `settings` (key 'bundle_key'), so drafts stay private in a public repo.
Nothing secret is printed: the key is masked and never echoed.
"""
import hashlib, json, os, subprocess, sys, tarfile, tempfile
from pathlib import Path

DB = 'soc-pipeline'
BUCKET = 'soc-pipeline-media'
ROOT = Path(__file__).resolve().parent.parent
WRANGLER = os.environ.get('WRANGLER', 'npx --yes wrangler@4.166.0').split()


def wr(*args, capture=False):
    r = subprocess.run(WRANGLER + list(args), cwd=ROOT, capture_output=capture, text=True)
    if r.returncode != 0:
        if capture:
            sys.stderr.write((r.stderr or '')[-2000:])
        sys.exit(f'wrangler failed: {args[:3]}')
    return r.stdout if capture else None


def query(sql):
    out = wr('d1', 'execute', DB, '--remote', '--json', '--command', sql, capture=True)
    data = json.loads(out[out.index('['):])
    return data[0].get('results', [])


def q(v):
    if v is None:
        return 'NULL'
    if isinstance(v, (int, float)):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def post_sql(batch, p, auto):
    # auto queue: new and reworked posts go straight to the schedule; Andrei takes off what he does not want.
    fresh = 'approved' if auto else 'draft'
    cols = {
        'id': p['id'], 'batch': batch, 'brand': p['brand'], 'rev': int(p.get('rev', 1)), 'sort': int(p.get('sort', 0)),
        'slot': p.get('slot'), 'topic': p.get('topic'), 'url': p.get('url'), 'template': p.get('template'),
        'img_feed': p.get('img_feed'), 'img_wide': p.get('img_wide'), 'alt_feed': p.get('alt_feed'), 'alt_wide': p.get('alt_wide'),
        'networks': json.dumps(p.get('networks', []), ensure_ascii=False),
        'captions': json.dumps(p.get('captions', {}), ensure_ascii=False),
        'status': fresh,
        'updated_at': 'NOW',
    }
    names = ', '.join(cols)
    vals = ', '.join("strftime('%Y-%m-%dT%H:%M:%SZ','now')" if v == 'NOW' else q(v) for v in cols.values())
    upd = ', '.join(f'{k} = excluded.{k}' for k in cols if k not in ('id', 'status'))
    # A higher rev replaces the content and sends the post back to review; the old comment is kept as prev_comment.
    return (f'INSERT INTO posts ({names}) VALUES ({vals}) ON CONFLICT(id) DO UPDATE SET {upd}, '
            "prev_comment = posts.comment, comment = '', "
            f"status = CASE WHEN posts.status = 'published' THEN 'published' ELSE '{fresh}' END "
            'WHERE excluded.rev > posts.rev;')


def main():
    bundles = sorted((ROOT / 'batches').glob('*.bundle.enc'))
    if not bundles:
        print('No bundles.')
        return
    rows = query("SELECT value FROM settings WHERE key = 'bundle_key'")
    if not rows:
        print('::warning::No bundle_key in D1 settings yet; bundles skipped.')
        return
    key = rows[0]['value']
    print(f'::add-mask::{key}')
    done = {r['name']: r['sha'] for r in query('SELECT name, sha FROM bundles')}
    # settings.auto_queue = 'off' brings back manual approval; anything else (or no row) means auto queue.
    aq = query("SELECT value FROM settings WHERE key = 'auto_queue'")
    auto = not (aq and aq[0]['value'] == 'off')
    print('auto queue:', 'on' if auto else 'off')

    for b in bundles:
        sha = hashlib.sha256(b.read_bytes()).hexdigest()
        name = b.name[:-len('.bundle.enc')]
        if done.get(name) == sha:
            print(f'{name}: already loaded')
            continue
        with tempfile.TemporaryDirectory() as tmp:
            tgz = Path(tmp) / 'b.tgz'
            r = subprocess.run(['openssl', 'enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-salt',
                                '-in', str(b), '-out', str(tgz), '-pass', 'env:BUNDLE_KEY'],
                               env={**os.environ, 'BUNDLE_KEY': key}, capture_output=True)
            if r.returncode != 0:
                sys.exit(f'{name}: cannot decrypt (wrong key?)')
            out = Path(tmp) / 'x'
            with tarfile.open(tgz) as t:
                t.extractall(out, filter='data')
            batch = json.loads((out / 'batch.json').read_text())
            for img in sorted((out / 'img').glob('*.jpg')):
                key_r2 = f"b/{name}/{img.name}"
                wr('r2', 'object', 'put', f'{BUCKET}/{key_r2}', '--remote', '--file', str(img),
                   '--content-type', 'image/jpeg', '--cache-control', 'public, max-age=31536000, immutable')
            sql = [post_sql(name, p, auto) for p in batch['posts']]
            sql.append(f"INSERT INTO bundles (name, sha, ingested_at) VALUES ({q(name)}, {q(sha)}, strftime('%Y-%m-%dT%H:%M:%SZ','now')) "
                       'ON CONFLICT(name) DO UPDATE SET sha = excluded.sha, ingested_at = excluded.ingested_at;')
            f = Path(tmp) / 'load.sql'
            f.write_text('\n'.join(sql))
            wr('d1', 'execute', DB, '--remote', '--yes', '--file', str(f))
            print(f'{name}: {len(batch["posts"])} posts loaded')


if __name__ == '__main__':
    main()
