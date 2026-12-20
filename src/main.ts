import { api, fileUrl, type Photo, type Project, type Snapshot, type Summary } from "./data";
import { Camera, scaled, toJpeg, type CameraError } from "./camera";
import { coords, dateTime, distance, facing, gmt, haversine, shortTime, shortDate, tzNow, altitude } from "./format";
import { loc, maybeGeocode, onLocation, setAddressOverride, stampAddress, startLocation, stopLocation } from "./location";
import { drawMap, hitTest, type MapPoint } from "./map";
import { askPermissions, inApp, kit, onMobile, permissions, setupChrome } from "./native";
import { FIELDS, saveSettings, settings, type FieldKey, type StampStyle } from "./settings";
import { drawStamp, loadFonts, type StampData } from "./stamp";
import { $, askText, closeSheet, confirmSheet, h, openSheet, sheetOpen, toast, whenSheetCloses } from "./ui";
import { askIfDue, noteGoodMoment } from "./review";

// ---- State ------------------------------------------------------------------------

let snap: Snapshot = { current: null, projects: [], dataDir: "" };
let project: Project | null = null; // the current project with its photos
let tab: "camera" | "projects" | "map" = "camera";
const camera = new Camera($("video") as HTMLVideoElement);
let logo: HTMLImageElement | null = null;
let busy = false;
let cameraState: "off" | "starting" | "on" | CameraError = "off";

const current = (): Summary | undefined => snap.projects.find((p) => p.id === snap.current) ?? snap.projects[0];

async function refresh(s?: Snapshot): Promise<void> {
  snap = s ?? (await api.snapshot());
  const cur = current();
  project = cur ? await api.project(cur.id).catch(() => null) : null;
  renderChip();
  renderLastThumb();
  if (tab === "projects") renderProjects();
  if (tab === "map") renderMap();
}

// ---- Camera screen ------------------------------------------------------------------

function renderChip(): void {
  $("project-chip-name").textContent = current()?.name ?? "Project";
  $("save-path").textContent = `DCIM › FieldStamp › ${current()?.folder ?? ""}`;
}

function renderLastThumb(): void {
  const img = $("last-thumb-img") as HTMLImageElement;
  const last = project?.photos[project.photos.length - 1];
  if (last) {
    img.src = fileUrl(last.thumb);
    img.hidden = false;
  } else {
    img.hidden = true;
    img.removeAttribute("src");
  }
}

function renderNote(): void {
  const chip = $("note-chip");
  chip.classList.toggle("has-note", !!settings.note);
  $("note-chip-text").textContent = settings.note ? `Note: ${settings.note}` : "Add a note";
}

function liveData(): StampData {
  const f = loc.fix;
  return {
    address: stampAddress(),
    lat: f?.lat,
    lon: f?.lon,
    accuracy: f?.accuracy,
    alt: f?.alt,
    heading: loc.heading,
    takenMs: Date.now(),
    tzMin: tzNow(),
    note: settings.note,
    project: current()?.name ?? "",
  };
}

function renderGps(): void {
  const pill = $("gps-pill");
  const text = $("gps-text");
  pill.classList.remove("good", "weak", "off", "searching");
  const f = loc.fix;
  if (!loc.running) {
    pill.classList.add("off");
    text.textContent = "Location off";
  } else if (!loc.gpsOn && !f) {
    pill.classList.add("off");
    text.textContent = "GPS off";
  } else if (!f) {
    pill.classList.add("searching");
    text.textContent = "Finding GPS";
  } else {
    const age = Date.now() - f.time;
    text.textContent = `±${Math.round(f.accuracy)} m`;
    pill.classList.add(age < 30000 && f.accuracy <= 15 ? "good" : age < 120000 ? "weak" : "searching");
  }
}

/** Where the video picture sits inside the viewfinder (object-fit: contain). */
function videoRect(): { x: number; y: number; w: number; h: number } | null {
  const v = camera.video;
  const vf = $("viewfinder");
  if (!v.videoWidth) return null;
  const cw = vf.clientWidth;
  const ch = vf.clientHeight;
  const k = Math.min(cw / v.videoWidth, ch / v.videoHeight);
  const w = v.videoWidth * k;
  const hh = v.videoHeight * k;
  return { x: (cw - w) / 2, y: (ch - hh) / 2, w, h: hh };
}

