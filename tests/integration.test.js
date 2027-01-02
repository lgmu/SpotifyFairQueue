import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, pollInterval } from "../src/server.js";
import { nextUp, requestConflict } from "../src/tracks.js";
import { Spotify } from "../src/spotify.js";
import { party, add } from "../src/party.js";
function browser({ app, local, lan }, admin = false) {
  const origin = admin ? local : lan;
  let cookie = "";
  async function req(url, payload) {
    const res = await app.inject({
      url,
      method: payload ? "POST" : "GET",
      headers: {
        host: new URL(origin).host,
        origin,
        cookie,
        ...(payload ? { "content-type": "application/json" } : {}),
      },
      payload,
      remoteAddress: admin ? "127.0.0.1" : "192.168.1.3",
    });
    if (res.headers["set-cookie"])
      cookie = res.headers["set-cookie"].split(";")[0];
    return res;
  }
  return {
    req,
    post: (a, b = {}) => req("/action/" + a, b),
    state: async () => (await req("/state")).json(),
  };
}
const opts = { ip: "192.168.1.2", timers: false };
test("the LAN display works without joining and never grants host access", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true), screen = browser(server);
  for (const client of [h, screen]) {
    const page = await client.req("/display");
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers["set-cookie"], undefined);
    assert.equal((await client.post("pause")).statusCode, 400);
  }
  await h.req("/host");
  await h.post("open");
  assert.equal((await screen.req("/qr")).statusCode, 200);
  const display = async (client) => (await client.req("/state?display=1")).json();
  for (const client of [screen, h]) {
    const s = await display(client);
    assert.equal(s.host, false);
    assert.equal(s.invite, server.lan + "/");
    assert.ok(s.current && s.queue.length);
    assert.ok(s.people.every((u) => Number.isInteger(u.total) && !u.session));
    for (const key of ["history", "settings", "devices", "addresses", "me", "error"])
      assert.equal(s[key], undefined);
  }
  assert.equal((await screen.state()).queue, undefined);
  assert.equal((await screen.post("add", { input: "demo19" })).statusCode, 400);
  await h.post("end");
  assert.equal((await display(screen)).queue, undefined);
});

test("only the host can set a valid accent and it applies to the active party", async (t) => {
  const server = build(opts);
  t.after(() => server.app.close());
  const h = browser(server, true), guest = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Friday" });
  const color = "#1db954";
  const set = (client, value) => client.post("settings", { key: "accent", value });
  for (const value of ["#c5afff", "#ffafd5", "#ffcf49", "#8acbff", "#46dfcf", color]) {
    assert.equal((await set(h, value)).statusCode, 200);
    assert.equal((await guest.state()).accent, value);
  }
  assert.equal((await guest.state()).accent, color);
  await guest.post("join", { name: "Sam" });
  assert.equal((await set(guest, "#c5afff")).statusCode, 400);
  for (const invalid of ["green", "#fff", "#931e30", "#ffffff", "#12345678", "#123456;", null, 123456])
    assert.equal((await set(h, invalid)).statusCode, 400);
  assert.equal((await h.state()).accent, color);
  assert.equal((await guest.state()).accent, color);
  const display = (await guest.req("/state?display=1")).json();
  assert.equal(display.accent, color);
  assert.equal(display.settings, undefined);
  await h.post("end");
  assert.equal((await guest.state()).accent, undefined);
  await h.post("start", { name: "Saturday" });
  assert.equal((await h.state()).accent, undefined);
});

test("the guest address follows the active party and respects locked joins", async (t) => {
  const server = build(opts);
  t.after(() => server.app.close());
  const h = browser(server, true), g = browser(server);
  await h.req("/host");
  assert.equal((await g.state()).active, false);
  assert.equal((await g.post("join", { name: "Sam" })).statusCode, 400);
  await h.post("start", { name: "Friday" });
  assert.equal((await h.state()).invite, server.lan + "/");
  const qr = await h.req("/qr");
  assert.equal(qr.statusCode, 200);
  assert.equal((await g.post("join", { name: "Sam" })).statusCode, 200);
  await h.post("open");
  const visitor = browser(server);
  const closed = await visitor.state();
  assert.equal(closed.name, "Friday");
  assert.equal(closed.participantCount, 1);
  assert.equal(closed.open, false);
  assert.equal((await visitor.post("join", { name: "Lee" })).statusCode, 400);
  assert.ok((await g.state()).me);
  await h.post("open");
  assert.equal((await visitor.post("join", { name: "Lee" })).statusCode, 200);
  await h.post("end");
  assert.equal((await visitor.state()).name, undefined);
  await h.post("start", { name: "Saturday" });
  assert.deepEqual((await h.req("/qr")).rawPayload, qr.rawPayload);
  const next = await visitor.state();
  assert.equal(next.name, "Saturday");
  assert.equal(next.participantCount, 0);
  assert.equal(next.me, undefined);
  assert.equal(next.queue, undefined);
});

test("invitation, host isolation, participant ownership and ending", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true),
    g = browser(server),
    other = browser(server);
  await h.req("/host");
  assert.equal((await g.req("/host")).statusCode, 400);
  assert.equal((await g.post("pause")).statusCode, 400);
  const preview = await g.state();
  assert.equal(preview.name, "Friday Night");
  assert.equal(preview.open, true);
  assert.equal(preview.participantCount, 8);
  for (const field of ["queue", "people", "current", "history", "settings"])
    assert.equal(preview[field], undefined);
  assert.equal((await g.post("join", { name: "Sam" })).statusCode, 200);
  await other.post("join", { name: "Val" });
  const added = await g.post("add", { input: "demo19" });
  assert.equal(added.statusCode, 200);
  const duplicate = await g.post("add", { input: "demo19" });
  assert.equal(duplicate.statusCode, 400);
  assert.equal(duplicate.json().songConflict, true);
  assert.match(duplicate.json().error, /Already queued/);
  const s = await g.state();
  assert(!s.invite && !s.people.some((u) => u.session));
  assert.equal(s.people.find((u) => u.id === s.me).total, undefined);
  const total = async () => (await h.state()).people.find((u) => u.id === s.me).total;
  assert.equal(await total(), 1);
  const key = s.queue.find((t) => t.id === "demo19").key;
  assert.equal(added.json().key, key);
  assert.equal([s.locked, ...s.queue][added.json().position - 1].key, key);
  assert.equal((await other.post("remove", { key })).statusCode, 400);
  assert.equal(await total(), 1);
  assert.equal((await g.post("remove", { key })).statusCode, 200);
  assert.equal(await total(), 0);
  const retry = await g.post("add", { input: "demo19" });
  assert.equal(await total(), 1);
  assert.equal((await h.post("remove", { key: retry.json().key })).statusCode, 200);
  assert.equal(await total(), 0);
  await h.post("end");
  assert.equal((await g.state()).active, false);
  assert.equal((await g.post("add", { input: "demo19" })).statusCode, 400);
});
test("clearing requests preserves host totals for locked, current and skipped songs", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  const count = async () =>
    (await h.state()).people.reduce((sum, user) => sum + user.total, 0);
  assert.equal(await count(), 12);
  await h.post("next");
  assert.equal(await count(), 12);
  await h.post("clear");
  assert.equal(await count(), 3);
});

const item = (id) => ({
  id,
  name: "Track",
  external_ids: { isrc: "test-" + id },
  artists: [{ name: "Artist" }],
  type: "track",
  duration_ms: 200000,
});
test("search and pasted links expose cooldowns for skipped recordings without changing cached tracks", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "test";
  spotify.device = "speaker";
  const old = "A".repeat(22), alternate = "B".repeat(22);
  let current = old;
  const result = { id: alternate, isrc: "test-" + old, ms: 200000 };
  spotify.search = async () => [result];
  spotify.api = async (path) => {
    assert.equal(path, "me/player");
    return { device: { id: "speaker" }, item: item(current), is_playing: true };
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true), g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Room" });
  await g.post("join", { name: "Sam" });
  await server.tick();
  const search = async () => (await g.post("search", { input: "track" })).json()[0];
  assert.equal((await search()).playedAgo, undefined);
  current = "C".repeat(22);
  now += 30001;
  await server.tick();
  now += 12000;
  assert.deepEqual((await g.state()).history, []);
  assert.equal((await search()).playedAgo, 12000);
  const input = "spotify:track:" + alternate;
  assert.equal((await g.post("preview", { input })).json().playedAgo, 12000);
  assert.equal((await g.post("add", { input })).json().songConflict, true);
  assert.equal(result.playedAgo, undefined);
  await h.post("clear-history");
  assert.equal((await search()).playedAgo, undefined);
  assert.equal((await g.post("add", { input })).statusCode, 200);
});

