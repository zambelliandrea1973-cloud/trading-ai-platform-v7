import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../../", import.meta.url));

test("isolated PostgreSQL preserves main BERTO while verifying, starting and pausing Variante 2", async () => {
  const temp = await mkdtemp(join(tmpdir(), "berto-variants-postgres-"));
  const data = join(temp, "data"), socket = join(temp, "socket");
  const listener = createServer().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => listener.once("listening", resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const role = "berto_variant_test", database = "berto_variant_test";
  let started = false;
  try {
    await mkdir(socket);
    await exec("initdb", ["-D", data, "--auth=trust", "--username", role, "--no-locale", "--encoding=UTF8"]);
    await exec("pg_ctl", ["-D", data, "-l", join(temp, "postgres.log"), "-o",
      `-h 127.0.0.1 -p ${port} -k ${socket}`, "-w", "start"]);
    started = true;
    await exec("createdb", ["-h", "127.0.0.1", "-p", String(port), "-U", role, database]);
    const env = { ...process.env, DATABASE_URL: `postgresql://${role}@127.0.0.1:${port}/${database}` };
    // Upgrade a populated pre-variant schema, not only an empty database.
    const psql = ["-h", "127.0.0.1", "-p", String(port), "-U", role, "-d", database, "-v", "ON_ERROR_STOP=1"];
    await exec("psql", [...psql, "-c", `
      CREATE TABLE berto_demo_runs (
        user_id text PRIMARY KEY, device_id text NOT NULL, account_id text NOT NULL,
        enabled boolean NOT NULL DEFAULT false, activated_at timestamptz NOT NULL,
        state jsonb NOT NULL DEFAULT '{}', lease_owner text, lease_until timestamptz,
        last_cycle_at timestamptz, error text
      );
      INSERT INTO berto_demo_runs(user_id, device_id, account_id, enabled, activated_at, state)
        VALUES ('legacy-owner', 'legacy-pc', '100', true, '2026-10-09T19:30:00Z',
          '{"phase":"MONITORING","initialBalance":5000}');
    `]);
    // Only this disposable database accepts the key-change warning unattended.
    // The preservation assertion below must fail if the tooling truncates it.
    const pushed = await exec("pnpm", ["--filter", "@workspace/db", "run", "push-force"], { cwd: root, env, timeout: 60000 });
    assert.match(pushed.stdout, /Changes applied/, pushed.stdout);
    const preserved = await exec("psql", [...psql, "-At", "-c", `
      SELECT strategy_id || '|' || enabled::text || '|' || (state->>'phase')
      FROM berto_demo_runs WHERE user_id = 'legacy-owner';
    `]);
    assert.equal(preserved.stdout.trim(), "BERTO_GOLDEN_SETUP|true|MONITORING");
    const common = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/shared-market-feed-postgres-worker.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(common.stdout, /Shared market PostgreSQL checks passed/);
    // Exercise the actual PostgreSQL claim ordering, not an in-memory approximation.
    const queueEnv = { ...env, MT5_OUTBOUND_POSTGRES_TEST: "true" } as NodeJS.ProcessEnv;
    // The nested runner must own its reporter rather than inherit the parent's child IPC context.
    delete queueEnv.NODE_TEST_CONTEXT;
    const queue = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "--test", "--test-reporter=tap",
      "test/mt5-outbound-postgres.test.ts"], { cwd: root, env: queueEnv, timeout: 60000 });
    assert.match(queue.stdout, /tests 5/);
    assert.match(queue.stdout, /fail 0/);
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/berto-variants-postgres-worker.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(result.stdout, /BERTO variant PostgreSQL checks passed/);
    const paper = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/berto-simulations-postgres-worker.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(paper.stdout, /BERTO internal simulation PostgreSQL checks passed/);
    const five = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/five-brains-shared-postgres-worker.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(five.stdout, /Five Brains shared PAPER PostgreSQL checks passed/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
