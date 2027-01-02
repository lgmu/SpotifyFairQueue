import { setTimeout as delay } from "node:timers/promises";
import Fastify from "fastify";
import QRCode from "qrcode";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { pathToFileURL } from "node:url";
import {
  add,
  check,
  commit,
  edit,
  join,
  label,
  lastPlayed,
  nickname,
  order,
  party,
  removeParticipant,
  setVote,
  skipStatus,
  trackId,
} from "./party.js";
import { accents } from "../public/accents.js";
import { nextUp, playlistId } from "./tracks.js";
import { advance, catalog, demo } from "./demo.js";
import { spotifyCredentials } from "./credentials.js";
import { createSearch } from "./search.js";
import { Spotify, metadata } from "./spotify.js";

const DEFAULT_PORT = 27173;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const cookies = (req) =>
  Object.fromEntries(
    (req.headers.cookie || "").split("; ").map((v) => v.split("=")),
  );
const cookie = (key, value) =>
  key + "=" + value + "; Path=/; HttpOnly; SameSite=Lax";
const interfaces = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
  list
    .filter((n) => n.family === "IPv4" && !n.internal)
    .map((n) => ({ name, address: n.address })),
);
export function pollInterval(p, connected) {
  const { current, recovery } = p;
  const confirming = recovery && !["queued", "behind"].includes(recovery.status);
  if (current?.privateSession) {
    // Private playback has no progress signal to predict the next transition.
    if (confirming) return 4000;
    return connected ? 10000 : 30000;
  }
  if (!current?.playing) return connected ? 15000 : 30000;
  if (confirming) return 2000;
  // Observe the end of each track so a normal transition isn't recorded as a skip.
  const remaining = current.ms - current.progress;
  if (!Number.isFinite(remaining)) return 10000;
  if (remaining <= 15000) return 2000;
  const interval = connected ? 10000 : 30000;
  return Math.min(interval, Math.max(2000, remaining - 15000));
}
export function build({
  mock = false,
  port = DEFAULT_PORT,
  ip = process.env.LAN_IP ||
    interfaces.find((i) => i.name === "en0")?.address ||
    interfaces[0]?.address ||
    "127.0.0.1",
  dbPath = ":memory:",
  spotify,
  timers = true,
} = {}) {
  check(isIPv4(ip), "Invalid LAN_IP");
  const local = "http://127.0.0.1:" + port,
    lan = "http://" + ip + ":" + port;
  const client = process.env.SPOTIFY_CLIENT_ID;
  const api =
    spotify ||
    new Spotify(
      client,
      local + "/auth/spotify/callback",
      !mock && client && dbPath !== ":memory:"
        ? spotifyCredentials(client, dbPath)
        : undefined,
    );
  const app = Fastify({ bodyLimit: 4096 });
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE IF NOT EXISTS room(id INTEGER PRIMARY KEY, json TEXT)");
  const store = db.prepare("INSERT OR REPLACE INTO room VALUES(1,?)");
  let p = mock
    ? demo()
    : JSON.parse(db.prepare("SELECT json FROM room").get()?.json || "null");
  // Wait for a fresh player reading before advancing the progress bar.
  if (!mock && p?.current) p.current.playing = false;
  if (p) {
    if (!mock && !p.ended) api.usage = p.usage ??= {};
    p.settings.skipVoting ??= true;
    p.settings.skipPercent ??= 50;
    if (p.current) p.vote ??= { id: randomUUID(), voters: [], skipping: false };
  }
  const save = () => {
    if (!mock) store.run(JSON.stringify(p));
  };
  const clients = new Map(),
    rates = new Map(),
    admin = randomUUID();
  let demoVolume = 50,
    commandReadyAt = 0,
    nextPoll = 0,
    skip = null,
    previewPending = false,
    error = "",
    lastTick = Date.now(),
    lastSync = 0,
    simulation = true;
  const host = (req) => req.localHost && cookies(req).host === admin;
  const identity = (req) => ({
    host: host(req),
    guest: hash(cookies(req).guest || ""),
  });
  // A display is always read-only, even in a browser with a host cookie.
  const viewer = (req) =>
    req.query.display === "1" ? { display: true } : identity(req);
  function view(who) {
    const u = who.guest && p?.people.find((u) => !u.removed && u.session === who.guest);
    const result = {
      mock,
      connected: !!api.access,
      active: !!p && !p.ended,
      accent: p && !p.ended ? p.settings.accent : undefined,
      me: u?.id,
      host: !!who.host,
    };
    if (who.host)
      Object.assign(result, {
        error: api.storageError || error,
        savedLogin: !!(api.refresh || api.storageError),
        devices: api.devices,
        device: api.device,
        volume: mock ? demoVolume : api.volume,
        supportsVolume: mock || api.supportsVolume,
        simulation,
        addresses: interfaces.map((i) => i.address),
      });
    const showPeople = who.host || who.display;
    if (result.active && !showPeople && !u)
      return {
        ...result,
        name: p.name,
        open: p.open,
        participantCount: p.people.filter((person) => !person.removed).length,
      };
    if (p && (who.host || (result.active && (who.display || u)))) {
      const vote = skipStatus(p, u);
      const voters = showPeople && vote ? new Set(p.vote.voters) : null;
      const observedAt = mock ? lastTick : lastSync;
      // Count surviving requests, including skips omitted from public history.
      const totals = new Map();
      if (showPeople) {
        for (const track of [p.current, p.locked, ...p.pending, ...p.history]) {
          if (track?.by) totals.set(track.by, (totals.get(track.by) ?? 0) + 1);
        }
      }
      Object.assign(result, {
        name: p.name,
        open: p.open,
        vote,
        people: p.people.map(({ id, name, color, removed }) => ({
          voted: voters?.has(id),
          total: showPeople ? (totals.get(id) ?? 0) : undefined,
          id,
          name,
          color,
          removed,
        })),
        current:
          p.current?.playing && observedAt
            ? {
                ...p.current,
                progress: Math.min(
                  p.current.ms,
                  p.current.progress + Date.now() - observedAt,
                ),
              }
            : p.current,
        locked: p.locked,
        queue: order(p),
        spotifyPreview: api.preview?.tracks ?? [],
        spotifyPreviewPending: previewPending,
        invite: showPeople ? lan + "/" : undefined,
      });
      if (!who.display)
        Object.assign(result, {
          historyRevision: p.historyRevision,
          history: p.history.filter((t) => t.reason !== "skipped"),
          settings: p.settings,
        });
      if (who.host)
        Object.assign(result, {
          delivery: p.delivery,
          deliveryStatus: p.recovery?.status,
          failed: p.failed ?? [],
          canExport: !mock && p.history.some((t) => t.reason === "played"),
          usage: p.usage,
        });
    }
    return result;
  }
  function push() {
    save();
    api.usageChanged = false;
    for (const [res, who] of clients)
      res.write("data: " + JSON.stringify(view(who)) + "\n\n");
  }
  let tail = Promise.resolve();
  function serial(fn) {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  }
  // Searches, like checks and failed commands can finish without a room update.
  app.addHook("onResponse", async () => {
    if (!api.usageChanged) return;
    await serial(() => {
      if (!api.usageChanged) return;
      save();
      api.usageChanged = false;
      for (const [res, who] of clients)
        if (who.host) res.write("data: " + JSON.stringify(view(who)) + "\n\n");
    });
  });
  app.setErrorHandler((e, req, res) =>
    res.code(e.statusCode || 500).send({
      songConflict: e.songConflict,
      error: e.statusCode
        ? e.message
        : "Request failed. Check the connection and try again.",
    }),
  );
  app.addHook("onRequest", async (req, res) => {
    const origin = "http://" + req.headers.host;
    req.localHost = origin === local && req.ip === "127.0.0.1";
    res.headers({
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; img-src 'self' data: https://*.scdn.co; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    });
    check(
      req.localHost || origin === lan,
      "Use " + lan + " or " + local + " on the host computer.",
    );
    if (req.method === "POST") {
      check(
        req.headers.origin === origin &&
          req.headers["content-type"] === "application/json",
        "Invalid request origin.",
      );
      const old = rates.get(req.ip),
        now = Date.now();
      const rate =
        old && now - old.start < 60000 ? old : { start: now, count: 0 };
      rates.set(req.ip, rate);
      check(++rate.count <= 90, "Too many requests. Wait a minute.");
    }
  });
  const tracksModule = readFileSync(new URL("./tracks.js", import.meta.url));
  app.get("/tracks.js", (_, res) => res.type("text/javascript").send(tracksModule));
  const assets = {
    "/app.js": "text/javascript",
    "/accents.js": "text/javascript",
    "/style.css": "text/css",
    "/favicon.svg": "image/svg+xml",
  };
  for (const path of ["/", "/host", "/display", ...Object.keys(assets)]) {
    const file = path.includes(".") ? path.slice(1) : "index.html";
    const content = readFileSync(new URL("../public/" + file, import.meta.url));
    app.get(path, async (req, res) => {
      if (path === "/host") {
        check(
          req.localHost,
          "Open this page on the host computer using 127.0.0.1.",
        );
        res.header("set-cookie", cookie("host", admin));
      }
      return res.type(assets[path] ?? "text/html").send(content);
    });
  }
  app.get("/events", async (req, res) => {
    res.hijack();
    res.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const who = viewer(req);
    if (!clients.size && !skip) nextPoll = 0;
    clients.set(res.raw, who);
    res.raw.on("close", () => clients.delete(res.raw));
    res.raw.write("data: " + JSON.stringify(view(who)) + "\n\n");
  });
  app.get("/state", async (req) => view(viewer(req)));
  app.get("/qr", async (req, res) => {
    check(p && !p.ended, "No active party.");
    return res
      .type("image/png")
      .send(await QRCode.toBuffer(lan + "/", { width: 360, margin: 3 }));
  });
  app.get("/auth/spotify/callback", async (req, res) => {
    check(host(req) && !mock, "Host only.");
    await serial(async () => {
      await api.login(req.query);
      resetPlayback();
      resetSearch();
      error = "";
      push();
    });
    return res.redirect("/host");
  });
  const previews = new Map();
  // Let any queued player commands run first. Keep token renewal serialized
  // with playback, but do not make a skip wait for catalog results.
  async function beforeSearch() {
    await tail;
    if (Date.now() > api.expires)
      await serial(async () => {
        if (api.access && Date.now() > api.expires) await api.renew();
      });
  }
  let search = createSearch(api, beforeSearch);
  function resetSearch() {
    previews.clear();
    search = createSearch(api, beforeSearch);
  }
  function remember(tracks) {
    for (const [key, entry] of previews)
      if (entry.until <= Date.now()) previews.delete(key);
    for (const track of tracks)
      previews.set(track.id, { track, until: Date.now() + 60000 });
    while (previews.size > 200) previews.delete(previews.keys().next().value);
  }
  // Cooldowns also apply to skips, which are omitted from public history.
  // Send an age to avoid relying on synchronized clocks or modifying cached tracks.
  function searchResult(track) {
    const ended = lastPlayed(p, track);
    return ended == null ? track : { ...track, playedAgo: Date.now() - ended };
  }
  async function resolve(input) {
    if (mock) {
      const t = catalog.find((t) => t.id === input);
      check(t, "Choose a demo song.");
      return t;
    }
    const id = trackId(input);
    const cached = previews.get(id);
    if (cached?.until > Date.now()) return cached.track;

    const track = metadata(await api.api("tracks/" + id));
    remember([track]);
    return track;
  }
  function resetPlayback() {
    api.privatePlayer = null;
    previewPending = false;
    api.preview = null;
    if (p?.current) delete p.current.privateAction;
    skip = null;
    commandReadyAt = lastSync = nextPoll = 0;
  }
  async function restoreLogin() {
    try {
      await api.restore();
      error = "";
    } catch (e) {
      error = e.statusCode ? e.message : "Could not reach Spotify. Try again later.";
    }
  }
  // Bind first so a second server that cannot start never rotates a token.
  if (!mock && api.credentials)
    app.addHook("onListen", async () => {
      await serial(restoreLogin);
      push();
    });
  async function control(a, b) {
    if (a === "restore") {
      check(!mock && api.credentials, "No saved login.");
      return restoreLogin();
    }
    if (a === "connect") {
      check(!mock, "Demo mode");
      return { url: api.authorize() };
    }
    if (a === "disconnect") {
      await api.disconnect();
      resetSearch();
      resetPlayback();
      if (p?.current) p.current.playing = false;
      error = "";
      return;
    }
    if (a === "devices") {
      await api.list();
      return;
    }
    if (a === "select") {
      await api.select(b.id);
      error = "";
      resetPlayback();
      return;
    }
    if (a === "start") {
      check(!p || p.ended, "End the current party first.");
      const name = label(b.name);
      resetPlayback();
      resetSearch();
      p = mock ? demo() : party(name);
      if (!mock) api.usage = p.usage = {};
      p.name = name;
      error = "";
      lastTick = Date.now();
      return;
    }
    check(p, "Start a party first.");
    if (a === "export") {
      check(!mock, "Demo mode");
      return { url: await api.export(p, b.playlistScope) };
    }
    check(!p.ended, "Party ended.");
    switch (a) {
      case "end": {
        // Keep the room open if Spotify cannot finish the export.
        const savePlaylist = b.savePlaylist === true;
        check(!savePlaylist || !mock, "Demo mode");
        const url = savePlaylist ? await api.export(p, b.playlistScope) : undefined;
        previewPending = false;
        api.preview = null;
        p.ended = true;
        api.usage = null;
        p.open = false;
        return { ok: true, url };
      }
      case "liked":
        check(!mock && api.access, "Connect Spotify first.");
        check(
          p.current?.id && p.current.id === b.id,
          "The current song changed.",
        );
        check(
          b.value === undefined || typeof b.value === "boolean",
          "Invalid Liked Songs action.",
        );
        return { liked: await api.liked(b.id, b.value) };
      case "rename":
        p.name = label(b.name);
        break;
      case "open":
        p.open = !p.open;
        break;
      case "simulate":
        simulation = !simulation;
        break;
      case "clear":
        p.pending = [];
        break;
      case "clear-history":
        p.history = [];
        p.failed = [];
        // Open song pickers cache cooldowns even for hidden skips.
        p.historyRevision = (p.historyRevision ?? 0) + 1;
        break;
      case "kick": {
        const user = p.people.find((u) => !u.removed && u.id === b.id);
        check(user, "Unknown participant.");
        removeParticipant(p, user);
        break;
      }
      case "settings": {
        const s = p.settings;
        if (b.key === "accent")
          check(accents.some(({ color }) => color === b.value),
            "Choose a valid accent color.");
        else if (b.key === "skipPercent")
          check(Number.isInteger(b.value) && b.value >= 0 && b.value <= 100,
            "Enter a whole percentage from 0 to 100.");
        else if (["limit", "minutes", "cooldown"].includes(b.key))
          check(
            Number.isInteger(b.value) &&
              b.value >= (b.key === "cooldown" ? 0 : 1) &&
              b.value <=
                (b.key === "limit" ? 30 : b.key === "minutes" ? 180 : 1440),
            "Value out of range.",
          );
        else
          check(
            ["explicit", "duplicates", "fair", "skipVoting"].includes(b.key) &&
              typeof b.value === "boolean",
            "Invalid setting.",
          );
        s[b.key] = b.value;
        if (b.key === "skipVoting" && !b.value && p.vote) p.vote.voters = [];
        break;
      }
      case "toggle":
      case "play":
      case "pause":
      case "next":
      case "previous":
      case "volume":
        if (a === "toggle")
          check(!mock && p.current?.privateSession, "Playback changed. Try again.");
        if (mock) {
          if (a === "volume") {
            check(
              Number.isInteger(b.value) && b.value >= 0 && b.value <= 100,
              "Invalid volume.",
            );
            demoVolume = b.value;
            break;
          }
          const now = Date.now();
          if (p.current?.playing)
            p.current.progress = Math.min(p.current.ms, p.current.progress + now - lastTick);
          lastTick = now;
          if (a === "next") advance(p, "skipped");
          else if (a === "previous" && p.current) p.current.progress = 0;
          else if (a === "play" && !p.current) advance(p);
          else if (p.current) p.current.playing = a === "play";
        } else {
          if (commandReadyAt > Date.now())
            await delay(commandReadyAt - Date.now());
          let accepted = false;
          try {
            const applied = await api.control(a, b.value, p.current?.privateAction);
            accepted = true;
            if (a === "next" && p.vote) p.vote.skipping = true;
            const command = a === "toggle" ? applied : a;
            if (p.current?.privateSession && (command === "play" || command === "pause"))
              p.current.privateAction = command === "play" ? "pause" : "play";
            if (
              p.current &&
              !p.current.privateSession &&
              (a === "play" || a === "pause")
            ) {
              if (p.current.playing && lastSync)
                p.current.progress = Math.min(
                  p.current.ms,
                  p.current.progress + Date.now() - lastSync,
                );
              p.current.playing = a === "play";
              lastSync = Date.now();
            }
          } finally {
            // Space writes independently from the faster read-only skip checks.
            const now = Date.now();
            commandReadyAt = now + 650;
            if (a === "next" || a === "previous") {
              skip = {
                from: p.current?.id,
                retries: [350, 650, 1100],
                action: accepted ? a : null,
              };
              nextPoll = now + 180;
            } else if (!skip) nextPoll = commandReadyAt;
          }
        }
        break;
      default:
        check(false, "Unknown action.");
    }
  }
  app.post("/action/search", async (req, res) => {
    const who = identity(req),
      current = search;
    const allowed = () =>
      current === search &&
      p &&
      !p.ended &&
      !mock &&
      (who.host || p.people.some((u) => !u.removed && u.session === who.guest));
    check(allowed(), "Join an active party first.");
    check(api.access, "Connect Spotify first.");
    try {
      const result = await current(
        req.body?.input,
        req.body?.live === true,
        () => allowed() && !res.raw.destroyed,
        req.body?.offset,
      );
      check(allowed(), "Join an active party first.");
      const tracks = Array.isArray(result) ? result : result.tracks;
      remember(tracks);
      const rows = tracks.map(searchResult);
      // Older clients request the first search page without an offset.
      if (Array.isArray(result) || (req.body.offset == null && !playlistId(req.body.input)))
        return rows;
      return { ...result, tracks: rows };
    } catch (err) {
      if (err.statusCode !== 429) throw err;
      const seconds = Math.max(
        1,
        Math.ceil(
          ((err.retryAt || api.retry || Date.now() + 30000) - Date.now()) /
            1000,
        ),
      );
      const message =
        api.retry > Date.now()
          ? `Spotify is limiting requests. Try Search again in ${seconds}s.`
          : "Live search paused. Press Search to look up this song.";
      return res
        .code(429)
        .header("Retry-After", seconds)
        .send({ error: message });
    }
  });
  app.post("/action/:action", async (req, res) =>
    serial(async () => {
      const a = req.params.action,
        b = req.body || {},
        who = identity(req);
      let answer;
      if (a === "join") {
        check(p && !p.ended, "No active party.");
        check(
          !p.people.some((u) => u.session === who.guest),
          "Already joined.",
        );
        const key = randomUUID();
        join(p, b.name).session = hash(key);
        res.header("set-cookie", cookie("guest", key) + "; Max-Age=86400");
      } else if (a === "nickname") {
        check(p && !p.ended, "No active party.");
        const user = p.people.find((u) => !u.removed && u.id === b.id);
        check(user, "Unknown participant.");
        check(who.host || user.session === who.guest, "You can only change your own nickname.");
        user.name = nickname(p, b.name, user);
      } else if (a === "quit" || a === "vote") {
        const user = p?.people.find((u) => !u.removed && u.session === who.guest);
        check(user && !p.ended, "Join as a participant first.");
        if (a === "quit") {
          removeParticipant(p, user);
          res.header("set-cookie", cookie("guest", "") + "; Max-Age=0");
        } else setVote(p, user, b.id, b.value);
      } else if (
        ["preview", "add", "remove", "move", "up", "down", "catalog"].includes(
          a,
        )
      ) {
        const user = p?.people.find(
          (u) => u.session === who.guest && !u.removed,
        );
        check(
          p && !p.ended && (user || who.host),
          "Join an active party first.",
        );
        if (a === "catalog") {
          check(mock, "Demo only.");
          return catalog.map(searchResult);
        }
        if (a === "preview") return searchResult(await resolve(b.input));
        if (a === "add") {
          check(user, "Join as a participant first.");
          const spotifyPreview = api.preview?.tracks;
          const key = add(p, user.id, await resolve(b.input), spotifyPreview);
          if (mock) {
            if (!p.current) {
              advance(p);
              lastTick = Date.now();
            } else commit(p);
          }
          const queue = nextUp({ locked: p.locked, queue: order(p), spotifyPreview });
          answer = { ok: true, key, position: queue.findIndex((t) => t.key === key) + 1 };
        } else edit(p, b.key, a, user?.id, who.host && a !== "move", b.target);
      } else {
        check(who.host, "Host only.");
        answer = await control(a, b);
        if (a === "liked") return answer;
      }
      if (["vote", "kick", "quit"].includes(a) ||
          (a === "settings" && b.key === "skipPercent")) {
        const vote = skipStatus(p);
        if (vote && !vote.skipping && vote.required > 0 && vote.count >= vote.required) {
          try {
            await control("next", {});
          } catch (e) {
            // Keep membership/settings changes. Require a fresh vote to retry.
            p.vote.voters = [];
            error = "Vote skip failed. Try voting again or skip manually.";
            push();
            if (a === "vote") throw e;
            return { ok: true };
          }
        }
      }
      push();
      return answer || { ok: true };
    }),
  );
  let busy = false,
    count = 0;
  async function tick() {
    if (!p || p.ended) return;
    const now = Date.now();
    if (mock) {
      if (p.current?.playing) {
        p.current.progress += now - lastTick;
        if (p.current.progress >= p.current.ms) advance(p);
      }
      if (simulation && ++count % 75 === 0) {
        const track = catalog.find(
          (t) =>
            ![p.current, p.locked, ...p.pending, ...p.history].some(
              (v) => v?.id === t.id,
            ),
        );
        const members = p.people.filter((u) => !u.removed && !u.session);
        if (track && members.length) {
          try {
            add(p, members[count % members.length].id, track);
            if (!p.current) advance(p);
            else commit(p);
          } catch {
            /* Simulated guests also respect the party limits. */
          }
        }
      }
      lastTick = now;
      push();
    } else if (
      api.access &&
      api.device &&
      now >= nextPoll &&
      now >= (api.retry || 0)
    ) {
      const previous = p.current?.id;
      let transient = false;
      try {
        const observed = (activeDevice) => {
          lastSync = Date.now();
          // Publish playback before waiting for the queue write.
          if (previous !== p.current?.id) {
            previewPending = Boolean(activeDevice);
            push();
          }
        };
        const skippedFrom = skip?.action === "next" ? skip.from : null;
        await api.sync(p, push, observed, skippedFrom);
        error = "";
      } catch (e) {
        api.preview = null;
        transient = e.statusCode === 400 && p.current?.playing === false;
        if (p.recovery) {
          p.recovery.missing = 0;
          p.recovery.status = "waiting";
        }
        error = e.statusCode ? e.message : "Spotify connection interrupted.";
      }
      // Connect sometimes reports the old track for the first few reads.
      // Never send another skip. A temporary empty player response can also occur during a transition.
      const retry =
        skip &&
        !(api.retry > Date.now()) &&
        skip.from === p.current?.id &&
        (!error || transient)
          ? skip.retries.shift()
          : null;
      // A temporary empty player read during a skip is not an empty queue.
      previewPending = Boolean(retry && transient);
      if (!retry) skip = null;
      const interval = error ? 10000 : pollInterval(p, clients.size);
      nextPoll = Date.now() + (retry ?? interval);
      push();
    }
  }
  const timer =
    timers &&
    setInterval(
      () => {
        if (
          !mock &&
          (!api.access ||
            !api.device ||
            !p ||
            p.ended ||
            Date.now() < Math.max(nextPoll, api.retry || 0))
        )
          return;
        if (!busy) {
          busy = true;
          serial(tick)
            .catch(console.error)
            .finally(() => (busy = false));
        }
      },
      mock ? 1000 : 100,
    );
  const heartbeat =
    timers &&
    setInterval(() => {
      for (const res of clients.keys()) res.write(": keepalive\n\n");
    }, 20000);
  app.addHook("onClose", async () => {
    clearInterval(heartbeat);
    clearInterval(timer);
    db.close();
  });
  return { app, local, lan, tick };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || DEFAULT_PORT),
    mock = process.argv.includes("--demo");
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const { app, local, lan } = build({
    port,
    mock,
    dbPath: mock ? ":memory:" : "data/fairqueue.sqlite",
  });
  try {
    await app.listen({ port, host: "0.0.0.0" });
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    console.error(
      `Port ${port} is already in use. Stop the other server or set PORT in .env and restart FairQueue.`,
    );
    process.exit(1);
  }
  console.log(
    "FairQueue " +
      (mock ? "demo" : "live") +
      "\nHost    " +
      local +
      "/host\nDisplay " +
      lan +
      "/display\nGuests  " +
      lan +
      "/",
  );
}
