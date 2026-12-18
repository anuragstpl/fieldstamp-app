// Position, compass heading and address, with the rules that keep the stamp honest:
// show the accuracy, re-check the address when you move, and let you correct it.
import { haversine } from "./format";
import { kit, onKit, onMobile } from "./native";
import { saveSettings, settings } from "./settings";

export interface Fix {
  lat: number;
  lon: number;
  accuracy: number;
  alt?: number;
  time: number;
  provider?: string;
  stale?: boolean;
}

export type AddressState = "none" | "looking" | "ok" | "offline";

export const loc = {
  fix: null as Fix | null,
  heading: undefined as number | undefined,
  address: "",
  addressState: "none" as AddressState,
  gpsOn: true,
  running: false,
};

type Listener = () => void;
const listeners = new Set<Listener>();
export function onLocation(cb: Listener): void {
  listeners.add(cb);
}
function notify() {
  listeners.forEach((cb) => cb());
}

let geoAt: { lat: number; lon: number } | null = null;
let geoBusy = false;
let geoLastTry = 0;
let browserWatch: number | null = null;
let fakeLocation: ((cb: (f: Fix) => void, h: (deg: number) => void) => () => void) | null = null;
let fakeGeocode: ((lat: number, lon: number) => Promise<string>) | null = null;
let stopFake: (() => void) | null = null;

/** Browser preview only: simulated GPS. */
export function useFakeLocation(
  loc: typeof fakeLocation,
  geo: typeof fakeGeocode,
): void {
  fakeLocation = loc;
  fakeGeocode = geo;
}

function better(a: Fix, b: Fix | null): boolean {
  if (!b) return true;
  if (a.time >= b.time + 15000) return true; // the old one is getting stale
  if (a.accuracy <= b.accuracy) return true;
  return a.time > b.time && a.accuracy <= b.accuracy * 1.5;
}

function takeFix(f: Fix) {
  if (!better(f, loc.fix)) return;
  loc.fix = f;
  notify();
  void maybeGeocode();
}

/** The address to stamp: a hand-typed one if we are still near where it was typed. */
export function stampAddress(): string {
  const o = settings.addressOverride;
  if (o && loc.fix && haversine(o.lat, o.lon, loc.fix.lat, loc.fix.lon) < 100) return o.text;
  if (o && !loc.fix) return o.text;
  return loc.address;
}

export function setAddressOverride(text: string | null): void {
  if (text && loc.fix) settings.addressOverride = { text, lat: loc.fix.lat, lon: loc.fix.lon };
  else settings.addressOverride = null;
  saveSettings();
  notify();
}

function tidy(line: string, country: string): string {
  let s = line.trim();
  if (country && s.endsWith(", " + country)) s = s.slice(0, -country.length - 2);
  return s;
}

export async function maybeGeocode(force = false): Promise<void> {
  const f = loc.fix;
  if (!f || geoBusy) return;
  if (f.accuracy > 500) return;
  const moved = geoAt ? haversine(geoAt.lat, geoAt.lon, f.lat, f.lon) : Infinity;
  const now = Date.now();
  if (!force && moved < 30 && loc.address) return;
  if (!force && now - geoLastTry < 8000) return;
  geoBusy = true;
  geoLastTry = now;
  if (!loc.address) {
    loc.addressState = "looking";
    notify();
  }
  try {
    let line = "";
    if (onMobile) {
      const r = await kit<{ line: string; short: string; country: string }>("geocode", { lat: f.lat, lon: f.lon });
      line = tidy(r.line || r.short, r.country);
    } else if (fakeGeocode) {
      line = await fakeGeocode(f.lat, f.lon);
    }
    if (line) {
      loc.address = line;
      loc.addressState = "ok";
      geoAt = { lat: f.lat, lon: f.lon };
    }
  } catch (e) {
    console.warn("geocode", e);
    if (!loc.address) loc.addressState = "offline";
  } finally {
    geoBusy = false;
    notify();
  }
}

export async function startLocation(): Promise<"ok" | "permission" | "error"> {
  if (loc.running) return "ok";
  if (onMobile) {
    if (!started) {
      started = true;
      onKit<Fix>("location", takeFix);
      onKit<{ deg: number }>("heading", (h) => {
        loc.heading = h.deg;
        notify();
      });
      onKit<{ gps: boolean; network: boolean }>("providers", (p) => {
        loc.gpsOn = p.gps || p.network;
        notify();
      });
    }
    try {
      const r = await kit<{ gps: boolean; network: boolean }>("location_start");
      loc.gpsOn = r.gps || r.network;
      loc.running = true;
      notify();
      return "ok";
    } catch (e) {
      return String(e).includes("permission") ? "permission" : "error";
    }
  }
  if (fakeLocation) {
    stopFake = fakeLocation(takeFix, (deg) => {
      loc.heading = deg;
      notify();
    });
    loc.running = true;
    return "ok";
  }
  if (navigator.geolocation) {
    browserWatch = navigator.geolocation.watchPosition(
      (p) =>
        takeFix({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          accuracy: p.coords.accuracy,
          alt: p.coords.altitude ?? undefined,
          time: p.timestamp,
        }),
      () => {},
      { enableHighAccuracy: true },
    );
    loc.running = true;
    return "ok";
  }
  return "error";
}
let started = false;

export async function stopLocation(): Promise<void> {
  if (!loc.running) return;
  loc.running = false;
  if (onMobile) await kit("location_stop").catch(() => {});
  if (browserWatch !== null) navigator.geolocation.clearWatch(browserWatch);
  browserWatch = null;
  stopFake?.();
  stopFake = null;
}