let previewQueued = false;
function drawPreview(): void {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => {
    previewQueued = false;
    const c = $("stamp-preview") as HTMLCanvasElement;
    const r = videoRect();
    if (!r || tab !== "camera") {
      c.width = 0;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    c.style.left = `${r.x}px`;
    c.style.top = `${r.y}px`;
    c.style.width = `${r.w}px`;
    c.style.height = `${r.h}px`;
    c.width = Math.round(r.w * dpr);
    c.height = Math.round(r.h * dpr);
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    drawStamp(ctx, c.width, c.height, liveData(), settings, logo);
  });
}

function showCamMessage(text: string, button: string, action: () => void): void {
  $("cam-message").hidden = false;
  $("cam-message-text").textContent = text;
  const b = $("cam-message-btn");
  b.textContent = button;
  b.onclick = action;
}

async function startCamera(): Promise<void> {
  if (cameraState === "starting" || camera.running) return;
  cameraState = "starting";
  const perms = await permissions().catch(() => null);
  if (perms && perms.camera !== "granted") {
    const asked = await askPermissions(["camera", "location"]).catch(() => null);
    if (asked?.camera !== "granted") {
      cameraState = "denied";
      showCamMessage(
        "FieldStamp needs the camera to take photos. Nothing leaves your phone.",
        perms.camera === "denied" || asked?.camera === "denied" ? "Open settings" : "Allow camera",
        () => {
          if (asked?.camera === "denied") void kit("open_settings", { which: "app" });
          else void startCamera();
        },
      );
      return;
    }
  }
  try {
    await camera.start(settings.facingFront);
    cameraState = "on";
    $("cam-message").hidden = true;
    $("btn-torch").hidden = !camera.torchSupported();
    $("btn-torch").setAttribute("aria-pressed", "false");
    drawPreview();
  } catch (e) {
    cameraState = e as CameraError;
    const msg: Record<string, string> = {
      denied: "Camera access is off for FieldStamp. Turn it on in the app's settings.",
      missing: "No camera was found on this device.",
      busy: "Another app is using the camera. Close it and try again.",
      failed: "The camera could not start.",
    };
    showCamMessage(msg[String(e)] ?? msg.failed, e === "denied" ? "Open settings" : "Try again", () => {
      if (e === "denied") void kit("open_settings", { which: "app" });
      else void startCamera();
    });
  }
}

async function startGps(): Promise<void> {
  const r = await startLocation();
  if (r === "permission") {
    const asked = await askPermissions(["location"]).catch(() => null);
    if (asked?.location === "granted") await startLocation();
  }
  renderGps();
  drawPreview();
}

function stopCamera(): void {
  camera.stop();
  cameraState = "off";
  void stopLocation();
}

async function shoot(): Promise<void> {
  if (busy || !camera.running) return;
  const cur = current();
  if (!cur) return;
  busy = true;
  $("shutter").classList.add("busy");
  const fl = $("flash");
  fl.classList.remove("on");
  void fl.offsetWidth;
  fl.classList.add("on");
  const data = liveData();
  try {
    const canvas = await camera.shoot();
    const raw = settings.keepRaw ? await toJpeg(canvas, 0.92) : undefined;
    drawStamp(canvas.getContext("2d")!, canvas.width, canvas.height, data, settings, logo);
    const [full, medium, thumb] = await Promise.all([
      toJpeg(canvas, 0.92),
      toJpeg(scaled(canvas, 1600), 0.85),
      toJpeg(scaled(canvas, 360), 0.8),
    ]);
    const { snapshot, gallery } = await api.saveShot(
      cur,
      {
        takenMs: data.takenMs,
        tzOffsetMin: data.tzMin,
        lat: data.lat,
        lon: data.lon,
        alt: data.alt,
        heading: data.heading,
        accuracy: data.accuracy,
        address: settings.fields.address ? data.address : "",
        note: data.note,
      },
      { full, medium, thumb, raw },
    );
    await refresh(snapshot);
    noteGoodMoment();
    if (data.lat === undefined) toast("Saved without a GPS position: no fix yet");
    else toast(gallery ? `Saved to DCIM › FieldStamp › ${cur.folder}` : "Saved");
  } catch (e) {
    console.error(e);
    toast(`Not saved: ${e instanceof Error ? e.message : String(e)}`, 4000);
  } finally {
    busy = false;
    $("shutter").classList.remove("busy");
  }
}