test("live mode with fake Spotify, persists locks and resumes after restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fq-"));
  const spotify = new Spotify("client", "redirect");
  spotify.access = "mock";
  spotify.device = "speaker";
  let current = "A".repeat(22),
    posts = 0;
  const next = "B".repeat(22);
  spotify.api = async (path, method) => {
    if (path === "me/player")
      return {
        device: { id: "speaker", is_active: true },
        item: item(current),
        progress_ms: 3000,
        is_playing: true,
      };
    if (path === "me/player/queue") return { currently_playing: item(current), queue: [] };
    if (path === "tracks/" + next) return item(next);
    assert.equal(method, "POST");
    assert.match(path, /^me\/player\/queue\?uri=/);
    posts++;
  };
  const create = () =>
    build({ ...opts, spotify, dbPath: join(dir, "room.sqlite") });
  let server = create();
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true });
  });
  let h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Party" });
  await h.post("settings", { key: "accent", value: "#1db954" });
  const g = browser(server);
  await g.post("join", { name: "Sam" });
  assert.equal(
    (await g.post("add", { input: "spotify:track:" + next })).statusCode,
    200,
  );
  await server.tick();
  assert.equal(posts, 1);
  await server.app.close();
  server = create();
  h = browser(server, true);
  await h.req("/host");
  assert.equal((await h.state()).accent, "#1db954");
  assert.equal((await h.state()).locked.id, next);
  current = next;
  await server.tick();
  const s = await h.state();
  assert.equal(s.current.by, s.people[0].id);
  assert.equal(s.locked, null);
  assert.equal(posts, 1);
});
test("background recovery restores a missing request after an unexpected track", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "mock";
  spotify.device = "speaker";
  const song = "R".repeat(22);
  let current = "external", queued = [], writes = 0;
  spotify.api = async (path, method) => {
    if (path === "me/player")
      return { device: { id: "speaker", is_active: true }, item: item(current), is_playing: true };
    if (path === "me/player/queue")
      return { currently_playing: item(current), queue: queued };
    if (path === "tracks/" + song) return item(song);
    assert.equal(method, "POST");
    assert.equal(new URLSearchParams(path.split("?")[1]).get("uri"), "spotify:track:" + song);
    writes++;
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true), g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Party" });
  await g.post("join", { name: "Sam" });
  await g.post("add", { input: "spotify:track:" + song });
  const poll = async () => {
    now += 30001;
    await server.tick();
    const state = await h.state();
    assert.equal(state.error, "");
    return state;
  };
  const { locked } = await poll();
  current = "unexpected";
  queued = [item("manual"), item(song)];
  const behind = await poll();
  assert.equal(behind.deliveryStatus, "behind");
  const display = (await browser(server).req("/state?display=1")).json();
  for (const view of [behind, await g.state(), display]) {
    assert.deepEqual(nextUp(view).map((t) => t.id), ["manual", song]);
    assert.equal(view.spotifyPreview[0].id, "manual");
    assert.equal(view.spotifyPreview[0].manual, true);
  }
  assert.equal(writes, 1);
  current = "manual";
  queued = [item(song)];
  const next = await poll();
  assert.equal(next.deliveryStatus, "queued");
  assert.equal(nextUp(next)[0].id, song);
  assert.deepEqual(next.spotifyPreview, []);
  assert.equal(writes, 1);
  current = "unexpected-again";
  queued = [];
  assert.equal((await poll()).deliveryStatus, "checking");
  assert.equal(writes, 1);
  assert.deepEqual((await poll()).locked, locked);
  assert.equal(writes, 2);
  queued = [item(song)];
  await poll();
  assert.equal((await poll()).deliveryStatus, "queued");
  current = song;
  const played = await poll();
  assert.equal(played.locked, null);
  assert.equal(played.current.key, locked.key);
  assert.equal(writes, 2);
});

test("Next up preserves repeats, skips episodes and limits only suggestions", () => {
  const sp = new Spotify();
  const queue = [
    item("first"), item("second"), { type: "episode" }, item("fourth"),
    item("reserved"), item("after"), item("reserved"), item("after"),
    item("four"), item("five"), item("six"), item("seven"), item("eight"),
    item("nine"), item("ten"), item("hidden"),
  ];
  sp.previewQueue({}, null, { queue }, 5);
  const room = {
    settings: { duplicates: true },
    locked: { id: "reserved", key: "lock" },
    queue: [{ id: "pending", key: "request" }],
    spotifyPreview: sp.preview.tracks,
  };
  const tracks = nextUp(room);
  assert.deepEqual(tracks.map((t) => t.id), [
    "first", "second", "fourth", "reserved", "pending",
    "after", "reserved", "after", "four", "five",
    "six", "seven", "eight", "nine", "ten",
  ]);
  assert.deepEqual(tracks.filter((t) => t.manual), tracks.slice(0, 3));
  assert.equal(requestConflict(room, room.locked), "Already queued · #4");
  assert.equal(requestConflict(room, room.queue[0]), "Already queued · #5");
  assert.equal(requestConflict(room, tracks[0]), "");
  assert.deepEqual(nextUp({ queue: [], spotifyPreview: tracks.slice(5) }), tracks.slice(5));
  assert.deepEqual(nextUp({ queue: room.queue }), room.queue);
});

test("timeout recovery checks the entire queue and requires consecutive reliable misses", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_active: true };
  const p = party("Test");
  add(p, "Sam", { id: "later", ms: 100000 });
  add(p, "Lee", { id: "next", ms: 100000 });
  let queue = [], writes = 0, saved;
  sp.api = async (path, method) => {
    if (path === "me/player") return { device, item: item("now"), is_playing: true };
    if (path === "me/player/queue") {
      if (!queue) throw Error("offline");
      return { currently_playing: item("now"), queue };
    }
    assert.equal(method, "POST");
    if (++writes === 1) throw Object.assign(Error("timeout"), { uncertain: true });
  };
  await sp.sync(p, () => (saved = structuredClone(p)));
  assert.equal(saved.delivery, "uncertain");
  const sync = async (elapsed) => {
    now += elapsed;
    await sp.sync(saved, () => {});
  };
  const before = structuredClone(saved);
  await sync(10000);
  queue = [...Array(8).fill(item("other")), item("later")];
  await sync(2000);
  assert.equal(saved.recovery.status, "behind");
  assert.equal(sp.preview.tracks.length, 8);
  assert.ok(sp.preview.tracks.every((t) => t.manual));
  queue = [];
  await sync(29999);
  assert.equal(saved.recovery.status, "behind");
  await sync(1);
  queue = null;
  await sync(2000);
  queue = [];
  await sync(2000);
  assert.equal(writes, 1);
  await sync(2000);
  assert.equal(writes, 2);
  assert.deepEqual(saved.turns, before.turns);
  assert.deepEqual(saved.pending, before.pending);
  assert.deepEqual(saved.locked, before.locked);
  for (const delay of [20000, 40000, 60000, 60000]) {
    const count = writes;
    await sync(delay - 1);
    await sync(1);
    assert.equal(writes, count);
    await sync(2000);
    assert.equal(writes, count + 1);
  }
});
test("PKCE includes loopback redirect and validates the login state", async () => {
  const sp = new Spotify(
    "test-client",
    "http://127.0.0.1:27173/auth/spotify/callback",
  );
  const params = new URL(sp.authorize()).searchParams;
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("redirect_uri"), sp.redirect);
  assert(!params.has("code_verifier"));
  await assert.rejects(sp.login({ code: "test", state: "invalid" }));
  let request;
  sp.token = async (fields) => {
    request = fields;
  };
  await sp.login({ code: "test", state: params.get("state") });
  assert.equal(request.code_verifier, sp.verifier);
  await assert.rejects(sp.login({ code: "test", state: params.get("state") }));
});
test("playlist export defaults to requests and both scopes skip, deduplicate and batch in order", async () => {
  const sp = new Spotify();
  const batches = [];
  sp.api = async (path, method, payload) => {
    assert.equal(method, "POST");
    if (path === "me/playlists") {
      assert.deepEqual(payload, { name: "Friday", public: false });
      return { id: "123", external_urls: { spotify: "link" } };
    }
    assert.equal(path, "playlists/123/items");
    batches.push(payload.uris);
  };
  const history = Array.from({ length: 102 }, (_, id) => ({
    id,
    by: "Sam",
    reason: id === 1 ? "skipped" : "played",
  })).reverse();
  history.unshift(
    { id: 0, by: "Lee", reason: "played" },
    { id: 50, by: "Sam", reason: "played" },
    { id: "autoplay", reason: "played" },
  );
  assert.equal(await sp.export({ history, name: "Friday" }), "link");
  assert.deepEqual(
    batches.map((b) => b.length),
    [100, 1],
  );
  assert.deepEqual(batches[0].slice(0, 2), [
    "spotify:track:0",
    "spotify:track:2",
  ]);
  const requests = batches.flat();
  batches.length = 0;
  await sp.export({ history, name: "Friday" }, "all");
  assert.deepEqual(batches.flat(), [...requests, "spotify:track:autoplay"]);
  assert.deepEqual(batches.map((b) => b.length), [100, 2]);
});

function player(t, respond) {
  const sp = new Spotify("test", "http://127.0.0.1");
  sp.access = "test";
  sp.device = "speaker";
  t.mock.method(globalThis, "fetch", respond);
  return sp;
}

