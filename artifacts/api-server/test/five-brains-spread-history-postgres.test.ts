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

test("Five Brains stores and retrieves deduplicated, scoped MT5 spread observations", async () => {
  const temp = await mkdtemp(join(tmpdir(), "five-brains-spread-postgres-"));
  const data = join(temp, "data"), socket = join(temp, "socket");
  const listener = createServer().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => listener.once("listening", resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  let started = false;
  try {
    await mkdir(socket);
    await exec("initdb", ["-D", data, "--auth=trust", "--username", "spread_test", "--no-locale"]);
    await exec("pg_ctl", ["-D", data, "-l", join(temp, "postgres.log"), "-o",
      `-F -p ${port} -k ${socket} -h 127.0.0.1`, "-w", "start"]);
    started = true;
    await exec("createdb", ["-h", "127.0.0.1", "-p", String(port), "-U", "spread_test", "spread_test"]);
    const env = { ...process.env, DATABASE_URL: `postgresql://spread_test@127.0.0.1:${port}/spread_test` };
    await exec("pnpm", ["--filter", "@workspace/db", "run", "push"], { cwd: root, env, timeout: 60_000 });
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/five-brains-spread-postgres-worker.ts"], { cwd: root, env, timeout: 60_000 });
    assert.match(result.stdout, /Five Brains spread PostgreSQL checks passed/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