// Spirit level from gravity: helps keep survey photos straight.
window.addEventListener("devicemotion", (e) => {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x === null || g.y === null || tab !== "camera") return;
  const roll = (Math.atan2(g.x!, g.y!) * 180) / Math.PI;
  const tilt = platform() === "ios" ? -roll : roll;
  const lv = $("level");
  const shown = Math.max(-30, Math.min(30, tilt > 90 ? tilt - 180 : tilt < -90 ? tilt + 180 : tilt));
  lv.style.transform = `rotate(${-shown}deg)`;
  lv.classList.toggle("flat", Math.abs(shown) < 1);
});
function platform() {
  return /iPhone|iPad/.test(navigator.userAgent) ? "ios" : "other";
}

// ---- Project picker -------------------------------------------------------------------

function projectPicker(): void {
  const list = h("div", { class: "opt-list" });
  for (const p of snap.projects) {
    list.append(
      h(
        "button",
        {
          class: "opt" + (p.id === snap.current ? " on" : ""),
          onclick: async () => {
            closeSheet();
            await refresh(await api.select(p.id));
            drawPreview();
          },
        },
        h(
          "span",
          { class: "txt" },
          h("b", { text: p.name }),
          h("span", { text: `${p.count} photo${p.count === 1 ? "" : "s"}` }),
        ),
        p.id === snap.current
          ? h("span", {
              html: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFD23F" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
            })
          : null,
      ),
    );
  }
  openSheet(
    h("h2", { text: "Save photos to" }),
    h("p", { text: "Each project gets its own folder in your gallery and its own report." }),
    list,
    h("button", { class: "btn-yellow", text: "New project", onclick: () => void newProject() }),
  );
}

