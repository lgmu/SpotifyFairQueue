import { accents } from "./accents.js";
import { nextUp, playlistId, requestConflict, sameRecording } from "./tracks.js";

const $ = (s) => document.querySelector(s),
  main = $("#main"),
  modal = $("#dialog"),
  confirmation = $("#confirmation");
const host = location.pathname === "/host",
  display = location.pathname === "/display",
  guest = !host && !display;
document.body.className = host ? "host" : display ? "display" : "guest";
if (display) {
  let cursorTimer;
  function showCursor() {
    const root = document.documentElement;
    root.classList.remove("cursor-hidden");
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => root.classList.add("cursor-hidden"), 2000);
  }
  document.addEventListener("mousemove", showCursor);
  showCursor();
}
let state = {},
  historyOpen = false,
  onlyMine = false,
  pendingVolume = null,
  timer,
  stream,
  stamp = 0,
  progress = 0,
  playing = false,
  previous = "",
  catalog = [];
const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const time = (ms) =>
  Math.floor(ms / 60000) +
  ":" +
  String(Math.floor(ms / 1000) % 60).padStart(2, "0");
const colors = [
  "#c7abff",
  "#93dccf",
  "#ffac8f",
  "#94bcfb",
  "#ed9cc8",
  "#f4db89",
  "#aade96",
  "#e3b297",
];
const icons = {
  heart: "M12 21 3.8 13C-1.6 7.5 5.8-.5 12 6.1 18.2-.5 25.6 7.5 20.2 13Z",
  waveform: "M2 10v4m5-9v14m5-17v20m5-15v10m5-7v4",
  history: "M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2",
  back: "M20 12H4M10 6l-6 6 6 6",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4M14 20h2M21 21h-1",
  play: "M7 4L20 12 7 20Z",
  toggle: "M3 5L12 12 3 19ZM15 5H16V19H15ZM20 5H21V19H20Z",
  pause: "M8 5V19M16 5V19",
  next: "M5 5L15 12 5 19ZM19 5V19",
  previous: "M19 5L9 12 19 19ZM5 5V19",
  close: "M6 6L18 18M6 18L18 6",
  pencil: "M4 16 16.5 3.5a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4",
  logout: "M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  down: "M5 9L12 16 19 9",
  add: "M12 5V19M5 12H19",
  volume: "M3 9H7L12 5V19L7 15H3ZM16 9Q19 12 16 15M19 6Q25 12 19 18",
  speaker: "M5 2H19V22H5ZM12 10a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 6h.01",
  display: "M3 4H21V17H3ZM9 21H15M12 17V21",
  expand: "M4 10V4H10M14 4H20V10M20 14V20H14M10 20H4V14",
  settings:
    "M10 2h4l.5 2.5 2 1.1 2.4-.8 2 3.4-1.9 1.7v4.2l1.9 1.7-2 3.4-2.4-.8-2 1.1L14 22h-4l-.5-2.5-2-1.1-2.4.8-2-3.4L5 14.1V9.9L3.1 8.2l2-3.4 2.4.8 2-1.1ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  people:
    "M3 20Q3 14 9 14T15 20M9 4a4 4 0 1 1 0 8a4 4 0 1 1 0-8M16 5Q22 8 16 11M17 14Q21 15 21 20",
  lock: "M6 10H18V20H6ZM9 10V7a3 3 0 1 1 6 0V10",
  check: "M4 12L9 17 20 6",
};
const icon = (i) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[i]}" stroke="currentColor" stroke-width="${i === "pause" ? 4 : 1.5}" fill="${["play", "previous", "next"].includes(i) ? "currentColor" : "none"}" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
const button = (a, title, i = "", cls = "", data = "", text = true) =>
  `<button class="${cls}" data-a="${a}" data-id="${esc(data)}" title="${esc(title)}" aria-label="${esc(title)}">${i ? icon(i) : ""}${text ? esc(title) : ""}</button>`;
const small = (a, title, i, data = "", cls = "") =>
  button(a, title, i, "icon " + cls, data, false);