test("player writes accept empty, whitespace and plain text success without parsing", async (t) => {
  const responses = [
    new Response(null, { status: 204 }),
    new Response(" "),
    new Response("OK"),
  ];
  const calls = [];
  const sp = player(t, (url, options) => {
    calls.push([new URL(url).pathname, options.method]);
    assert.equal(options.headers["Content-Type"], undefined);
    return responses.shift();
  });
  for (const a of ["pause", "next", "play"]) await sp.control(a);
  assert.deepEqual(calls, [
    ["/v1/me/player/pause", "PUT"],
    ["/v1/me/player/next", "POST"],
    ["/v1/me/player/play", "PUT"],
  ]);
});
test("403 checks actual play state and exposes refused skips without repeating", async (t) => {
  let writes = 0;
  const sp = player(t, (_, options) => {
    if (options.method === "GET")
      return Response.json({
        device: { id: "speaker" },
        is_playing: false,
        actions: { disallows: { skipping_next: true } },
      });
    writes++;
    return Response.json(
      { error: { message: "Restriction violated", reason: "DISALLOW" } },
      { status: 403 },
    );
  });
  await sp.control("pause");
  await assert.rejects(
    sp.control("next"),
    /403.*Restriction violated.*DISALLOW/,
  );
  assert.equal(writes, 2);
});
test("no command replay after connection loss and no false success on another device", async (t) => {
  let writes = 0,
    device = "speaker";
  const sp = player(t, (_, options) => {
    if (options.method === "GET")
      return Response.json({
        device: { id: device },
        item: { id: "new" },
        is_playing: false,
      });
    writes++;
    throw Error("reset");
  });
  sp.lastTrack = "old";
  await sp.control("next");
  device = "other";
  await assert.rejects(sp.control("pause"), /active Spotify device changed/);
  assert.equal(writes, 2);
});
test("joined guests search tracks, filter unavailable results and queue cached metadata", async (t) => {
  const id = "T".repeat(22);
  const calls = [];
  const spotify = player(t, (url) => {
    calls.push(new URL(url));
    return Response.json({
      tracks: { items: [null, { ...item("x"), is_playable: false }, item(id)] },
    });
  });
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true),
    g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Room" });
  const input = "R&B + jazz";
  assert.equal((await g.post("search", { input })).statusCode, 400);
  await g.post("join", { name: "Jo" });
  assert.equal((await g.post("search", { input: " " })).statusCode, 400);
  const tracks = (await g.post("search", { input })).json();
  assert.deepEqual(
    tracks.map((t) => t.id),
    [id],
  );
  assert.equal(calls[0].pathname, "/v1/search");
  assert.equal(calls[0].searchParams.get("q"), input);
  assert.equal(calls[0].searchParams.get("type"), "track");
  assert.equal(
    (await g.post("add", { input: "spotify:track:" + id })).statusCode,
    200,
  );
  assert.equal((await h.state()).queue[0].id, id);
  assert.equal(calls.length, 1);
});

test("song search caches each offset and advances past unavailable tracks", async (t) => {
  const calls = [];
  const spotify = player(t, (url) => {
    const params = new URL(url).searchParams;
    const offset = Number(params.get("offset"));
    calls.push([offset, params.get("limit")]);
    return Response.json({
      tracks: {
        items: offset === 20 ? [] : offset ? [item("second")] : [null, item("first")],
        next: offset ? null : "next page",
      },
    });
  });
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Room" });
  const page = (offset) => h.post("search", { input: "AB", offset, live: offset > 0 });
  for (const invalid of [-10, 1, 1000, "10"])
    assert.equal((await page(invalid)).statusCode, 400);
  const first = (await page(0)).json();
  assert.equal(first.next, 10);
  assert.deepEqual(first.tracks.map((t) => t.id), ["first"]);
  const second = (await page(first.next)).json();
  assert.equal(second.next, null);
  assert.equal(second.checkNext, 20);
  const end = (await page(second.checkNext)).json();
  assert.equal(end.next, null);
  assert.equal(end.checkNext, null);
  assert.deepEqual(second.tracks.map((t) => t.id), ["second"]);
  assert.deepEqual((await page(0)).json(), first);
  assert.deepEqual((await page(10)).json(), second);
  assert.deepEqual(calls, [[0, "10"], [10, "10"], [20, "10"]]);
});

test("guests browse public playlist pages and queue only the chosen song", async (t) => {
  const id = "Ab".repeat(11), first = "A".repeat(22), second = "B".repeat(22);
  const input = "https://open.spotify.com/intl-de/playlist/" + id + "?si=secret";
  let visible = true;
  const calls = [];
  const spotify = player(t, (url) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(pathname);
    if (pathname === "/v1/playlists/" + id)
      return Response.json({ name: "Dance", public: visible });
    assert.equal(pathname, "/v1/playlists/" + id + "/items");
    if (searchParams.get("offset") === "6")
      return Response.json({ items: [{ item: item(second) }], next: null });
    assert.equal(searchParams.get("offset"), "0");
    return Response.json({
      items: [
        null, { item: null }, { item: item(first) },
        { is_local: true, item: item("local") },
        { item: { ...item("podcast"), type: "episode" } },
        { item: { ...item("blocked"), is_playable: false } },
      ],
      next: "next page",
    });
  });
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true), g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Room" });
  assert.equal((await g.post("search", { input })).statusCode, 400);
  await g.post("join", { name: "Jo" });
  assert.equal((await g.post("search", { input, offset: -1 })).statusCode, 400);
  assert.equal(calls.length, 0);
  const page = (await g.post("search", { input })).json();
  assert.equal(page.name, "Dance");
  assert.equal(page.next, 6);
  assert.deepEqual(page.tracks.map((t) => t.id), [first]);
  const last = (await g.post("search", {
    input: "spotify:playlist:" + id, offset: page.next,
  })).json();
  assert.equal(last.next, null);
  assert.deepEqual(last.tracks.map((t) => t.id), [second]);
  assert.deepEqual((await h.state()).queue, []);
  const request = { input: "spotify:track:" + second };
  assert.equal((await g.post("add", request)).statusCode, 200);
  assert.equal((await g.post("add", request)).statusCode, 400);
  assert.deepEqual((await h.state()).queue.map((t) => t.id), [second]);
  assert.equal(calls.length, 4);
  assert.equal(JSON.stringify(spotify.usage).includes(id), false);
  visible = false;
  const hidden = await g.post("search", { input });
  assert.equal(hidden.statusCode, 400);
  assert.match(hidden.json().error, /public playlist/);
  assert.equal(calls.length, 5);
});

test("skip outside FairQueue polls past a stale response and stops once the song changes", async (t) => {
  let now = 100000,
    reads = 0,
    skips = 0;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "test";
  spotify.device = "speaker";
  spotify.api = async (path, method) => {
    if (method === "POST") {
      assert.match(path, /^me\/player\/next\?/);
      skips++;
      return;
    }
    assert.equal(path, "me/player");
    reads++;
    return {
      device: { id: "speaker" },
      item: item(reads < 3 ? "old" : "new"),
      is_playing: true,
      progress_ms: 199000,
    };
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const host = browser(server, true);
  await host.req("/host");
  await host.post("start", { name: "Room" });
  await server.tick();
  assert.equal((await host.state()).current.id, "old");
  assert.equal((await host.post("next")).statusCode, 200);
  now += 200;
  await server.tick();
  assert.equal(reads, 2);
  now += 400;
  await server.tick();
  assert.equal((await host.state()).current.id, "new");
  now += 900;
  await server.tick();
  assert.equal(reads, 3);
  assert.equal(skips, 1);
  const history = (await host.state()).history;
  assert.deepEqual(history, []);
});

test("selected speaker volume follows Spotify and accepts both slider endpoints", async (t) => {
  let reported = 37;
  const calls = [];
  const spotify = player(t, (url, opts) => {
    const { pathname, searchParams } = new URL(url);
    const device = {
      id: "speaker",
      name: "Living room",
      is_active: true,
      volume_percent: reported,
      supports_volume: true,
    };
    if (pathname.endsWith("/devices"))
      return Response.json({ devices: [device] });
    if (opts.method === "GET")
      return Response.json({ device, item: item("A"), is_playing: true });
    if (pathname.endsWith("/volume"))
      calls.push([
        opts.method,
        searchParams.get("device_id"),
        searchParams.get("volume_percent"),
      ]);
    return new Response(null, { status: 204 });
  });
  await spotify.list();
  await spotify.select("speaker");
  assert.equal(spotify.volume, 37);
  for (const n of [0, 100]) {
    await spotify.control("volume", n);
    assert.equal(spotify.volume, n);
  }
  reported = 64;
  await spotify.sync(party("Room"), () => {});
  assert.equal(spotify.volume, 64);
  for (const n of [-1, 101, 2.1])
    await assert.rejects(spotify.control("volume", n), /Invalid volume/);
  spotify.readVolume({ supports_volume: false });
  await assert.rejects(spotify.control("volume", 40), /playback device/);
  assert.deepEqual(calls, [
    ["PUT", "speaker", "0"],
    ["PUT", "speaker", "100"],
  ]);
});

test("volume is host only and does not pause demo playback", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true),
    g = browser(server);
  await h.req("/host");
  assert.equal((await g.post("volume", { value: 0 })).statusCode, 400);
  assert.equal((await h.post("volume", { value: 0 })).statusCode, 200);
  const state = await h.state();
  assert.equal(state.volume, 0);
  assert.equal(state.current.playing, true);
});

