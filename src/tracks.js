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

// Search results and the final Add check use the same recording and repeat rules.
// Only compute fair order on the server if a duplicate needs its position.
export function requestConflict(room, track, lastPlayed, order) {
  const { settings, current, locked } = room;
  const matches = (t) => sameRecording(t, track);
  if (settings.duplicates) {
    if (matches(current)) return "Already playing";
    if (matches(locked)) return "Already queued · Up next";
    if ((room.queue ?? room.pending).some(matches)) {
      const queue = room.queue ?? order(room);
      const position = queue.findIndex(matches) + (locked ? 2 : 1);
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