function notify(msg) {
  $("#toast").textContent = msg;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").textContent = ""), 4300);
}
async function action(a, b = {}, signal) {
  const res = await fetch("/action/" + a, {
    signal,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
  });
  const v = await res.json();
  if (!res.ok) {
    const err = Error(v.error);
    err.songConflict = v.songConflict;
    if (res.status === 429)
      err.retryAt =
        Date.now() + 1000 * (Number(res.headers.get("retry-after")) || 30);
    throw err;
  }
  return v;
}
const member = (id) => state.people?.find((u) => u.id === id);
function person(id, editable = false) {
  const u = member(id);
  if (!u) return '<span class="person">Spotify</span>';
  const name = esc(u.name);
  const avatar = `<b style="--user:${colors[u.color]}">${esc(Array.from(u.name)[0].toUpperCase())}</b>`;
  if (!editable)
    return `<span class="person">${avatar}<span title="${name}">${name}</span></span>`;
  const label = guest ? "Change your nickname" : "Rename " + name;
  return `<button class="person" data-a="nickname" data-id="${esc(id)}" aria-label="${label}" title="${label}" aria-haspopup="dialog">
    ${avatar}<span>${name}</span>${icon("pencil")}
  </button>`;
}
// Local vector sleeve collection for simulated tracks.
function art(n) {
  const [a, b, c] = [
    ["20104e", "fa648e", "ffd58c"],
    ["133147", "3bc7b5", "ffd2a3"],
    ["9d2519", "ff9b37", "ffea99"],
    ["36257d", "759aff", "e1cbff"],
    ["1c1228", "c75194", "83efd3"],
    ["132638", "5286c5", "ceeaf8"],
  ][n % 6];
  let lines = "";
  for (let i = 0; i < 36; i++)
    lines += `<path d="M-10 ${148 + i * 3} Q ${70 + n * 5} ${115 - i * 1.6} 116 ${151 + i * 3} T260 ${109 + i * 4}" stroke="#${i % 4 ? b : c}" opacity="${0.82 - i * 0.018}" fill="none" stroke-width="1"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#${a}"/><stop offset=".55" stop-color="#${b}"/><stop offset=".72" stop-color="#${c}"/></linearGradient><filter id="grain"><feTurbulence baseFrequency=".75" numOctaves="3"/></filter></defs><rect width="240" height="240" fill="url(#sky)"/><circle cx="${142 - (n % 4) * 18}" cy="104" r="57" fill="#${c}"/><path fill="#${a}" d="M0 94L38 110 64 137 105 145 179 110 207 119 240 90V240H0Z"/>${lines}<rect width="240" height="240" filter="url(#grain)" opacity=".18"/></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
let failedArtwork;
main.addEventListener(
  "error",
  ({ target }) => {
    if (
      !target.matches(".player > img.cover") ||
      target.src.startsWith("data:")
    )
      return;
    failedArtwork = target.getAttribute("src");
    target.src = art(0);
  },
  true,
);
function cover(t) {
  const image =
    t.image && t.image !== failedArtwork ? esc(t.image) : art(t.art || 0);
  return `<img class="cover" alt="" src="${image}">`;
}
function title(t) {
  const txt = esc(t.title);
  return t.id.startsWith("demo")
    ? txt
    : `<a href="https://open.spotify.com/track/${esc(t.id)}" target="_blank" rel="noopener">${txt}</a>`;
}
function deliveryLabel() {
  if (!host || state.mock) return "";
  const status = state.connected && state.device ? state.deliveryStatus : "waiting";
  return {
    submitting: "Adding to Spotify…",
    checking: "Checking Spotify queue…",
    restoring: "Restoring to Spotify queue…",
    waiting: "Waiting for Spotify…",
    queued: "",
    behind: "",
  }[status] ?? "Checking Spotify queue…";
}
function song(t, label = "") {
  const hint = label ? `<small class="delivery" role="status">${esc(label)}</small>` : "";
  return `${cover(t)}<div class="song"><strong title="${esc(t.title)}">${title(t)}</strong><span title="${esc(t.artist)}">${esc(t.artist)}</span>${hint}</div>`;
}
const upcoming = () => nextUp({ ...state, spotifyPreview: heldPreview ?? state.spotifyPreview });
function playbackControls(track) {
  if (!host) return "";
  if (!state.mock && !state.device) return track ? skipVotes() : "";
  const play = small("play", "Play", "play", "", "primary");
  const pause = small("pause", "Pause", "pause", "", "primary");
  const transport = track?.privateSession
    ? small("toggle", "Play or pause", track.privateAction || "toggle", "", "primary")
    : track?.playing
      ? pause
      : play;
  const controls = !track && state.mock ? "" :
    `<div class="controls">${small("previous", state.mock ? "Restart" : "Previous", "previous")}${transport}${small("next", "Skip", "next")}</div>`;
  return `<div class="playback-output">${volumeControl()}${controls}${deviceButton()}${track ? skipVotes() : ""}</div>`;
}
let heart;
const demoLikes = new Set();

function updateHeart() {
  const b = $(".heart");
  if (!b || b.dataset.id !== heart?.id) return;
  b.disabled = heart.pending;
  b.title = heart.pending
    ? "Updating Liked Songs"
    : heart.liked === undefined
      ? "Check Liked Songs"
      : heart.liked
        ? "Remove from Liked Songs"
        : "Add to Liked Songs";
  b.setAttribute("aria-label", b.title);
  if (heart.liked === undefined) b.removeAttribute("aria-pressed");
  else b.setAttribute("aria-pressed", String(heart.liked));
}

async function syncHeart() {
  const id =
    host &&
    state.active &&
    (state.connected || state.mock) &&
    state.current?.id;
  if (!id) {
    heart = null;
    return;
  }
  if (heart?.id === id) return;
  const entry = (heart = { id, pending: true });
  try {
    entry.liked = state.mock
      ? demoLikes.has(id)
      : (await action("liked", { id })).liked;
  } catch {
    // A click retries the lookup and surfaces any Spotify permission error.
  } finally {
    entry.pending = false;
    if (heart === entry) updateHeart();
  }
}

async function toggleHeart(id) {
  const entry = heart;
  if (entry?.id !== id || entry.pending) return;
  entry.pending = true;
  updateHeart();
  try {
    if (entry.liked === undefined) {
      entry.liked = (await action("liked", { id })).liked;
      if (heart !== entry) return;
      if (entry.liked) return notify("Already in Liked Songs");
    }
    const value = !entry.liked;
    if (state.mock) {
      if (value) demoLikes.add(id);
      else demoLikes.delete(id);
      entry.liked = value;
    } else {
      entry.liked = (await action("liked", { id, value })).liked;
    }
  } catch (err) {
    entry.liked = undefined;
    if (heart === entry) throw err;
  } finally {
    entry.pending = false;
    if (heart === entry) updateHeart();
  }
}
const playingWave = `<svg class="playing-wave" viewBox="0 0 24 24" aria-hidden="true"
  stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
  <path d="M2 9v6"/><path d="M7 5v14"/><path d="M12 2v20"/>
  <path d="M17 6v12"/><path d="M22 9v6"/>
</svg>`;
const skipBadge = '<small class="skip-badge">Skip</small>';
function skipVotes() {
  const v = state.vote;
  if (!v) return "";
  const hidden = !v.total || (display && !v.count);
  const control = guest
    ? button(v.voted ? "undo-vote" : "vote", v.voted ? "Undo" : "Skip", "", "skip-badge", v.id)
    : skipBadge;
  return `<div class="skip-votes${hidden ? " inactive" : ""}">
    ${v.skipping ? "" : control}
    <span role="status">${v.skipping ? "Skipping…" : `<strong>${v.count}/${v.total}</strong> votes · ${v.required} required`}</span>
  </div>`;
}
function player() {
  const t = state.current;
  if (!t) {
    const manual = host && !state.mock;
    return `<section class="player">
      <div class="emptycover">${icon("waveform")}</div>
      <div class="details waiting">
        <div class="eyebrow">Nothing playing</div>
        <h2>${manual ? "Start music in Spotify" : state.mock ? "Add a song to start" : "Waiting for playback"}</h2>
      </div>
      ${playbackControls(t)}
    </section>`;
  }
  const status = t.privateSession
    ? icon("lock") + "Private session"
    : t.playing
      ? playingWave + "Now playing"
      : icon("pause") + "Paused";
  const timeline =
    !t.privateSession
      ? `<div class="timeline"><progress aria-label="Playback progress" max="${t.ms}" value="${t.progress || 0}"></progress><span></span></div><div class="times"><span id="elapsed"></span>${time(t.ms)}</div>`
      : "";
  return `<section class="player">${cover(t)}
<div class="details${t?.privateSession ? " private-session" : ""}"><div class="eyebrow">${status}${heart && heart.id === t?.id ? small("heart", "Liked Songs", "heart", t.id, "heart") : ""}</div>
<h1 title="${esc(t.title)}">${title(t)}</h1><div class="artist" title="${esc(t.artist)}">${esc(t.artist)}</div><div class="credit">${t.by ? "Added by " + person(t.by) : "Playing from Spotify"}</div>${timeline}
${display ? skipVotes() : ""}</div>
${playbackControls(t)}${guest ? skipVotes() : ""}</section>`;
}
// Retain only the visible preview during a refresh. Playback and request
// handling always use the incoming server state.
let heldPreview = null;
let previewTimer;
function refreshPreview(next) {
  if (!next.spotifyPreviewPending) {
    clearTimeout(previewTimer);
    heldPreview = null;
    return;
  }
  if (!state.spotifyPreviewPending && state.spotifyPreview?.length) {
    heldPreview = state.spotifyPreview;
    previewTimer = setTimeout(() => {
      heldPreview = null;
      render(true);
      if (modal.open) refreshResults();
    }, 10000);
  }
  // A reserved FairQueue request is already excluded from Spotify's list.
  if (
    heldPreview?.length &&
    next.current?.id !== state.current?.id &&
    !next.current?.key &&
    heldPreview[0].id === next.current?.id
  )
    heldPreview = heldPreview.slice(1);
}
function waitMinutes(ahead) {
  const elapsed = playbackPosition();
  return Math.ceil(
    (Math.max(0, (state.current?.ms || 0) - elapsed) + ahead) / 60000,
  );
}
function queue() {
  const list = upcoming();
  const history = historyOpen;
  const mine = guest && onlyMine;
  const keys = !history && !mine ? spotifyKeys(heldPreview ?? state.spotifyPreview ?? []) : [];
  const tracks = history ? state.history : list;
  const selected = mine ? tracks.filter((t) => t.by === state.me) : tracks;
  const before = list.findIndex((t) => t.by === state.me);
  const ahead =
    before > 0 ? list.slice(0, before).reduce((a, t) => a + t.ms, 0) : 0;
  const heading = history ? "Recently played" : "Next up";
  const columns = '<span class="added-by-label">Added by</span><span class="duration-label">Duration</span>';
  return `<section class="queue${mine ? " mine" : ""}"><div class="sectionhead${display ? " queue-columns" : ""}"><h2>${heading} <span>${selected.length}</span></h2>
${guest ? `<div class="mine-filter" role="radiogroup" aria-label="Filter songs">
  <label><input type="radio" name="song-filter" value="all" ${mine ? "" : "checked"}>All songs</label>
  <label><input type="radio" name="song-filter" value="mine" ${mine ? "checked" : ""}>My songs</label>
</div>` : ""}
${
  display
    ? columns
    : `<div class="controls">
${button(history ? "queue" : "history", history ? (guest ? "Queue" : "Back to queue") : "History", history ? "back" : "history")}
${host ? (history ? button("clear-history", "Clear history") : button("clear", "Clear queue")) + button("end", "End session", "", "danger") : ""}
${guest ? button("request", "Add song", "add", "primary") : ""}
</div>`
}</div>
${guest && before >= 0 && !history ? `<p>Your next song is #${before + 1}${state.current?.privateSession ? "" : ` · about <span id="wait-minutes" data-ahead="${ahead}">${waitMinutes(ahead)}</span> min away`}</p>` : ""}
${!display && selected.length ? `<div class="queue-columns">${columns}</div>` : ""}
${guest ? "" : '<div class="display-list">'}
${
  selected
    .map((t, index) => {
      const number = mine && !history ? list.indexOf(t) + 1 : index + 1;
      if (!history && !t.key) {
        return `<article class="spotify-preview" data-track="${esc(t.id)}" data-queue-key="${keys.shift()}"><span class="num">${number}</span>
${song(t, t.manual ? "Manually queued" : "")}<span class="person spotify-source">Spotify</span>
<span class="duration">${time(t.ms)}</span></article>`;
      }
      const fixed = !history && state.locked && t.key === state.locked.key;
      const minePending = guest && t.by === state.me && !history && !fixed;
      const reorder = minePending
        ? small("reorder", "Drag or choose a position for " + t.title, "grip", t.key, "grip")
        : "";
      const key = history ? `history:${index}:${t.id}` : `fair:${t.key}`;
      return `<article data-queue-key="${esc(key)}"><span class="num">${number}${fixed ? '<span title="Locked request" role="img" aria-label="Locked request">' + icon("lock") + "</span>" : reorder}</span>${song(t, fixed ? deliveryLabel() : "")}${person(t.by)}
<span class="duration">${time(t.ms)}</span>
${minePending || (host && !history && !fixed) ? `<div class="actions">${small("remove", "Remove", "close", t.key)}</div>` : ""}</article>`;
    })
    .join("") || (history ? "<p>No songs here yet</p>" : mine ? "<p>You have no songs in the queue.</p>" : "")
}
${guest ? "" : "</div>"}
${host && history && state.failed?.length ? `<h3>Unavailable requests</h3>
${state.failed.slice().reverse().map((t) =>
  `<article data-queue-key="failed:${esc(t.key)}"><span class="num">–</span>${song(t)}${person(t.by)}</article>`
).join("")}` : ""}
</section>`;
}
let previewSerial = 0;
function spotifyKeys(tracks) {
  const old = [...main.querySelectorAll(".spotify-preview")];
  // Prefer the longest surviving suffix. For A B A → B A C, keep the second A.
  const start = old.findIndex((_, i) =>
    old.slice(i).every((row, j) => row.dataset.track === tracks[j]?.id),
  );
  const remaining =
    start > 0 ? old.slice(start).concat(old.slice(0, start)) : old;
  return tracks.map(({ id }) => {
    const i = remaining.findIndex((row) => row.dataset.track === id);
    if (i < 0) return `spotify:${++previewSerial}`;
    return remaining.splice(i, 1)[0].dataset.queueKey;
  });
}
const panels = { invitation: true, participants: true };
const panelKey = (id) => `fairqueue:${location.pathname}:${id}`;
if (!guest) {
  try {
    for (const id of Object.keys(panels))
      panels[id] = localStorage.getItem(panelKey(id)) !== "hidden";
  } catch {
    // Keep the defaults if browser storage is unavailable.
  }
}
const qrImage = '<img src="/qr" alt="Party invitation QR code">';
function inviteLink() {
  const address = esc(state.invite);
  return `<a href="${address}" target="_blank" rel="noopener">${address.replace(/\/$/, "")}</a>`;
}
function invite() {
  return `<section class="invite" id="invitation" ${!panels.invitation ? "hidden" : ""}>
    <div class="sectionhead"><h2>Join</h2></div>
    <button data-a="enlarge-qr" aria-label="Enlarge QR code and show guest address" aria-haspopup="dialog">${qrImage}</button>
  </section>`;
}
function guestWelcome() {
  if (!state.active) return "<p>Waiting for the host to start a party.</p>";
  return state.open
    ? form("join", "Your nickname")
    : "<p>Joining is closed.</p>";
}
function panelTitle(id, label) {
  return (panels[id] ? "Hide " : "Show ") + label;
}
function peopleControls(users) {
  const count = icon("people") + users;
  if (guest) return `<span class="people">${count}</span>`;
  function toggle(id, label, content, cls = "") {
    const title = panelTitle(id, label);
    return `<button class="header-action ${cls}" data-a="toggle-panel" data-id="${id}"
      aria-controls="${id}" aria-expanded="${panels[id]}" title="${title}"
      aria-label="${label}">${content}</button>`;
  }
  return toggle("invitation", "QR code", icon("qr")) +
    toggle("participants", `guest list (${users})`, count, "people");
}
function joinToggle() {
  const action = state.open ? "Lock joins" : "Unlock joins";
  return `<button class="join-toggle icon" data-a="open" data-open="${state.open}" aria-label="${action}">
    <svg viewBox="-2 0 26 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <path class="shackle" d="M7 11V8a4 4 0 0 1 8 0v3"/>
      <rect x="4" y="11" width="14" height="10" rx="2.5"/>
      <path d="M11 15v2"/>
    </svg>
  </button>`;
}
function members() {
  return `<section class="members" id="participants" ${!panels.participants ? "hidden" : ""}><div class="sectionhead"><h2>Guests</h2>${host ? joinToggle() : ""}</div>
<div class="display-list" role="region" aria-label="Guests" tabindex="0">${
    state.people
      .filter((u) => !u.removed)
      .map(
        (u) =>
          `<div class="member-row" data-member="${esc(u.id)}">
            <span class="member-name">${person(u.id, host)}${u.voted ? skipBadge : ""}</span>
            <span>${[state.locked, ...state.queue].filter((t) => t?.by === u.id).length} in queue (${u.total} total)</span>
            ${host ? small("kick", "Remove guest", "close", u.id) : ""}</div>`,
      )
      .join("") || "<p>Waiting for guests</p>"
  }</div></section>`;
}
function form(a, placeholder, value = "", id = "") {
  return `<form data-form="${a}" data-id="${esc(id)}"><input required maxlength="${a === "join" || a === "nickname" ? 22 : 32}" placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(value)}"><button class="primary">${{ start: "Start party", join: "Join party", rename: "Rename", nickname: "Save" }[a]}</button></form>`;
}
function volumeControl() {
  const volume = pendingVolume?.value ?? state.volume ?? 0;
  return `<label class="volume">${icon("volume")}
    <input id="volume" aria-label="Playback volume" type="range" min="0" max="100" step="1"
      value="${volume}" style="--level: ${volume}%" ${state.supportsVolume === false ? "disabled" : ""}>
    <span>Adjust on device</span></label>`;
}
function setVolumeLevel(slider, value) {
  slider.value = value;
  slider.style.setProperty("--level", slider.value + "%");
}
function deviceButton() {
  const name = state.mock ? "Living Room" : state.devices.find((d) => d.id === state.device)?.name;
  return `<button data-a="devices" class="output" title="${state.mock ? "Demo playback device" : "Change playback device"}">${icon("speaker")}<strong>${esc(name || "Choose device")}</strong>${icon("down")}</button>`;
}
function demoRequests() {
  if (!host || !state.mock) return "";
  return `<div class="demo-requests">
    <button data-a="simulate" aria-pressed="${state.simulation}" aria-describedby="demo-info">Auto requests ${state.simulation ? "on" : "off"}</button>
    <p id="demo-info">When enabled, simulated guests request a song about every 75 seconds.</p>
  </div>`;
}
function setup() {
  const { connected, device } = state;
  return `<section class="setup">
    ${!state.active && state.error ? `<p class="warning">${esc(state.error)}</p>` : ""}
    ${!connected && state.savedLogin ? button("restore", "Retry saved login") : ""}
    <ol aria-label="Playback setup">
      <li class="${connected ? "done" : "current"}"><b>${connected ? icon("check") : 1}</b>${connected ? "Spotify connected" : "Log in to Spotify"}</li>
      <li class="${device ? "done" : connected ? "current" : ""}"><b>${device ? icon("check") : 2}</b>${device ? "Device selected" : "Choose a device"}</li>
    </ol>
    ${!connected ? `<p>Log in with the host’s Spotify Premium account. Guests can join without signing in.</p>${button("connect", "Log in to Spotify", "", "primary")}` : !device ? `<p>Start a song in Spotify on the device you want to use, then choose it here.</p>${button("devices", "Choose playback device", "speaker", "primary")}` : deviceButton()}
  </section>`;
}
function hostStart() {
  const ready = state.mock || (state.connected && state.device);
  return `${state.mock ? "" : setup()}${ready ? form("start", "Party name", "Friday Night") : ""}${state.canExport && state.connected ? button("export", "Export last party") : ""}`;
}
// These containers have one child per section or field, except for keyed
// queue rows. Parse in an inert template so unchanged images stay mounted.
function patchSections(parent, next) {
  const key = (el) =>
    el.dataset.queueKey || el.dataset.member || el.classList[0] || el.tagName;
  const existing = new Map();
  for (const el of parent.children)
    if (!el.hasAttribute("data-outgoing")) existing.set(key(el), el);
  const children = [...next.children].map((fresh) => {
    const id = key(fresh);
    const el = existing.get(id);
    if (!el) return fresh;
    if (
      el.matches(
        ".layout, .sidebar, .player, .details, .playback-output, .queue, .display-list, article[data-queue-key], .members, .members .sectionhead",
      )
    ) {
      if (el.className !== fresh.className) el.className = fresh.className;
      patchSections(el, fresh);
    } else if (el.matches(".join-toggle")) {
      if (el.dataset.open !== fresh.dataset.open) {
        el.dataset.open = fresh.dataset.open;
        el.setAttribute("aria-label", fresh.getAttribute("aria-label"));
      }
    } else if (el.matches(".volume")) {
      const slider = el.querySelector("input");
      const next = fresh.querySelector("input");
      slider.disabled = next.disabled;
      setVolumeLevel(slider, next.value);
    } else if (el.matches(".timeline")) {
      el.firstElementChild.max = fresh.firstElementChild.max;
    } else if (!el.isEqualNode(fresh)) return fresh;
    existing.delete(id);
    return el;
  });
  for (const obsolete of existing.values()) obsolete.remove();
  let cursor = parent.firstElementChild;
  for (const child of children) {
    if (child !== cursor) parent.insertBefore(child, cursor);
    else cursor = cursor.nextElementSibling;
  }
}
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const queueAnimations = new Map();
function stopQueueMotion() {
  for (const [el, animation] of queueAnimations) {
    animation.cancel();
    if (el.classList.contains("queue-exit")) el.remove();
  }
  queueAnimations.clear();
}
function stopMotion() {
  stopQueueMotion();
  stopPlayerMotion();
}
reducedMotion.addEventListener("change", stopMotion);
document.addEventListener("visibilitychange", stopMotion);