test("late volume readings cannot undo a recent change or a second adjustment", async (t) => {
  let now = 10000;
  t.mock.method(Date, "now", () => now);
  const sp = player(t, () => new Response(null, { status: 204 }));
  const report = (volume_percent) =>
    sp.readVolume({ volume_percent, supports_volume: true });
  report(37);
  await sp.control("volume", 55);
  await sp.control("volume", 0);
  report(37);
  assert.equal(sp.volume, 0);
  report(55);
  assert.equal(sp.volume, 0);
  report(0);
  report(37);
  assert.equal(sp.volume, 37);
  await sp.control("volume", 80);
  now += 5000;
  report(37);
  assert.equal(sp.volume, 37);
});

test("guest move only accepts pending tracks from the same participant", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true),
    g = browser(server),
    other = browser(server);
  await h.req("/host");
  await g.post("join", { name: "Sam" });
  await other.post("join", { name: "Val" });
  for (const input of ["demo15", "demo16", "demo17"])
    await g.post("add", { input });
  const state = await g.state();
  const owned = (s) => s.queue.filter((t) => t.by === s.me);
  const [a, b, c] = owned(state);
  const move = { key: c.key, target: a.key };
  assert.equal((await other.post("move", move)).statusCode, 400);
  assert.equal(
    (await g.post("move", { ...move, target: state.locked.key })).statusCode,
    400,
  );
  assert.equal((await g.post("move", move)).statusCode, 200);
  assert.deepEqual(
    owned(await g.state()).map((t) => t.key),
    [c.key, a.key, b.key],
  );
});

test("five guests share search results while playback bypasses slow searches", async (t) => {
  const spotify = new Spotify();
  spotify.access = "test";
  spotify.device = "speaker";
  const first = Promise.withResolvers(),
    release = Promise.withResolvers();
  let calls = 0,
    active = 0,
    peak = 0,
    pauses = 0;
  spotify.search = async (query) => {
    calls++;
    peak = Math.max(peak, ++active);
    first.resolve();
    await release.promise;
    active--;
    return [{ id: "A".repeat(22), title: query, ms: 60000 }];
  };
  spotify.control = async () => {
    pauses++;
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const host = browser(server, true);
  await host.req("/host");
  await host.post("start", { name: "Room" });
  const guests = Array.from({ length: 5 }, () => browser(server));
  await Promise.all(
    guests.map((g, i) => g.post("join", { name: "Jo" + i })),
  );
  const search = (g, input, live = true) => g.post("search", { input, live });
  assert.equal((await search(guests[0], "ab")).statusCode, 400);
  const pending = guests.map((g, i) =>
    search(g, ["mira vale", "MIRA  Vale", "second", "third", "fourth"][i]),
  );
  await first.promise;
  try {
    await new Promise((resolve) => setImmediate(resolve));
    const result = await Promise.race([
      host.post("pause"),
      new Promise((resolve) => setTimeout(resolve, 500).unref()),
    ]);
    assert.equal(result?.statusCode, 200);
    assert.equal(pauses, 1);
  } finally {
    release.resolve();
  }
  const responses = await Promise.all(pending);
  assert(responses.every((r) => r.statusCode === 200));
  assert.equal(peak, 2);
  assert.equal(calls, 4);
  assert.equal((await search(guests[4], " mira VALE ")).statusCode, 200);
  assert.equal(calls, 4);
  assert.equal((await search(guests[1], "ab", false)).statusCode, 200);
  assert.equal(calls, 5);
});

test("skip publishes playback while the Spotify preview is pending", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "test";
  spotify.device = "speaker";
  const device = { id: spotify.device, is_active: true };
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  let current = "old";
  spotify.api = async (path, method) => {
    if (method === "POST") {
      assert.match(path, /^me\/player\/next\?/);
      return;
    }
    if (path === "me/player")
      return current && { device, item: item(current), is_playing: true };
    assert.equal(path, "me/player/queue");
    if (current === "old") return { queue: [item("next")] };
    started.resolve();
    return response.promise;
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const host = browser(server, true);
  await host.req("/host");
  await host.post("start", { name: "Skip" });
  await server.tick();
  const initial = await host.state();
  assert.equal(initial.spotifyPreview[0].id, "next");
  assert.equal(initial.spotifyPreviewPending, false);

  await host.post("next");
  current = null;
  now += 200;
  await server.tick();
  assert.equal((await host.state()).spotifyPreviewPending, true);

  current = "next";
  now += 400;
  const poll = server.tick();
  await started.promise;
  const pending = await host.state();
  assert.equal(pending.current.id, "next");
  assert.equal(pending.spotifyPreviewPending, true);
  response.resolve({ currently_playing: item("next"), queue: [] });
  await poll;
  const settled = await host.state();
  assert.equal(settled.spotifyPreviewPending, false);
  assert.deepEqual(settled.spotifyPreview, []);
});

test("Spotify preview stays alongside pending and locked requests without duplicating the reservation", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "mock";
  spotify.device = "speaker";
  const device = { id: spotify.device, is_active: true };
  const requested = "R".repeat(22);
  let current = "external", reads = 0, writes = 0;
  spotify.api = async (path, method) => {
    if (path === "me/player")
      return { device, item: item(current), is_playing: true };
    if (path === "me/player/queue") {
      reads++;
      if (current === "unavailable") throw Error("offline");
      return {
        currently_playing: item(current),
        queue: [
          ...(writes && current === "external" ? [item(requested)] : []),
          null,
          { ...item("podcast"), type: "episode" },
          ...Array.from({ length: 11 }, (_, i) => item(current + i)),
        ],
      };
    }
    if (path === "tracks/" + requested) return item(requested);
    assert.equal(method, "POST");
    assert.match(path, /^me\/player\/queue\?/);
    writes++;
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const host = browser(server, true), guest = browser(server);
  await host.req("/host");
  await host.post("start", { name: "Preview" });
  await guest.post("join", { name: "Sam" });
  const poll = async () => {
    now += 30001;
    await server.tick();
    return host.state();
  };
  const first = await poll();
  assert.deepEqual(first.spotifyPreview.map((t) => t.id),
    Array.from({ length: 10 }, (_, i) => "external" + i));
  assert.deepEqual(first.queue, []);
  assert.deepEqual(first.history, []);
  assert.deepEqual((await guest.state()).spotifyPreview, first.spotifyPreview);
  now += 29999;
  await server.tick();
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  await guest.post("add", { input: "spotify:track:" + requested });
  assert.deepEqual((await host.state()).spotifyPreview, first.spotifyPreview);
  now += 1;
  await server.tick();
  const reserved = await host.state();
  assert.equal(reserved.locked.id, requested);
  assert.deepEqual(reserved.spotifyPreview, first.spotifyPreview);
  assert.deepEqual((await poll()).spotifyPreview, first.spotifyPreview);
  assert.equal(reads, 3);
  assert.equal(writes, 1);
  current = requested;
  assert.equal((await poll()).spotifyPreview[0].id, requested + "0");
  current = "another";
  assert.equal((await poll()).spotifyPreview[0].id, "another0");
  current = "unavailable";
  const state = await poll();
  assert.deepEqual(state.spotifyPreview, []);
  assert.equal(state.spotifyPreviewPending, false);
  assert.equal(state.current.id, current);
  assert.equal(state.error, "");
  assert.equal(writes, 1);
});

test("private playback follows queue IDs, preserves reservations and returns to normal sync", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_private_session: true, is_active: true };
  const state = { device, item: null, is_playing: false, progress_ms: null };
  let current = "external",
    reads = 0;
  const writes = [];
  sp.api = async (path, method) => {
    if (path === "me/player") return state;
    if (path === "me/player/queue") {
      reads++;
      return { currently_playing: item(current), queue: [item("other")] };
    }
    assert.equal(method, "POST");
    const params = new URLSearchParams(path.split("?")[1]);
    assert.equal(params.get("device_id"), sp.device);
    writes.push(params.get("uri"));
  };
  const p = party("Private");
  add(p, "Sam", { id: "one", ms: 200000 });
  add(p, "Lee", { id: "two", ms: 200000 });
  const save = () => {
    assert.equal(p.delivery, "uncertain");
    assert.equal(p.locked.id, writes.length ? "two" : "one");
  };
  const sync = (from) => sp.sync(p, save, undefined, from);
  await sync();
  assert.equal(p.current.id, current);
  assert.equal(p.current.title, "Track");
  assert.equal(p.current.privateSession, true);
  assert.equal(p.current.playing, null);
  assert.equal(p.current.progress, null);
  await sync();
  assert.deepEqual(writes, ["spotify:track:one"]);
  current = "one";
  await sync();
  assert.equal(p.current.by, "Sam");
  assert.equal(p.locked.id, "two");
  assert.equal(p.delivery, "sent");
  current = "two";
  await sync("one");
  assert.equal(p.history[0].reason, "skipped");
  assert.equal(p.current.by, "Lee");
  assert.equal(p.locked, null);
  assert.equal(sp.preview.tracks[0].id, "other");
  current = "another";
  await sync();
  assert.equal(p.history[0].reason, "played");
  assert.deepEqual(writes, ["spotify:track:one", "spotify:track:two"]);
  device.is_private_session = false;
  Object.assign(state, {
    item: item(current),
    is_playing: true,
    progress_ms: 1234,
  });
  assert.equal(reads, 5);
  now += 30000;
  await sync();
  assert.equal(reads, 6); // The queue preview also expired.
  assert.equal(p.current.privateSession, false);
  assert.equal(p.current.progress, 1234);
  assert.equal(p.current.playing, true);
});

