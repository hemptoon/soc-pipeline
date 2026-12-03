#!/usr/bin/env python3
"""Build one post bundle: render images from a private spec, write batch.json, pack and encrypt.

Usage:
  BUNDLE_KEY=... python3 render/build.py SPEC.json PHOTOS_DIR OUT_DIR
Writes OUT_DIR/img/*.jpg, OUT_DIR/batch.json and batches/<name>.bundle.enc in the repo.
The spec stays outside the repo (drafts are private); only the encrypted bundle is committed.

Spec: {"name": "2026-12-03", "posts": [ {id, brand, slot, topic, url, networks, captions{ig,fb,x,li},
       feed{template, ...template fields, photo}, wide{...naslov fields, photo}, alt_feed, alt_wide, rev?, sort?} ]}
"""
import hashlib, json, os, subprocess, sys, tarfile, tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from templates import render  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def main():
    spec_path, photos, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    key = os.environ.get('BUNDLE_KEY')
    if not key:
        sys.exit('BUNDLE_KEY is not set')
    spec = json.loads(spec_path.read_text())
    name = spec['name']
    (out / 'img').mkdir(parents=True, exist_ok=True)
    for old in (out / 'img').glob('*.jpg'):
        old.unlink()

    jobs, posts = [], []
    for i, p in enumerate(spec['posts']):
        for kind in ('feed', 'wide'):
            s = dict(p[kind])
            for f in ('photo', 'photo_wide'):
                if f in s:
                    s[f] = str(photos / s[f])
            tmp = out / 'img' / f"{p['id']}-{kind}.jpg"
            jobs.append((s.pop('template'), p['brand'], s, tmp))
    render(jobs)

    for i, p in enumerate(spec['posts']):
        row = {k: p[k] for k in ('id', 'brand', 'slot', 'topic', 'url', 'networks', 'captions', 'alt_feed', 'alt_wide') if k in p}
        row['rev'] = p.get('rev', 1)
        row['sort'] = p.get('sort', i)
        row['template'] = p['feed']['template']
        for kind in ('feed', 'wide'):
            tmp = out / 'img' / f"{p['id']}-{kind}.jpg"
            h = hashlib.sha256(tmp.read_bytes()).hexdigest()[:10]
            final = tmp.with_name(f"{p['id']}-{kind}-{h}.jpg")
            tmp.rename(final)
            row[f'img_{kind}'] = f'b/{name}/{final.name}'
        posts.append(row)

    (out / 'batch.json').write_text(json.dumps({'name': name, 'posts': posts}, ensure_ascii=False, indent=1))

    dest = ROOT / 'batches' / f'{name}.bundle.enc'
    with tempfile.TemporaryDirectory() as tmp:
        tgz = Path(tmp) / 'b.tgz'
        with tarfile.open(tgz, 'w:gz') as t:
            t.add(out / 'batch.json', 'batch.json')
            for img in sorted((out / 'img').glob('*.jpg')):
                t.add(img, f'img/{img.name}')
        subprocess.run(['openssl', 'enc', '-aes-256-cbc', '-pbkdf2', '-iter', '200000', '-salt',
                        '-in', str(tgz), '-out', str(dest), '-pass', 'env:BUNDLE_KEY'], check=True)
    print(f'{len(posts)} posts -> {dest.relative_to(ROOT)} ({dest.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