function animateRow(el, frames, duration) {
  const animation = el.animate(frames, {
    duration,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  });
  queueAnimations.set(el, animation);
  animation.onfinish = () => {
    if (queueAnimations.get(el) !== animation) return;
    queueAnimations.delete(el);
    if (el.classList.contains("queue-exit")) el.remove();
  };
}

const queueItems = ".queue [data-queue-key]";
const visible = (rect) => rect.bottom > 0 && rect.top < innerHeight;
// Overlay scrollbars can flash on a resize even when nobody is scrolling.
// Leave conventional scrollbars and their reserved space alone.
let scrollbarTimer;
function restoreScrollbar() {
  document.documentElement.classList.remove("queue-resizing");
}
for (const event of ["wheel", "touchstart", "keydown", "pointerdown"])
  window.addEventListener(event, restoreScrollbar, { passive: true });

// Keep the full queue for the host. On the room display, fill the left
// column first and hide everything past the last complete row.
function fitQueue() {
  const list = $(".queue .display-list");
  const first = list?.firstElementChild;
  if (!first?.matches("article")) return;
  const rows = list.children;
  let count = Math.ceil(rows.length / 2);
  if (display) {
    first.hidden = false;
    const columns = getComputedStyle(list).display === "grid" ? 2 : 1;
    const top = list.getBoundingClientRect().top + scrollY;
    const available = innerHeight - top - parseFloat(getComputedStyle(main).paddingBottom);
    const height = first.getBoundingClientRect().height;
    const capacity = Math.max(0, Math.floor(available / height));
    count = Math.min(Math.ceil(rows.length / columns), capacity);
    for (let i = 0; i < rows.length; i++) {
      const hidden = i >= count * columns;
      if (rows[i].hidden !== hidden) rows[i].hidden = hidden;
    }
  }
  list.style.setProperty("--queue-rows", Math.max(1, count));
}
const queueResize = display ? new ResizeObserver(fitQueue) : null;
if (display) window.addEventListener("resize", fitQueue);

