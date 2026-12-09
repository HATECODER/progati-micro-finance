import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DEMO_MODE = 'true';

test('data survives a restart (embedded Postgres on disk)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'progoti-pglite-'));
  const { initDb, closeDb, getDb } = await import('../src/server/db/client.ts');
  const { members } = await import('../src/server/db/schema.ts');
  const { eq } = await import('drizzle-orm');
  try {
    await initDb({ pgliteDir: dir, databaseUrl: '' });
    await getDb().update(members).set({ savingsBalance: 424242 }).where(eq(members.id, 'mem-1'));
    await closeDb();

    await initDb({ pgliteDir: dir, databaseUrl: '' }); // seed must not re-run
    const [m] = await getDb().select().from(members).where(eq(members.id, 'mem-1'));
    assert.equal(m.savingsBalance, 424242);
    await closeDb();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
