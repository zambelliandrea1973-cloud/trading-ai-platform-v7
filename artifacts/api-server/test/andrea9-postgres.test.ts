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
test("Andrea9 persists one shared portfolio without changing other bots or losing paused exposure", async () => {
  const temp = await mkdtemp(join(tmpdir(), "andrea9-postgres-")), data = join(temp, "data");
  const listener = createServer().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => listener.once("listening", resolve));
  const address = listener.address(); assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  let started = false;
  try {
    await mkdir(join(temp, "socket"));
    await exec("initdb", ["-D", data, "--auth=trust", "--username", "andrea9_test", "--no-locale"]);
    await exec("pg_ctl", ["-D", data, "-l", join(temp, "postgres.log"), "-o", `-F -p ${port} -k ${join(temp, "socket")} -h 127.0.0.1`, "-w", "start"]);
    started = true;
    await exec("createdb", ["-h", "127.0.0.1", "-p", String(port), "-U", "andrea9_test", "andrea9_test"]);
    const env = { ...process.env, DATABASE_URL: `postgresql://andrea9_test@127.0.0.1:${port}/andrea9_test` };
    await exec("pnpm", ["--filter", "@workspace/db", "run", "push"], { cwd: root, env, timeout: 60000 });
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "test/andrea9-postgres-scenario.ts"],
      { cwd: root, env, timeout: 60000 });
    assert.match(result.stdout, /preservation passed/);
    const learning = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "test/andrea9-learning-postgres-scenario.ts"],
      { cwd: root, env, timeout: 60000 });
    assert.match(learning.stdout, /HTTP proof passed/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
