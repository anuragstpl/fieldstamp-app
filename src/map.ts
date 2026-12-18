// Site map: where each photo was taken, which way it faced, and the order you walked,
// drawn to scale without any map tiles (works offline, nothing is sent anywhere).
import { distance, haversine } from "./format";
import type { Photo } from "./data";

export interface MapPoint {
  photo: Photo;
  x: number;
  y: number;
}

interface You {
  lat: number;
  lon: number;
  accuracy: number;
}

const NICE = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000];

export function drawMap(
  canvas: HTMLCanvasElement,
  photos: Photo[],
  you: You | null,
): { points: MapPoint[]; note: string } {
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#16181b";
  ctx.fillRect(0, 0, cw, ch);

  const geo = photos.filter((p) => p.lat !== null && p.lon !== null);
  let note = "";
  if (!geo.length) return { points: [], note };

  // Local flat projection around the photos' centre (fine for a site a few km across).
  const lat0 = geo.reduce((a, p) => a + p.lat!, 0) / geo.length;
  const lon0 = geo.reduce((a, p) => a + p.lon!, 0) / geo.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  const proj = (lat: number, lon: number) => ({ x: (lon - lon0) * kx, y: -(lat - lat0) * ky });

  const pts = geo.map((p) => ({ p, ...proj(p.lat!, p.lon!) }));
  let showYou = false;
  let youXY = { x: 0, y: 0 };
  if (you) {
    youXY = proj(you.lat, you.lon);
    const d = haversine(you.lat, you.lon, lat0, lon0);
    const spread = Math.max(...pts.map((q) => Math.hypot(q.x, q.y)), 30);
    if (d < Math.max(spread * 3, 300)) showYou = true;
    else note = `You are ${distance(d)} from these photos`;
  }
  const xs = pts.map((q) => q.x).concat(showYou ? [youXY.x] : []);
  const ys = pts.map((q) => q.y).concat(showYou ? [youXY.y] : []);
  let minX = Math.min(...xs);
  let maxX = Math.max(...xs);
  let minY = Math.min(...ys);
  let maxY = Math.max(...ys);
  const minSpan = 40; // metres
  if (maxX - minX < minSpan) {
    const c = (minX + maxX) / 2;
    minX = c - minSpan / 2;
    maxX = c + minSpan / 2;
  }
  if (maxY - minY < minSpan) {
    const c = (minY + maxY) / 2;
    minY = c - minSpan / 2;
    maxY = c + minSpan / 2;
  }
  const pad = 44;
  const scale = Math.min((cw - pad * 2) / (maxX - minX), (ch - pad * 2 - 40) / (maxY - minY));
  const ox = cw / 2 - ((minX + maxX) / 2) * scale;
  const oy = (ch - 40) / 2 + 20 - ((minY + maxY) / 2) * scale;
  const toScreen = (x: number, y: number) => ({ x: ox + x * scale, y: oy + y * scale });

  // Grid at a round distance.
  const targetPx = 70;
  const step = NICE.find((n) => n * scale >= targetPx) ?? NICE[NICE.length - 1];
  ctx.strokeStyle = "#22252a";
  ctx.lineWidth = 1;
  const gx0 = Math.floor((0 - ox) / scale / step) * step;
  for (let gx = gx0; ox + gx * scale < cw; gx += step) {
    const sx = Math.round(ox + gx * scale) + 0.5;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, ch);
    ctx.stroke();
  }
  const gy0 = Math.floor((0 - oy) / scale / step) * step;
  for (let gy = gy0; oy + gy * scale < ch; gy += step) {
    const sy = Math.round(oy + gy * scale) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(cw, sy);
    ctx.stroke();
  }

  // Walking order.
  const sorted = [...pts].sort((a, b) => a.p.takenMs - b.p.takenMs);
  ctx.strokeStyle = "rgba(255,210,63,0.35)";
  ctx.setLineDash([4, 5]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  sorted.forEach((q, i) => {
    const s = toScreen(q.x, q.y);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // You.
  if (showYou && you) {
    const s = toScreen(youXY.x, youXY.y);
    const r = Math.max(you.accuracy * scale, 10);
    ctx.fillStyle = "rgba(93,180,255,0.14)";
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.min(r, 200), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#5db4ff";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Photos: a cone for the direction faced, and the photo number.
  const out: MapPoint[] = [];
  const order = new Map(sorted.map((q, i) => [q.p.id, i + 1]));
  for (const q of pts) {
    const s = toScreen(q.x, q.y);
    if (q.p.heading !== null) {
      const a = ((q.p.heading - 90) * Math.PI) / 180;
      ctx.fillStyle = "rgba(255,210,63,0.22)";
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.arc(s.x, s.y, 30, a - 0.42, a + 0.42);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = "#FFD23F";
    ctx.beginPath();
    ctx.arc(s.x, s.y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1A1600";
    ctx.font = '600 11px "IBM Plex Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(order.get(q.p.id)), s.x, s.y + 0.5);
    out.push({ photo: q.p, x: s.x, y: s.y });
  }

  // North arrow.
  ctx.save();
  ctx.translate(cw - 30, 40);
  ctx.fillStyle = "#F2F3F5";
  ctx.beginPath();
  ctx.moveTo(0, -14);
  ctx.lineTo(7, 6);
  ctx.lineTo(0, 2);
  ctx.lineTo(-7, 6);
  ctx.closePath();
  ctx.fill();
  ctx.font = '600 11px "IBM Plex Sans", sans-serif';
  ctx.textAlign = "center";
  ctx.fillText("N", 0, 20);
  ctx.restore();

  // Scale bar.
  const barPx = step * scale;
  ctx.fillStyle = "#F2F3F5";
  ctx.fillRect(14, ch - 22, barPx, 3);
  ctx.fillRect(14, ch - 28, 2, 9);
  ctx.fillRect(14 + barPx - 2, ch - 28, 2, 9);
  ctx.font = '500 11px "IBM Plex Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(distance(step), 14, ch - 30);

  return { points: out, note };
}

export function hitTest(points: MapPoint[], x: number, y: number): Photo | null {
  let best: MapPoint | null = null;
  let bd = 26;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best?.photo ?? null;
}