test("private queue advances once for a substituted release", async () => {
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_private_session: true, is_active: true };
  const writes = [];
  let current = item("external");
  sp.api = async (path, method) => {
    if (path === "me/player") return { device, item: null };
    if (path === "me/player/queue") return { currently_playing: current };
    assert.equal(method, "POST");
    writes.push(new URLSearchParams(path.split("?")[1]).get("uri"));
  };
  const p = party("Private");
  add(p, "Sam", {
    id: "requested",
    isrc: "USWB11201119",
    title: "A Place for My Head",
    artist: "Linkin Park",
    ms: 184683,
    explicit: false,
  });
  add(p, "Lee", { id: "next", title: "Somewhere I Belong", ms: 213933 });
  const sync = (room) => sp.sync(room, () => {});
  await sync(p);
  current = {
    ...item("played"),
    name: "A Place for My Head",
    external_ids: { isrc: "USWB10001203" },
    artists: [{ name: "Linkin Park" }],
    duration_ms: 184640,
    explicit: false,
  };
  const played = current;
  for (const change of [
    { duration_ms: 185000 },
    { artists: [{ name: "Another artist" }] },
    { explicit: true },
    { name: "A Place for My Head (Live)" },
  ]) {
    const unrelated = structuredClone(p);
    current = { ...played, ...change };
    await sync(unrelated);
    assert.equal(unrelated.recovery.status, "waiting");
    await sync(unrelated);
    assert.equal(unrelated.locked.id, "requested");
  }
  assert.deepEqual(writes, ["spotify:track:requested"]);
  current = played;
  await sync(p);
  await sync(p);
  assert.equal(p.current.id, "played");
  assert.equal(p.current.by, "Sam");
  assert.equal(p.current.requestedId, "requested");
  assert.equal(p.locked.id, "next");
  assert.equal(p.history.length, 1);
  assert.deepEqual(writes, ["spotify:track:requested", "spotify:track:next"]);
});

test("private queue lookup requires the active selected device and a current track", async () => {
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: "other", is_private_session: true, is_active: true };
  const p = party("Private");
  add(p, "Sam", { id: "one", ms: 200000 });
  let reads = 0;
  sp.api = async (path) => {
    if (path === "me/player") return { device, item: null };
    assert.equal(path, "me/player/queue");
    reads++;
    return { currently_playing: null, queue: [item("later")] };
  };
  const sync = () => sp.sync(p, () => assert.fail("unexpected reservation"));
  await assert.rejects(sync, /selected device/);
  device.id = sp.device;
  device.is_active = false;
  await assert.rejects(sync, /active Spotify device/);
  device.is_active = true;
  device.is_private_session = false;
  await assert.rejects(sync, /selected device/);
  assert.equal(reads, 0);
  device.is_private_session = true;
  await assert.rejects(sync, /No current track/);
  assert.equal(reads, 1);
  assert.equal(p.current, null);
  assert.equal(p.pending.length, 1);
});

test("private toggle reverses a 403 once and remembers the accepted command", async (t) => {
  const spotify = new Spotify();
  spotify.device = "speaker";
  spotify.access = "mock";
  const device = { id: "speaker", is_private_session: true, is_active: true };
  const writes = [];
  spotify.api = async (path, method) => {
    if (path === "me/player") return { device, is_playing: false };
    if (path === "me/player/queue") return { currently_playing: item("one") };
    assert.equal(method, "PUT");
    writes.push(path);
    if (writes.length === 1)
      throw Object.assign(Error("Denied"), { statusCode: 403 });
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Private" });
  await server.tick();
  for (const expected of ["pause", "play", "pause"]) {
    assert.equal((await h.post("toggle")).statusCode, 200);
    const { current } = await h.state();
    assert.equal(current.privateAction, expected);
    assert.equal(current.playing, null);
  }
  assert.deepEqual(writes, ["pause", "play", "pause", "play"].map(
    (action) => "me/player/" + action + "?device_id=speaker",
  ));
});

test("private toggle respects Spotify restrictions and never loops or reverses timeouts", async () => {
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_private_session: true, is_active: true };
  const state = { device, actions: { disallows: { pausing: true } } };
  const room = party("Private");
  const writes = [];
  let failure = { statusCode: 403 };
  sp.api = async (path) => {
    if (path === "me/player") return state;
    if (path === "me/player/queue") return { currently_playing: item("one") };
    writes.push(path.split("?")[0]);
    throw Object.assign(Error("Denied"), failure);
  };
  await sp.sync(room, () => {});
  assert.equal(room.current.privateAction, "play");
  const toggle = () => sp.control("toggle", undefined, room.current.privateAction);
  await assert.rejects(toggle(), /Denied/);
  assert.deepEqual(writes.splice(0), ["me/player/play"]);
  state.actions.disallows = {};
  await assert.rejects(toggle(), /Denied/);
  assert.deepEqual(writes.splice(0), ["me/player/play", "me/player/pause"]);
  device.is_restricted = true;
  await assert.rejects(toggle(), /Denied/);
  assert.deepEqual(writes.splice(0), ["me/player/play"]);
  device.is_restricted = false;
  failure = { uncertain: true };
  await assert.rejects(toggle(), /Denied/);
  assert.deepEqual(writes, ["me/player/play"]);
});

test("explicit private play and pause commands never reverse on failure", async (t) => {
  const spotify = new Spotify();
  spotify.device = "speaker";
  spotify.access = "mock";
  const calls = [];
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Private" });
  spotify.api = async (path, method) => {
    if (path === "me/player")
      return {
        device: { id: "speaker", is_private_session: true, is_active: true },
        is_playing: false,
      };
    if (path === "me/player/queue") return { currently_playing: item("one") };
    calls.push([path, method]);
    if (calls.length > 2)
      throw Object.assign(Error("Denied"), { statusCode: 403 });
  };
  await server.tick();
  for (const action of ["play", "pause"]) {
    assert.equal((await h.post(action)).statusCode, 200);
    const { current } = await h.state();
    assert.equal(current.playing, null);
    assert.equal(current.progress, null);
  }
  assert.deepEqual(calls, [
    ["me/player/play?device_id=speaker", "PUT"],
    ["me/player/pause?device_id=speaker", "PUT"],
  ]);
  await assert.rejects(spotify.control("pause"), /Denied/);
});

test("only the host can clear history and restart both exports without clearing the queue", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.device = "speaker";
  spotify.access = "mock";
  const ids = ["A", "B", "C", "D"].map((letter) => letter.repeat(22));
  let current = "external";
  const saved = [];
  spotify.api = async (path, method, body) => {
    if (path === "me/player")
      return { device: { id: "speaker", is_active: true }, item: item(current),
        progress_ms: 199000, is_playing: true };
    if (path === "me/player/queue") return { currently_playing: item(current), queue: [] };
    if (path.startsWith("tracks/")) return item(path.slice(7));
    if (path.startsWith("me/player/queue?")) return;
    if (path === "me/playlists") return { id: "p", external_urls: { spotify: "url" } };
    assert.equal(path, "playlists/p/items");
    saved.push(body.uris);
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true), g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Party" });
  await g.post("join", { name: "Sam" });
  for (const id of ids)
    assert.equal((await g.post("add", { input: "spotify:track:" + id })).statusCode, 200);
  const play = async (id) => {
    current = id;
    now += 10001;
    await server.tick();
  };
  await play("external");
  await play(ids[0]);
  await play(ids[1]);
  assert.equal((await g.post("clear-history")).statusCode, 400);
  const before = await h.state();
  assert.equal(before.history.length, 2);
  assert.equal(before.locked.id, ids[2]);
  assert.equal(before.queue[0].id, ids[3]);
  assert.equal((await h.post("clear-history")).statusCode, 200);
  const after = await h.state();
  assert.deepEqual(after.history, []);
  assert.deepEqual((await g.state()).history, []);
  assert.equal(after.canExport, false);
  for (const key of ["current", "locked", "queue", "vote"])
    assert.deepEqual(after[key], before[key]);
  for (const playlistScope of ["all", "requests"])
    assert.equal((await h.post("export", { playlistScope })).statusCode, 400);
  await play(ids[2]);
  for (const playlistScope of ["all", "requests"])
    assert.equal((await h.post("export", { playlistScope })).statusCode, 200);
  const fresh = ["spotify:track:" + ids[1]];
  assert.deepEqual(saved, [fresh, fresh]);
});

test("Spotify-only history can be saved without any FairQueue requests", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.device = "speaker";
  spotify.access = "mock";
  let current = "first";
  const saved = [];
  spotify.api = async (path, method, body) => {
    if (path === "me/player")
      return { device: { id: "speaker", is_active: true }, item: item(current),
        progress_ms: 199000, is_playing: true };
    if (path === "me/player/queue") return { queue: [] };
    if (path === "me/playlists") return { id: "p", external_urls: { spotify: "url" } };
    assert.equal(path, "playlists/p/items");
    saved.push(body.uris);
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Party" });
  await server.tick();
  assert.equal((await h.state()).canExport, false);
  now += 10001;
  current = "second";
  await server.tick();
  assert.equal((await h.state()).canExport, true);
  assert.equal((await h.post("export", { playlistScope: "requests" })).statusCode, 400);
  assert.equal((await h.post("export", { playlistScope: "all" })).statusCode, 200);
  assert.deepEqual(saved, [["spotify:track:first"]]);
});

