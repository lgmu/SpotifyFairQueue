import { sameRecording, requestConflict } from "./tracks.js";
import { randomUUID } from "node:crypto";
export function check(ok, msg) {
  if (!ok) throw Object.assign(new Error(msg), { statusCode: 400 });
}
export function label(value, max = 32) {
  check(
    typeof value === "string" && value.trim() && value.length <= max,
    "Enter a name of up to " + max + " characters.",
  );
  return value.trim();
}
export function trackId(link) {
  const match =
    typeof link === "string" &&
    link
      .trim()
      .match(
        /^(?:spotify:track:|https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/)([a-zA-Z0-9]{22})(?:[?#].*)?$/,
      );
  check(match, "Paste a Spotify track link or track URI.");
  return match[1];
}
export function party(name) {
  return {
    name: label(name),
    open: true,
    people: [],
    pending: [],
    locked: null,
    current: null,
    history: [],
    turns: [],
    last: null,
    settings: {
      fair: true,
      limit: 15,
      explicit: true,
      minutes: 10,
      duplicates: true,
      cooldown: 60,
      skipVoting: true,
      skipPercent: 50,
    },
  };
}
export function nickname(p, name, current) {
  name = label(name, 22);
  check(
    !p.people.some((u) =>
      u !== current && !u.removed && u.name.toLowerCase() === name.toLowerCase()
    ),
    "That name is already taken.",
  );
  return name;
}
export function join(p, name) {
  check(p.open, "Joining is closed.");
  name = nickname(p, name);
  const user = { id: randomUUID(), name, color: p.people.length % 8 };
  p.people.push(user);
  return user;
}
export function removeParticipant(p, user) {
  user.removed = true;
  delete user.session;
  p.pending = p.pending.filter((t) => t.by !== user.id);
  if (p.vote) p.vote.voters = p.vote.voters.filter((id) => id !== user.id);
}
export function skipStatus(p, user) {
  if (!p.settings.skipVoting || !p.current || !p.vote) return;
  const total = p.people.filter((u) => !u.removed).length;
  // Strictly exceed the percentage, except that 100% means unanimity.
  const required = Math.min(total, Math.floor(total * p.settings.skipPercent / 100) + 1);
  return {
    id: p.vote.id,
    count: p.vote.voters.length,
    total,
    required,
    voted: user && p.vote.voters.includes(user.id),
    skipping: p.vote.skipping,
  };
}
export function setVote(p, user, id, value) {
  const status = skipStatus(p, user);
  check(status && status.id === id && !status.skipping, "Voting is closed for this song.");
  check(typeof value === "boolean", "Invalid vote.");
  if (value === status.voted) return;
  if (value) p.vote.voters.push(user.id);
  else p.vote.voters = p.vote.voters.filter((voter) => voter !== user.id);
}
export function lastPlayed(p, track) {
  return p.history.find((t) => sameRecording(t, track))?.ended;
}
export function add(p, user, track, preview) {
  const s = p.settings;
  check(
    p.pending.filter((t) => t.by === user).length +
      Number(p.locked?.by === user) <
      s.limit,
    "Your queue is full.",
  );
  check(s.explicit || !track.explicit, "Explicit tracks are off.");
  check(
    track.ms > 0 && track.ms <= s.minutes * 60000,
    "Track exceeds the duration limit.",
  );
  const reason = requestConflict(p, track, lastPlayed(p, track), order, preview);
  if (reason)
    throw Object.assign(new Error(reason), { statusCode: 400, songConflict: true });
  const key = randomUUID();
  p.pending.push({ ...track, key, by: user });
  return key;
}
// Consume one turn in a copy for previews, in the real party only on commitment.
function take(p) {
  if (!p.pending.length) return null;
  const available = p.pending.filter((t) => t.by !== p.last);
  const pool = available.length ? available : p.pending;
  if (!pool.some((t) => !p.turns.includes(t.by))) p.turns = [];
  const track = p.settings.fair
    ? pool.find((t) => !p.turns.includes(t.by))
    : p.pending[0];
  p.pending.splice(p.pending.indexOf(track), 1);
  p.last = track.by;
  if (!p.turns.includes(track.by)) p.turns.push(track.by);
  return track;
}
export function order(p) {
  const copy = { ...p, pending: [...p.pending], turns: [...p.turns] };
  return p.pending.map(() => take(copy));
}
export function commit(p) {
  if (!p.locked) p.locked = take(p);
  return p.locked;
}
// Restore the turn only if Spotify confirms the request is unplayable.
export function reserve(p) {
  if (p.locked || !p.pending.length) return;
  const next = take({ ...p, pending: [...p.pending], turns: [...p.turns] });
  check(
    next.id !== p.current?.id,
    "Next request repeats the current track. Wait for a transition.",
  );
  p.beforeLock = { last: p.last, turns: [...p.turns] };
  commit(p);
}
function clearReservation(p) {
  p.locked = null;
  p.delivery = null;
  delete p.recovery;
  delete p.beforeLock;
}
export function failReservation(p) {
  if (p.beforeLock) {
    p.turns = p.beforeLock.turns;
    p.last = p.beforeLock.last;
  }
  (p.failed ??= []).push({ ...p.locked, reason: "unavailable", ended: Date.now() });
  clearReservation(p);
}
export function transition(p, track, reason = "played") {
  if (p.current) p.history.unshift({ ...p.current, ended: Date.now(), reason });
  p.current = track;
  p.vote = track ? { id: randomUUID(), voters: [], skipping: false } : null;
  if (p.locked && track?.key === p.locked.key) clearReservation(p);
}
export function edit(p, key, action, user, host, target) {
  const i = p.pending.findIndex((t) => t.key === key);
  check(i !== -1, "This request is already locked or gone.");
  const owner = p.pending[i].by;
  check(host || owner === user, "Only edit your own requests.");
  if (action === "remove") return p.pending.splice(i, 1);
  const indices = p.pending.flatMap((t, n) => (t.by === owner ? [n] : []));
  // Move within this participant's slots. Never change another person's turn.
  const songs = indices.map((n) => p.pending[n]);
  const from = indices.indexOf(i);
  const to =
    action === "move"
      ? songs.findIndex((t) => t.key === target)
      : from + (action === "up" ? -1 : 1);
  check(to >= 0 && to < songs.length, "Choose another unlocked song of yours.");
  songs.splice(to, 0, songs.splice(from, 1)[0]);
  indices.forEach((slot, n) => {
    p.pending[slot] = songs[n];
  });
}
