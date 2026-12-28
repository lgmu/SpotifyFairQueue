import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spotifyCredentials } from "../src/credentials.js";
import { Spotify } from "../src/spotify.js";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "fairqueue-login-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = join(dir, "data");
  await mkdir(data);
  const db = join(data, "fairqueue.sqlite");
  const file = join(data, "spotify-login.enc");
  const key = join(dir, "private", "login.key");
  const store = (client = "app") => spotifyCredentials(client, db, key);
  return { file, key, store };
}

test("encrypted login survives restarts and refresh token replacement", async (t) => {
  const { file, key, store } = await fixture(t);
  const login = { refresh: "original-token", device: "kitchen-speaker" };
  assert.equal(await store().read(), null);
  await assert.rejects(stat(key), { code: "ENOENT" });
  await store().write(login);
  const first = await readFile(file);
  assert.ok(!first.includes(login.refresh));
  assert.ok(!first.includes(login.device));
  if (process.platform !== "win32") {
    for (const path of [key, file])
      assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  await store().write(login);
  assert.notDeepEqual(await readFile(file), first);
  assert.deepEqual(await store().read(), login);

  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/devices"))
      return Response.json({ devices: [{ id: login.device }] });
    assert.equal(opts.body.get("refresh_token"), login.refresh);
    return Response.json({
      access_token: "access",
      expires_in: 3600,
      refresh_token: "replacement",
    });
  });
  const api = new Spotify("app", "redirect", store());
  await api.restore();
  assert.equal(api.device, login.device);
  assert.equal((await store().read()).refresh, "replacement");
  await api.disconnect();
  assert.equal(await store().read(), null);
  await assert.rejects(stat(file), { code: "ENOENT" });
});

test("wrong client, damaged record and lost key never restore a login", async (t) => {
  const { file, key, store } = await fixture(t);
  const login = { refresh: "test-token" };
  await store().write(login);
  await assert.rejects(store("other").read());
  const record = await readFile(file);
  record[record.length - 1] ^= 1;
  await writeFile(file, record);
  await assert.rejects(store().read());
  await store().write(login);
  await rm(key);
  await assert.rejects(store().read(), { code: "ENOENT" });
  await assert.rejects(stat(key), { code: "ENOENT" });
  await store().write(login);
  assert.deepEqual(await store().read(), login);
});