test("manual, end-session and last-party exports honor the selected scope", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.device = "1";
  spotify.access = "mock";
  const created = [],
    saved = [];
  let index = 0;
  let fail = false;
  const trackId = (i) => String(i % 35).padStart(22, "0");
  spotify.api = async (path, method, body) => {
    if (path === "me/player")
      return {
        device: { id: "1", is_active: true },
        item: item(trackId(index)),
        progress_ms: 199000,
        is_playing: true,
      };
    if (path.startsWith("tracks/")) return item(path.slice(7));
    if (path === "me/player/queue") return { currently_playing: item(trackId(index)), queue: [] };
    assert.equal(method, "POST");
    if (path.startsWith("me/player/queue?")) return;
    if (path === "me/playlists") {
      if (fail) throw Object.assign(Error("Spotify unavailable"), { statusCode: 503 });
      created.push(body);
      return {
        id: "saved-" + created.length,
        external_urls: { spotify: "url" },
      };
    }
    assert.equal(path, "playlists/saved-" + created.length + "/items");
    saved.push(body.uris);
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Saturday" });
  const guest = browser(server);
  await guest.post("join", { name: "Sam" });
  for (; index < 41; index++) {
    // The first song and the last six plays come from Spotify itself.
    if (index < 34) {
      const input = "spotify:track:" + trackId(index + 1);
      assert.equal((await guest.post("add", { input })).statusCode, 200);
    }
    await server.tick();
    now += 10001;
  }
  const { history } = await h.state();
  assert.equal(history.length, 40);
  assert.equal(history.at(-1).id, trackId(0));
  assert.equal(history[0].id, trackId(4));
  assert.equal((await h.state()).canExport, true);
  assert.equal((await h.post("export")).statusCode, 200);
  const save = { savePlaylist: true, playlistScope: "all" };
  assert.equal((await guest.post("end", save)).statusCode, 400);
  assert.equal((await h.post("end", { ...save, playlistScope: "invalid" })).statusCode, 400);
  assert.equal((await h.state()).active, true);
  fail = true;
  assert.equal((await h.post("end", save)).statusCode, 503);
  assert.equal((await h.state()).active, true);
  fail = false;
  assert.equal((await h.post("end", save)).json().url, "url");
  assert.equal((await h.state()).active, false);
  assert.equal((await h.post("export", { playlistScope: "all" })).statusCode, 200);
  assert.equal((await h.post("export", { playlistScope: "requests" })).statusCode, 200);
  const all = Array.from({ length: 35 }, (_, i) => "spotify:track:" + trackId(i));
  const requests = all.slice(1);
  assert.deepEqual(saved, [requests, all, all, requests]);
  assert.equal(created.length, 4);
  for (const body of created)
    assert.deepEqual(body, { name: "Saturday", public: false });
  assert.deepEqual((await h.state()).history, history);
});

test("Liked Songs checks and updates use the track URI and accept empty responses", async (t) => {
  const methods = [];
  const sp = player(t, (url, options) => {
    const u = new URL(url);
    assert.equal(
      u.pathname,
      options.method === "GET" ? "/v1/me/library/contains" : "/v1/me/library",
    );
    assert.equal(u.searchParams.get("uris"), "spotify:track:song");
    methods.push(options.method);
    return options.method === "GET"
      ? Response.json([true])
      : new Response(null);
  });
  const scopes = new URL(sp.authorize()).searchParams.get("scope").split(" ");
  for (const scope of [
    "user-library-read",
    "user-library-modify",
    "playlist-modify-private",
  ])
    assert.ok(scopes.includes(scope));
  assert.ok(!scopes.includes("playlist-read-private"));
  assert.equal(await sp.liked("song"), true);
  assert.equal(await sp.liked("song", false), false);
  assert.equal(await sp.liked("song", true), true);
  assert.deepEqual(methods, ["GET", "DELETE", "PUT"]);
});

test("only the host can read or change the current song's liked status", async (t) => {
  const spotify = new Spotify();
  spotify.access = "mock";
  spotify.device = "speaker";
  spotify.api = async () => ({
    device: { id: "speaker" },
    item: item("live"),
    is_playing: true,
  });
  let liked = true;
  spotify.liked = async (id, value) => {
    assert.equal(id, "live");
    return (liked = value ?? liked);
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true),
    g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Room" });
  await server.tick();
  assert.equal((await g.post("liked", { id: "live" })).statusCode, 400);
  assert.equal(
    (await g.post("liked", { id: "live", value: false })).statusCode,
    400,
  );
  assert.equal(
    (await h.post("liked", { id: "old", value: false })).statusCode,
    400,
  );
  assert.equal(
    (await h.post("liked", { id: "live", value: "no" })).statusCode,
    400,
  );
  assert.deepEqual((await h.post("liked", { id: "live" })).json(), {
    liked: true,
  });
  assert.deepEqual(
    (await h.post("liked", { id: "live", value: false })).json(),
    { liked: false },
  );
  assert.equal((await h.state()).current.liked, undefined);
});

test("reservations recover only on the active device with consistent playback", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_active: true };
  const p = party("Room");
  const key = add(p, "Sam", { id: "song", ms: 200000 });
  let current = "external", writes = 0;
  sp.api = async (path, method) => {
    if (path === "me/player")
      return { device, item: item("external"), is_playing: true };
    if (path === "me/player/queue")
      return { currently_playing: item(current), queue: [] };
    assert.equal(method, "POST");
    writes++;
  };
  const poll = async () => {
    now += 10000;
    await sp.sync(p, () => {});
  };
  await poll();
  await poll();
  device.is_active = false;
  await poll();
  device.is_active = true;
  await poll();
  current = "song";
  await poll();
  current = "external";
  await poll();
  assert.equal(writes, 1);
  await poll();
  assert.equal(writes, 2);
  assert.equal(p.locked.key, key);
});

test("a queue rejection only fails a request when Spotify confirms it is unplayable", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_active: true };
  const p = party("Test");
  add(p, "Sam", { id: "one", ms: 200000 });
  add(p, "Lee", { id: "two", ms: 200000 });
  let playable = true;
  sp.api = async (path, method) => {
    if (path === "me/player")
      return { device, item: item("external"), is_playing: true };
    if (path === "me/player/queue")
      return { currently_playing: item("external"), queue: [] };
    if (path === "tracks/one") return { ...item("one"), is_playable: playable };
    assert.equal(method, "POST");
    if (path.includes("one")) throw Object.assign(Error("Denied"), { statusCode: 403 });
  };
  const poll = async () => {
    now += 10000;
    await sp.sync(p, () => {});
  };
  await assert.rejects(poll(), /Denied/);
  assert.equal(p.locked.id, "one");
  playable = false;
  await poll();
  await poll();
  assert.equal(p.locked, null);
  assert.equal(p.failed[0].id, "one");
  assert.deepEqual(p.history, []);
  assert.deepEqual(p.turns, []);
  await poll();
  assert.equal(p.locked.id, "two");
});

test("rate limits and a failed retry survive a restart without duplicating a request", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const dir = mkdtempSync(join(tmpdir(), "fq-retry-"));
  const song = "R".repeat(22);
  let queued = [], writes = 0, calls = 0;
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    calls++;
    const path = new URL(url).pathname;
    if (path === "/v1/tracks/" + song) return Response.json(item(song));
    if (path === "/v1/me/player")
      return Response.json({
        device: { id: "speaker", is_active: true },
        item: item("external"),
        is_playing: true,
      });
    assert.equal(path, "/v1/me/player/queue");
    if (method === "GET")
      return Response.json({ currently_playing: item("external"), queue: queued });
    assert.equal(method, "POST");
    if (++writes === 1)
      return new Response(null, { status: 429, headers: { "Retry-After": "45" } });
    return new Response(null, { status: 503 });
  });
  const create = () => {
    const spotify = new Spotify();
    spotify.access = "mock";
    spotify.device = "speaker";
    spotify.expires = Infinity;
    return build({ ...opts, spotify, dbPath: join(dir, "room.sqlite") });
  };
  let server = create();
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true });
  });
  let h = browser(server, true);
  const guest = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Retry" });
  await guest.post("join", { name: "Sam" });
  await guest.post("add", { input: "spotify:track:" + song });
  await server.tick();
  const first = await h.state();
  assert.equal(first.deliveryStatus, "waiting");
  assert.equal((await guest.state()).deliveryStatus, undefined);
  const before = calls;
  now += 44000;
  await server.tick();
  assert.equal(calls, before);
  now += 1000;
  await server.tick();
  assert.equal(writes, 1);
  now += 10000;
  await server.tick();
  assert.equal(writes, 2);
  assert.equal((await h.state()).deliveryStatus, "waiting");
  await server.app.close();
  server = create();
  h = browser(server, true);
  await h.req("/host");
  for (const delay of [0, 10000, 10000]) {
    now += delay;
    await server.tick();
    assert.equal(writes, 2);
  }
  queued = [item(song)];
  now += 10000;
  await server.tick();
  const recovered = await h.state();
  assert.equal(recovered.deliveryStatus, "queued");
  assert.deepEqual(recovered.locked, first.locked);
  assert.equal(writes, 2);
});

