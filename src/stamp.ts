// Draws the stamp onto a canvas. The same code draws the live preview over the
// viewfinder and the stamp burned into the saved photo, so they always match.
import { altitude, coords, dateTime, facing, gmt, norm } from "./format";
import type { Settings } from "./settings";

export interface StampData {
  address: string;
  lat?: number;
  lon?: number;
  accuracy?: number;
  alt?: number;
  heading?: number;
  takenMs: number;
  tzMin: number;
  note: string;
  project: string;
}

const SANS = '"IBM Plex Sans", system-ui, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, monospace';

export async function loadFonts(): Promise<void> {
  try {
    await Promise.all([
      document.fonts.load(`600 40px ${SANS}`),
      document.fonts.load(`500 40px ${SANS}`),
      document.fonts.load(`500 40px ${MONO}`),
      document.fonts.load(`400 40px ${MONO}`),
    ]);
  } catch {
    /* fall back to system fonts */
  }
}

interface Line {
  text: string;
  font: string;
  size: number;
  color: string;
  gap: number; // space after the line, in px
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, font: string, width: number, maxLines: number): string[] {
  ctx.font = font;
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= width || !line) {
      line = test;
    } else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = ellipsize(ctx, kept[maxLines - 1] + " " + lines.slice(maxLines).join(" "), width);
    return kept;
  }
  return lines.map((l) => ellipsize(ctx, l, width));
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > width) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}

/** Joins parts with " · ", breaking onto new lines at the separators when too wide. */
function joinWrap(ctx: CanvasRenderingContext2D, parts: string[], font: string, width: number): string[] {
  ctx.font = font;
  const out: string[] = [];
  let line = "";
  for (const p of parts) {
    const test = line ? `${line} · ${p}` : p;
    if (ctx.measureText(test).width <= width || !line) line = test;
    else {
      out.push(line);
      line = p;
    }
  }
  if (line) out.push(line);
  return out.map((l) => ellipsize(ctx, l, width));
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Compass rose: the black notch at the top is where the camera faces; N turns with you. */
function drawCompass(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, heading?: number): void {
  ctx.save();
  ctx.fillStyle = "#E9EDE4";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.translate(cx, cy);
  const known = heading !== undefined && heading !== null && !Number.isNaN(heading);
  ctx.rotate(known ? (-norm(heading!) * Math.PI) / 180 : 0);
  // ticks
  ctx.strokeStyle = "#9AA096";
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const inner = i % 4 === 0 ? r * 0.7 : r * 0.8;
    ctx.lineWidth = Math.max(1, r * (i % 4 === 0 ? 0.06 : 0.035));
    ctx.beginPath();
    ctx.moveTo(Math.sin(a) * inner, -Math.cos(a) * inner);
    ctx.lineTo(Math.sin(a) * r * 0.9, -Math.cos(a) * r * 0.9);
    ctx.stroke();
  }
  // north needle (yellow) and south (grey)
  ctx.fillStyle = "#E0A800";
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.62);
  ctx.lineTo(r * 0.16, 0);
  ctx.lineTo(-r * 0.16, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#7C827A";
  ctx.beginPath();
  ctx.moveTo(0, r * 0.62);
  ctx.lineTo(r * 0.16, 0);
  ctx.lineTo(-r * 0.16, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#121316";
  ctx.font = `700 ${r * 0.34}px ${SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("N", 0, -r * 0.82 + r * 0.06);
  ctx.restore();
  // camera direction notch
  ctx.save();
  ctx.fillStyle = "#121316";
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 1.02);
  ctx.lineTo(cx + r * 0.16, cy - r * 0.74);
  ctx.lineTo(cx - r * 0.16, cy - r * 0.74);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.1, 0, Math.PI * 2);
  ctx.fill();
  if (!known) {
    ctx.fillStyle = "rgba(233,237,228,0.75)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#121316";
    ctx.font = `600 ${r * 0.5}px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("?", cx, cy);
  }
  ctx.restore();
}

function infoParts(d: StampData, s: Settings): { coordLine: string; timeParts: string[] } {
  let coordLine = "";
  if (s.fields.coords) {
    if (d.lat !== undefined && d.lon !== undefined) {
      coordLine = coords(d.lat, d.lon, s.coord);
      if (d.accuracy !== undefined && d.accuracy < 9000) coordLine += `  ±${Math.round(d.accuracy)} m`;
    } else {
      coordLine = "No GPS fix";
    }
  }
  const timeParts: string[] = [];
  if (s.fields.datetime) timeParts.push(`${dateTime(d.takenMs, d.tzMin)} ${gmt(d.tzMin)}`);
  if (s.fields.facing && d.heading !== undefined) timeParts.push(facing(d.heading));
  if (s.fields.altitude && d.alt !== undefined) timeParts.push(altitude(d.alt, s.units));
  return { coordLine, timeParts };
}

