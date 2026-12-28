import { test } from "node:test";
import assert from "node:assert/strict";
import { createSearch } from "../src/search.js";

test("search cache expires after five minutes and skips abandoned requests", async (t) => {
  let now = 1000,
    calls = 0;
  t.mock.method(Date, "now", () => now);
  const search = createSearch(
    { search: async () => [++calls] },
    async () => {},
  );
  const lookup = (live = true) => search("Artist", live, () => true);
  assert.deepEqual(await lookup(), [1]);
  now += 299999;
  assert.deepEqual(await lookup(false), [1]);
  now++;
  assert.deepEqual(await lookup(), [2]);
  await search("cancelled", true, () => false);
  assert.equal(calls, 2);
});
test("manual searches and cache hits survive automatic budget exhaustion", async (t) => {
  let now = 1000,
    calls = 0;
  t.mock.method(Date, "now", () => now);
  const api = { search: async () => [++calls] };
  const search = createSearch(api, async () => {});
  const lookup = (term, live = true) => search(term, live, () => true);
  for (let i = 0; i < 40; i++) await lookup("Track " + i);
  await assert.rejects(lookup("extra"), { statusCode: 429, retryAt: 61000 });
  assert.deepEqual(await lookup("Track 0"), [1]);
  assert.deepEqual(await lookup("extra", false), [41]);
  now += 60001;
  assert.deepEqual(await lookup("new"), [42]);
  api.retry = now + 10000;
  await assert.rejects(lookup("unknown", false), {
    statusCode: 429,
    retryAt: api.retry,
  });
  assert.deepEqual(await lookup("new"), [42]);
  assert.equal(calls, 42);
});