async function newProject(): Promise<void> {
  closeSheet();
  const name = await askText({
    title: "New project",
    text: "Photos go to DCIM › FieldStamp › <name>.",
    value: "",
    placeholder: "e.g. Sector 62 site",
    ok: "Create",
    validate: async (v) => {
      try {
        await refresh(await api.create(v));
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
  });
  if (name) {
    toast(`New photos go to ${current()?.name}`);
    drawPreview();
  }
}

// ---- GPS sheet ------------------------------------------------------------------------------

function gpsSheet(): void {
  const f = loc.fix;
  const rows: (Node | string)[] = [h("h2", { text: "Location" })];
  if (!loc.running) {
    rows.push(h("p", { text: "Location is off for FieldStamp, so photos are saved without a position." }));
    rows.push(
      h("button", {
        class: "btn-yellow",
        text: "Allow location",
        onclick: async () => {
          closeSheet();
          const p = await askPermissions(["location"]).catch(() => null);
          if (p?.location === "granted") await startGps();
          else void kit("open_settings", { which: "app" });
        },
      }),
    );
  } else if (!f) {
    rows.push(
      h("p", {
        text: loc.gpsOn
          ? "Looking for satellites. Outdoors with a clear view of the sky, this usually takes under a minute."
          : "The phone's location is switched off.",
      }),
    );
    if (!loc.gpsOn)
      rows.push(
        h("button", {
          class: "btn-yellow",
          text: "Turn on location",
          onclick: () => {
            closeSheet();
            void kit("open_settings", { which: "location" });
          },
        }),
      );
  } else {
    const age = Math.round((Date.now() - f.time) / 1000);
    rows.push(
      h(
        "div",
        { class: "details" },
        h("span", { class: "mono", text: coords(f.lat, f.lon, settings.coord) }),
        h("span", {
          text: `Accurate to ±${Math.round(f.accuracy)} m · ${age < 5 ? "just now" : `${age} s ago`}${f.alt !== undefined ? ` · ${altitude(f.alt, settings.units)}` : ""}`,
        }),
        loc.heading !== undefined ? h("span", { text: facing(loc.heading) }) : "",
      ),
    );
    const addr = stampAddress();
    rows.push(h("h2", { class: "label", text: "ADDRESS ON THE STAMP" }));
    rows.push(
      h("p", {
        text:
          addr ||
          (loc.addressState === "offline"
            ? "No address: the address lookup needs a connection. Coordinates are still stamped."
            : "Looking up the address…"),
      }),
    );
    if (settings.addressOverride) rows.push(h("p", { text: "You typed this address. It is used within 100 m of here." }));
    rows.push(
      h(
        "div",
        { class: "row" },
        h("button", {
          class: "btn-outline",
          text: "Look up again",
          onclick: () => {
            setAddressOverride(null);
            void maybeGeocode(true);
            closeSheet();
            toast("Looking up the address");
          },
        }),
        h("button", { class: "btn-yellow", text: "Edit address", onclick: () => void editAddress() }),
      ),
    );
  }
  openSheet(...(rows as Node[]));
}

async function editAddress(): Promise<void> {
  closeSheet();
  const text = await askText({
    title: "Address on the stamp",
    text: "Correct the address for photos taken around here (within 100 m).",
    value: stampAddress(),
    ok: "Use this address",
    multiline: true,
    extra: settings.addressOverride
      ? { label: "Use found address", action: () => setAddressOverride(null) }
      : undefined,
  });
  if (text !== null) {
    if (!loc.fix) toast("No GPS fix yet: this address is used until you move away");
    setAddressOverride(text || null);
  }
}

async function editNote(): Promise<void> {
  const text = await askText({
    title: "Note on the stamp",
    text: "Printed on each photo you take until you change or clear it.",
    value: settings.note,
    placeholder: "e.g. Boundary wall, north side",
    ok: "Save note",
    multiline: true,
    extra: settings.note
      ? {
          label: "Clear",
          action: () => {
            settings.note = "";
            saveSettings();
            renderNote();
            drawPreview();
          },
        }
      : undefined,
  });
  if (text !== null) {
    settings.note = text;
    saveSettings();
    renderNote();
    drawPreview();
  }
}

// ---- Projects screen --------------------------------------------------------------------

const ICON_FOLDER =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#C9CDD3" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const ICON_CHEVRON =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#6B717A" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

function metaLine(p: Summary): string {
  const n = `${p.count} photo${p.count === 1 ? "" : "s"}`;
  if (!p.lastMs) return `${n} · new`;
  const today = shortDate(Date.now(), tzNow()) === shortDate(p.lastMs, p.lastTz);
  return `${n} · last shot ${today ? shortTime(p.lastMs, p.lastTz) : shortDate(p.lastMs, p.lastTz)}`;
}

function renderProjects(): void {
  const cur = current();
  const card = $("current-card");
  card.replaceChildren();
  if (cur && project) {
    const thumbs = h("div", { class: "thumbs" });
    const photos = [...project.photos].reverse();
    if (!photos.length) {
      thumbs.append(h("div", { class: "thumbs-empty", text: "No photos yet. Photos you take now are saved here and in your gallery." }));
    }
    photos.slice(0, 6).forEach((p, i) => {
      const more = i === 5 && photos.length > 6;
      thumbs.append(
        h(
          "button",
          {
            "aria-label": more ? `All ${photos.length} photos` : "Open photo",
            onclick: () => (more ? allPhotos() : openViewer(p.id)),
          },
          h("img", { src: fileUrl(p.thumb), alt: "", loading: "lazy" }),
          more ? h("span", { class: "more", text: `+${photos.length - 5}` }) : null,
        ),
      );
    });
    card.append(
      h(
        "div",
        { class: "card-head" },
        h("div", {}, h("div", { class: "card-title", text: cur.name }), h("div", { class: "card-meta", text: metaLine(cur) })),
        cur.count && onMobile
          ? h("div", {
              class: "badge",
              html: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7ED6A0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>In gallery',
            })
          : null,
      ),
      thumbs,
      h(
        "div",
        { class: "card-actions" },
        h("button", {
          class: "btn-yellow",
          html: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1A1600" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>PDF report',
          onclick: () => void report(),
        }),
        h("button", {
          class: "btn-outline",
          html: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#F2F3F5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>Share all',
          onclick: () => void shareAll(),
        }),
      ),
      h(
        "div",
        { class: "card-links" },
        h("button", { class: "link-btn", text: "Rename", onclick: () => void renameProject() }),
        h("button", { class: "link-btn quiet", text: "Delete project", onclick: () => void deleteProject() }),
      ),
    );
  }

  const q = ($("search") as HTMLInputElement).value.trim().toLowerCase();
  const others = snap.projects.filter((p) => p.id !== cur?.id && (!q || p.name.toLowerCase().includes(q)));
  const list = $("others");
  list.replaceChildren();
  $("others-label").hidden = snap.projects.length < 2;
  for (const p of others) {
    list.append(
      h(
        "button",
        {
          class: "list-row",
          onclick: async () => {
            await refresh(await api.select(p.id));
            $("app").querySelector(".scroll")?.scrollTo({ top: 0, behavior: "smooth" });
            toast(`New photos go to ${p.name}`);
          },
        },
        h("span", { class: "ico", html: p.thumbs[0] ? "" : ICON_FOLDER }, p.thumbs[0] ? h("img", { src: fileUrl(p.thumbs[0]), alt: "" }) : null),
        h("span", { class: "txt" }, h("b", { text: p.name }), h("span", { text: metaLine(p) })),
        h("span", { html: ICON_CHEVRON }),
      ),
    );
  }
  if (q && !others.length) list.append(h("div", { class: "list-empty", text: "No other projects match." }));
}

function allPhotos(): void {
  if (!project) return;
  const grid = h("div", { class: "thumbs", style: "overflow-y:auto" });
  for (const p of [...project.photos].reverse()) {
    grid.append(
      h(
        "button",
        {
          "aria-label": "Open photo",
          onclick: () => {
            closeSheet();
            openViewer(p.id);
          },
        },
        h("img", { src: fileUrl(p.thumb), alt: "", loading: "lazy" }),
      ),
    );
  }
  openSheet(h("h2", { text: `${project.name} · ${project.photos.length} photos` }), grid);
}

async function report(): Promise<void> {
  if (!project?.photos.length) return toast("Take some photos first");
  try {
    toast("Making the report…");
    await api.shareReport(project, settings.coord === "dms");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 3500);
  }
}

async function shareAll(): Promise<void> {
  if (!project?.photos.length) return toast("Take some photos first");
  try {
    await api.sharePhotos(project, []);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 3500);
  }
}

