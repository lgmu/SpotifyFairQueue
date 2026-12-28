import { sameRecording, trackInfo } from "./tracks.js";
import { randomBytes, createHash } from "node:crypto";
import { check, reserve, transition } from "./party.js";
const random = () => randomBytes(40).toString("base64url");
function playable(t) {
  return t?.type === "track" && t.id && t.is_playable !== false && !t.is_local;
}
export function completedRequest(track) {
  return track.reason === "played" && Boolean(track.by);
}

export function metadata(t) {
  check(playable(t), "This track is unavailable.");
  return trackInfo(t);
}

// Spotify can substitute a release with a different ID and ISRC. Only
// accept this timing tolerance for the single confirmed queue submission.
function matchesQueueRelease(p, track) {
  const request = p.locked;
  return Boolean(
      p.delivery === "sent" &&
      request?.title &&
      request.title === track?.title &&
      request.artist &&
      request.artist === track.artist &&
      typeof request.explicit === "boolean" &&
      request.explicit === track.explicit &&
      Math.abs(request.ms - track.ms) <= 100,
  );
}

function playingAs(request, item) {
  return {
    ...request,
    ...item,
    isrc: item.isrc || request.isrc,
    linkedId: item.linkedId || request.linkedId,
    requestedId: request.requestedId || request.id,
  };
}
export class Spotify {
  constructor(client, redirect, credentials) {
    this.credentials = credentials;
    this.storageError = "";
    this.client = client;
    this.redirect = redirect;
    this.devices = [];
    this.retry = 0;
  }
  authorize() {
    check(this.client, "Set SPOTIFY_CLIENT_ID in .env and restart.");
    this.verifier = random();
    this.state = random();
    return (
      "https://accounts.spotify.com/authorize?" +
      new URLSearchParams({
        client_id: this.client,
        response_type: "code",
        redirect_uri: this.redirect,
        state: this.state,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(this.verifier)
          .digest("base64url"),
        scope:
          "user-read-playback-state user-read-currently-playing user-modify-playback-state playlist-modify-private user-library-read user-library-modify",
      })
    );
  }
  async login({ code, state }) {
    check(
      code && this.state && state === this.state,
      "Spotify authorization cancelled or expired.",
    );
    this.state = null;
    await this.token({
      grant_type: "authorization_code",
      code,
      code_verifier: this.verifier,
      redirect_uri: this.redirect,
    });
  }
  async remember() {
    if (!this.credentials || !this.refresh) return;
    try {
      await this.credentials.write({
        refresh: this.refresh,
        device: this.preferredDevice,
      });
      this.storageError = "";
    } catch {
      this.storageError = "Could not save Spotify login. Check write access to the data and key directories.";
    }
  }
  async restore() {
    if (!this.credentials || this.access) return;
    let saved;
    try {
      saved = await this.credentials.read();
      this.storageError = "";
    } catch {
      this.storageError = "Could not read Spotify login. Check the key file and client ID, or log in again.";
      return;
    }
    if (!saved?.refresh) return;
    this.refresh = saved.refresh;
    this.preferredDevice = saved.device;
    await this.renew();
    if (!this.preferredDevice) return;
    await this.list();
    const device = this.devices.find((d) => d.id === this.preferredDevice);
    // Restore the selection without issuing a Spotify playback transfer.
    if (device) this.useDevice(device);
  }
  async renew() {
    await this.token({ grant_type: "refresh_token", refresh_token: this.refresh });
  }
  async token(fields) {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      body: new URLSearchParams({ client_id: this.client, ...fields }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => null);
    const renewing = fields.grant_type === "refresh_token";
    if (!res.ok) {
      if (renewing && data?.error === "invalid_grant") {
        await this.disconnect();
        check(false, "Spotify login expired. Log in again.");
      }
      if (data?.error === "invalid_client")
        check(false, "Check SPOTIFY_CLIENT_ID and restart.");
      check(false, "Could not connect to Spotify. Try again later.");
    }
    check(data?.access_token && data.expires_in, "Invalid Spotify token response.");
    if (!renewing) {
      check(data.refresh_token, "Spotify did not return a refresh token.");
      this.clearSession();
    }
    this.access = data.access_token;
    this.expires = Date.now() + data.expires_in * 1000 - 60000;
    if (data.refresh_token && data.refresh_token !== this.refresh) {
      this.refresh = data.refresh_token;
      await this.remember();
    }
  }
  async disconnect() {
    this.clearSession();
    try {
      await this.credentials?.clear();
      this.storageError = "";
    } catch {
      this.storageError = "Saved Spotify login could not be removed. Check data directory permissions and disconnect again.";
    }
  }
  clearSession() {
    this.preferredDevice = null;
    this.preview = null;
    this.access = this.refresh = this.state = null;
    this.devices = [];
    this.device = null;
    this.staleVolumes = null;
    this.volume = null;
    this.supportsVolume = false;
    this.lastTrack = null;
  }
  async api(path, method = "GET", body) {
    check(this.access, "Connect Spotify first.");
    check(
      Date.now() >= this.retry,
      "Spotify rate limit. Wait before retrying.",
    );
    if (Date.now() > this.expires) await this.renew();
    const headers = { Authorization: "Bearer " + this.access };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetch("https://api.spotify.com/v1/" + path, {
        method,
        signal: AbortSignal.timeout(10000),
        headers,
        body: JSON.stringify(body),
      });
    } catch {
      throw Object.assign(
        new Error(
          method === "GET"
            ? "Could not reach Spotify."
            : "Spotify did not confirm the command. Check playback before retrying.",
        ),
        { statusCode: 502, uncertain: true },
      );
    }
    if (!res.ok) {
      if (res.status === 401) this.expires = 0;
      if (res.status === 429)
        this.retry =
          Date.now() + 1000 * (Number(res.headers.get("retry-after")) || 30);
      const raw = await res.text().catch(() => "");
      let details;
      try {
        details = JSON.parse(raw)?.error;
      } catch {
        if (raw.length <= 240 && !raw.includes("<")) details = raw.trim();
      }
      const reason = details?.reason;
      const message = typeof details === "string" ? details : details?.message;
      const hint = {
        401: "Reconnect Spotify.",
        403: path.startsWith("me/player")
          ? "Check the selected device and whether Spotify allows this action."
          : path.startsWith("me/library")
            ? "Reconnect Spotify and allow Liked Songs access."
            : "Check the host account’s Spotify access.",
        404: "Check that the requested item or playback device is available.",
        429: "Wait for Spotify's rate limit to reset.",
      }[res.status];
      const info = [message, reason, hint]
        .filter((v) => typeof v === "string")
        .join(" ");
      throw Object.assign(new Error("Spotify " + res.status + ". " + info), {
        statusCode: res.status,
      });
    }
    // Player and library commands only acknowledge the write. A response may
    // be empty or contain plain text, neither is a JSON resource.
    if (
      res.status === 204 ||
      (method !== "GET" &&
        (path.startsWith("me/player") || path.startsWith("me/library?")))
    ) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return res.json().catch(() => {
      check(false, "Spotify returned unreadable data. Try again.");
    });
  }
  async search(query) {
    const params = new URLSearchParams({ q: query, type: "track", limit: 10 });
    const data = await this.api("search?" + params);
    return (data?.tracks?.items || []).filter(playable).map(metadata);
  }
  readVolume(device) {
    this.supportsVolume = device.supports_volume !== false;
    const reported = device.volume_percent;
    if (!Number.isInteger(reported)) return;
    // Connect can briefly echo earlier levels after a successful volume write.
    // Accept confirmation or a new hardware setting immediately.
    if (
      this.staleVolumes &&
      Date.now() < this.staleVolumes.until &&
      reported !== this.volume &&
      this.staleVolumes.values.has(reported)
    )
      return;
    this.staleVolumes = null;
    this.volume = reported;
  }
  async list() {
    this.devices = (await this.api("me/player/devices")).devices
      .filter((d) => d.id && !d.is_restricted)
      .map(({ id, name, volume_percent, supports_volume }) => ({
        id,
        name,
        volume_percent,
        supports_volume,
      }));
  }
  async select(id) {
    const device = this.devices.find((d) => d.id === id);
    check(device, "Refresh device list.");
    await this.api("me/player", "PUT", { device_ids: [id] });
    this.useDevice(device);
    this.preferredDevice = id;
    await this.remember();
  }
  useDevice(device) {
    this.device = device.id;
    this.staleVolumes = null;
    this.volume = null;
    this.readVolume(device);
    this.lastTrack = null;
  }
  async control(action, value, privateAction) {
    check(this.device, "Select a playback device.");
    const toggle = action === "toggle";
    if (toggle) action = privateAction === "play" ? "play" : "pause";
    const query = new URLSearchParams({ device_id: this.device });
    if (action === "volume") {
      check(
        Number.isInteger(value) && value >= 0 && value <= 100,
        "Invalid volume.",
      );
      check(
        this.supportsVolume !== false,
        "Control volume on the playback device.",
      );
      query.set("volume_percent", value);
    }
    try {
      await this.api(
        "me/player/" + action + "?" + query,
        ["next", "previous"].includes(action) ? "POST" : "PUT",
      );
      if (toggle) return action;
      if (action === "volume") {
        const now = Date.now();
        const values =
          this.staleVolumes?.until > now ? this.staleVolumes.values : new Set();
        values.add(this.volume);
        this.staleVolumes = { values, until: now + 4000 };
        this.volume = value;
      }
    } catch (e) {
      // The app or device can already have applied a command. Read back the
      // state on this device only. Never replay a possibly successful skip.
      if (e.statusCode !== 403 && (toggle || !e.uncertain)) throw e;
      const state = await this.api("me/player").catch(() => null);
      if (!state) throw e;
      check(
        state.device?.id === this.device,
        "The active Spotify device changed. Select the active device again.",
      );
      if (toggle) {
        const opposite = action === "pause" ? "play" : "pause";
        const blocked = opposite === "play" ? "resuming" : "pausing";
        if (
          !state.device.is_private_session ||
          !state.device.is_active ||
          state.device.is_restricted ||
          state.actions?.disallows?.[blocked]
        )
          throw e;
        // One fallback only. Never reverse a write after a timeout.
        await this.api("me/player/" + opposite + "?" + query, "PUT");
        return opposite;
      }
      if (
        !state.device.is_private_session &&
        ((action === "pause" && state.is_playing === false) ||
          (action === "play" && state.is_playing === true))
      )
        return;
      if (
        e.uncertain &&
        state.item?.id &&
        this.lastTrack &&
        this.lastTrack !== state.item.id &&
        ["next", "previous"].includes(action)
      )
        return;
      const flag = {
        next: "skipping_next",
        previous: "skipping_prev",
        play: "resuming",
        pause: "pausing",
      }[action];
      if (state.device.is_restricted || state.actions?.disallows?.[flag])
        e.message += " Spotify currently restricts this control.";
      throw e;
    }
  }
  async liked(id, value) {
    const query = new URLSearchParams({ uris: "spotify:track:" + id });
    if (value === undefined) {
      const result = await this.api("me/library/contains?" + query);
      check(typeof result?.[0] === "boolean", "Could not check Liked Songs.");
      return result[0];
    }
    await this.api("me/library?" + query, value ? "PUT" : "DELETE");
    return value;
  }
  async export(p) {
    const tracks = [
      ...new Set(
        p.history
          .filter(completedRequest)
          .reverse()
          .map((t) => "spotify:track:" + t.id),
      ),
    ];
    check(tracks.length, "No FairQueue requests have finished playing yet.");
    const playlist = await this.api("me/playlists", "POST", {
      name: p.name,
      public: false,
    });
    while (tracks.length)
      await this.api("playlists/" + playlist.id + "/items", "POST", {
        uris: tracks.splice(0, 100),
      });
    return playlist.external_urls.spotify;
  }
  async previewQueue(p, item, snapshot) {
    if (!snapshot && this.preview?.expires > Date.now()) return;
    // Private playback may have already supplied the queue on this poll.
    // An optional preview failure must not interrupt playback sync.
    const data = snapshot ?? (await this.api("me/player/queue").catch(() => null));
    const tracks =
      Array.isArray(data?.queue) &&
      (!data.currently_playing ||
        sameRecording(item, trackInfo(data.currently_playing)))
        ? data.queue.filter(playable).slice(0, 6).map(trackInfo)
        : [];
    // The submitted request appears in both queues. Keep any later repeats.
    if (p.locked && p.delivery === "sent") {
      const index = tracks.findIndex(
        (track) => sameRecording(p.locked, track) || matchesQueueRelease(p, track),
      );
      if (index >= 0) tracks.splice(index, 1);
    }
    this.preview = { tracks: tracks.slice(0, 5), expires: Date.now() + 15000 };
  }
  // Serialize with guest mutations. Persist the reservation BEFORE sending a
  // non-idempotent request. On uncertain delivery, let the host reconcile.
  async sync(p, save, observed = () => {}, skippedFrom = null) {
    check(this.device, "Select a playback device.");
    const state = await this.api("me/player");
    const device = state?.device;
    const selected = device?.id === this.device;
    if (selected) this.readVolume(device);
    // Private Session can mask both the track and is_playing. The queue is
    // account-wide, so only read it for the selected active device.
    const privateSession = selected && device.is_private_session === true;
    let snapshot;
    let track = state?.item;
    if (privateSession) {
      check(
        device.is_active,
        "Select the active Spotify device for Private Session.",
      );
      if (!track) {
        snapshot = await this.api("me/player/queue");
        track = snapshot?.currently_playing;
      }
      check(
        track?.type === "track",
        "No current track in Spotify’s private queue.",
      );
    } else if (!selected || track?.type !== "track") {
      if (p.current) p.current.playing = false;
      check(false, "Start music on the selected device, then resume sync.");
    }
    const item = metadata(track);
    this.lastTrack = item.id;
    const old = p.current;
    const progress = privateSession ? null : state.progress_ms || 0;
    const continuing = sameRecording(old, item);
    const restarted =
      progress !== null &&
      continuing &&
      old.progress > old.ms - 15000 &&
      progress < 5000 &&
      old.progress > progress;
    if (!continuing || restarted) {
      const matched =
        sameRecording(p.locked, item) || matchesQueueRelease(p, item);
      const skipped =
        skippedFrom === old?.id ||
        (!old?.privateSession && old?.progress < old?.ms - 15000);
      const next = matched ? playingAs(p.locked, item) : item;
      transition(p, next, skipped ? "skipped" : "played");
      if (matched) p.delivery = null;
    } else if (old.id !== item.id) {
      p.current = playingAs(old, item);
    }
    Object.assign(p.current, {
      privateSession,
      progress,
      playing: privateSession ? null : state.is_playing,
    });
    if (privateSession) {
      // A masked false alone cannot distinguish paused from playing.
      const { pausing, resuming } = state.actions?.disallows ?? {};
      if (Boolean(pausing) !== Boolean(resuming))
        p.current.privateAction = pausing ? "play" : "pause";
      else if (state.is_playing === true) p.current.privateAction = "pause";
      else if (
        state.is_playing === false &&
        state.item &&
        state.progress_ms != null
      )
        p.current.privateAction = "play";
    } else delete p.current.privateAction;
    if (old?.id !== item.id || restarted || !device.is_active)
      this.preview = null;
    observed(device.is_active);
    if (p.locked) {
      check(
        p.delivery === "sent",
        "Check Spotify’s queue. Confirm or release the reserved song.",
      );
      check(
        !old || old.id === item.id,
        "Unexpected track. Check the locked song in Spotify.",
      );
    } else if (p.pending.length && (privateSession || state.is_playing)) {
      await this.submitNext(p, save, privateSession, device);
    }
    if (device.is_active) await this.previewQueue(p, item, snapshot);
  }

  async submitNext(p, save, privateSession, device) {
    if (privateSession)
      check(
        !device.is_restricted,
        "Spotify restricts controls on this device.",
      );
    reserve(p);
    const next = p.locked;
    p.delivery = "uncertain";
    save();
    await this.api(
      "me/player/queue?" +
        new URLSearchParams({
          uri: "spotify:track:" + next.id,
          device_id: this.device,
        }),
      "POST",
    );
    p.delivery = "sent";
  }
}
