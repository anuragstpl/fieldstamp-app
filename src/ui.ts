// Small DOM helpers: element builder, bottom sheet, toast.

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "text") el.textContent = String(v);
    else if (k === "html") el.innerHTML = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const scrim = $("sheet-scrim");
const sheet = $("sheet");
let onClose: (() => void) | null = null;

export function openSheet(...content: (Node | string)[]): void {
  sheet.replaceChildren(h("div", { class: "grab" }), ...content);
  scrim.hidden = false;
  sheet.hidden = false;
  const first = sheet.querySelector<HTMLElement>("input, textarea");
  if (first) setTimeout(() => first.focus(), 50);
}

export function closeSheet(): void {
  scrim.hidden = true;
  sheet.hidden = true;
  sheet.replaceChildren();
  const cb = onClose;
  onClose = null;
  cb?.();
}

export function sheetOpen(): boolean {
  return !sheet.hidden;
}

export function whenSheetCloses(cb: () => void): void {
  onClose = cb;
}

scrim.addEventListener("click", closeSheet);

let toastTimer = 0;
export function toast(msg: string, ms = 2600): void {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), ms);
}

/** A sheet with a text field; resolves with the text, or null if cancelled. */
export function askText(opts: {
  title: string;
  text?: string;
  value: string;
  placeholder?: string;
  ok: string;
  multiline?: boolean;
  extra?: { label: string; action: () => void; danger?: boolean };
  validate?: (v: string) => Promise<string | null>;
}): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const input = opts.multiline
      ? h("textarea", { placeholder: opts.placeholder ?? "", maxlength: "200" })
      : h("input", { type: "text", placeholder: opts.placeholder ?? "", maxlength: "80", enterkeyhint: "done" });
    input.value = opts.value;
    const err = h("div", { class: "err" });
    const submit = async () => {
      const v = input.value.trim();
      if (opts.validate) {
        const problem = await opts.validate(v);
        if (problem) {
          err.textContent = problem;
          return;
        }
      }
      finish(v);
      closeSheet();
    };
    input.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter" && !opts.multiline) {
        e.preventDefault();
        void submit();
      }
    });
    const row = h(
      "div",
      { class: "row" },
      opts.extra
        ? h("button", {
            class: "btn-outline" + (opts.extra.danger ? " danger" : ""),
            text: opts.extra.label,
            onclick: () => {
              finish(null);
              closeSheet();
              opts.extra!.action();
            },
          })
        : null,
      h("button", { class: "btn-yellow", text: opts.ok, onclick: () => void submit() }),
    );
    whenSheetCloses(() => finish(null));
    openSheet(
      h("h2", { text: opts.title }),
      opts.text ? h("p", { text: opts.text }) : "",
      input,
      err,
      row,
    );
  });
}

/** A yes/no sheet. */
export function confirmSheet(title: string, text: string, yes: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    whenSheetCloses(() => finish(false));
    openSheet(
      h("h2", { text: title }),
      h("p", { text }),
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn-outline", text: "Cancel", onclick: () => closeSheet() }),
        h("button", {
          class: danger ? "btn-outline danger" : "btn-yellow",
          text: yes,
          onclick: () => {
            finish(true);
            closeSheet();
          },
        }),
      ),
    );
  });
}
