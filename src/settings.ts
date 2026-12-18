// Stamp settings and the camera's little bits of state, kept on the phone.
import type { CoordFormat } from "./format";

export type StampStyle = "survey" | "minimal" | "report";
export type FieldKey =
  | "address"
  | "coords"
  | "datetime"
  | "facing"
  | "altitude"
  | "compass"
  | "note"
  | "project"
  | "logo";

export const FIELDS: { key: FieldKey; label: string }[] = [
  { key: "address", label: "Address" },
  { key: "coords", label: "Coordinates" },
  { key: "datetime", label: "Date & time" },
  { key: "facing", label: "Facing" },
  { key: "altitude", label: "Altitude" },
  { key: "compass", label: "Compass" },
  { key: "note", label: "Note" },
  { key: "project", label: "Project" },
  { key: "logo", label: "Logo" },
];

export interface Settings {
  style: StampStyle;
  fields: Record<FieldKey, boolean>;
  coord: CoordFormat;
  units: "m" | "ft";
  keepRaw: boolean;
  /** Small PNG data URL of the user's logo. */
  logo: string;
  note: string;
  facingFront: boolean;
  /** Address typed by hand, used while within 100 m of where it was typed. */
  addressOverride: { text: string; lat: number; lon: number } | null;
}

const KEY = "fieldstamp.v1";

const DEFAULTS: Settings = {
  style: "survey",
  fields: {
    address: true,
    coords: true,
    datetime: true,
    facing: true,
    altitude: true,
    compass: true,
    note: true,
    project: false,
    logo: false,
  },
  coord: "decimal",
  units: "m",
  keepRaw: false,
  logo: "",
  note: "",
  facingFront: false,
  addressOverride: null,
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = JSON.parse(raw);
    return { ...structuredClone(DEFAULTS), ...s, fields: { ...DEFAULTS.fields, ...(s.fields ?? {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const settings: Settings = load();

export function saveSettings(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage full or unavailable: settings stay for this session */
  }
}