/** Draws the stamp for a photo of size w×h (canvas pixels). */
export function drawStamp(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  d: StampData,
  s: Settings,
  logo: HTMLImageElement | null,
): void {
  const u = Math.min(w, h) / 100;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const showLogo = s.fields.logo && logo && logo.naturalWidth > 0;
  const { coordLine, timeParts } = infoParts(d, s);

  if (s.style === "minimal") {
    const size = 2.5 * u;
    const font = `500 ${size}px ${MONO}`;
    const parts = [coordLine, ...timeParts];
    if (s.fields.note && d.note) parts.push(d.note);
    if (s.fields.address && d.address && !coordLine) parts.unshift(d.address);
    const barH = size * 2.2;
    ctx.fillStyle = "rgba(8,9,11,0.62)";
    ctx.fillRect(0, h - barH, w, barH);
    ctx.font = font;
    ctx.fillStyle = "#F2F3F5";
    const text = ellipsize(ctx, parts.filter(Boolean).join("  ·  "), w - 3 * u);
    ctx.fillText(text, 1.5 * u, h - barH / 2 + size * 0.36);
    ctx.restore();
    return;
  }

  if (s.style === "report") {
    const pad = 2.2 * u;
    const border = 0.9 * u;
    const colGap = 2.4 * u;
    const dial = s.fields.compass ? 10 * u : 0;
    const rightW = Math.min(w * 0.36, 36 * u);
    const leftW = w - pad * 2 - rightW - colGap;
    const L: Line[] = [];
    if (s.fields.project && d.project)
      L.push({ text: d.project.toUpperCase(), font: `600 ${2.3 * u}px ${SANS}`, size: 2.3 * u, color: "#FFD23F", gap: 0.9 * u });
    if (s.fields.address && d.address)
      for (const t of wrapText(ctx, d.address, `600 ${3.1 * u}px ${SANS}`, leftW, 2))
        L.push({ text: t, font: `600 ${3.1 * u}px ${SANS}`, size: 3.1 * u, color: "#FFFFFF", gap: 0.6 * u });
    if (coordLine) L.push({ text: ellipsize(ctx, coordLine, leftW), font: `500 ${2.4 * u}px ${MONO}`, size: 2.4 * u, color: "#D5D8DD", gap: 0.5 * u });
    const R: Line[] = [];
    if (s.fields.datetime) {
      const [date, time] = dateTime(d.takenMs, d.tzMin).split(" · ");
      R.push({ text: date, font: `600 ${3.3 * u}px ${SANS}`, size: 3.3 * u, color: "#FFFFFF", gap: 0.6 * u });
      R.push({ text: `${time}  ${gmt(d.tzMin)}`, font: `500 ${2.3 * u}px ${MONO}`, size: 2.3 * u, color: "#D5D8DD", gap: 0.5 * u });
    }
    const rest = timeParts.slice(s.fields.datetime ? 1 : 0);
    for (const t of rest) R.push({ text: t, font: `500 ${2.2 * u}px ${MONO}`, size: 2.2 * u, color: "#A3A8B1", gap: 0.4 * u });
    const noteLines =
      s.fields.note && d.note ? wrapText(ctx, `Note: ${d.note}`, `500 ${2.6 * u}px ${SANS}`, w - pad * 2, 2) : [];

    const hOf = (ls: Line[]) => ls.reduce((a, l) => a + l.size * 1.12 + l.gap, 0);
    const topH = Math.max(hOf(L), hOf(R) , dial ? dial + 0.5 * u : 0, showLogo ? 9 * u : 0);
    const noteH = noteLines.length ? noteLines.length * 2.6 * u * 1.25 + 1.2 * u : 0;
    const panelH = pad * 1.6 + topH + noteH;
    const y0 = h - panelH;
    ctx.fillStyle = "rgba(11,12,14,0.9)";
    ctx.fillRect(0, y0, w, panelH);
    ctx.fillStyle = "#FFD23F";
    ctx.fillRect(0, y0, w, border);
    let y = y0 + pad * 0.8 + border;
    for (const l of L) {
      ctx.font = l.font;
      ctx.fillStyle = l.color;
      y += l.size;
      ctx.fillText(l.text, pad, y);
      y += l.size * 0.12 + l.gap;
    }
    const rx = w - pad - rightW;
    let ry = y0 + pad * 0.8 + border;
    const textRightW = rightW - (dial ? dial + 1.4 * u : 0);
    for (const l of R) {
      ctx.font = l.font;
      ctx.fillStyle = l.color;
      ry += l.size;
      ctx.fillText(ellipsize(ctx, l.text, textRightW), rx, ry);
      ry += l.size * 0.12 + l.gap;
    }
    if (dial) drawCompass(ctx, w - pad - dial / 2, y0 + pad * 0.8 + border + dial / 2, dial / 2, d.heading);
    if (showLogo) {
      const lh = 8 * u;
      const lw = Math.min((logo!.naturalWidth / logo!.naturalHeight) * lh, 20 * u);
      ctx.drawImage(logo!, w - pad - lw - (dial ? dial + 1.4 * u : 0), y0 + pad * 0.8 + border + topH - lh, lw, lh);
    }
    let ny = y0 + pad * 0.8 + border + topH + 1.2 * u;
    for (const t of noteLines) {
      ctx.font = `500 ${2.6 * u}px ${SANS}`;
      ctx.fillStyle = "#FFD23F";
      ny += 2.6 * u;
      ctx.fillText(t, pad, ny);
      ny += 2.6 * u * 0.25;
    }
    ctx.restore();
    return;
  }

  // Survey (default): rounded dark card with the compass on the left.
  const m = 2.2 * u;
  const p = 1.8 * u;
  const dial = s.fields.compass ? 12 * u : 0;
  const logoH = showLogo ? 9 * u : 0;
  const logoW = showLogo ? Math.min((logo!.naturalWidth / logo!.naturalHeight) * logoH, 22 * u) : 0;
  const x0 = m + p + (dial ? dial + 1.8 * u : 0);
  const textW = w - m - p - x0 - (logoW ? logoW + 1.6 * u : 0);
  const lines: Line[] = [];
  if (s.fields.project && d.project)
    lines.push({ text: ellipsize(ctx, d.project.toUpperCase(), textW), font: `600 ${2.1 * u}px ${SANS}`, size: 2.1 * u, color: "#FFD23F", gap: 0.7 * u });
  if (s.fields.address && d.address)
    for (const t of wrapText(ctx, d.address, `600 ${2.9 * u}px ${SANS}`, textW, 2))
      lines.push({ text: t, font: `600 ${2.9 * u}px ${SANS}`, size: 2.9 * u, color: "#FFFFFF", gap: 0.5 * u });
  if (coordLine) {
    ctx.font = `500 ${2.45 * u}px ${MONO}`;
    lines.push({ text: ellipsize(ctx, coordLine, textW), font: `500 ${2.45 * u}px ${MONO}`, size: 2.45 * u, color: "#D5D8DD", gap: 0.45 * u });
  }
  for (const t of joinWrap(ctx, timeParts, `500 ${2.3 * u}px ${MONO}`, textW))
    lines.push({ text: t, font: `500 ${2.3 * u}px ${MONO}`, size: 2.3 * u, color: "#D5D8DD", gap: 0.45 * u });
  if (s.fields.note && d.note)
    for (const t of wrapText(ctx, `Note: ${d.note}`, `500 ${2.5 * u}px ${SANS}`, textW, 2))
      lines.push({ text: t, font: `500 ${2.5 * u}px ${SANS}`, size: 2.5 * u, color: "#FFD23F", gap: 0.4 * u });
  if (!lines.length && !dial && !logoW) {
    ctx.restore();
    return;
  }
  const textH = lines.reduce((a, l) => a + l.size * 1.12 + l.gap, 0) - (lines.length ? lines[lines.length - 1].gap : 0);
  const innerH = Math.max(textH, dial, logoH);
  const panelH = innerH + p * 2;
  const y0 = h - m - panelH;
  ctx.fillStyle = "rgba(10,11,13,0.86)";
  roundRect(ctx, m, y0, w - 2 * m, panelH, 1.5 * u);
  ctx.fill();
  if (dial) drawCompass(ctx, m + p + dial / 2, y0 + p + dial / 2, dial / 2, d.heading);
  let y = y0 + p + (innerH - textH) / 2;
  for (const l of lines) {
    ctx.font = l.font;
    ctx.fillStyle = l.color;
    y += l.size;
    ctx.fillText(l.text, x0, y);
    y += l.size * 0.12 + l.gap;
  }
  if (logoW) ctx.drawImage(logo!, w - m - p - logoW, y0 + p + (innerH - logoH) / 2, logoW, logoH);
  ctx.restore();
}
