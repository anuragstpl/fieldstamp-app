// Projects and photos: Rust commands in the app, an in-memory stand-in in the browser.
import { call, callRaw, fileSrc, inApp, kit, onMobile, askPermissions, platform } from "./native";
import { fileName, newId, tzNow } from "./format";

export interface Summary {
  id: string;
  name: string;
  folder: string;
  count: number;
  createdMs: number;
  lastMs: number | null;
  lastTz: number;
  thumbs: string[];
}

export interface Snapshot {
  current: string | null;
  projects: Summary[];
  dataDir: string;
}

export interface Photo {
  id: string;
  takenMs: number;
  tzOffsetMin: number;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  alt: number | null;
  heading: number | null;
  address: string;
  note: string;
  file: string;
  thumb: string;
  gallery: string | null;
  width: number;
  height: number;
}

export interface Project {
  id: string;
  name: string;
  createdMs: number;
  photos: Photo[];
}

export interface ShotMeta {
  takenMs: number;
  tzOffsetMin: number;
  lat?: number;
  lon?: number;
  alt?: number;
  heading?: number;
  accuracy?: number;
  address: string;
  note: string;
}

export interface ShotFiles {
  full: Blob;
  medium: Blob;
  thumb: Blob;
  raw?: Blob;
}

interface Written {
  path: string;
  rel: string;
  width: number;
  height: number;
}

let dataDir = "";