async function renameProject(): Promise<void> {
  const cur = current();
  if (!cur) return;
  await askText({
    title: "Rename project",
    text: "New photos will go to a folder with the new name; photos already saved keep theirs.",
    value: cur.name,
    ok: "Rename",
    validate: async (v) => {
      try {
        await refresh(await api.rename(cur.id, v));
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
  });
}

async function deleteProject(): Promise<void> {
  const cur = current();
  if (!cur) return;
  const ok = await confirmSheet(
    `Delete “${cur.name}”?`,
    cur.count
      ? `The project and its report go. The ${cur.count} photo${cur.count === 1 ? "" : "s"} already in your gallery stay there.`
      : "This project has no photos.",
    "Delete",
    true,
  );
  if (!ok) return;
  let s = await api.remove(cur.id);
  if (!s.projects.length) s = await api.init();
  await refresh(s);
}

// ---- Map screen ---------------------------------------------------------------------------

let mapPoints: MapPoint[] = [];
function renderMap(): void {
  const cur = current();
  const photos = project?.photos ?? [];
  const geo = photos.filter((p) => p.lat !== null);
  $("map-sub").textContent = cur ? `${cur.name} · ${geo.length} placed` : "";
  const empty = $("map-empty");
  const { points, note } = drawMap($("map") as HTMLCanvasElement, photos, loc.fix);
  mapPoints = points;
  if (!geo.length) {
    empty.hidden = false;
    empty.textContent = photos.length
      ? "These photos have no GPS position, so they can't be placed."
      : "Photos you take in this project appear here, placed where you took them and pointing the way you faced.";
  } else if (note) {
    empty.hidden = false;
    empty.style.alignItems = "flex-end";
    empty.textContent = note;
  } else {
    empty.hidden = true;
  }
}

$("map").addEventListener("click", (e) => {
  const r = (e.target as HTMLElement).getBoundingClientRect();
  const p = hitTest(mapPoints, e.clientX - r.left, e.clientY - r.top);
  if (p) openViewer(p.id);
});

// ---- Viewer -------------------------------------------------------------------------------------

let viewing: string | null = null;

function openViewer(id: string): void {
  if (!project) return;
  viewing = id;
  renderViewer();
  showOverlay("viewer");
}

function renderViewer(): void {
  const i = project?.photos.findIndex((p) => p.id === viewing) ?? -1;
  if (!project || i < 0) return closeOverlay();
  const p = project.photos[i];
  $("viewer-title").textContent = `Photo ${i + 1} of ${project.photos.length}`;
  ($("viewer-img") as HTMLImageElement).src = fileUrl(p.file);
  const d = $("viewer-details");
  const extra = [
    p.accuracy !== null ? `±${Math.round(p.accuracy)} m` : "",
    p.heading !== null ? facing(p.heading) : "",
    p.alt !== null ? altitude(p.alt, settings.units) : "",
  ].filter(Boolean);
  d.replaceChildren(
    h("b", { text: p.address || (p.lat !== null ? "No address" : "No GPS position") }),
    p.lat !== null ? h("span", { class: "mono", text: coords(p.lat, p.lon!, settings.coord) }) : "",
    h("span", { text: `${dateTime(p.takenMs, p.tzOffsetMin)} ${gmt(p.tzOffsetMin)}` }),
    extra.length ? h("span", { text: extra.join(" · ") }) : "",
    p.note ? h("span", { class: "note", text: `Note: ${p.note}` }) : "",
    nearest(p),
  );
  $("viewer-maps").toggleAttribute("disabled", p.lat === null);
}

function nearest(p: Photo): HTMLElement | string {
  if (!loc.fix || p.lat === null) return "";
  const d = haversine(loc.fix.lat, loc.fix.lon, p.lat, p.lon!);
  return h("span", { text: `${distance(d)} from you` });
}

function stepViewer(dir: number): void {
  if (!project || !viewing) return;
  const i = project.photos.findIndex((p) => p.id === viewing);
  const j = i + dir;
  if (j >= 0 && j < project.photos.length) {
    viewing = project.photos[j].id;
    renderViewer();
  }
}

let touchX = 0;
$("screen-viewer").addEventListener("touchstart", (e) => (touchX = (e as TouchEvent).touches[0].clientX), { passive: true });
$("screen-viewer").addEventListener("touchend", (e) => {
  const dx = (e as TouchEvent).changedTouches[0].clientX - touchX;
  if (Math.abs(dx) > 60) stepViewer(dx < 0 ? 1 : -1);
});

$("viewer-back").addEventListener("click", () => closeOverlay());
$("viewer-share").addEventListener("click", async () => {
  if (!project || !viewing) return;
  try {
    await api.sharePhotos(project, [viewing]);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 3500);
  }
});
$("viewer-maps").addEventListener("click", () => {
  const p = project?.photos.find((x) => x.id === viewing);
  if (p?.lat == null) return;
  if (onMobile) void kit("open_maps", { lat: p.lat, lon: p.lon, label: p.note || p.address || "Photo" });
  else window.open(`https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}`, "_blank");
});
$("viewer-note").addEventListener("click", async () => {
  const p = project?.photos.find((x) => x.id === viewing);
  if (!p || !project) return;
  const text = await askText({
    title: "Note",
    text: "Shown in the app and the PDF report. The stamp on the photo stays as it was taken.",
    value: p.note,
    ok: "Save",
    multiline: true,
  });
  if (text === null) return;
  project = await api.note(project.id, p.id, text);
  renderViewer();
});
$("viewer-more").addEventListener("click", async () => {
  if (!project || !viewing) return;
  const ok = await confirmSheet(
    "Remove from project?",
    "The photo leaves this project and its report. The copy in your gallery stays.",
    "Remove",
    true,
  );
  if (!ok) return;
  await refresh(await api.deletePhoto(project.id, viewing));
  if (!project?.photos.length) closeOverlay();
  else {
    viewing = project.photos[project.photos.length - 1].id;
    renderViewer();
  }
});

// ---- Stamp layout ------------------------------------------------------------------------------

const STYLES: { key: StampStyle; label: string; pv: string }[] = [
  { key: "survey", label: "Survey", pv: '<span class="pv"><span class="pv-survey"><i></i><i></i></span></span>' },
  { key: "minimal", label: "Minimal", pv: '<span class="pv"><span class="pv-minimal"></span></span>' },
  { key: "report", label: "Report", pv: '<span class="pv"><span class="pv-report"></span></span>' },
];

function sampleData(): StampData {
  const d = liveData();
  return {
    ...d,
    address: d.address || "Plot 14, Sector 62, Noida, UP 201309",
    lat: d.lat ?? 28.6271,
    lon: d.lon ?? 77.3653,
    accuracy: d.accuracy ?? 4,
    alt: d.alt ?? 201,
    heading: d.heading ?? 47,
    note: d.note || "Boundary wall, north side",
  };
}

function drawScene(ctx: CanvasRenderingContext2D, w: number, hh: number): void {
  ctx.fillStyle = "#2A2D32";
  ctx.fillRect(0, 0, w, hh);
  ctx.fillStyle = "#34383E";
  ctx.fillRect(0, hh * 0.75, w, hh * 0.25);
  ctx.fillStyle = "#3B4047";
  ctx.strokeStyle = "#4E545D";
  ctx.lineWidth = 2;
  ctx.fillRect(w * 0.06, hh * 0.3, w * 0.25, hh * 0.45);
  ctx.strokeRect(w * 0.06, hh * 0.3, w * 0.25, hh * 0.45);
  ctx.strokeStyle = "#5B626C";
  ctx.beginPath();
  const x1 = w * 0.42;
  const x2 = w * 0.61;
  ctx.moveTo(x1, hh * 0.75);
  ctx.lineTo(x1, hh * 0.2);
  ctx.lineTo(x2, hh * 0.2);
  ctx.lineTo(x2, hh * 0.75);
  for (const f of [0.385, 0.57]) {
    ctx.moveTo(x1, hh * f);
    ctx.lineTo(x2, hh * f);
  }
  ctx.moveTo((x1 + x2) / 2, hh * 0.2);
  ctx.lineTo((x1 + x2) / 2, hh * 0.75);
  ctx.moveTo(w * 0.81, hh * 0.75);
  ctx.lineTo(w * 0.81, hh * 0.1);
  ctx.moveTo(w * 0.67, hh * 0.1);
  ctx.lineTo(w * 0.92, hh * 0.1);
  ctx.stroke();
}

function renderLayout(): void {
  const c = $("layout-canvas") as HTMLCanvasElement;
  const dpr = window.devicePixelRatio || 1;
  // Preview at the proportions of a 4:3 photo's lower part, like the design.
  c.width = Math.round(c.clientWidth * dpr);
  c.height = Math.round(c.clientHeight * dpr);
  const ctx = c.getContext("2d")!;
  drawScene(ctx, c.width, c.height);
  // Draw as if the photo were wider than the box, so the stamp keeps photo proportions.
  const photoW = c.width;
  const photoH = Math.round(c.width * 0.75);
  ctx.save();
  ctx.translate(0, c.height - photoH);
  drawStamp(ctx, photoW, photoH, sampleData(), settings, logo);
  ctx.restore();

  const styles = $("styles");
  styles.replaceChildren(
    ...STYLES.map((s) =>
      h("button", {
        class: "style-card",
        role: "radio",
        "aria-checked": String(settings.style === s.key),
        html: `${s.pv}<span>${s.label}</span>`,
        onclick: () => {
          settings.style = s.key;
          saveSettings();
          renderLayout();
        },
      }),
    ),
  );
  const check =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFD23F" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const plus =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#A3A8B1" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  $("fields").replaceChildren(
    ...FIELDS.map((f) =>
      h("button", {
        class: "field-chip",
        "aria-pressed": String(settings.fields[f.key]),
        html: `${settings.fields[f.key] ? check : plus}${f.label}`,
        onclick: () => toggleField(f.key),
      }),
    ),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-coord]").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.coord === settings.coord)),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-units]").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.units === settings.units)),
  );
  ($("keep-raw") as HTMLInputElement).checked = settings.keepRaw;
  renderChip();
}

