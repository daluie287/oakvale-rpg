import { DatabaseSync } from 'node:sqlite';

/**
 * Open (or create) the SQLite database and ensure the schema exists.
 * @param {string} dbPath file path or ':memory:'
 */
export function openDb(dbPath = ':memory:') {
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      username_key TEXT PRIMARY KEY,
      display TEXT NOT NULL,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS saves (
      username_key TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      total_xp INTEGER NOT NULL DEFAULT 0,
      total_level INTEGER NOT NULL DEFAULT 0,
      combat_level INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS saves_total_xp ON saves(total_xp DESC);
  `);
  return db;
}