function measureQueue(next, animate) {
  const rows = [...main.querySelectorAll(queueItems)];
  const incoming = [...next.querySelectorAll(queueItems)];
  const key = (el) => el.dataset.queueKey;
  const changed = rows.length !== incoming.length ||
    rows.some((row, i) => key(row) !== key(incoming[i]));
  if (!changed) return;

  if (
    !display && rows.length !== incoming.length &&
    document.documentElement.clientWidth === innerWidth
  ) {
    document.documentElement.classList.add("queue-resizing");
    clearTimeout(scrollbarTimer);
    scrollbarTimer = setTimeout(restoreScrollbar, 1200);
  }
  if (!animate) return;
  const keys = new Set(incoming.map(key));
  const before = new Map();
  for (const row of rows) {
    if (row.hidden) continue;
    const rect = row.getBoundingClientRect();
    const leaving = !keys.has(key(row));
    const style = getComputedStyle(row);
    before.set(row, {
      rect,
      top: row.offsetTop,
      left: row.offsetLeft,
      opacity: queueAnimations.has(row) ? Number(style.opacity) : 1,
      columns: leaving && visible(rect) ? style.gridTemplateColumns : null,
    });
  }
  return before;
}

// Detached rows must not participate in reconciliation, focus or drag targets.
function fadeOutRow(row, { rect, columns, opacity }) {
  const copy = row.cloneNode(true);
  copy.inert = true;
  copy.removeAttribute("data-queue-key");
  copy.classList.add("queue-exit");
  if (guest && onlyMine) copy.classList.add("mine");
  Object.assign(copy.style, {
    left: rect.left + "px",
    top: rect.top + "px",
    width: rect.width + "px",
    height: rect.height + "px",
    gridTemplateColumns: columns,
  });
  document.body.append(copy);
  animateRow(
    copy,
    [{ opacity }, { opacity: 0, transform: "translateY(-18px)" }],
    160,
  );
}

function animateQueue(before) {
  // offsetTop ignores animated transforms. Keep an existing animation running
  // if a second event only appends a song and its destination hasn't changed.
  const moves = [];
  for (const row of main.querySelectorAll(queueItems)) {
    if (row.hidden) continue;
    const old = before.get(row);
    // Fade rows crossing the column break instead of sliding across other songs.
    const sameColumn = old && old.left === row.offsetLeft;
    if (sameColumn && old.top === row.offsetTop) continue;
    const rect = row.getBoundingClientRect();
    if (!visible(rect) && !(old && visible(old.rect))) continue;
    moves.push({ row, old: sameColumn ? old : null });
  }
  for (const { row } of moves) queueAnimations.get(row)?.cancel();
  const deltas = moves.map(({ row, old }) =>
    old ? old.rect.top - row.getBoundingClientRect().top : 10,
  );
  moves.forEach(({ row, old }, i) => {
    animateRow(
      row,
      [
        { transform: `translateY(${deltas[i]}px)`, opacity: old?.opacity ?? 0 },
        { transform: "translateY(0)", opacity: 1 },
      ],
      old ? 280 : 220,
    );
  });
  for (const [row, old] of before) {
    if (row.isConnected) continue;
    queueAnimations.get(row)?.cancel();
    queueAnimations.delete(row);
    if (old.columns) fadeOutRow(row, old);
  }
}
// Keep the outgoing artwork above the new image until it can be painted.
// The player itself, controls and timeline stay live during the transition.
const playerFields = [".cover", "h1", ".artist", ".credit"];
function stopPlayerMotion() {
  main.querySelectorAll(".player [data-outgoing]").forEach((el) => el.remove());
  for (const animation of main
    .querySelector(".player")
    ?.getAnimations?.({ subtree: true }) ?? [])
    if (animation.id === "track-change") animation.cancel();
}
function measurePlayer(player) {
  return playerFields.map((selector) => {
    const el = player.querySelector(selector);
    return {
      el,
      selector,
      left: el.offsetLeft,
      top: el.offsetTop,
      width: el.getBoundingClientRect().width,
    };
  });
}
function crossfadePlayer(player, fields) {
  const options = { id: "track-change", easing: "ease-in-out" };
  for (const { el, selector, left, top, width } of fields) {
    if (el.isConnected) continue;
    const next = player.querySelector(selector);
    el.inert = true;
    el.dataset.outgoing = "";
    Object.assign(el.style, {
      left: left + "px",
      top: top + "px",
      width: width + "px",
    });
    next.parentElement.append(el);
    const fade = () => {
      if (!el.isConnected) return;
      const out = el.animate([{ opacity: 1 }, { opacity: 0 }], {
        ...options,
        duration: selector === ".cover" ? 300 : 100,
        fill: "forwards",
      });
      out.onfinish = () => el.remove();
    };
    if (selector === ".cover" && next.decode) {
      const timeout = setTimeout(() => el.remove(), 2000);
      next
        .decode()
        .then(fade, () => el.remove())
        .finally(() => clearTimeout(timeout));
    } else {
      // Fade the old lettering completely before drawing the new title.
      next.animate([{ opacity: 0 }, { opacity: 1 }], {
        ...options,
        delay: 100,
        duration: 180,
        easing: "ease-out",
        fill: "backwards",
      });
      fade();
    }
  }
}
function patchParty(html, live) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const player = main.querySelector(".player");
  const track = state.current?.id || "";
  const changed = player && player.dataset.track !== track;
  if (changed) stopPlayerMotion();
  const updating = live && player && !document.hidden && !modal.open;
  const animate = updating && !reducedMotion.matches && Element.prototype.animate;
  const fields =
    animate && changed && track && player.dataset.track
      ? measurePlayer(player)
      : null;
  const before = updating && !historyOpen && measureQueue(template.content, animate);
  patchSections(main, template.content);
  main.querySelector(".player").dataset.track = track;
  if (!guest) fitQueue();
  if (display && !player) queueResize.observe($(".queue .display-list"));
  if (before) animateQueue(before);
  if (fields) crossfadePlayer(player, fields);
}
function render(live = false) {
  if (dropPreview) live = false;
  if (!live) stopQueueMotion();
  clearDropPreview();
  const s = state,
    users = s.participantCount ?? s.people?.filter((u) => !u.removed).length ?? 0;
  const inParty = s.active && s.name && (!guest || s.me);
  const session = $("#session");
  session.textContent = inParty ? s.name : "";
  session.title = session.textContent;
  const displayLink = '<a class="button header-action" target="_blank" rel="noopener" href="/display" title="Display" aria-label="Display">' + icon("display") + "</a>";
  $("#top").innerHTML =
    `${s.mock ? '<span class="badge">Demo</span>' : ""}${host || (guest && !inParty) ? displayLink : ""}
${s.active && s.name ? peopleControls(users) : ""}
${guest && inParty ? person(s.me, true) + small("quit", "Quit party", "logout", "", "quit") : ""}${display ? small("fullscreen", "Fullscreen", "expand", "", "header-action") : ""}
${host ? small("settings", "Settings", "settings", "", "header-action") : ""}`;
  if (!inParty) {
    queueResize?.disconnect();
    stopMotion();
    // Keep the nickname field focused when other people join.
    if (guest && s.active && s.open && main.querySelector('[data-form="join"]')) {
      main.querySelector("h1").textContent = s.name;
      return;
    }
    main.innerHTML = `<section class="welcome"><div class="eyebrow">FairQueue · ${s.mock ? "Demo" : "Spotify"}</div><h1>${esc(s.active && s.name ? s.name : host ? "Start a party" : "Join the party")}</h1>
${
  host
    ? hostStart()
    : guest
      ? guestWelcome()
      : "<p>Waiting for the host to start a party.</p>"
}</section>`;
    return;
  }
  patchParty(`${host && s.error ? '<p class="warning">' + esc(s.error) + "</p>" : ""}
${host && !s.mock && !s.device ? setup() : ""}
<div class="layout">${player()}${demoRequests()}${queue()}${guest ? "" : `<aside class="sidebar">${members()}${invite()}</aside>`}</div>`, live);
  updateHeart();
  update();
}
function playbackPosition() {
  return progress + (playing ? performance.now() - stamp : 0);
}
function updateTime() {
  const bar = $("progress");
  if (!bar) return;
  bar.value = playbackPosition();
  const elapsed = $("#elapsed");
  const label = time(bar.value);
  if (elapsed.textContent !== label) elapsed.textContent = label;
  return bar;
}
function update() {
  const bar = updateTime();
  if (!bar) return;
  const fill = bar.nextElementSibling;
  if (!fill.animate || reducedMotion.matches) {
    fill.getAnimations?.().forEach((animation) => animation.cancel());
    fill.hidden = true;
    return;
  }
  fill.hidden = false;
  let motion = fill.getAnimations()[0];
  if (!motion || motion.effect.getTiming().duration !== bar.max) {
    motion?.cancel();
    motion = fill.animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration: bar.max, fill: "both" },
    );
  }
  // Ignore small timing differences between consecutive server snapshots.
  if (!playing || motion.playState !== "running" || Math.abs(motion.currentTime - bar.value) > 100)
    motion.currentTime = bar.value;
  if (!playing) motion.pause();
  else if (bar.value < bar.max && motion.playState !== "running") motion.play();
}
reducedMotion.addEventListener("change", update);
setInterval(updateTime, 500);
if (guest)
  setInterval(() => {
    const wait = $("#wait-minutes");
    if (wait && playing)
      wait.textContent = waitMinutes(Number(wait.dataset.ahead));
  }, 60000);
