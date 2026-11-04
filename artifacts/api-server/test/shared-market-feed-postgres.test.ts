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
test("batched Axi publication preserves per-channel isolation and freshness in PostgreSQL", async () => {
  const temp = await mkdtemp(join(tmpdir(), "axi-publication-")), data = join(temp, "data");
  const listener = createServer().listen(0, "127.0.0.1");
  await new Promise<void>(resolve => listener.once("listening", resolve));
  const address = listener.address(); assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  let started = false;
  try {
    await mkdir(join(temp, "socket"));
    await exec("initdb", ["-D", data, "--auth=trust", "--username", "axi_test", "--no-locale"]);
    await exec("pg_ctl", ["-D", data, "-l", join(temp, "postgres.log"),
      "-o", `-F -p ${port} -k ${join(temp, "socket")} -h 127.0.0.1`, "-w", "start"]);
    started = true;
    await exec("createdb", ["-h", "127.0.0.1", "-p", String(port), "-U", "axi_test", "axi_test"]);
    const env = { ...process.env, DATABASE_URL: `postgresql://axi_test@127.0.0.1:${port}/axi_test` };
    await exec("pnpm", ["--filter", "@workspace/db", "run", "push"], { cwd: root, env, timeout: 60000 });
    const result = await exec("pnpm", ["--filter", "@workspace/api-server", "exec", "tsx",
      "test/shared-market-feed-postgres-scenario.ts"], { cwd: root, env, timeout: 60000 });
    assert.match(result.stdout, /Axi batch preservation passed/);
  } finally {
    if (started) await exec("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
    await rm(temp, { recursive: true, force: true });
  }
});
