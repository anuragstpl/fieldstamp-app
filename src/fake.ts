// Browser preview only (npm run dev): a drawn camera scene, simulated GPS and demo
// projects, so the screens can be designed and checked without a phone.
import { seedDemo, type Photo, type Project } from "./data";
import { useFakeLocation } from "./location";
import { settings } from "./settings";
import { drawStamp, loadFonts } from "./stamp";

const BASE = { lat: 28.6271, lon: 77.3653 };

function rand(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
}

/** A building site in afternoon light: sky, a block under construction, boundary wall, ground. */
export function drawSite(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number, pan = 0): void {
  const r = rand(seed);
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, "#7FA7C9");
  sky.addColorStop(1, "#D9E2E6");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  // distant towers
  for (let i = 0; i < 7; i++) {
    const bx = ((i * 0.17 + r() * 0.05 - pan * 0.2) % 1.2) * w - w * 0.1;
    const bw = w * (0.08 + r() * 0.06);
    const bh = h * (0.18 + r() * 0.16);
    ctx.fillStyle = `rgb(${150 + r() * 20},${160 + r() * 20},${172 + r() * 15})`;
    ctx.fillRect(bx, h * 0.6 - bh, bw, bh);
  }
  // main structure: concrete frame
  const fx = w * (0.18 - pan * 0.5);
  const fw = w * 0.5;
  const top = h * 0.2;
  const base = h * 0.66;
  ctx.fillStyle = "#B9B3A8";
  ctx.fillRect(fx, top, fw, base - top);
  const floors = 5;
  for (let f = 0; f < floors; f++) {
    const y = top + ((base - top) / floors) * f;
    ctx.fillStyle = "#8E877C";
    ctx.fillRect(fx, y, fw, h * 0.012);
    for (let c = 0; c < 6; c++) {
      const wx = fx + (fw / 6) * c + fw * 0.02;
      ctx.fillStyle = f < 2 || r() > 0.3 ? "#4B4A48" : "#6C7A86";
      ctx.fillRect(wx, y + h * 0.025, fw / 6 - fw * 0.04, (base - top) / floors - h * 0.04);
    }
  }
  ctx.fillStyle = "#9C958A";
  for (let c = 0; c <= 6; c++) ctx.fillRect(fx + (fw / 6) * c - w * 0.004, top, w * 0.008, base - top);
  // crane
  ctx.strokeStyle = "#E3A72F";
  ctx.lineWidth = Math.max(2, w * 0.006);
  const cx = fx + fw * 1.15;
  ctx.beginPath();
  ctx.moveTo(cx, base);
  ctx.lineTo(cx, h * 0.06);
  ctx.moveTo(cx - w * 0.35, h * 0.08);
  ctx.lineTo(cx + w * 0.12, h * 0.08);
  ctx.moveTo(cx - w * 0.2, h * 0.08);
  ctx.lineTo(cx - w * 0.2, h * 0.3);
  ctx.stroke();
  // ground
  const g = ctx.createLinearGradient(0, base, 0, h);
  g.addColorStop(0, "#A08B6E");
  g.addColorStop(1, "#7C6A52");
  ctx.fillStyle = g;
  ctx.fillRect(0, base, w, h - base);
  // boundary wall
  ctx.fillStyle = "#C9C2B5";
  ctx.fillRect(0, base - h * 0.06, w, h * 0.075);
  ctx.fillStyle = "#AFA799";
  for (let x = -pan * w; x < w; x += w * 0.12) ctx.fillRect(x, base - h * 0.07, w * 0.02, h * 0.09);
  // texture
  for (let i = 0; i < 400; i++) {
    ctx.fillStyle = `rgba(60,45,30,${r() * 0.18})`;
    ctx.fillRect(r() * w, base + r() * (h - base), w * 0.006, h * 0.003);
  }
}

function blobOf(c: HTMLCanvasElement): Promise<string> {
  return new Promise((res) => c.toBlob((b) => res(URL.createObjectURL(b!)), "image/jpeg", 0.85));
}