const partyAccent = (color) => accents.find((a) => a.color === color) ?? accents[0];
function applyAccent(color) {
  const accent = partyAccent(color);
  document.documentElement.style.setProperty("--accent", accent.color);
  const option = $(`.accent-options input[value="${accent.color}"]`);
  if (option) {
    option.checked = true;
    $(".accent-name").textContent = accent.name;
  }
}
function connect() {
  stream?.close();
  stream = new EventSource(display ? "/events?display=1" : "/events");
  stream.onmessage = (e) => {
    const next = JSON.parse(e.data);
    refreshPreview(next);
    if (state.historyRevision !== next.historyRevision)
      for (const track of catalog) track.lastPlayed = null;
    if (
      modal.open &&
      $("#results") &&
      state.current &&
      !sameRecording(state.current, next.current)
    ) {
      // Skips count toward the cooldown even though history omits them.
      for (const t of catalog)
        if (sameRecording(state.current, t)) t.lastPlayed = Date.now();
    }
    if (state.accent !== next.accent) applyAccent(next.accent);
    state = next;
    if (modal.open && $("#api-usage")) updateUsage();
    if (
      pendingVolume &&
      (state.device !== pendingVolume.device || !state.active)
    )
      pendingVolume = null;
    if (host && !state.host) {
      stream.close();
      location.reload();
      return;
    }
    if (confirmation.open && (!state.active || (guest && !state.me))) confirmation.close();
    if ((!state.active || !state.me) && modal.open && guest) modal.close();
    if (!state.active && modal.open && modal.querySelector(".qr-preview")) modal.close();
    syncHeart();
    stamp = performance.now();
    progress = state.current?.progress || 0;
    playing = state.current?.playing;
    const key = JSON.stringify(state, (k, v) =>
      k === "progress" || k === "volume" || k === "usage" ? undefined : v,
    );
    const slider = $("#volume");
    if (slider?.matches(":active")) {
      update();
      return;
    }
    if (slider && !slider.disabled && !pendingVolume && state.volume != null) {
      setVolumeLevel(slider, state.volume);
    }
    if (drag && state.active && state.me) {
      // Keep the captured handle mounted while other guests submit requests.
      update();
      return;
    }
    if (previous !== key) {
      previous = key;
      if (modal.open) refreshResults();
      const focusKey = document.activeElement.matches(".grip")
        ? document.activeElement.dataset.id
        : null;
      render(true);
      if (focusKey)
        grips()
          .find((h) => h.dataset.id === focusKey)
          ?.focus({ preventScroll: true });
    } else update();
  };
  stream.onerror = () => notify("Reconnecting…");
}
connect();
// The software keyboard can shrink and pan the visible area without
// changing the layout viewport used by a fixed-position dialog.
function fitDialog() {
  const view = window.visualViewport;
  if (!view) return;
  modal.style.setProperty("--visible-top", view.offsetTop + "px");
  modal.style.setProperty("--visible-height", view.height + "px");
}
function openDialog(target) {
  // A confirmation opened over Settings shares its existing scroll lock.
  if (modal.open) return target.showModal();
  const root = document.documentElement;
  const scrollY = window.scrollY;
  root.style.setProperty("--queue-offset", -scrollY + "px");
  root.classList.add("dialog-open");
  fitDialog();
  window.visualViewport?.addEventListener("resize", fitDialog);
  window.visualViewport?.addEventListener("scroll", fitDialog);
  target.addEventListener(
    "close",
    () => {
      window.visualViewport?.removeEventListener("resize", fitDialog);
      window.visualViewport?.removeEventListener("scroll", fitDialog);
      root.classList.remove("dialog-open");
      root.style.removeProperty("--queue-offset");
      window.scrollTo(0, scrollY);
    },
    { once: true },
  );
  target.showModal();
}
function dialog(title, content) {
  modal.innerHTML =
    `<div class="sectionhead"><h2>${esc(title)}</h2>${small("close", "Close", "close")}</div>` +
    content;
  modal.scrollTop = 0;
  modal.classList.toggle("song-picker", !!modal.querySelector("#results"));
  if (!modal.open) openDialog(modal);
}
function playlistOptions() {
  const songs = state.history.filter((t) => t.reason === "played");
  const requests = songs.some((t) => t.by);
  return `<fieldset class="playlist-options">
    <legend>Which songs should go in the private playlist?</legend>
    <label><input type="radio" name="playlist-scope" value="requests" ${requests ? "checked" : "disabled"}>FairQueue requests only</label>
    <label><input type="radio" name="playlist-scope" value="all" ${requests ? "" : "checked"}>All songs, including Spotify playback</label>
  </fieldset>
  <p>Only finished songs are saved, once each, in the order they first played.</p>`;
}
function accentOptions() {
  const selected = partyAccent(state.accent);
  return `<fieldset class="accent-options">
    <legend>Accent color <span class="accent-name">${selected.name}</span></legend>
    <div>${accents.map(({ color, name }) => `
      <label title="${name}" style="--swatch:${color}">
        <input type="radio" name="accent" aria-label="${name}" value="${color}" ${color === selected.color ? "checked" : ""}>
        ${icon("check")}
      </label>`).join("")}</div>
  </fieldset>`;
}
function updateSkipThreshold(enabled) {
  modal.querySelector('[data-setting="skipPercent"]').disabled = !enabled;
}
function updateUsage() {
  const rows = Object.entries(state.usage ?? {}).sort((a, b) => b[1].calls - a[1].calls);
  const total = rows.reduce((sum, [, row]) => sum + row.calls, 0);
  $("#api-usage").innerHTML = `
    <strong>${total.toLocaleString()} Web API ${total === 1 ? "request" : "requests"}</strong>
    <p>${esc(state.name)} · ${state.active ? "Current party" : "Last party"}</p>
    ${total ? `<table>
      <thead><tr><th>Endpoint</th><th>Calls</th><th>429s</th></tr></thead>
      <tbody>${rows.map(([route, row]) =>
        `<tr><th scope="row">${esc(route)}</th><td>${row.calls.toLocaleString()}</td><td>${row.limited}</td></tr>`
      ).join("")}</tbody>
    </table>
    <p>429s count requests Spotify blocked due to rate or quota limits.</p>`
    : "<p>No requests recorded yet.</p>"}
    <p>Counts reset when a new party starts.</p>`;
}
function settings() {
  const s = state.settings;
  dialog(
    "Party settings",
    `<div class="settings-content">
${!state.mock && !state.connected ? button("connect", "Connect Spotify") : ""}
${
  state.active
    ? `${form("rename", "Party name", state.name)}
${accentOptions()}
${[
  ["fair", "Automatic fair rotation"],
  ["duplicates", "Prevent queue duplicates"],
  ["explicit", "Allow explicit tracks"],
  ["skipVoting", "Allow voting to skip"],
  ["skipPercent", "Skip above (%) · 100 means everyone"],
  ["limit", "Requests per person"],
  ["minutes", "Max track length (min)"],
  ["cooldown", "Repeat cooldown (min)"],
]
  .map(
    ([key, name]) =>
      `<label>${name}<input data-setting="${key}" ${key === "skipPercent" ? 'min="0" max="100"' : ""} ${typeof s[key] === "boolean" ? 'type="checkbox" ' + (s[key] ? "checked" : "") : 'type="number" value="' + s[key] + '"'}></label>`,
  )
  .join("")}`
    : ""
}
${state.usage ? button("usage", "Spotify API usage") : ""}
<p>Local addresses · ${esc(state.addresses?.join(", "))}</p>
</div>
<div class="tools">
${state.active && !state.mock ? button("export", "Save as playlist") : ""}
${!state.mock && (state.connected || state.savedLogin) ? button("disconnect", "Disconnect Spotify", "", "danger") : ""}
</div>`,
  );
  if (state.active) updateSkipThreshold(s.skipVoting);
}
function searchField(placeholder) {
  return `<div class="search-field">
    <input id="filter" type="search" required maxlength="512" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off">
    <button type="button" class="clear-search" data-a="clear-search" aria-label="Clear search" title="Clear search">${icon("close")}</button>
  </div>`;
}
let livePausedUntil = 0;
function setupLookup() {
  const form = modal.querySelector('[data-form="lookup"]');
  const field = form.querySelector("input");
  const results = $("#results");
  const searchHint = form.querySelector(".search-hint");
  const initialHint = searchHint.textContent;
  const submit = form.querySelector(".primary");
  const placeholder = field.placeholder;
  let playlist,
    timer,
    controller,
    loading = "";
  const hint = (text) => {
    results.replaceChildren();
    searchHint.textContent = text;
  };
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
    loading = "";
  }
  modal.addEventListener("close", cancel, { once: true });
  function startSearch(input, first) {
    const { signal } = controller;
    const heading = document.createElement("p");
    const status = document.createElement("p");
    const more = document.createElement("button");
    more.type = "button";
    more.className = "more-results";
    results.replaceChildren(heading, status, more);
    results.scrollTop = 0;
    let offset;

    function displayPage(page) {
      const start = catalog.length;
      loadCatalog(page.tracks, true);
      for (let i = start; i < catalog.length; i++)
        status.insertAdjacentHTML("beforebegin", resultRow(catalog[i], i));
      heading.textContent = `Spotify · ${catalog.length} ${catalog.length === 1 ? "track" : "tracks"}`;
      offset = page.next ?? page.checkNext;
      if (offset == null) {
        more.remove();
        if (!catalog.length) return showResults();
        status.hidden = false;
        status.textContent = "No more songs found.";
      } else {
        more.textContent = page.next == null ? "Check for more songs" : "Load more songs";
        status.textContent = start === catalog.length ? "No new playable songs on this page." : "";
        status.hidden = !status.textContent;
      }
      refreshResults();
    }
    more.onclick = async () => {
      more.disabled = true;
      more.textContent = "Loading…";
      modal.querySelector(".warning")?.remove();
      try {
        const page = await action("search", { input, offset }, signal);
        if (signal.aborted || !form.isConnected || !modal.open) return;
        displayPage(page);
      } catch (err) {
        if (signal.aborted || !form.isConnected) return;
        if (err.retryAt) livePausedUntil = err.retryAt;
        more.textContent = "Retry loading songs";
        message(err);
      } finally {
        more.disabled = false;
      }
    };
    catalog = [];
    displayPage(first);
  }
  function filterPlaylist() {
    showResults(field.value.trim(), playlist);
    results.scrollTop = 0;
  }
  async function loadMore() {
    const current = playlist;
    current.more.disabled = true;
    current.more.textContent = "Loading…";
    modal.querySelector(".warning")?.remove();
    controller = new AbortController();
    const { signal } = controller;
    try {
      const page = await action("search", { input: current.input, offset: current.next }, signal);
      if (signal.aborted || !form.isConnected || !modal.open) return;
      loadCatalog(page.tracks, true);
      current.next = page.next;
      if (page.next == null) current.more.remove();
      showResults(field.value.trim(), current);
    } catch (err) {
      if (!signal.aborted && form.isConnected) message(err);
    } finally {
      current.more.disabled = false;
      current.more.textContent = "Load more songs";
    }
  }
  function browse(input, page) {
    const more = document.createElement("button");
    more.type = "button";
    more.textContent = "Load more songs";
    more.onclick = loadMore;
    playlist = { input, name: page.name, next: page.next, more };
    if (page.next != null) results.after(more);
    field.value = "";
    field.placeholder = "Filter by song or artist";
    field.setAttribute("aria-label", field.placeholder);
    submit.textContent = "Back";
    submit.type = "button";
    submit.onclick = (event) => {
      event.preventDefault();
      cancel();
      more.remove();
      playlist = null;
      submit.onclick = null;
      submit.textContent = "Search";
      submit.type = "submit";
      field.placeholder = placeholder;
      field.setAttribute("aria-label", placeholder);
      field.value = "";
      schedule({});
      field.focus({ preventScroll: true });
    };
    loadCatalog(page.tracks);
    filterPlaylist();
  }
  function schedule(e) {
    if (playlist) return filterPlaylist();
    cancel();
    modal.querySelector(".warning")?.remove();
    const input = field.value.trim();
    if (!input) return hint(initialHint);
    if (e.isComposing) return;
    if (playlistId(input)) return hint("Press Search to browse this public playlist.");
    if (/^(https?:|spotify:)/i.test(input))
      return hint("Press Search to preview this Spotify track.");
    if (Date.now() < livePausedUntil)
      return hint("Live search paused. Press Search to look up this song.");
    if (input.length < 3)
      return hint("Type at least 3 characters for live results.");
    if (input.length > 160) return hint("Enter up to 160 characters.");
    hint("Waiting for you to finish typing…");
    timer = setTimeout(() => lookup(true), 900);
  }
  async function lookup(live) {
    const input = field.value.trim();
    if (!form.isConnected || !modal.open || input === loading) return;
    cancel();
    loading = input;
    controller = new AbortController();
    const { signal } = controller;
    modal.querySelector(".warning")?.remove();
    hint("Searching Spotify…");
    try {
      const id = playlistId(input);
      const preview = !id && /^(https?:|spotify:)/i.test(input);
      const result = preview
        ? await action("preview", { input }, signal)
        : await action("search", { input, live, offset: 0 }, signal);
      if (signal.aborted || !form.isConnected || !modal.open) return;
      searchHint.textContent = "";
      if (id) return browse(input, result);
      if (!preview) return startSearch(input, result);
      loadCatalog([result]);
      showResults();
    } catch (err) {
      if (signal.aborted || !form.isConnected) return;
      if (err.retryAt) livePausedUntil = err.retryAt;
      hint(err.message);
    } finally {
      if (!signal.aborted) loading = "";
    }
  }
  field.addEventListener("input", schedule);
  field.addEventListener("compositionend", schedule);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!playlist) lookup(false);
  });
  field.focus({ preventScroll: true });
}