test("private playback recognizes a delayed alternate release after a timeout", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const device = { id: sp.device, is_private_session: true, is_active: true };
  const alternate = { ...item("alternate"), explicit: false, duration_ms: 200050 };
  let current = item("external"), queue = [], reads = 0, writes = 0;
  sp.api = async (path, method) => {
    if (path === "me/player") return { device, item: null };
    if (path === "me/player/queue") {
      reads++;
      return { currently_playing: current, queue };
    }
    assert.equal(method, "POST");
    writes++;
    throw Object.assign(Error("timeout"), { uncertain: true });
  };
  const p = party("Private");
  const key = add(p, "Sam", {
    id: "requested", title: "Track", artist: "Artist", ms: 200000,
    explicit: false, isrc: "test-requested",
  });
  const poll = async () => {
    now += 10000;
    await sp.sync(p, () => {});
  };
  await poll();
  current = item("unexpected");
  await poll();
  queue = [alternate];
  await poll();
  assert.equal(p.recovery.status, "queued");
  assert.deepEqual(sp.preview.tracks, []);
  current = alternate;
  queue = [];
  await poll();
  assert.equal(p.current.key, key);
  assert.equal(p.current.by, "Sam");
  assert.equal(p.locked, null);
  assert.equal(p.recovery, undefined);
  assert.equal(reads, 4);
  assert.equal(writes, 1);
});

test("one host selection retries a stuck transfer and publishes only the active speaker", async (t) => {
  const transfers = [];
  const firstWrite = Promise.withResolvers();
  const spotify = player(t, (url, opts) => {
    const path = new URL(url).pathname;
    if (path === "/v1/me/player/queue")
      return Response.json({ currently_playing: item("song"), queue: [] });
    assert.equal(path, "/v1/me/player");
    if (opts.method === "PUT") {
      transfers.push(JSON.parse(opts.body));
      firstWrite.resolve();
      return new Response(null, { status: 204 });
    }
    const moved = transfers.length === 2;
    return Response.json({
      device: { id: moved ? "new" : "speaker", is_active: true, volume_percent: moved ? 42 : 10 },
      item: item("song"),
      is_playing: true,
    });
  });
  spotify.devices = [{ id: "new", name: "Kitchen", volume_percent: 5 }];
  spotify.preferredDevice = "speaker";
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Party" });
  await server.tick();
  const selecting = h.post("select", { id: "new" });
  await firstWrite.promise;
  assert.equal((await h.state()).device, "speaker");
  assert.equal(spotify.preferredDevice, "speaker");
  assert.equal((await selecting).statusCode, 200);
  assert.deepEqual(transfers, [
    { device_ids: ["new"], play: true },
    { device_ids: ["new"], play: true },
  ]);
  await server.tick();
  const state = await h.state();
  assert.equal(state.device, "new");
  assert.equal(spotify.preferredDevice, "new");
  assert.equal(state.error, "");
  assert.equal(state.volume, 42);
  assert.equal(state.current.playing, true);
  assert.deepEqual(state.history, []);
});

test("a delayed paused transfer tolerates empty playback and sends no extra command", async () => {
  const sp = new Spotify();
  sp.device = "old";
  sp.devices = [{ id: "new", name: "Kitchen" }];
  const reports = ["old", null, "new"];
  const commands = [];
  sp.api = async (path, method, body) => {
    assert.equal(path, "me/player");
    if (method === "PUT") {
      commands.push(body);
      throw Object.assign(Error("timeout"), { uncertain: true });
    }
    const id = reports.shift();
    return id ? { device: { id, is_active: true }, is_playing: false } : null;
  };
  await sp.select("new");
  assert.deepEqual(commands, [{ device_ids: ["new"] }]);
  assert.equal(sp.device, "new");
});

test("an unconfirmed switch leaves the saved device unchanged and stops after one retry", async () => {
  const sp = new Spotify();
  sp.device = sp.preferredDevice = "old";
  sp.devices = [{ id: "new", name: "Kitchen" }];
  let writes = 0;
  sp.api = async (path, method) => {
    if (method === "PUT") writes++;
    else return { device: { id: "old", is_active: true }, is_playing: true };
  };
  await assert.rejects(sp.select("new"), /confirmed the switch to Kitchen/);
  assert.equal(writes, 2);
  assert.equal(sp.device, "old");
  assert.equal(sp.preferredDevice, "old");
});

test("a slow switch waits through a missing player without resending the transfer", async () => {
  const sp = new Spotify();
  sp.device = "old";
  sp.devices = [{ id: "new", name: "Ramsey" }];
  const reports = ["old", "old", "old", "old", null, null, null, "new"];
  let writes = 0;
  sp.api = async (path, method) => {
    if (method === "PUT") {
      writes++;
      return;
    }
    const id = reports.shift();
    return id ? { device: { id, is_active: true }, is_playing: true } : null;
  };
  await sp.select("new");
  assert.equal(writes, 1);
  assert.equal(sp.device, "new");
});

test("skip voting counts joined participants once and waits for Spotify to change tracks", async (t) => {
  let now = 100000, skips = 0;
  t.mock.method(Date, "now", () => now);
  const spotify = new Spotify();
  spotify.access = "test";
  spotify.device = "speaker";
  spotify.api = async (path, method) => {
    if (method === "POST") {
      assert.match(path, /^me\/player\/next\?/);
      skips++;
      return;
    }
    return {
      device: { id: "speaker" },
      item: item(skips ? "new" : "old"),
      is_playing: true,
      progress_ms: 10000,
    };
  };
  const server = build({ ...opts, spotify });
  t.after(() => server.app.close());
  const h = browser(server, true);
  await h.req("/host");
  await h.post("start", { name: "Friday" });
  await server.tick();
  const guests = [];
  for (const name of ["Sam", "Jo", "Kim", "Pat"]) {
    const g = browser(server);
    await g.post("join", { name });
    guests.push(g);
  }
  const [a, b, c, d] = guests;
  const { id, total, required } = (await h.state()).vote;
  assert.equal(total, 4);
  assert.equal(required, 3);
  const vote = (g, value = true) => g.post("vote", { id, value });
  assert.equal((await vote(h)).statusCode, 400);
  await vote(a);
  await vote(a);
  assert.equal((await a.state()).vote.voted, true);
  assert.equal((await b.state()).vote.voted, false);
  assert.equal((await h.state()).vote.count, 1);
  const voters = (state) => state.people.filter((u) => u.voted).map((u) => u.name);
  assert.deepEqual(voters(await h.state()), ["Sam"]);
  assert.ok((await b.state()).people.every((u) => !("voted" in u)));
  await vote(a, false);
  assert.deepEqual(voters(await h.state()), []);
  assert.equal((await h.state()).vote.count, 0);
  await vote(a);
  await vote(b);
  assert.equal(skips, 0);
  const display = (await h.req("/state?display=1")).json();
  assert.deepEqual(voters(display), ["Sam", "Jo"]);
  assert.deepEqual(display.vote, { id, count: 2, total, required, skipping: false });
  await Promise.all([vote(c), vote(d)]);
  assert.equal(skips, 1);
  assert.equal((await h.state()).vote.skipping, true);
  now += 300;
  await server.tick();
  assert.equal((await h.state()).current.id, "new");
  assert.deepEqual(voters(await h.state()), []);
  assert.equal((await vote(a)).statusCode, 400);
  assert.equal((await h.state()).vote.count, 0);
});

test("guests rename themselves and hosts rename active guests without changing turns", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const host = browser(server, true), a = browser(server), b = browser(server);
  await host.req("/host");
  await a.post("join", { name: "Sam" });
  await b.post("join", { name: "Jo" });
  const id = (await a.state()).me;
  const rename = async (client, name) =>
    (await client.post("nickname", { id, name })).statusCode;
  await a.post("add", { input: "demo19" });
  await a.post("vote", { id: (await a.state()).vote.id, value: true });
  await host.post("open");
  assert.equal(await rename(b, "Other"), 400);
  assert.equal(await rename(browser(server), "Other"), 400);
  assert.equal(await rename(host, " jo "), 400);
  assert.equal(await rename(a, " "), 400);
  assert.equal(await rename(a, "x".repeat(23)), 400);
  assert.equal(await rename(a, " SAM "), 200);
  assert.equal((await host.state()).people.find((u) => u.id === id).name, "SAM");
  assert.equal(await rename(host, "Robin"), 200);
  const after = await a.state();
  assert.equal(after.me, id);
  assert.equal(after.people.find((u) => u.id === id).name, "Robin");
  assert.ok([after.locked, ...after.queue].some((track) => track?.by === id));
  assert.equal(after.vote.count, 1);
  await host.post("open");
  assert.equal((await browser(server).post("join", { name: "Sam" })).statusCode, 200);
  await host.post("kick", { id });
  assert.equal(await rename(host, "Other"), 400);
});

