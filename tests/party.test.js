import test from "node:test";
import assert from "node:assert/strict";
import {
  party,
  add,
  join,
  commit,
  order,
  edit,
  trackId,
  transition,
} from "../src/party.js";
const track = (id) => ({ id, ms: 60000 });
function room() {
  const p = party("Living room");
  for (const id of ["A1", "A2", "B1", "B2"]) add(p, id[0], track(id));
  return p;
}
test("two people alternate across round boundaries and preview is stable", () => {
  const p = room();
  const snapshot = structuredClone(p);
  assert.deepEqual(
    order(p).map((t) => t.id),
    ["A1", "B1", "A2", "B2"],
  );
  assert.deepEqual(p, snapshot);
  p.settings.fair = false;
  assert.deepEqual(
    order(p).map((t) => t.id),
    ["A1", "A2", "B1", "B2"],
  );
});
test("new arrivals join the round without changing a locked request", () => {
  const p = room();
  transition(p, commit(p));
  assert.equal(commit(p).id, "B1");
  add(p, "C", track("C1"));
  assert.equal(commit(p).id, "B1");
  assert.deepEqual(
    order(p).map((t) => t.id),
    ["C1", "A2", "B2"],
  );
  assert.throws(() => edit(p, p.locked.key, "remove", "B", true));
});
test("song conflicts use the visible queue order and the remaining cooldown", (t) => {
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const p = room();
  const conflict = (id, message) => {
    const before = structuredClone(p);
    assert.throws(() => add(p, "C", track(id)), {
      statusCode: 400,
      songConflict: true,
      message,
    });
    assert.deepEqual(p, before);
  };
  conflict("B1", "Already queued · #2");
  commit(p);
  conflict("A1", "Already queued · Up next");
  conflict("A2", "Already queued · #3");
  transition(p, p.locked);
  conflict("A1", "Already playing");
  transition(p, null);
  now += 58 * 60000 + 30000;
  conflict("A1", "Played recently · Retry in 2 min");
  now += 90000;
  add(p, "C", track("A1"));
  p.settings.duplicates = false;
  add(p, "C", track("A1"));
});

test("personal order, limits, repeats and moderation", () => {
  const p = room();
  const key = p.pending[1].key;
  assert.throws(() => edit(p, key, "up", "B", false));
  edit(p, key, "up", "A", false);
  assert.equal(commit(p).id, "A2");
  p.settings.limit = 2;
  assert.throws(() => add(p, "A", track("A3")), /full/);
  assert.throws(() => add(p, "C", track("A2")), /queued/);
  transition(p, p.locked);
  transition(p, null);
  assert.throws(() => add(p, "C", track("A2")), /recently/);
  p.settings.explicit = false;
  assert.throws(() => add(p, "C", { ...track("C1"), explicit: true }));
  assert.throws(() => add(p, "C", { id: "C1", ms: 700000 }));
  join(p, "Anna");
  assert.throws(() => join(p, "anna"));
  p.open = false;
  assert.throws(() => join(p, "Someone"));
});
test("accept only open.spotify.com tracks or Spotify track URIs", () => {
  const id = "A".repeat(22);
  for (const v of [
    "spotify:track:" + id,
    "https://open.spotify.com/intl-de/track/" + id + "?si=A",
  ])
    assert.equal(trackId(v), id);
  for (const v of [
    "https://open.spotify.com/playlist/" + id,
    "http://example.org/track/" + id,
    "spotify:track:fake",
    {},
  ])
    assert.throws(() => trackId(v));
});

test("new rooms allow 15 requests including the locked one", () => {
  const p = party("Test");
  for (let i = 0; i < 15; i++) add(p, "A", track(String(i)));
  commit(p);
  assert.throws(() => add(p, "A", track("extra")), /full/);
  add(p, "B", track("extra"));
  transition(p, p.locked);
  add(p, "A", track("new"));
});

test("moving across multiple positions leaves other users' slots intact", () => {
  const p = party("Room");
  const ids = ["A1", "B1", "A2", "C1", "B2", "A3", "A4"];
  for (const id of ids) add(p, id[0], track(id));
  const keys = p.pending.map((t) => t.key);
  const move = (from, to) => edit(p, keys[from], "move", "A", false, keys[to]);
  move(0, 6);
  assert.deepEqual(
    p.pending.map((t) => t.id),
    ["A2", "B1", "A3", "C1", "B2", "A4", "A1"],
  );
  move(0, 2);
  assert.deepEqual(
    p.pending.map((t) => t.id),
    ids,
  );
  assert.throws(() => move(0, 1));
  assert.throws(() => move(1, 2));
  commit(p);
  assert.throws(() => move(0, 2));
  assert.throws(() => move(2, 0));
  assert.deepEqual(
    p.pending.map((t) => t.id),
    ids.slice(1),
  );
});
