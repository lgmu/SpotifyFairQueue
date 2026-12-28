import { party, join, add, commit, transition } from "./party.js";
export const catalog = [
  ["Night Drive", "Mira Vale"],
  ["Afterglow", "Soft Signal"],
  ["Liquid Sun", "Koa Park"],
  ["Harbour Lights", "Noon Club"],
  ["Satellite", "Onda"],
  ["Close to Blue", "June Atlas"],
  ["Slow Motion", "Rue Palma"],
  ["Daybreak", "Arlo West"],
  ["Tangerine", "Pacific Club"],
  ["All the Time", "Luma"],
  ["Low Tide", "Atlas Bay"],
  ["Horizon", "Echo State"],
  ["Velvet", "Cleo Ray"],
  ["By Your Side", "Fern Hill"],
  ["On Repeat", "Delta House"],
  ["Northern Sky", "Rio Lane"],
  ["Infrared", "Sora"],
  ["Rose Quartz", "Ana Sol"],
  ["Late Checkout", "The Sundials"],
  ["Parallel", "Flo Lake"],
].map(([title, artist], i) => ({
  id: "demo" + i,
  title,
  artist,
  art: i,
  ms: (224 + ((i * 37) % 105)) * 1000,
}));
export function demo() {
  const p = party("Friday Night");
  const users = [
    "Anna",
    "Max",
    "Lisa",
    "Noah",
    "Zoe",
    "Finn",
    "Maya",
    "Leo",
  ].map((n) => join(p, n));
  catalog.slice(0, 12).forEach((t, i) => add(p, users[i % 8].id, t));
  advance(p);
  p.current.progress = 73000;
  return p;
}
export function advance(p, reason) {
  transition(p, commit(p), reason);
  if (p.current) {
    p.current.progress = 0;
    p.current.playing = true;
  }
  commit(p);
}