test("only active participants reserve their nicknames", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const host = browser(server, true), a = browser(server), b = browser(server);
  await host.req("/host");
  assert.equal((await a.post("join", { name: "Sam" })).statusCode, 200);
  assert.equal((await b.post("join", { name: "sam" })).statusCode, 400);
  assert.equal((await a.post("quit")).statusCode, 200);
  assert.equal((await b.post("join", { name: "Sam" })).statusCode, 200);
  const id = (await b.state()).me;
  assert.equal((await host.post("kick", { id })).statusCode, 200);
  assert.equal((await a.post("join", { name: "Sam" })).statusCode, 200);
  assert.notEqual((await a.state()).me, id);
  assert.equal((await b.state()).me, undefined);
});

test("unanimity, leaving, kicking and settings changes update skip votes", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true), a = browser(server), b = browser(server);
  await h.req("/host");
  for (const user of (await h.state()).people) await h.post("kick", { id: user.id });
  await a.post("join", { name: "Sam" });
  await b.post("join", { name: "Jo" });
  const setting = (key, value) => h.post("settings", { key, value });
  for (const value of [-1, 101, 2.5])
    assert.equal((await setting("skipPercent", value)).statusCode, 400);
  assert.equal((await setting("skipPercent", 100)).statusCode, 200);
  const vote = async (g) => g.post("vote", { id: (await h.state()).vote.id, value: true });
  const original = (await h.state()).vote.id;
  await vote(a);
  assert.equal((await h.state()).vote.required, 2);
  assert.equal((await a.post("add", { input: "demo19" })).statusCode, 200);
  assert.equal((await a.post("quit")).statusCode, 200);
  assert.equal((await a.state()).me, undefined);
  const after = await h.state();
  assert.equal(after.queue.length, 0);
  assert.equal(after.vote.count, 0);
  assert.equal(after.vote.total, 1);
  assert.equal(after.vote.id, original);
  assert.equal((await a.post("join", { name: "Sam" })).statusCode, 200);
  await vote(b);
  await setting("skipVoting", false);
  assert.equal((await h.state()).vote, undefined);
  assert.equal((await a.post("vote", { id: original, value: true })).statusCode, 400);
  await setting("skipVoting", true);
  assert.equal((await h.state()).vote.count, 0);
  await vote(b);
  await h.post("kick", { id: (await a.state()).me });
  assert.notEqual((await h.state()).current?.id, after.current.id);
  assert.equal((await h.state()).vote.count, 0);
});

test("a lower threshold or a non-voter quitting can pass an existing vote", async (t) => {
  const server = build({ ...opts, mock: true });
  t.after(() => server.app.close());
  const h = browser(server, true), a = browser(server), b = browser(server);
  await h.req("/host");
  await a.post("join", { name: "Sam" });
  await b.post("join", { name: "Jo" });
  const percent = (value) => h.post("settings", { key: "skipPercent", value });
  const first = (await h.state()).vote.id;
  await a.post("vote", { id: first, value: true });
  await percent(0);
  const second = (await h.state()).vote.id;
  assert.notEqual(first, second);
  await percent(10);
  await a.post("vote", { id: second, value: true });
  assert.equal((await h.state()).vote.required, 2);
  await b.post("quit");
  const { vote } = await h.state();
  assert.notEqual(vote.id, second);
  assert.equal(vote.required, 1);
  assert.equal(vote.count, 0);
});

test("adaptive polls protect transitions and reservation checks", () => {
  const current = { ms: 180000, progress: 5000, playing: true };
  const room = { current };
  assert.equal(pollInterval(room, true), 10000);
  assert.equal(pollInterval(room, false), 30000);
  room.recovery = { status: "checking" };
  assert.equal(pollInterval(room, true), 2000);
  room.recovery.status = "queued";
  assert.equal(pollInterval(room, true), 10000);
  current.progress = 162000;
  assert.equal(pollInterval(room, false), 3000);
  current.progress = 165000;
  assert.equal(pollInterval(room, true), 2000);
  current.playing = false;
  assert.equal(pollInterval(room, true), 15000);
});

test("private polling speeds up only while confirming a reservation", () => {
  const room = { current: { privateSession: true, playing: null, progress: null } };
  for (const status of [null, "queued", "behind"]) {
    room.recovery = status && { status };
    assert.equal(pollInterval(room, true), 10000);
    assert.equal(pollInterval(room, false), 30000);
  }
  for (const status of ["checking", "waiting", "restoring"]) {
    room.recovery = { status };
    assert.equal(pollInterval(room, true), 4000);
    assert.equal(pollInterval(room, false), 4000);
  }
});

test("host usage counts outbound attempts by route, survives restart and resets per party", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fairqueue-usage-"));
  const spotify = new Spotify();
  spotify.access = "test";
  const create = () => build({ ...opts, spotify, dbPath: join(dir, "test.sqlite") });
  let server = create();
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true });
  });
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("/search?")) return Response.json({ tracks: { items: [] } });
    if (url.includes("/tracks/")) return Response.json(item("song"));
    return Response.json({}, { status: 429 });
  });
  let h = browser(server, true);
  const g = browser(server);
  await h.req("/host");
  await h.post("start", { name: "Friday" });
  await g.post("join", { name: "Guest" });
  for (const input of ["Example", "example"])
    assert.equal((await g.post("search", { input })).statusCode, 200);
  for (const id of ["A", "B"])
    await g.post("preview", { input: "spotify:track:" + id.repeat(22) });
  await assert.rejects(spotify.api("playlists/secret/items", "POST", {}), /429/);
  await assert.rejects(spotify.api("me/player"), /rate limit/);
  const expected = {
    "GET /search": { calls: 1, limited: 0 },
    "GET /tracks/{id}": { calls: 2, limited: 0 },
    "POST /playlists/{id}/items": { calls: 1, limited: 1 },
  };
  assert.deepEqual((await h.state()).usage, expected);
  assert.equal((await g.state()).usage, undefined);
  assert.equal((await h.req("/state?display=1")).json().usage, undefined);
  await server.app.close();
  server = create();
  h = browser(server, true);
  await h.req("/host");
  assert.deepEqual((await h.state()).usage, expected);
  await h.post("end");
  assert.deepEqual((await h.state()).usage, expected);
  await h.post("start", { name: "Saturday" });
  assert.deepEqual((await h.state()).usage, {});
});

test("masked playback checks the queue every poll and refreshes the player after 30 seconds or a command", async (t) => {
  let now = 100000, players = 0, queues = 0;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const p = party("Private");
  const device = { id: sp.device, is_private_session: true, is_active: true };
  sp.api = async (path) => {
    if (path === "me/player") {
      players++;
      return { device: { ...device }, item: null };
    }
    if (path.startsWith("me/player/pause?")) return;
    assert.equal(path, "me/player/queue");
    queues++;
    return { currently_playing: item("song"), queue: [item("next" + queues)] };
  };
  const poll = () => sp.sync(p, () => {});
  for (let i = 1; i <= 3; i++) {
    await poll();
    assert.equal(players, 1);
    assert.equal(queues, i);
    assert.equal(sp.preview.tracks[0].id, "next" + i);
    now += 10000;
  }
  await poll();
  assert.equal(players, 2);
  assert.equal(queues, 4);
  await sp.control("pause");
  await poll();
  assert.equal(players, 3);
  assert.equal(queues, 5);
});

test("private queue changes and new reservations verify the device before advancing or writing", async () => {
  const sp = new Spotify();
  sp.device = "speaker";
  const p = party("Private");
  let active = true, current = "song", writes = 0;
  const calls = [];
  sp.api = async (path, method) => {
    calls.push(path.split("?")[0]);
    if (path === "me/player")
      return { device: { id: sp.device, is_active: active, is_private_session: true } };
    if (method === "POST") {
      writes++;
      return;
    }
    return { currently_playing: item(current), queue: [] };
  };
  const poll = () => sp.sync(p, () => {});
  await poll();
  add(p, "Sam", { id: "request", ms: 180000 });
  active = false;
  await assert.rejects(poll(), /active Spotify device/);
  assert.equal(writes, 0);
  assert.equal(p.pending.length, 1);
  active = true;
  await poll();
  assert.equal(writes, 1);
  current = "request";
  active = false;
  await assert.rejects(poll(), /active Spotify device/);
  assert.deepEqual(calls.slice(-2), ["me/player/queue", "me/player"]);
  assert.equal(p.current.id, "song");
  assert.equal(p.locked.id, "request");
  assert.equal(writes, 1);
});

test("private recovery confirms from the queue alone but rechecks the player before retrying", async (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const sp = new Spotify();
  sp.device = "speaker";
  const p = party("Private");
  add(p, "Sam", { id: "request", ms: 180000 });
  const calls = [];
  let queue = [];
  sp.api = async (path, method) => {
    if (method === "POST") return calls.push("write");
    calls.push(path);
    if (path === "me/player")
      return { device: { id: sp.device, is_active: true, is_private_session: true } };
    return { currently_playing: item("song"), queue };
  };
  const poll = () => sp.sync(p, () => {});
  await poll();
  now += 4000;
  queue = [item("request")];
  await poll();
  assert.deepEqual(calls, ["me/player", "me/player/queue", "write", "me/player/queue"]);
  assert.equal(p.recovery.status, "queued");
  queue = [];
  now += 10000;
  await poll();
  assert.equal(p.recovery.missing, 1);
  now += 4000;
  await poll();
  assert.deepEqual(calls.slice(-3), ["me/player/queue", "me/player", "write"]);
});