export function fileUrl(rel: string): string {
  if (!inApp) return rel; // browser stand-in keeps blob: URLs
  const sep = dataDir.includes("\\") ? "\\" : "/";
  return fileSrc(dataDir + sep + rel.replace(/\//g, sep));
}

function remember(s: Snapshot): Snapshot {
  dataDir = s.dataDir;
  return s;
}

// ---- Browser stand-in -----------------------------------------------------------

const mem = {
  projects: [] as Project[],
  current: null as string | null,
};

function memSnapshot(): Snapshot {
  const sorted = [...mem.projects].sort((a, b) => {
    if (a.id === mem.current) return -1;
    if (b.id === mem.current) return 1;
    const la = Math.max(a.createdMs, ...a.photos.map((p) => p.takenMs));
    const lb = Math.max(b.createdMs, ...b.photos.map((p) => p.takenMs));
    return lb - la;
  });
  return {
    current: mem.current,
    dataDir: "",
    projects: sorted.map((p) => {
      const last = p.photos[p.photos.length - 1];
      return {
        id: p.id,
        name: p.name,
        folder: folderName(p.name),
        count: p.photos.length,
        createdMs: p.createdMs,
        lastMs: last?.takenMs ?? null,
        lastTz: last?.tzOffsetMin ?? 0,
        thumbs: [...p.photos].reverse().slice(0, 6).map((x) => x.thumb),
      };
    }),
  };
}

export function folderName(name: string): string {
  const s = name
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 60);
  return s || "Photos";
}

function memCheckName(name: string, except?: string): string {
  const n = name.split(/\s+/).filter(Boolean).join(" ");
  if (!n) throw new Error("Give the project a name.");
  if (mem.projects.some((p) => p.id !== except && folderName(p.name).toLowerCase() === folderName(n).toLowerCase()))
    throw new Error("A project with that name already exists.");
  return n.slice(0, 80);
}

/** Browser preview only: seed demo projects. */
export function seedDemo(projects: Project[], current: string): void {
  mem.projects = projects;
  mem.current = current;
}

// ---- API ------------------------------------------------------------------------

export const api = {
  async init(): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("init", { newId: newId(), defaultName: "My site", now: Date.now() }));
    if (!mem.projects.length) {
      const id = newId();
      mem.projects.push({ id, name: "My site", createdMs: Date.now(), photos: [] });
      mem.current = id;
    }
    return memSnapshot();
  },

  async snapshot(): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("snapshot"));
    return memSnapshot();
  },

  async project(id: string): Promise<Project> {
    if (inApp) return await call<Project>("project_get", { id });
    const p = mem.projects.find((x) => x.id === id);
    if (!p) throw new Error("That project no longer exists.");
    return structuredClone(p);
  },

  async create(name: string): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("project_create", { id: newId(), name, now: Date.now() }));
    const n = memCheckName(name);
    const id = newId();
    mem.projects.push({ id, name: n, createdMs: Date.now(), photos: [] });
    mem.current = id;
    return memSnapshot();
  },

  async rename(id: string, name: string): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("project_rename", { id, name }));
    const p = mem.projects.find((x) => x.id === id)!;
    p.name = memCheckName(name, id);
    return memSnapshot();
  },

  async select(id: string): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("project_select", { id }));
    mem.current = id;
    return memSnapshot();
  },

  async remove(id: string): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("project_delete", { id }));
    mem.projects = mem.projects.filter((p) => p.id !== id);
    if (mem.current === id) mem.current = mem.projects[0]?.id ?? null;
    return memSnapshot();
  },

  /** Saves one shot: EXIF tags, gallery copy, app copies, project entry. */
  async saveShot(project: Summary, meta: ShotMeta, files: ShotFiles): Promise<{ snapshot: Snapshot; gallery: boolean }> {
    const id = newId();
    const description = [meta.address, meta.note].filter(Boolean).join(" · ");
    const exif = encodeURIComponent(
      JSON.stringify({
        takenMs: meta.takenMs,
        tzOffsetMin: meta.tzOffsetMin,
        lat: meta.lat,
        lon: meta.lon,
        alt: meta.alt,
        heading: meta.heading,
        accuracy: meta.accuracy,
        description,
      }),
    );
    const photo: Photo = {
      id,
      takenMs: meta.takenMs,
      tzOffsetMin: meta.tzOffsetMin,
      lat: meta.lat ?? null,
      lon: meta.lon ?? null,
      accuracy: meta.accuracy ?? null,
      alt: meta.alt ?? null,
      heading: meta.heading ?? null,
      address: meta.address,
      note: meta.note,
      file: "",
      thumb: "",
      gallery: null,
      width: 0,
      height: 0,
    };

    if (!inApp) {
      photo.file = URL.createObjectURL(files.medium);
      photo.thumb = URL.createObjectURL(files.thumb);
      mem.projects.find((p) => p.id === project.id)!.photos.push(photo);
      return { snapshot: memSnapshot(), gallery: false };
    }

    const write = async (kind: string, blob: Blob) =>
      callRaw<Written>("photo_file", new Uint8Array(await blob.arrayBuffer()), {
        "x-kind": kind,
        "x-project": project.id,
        "x-id": id,
        "x-meta": exif,
      });
    try {
      const full = await write("full", files.full);
      const medium = await write("medium", files.medium);
      const thumb = await write("thumb", files.thumb);
      photo.file = medium.rel;
      photo.thumb = thumb.rel;
      photo.width = full.width;
      photo.height = full.height;
      let gallery = false;
      if (onMobile) {
        const album = `FieldStamp/${project.folder}`;
        photo.gallery = await toGallery(full.path, album, fileName(meta.takenMs, meta.tzOffsetMin), meta.takenMs);
        gallery = true;
        if (files.raw) {
          const raw = await write("raw", files.raw);
          await toGallery(raw.path, album, fileName(meta.takenMs, meta.tzOffsetMin, "_unstamped"), meta.takenMs).catch(
            (e) => console.warn("unstamped copy", e),
          );
        }
      }
      const snapshot = remember(await call<Snapshot>("photo_commit", { project: project.id, photo }));
      return { snapshot, gallery };
    } catch (e) {
      await call("photo_discard", { project: project.id, id }).catch(() => {});
      throw e;
    }
  },

  async note(project: string, photo: string, note: string): Promise<Project> {
    if (inApp) return await call<Project>("photo_note", { project, photo, note });
    const p = mem.projects.find((x) => x.id === project)!;
    p.photos.find((x) => x.id === photo)!.note = note.trim();
    return structuredClone(p);
  },

  async deletePhoto(project: string, photo: string): Promise<Snapshot> {
    if (inApp) return remember(await call<Snapshot>("photo_delete", { project, photo }));
    const p = mem.projects.find((x) => x.id === project)!;
    p.photos = p.photos.filter((x) => x.id !== photo);
    return memSnapshot();
  },

  async sharePhotos(project: Project, ids: string[]): Promise<void> {
    if (!onMobile) throw new Error("Sharing works in the app on your phone.");
    const chosen = project.photos.filter((p) => !ids.length || ids.includes(p.id));
    if (!chosen.length) throw new Error("No photos to share yet.");
    const uris = chosen.map((p) => p.gallery).filter((u): u is string => !!u && u.startsWith("content://"));
    if (platform === "android" && uris.length === chosen.length) {
      await kit("share_files", { paths: [], uris, mime: "image/jpeg", title: project.name });
      return;
    }
    const paths = await call<string[]>("share_copies", { project: project.id, ids: chosen.map((p) => p.id) });
    await kit("share_files", { paths, uris: [], mime: "image/jpeg", title: project.name });
  },

  async shareReport(project: Project, dms: boolean): Promise<void> {
    if (!inApp) throw new Error("The PDF report is made in the app on your phone.");
    const path = await call<string>("report_pdf", { project: project.id, dms, now: Date.now(), tzOffsetMin: tzNow() });
    if (onMobile) await kit("share_files", { paths: [path], uris: [], mime: "application/pdf", title: `${project.name} report` });
  },
};

async function toGallery(path: string, album: string, name: string, takenMs: number): Promise<string> {
  try {
    return (await kit<{ uri: string }>("save_to_gallery", { path, album, name, takenMs })).uri;
  } catch (e) {
    if (String(e).includes("storage")) {
      // Android 8 and 9 need permission to write to DCIM.
      const p = await askPermissions(["storage"]);
      if (p.storage === "granted") return (await kit<{ uri: string }>("save_to_gallery", { path, album, name, takenMs })).uri;
      throw new Error("FieldStamp needs storage access to save photos to your gallery.");
    }
    if (String(e).includes("photos")) throw new Error("Allow FieldStamp to add photos in Settings to save to Photos.");
    throw e;
  }
}
