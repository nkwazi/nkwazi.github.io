CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,   -- 1: admin on every tool, and can manage people
  created_at INTEGER NOT NULL
);
CREATE TABLE grants (                    -- per-tool role for everyone else
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('read', 'admin')),
  PRIMARY KEY (user_id, module)
);
CREATE TABLE credentials (               -- passkeys
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,              -- SPKI, base64url
  alg INTEGER NOT NULL,
  counter INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE invites (                   -- one-time links that let a user add a passkey
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,                 -- 'login' or 'register:<user id>'
  expires_at INTEGER NOT NULL
);
CREATE TABLE api_keys (                  -- lets a script call routes marked key: true on one tool
  module TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
