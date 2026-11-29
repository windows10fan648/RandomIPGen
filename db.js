import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

const host = process.env.DB_HOST || process.env.TIDB_HOST || process.env.MYSQL_HOST;
const port = process.env.DB_PORT || process.env.TIDB_PORT || process.env.MYSQL_PORT || 3306;
const user = process.env.DB_USERNAME || process.env.TIDB_USERNAME || process.env.MYSQL_USER || process.env.DB_USER;
const password = process.env.DB_PASSWORD || process.env.TIDB_PASSWORD || process.env.MYSQL_PASSWORD || process.env.DB_PASS || '';
const database = process.env.DB_DATABASE || process.env.TIDB_DATABASE || process.env.MYSQL_DATABASE || 'randomipgen';
const sslEnabled = (process.env.DB_SSL || process.env.TIDB_SSL || '').toLowerCase() === 'true' || /tidb/i.test(host || '');

let pool = null;

export function isDbEnabled() {
  return Boolean(host && user);
}

export async function initDb() {
  if (!isDbEnabled()) {
    console.warn('DB not configured; account features disabled.');
    return null;
  }
  pool = mysql.createPool({
    host,
    port: Number(port),
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: 5,
    ssl: sslEnabled ? { rejectUnauthorized: true } : undefined,
  });
  // create database if missing (best effort), non-blocking
  (async () => {
    try {
      const conn = await mysql.createConnection({ host, port: Number(port), user, password, ssl: sslEnabled ? { rejectUnauthorized: true } : undefined });
      await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
      await conn.end();
    } catch (e) {
      // ignore
    }
  })().catch(() => {});

  // schema creation in background so import doesn't block (e.g. tests)
  (async () => {
    const stmts = [
      `CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) UNIQUE NOT NULL,
        email VARCHAR(255) UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id VARCHAR(64) PRIMARY KEY,
        client_secret VARCHAR(255),
        redirect_uris JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS oauth_codes (
        code VARCHAR(128) PRIMARY KEY,
        client_id VARCHAR(64) NOT NULL,
        user_id INT NOT NULL,
        redirect_uri VARCHAR(512),
        code_challenge VARCHAR(255),
        code_challenge_method VARCHAR(16),
        scope VARCHAR(255),
        resource VARCHAR(512),
        expires_at DATETIME NOT NULL,
        used TINYINT DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS oauth_tokens (
        access_token VARCHAR(255) PRIMARY KEY,
        refresh_token VARCHAR(255),
        client_id VARCHAR(64),
        user_id INT NOT NULL,
        scope VARCHAR(255),
        resource VARCHAR(512),
        expires_at DATETIME NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS ip_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        version VARCHAR(8),
        range_name VARCHAR(64),
        addresses JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS user_preferences (
        user_id INT PRIMARY KEY,
        theme VARCHAR(16),
        default_version VARCHAR(8),
        default_range VARCHAR(64),
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
    ];
    for (const s of stmts) {
      try { await pool.query(s); } catch (e) { console.error('Schema error:', e.message); }
    }
  })().catch(() => {});

  return pool;
}

export function getPool() {
  return pool;
}

export async function q(sql, params = []) {
  if (!pool) throw new Error('Database not configured');
  const [rows] = await pool.execute(sql, params);
  return rows;
}