function toggleField(key: FieldKey): void {
  if (key === "logo" && !settings.fields.logo && !settings.logo) {
    ($("logo-input") as HTMLInputElement).click();
    return;
  }
  settings.fields[key] = !settings.fields[key];
  saveSettings();
  renderLayout();
}

$("logo-input").addEventListener("change", async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = "";
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    settings.logo = c.toDataURL("image/png");
    settings.fields.logo = true;
    saveSettings();
    await loadLogo();
    renderLayout();
  } catch {
    toast("That image could not be read");
  }
});

async function loadLogo(): Promise<void> {
  if (!settings.logo) {
    logo = null;
    return;
  }
  const img = new Image();
  img.src = settings.logo;
  await img.decode().catch(() => {});
  logo = img;
}

document.querySelectorAll<HTMLButtonElement>("[data-coord]").forEach((b) =>
  b.addEventListener("click", () => {
    settings.coord = b.dataset.coord as "decimal" | "dms";
    saveSettings();
    renderLayout();
  }),
);
document.querySelectorAll<HTMLButtonElement>("[data-units]").forEach((b) =>
  b.addEventListener("click", () => {
    settings.units = b.dataset.units as "m" | "ft";
    saveSettings();
    renderLayout();
  }),
);
$("keep-raw").addEventListener("change", (e) => {
  settings.keepRaw = (e.target as HTMLInputElement).checked;
  saveSettings();
});
$("save-change").addEventListener("click", () => projectPicker());
$("layout-back").addEventListener("click", () => closeOverlay());
$("layout-done").addEventListener("click", () => closeOverlay());

