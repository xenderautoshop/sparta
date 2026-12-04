-- Opsional: tabel dibuat otomatis oleh server saat pertama dijalankan.
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, hp TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','parent','coach')), pin_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE, cabang TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS app_state(
  key TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS files(
  id TEXT PRIMARY KEY, kind TEXT, mime TEXT, name TEXT, data TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
