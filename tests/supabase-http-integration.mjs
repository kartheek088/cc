import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const { Pool } = pg;

const DB_URL = process.env.TEST_DB_URL || 'postgres://postgres:testpass@127.0.0.1:54330/postgres';
const POSTGREST_URL = process.env.TEST_POSTGREST_URL || 'http://127.0.0.1:54331';
const JWT_SECRET = process.env.TEST_JWT_SECRET || 'super-secret-ephemeral-jwt-key-32chars!';

function assertSafeLocal(rawUrl, label) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const forbidden = ['supabase.co', 'supabase.in', 'pooler', 'amazonaws.com', 'neon.tech'];
  if (forbidden.some((p) => host.includes(p))) {
    throw new Error(`Refusing to run ${label} against cloud/production host: ${host}`);
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(host) && process.env.CI !== 'true') {
    throw new Error(`Refusing to run ${label} against non-local host: ${host}`);
  }
}

assertSafeLocal(DB_URL, 'DB_URL');
assertSafeLocal(POSTGREST_URL, 'POSTGREST_URL');

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ iat: now, exp: now + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function makeSupabaseClient(baseUrl, jwt) {
  return createClient(baseUrl, jwt, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
}

function startRestGateway() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const targetPath = req.url.replace(/^\/rest\/v1/, '') || '/';
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = { ...req.headers };
      delete headers.host;
      try {
        const upstream = await fetch(`${POSTGREST_URL}${targetPath}`, {
          method: req.method,
          headers,
          body,
        });
        res.statusCode = upstream.status;
        upstream.headers.forEach((v, k) => {
          if (k.toLowerCase() !== 'transfer-encoding') res.setHeader(k, v);
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.end(buf);
      } catch (err) {
        res.statusCode = 502;
        res.end(err.message);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function waitForPostgrest(adminJwt) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${POSTGREST_URL}/`, {
        headers: adminJwt ? { Authorization: `Bearer ${adminJwt}` } : {},
      });
      if (res.ok) {
        const text = await res.text();
        if (text.includes('set_status') && text.includes('moderation_dares')) return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('PostgREST did not become ready with reloaded schema in time');
}

async function main() {
  const pool = new Pool({ connectionString: DB_URL });
  let gateway;
  try {
    const { rows: [precheck] } = await pool.query(`SELECT to_regclass('public.profiles') IS NOT NULL AS has_profiles`);
    if (precheck.has_profiles) {
      throw new Error('Refusing to run: target database already contains public.profiles.');
    }

    console.log('1. Bootstrapping auth schema, PostgREST authenticator, and migrations...');
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'testpass'; END IF;
      END $$;
      GRANT anon, authenticated, service_role TO authenticator;

      CREATE SCHEMA IF NOT EXISTS auth;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

      CREATE TABLE IF NOT EXISTS auth.users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE AS $$
        SELECT NULLIF(
          coalesce(
            current_setting('request.jwt.claim.sub', true),
            (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
          ),
          ''
        )::uuid;
      $$;
    `);

    const root = process.cwd();
    for (const file of [
      'supabase/migrations/001_schema.sql',
      'supabase/migrations/002_grants.sql',
      'supabase/migrations/003_security_and_hardening.sql',
    ]) {
      await pool.query(fs.readFileSync(path.join(root, file), 'utf8'));
    }

    // Reload PostgREST schema cache and wait for OpenAPI to reflect 003 functions
    await pool.query(`NOTIFY pgrst, 'reload schema'`);
    await waitForPostgrest(signJwt({ role: 'authenticated', sub: '00000000-0000-0000-0000-000000000000' }));
    gateway = await startRestGateway();

    const { rows: users } = await pool.query(`
      INSERT INTO auth.users (email, raw_user_meta_data) VALUES
        ('admin@cc.test', '{"full_name":"Admin"}'),
        ('mod@cc.test', '{"full_name":"Moderator"}'),
        ('p1@cc.test', '{"full_name":"Alice","institution":"Club A","phone":"9999999991"}'),
        ('p2@cc.test', '{"full_name":"Bob","institution":"Club B","phone":"9999999992"}'),
        ('susp@cc.test', '{"full_name":"Suspended","institution":"Club C","phone":"9999999993"}')
      RETURNING id, email;
    `);
    const ids = Object.fromEntries(users.map((u) => [u.email, u.id]));
    await pool.query(`UPDATE profiles SET role='super_admin', status='approved' WHERE id=$1`, [ids['admin@cc.test']]);
    await pool.query(`UPDATE profiles SET role='dare_moderator', status='approved' WHERE id=$1`, [ids['mod@cc.test']]);
    await pool.query(`UPDATE profiles SET status='suspended' WHERE id=$1`, [ids['susp@cc.test']]);

    const anonClient = makeSupabaseClient(gateway.url, signJwt({ role: 'anon' }));
    const adminClient = makeSupabaseClient(gateway.url, signJwt({ role: 'authenticated', sub: ids['admin@cc.test'] }));
    const modClient = makeSupabaseClient(gateway.url, signJwt({ role: 'authenticated', sub: ids['mod@cc.test'] }));
    const p1Client = makeSupabaseClient(gateway.url, signJwt({ role: 'authenticated', sub: ids['p1@cc.test'] }));
    const suspClient = makeSupabaseClient(gateway.url, signJwt({ role: 'authenticated', sub: ids['susp@cc.test'] }));

    console.log('2. Verifying @supabase/supabase-js HTTP authorization against PostgREST...');
    // Anon blocked from profiles and RPCs
    const anonProfiles = await anonClient.from('profiles').select('*');
    assert.match(anonProfiles.error?.message || '', /permission denied/i);
    const anonRpc = await anonClient.rpc('generate_assignments');
    assert.match(anonRpc.error?.message || '', /permission denied|Could not find the function/i);

    // Participant blocked from assignments table and role escalation
    const p1Assign = await p1Client.from('assignments').select('*');
    assert.match(p1Assign.error?.message || '', /permission denied/i);
    const p1Escalate = await p1Client.from('profiles').update({ role: 'super_admin' }).eq('id', ids['p1@cc.test']);
    assert.ok(p1Escalate.error, 'Participant must not escalate role');
    assert.ok(p1Escalate.status >= 400, `Expected 4xx status, got ${p1Escalate.status}`);
    const { rows: [p1RoleCheck] } = await pool.query(`SELECT role FROM profiles WHERE id=$1`, [ids['p1@cc.test']]);
    assert.equal(p1RoleCheck.role, 'participant', 'Role must remain participant in DB');

    // Admin approves p1 and p2 via RPC
    const appr1 = await adminClient.rpc('set_status', { p_id: ids['p1@cc.test'], p_status: 'approved' });
    assert.equal(appr1.error, null, `set_status p1 failed: ${JSON.stringify(appr1.error)}`);
    const appr2 = await adminClient.rpc('set_status', { p_id: ids['p2@cc.test'], p_status: 'approved' });
    assert.equal(appr2.error, null);

    // Notification body tampering blocked over HTTP
    const notifTamper = await p1Client.from('notifications').update({ body: 'hacked' }).eq('user_id', ids['p1@cc.test']);
    assert.ok(notifTamper.error, 'Participant must not tamper with notification body');

    // Dare moderator cannot read participant PII from profiles
    const modProfiles = await modClient.from('profiles').select('id,email,phone');
    assert.equal(modProfiles.error, null);
    assert.equal(modProfiles.data.length, 1, 'Moderator should only see own profile, not participant PII');
    assert.equal(modProfiles.data[0].id, ids['mod@cc.test']);

    // Admin generates assignments, p1 gets buddy, suspended user gets nothing
    const gen = await adminClient.rpc('generate_assignments');
    assert.equal(gen.error, null);
    assert.equal(gen.data, 2);

    const p1Buddy = await p1Client.rpc('my_buddy');
    assert.equal(p1Buddy.error, null);
    assert.equal(p1Buddy.data.length, 1);
    assert.equal(p1Buddy.data[0].full_name, 'Bob');

    const suspBuddy = await suspClient.rpc('my_buddy');
    assert.equal(suspBuddy.error, null);
    assert.equal(suspBuddy.data.length, 0);

    const suspDare = await suspClient.rpc('send_dare', {
      p_title: 'Blocked',
      p_desc: 'Should fail for suspended user',
      p_cat: 'General',
      p_diff: 'Easy',
    });
    assert.ok(suspDare.error, 'Suspended user must be rejected from send_dare');

    // p1 sends dare, moderator sees it via moderation_dares RPC (without PII)
    const p1Dare = await p1Client.rpc('send_dare', {
      p_title: 'Sing a Carol',
      p_desc: 'Sing Jingle Bells with your club!',
      p_cat: 'Christmas',
      p_diff: 'Easy',
    });
    assert.equal(p1Dare.error, null);

    const modQueue = await modClient.rpc('moderation_dares', {
      p_status: 'pending_approval',
      p_limit: 25,
      p_offset: 0,
    });
    assert.equal(modQueue.error, null);
    assert.equal(modQueue.data.length, 1);
    assert.equal(modQueue.data[0].title, 'Sing a Carol');
    assert.equal('email' in modQueue.data[0], false);

    // Final reveal locked until admin enables it
    const p1GiverLocked = await p1Client.rpc('my_giver');
    assert.ok(p1GiverLocked.error);
    const revealOn = await adminClient.rpc('set_reveal', { p_on: true });
    assert.equal(revealOn.error, null);
    const p1GiverOpen = await p1Client.rpc('my_giver');
    assert.equal(p1GiverOpen.error, null);
    assert.equal(p1GiverOpen.data, 'Bob');

    console.log('ALL REAL SUPABASE-JS + POSTGREST HTTP INTEGRATION CHECKS PASSED!');
  } finally {
    gateway?.server?.close();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
