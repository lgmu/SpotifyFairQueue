import { playlistId } from "./tracks.js";
import { check } from "./party.js";

// One bounded catalog cache per room. Search never holds the playback queue.
export function createSearch(api, beforeSearch) {
  const cache = new Map(),
    jobs = new Map(),
    waiting = [],
    automatic = [];
  let active = 0;

  function pump() {
    while (active < 2 && waiting.length) {
      const job = waiting.shift();
      active++;
      run(job)
        .then(job.resolve, job.reject)
        .finally(() => {
          active--;
          jobs.delete(job.key);
          pump();
        });
    }
  }

  async function run(job) {
    await beforeSearch();
    if (!job.listeners.some((alive) => alive())) return [];
    const now = Date.now();
    while (automatic.length && automatic[0] <= now - 60000) automatic.shift();
    // Leave room for deliberate submissions when several people type at once.
    if (api.retry > now || (job.live && automatic.length >= 40)) {
      const until = api.retry > now ? api.retry : automatic[0] + 60000;
      throw Object.assign(new Error("Live search paused."), {
        statusCode: 429,
        retryAt: until,
      });
    }
    if (job.live) automatic.push(now);
    // Check visibility on each page, even if the playlist was public earlier.
    if (job.id) return api.playlist(job.id, job.offset);
    const page = await api.search(job.query, job.offset);
    cache.delete(job.key);
    cache.set(job.key, { page, until: Date.now() + 300000 });
    if (cache.size > 100) cache.delete(cache.keys().next().value);
    return page;
  }

  return function search(input, live, alive, offset = 0) {
    const id = playlistId(input);
    check(
      Number.isSafeInteger(offset) && offset >= 0 &&
        (id || (offset <= 990 && offset % 10 === 0)),
      "Invalid result position.",
    );
    check(
      typeof input === "string" && (id || input.length <= 160),
      "Enter up to 160 characters.",
    );
    const query = input.trim().replace(/\s+/g, " ");
    check(
      query.length >= (live && !offset ? 3 : 2),
      live
        ? "Type at least three characters."
        : "Enter at least two characters.",
    );
    const key = id ? `playlist:${id}:${offset}` : `search:${offset}:${query.toLowerCase()}`;
    const hit = cache.get(key);
    if (hit?.until > Date.now()) return hit.page;
    const existing = jobs.get(key);
    if (existing) {
      existing.listeners.push(alive);
      if (!live) existing.live = false;
      return existing.promise;
    }
    if (waiting.length >= 8)
      throw Object.assign(new Error("Search is busy."), {
        statusCode: 429,
        retryAt: Date.now() + 5000,
      });
    const job = {
      key,
      id,
      offset,
      query,
      live,
      listeners: [alive],
      ...Promise.withResolvers(),
    };
    jobs.set(key, job);
    waiting.push(job);
    pump();
    return job.promise;
  };
}
