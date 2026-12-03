-- Posts for review and publishing. One row = one post for one brand, shown on the review page.
CREATE TABLE IF NOT EXISTS posts (
  id           TEXT PRIMARY KEY,          -- e.g. bv-2026-12-08-jeftinije
  batch        TEXT NOT NULL,             -- bundle name, e.g. 2026-12-03
  brand        TEXT NOT NULL,             -- 'bv' | 'evo'
  rev          INTEGER NOT NULL DEFAULT 1,-- bumped when the post is reworked
  sort         INTEGER NOT NULL DEFAULT 0,
  slot         TEXT,                      -- planned time, Europe/Belgrade, 'YYYY-MM-DDTHH:MM'
  topic        TEXT,
  url          TEXT,                      -- page the post points to (without UTM)
  template     TEXT,
  img_feed     TEXT,                      -- R2 key, 1080x1350 JPEG (Instagram, Facebook)
  img_wide     TEXT,                      -- R2 key, 1200x675 JPEG (X, LinkedIn)
  alt_feed     TEXT,
  alt_wide     TEXT,
  networks     TEXT NOT NULL DEFAULT '[]',-- JSON array: ig, fb, x, li
  captions     TEXT NOT NULL DEFAULT '{}',-- JSON {ig, fb, x, li}
  status       TEXT NOT NULL DEFAULT 'draft', -- draft | approved | changes | published | error
  comment      TEXT NOT NULL DEFAULT '',
  prev_comment TEXT NOT NULL DEFAULT '',
  reviewed_at  TEXT,
  published    TEXT NOT NULL DEFAULT '{}',-- JSON {network: {id, url, at}}
  updated_at   TEXT
);
CREATE INDEX IF NOT EXISTS posts_status_slot ON posts (status, slot);

-- Private settings: bundle key for the deploy job, later the network tokens. Never served by the Worker.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT
);

-- Encrypted bundles already loaded, so the deploy job does not load them twice.
CREATE TABLE IF NOT EXISTS bundles (
  name        TEXT PRIMARY KEY,
  sha         TEXT NOT NULL,
  ingested_at TEXT
);

-- Failed logins, for the lockout.
CREATE TABLE IF NOT EXISTS login_fail (
  ip TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_fail_ip_ts ON login_fail (ip, ts);
