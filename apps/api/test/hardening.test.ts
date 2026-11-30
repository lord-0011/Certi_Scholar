import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { MemoryLimitStore, setLimitStore } from '../src/lib/rateLimit.js';
import { UserModel } from '../src/models/user.js';
import { DEMO_EMAILS, disableDemoUsers } from '../src/seedData.js';
import { DEMO_PASSWORD, demoEmail, png, startHarness, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.stop());
beforeEach(() => setLimitStore(new MemoryLimitStore()));

const signIn = (email: string, password: string, ip = '10.0.0.1') =>
  request(h.app).post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ email, password });

describe('sign-in rate limit', () => {
  it('refuses further attempts after too many failures for one email, even with the right password', async () => {
    const email = demoEmail('student2');
    for (let i = 0; i < 10; i++) await signIn(email, 'wrong-password-123').expect(401);
    const blocked = await signIn(email, DEMO_PASSWORD).expect(429);
    expect(blocked.body.error.code).toBe('rate_limited');
    expect(blocked.body.error.message).toMatch(/Too many failed sign-ins\. Try again in \d+ minutes?\./);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // Other accounts are not affected.
    await signIn(demoEmail('officer'), DEMO_PASSWORD).expect(200);
  });

  it('a successful sign-in clears the count for that email', async () => {
    const email = demoEmail('verifier');
    for (let i = 0; i < 9; i++) await signIn(email, 'wrong-password-123').expect(401);
    await signIn(email, DEMO_PASSWORD).expect(200);
    for (let i = 0; i < 9; i++) await signIn(email, 'wrong-password-123').expect(401);
    await signIn(email, DEMO_PASSWORD).expect(200);
  });

  it('limits one address that tries many accounts', async () => {
    for (let i = 0; i < 50; i++) await signIn(`nobody${i}@example.test`, 'wrong-password-123', '10.9.9.9').expect(401);
    await signIn(demoEmail('admin'), DEMO_PASSWORD, '10.9.9.9').expect(429);
    await signIn(demoEmail('admin'), DEMO_PASSWORD, '10.9.9.8').expect(200);
  });
});

describe('upload rate limit', () => {
  it('refuses uploads past the limit per student with 429, before reading the file', async () => {
    const student = await h.login('student2');
    // Count the limit's worth of requests with an empty body (each is refused for having no file, but counted).
    for (let i = 0; i < 60; i++) await student.post('/api/v1/documents').expect(400);
    const res = await student.post('/api/v1/documents').attach('file', png('over-limit'), 'over.png').expect(429);
    expect(res.body.error.message).toMatch(/Too many requests/);
  });
});

describe('sign-out ends the session on the server', () => {
  it('a copied session token stops working after sign-out', async () => {
    const res = await signIn(demoEmail('officer'), DEMO_PASSWORD).expect(200);
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    await request(h.app).get('/api/v1/auth/me').set('Cookie', cookie).expect(200);
    await request(h.app).post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    const after = await request(h.app).get('/api/v1/auth/me').set('Cookie', cookie).expect(401);
    expect(after.body.error.message).toMatch(/Session ended/);
    await signIn(demoEmail('officer'), DEMO_PASSWORD).expect(200); // signing in again works
  });

  it('changing the password ends other sessions but keeps this one', async () => {
    const other = await signIn(demoEmail('student'), DEMO_PASSWORD).expect(200);
    const otherCookie = other.headers['set-cookie'][0].split(';')[0];
    const here = request.agent(h.app);
    await here.post('/api/v1/auth/login').send({ email: demoEmail('student'), password: DEMO_PASSWORD }).expect(200);
    await here.post('/api/v1/auth/me/password').send({ currentPassword: DEMO_PASSWORD, newPassword: 'A-new-password-2026' }).expect(204);
    await here.get('/api/v1/auth/me').expect(200);
    await request(h.app).get('/api/v1/auth/me').set('Cookie', otherCookie).expect(401);
    await here.post('/api/v1/auth/me/password').send({ currentPassword: 'A-new-password-2026', newPassword: DEMO_PASSWORD }).expect(204);
  });

  it('signing out without a session is harmless', async () => {
    await request(h.app).post('/api/v1/auth/logout').expect(204);
    await request(h.app).post('/api/v1/auth/logout').set('Cookie', 'cs_session=not-a-token').expect(204);
  });
});

describe('demonstration accounts in production', () => {
  it('the sign-in page is told whether this is a demo stack', async () => {
    const res = await request(h.app).get('/api/v1/branding').expect(200);
    expect(res.body).toHaveProperty('demo');
    expect(typeof res.body.demo).toBe('boolean');
  });

  it('production start-up disables every demonstration account', async () => {
    const disabled = await disableDemoUsers();
    expect(disabled).toBe(DEMO_EMAILS().length);
    expect(await UserModel.countDocuments({ email: { $in: DEMO_EMAILS() }, active: true })).toBe(0);
    await signIn(demoEmail('admin'), DEMO_PASSWORD, '10.1.1.1').expect(401);
    await UserModel.updateMany({ email: { $in: DEMO_EMAILS() } }, { active: true }); // restore for other tests
  });

  it('configuration refuses demo accounts in production', () => {
    const base = { NODE_ENV: 'production', MONGO_URL: 'mongodb://x/y', JWT_SECRET: 'x'.repeat(32), PRESIGN_SECRET: 'y'.repeat(32), STORAGE_KEY: Buffer.alloc(32).toString('base64'), MALWARE_SCANNER: 'clamav' };
    expect(() => loadConfig({ ...base, SEED_DEMO: 'true', SEED_DEMO_PASSWORD: 'Demo-password-1' })).toThrow(/demo accounts are never created in production/);
  });
});

describe('empty settings in .env', () => {
  it('treats KEY= as not set instead of failing validation', () => {
    const base = { MONGO_URL: 'mongodb://x/y', JWT_SECRET: 'x'.repeat(32), PRESIGN_SECRET: 'y'.repeat(32), STORAGE_KEY: Buffer.alloc(32).toString('base64') };
    const c = loadConfig({ ...base, R2_ENDPOINT: '', GROQ_API_KEY: '', SESSION_TTL_HOURS: '  ' });
    expect(c.R2_ENDPOINT).toBeUndefined();
    expect(c.SESSION_TTL_HOURS).toBe(8);
  });
});
