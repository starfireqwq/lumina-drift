import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTH_ERROR_CODES, isAuthErrorCode } from '@atelier/shared';

/** Every account error reply carries a machine-readable `code`, so clients can show it in any language. */
async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-auth-codes-'));
  process.env.DATA_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'auth-codes.db');
  process.env.ADMIN_PASSWORD = 'local-auth-codes-admin';
  const { buildApp } = await import('../src/app');
  const app = await buildApp();

  const expectCode = async (
    request: Parameters<typeof app.inject>[0], status: number, code: (typeof AUTH_ERROR_CODES)[number],
  ) => {
    const response = await app.inject(request);
    assert.equal(response.statusCode, status, response.body);
    const body = response.json();
    assert.equal(body.code, code, response.body);
    assert.ok(isAuthErrorCode(body.code));
    assert.equal(typeof body.error, 'string', 'older clients still get a readable sentence');
    return body;
  };

  try {
    const post = (url: string, payload: unknown) => ({ method: 'POST' as const, url, payload: payload as object });
    await expectCode(post('/api/auth/register', { username: '', password: '' }), 400, 'AUTH_CREDENTIALS_REQUIRED');
    await expectCode(post('/api/auth/register', { username: 'codes', password: '123' }), 400, 'AUTH_PASSWORD_TOO_SHORT');
    await expectCode(post('/api/auth/register', { username: 'codes', password: 'secret-1', displayName: ' ' }), 400, 'AUTH_DISPLAY_NAME_INVALID');

    const created = await app.inject(post('/api/auth/register', { username: 'codes', password: 'secret-1' }));
    assert.equal(created.statusCode, 201, created.body);
    const token = created.json().token as string;
    await expectCode(post('/api/auth/register', { username: 'Codes', password: 'secret-2' }), 400, 'AUTH_USERNAME_TAKEN');

    await expectCode(post('/api/auth/login', { username: 'codes' }), 400, 'AUTH_CREDENTIALS_REQUIRED');
    await expectCode(post('/api/auth/login', { username: 'codes', password: 'wrong-pass' }), 401, 'AUTH_INVALID_CREDENTIALS');

    await expectCode({ method: 'GET', url: '/api/auth/me' }, 401, 'AUTH_SESSION_EXPIRED');
    const auth = { authorization: `Bearer ${token}` };
    await expectCode({ method: 'PATCH', url: '/api/auth/profile', headers: auth, payload: { avatarUrl: 'http://example.com/a.png' } },
      400, 'AUTH_AVATAR_INVALID');
    await expectCode({ method: 'PATCH', url: '/api/auth/profile', headers: auth, payload: { avatarUrl: `https://a.example/${'x'.repeat(256 * 1024)}` } },
      400, 'AUTH_AVATAR_TOO_LARGE');

    console.log(`Auth error codes verified (${AUTH_ERROR_CODES.length} known codes).`);
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
