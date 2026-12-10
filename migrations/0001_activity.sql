-- Project portal activity log. No IP addresses or names are stored, except a name an
-- uploader types when adding photos. Rows older than 12 months are removed automatically.
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,          -- project
  at INTEGER NOT NULL,         -- milliseconds since 1970
  event TEXT NOT NULL,         -- login, view, open, offline, upload, logout
  detail TEXT,                 -- document name, number of files, uploader's name
  device TEXT,                 -- random id from a cookie, to tell devices apart
  agent TEXT,                  -- "iPhone · Safari"
  place TEXT                   -- city and country from Cloudflare, e.g. "London, GB"
);
CREATE INDEX activity_slug_at ON activity (slug, at DESC);
