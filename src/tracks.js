export function playlistId(input) {
  return typeof input === "string" && input.length <= 512
    ? input.trim().match(
        /^(?:spotify:playlist:|https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?playlist\/)([a-zA-Z0-9]{22})\/?(?:[?#].*)?$/,
      )?.[1]
    : undefined;
}

// Spotify may play a different release of a requested recording. Keep
// both IDs to recognize the original request during playback.
export function trackInfo(t) {
  return {
    id: t.id,
    linkedId: t.linked_from?.id,
    isrc: t.external_ids?.isrc,
    title: t.name,
    artist: t.artists?.map((a) => a.name).join(", "),
    ms: t.duration_ms,
    image: t.album?.images?.[0]?.url,
    explicit: t.explicit,
  };
}

function title(name) {
  return name
    .toLowerCase()
    .replace(/\s*(?:\(feat\.[^)]*\)|- radio edit)$/i, "")
    .trim();
}

export function sameRecording(a, b) {
  if (!a?.id || !b?.id) return false;
  if (
    a.id === b.id ||
    a.requestedId === b.id ||
    b.requestedId === a.id ||
    a.linkedId === b.id ||
    b.linkedId === a.id ||
    (a.linkedId && a.linkedId === b.linkedId)
  )
    return true;
  if (a.isrc && b.isrc) return a.isrc === b.isrc;
  // Partial Spotify player responses may have no ISRC.
  // Require exact duration and artist credits before comparing titles.
  return Boolean(
    a.ms &&
      a.ms === b.ms &&
      a.artist &&
      b.artist &&
      a.artist.toLowerCase() === b.artist.toLowerCase() &&
      a.title &&
      b.title &&
      title(a.title) === title(b.title),
  );
}

// Only the locked request has a confirmed Spotify slot. Keep pending
// requests in fair order ahead of the remaining Spotify suggestions.
export function nextUp({ locked, queue, spotifyPreview = [] }) {
  const split = spotifyPreview.findIndex((t) => !t.manual);
  const ahead = split < 0 ? spotifyPreview.length : split;
  return [
    ...spotifyPreview.slice(0, ahead),
    ...(locked ? [locked] : []),
    ...queue,
    ...spotifyPreview.slice(ahead),
  ];
}

// Search results and the final Add check use the same recording and repeat rules.
// Only compute fair order on the server if a duplicate needs its position.
export function requestConflict(room, track, lastPlayed, order, preview = room.spotifyPreview) {
  const { settings, current, locked } = room;
  const matches = (t) => sameRecording(t, track);
  if (settings.duplicates) {
    if (matches(current)) return "Already playing";
    if (matches(locked) || (room.queue ?? room.pending).some(matches)) {
      const queue = room.queue ?? order(room);
      const position = nextUp({ locked, queue, spotifyPreview: preview })
        .findIndex((t) => t.key && matches(t)) + 1;
      if (position === 1 && matches(locked)) return "Already queued · Up next";
      return `Already queued · #${position}`;
    }
  }
  if (settings.cooldown && lastPlayed != null) {
    const remaining = lastPlayed + settings.cooldown * 60000 - Date.now();
    if (remaining > 0)
      return `Played recently · Retry in ${Math.ceil(remaining / 60000)} min`;
  }
  return "";
}
