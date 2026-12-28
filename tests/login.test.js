import { test } from "node:test";
import assert from "node:assert/strict";
import { Spotify } from "../src/spotify.js";
import { build } from "../src/server.js";

function credentials(saved) {
  return {
    read: () => saved,
    write: (value) => { saved = value; },
    clear: () => { saved = null; },
  };
}

test("login survives a restart and token rotation without transferring playback", async (t) => {
  const store = credentials();
  const client = () => new Spotify("client", "redirect", store);
  const original = client();
  let replacement = "first";
  const grants = [], transfers = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/token")) {
      grants.push(opts.body.get("refresh_token"));
      return Response.json({
        access_token: "private-access",
        refresh_token: replacement,
        expires_in: 3600,
      });
    }
    if (url.endsWith("/devices"))
      return Response.json({ devices: [{ id: "speaker", volume_percent: 28 }] });
    if (opts.method === "GET") return new Response(null, { status: 204 });
    transfers.push(JSON.parse(opts.body));
    return new Response(null, { status: 204 });
  });
  const state = new URL(original.authorize()).searchParams.get("state");
  await original.login({ code: "ok", state });
  await original.list();
  await original.select("speaker");
  assert.deepEqual(store.read(), { refresh: "first", device: "speaker" });

  replacement = "rotated";
  const restored = client();
  await restored.restore();
  assert.equal(restored.device, "speaker");
  assert.equal(restored.volume, 28);
  assert.deepEqual(transfers, [{ device_ids: ["speaker"] }]);
  assert.deepEqual(store.read(), { refresh: "rotated", device: "speaker" });
  replacement = undefined;
  restored.expires = 0;
  await restored.list();
  assert.deepEqual(grants, [null, "first", "rotated"]);
  assert.equal(store.read().refresh, "rotated");

  const { app, local } = build({ spotify: restored, timers: false });
  t.after(() => app.close());
  const headers = { host: new URL(local).host, origin: local };
  const host = await app.inject({ url: "/host", headers });
  headers.cookie = host.headers["set-cookie"].split(";")[0];
  const post = (action, payload = {}) =>
    app.inject({ method: "POST", url: "/action/" + action, headers, payload });
  for (const action of ["start", "end"])
    assert.equal((await post(action, { name: "Test" })).statusCode, 200);
  assert.equal(store.read().refresh, "rotated");
  const view = await app.inject({ url: "/state", headers });
  assert.doesNotMatch(view.body, /private-access|rotated/);
  assert.equal((await post("disconnect")).statusCode, 200);
  assert.equal(store.read(), null);
  assert.equal(restored.access, null);
  assert.equal(restored.device, null);
});

test("temporary failures retain the login, revoked tokens clear it", async (t) => {
  const store = credentials({ refresh: "saved" });
  const sp = new Spotify("client", "redirect", store);
  let error;
  t.mock.method(globalThis, "fetch", async () => {
    if (!error) throw new Error("offline");
    return Response.json({ error }, { status: error === "busy" ? 503 : 400 });
  });
  for (error of [undefined, "busy", "invalid_client"]) {
    await assert.rejects(sp.restore());
    assert.equal(store.read().refresh, "saved");
  }
  error = "invalid_grant";
  await assert.rejects(sp.restore(), /expired/);
  assert.equal(store.read(), null);
  assert.equal(sp.refresh, null);
});

test("an unavailable device leaves Spotify connected for manual selection", async (t) => {
  const sp = new Spotify("client", "redirect", credentials({ refresh: "saved", device: "old" }));
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(url.endsWith("/token")
      ? { access_token: "new", expires_in: 3600 }
      : { devices: [{ id: "other" }, { id: "old", is_restricted: true }] }),
  );
  await sp.restore();
  assert.equal(sp.access, "new");
  assert.ok(!sp.device);
});

test("credential store failures are visible and disconnect can be retried", async () => {
  const locked = () => { throw Error("locked"); };
  const store = { read: locked, write: locked, clear: locked };
  const sp = new Spotify("client", "redirect", store);
  await sp.restore();
  assert.match(sp.storageError, /read/);
  sp.refresh = "saved";
  await sp.remember();
  assert.match(sp.storageError, /save/);
  await sp.disconnect();
  assert.match(sp.storageError, /removed/);
  store.clear = () => {};
  await sp.disconnect();
  assert.equal(sp.storageError, "");
});