async function demoPhoto(i: number, t: number, note: string, project: string, addr: string): Promise<Photo> {
  const w = 1200;
  const h = 1600;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  drawSite(ctx, w, h, 7 + i * 13, (i % 5) * 0.08);
  const lat = BASE.lat + Math.sin(i * 1.7) * 0.0004 + i * 0.00003;
  const lon = BASE.lon + Math.cos(i * 1.3) * 0.0005;
  const heading = (40 + i * 37) % 360;
  drawStamp(
    ctx,
    w,
    h,
    { address: addr, lat, lon, accuracy: 3 + (i % 4), alt: 201, heading, takenMs: t, tzMin: 330, note, project },
    settings,
    null,
  );
  const t2 = document.createElement("canvas");
  t2.width = 300;
  t2.height = 400;
  t2.getContext("2d")!.drawImage(c, 0, 0, 300, 400);
  return {
    id: `demo${i}`,
    takenMs: t,
    tzOffsetMin: 330,
    lat,
    lon,
    accuracy: 3 + (i % 4),
    alt: 201,
    heading,
    address: addr,
    note,
    file: await blobOf(c),
    thumb: await blobOf(t2),
    gallery: null,
    width: w,
    height: h,
  };
}

export async function installFakes(): Promise<void> {
  const params = new URLSearchParams(location.search);
  if (params.has("shots")) document.documentElement.classList.add("shots");

  // Camera: a canvas stream of the site, panning slowly.
  const cam = document.createElement("canvas");
  cam.width = 1080;
  cam.height = 1440;
  const cctx = cam.getContext("2d")!;
  let pan = 0.05;
  const tick = () => {
    pan = 0.05 + Math.sin(Date.now() / 9000) * 0.015;
    drawSite(cctx, cam.width, cam.height, 3, pan);
  };
  tick();
  setInterval(tick, 120);
  const fakeGetUserMedia = async () => cam.captureStream(15);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: fakeGetUserMedia },
  });

  // GPS: a fix near Sector 62, Noida, settling from ±12 m to ±4 m.
  useFakeLocation(
    (onFix, onHeading) => {
      let n = 0;
      const id = setInterval(() => {
        n++;
        onFix({
          lat: BASE.lat + (Math.random() - 0.5) * 0.00001,
          lon: BASE.lon + (Math.random() - 0.5) * 0.00001,
          accuracy: Math.max(4, 12 - n * 2),
          alt: 201,
          time: Date.now(),
          provider: "gps",
        });
        onHeading(47 + Math.sin(n / 3) * 1.5);
      }, 700);
      return () => clearInterval(id);
    },
    async () => "Plot 14, Sector 62, Noida, UP 201309",
  );

  if (params.has("demo")) {
    await loadFonts();
    const now = Date.UTC(2026, 11, 18, 15, 42); // 21:12 IST
    const notes = ["Boundary wall, north side", "", "Column C4 crack", "", "Gate 2 drainage", "", "", "Slab level 3"];
    const site: Photo[] = [];
    for (let i = 0; i < 8; i++)
      site.push(await demoPhoto(i, now - (7 - i) * 9 * 60000, notes[i], "Sector 62 site", "Plot 14, Sector 62, Noida, UP 201309"));
    const day = 86400000;
    const others: Project[] = [
      { id: "p2", name: "Greater Noida plot survey", createdMs: now - 8 * day, photos: [] },
      { id: "p3", name: "Office interior audit", createdMs: now - 17 * day, photos: [] },
      { id: "p4", name: "NH-24 culvert inspection", createdMs: now - 21 * day, photos: [] },
    ];
    const counts = [3, 2, 4];
    for (let k = 0; k < others.length; k++)
      for (let j = 0; j < counts[k]; j++)
        others[k].photos.push(
          await demoPhoto(20 + k * 5 + j, others[k].createdMs + j * 3600000, "", others[k].name, "Knowledge Park II, Greater Noida"),
        );
    seedDemo([{ id: "p1", name: "Sector 62 site", createdMs: now - 2 * day, photos: site }, ...others], "p1");
    if (params.has("note")) settings.note = "Boundary wall, north side";
  }
}
