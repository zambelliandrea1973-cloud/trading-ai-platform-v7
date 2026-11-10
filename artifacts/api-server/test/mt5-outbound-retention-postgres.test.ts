import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile), root = fileURLToPath(new URL("../../../", import.meta.url));

test("isolated PostgreSQL verifies outbound retention and existing queue/ACK behavior", async () => {
  const temp = await mkdtemp(join(tmpdir(), "mt5-retention-")), data = join(temp, "data");
  const listener = createServer().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => listener.once("listening", resolve));
  const address = listener.address(); assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const role = "mt5_retention_test";
  let started = false;
  try {
    await mkdir(join(temp, "socket"));
    await exec("initdb", ["-D", data, "--auth=trust", "--username", role, "--no-locale"]);
    await exec("pg_ctl", ["-D", data, "-l", join(temp, "postgres.log"), "-o",
      `-F -p ${port} -k ${join(temp, "socket")} -h 127.0.0.1`, "-w", "start"]);
    started = true;
    await exec("createdb", ["-h", "127.0.0.1", "-p", String(port), "-U", role, role]);
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: `postgresql://${role}@127.0.0.1:${port}/${role}`,
      MT5_OUTBOUND_POSTGRES_TEST: "true" };
    delete env.NODE_TEST_CONTEXT;
    await exec("pnpm", ["--filter", "@workspace/db", "run", "push"], { cwd: root, env, timeout: 60000 });
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "--test", "--test-reporter=tap", "test/mt5-outbound-postgres.test.ts"],
    { cwd: root, env, timeout: 60000 });
    assert.match(result.stdout, /# fail 0/);
    assert.doesNotMatch(result.stdout, /# skipped [1-9]/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