let cooldownTimer;
function loadCatalog(tracks, append = false) {
  if (!append) catalog = [];
  for (const track of tracks) {
    if (catalog.some((existing) => sameRecording(existing, track))) continue;
    catalog.push({
      ...track,
      lastPlayed: track.playedAgo == null ? null : Date.now() - track.playedAgo,
    });
  }
}
function resultRow(t, i) {
  const id = state.mock ? t.id : "spotify:track:" + t.id;
  return `<article data-result="${i}">${song(t)}<span class="time">${time(t.ms)}</span>${small("submit", "Add " + t.title, "add", id)}</article>`;
}
function showResults(q = "", playlist) {
  const rows = catalog
    .map((t, i) => {
      if (!(t.title + " " + t.artist).toLowerCase().includes(q.toLowerCase()))
        return "";
      return resultRow(t, i);
    })
    .join("");
  if (playlist) {
    const count = catalog.length;
    const label = count === 1 ? "song" : "songs";
    const loaded = playlist.next == null ? "" : " loaded";
    const empty = count ? "No matching songs" : "No playable songs found";
    $("#results").innerHTML =
      `<p class="playlist-name"><strong>${esc(playlist.name)}</strong> · ${count} ${label}${loaded}</p>` +
      (rows || `<p>${empty}</p>`);
    refreshResults();
    return;
  }
  const heading = state.mock
    ? ""
    : `<p>Spotify · ${catalog.length} ${catalog.length === 1 ? "track" : "tracks"}</p>`;
  $("#results").innerHTML = rows
    ? heading + rows
    : state.mock
      ? "<p>No matching tracks</p>"
      : "<p>No playable tracks found. Try a different song or artist.</p>";
  refreshResults();
}
function setResultStatus(button, text, added = false) {
  const row = button.closest("article");
  const note = row.querySelector(".song-conflict, .song-success");
  if (text === (note?.textContent ?? "") && added === button.classList.contains("added"))
    return;
  const title = catalog[row.dataset.result].title;
  if (text) {
    const hint = note ?? document.createElement("span");
    hint.className = added ? "song-success" : "song-conflict";
    hint.textContent = text;
    if (!note) row.querySelector(".song").append(hint);
  } else note?.remove();
  if (added !== button.classList.contains("added")) {
    button.classList.toggle("added", added);
    button.innerHTML = icon(added ? "check" : "add");
  }
  button.disabled = !!text;
  button.title = text || "Add " + title;
  button.setAttribute("aria-label", text ? title + " · " + text : button.title);
}
function updateResult(button, track, fallbackPosition) {
  if (track.addedKey) {
    const index = upcoming().findIndex((t) => t.key === track.addedKey);
    const position = index >= 0 ? index + 1 : fallbackPosition;
    if (position) return setResultStatus(button, `Successfully queued #${position}`, true);
    if (position === 0 || state.current?.key === track.addedKey)
      return setResultStatus(button, "Now playing", true);
    delete track.addedKey;
  }
  setResultStatus(button, requestConflict(state, track, track.lastPlayed, undefined, heldPreview ?? state.spotifyPreview));
}
function refreshResults() {
  clearTimeout(cooldownTimer);
  if (!modal.open || !state.settings) return;
  let delay = Infinity;
  for (const row of modal.querySelectorAll("[data-result]")) {
    const t = catalog[row.dataset.result];
    const button = row.querySelector("button");
    // The queue event can arrive before the Add response identifies our request.
    if (!button.hasAttribute("aria-busy")) updateResult(button, t);
    if (t.lastPlayed != null) {
      const remaining =
        t.lastPlayed + state.settings.cooldown * 60000 - Date.now();
      if (remaining > 0) delay = Math.min(delay, remaining % 60000 || 60000);
    }
  }
  if (delay < Infinity) cooldownTimer = setTimeout(refreshResults, delay + 10);
}
// Pointer capture supports both touch and mouse without taking over scrolling
// anywhere except the grip. Only the guest's own rows are drop positions.
let drag = null;
let dropPreview = null;
let draggedHandle = null;
function clearDropPreview() {
  if (!dropPreview) return;
  for (const row of dropPreview.rows) {
    row.style.removeProperty("translate");
    row.classList.remove("dragging");
  }
  dropPreview.handle.disabled = false;
  dropPreview = null;
}
function grips() {
  return [...document.querySelectorAll(".queue .grip")];
}
function drawDrag() {
  const d = drag;
  const delta = d.y - d.startY + window.scrollY - d.scrollY;
  const offset = Math.max(d.offsets[0], Math.min(d.offsets.at(-1), delta));
  const nearest = d.offsets.reduce(
    (best, n, i) =>
      Math.abs(n - offset) < Math.abs(d.offsets[best] - offset) ? i : best,
    d.from,
  );
  if (d.to !== nearest) {
    d.to = nearest;
    for (const [i, row] of d.rows.entries()) {
      if (i === d.from) continue;
      const slot =
        i >= nearest && i < d.from
          ? i + 1
          : i <= nearest && i > d.from
            ? i - 1
            : i;
      row.style.translate = "0 " + (d.offsets[slot] - d.offsets[i]) + "px";
    }
  }
  d.rows[d.from].style.translate = "0 " + offset + "px";
}
function edgeScroll() {
  if (!drag?.moving) return;
  const dy = drag.y < 64 ? -10 : drag.y > innerHeight - 64 ? 10 : 0;
  if (dy) {
    window.scrollBy(0, dy);
    drawDrag();
  }
  drag.frame = requestAnimationFrame(edgeScroll);
}
document.addEventListener("pointerdown", (e) => {
  if (e.isPrimary) draggedHandle = null;
  const handle = e.target.closest(".grip");
  if (!handle || drag || dropPreview || !e.isPrimary || e.button !== 0) return;
  const handles = grips();
  if (handles.length < 2) return;
  stopQueueMotion();
  const rows = handles.map((h) => h.closest("article"));
  const from = handles.indexOf(handle);
  const origin = rows[from].getBoundingClientRect().top;
  drag = {
    handle,
    pointer: e.pointerId,
    from,
    to: from,
    rows,
    keys: handles.map((h) => h.dataset.id),
    offsets: rows.map((row) => row.getBoundingClientRect().top - origin),
    scrollY: window.scrollY,
    startY: e.clientY,
    y: e.clientY,
  };
  handle.setPointerCapture(e.pointerId);
});
document.addEventListener("pointermove", (e) => {
  if (!drag || drag.pointer !== e.pointerId) return;
  drag.y = e.clientY;
  if (!drag.moving) {
    if (Math.abs(drag.startY - drag.y) < 5) return;
    drag.moving = true;
    drag.rows[drag.from].classList.add("dragging");
    document.body.classList.add("reordering");
    drag.frame = requestAnimationFrame(edgeScroll);
  }
  drawDrag();
});
function finishDrag(commit) {
  const d = drag;
  drag = null;
  cancelAnimationFrame(d.frame);
  document.body.classList.remove("reordering");
  if (!d.moving) return;
  // A retained pointer-capture target can still receive a click after Escape.
  draggedHandle = d.handle;
  dropPreview = d;
  if (!commit || d.to === d.from) {
    render();
    return;
  }
  // Hold the preview in its new slot until the server broadcasts the move.
  d.rows[d.from].style.translate = "0 " + d.offsets[d.to] + "px";
  d.handle.disabled = true;
  action("move", { key: d.keys[d.from], target: d.keys[d.to] })
    .catch(message)
    .finally(() => {
      if (dropPreview === d) render();
    });
}
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  document.addEventListener(type, (e) => {
    if (drag?.pointer === e.pointerId) finishDrag(type === "pointerup");
  });
}
document.addEventListener("keydown", async (e) => {
  if (drag && e.key === "Escape") {
    finishDrag(false);
    return;
  }
  if (!e.target.matches(".grip") || !["ArrowUp", "ArrowDown"].includes(e.key))
    return;
  e.preventDefault();
  const handles = grips();
  const key = e.target.dataset.id;
  const target =
    handles[handles.indexOf(e.target) + (e.key === "ArrowUp" ? -1 : 1)];
  if (!target) return;
  try {
    await action("move", { key, target: target.dataset.id });
  } catch (err) {
    message(err);
  }
});
const confirmations = {
  remove: guest ? ["Remove song", "This song will be removed from the queue."] : null,
  clear: ["Clear queue", "Remove all unlocked requests? The current song and locked request will keep their places."],
  "clear-history": ["Clear history", "This clears past songs and unavailable requests, and resets repeat cooldowns. Future playlists will only include songs that finish after this point. Saved Spotify playlists won’t change."],
  kick: ["Remove guest", "This removes the guest, their vote and their unlocked requests."],
  quit: ["Quit party", "You’ll leave the party and lose your vote and unlocked requests."],
  disconnect: ["Disconnect Spotify", "This disconnects Spotify and removes the saved login from this computer."],
};
function confirmAction(a, id) {
  const [label, description] = confirmations[a];
  const name = a === "kick" && member(id)?.name;
  $("#confirm-title").textContent = name ? `Remove ${name}?` : label + "?";
  const track = a === "remove" && state.queue.find((t) => t.key === id);
  $("#confirm-message").textContent = track
    ? `“${track.title}” by ${track.artist} will be removed from the queue.`
    : description;
  confirmation.querySelector(".danger").textContent = label;
  // Escape closes a native dialog without changing its previous return value.
  confirmation.returnValue = "";
  openDialog(confirmation);
  return new Promise((resolve) => {
    confirmation.addEventListener("close", () => resolve(confirmation.returnValue === "confirm"), { once: true });
  });
}
async function clicked(a, id, buttonEl) {
  switch (a) {
    case "heart":
      return toggleHeart(id);
    case "reorder": {
      const songs = state.queue.filter((t) => t.by === state.me);
      if (songs.length < 2)
        return notify("Add another song to change your order.");
      dialog(
        "Move song",
        "<p>Choose a position among your unlocked songs.</p>" +
          songs
            .map(
              (song, i) =>
                `<button class="destination" data-a="destination" data-id="${song.key}" data-source="${id}" ${song.key === id ? "disabled" : ""}>${i + 1}. ${esc(song.title)}</button>`,
            )
            .join(""),
      );
      return;
    }
    case "destination":
      await action("move", { key: buttonEl.dataset.source, target: id });
      modal.close();
      return;
    case "close":
      modal.close();
      return;
    case "history":
    case "queue":
      historyOpen = a === "history";
      render();
      if (guest && $(".queue").getBoundingClientRect().top < 0)
        $(".queue").scrollIntoView();
      return;
    case "vote":
    case "undo-vote":
      await action("vote", { id, value: a === "vote" });
      return;
    case "nickname": {
      const user = member(id);
      dialog(guest ? "Change your nickname" : "Rename guest",
        form("nickname", "Nickname", user.name, id));
      modal.querySelector("input").select();
      return;
    }
    case "usage":
      dialog("Spotify API usage", `<div class="settings-content" id="api-usage"></div>
        <div class="tools">${button("settings", "Back to settings")}</div>`);
      updateUsage();
      return;
    case "settings":
      settings();
      return;
    case "enlarge-qr":
      dialog("Scan to join", `<div class="qr-preview">${qrImage}${inviteLink()}</div>`);
      return;
    case "toggle-panel":
      panels[id] = !panels[id];
      try {
        localStorage.setItem(panelKey(id), panels[id] ? "visible" : "hidden");
      } catch {
        // The toggle still works for this page when storage is blocked.
      }
      document.getElementById(id).hidden = !panels[id];
      if (display) fitQueue();
      buttonEl.setAttribute("aria-expanded", panels[id]);
      buttonEl.title = panelTitle(id, buttonEl.getAttribute("aria-label"));
      return;
    case "fullscreen":
      return document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen();
    case "clear-search": {
      const field = $("#filter");
      field.value = "";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus({ preventScroll: true });
      return;
    }
    case "request":
      if (state.mock) {
        loadCatalog(await action("catalog"));
        dialog(
          "Add a demo song",
          `${searchField("Search demo tracks")}<div id="results"></div>`,
        );
        showResults();
        $("#filter").oninput = (e) => showResults(e.target.value);
      } else {
        dialog(
          "Add a song",
          `<form data-form="lookup">
            ${searchField("Song, artist or link")}
            <button class="primary">Search</button>
            <p class="search-hint" role="status">Type a song or artist, or paste a Spotify track or public playlist link.</p>
          </form>
          <div id="results" aria-live="polite"></div>`,
        );
        setupLookup();
      }
      return;

    case "submit": {
      const track = catalog[buttonEl.closest("article").dataset.result];
      try {
        const { key, position } = await action("add", { input: id });
        track.addedKey = key;
        if (!buttonEl.isConnected || !modal.open) return;
        modal.querySelector(".warning")?.remove();
        updateResult(buttonEl, track, position);
      } catch (err) {
        if (!buttonEl.isConnected || !modal.open) return;
        if (err.songConflict) return setResultStatus(buttonEl, err.message);
        throw err;
      }
      return;
    }
    case "connect":
      location.href = (await action(a)).url;
      return;
    case "export":
      dialog(
        "Save as playlist",
        state.canExport
          ? `${playlistOptions()}<div class="tools">
              ${button("save-playlist", "Save playlist", "", "primary")}
              ${button("close", "Cancel")}
            </div>`
          : "<p>No songs have finished playing yet.</p>",
      );
      return;
    case "end": {
      const offer = state.canExport && state.connected;
      let content = "";
      if (offer) content = playlistOptions();
      else if (state.mock) content = "<p>End this demo session?</p>";
      else if (state.canExport)
        content = "<p>Reconnect Spotify to save a playlist before ending the session.</p>";
      dialog(
        "End session?",
        `${content}
         ${state.locked && !state.mock ? "<p>Spotify may still play the reserved song.</p>" : ""}
         <div class="tools">
           ${offer ? button("save-end", "Save playlist and end", "", "primary") : ""}
           ${button("finish", offer ? "End without saving" : "End session", "", "danger")}
           ${button("close", "Cancel")}
         </div>`,
      );
      return;
    }
    case "finish":
    case "save-end":
    case "save-playlist": {
      const ending = a !== "save-playlist";
      const playlistScope = modal.querySelector('[name="playlist-scope"]:checked')?.value;
      const controls = modal.querySelectorAll("button, fieldset");
      controls.forEach((el) => (el.disabled = true));
      let result;
      try {
        result = ending
          ? await action("end", { savePlaylist: a === "save-end", playlistScope })
          : await action("export", { playlistScope });
      } finally {
        controls.forEach((el) => (el.disabled = false));
      }
      if (ending) historyOpen = false;
      if (!result.url) return modal.close();
      const { url } = result;
      dialog(
        "Playlist saved",
        `<a href="${esc(url)}" target="_blank" rel="noopener">Open in Spotify ↗</a>`,
      );
      return;
    }
    case "select": {
      const choices = modal.querySelectorAll('[data-a="select"], [data-a="devices"]');
      const status = modal.querySelector(".device-status");
      const prompt = status.textContent;
      modal.querySelector(".warning")?.remove();
      status.textContent = "Switching to " + buttonEl.textContent + "…";
      choices.forEach((choice) => (choice.disabled = true));
      try {
        await action(a, { id });
        if (modal.contains(buttonEl)) modal.close();
      } finally {
        choices.forEach((choice) => (choice.disabled = false));
        status.textContent = prompt;
      }
      return;
    }
    case "devices":
      if (state.mock)
        return dialog("Living Room", "<p>This is a simulated speaker. Demo playback is silent.</p>");
      if (!state.connected) return clicked("connect");
      await action(a);
      const fresh = await (await fetch("/state")).json();
      dialog(
        "Playback device",
        (fresh.devices.length
          ? '<p class="device-status" role="status">Choose a device to move playback. Paused music stays paused.</p>'
          : "<p>No devices found. Open Spotify on your device, then refresh this list.</p>") +
          fresh.devices
            .map((d) =>
              button(
                "select",
                d.name,
                d.id === fresh.device ? "check" : "",
                "device",
                d.id,
              ),
            )
            .join("") +
          button("devices", "Refresh"),
      );
      return;
  }
  if (confirmations[a] && !(await confirmAction(a, id))) return;
  await action(a, { id, key: id });
  if (modal.contains(buttonEl)) modal.close();
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-a]");
  if (!b) return;
  if (b === draggedHandle && e.detail) {
    draggedHandle = null;
    return;
  }
  if (b.hasAttribute("aria-busy")) return;
  const keepFocus = confirmations[b.dataset.a] || ["submit", "open", "toggle-panel", "enlarge-qr", "nickname"].includes(b.dataset.a);
  if (keepFocus) b.setAttribute("aria-busy", "true");
  else b.disabled = true;
  try {
    await clicked(b.dataset.a, b.dataset.id, b);
  } catch (err) {
    message(err);
  } finally {
    b.removeAttribute("aria-busy");
    if (!keepFocus) b.disabled = false;
  }
});
function message(err) {
  if (!modal.open) return notify(err.message);
  modal.querySelector(".warning")?.remove();
  const el = document.createElement("p");
  el.className = "warning";
  el.textContent = err.message;
  const content = modal.querySelector(".settings-content");
  if (content) content.prepend(el);
  else modal.querySelector(".sectionhead").after(el);
  (content || modal).scrollTop = 0;
}
document.addEventListener("submit", async (e) => {
  if (e.target.method === "dialog") return;
  e.preventDefault();
  const f = e.target,
    a = f.dataset.form,
    input = f.querySelector("input").value.trim(),
    b = f.querySelector("button.primary");
  b.disabled = true;
  try {
    await action(a, { name: input, id: f.dataset.id });
    modal.close();
    if (a === "join") connect();
  } catch (err) {
    message(err);
  } finally {
    b.disabled = false;
  }
});
document.addEventListener("input", ({ target }) => {
  if (target.id === "volume") setVolumeLevel(target, target.value);
});
document.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.name === "accent") {
    applyAccent(el.value);
    try {
      await action("settings", { key: "accent", value: el.value });
    } catch (err) {
      applyAccent(state.accent);
      message(err);
    }
    return;
  }
  if (el.name === "song-filter") {
    onlyMine = el.value === "mine";
    render();
    $(".mine-filter input:checked").focus({ preventScroll: true });
    return;
  }
  if (el.id === "volume") {
    const request = { device: state.device, value: Number(el.value) };
    pendingVolume = request;
    try {
      await action("volume", { value: request.value });
    } catch (err) {
      if (pendingVolume !== request) return;
      const slider = $("#volume");
      if (slider) setVolumeLevel(slider, state.volume ?? 0);
      message(err);
    } finally {
      if (pendingVolume === request) pendingVolume = null;
    }
    return;
  }
  try {
    if (el.dataset.setting === "skipVoting") updateSkipThreshold(el.checked);
    if (el.dataset.setting)
      await action("settings", {
        key: el.dataset.setting,
        value: el.type === "checkbox" ? el.checked : el.valueAsNumber,
      });
  } catch (err) {
    settings();
    message(err);
  }
});
