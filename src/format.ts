// The text on the stamp. Mirrors crates/fieldstamp-core (geo.rs, time.rs) so the live
// preview and the saved photo read exactly the same.

export type CoordFormat = "decimal" | "dms";

export function dms(deg: number): string {
  const tenths = Math.round(Math.abs(deg) * 36000);
  const d = Math.floor(tenths / 36000);
  const m = Math.floor((tenths % 36000) / 600);
  const s = (tenths % 600) / 10;
  return `${d}°${String(m).padStart(2, "0")}'${s.toFixed(1).padStart(4, "0")}"`;
}

export function coords(lat: number, lon: number, fmt: CoordFormat): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  if (fmt === "dms") return `${dms(lat)} ${ns}  ${dms(lon)} ${ew}`;
  return `${Math.abs(lat).toFixed(5)}° ${ns}  ${Math.abs(lon).toFixed(5)}° ${ew}`;
}

const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

export function norm(d: number): number {
  return ((d % 360) + 360) % 360;
}

export function compassPoint(h: number): string {
  return POINTS[Math.round(norm(h) / 22.5) % 16];
}

export function facing(h: number): string {
  const r = Math.round(norm(h)) % 360;
  return `Facing ${r}° ${compassPoint(r)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function localParts(ms: number, tzMin: number) {
  const d = new Date(ms + tzMin * 60000);
  return {
    y: d.getUTCFullYear(),
    mo: d.getUTCMonth(),
    d: d.getUTCDate(),
    h: d.getUTCHours(),
    mi: d.getUTCMinutes(),
    s: d.getUTCSeconds(),
  };
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** "18 Dec 2026 · 21:12" */
export function dateTime(ms: number, tzMin: number): string {
  const t = localParts(ms, tzMin);
  return `${t.d} ${MONTHS[t.mo]} ${t.y} · ${p2(t.h)}:${p2(t.mi)}`;
}

export function shortTime(ms: number, tzMin: number): string {
  const t = localParts(ms, tzMin);
  return `${p2(t.h)}:${p2(t.mi)}`;
}

export function shortDate(ms: number, tzMin: number): string {
  const t = localParts(ms, tzMin);
  return `${t.d} ${MONTHS[t.mo]}`;
}

export function gmt(tzMin: number): string {
  const a = Math.abs(tzMin);
  return `GMT${tzMin < 0 ? "-" : "+"}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}

/** File name for the gallery: FS_20261218_211230.jpg */
export function fileName(ms: number, tzMin: number, suffix = ""): string {
  const t = localParts(ms, tzMin);
  return `FS_${t.y}${p2(t.mo + 1)}${p2(t.d)}_${p2(t.h)}${p2(t.mi)}${p2(t.s)}${suffix}.jpg`;
}

export function tzNow(): number {
  return -new Date().getTimezoneOffset();
}

export function altitude(m: number, units: "m" | "ft"): string {
  return units === "ft" ? `Alt ${Math.round(m * 3.28084)} ft` : `Alt ${Math.round(m)} m`;
}

export function distance(m: number): string {
  if (m < 1000) return `${Math.round(m)} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1)} km`;
  return `${Math.round(m / 1000)} km`;
}

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371008.8;
  const rad = Math.PI / 180;
  const dp = (lat2 - lat1) * rad;
  const dl = (lon2 - lon1) * rad;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function newId(): string {
  const r = new Uint8Array(4);
  crypto.getRandomValues(r);
  return Date.now().toString(36) + Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("");
}
