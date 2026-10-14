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
    await exec("pnpm", ["--filter", "@workspace/db", "run", "push"], { cwd: root, env, timeout: 60000 });
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/fixtures/berto-variants-postgres-worker.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(result.stdout, /BERTO variant PostgreSQL checks passed/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
