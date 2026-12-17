import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import pg from 'pg';

const { Pool } = pg;
const DB_URL = process.env.TEST_DB_URL || 'postgres://postgres:testpass@127.0.0.1:54329/postgres';

const pool = new Pool({ connectionString: DB_URL, max: 30 });

async function asRole(role, userId, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${role}`);
    if (userId) {
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    } else {
      await client.query(`SELECT set_config('request.jwt.claim.sub', '', true)`);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function expectFail(promise, pattern) {
  let failed = false;
  try {
    await promise;
  } catch (err) {
    failed = true;
    if (pattern) {
      assert.match(err.message, pattern);
    }
  }
  assert.equal(failed, true, `Expected query to fail matching ${pattern}`);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  console.log('1. Bootstrapping Supabase-compatible auth schema and roles...');
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    END $$;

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
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `);

  console.log('2. Applying migrations 001, 002, 003...');
  const root = process.cwd();
  for (const file of [
    'supabase/migrations/001_schema.sql',
    'supabase/migrations/002_grants.sql',
    'supabase/migrations/003_security_and_hardening.sql',
  ]) {
    const sql = fs.readFileSync(path.join(root, file), 'utf8');
    await pool.query(sql);
  }

  console.log('3. Creating test users (super_admin, dare_moderator, participants)...');
  const { rows: users } = await pool.query(`
    INSERT INTO auth.users (email, raw_user_meta_data) VALUES
      ('admin@cc.test', '{"full_name":"Super Admin","role":"super_admin","status":"approved"}'),
      ('mod@cc.test', '{"full_name":"Dare Mod"}'),
      ('p1@cc.test', '{"full_name":"Alice One","phone":"9999999991","institution":"Club A","role":"super_admin","status":"approved"}'),
      ('p2@cc.test', '{"full_name":"Bob Two","phone":"9999999992","institution":"Club B"}'),
      ('p3@cc.test', '{"full_name":"Carol Three","phone":"9999999993","institution":"Club C"}'),
      ('p4@cc.test', '{"full_name":"Dave Suspended","phone":"9999999994","institution":"Club D"}'),
      ('p5@cc.test', '{"full_name":"Eve Pending","phone":"9999999995","institution":"Club E"}')
    RETURNING id, email;
  `);
  const byEmail = Object.fromEntries(users.map((u) => [u.email, u.id]));

  // Verify handle_new_user ignored role/status injection in metadata
  const p1Prof = await pool.query(`SELECT role, status FROM profiles WHERE id = $1`, [byEmail['p1@cc.test']]);
  assert.equal(p1Prof.rows[0].role, 'participant');
  assert.equal(p1Prof.rows[0].status, 'pending');

  // Promote admin & dare_moderator properly (simulating SQL editor)
  await pool.query(`UPDATE profiles SET role='super_admin', status='approved' WHERE id=$1`, [byEmail['admin@cc.test']]);
  await pool.query(`UPDATE profiles SET role='dare_moderator', status='approved' WHERE id=$1`, [byEmail['mod@cc.test']]);

  console.log('4. Testing RLS, privileges, and vertical/horizontal escalation blocks...');
  // Anon cannot call privileged RPCs
  await expectFail(asRole('anon', null, (c) => c.query(`SELECT public.generate_assignments()`)), /permission denied/);
  await expectFail(asRole('anon', null, (c) => c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p1@cc.test']])), /permission denied/);
  await expectFail(asRole('anon', null, (c) => c.query(`SELECT * FROM public.profiles`)), /permission denied/);
  await expectFail(asRole('anon', null, (c) => c.query(`SELECT * FROM public.assignments`)), /permission denied/);

  // Authenticated cannot query assignments directly
  await expectFail(asRole('authenticated', byEmail['p1@cc.test'], (c) => c.query(`SELECT * FROM public.assignments`)), /permission denied/);

  // Non-admin cannot call set_status, generate_assignments, set_reveal
  await expectFail(asRole('authenticated', byEmail['p1@cc.test'], (c) => c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p1@cc.test']])), /forbidden/);
  await expectFail(asRole('authenticated', byEmail['p1@cc.test'], (c) => c.query(`SELECT public.set_reveal(true)`)), /forbidden/);

  // Admin approves p1, p2, p3, p4 (then suspends p4)
  await asRole('authenticated', byEmail['admin@cc.test'], async (c) => {
    await c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p1@cc.test']]);
    await c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p2@cc.test']]);
    await c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p3@cc.test']]);
    await c.query(`SELECT public.set_status($1, 'approved')`, [byEmail['p4@cc.test']]);
  });

  // Participant cannot read other participants' profiles
  const p1ReadOthers = await asRole('authenticated', byEmail['p1@cc.test'], (c) =>
    c.query(`SELECT id FROM public.profiles WHERE id <> $1`, [byEmail['p1@cc.test']])
  );
  assert.equal(p1ReadOthers.rows.length, 0);

  // Dare moderator CANNOT read participant PII from profiles
  const modReadProfiles = await asRole('authenticated', byEmail['mod@cc.test'], (c) =>
    c.query(`SELECT id, email, phone FROM public.profiles WHERE id <> $1`, [byEmail['mod@cc.test']])
  );
  assert.equal(modReadProfiles.rows.length, 0);

  // Participant cannot update role or status
  await expectFail(
    asRole('authenticated', byEmail['p1@cc.test'], (c) =>
      c.query(`UPDATE public.profiles SET role='super_admin' WHERE id=$1`, [byEmail['p1@cc.test']])
    ),
    /permission denied/
  );
  await expectFail(
    asRole('authenticated', byEmail['p1@cc.test'], (c) =>
      c.query(`UPDATE public.profiles SET status='rejected' WHERE id=$1`, [byEmail['p1@cc.test']])
    ),
    /permission denied/
  );

  // Notification tampering blocked (only `read` column updatable)
  await expectFail(
    asRole('authenticated', byEmail['p1@cc.test'], (c) =>
      c.query(`UPDATE public.notifications SET body='tampered' WHERE user_id=$1`, [byEmail['p1@cc.test']])
    ),
    /permission denied/
  );

  console.log('5. Testing concurrent generate_assignments() & cycle integrity...');
  const assignAttempts = await Promise.allSettled([
    asRole('authenticated', byEmail['admin@cc.test'], (c) => c.query(`SELECT public.generate_assignments() AS n`)),
    asRole('authenticated', byEmail['admin@cc.test'], (c) => c.query(`SELECT public.generate_assignments() AS n`)),
    asRole('authenticated', byEmail['admin@cc.test'], (c) => c.query(`SELECT public.generate_assignments() AS n`)),
  ]);
  const assignSuccess = assignAttempts.filter((r) => r.status === 'fulfilled');
  const assignRejected = assignAttempts.filter((r) => r.status === 'rejected');
  assert.equal(assignSuccess.length, 1, 'Exactly one concurrent generate_assignments must succeed');
  assert.equal(assignRejected.length, 2, 'Concurrent duplicate generate_assignments must fail');
  assert.equal(assignSuccess[0].value.rows[0].n, 4);

  // Verify no self-assignments
  const selfAssigns = await pool.query(`SELECT count(*)::int AS c FROM assignments WHERE giver_id = receiver_id`);
  assert.equal(selfAssigns.rows[0].c, 0);

  // Suspend p4 and verify p4 is blocked from buddy/giver/dares/profile updates
  await asRole('authenticated', byEmail['admin@cc.test'], (c) =>
    c.query(`SELECT public.set_status($1, 'suspended')`, [byEmail['p4@cc.test']])
  );
  const p4Buddy = await asRole('authenticated', byEmail['p4@cc.test'], (c) => c.query(`SELECT * FROM public.my_buddy()`));
  assert.equal(p4Buddy.rows.length, 0);
  await expectFail(asRole('authenticated', byEmail['p4@cc.test'], (c) => c.query(`SELECT public.send_dare('Test', 'Description here', 'General', 'Easy')`)), /Not approved/);
  const p4Upd = await asRole('authenticated', byEmail['p4@cc.test'], (c) =>
    c.query(`UPDATE public.profiles SET full_name='Hacker' WHERE id=$1 RETURNING id`, [byEmail['p4@cc.test']])
  );
  assert.equal(p4Upd.rows.length, 0);

  // Pending p5 is also blocked
  await expectFail(asRole('authenticated', byEmail['p5@cc.test'], (c) => c.query(`SELECT public.my_giver()`)), /Not approved/);

  console.log('6. Testing concurrent send_dare() rate limit enforcement...');
  // Ensure p1's receiver is approved (if p1 got p4 who is suspended, re-test with whichever of p1,p2,p3 has an approved receiver)
  const { rows: activePairs } = await pool.query(`
    SELECT a.giver_id FROM assignments a
    JOIN profiles rp ON rp.id = a.receiver_id
    WHERE a.giver_id = ANY($1::uuid[]) AND rp.status = 'approved'
    LIMIT 1
  `, [[byEmail['p1@cc.test'], byEmail['p2@cc.test'], byEmail['p3@cc.test']]]);
  const testGiver = activePairs[0].giver_id;

  const dareBurst = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) =>
      asRole('authenticated', testGiver, (c) =>
        c.query(`SELECT public.send_dare($1, $2, 'Funny', 'Easy')`, [`Dare #${i}`, `Friendly dare description ${i}`])
      )
    )
  );
  const dareOk = dareBurst.filter((r) => r.status === 'fulfilled');
  const dareFail = dareBurst.filter((r) => r.status === 'rejected');
  assert.equal(dareOk.length, 3, 'Strictly 3 concurrent dares allowed (max_dares_per_day = 3)');
  assert.equal(dareFail.length, 7, 'Remaining 7 concurrent dares must be rejected');

  console.log('7. Testing dare moderation, invalid transitions, deadlines, and reveal...');
  const dareId = dareOk[0].value.rows[0].send_dare;

  // Moderator cannot jump pending_approval -> completed
  await expectFail(
    asRole('authenticated', byEmail['mod@cc.test'], (c) =>
      c.query(`SELECT public.moderate_dare($1, 'completed', 'skip')`, [dareId])
    ),
    /Invalid dare or status transition/
  );

  // Moderator approves -> delivered
  await asRole('authenticated', byEmail['mod@cc.test'], (c) =>
    c.query(`SELECT public.moderate_dare($1, 'delivered', 'looks good')`, [dareId])
  );

  // Moderation queue RPC works for dare_moderator without exposing email/phone
  const modQueue = await asRole('authenticated', byEmail['mod@cc.test'], (c) =>
    c.query(`SELECT * FROM public.moderation_dares('delivered', 10, 0)`)
  );
  assert.equal(modQueue.rows.length, 1);
  assert.equal('email' in modQueue.rows[0], false);

  // Receiver accepts dare, then force deadline into past to verify expiration enforcement
  const { rows: [dareRow] } = await pool.query(`SELECT receiver_id FROM dares WHERE id=$1`, [dareId]);
  await asRole('authenticated', dareRow.receiver_id, (c) =>
    c.query(`SELECT public.respond_dare($1, 'accept', '')`, [dareId])
  );
  await pool.query(`UPDATE dares SET deadline = now() - interval '1 hour' WHERE id=$1`, [dareId]);
  const expRes = await asRole('authenticated', dareRow.receiver_id, (c) =>
    c.query(`SELECT public.respond_dare($1, 'submit', 'Completed late!') AS res`, [dareId])
  );
  assert.equal(expRes.rows[0].res, 'expired');
  const { rows: [expiredRow] } = await pool.query(`SELECT status FROM dares WHERE id=$1`, [dareId]);
  assert.equal(expiredRow.status, 'expired', 'Expired dare status must persist in database');

  // Reveal blocked before reveal_enabled=true, works after
  await expectFail(asRole('authenticated', byEmail['p1@cc.test'], (c) => c.query(`SELECT public.my_giver()`)), /Reveal not open/);
  await asRole('authenticated', byEmail['admin@cc.test'], (c) => c.query(`SELECT public.set_reveal(true)`));
  const giverName = await asRole('authenticated', byEmail['p1@cc.test'], (c) => c.query(`SELECT public.my_giver() AS g`));
  assert.ok(giverName.rows[0].g.length > 0);

  console.log('8. Running 700-participant scale & concurrency benchmark...');
  // Reset assignments/dares for clean 700-participant benchmark
  await pool.query(`TRUNCATE dares, assignments, notifications RESTART IDENTITY CASCADE`);
  const bulkStart = performance.now();
  const { rows: bulkUsers } = await pool.query(`
    INSERT INTO auth.users (email, raw_user_meta_data)
    SELECT
      'scale_' || g || '@cc.test',
      jsonb_build_object('full_name', 'Participant ' || g, 'institution', 'Club ' || (g % 20), 'phone', '980000' || lpad(g::text, 4, '0'))
    FROM generate_series(1, 700) AS g
    RETURNING id;
  `);
  await pool.query(`UPDATE profiles SET status='approved' WHERE email LIKE 'scale_%'`);
  const bulkMs = performance.now() - bulkStart;

  const genStart = performance.now();
  const genRes = await asRole('authenticated', byEmail['admin@cc.test'], (c) =>
    c.query(`SELECT public.generate_assignments() AS n`)
  );
  const genMs = performance.now() - genStart;
  assert.equal(genRes.rows[0].n, 703); // 700 scale + p1, p2, p3

  // Paginated admin search benchmark
  const pageTimes = [];
  for (let p = 0; p < 10; p++) {
    const t0 = performance.now();
    await asRole('authenticated', byEmail['admin@cc.test'], (c) =>
      c.query(
        `SELECT id, pid, full_name, email, institution, status FROM profiles WHERE role='participant' ORDER BY created_at DESC LIMIT 25 OFFSET $1`,
        [p * 25]
      )
    );
    pageTimes.push(performance.now() - t0);
  }
  pageTimes.sort((a, b) => a - b);

  // Concurrent my_buddy() + my_giver() burst across 100 participants
  const sampleIds = bulkUsers.slice(0, 100).map((u) => u.id);
  const readTimes = [];
  let readFailures = 0;
  await Promise.all(
    sampleIds.map(async (uid) => {
      const t0 = performance.now();
      try {
        await asRole('authenticated', uid, async (c) => {
          await c.query(`SELECT * FROM public.my_buddy()`);
          await c.query(`SELECT public.my_giver()`);
        });
      } catch {
        readFailures++;
      } finally {
        readTimes.push(performance.now() - t0);
      }
    })
  );
  readTimes.sort((a, b) => a - b);

  // Concurrent send_dare() across 50 distinct participants
  const dareIds = bulkUsers.slice(0, 50).map((u) => u.id);
  const dareTimes = [];
  let dareFailures = 0;
  await Promise.all(
    dareIds.map(async (uid, idx) => {
      const t0 = performance.now();
      try {
        await asRole('authenticated', uid, (c) =>
          c.query(`SELECT public.send_dare($1, $2, 'Christmas', 'Easy')`, [`Scale Dare ${idx}`, `Scale test description ${idx}`])
        );
      } catch {
        dareFailures++;
      } finally {
        dareTimes.push(performance.now() - t0);
      }
    })
  );
  dareTimes.sort((a, b) => a - b);

  console.log('\n=== BENCHMARK RESULTS (700+ Participants, Local Postgres 16) ===');
  console.log(`700-user signup+approval setup: ${bulkMs.toFixed(1)} ms`);
  console.log(`generate_assignments(703):       ${genMs.toFixed(1)} ms`);
  console.log(`Admin pagination (25/page):     p50=${percentile(pageTimes, 50).toFixed(2)} ms, max=${percentile(pageTimes, 100).toFixed(2)} ms`);
  console.log(`100 concurrent buddy+reveal:    p50=${percentile(readTimes, 50).toFixed(2)} ms, p95=${percentile(readTimes, 95).toFixed(2)} ms, max=${percentile(readTimes, 100).toFixed(2)} ms, failures=${readFailures}`);
  console.log(`50 concurrent send_dare():      p50=${percentile(dareTimes, 50).toFixed(2)} ms, p95=${percentile(dareTimes, 95).toFixed(2)} ms, max=${percentile(dareTimes, 100).toFixed(2)} ms, failures=${dareFailures}`);
  console.log('\nALL DATABASE SECURITY, RLS, CONCURRENCY & SCALE CHECKS PASSED!');
}

main()
  .catch((err) => {
    console.error('FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