// ---- Overlays, tabs, back button ---------------------------------------------------------------

let overlay: "layout" | "viewer" | null = null;

function showOverlay(which: "layout" | "viewer"): void {
  if (overlay) $(`screen-${overlay}`).hidden = true;
  overlay = which;
  $(`screen-${which}`).hidden = false;
  history.pushState({ overlay: which }, "");
  if (which === "layout") requestAnimationFrame(renderLayout);
}

function closeOverlay(fromHistory = false): void {
  if (!overlay) return;
  $(`screen-${overlay}`).hidden = true;
  const was = overlay;
  overlay = null;
  if (was === "layout") drawPreview();
  if (!fromHistory && history.state?.overlay) history.back();
}

window.addEventListener("popstate", () => {
  if (sheetOpen()) {
    closeSheet();
    return;
  }
  if (overlay) closeOverlay(true);
  else if (tab !== "camera") setTab("camera");
});

function setTab(t: typeof tab): void {
  tab = t;
  document.querySelectorAll<HTMLButtonElement>("#tabs button").forEach((b) => {
    if (b.dataset.tab === t) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("screen-camera").hidden = t !== "camera";
  $("screen-projects").hidden = t !== "projects";
  $("screen-map").hidden = t !== "map";
  if (t === "projects") askIfDue(10);
  if (t === "camera") {
    void startCamera();
    void startGps();
    void kit("keep_awake", { on: true }).catch(() => {});
  } else {
    camera.stop();
    cameraState = "off";
    void kit("keep_awake", { on: false }).catch(() => {});
  }
  if (t === "projects") renderProjects();
  if (t === "map") {
    void startGps();
    requestAnimationFrame(renderMap);
  }
  if (t !== "camera" && t !== "map") void stopLocation();
}

document.querySelectorAll<HTMLButtonElement>("#tabs button").forEach((b) =>
  b.addEventListener("click", () => setTab(b.dataset.tab as typeof tab)),
);

// ---- Wiring ------------------------------------------------------------------------------------

$("shutter").addEventListener("click", () => void shoot());
$("btn-flip").addEventListener("click", async () => {
  settings.facingFront = !settings.facingFront;
  saveSettings();
  camera.stop();
  cameraState = "off";
  await startCamera();
});
$("btn-torch").addEventListener("click", async () => {
  const on = !camera.torch;
  if (await camera.setTorch(on)) $("btn-torch").setAttribute("aria-pressed", String(on));
});
$("btn-layout").addEventListener("click", () => showOverlay("layout"));
$("project-chip").addEventListener("click", () => projectPicker());
$("gps-pill").addEventListener("click", () => gpsSheet());
$("note-chip").addEventListener("click", () => void editNote());
$("stamp-preview").addEventListener("click", () => void editAddress());
$("viewfinder").addEventListener("click", (e) => {
  // Tapping the stamp area edits the address; the canvas itself ignores pointer events.
  const r = videoRect();
  if (!r) return;
  const box = $("viewfinder").getBoundingClientRect();
  const y = e.clientY - box.top;
  if (y > r.y + r.h * 0.72 && y < r.y + r.h) void editAddress();
});
$("last-thumb").addEventListener("click", () => {
  const last = project?.photos[project.photos.length - 1];
  if (last) openViewer(last.id);
  else setTab("projects");
});
$("btn-new").addEventListener("click", () => void newProject());
$("btn-search").addEventListener("click", () => {
  const row = $("search-row");
  row.hidden = !row.hidden;
  if (!row.hidden) ($("search") as HTMLInputElement).focus();
  else {
    ($("search") as HTMLInputElement).value = "";
    renderProjects();
  }
});
$("search").addEventListener("input", () => renderProjects());

onLocation(() => {
  renderGps();
  drawPreview();
  if (tab === "map") renderMap();
});
window.addEventListener("resize", () => {
  drawPreview();
  if (overlay === "layout") renderLayout();
  if (tab === "map") renderMap();
});
camera.video.addEventListener("resize", drawPreview);
setInterval(() => {
  if (tab === "camera") {
    renderGps();
    drawPreview();
  }
}, 15000);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopCamera();
  } else if (tab === "camera") {
    void startCamera();
    void startGps();
  } else if (tab === "map") void startGps();
});

whenSheetCloses(() => {});

async function main(): Promise<void> {
  if (!inApp) await import("./fake").then((m) => m.installFakes());
  await setupChrome("#0B0C0E");
  await loadFonts();
  await loadLogo();
  renderNote();
  await refresh(await api.init());
  const params = new URLSearchParams(location.search);
  const start = params.get("tab");
  if (start === "projects" || start === "map") setTab(start);
  else setTab("camera");
  if (params.get("overlay") === "layout") showOverlay("layout");
  if (params.get("overlay") === "viewer" && project?.photos.length) openViewer(project.photos[project.photos.length - 1].id);
}

void main();
