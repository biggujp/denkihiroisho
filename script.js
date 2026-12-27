/* =========================================================================
   Hiroisho Pro — Electrical PDF takeoff engine
   Client-side single page app (ES module). No build step required.
   ========================================================================= */

const $ = (id) => document.getElementById(id);
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const MM_PER_PT = 25.4 / 72;
const APP_ID = "hiroisho-pro-takeoff";
// US-62: pdf.js 3.11.174 is bundled with the app so its worker, CJK CMaps and
// standard fonts are always same-origin. Resolve every path from this module's
// own URL (never a leading "/") so deploying under a subpath such as /denki/
// keeps working; the index.html script tag uses the matching relative path.
const PDFJS_VERSION = "3.11.174";
const PDFJS_VENDOR_REL = `vendor/pdfjs/${PDFJS_VERSION}/`;
const PDFJS_VENDOR_BASE = new URL(`./${PDFJS_VENDOR_REL}`, import.meta.url).href;
const PDFJS_CMAP_URL = new URL("cmaps/", PDFJS_VENDOR_BASE).href;
const PDFJS_STANDARD_FONTS_URL = new URL("standard_fonts/", PDFJS_VENDOR_BASE).href;
const PDFJS_WORKER_URL = new URL("pdf.worker.min.js", PDFJS_VENDOR_BASE).href;
const PDF_FONT_DIAG_LIMIT = 100;

/* ------------------------------------------------------------------ *
 * 0. Small helpers
 * ------------------------------------------------------------------ */
function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
let toastTimer = null;
function showToast(msg, type = "info", durationMs = 3800) {
  const el = $("toastNotification");
  if (!el) return;
  const colors = {
    info: "border-sky-500/60 text-sky-200",
    success: "border-emerald-500/60 text-emerald-200",
    warn: "border-amber-500/60 text-amber-200",
    error: "border-rose-500/60 text-rose-200"
  };
  el.className = `fixed top-14 right-4 z-[80] px-4 py-2.5 rounded-xl bg-gray-900 border text-xs font-semibold text-white shadow-2xl ${colors[type] || colors.info}`;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), Number(durationMs) > 0 ? Number(durationMs) : 3800);
}
function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove("hidden");
}
function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add("hidden");
}
function setSelectValue(select, value) {
  if (!select) return;
  let found = false;
  for (const opt of select.options) {
    if (opt.value === String(value)) { found = true; break; }
  }
  if (!found) {
    const opt = document.createElement("option");
    opt.value = String(value);
    opt.textContent = String(value);
    select.appendChild(opt);
  }
  select.value = String(value);
}
function formatMeters(m) {
  const n = Number(m) || 0;
  return n.toFixed(1);
}
// Floor order: pit (lowest) -> B1 -> 1F -> 2F -> ... -> RF (highest).
function floorRank(floor) {
  const s = String(floor || "").trim();
  if (!s) return 0;
  if (/ピット|ﾋﾟｯﾄ|ﾋﾟﾂﾄ|pit|床下/i.test(s)) return -10000;
  const basement = s.match(/(?:B|地下)\s*(\d+)/i);
  if (basement) return -1000 - Number(basement[1]);
  if (/RF|屋上|塔屋/i.test(s)) return 10000;
  const f = s.match(/(-?\d+(?:\.\d+)?)\s*F/i) || s.match(/(\d+)\s*階/);
  if (f) return Number(f[1]);
  return 0;
}
function uid(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}
function b64FromBytes(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
function bytesFromB64(b64) {
  const bin = atob(String(b64 || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ------------------------------------------------------------------ *
 * 1. IndexedDB store for PDF bytes
 * ------------------------------------------------------------------ */
let idbPromise = null;
function openIdb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open("hiroisho-files", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("pdfs")) db.createObjectStore("pdfs");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return idbPromise;
}
async function idbPutPdf(id, bytes) {
  try {
    const db = await openIdb();
    await new Promise((res, rej) => {
      const tx = db.transaction("pdfs", "readwrite");
      tx.objectStore("pdfs").put(bytes, id);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch (e) { console.warn("IDB save failed", e); }
}
async function idbGetPdf(id) {
  try {
    const db = await openIdb();
    return await new Promise((res, rej) => {
      const tx = db.transaction("pdfs", "readonly");
      const rq = tx.objectStore("pdfs").get(id);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => rej(rq.error);
    });
  } catch (_) { return null; }
}
// US-71 (feature 6): the same IndexedDB store also holds background-image
// blobs under a "bgimg:" key prefix, so large JPG/PNG files never hit the
// localStorage quota and PDF bytes are untouched.
async function idbPutFile(key, value) {
  const db = await openIdb();
  await new Promise((res, rej) => {
    const tx = db.transaction("pdfs", "readwrite");
    tx.objectStore("pdfs").put(value, key);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}
async function idbGetFile(key) {
  try {
    const db = await openIdb();
    return await new Promise((res, rej) => {
      const tx = db.transaction("pdfs", "readonly");
      const rq = tx.objectStore("pdfs").get(key);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => rej(rq.error);
    });
  } catch (_) { return null; }
}
async function idbDeleteFile(key) {
  try {
    const db = await openIdb();
    await new Promise((res, rej) => {
      const tx = db.transaction("pdfs", "readwrite");
      tx.objectStore("pdfs").delete(key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch (_) {}
}

/* ------------------------------------------------------------------ *
 * 2. Default data & state
 * ------------------------------------------------------------------ */
const DEFAULT_MASTER_DB = {
  catalog: [
    { id: "cat_1", category: "照明器具", name: "ﾀﾞｳﾝﾗｲﾄ", spec1: "LED100W", spec2: "昼白色", spec3: "埋込Φ125", updatedAt: 1 },
    { id: "cat_2", category: "配線器具", name: "ｺﾝｾﾝﾄ", spec1: "15A 125V", spec2: "2P接地付", spec3: "埋込", updatedAt: 1 }
  ],
  wireTypes: ["VV-F", "IV", "EM-IE", "CV", "CVT"],
  wireSizes: ["1.6-2C", "2.0-2C", "2.0-3C", "2mm2", "5.5mm2", "14sq", "60sq"],
  conduitTypes: ["E19", "E25", "PF16", "VE16", "GP82"],
  rackSpecs: ["CR-200", "CR-300", "CR-400", "CR-500", "ﾚｰｽｳｪｲ"],
  rackFittings: ["水平ｴﾙﾎﾞ", "立上ｴﾙﾎﾞ", "立下ｴﾙﾎﾞ", "ﾁｰｽﾞ", "ｸﾛｽ", "ｴﾝﾄﾞｷｬｯﾌﾟ"],
  deletions: [],
  updatedAt: 0,
  lastSyncedAt: 0
};

function freshProject() {
  return {
    id: uid("proj"),
    driveFileId: null,
    name: "โครงการใหม่",
    password: "",
    systems: ["強電", "弱電"],
    activeSystem: "強電",
    areas: { buildings: [], floors: [], zones: [] },
    activeArea: { building: "", floor: "", zone: "" },
    pdfs: [],
    // Free-form markup drawn over the drawing (text, lines, shapes). Kept in
    // its own field so it never mixes with items[] (the equipment count):
    // annotations carry no catalogId, are not counted in the summary report
    // and are not touched by the marker tools.
    annotations: [],
    activePdfId: null,
    activePage: 1,
    items: [],
    updatedAt: Date.now()
  };
}

// Pen weights a draughtsman actually picks, mapped to screen pixels at 100%.
// The default is 0.5, the everyday pen for a floor plan.
const DEFAULT_PEN = 0.5;
const PEN_SIZE_PX = 18;              // pixels per 1.0 pen at 100%
// The seven layers the drawing actually has. "Pipe" and "tray" are not here
// because a pipe is a conduitType field of a wire, not a separate object, so it
// has no line or tag of its own to hide.
const LAYER_KEYS = ["tagCount", "tagWire", "tagRack", "lineWire", "lineRack", "count", "riser", "guide"];
const LAYER_GROUPS = { tag: ["tagCount", "tagWire", "tagRack"], line: ["lineWire", "lineRack", "guide"], mark: ["count", "riser"] };
function defaultLayers() {
  return { tagCount: true, tagWire: true, tagRack: true, lineWire: true, lineRack: true, count: true, riser: true, guide: true };
}
function readLayers() {
  const layers = defaultLayers();
  const stored = readJSON("hiroisho_layers", null);
  if (stored && typeof stored === "object") {
    for (const k of LAYER_KEYS) if (typeof stored[k] === "boolean") layers[k] = stored[k];
    return layers;
  }
  // First run after this change: carry the three old tag flags over, so a sheet
  // someone had already trimmed looks the same as before.
  const old = readJSON("hiroisho_tag_visibility", {});
  if (typeof old.count === "boolean") layers.tagCount = old.count;
  if (typeof old.wire === "boolean") { layers.tagWire = old.wire; layers.riser = old.wire; }
  if (typeof old.rack === "boolean") layers.tagRack = old.rack;
  return layers;
}
const PEN_TO_PX = {
  0.1: 2, 0.3: 5, 0.5: 9, 0.7: 13, 1.0: PEN_SIZE_PX
};
// US-44: one validation point for count-marker shapes. Anything missing or
// not in the known set becomes a circle; valid stored shapes are preserved.
const COUNT_SHAPES = new Set(["circle", "square", "rect", "triangle", "hexagon", "octagon", "star"]);
function normalizeCountShape(shape) {
  return COUNT_SHAPES.has(shape) ? shape : "circle";
}
// US-71: riser (vertical-point) shapes. The requested set is rect (▬ สี่เหลี่ยมผืนผ้า),
// square (■ สี่เหลี่ยมด้านเท่า) and the two arrows (▲ ลูกศรขึ้น / ▼ ลูกศรลง).
// "circle" stays the default so existing risers keep rendering as before.
const RISER_SHAPES = new Set(["circle", "rect", "square", "up", "down"]);
function normalizeRiserShape(shape) {
  return RISER_SHAPES.has(shape) ? shape : "circle";
}
// US-51 rev: Smart Riser Hub boundary shapes. Older hub items have no shape or
// size field; they fall back to a circle with the legacy ring radius.
const HUB_SHAPES = new Set(["circle", "square", "rect"]);
function normalizeHubShape(shape) {
  return HUB_SHAPES.has(shape) ? shape : "circle";
}
function normalizeCountItemShapes(items) {
  if (!Array.isArray(items)) return items;
  for (const item of items) {
    if (item?.type === "count") item.shape = normalizeCountShape(item.shape);
    // Every rack line is a horizontal run now. Old projects that stored a
    // dragged rack as mode "vertical" are read back as horizontal.
    if (item?.type === "rack" && Array.isArray(item.points)) item.mode = "horizontal";
    if (item?.type === "riser" && typeof item.shape === "string") item.shape = normalizeRiserShape(item.shape);
    if (item?.type === "hub") {
      if (item.shape !== undefined) item.shape = normalizeHubShape(item.shape);
      if (item.size && typeof item.size === "object") {
        const w = Number(item.size.w), h = Number(item.size.h);
        if (Number.isFinite(w) && w > 0) item.size.w = clamp(w, 4, 800);
        if (Number.isFinite(h) && h > 0) item.size.h = clamp(h, 4, 800);
      }
    }
    if (item && typeof item.color === "string") item.color = normalizeLegacyPenColor(item.color);
  }
  return items;
}
// Bright red-pen ink used for wire lines, racks, tags and vertical-point
// markers. Older projects stored the dark red #B91C1C default; it is upgraded
// on load and at draw time so existing drawings also read as bright red.
const PEN_RED = "#EF4444";
const LEGACY_DEFAULT_REDS = new Set(["#b91c1c", "#dc2626"]);
function normalizeLegacyPenColor(c) {
  return (typeof c === "string" && LEGACY_DEFAULT_REDS.has(c.trim().toLowerCase())) ? PEN_RED : c;
}
function penItemColor(item, fallback = PEN_RED) {
  const c = item && item.color;
  if (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) return normalizeLegacyPenColor(c);
  return fallback;
}
// Point-marker sizes: count markers, wire riser points and rack vertical
// points each remember their own last chosen size. The smallest supported
// size is the default for all three (1 px, same range 1-40 px).
const MARKER_MIN_PX = 1, MARKER_MAX_PX = 40;
const MARKER_SIZE_DEFAULT = MARKER_MIN_PX;
const MARKER_SIZE_KEYS = {
  count: "hiroisho_count_marker_size",
  wireRiser: "hiroisho_wire_riser_marker_size",
  rackRiser: "hiroisho_rack_riser_marker_size"
};
const LEGACY_MARKER_SIZE_KEY = "hiroisho_marker_size";
// Default fill opacity for point-shaped markers (circle/rect/square): 30%
// so the plan shows through the middle of the mark.
const POINT_MARKER_OPACITY = 0.3;
function normalizeMarkerSize(v, fallback = MARKER_SIZE_DEFAULT) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return clamp(n, MARKER_MIN_PX, MARKER_MAX_PX);
}
function readMarkerSizePref(kind) {
  try {
    const raw = localStorage.getItem(MARKER_SIZE_KEYS[kind]);
    if (raw != null) return normalizeMarkerSize(raw);
    // First run after per-kind sizes: keep the user's old shared choice.
    const legacy = localStorage.getItem(LEGACY_MARKER_SIZE_KEY);
    if (legacy != null) return normalizeMarkerSize(legacy);
  } catch (_) {}
  return MARKER_SIZE_DEFAULT;
}
// Tag label text size (px): adjustable both ways and remembered across
// sessions/projects under its own localStorage key. 9 px is the regular 0.5 pen.
const TAG_MIN_PX = 4, TAG_MAX_PX = 48;
const TAG_SIZE_DEFAULT = PEN_TO_PX[DEFAULT_PEN] || 9;
const TAG_SIZE_LS_KEY = "hiroisho_tag_size";
const TAG_PLATE_DEFAULT = 0;
// Latest plate opacity is remembered in localStorage and shared by every
// project. Lower numbers are dimmer; 0 means no plate, 1 means solid white.
// The new key starts unset so everyone gets the 0% default once; the old key
// held the previous 80% default and must not keep bringing that plate back.
const TAG_PLATE_LS_KEY = "hiroisho_tag_plate_alpha_v2";
const TAG_PLATE_OLD_LS_KEY = "hiroisho_tag_plate_alpha";
function normalizeTagSize(v, fallback = TAG_SIZE_DEFAULT) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return clamp(n, TAG_MIN_PX, TAG_MAX_PX);
}
function readTagSizePref() {
  try {
    const raw = localStorage.getItem(TAG_SIZE_LS_KEY);
    if (raw !== null && raw !== "") return normalizeTagSize(raw);
  } catch (_) {}
  return TAG_SIZE_DEFAULT;
}
const state = {
  tool: "select",
  selectedId: null,
  // CAD crosshair and the right-click menu are purely screen-side state.
  crosshairShown: false,
  ctxMenuOpen: false,
  selectedColor: PEN_RED,
  // US-34: the vertical-run direction and length are real UI state now. They
  // used to live only in the buttons, so placeRiser() always fell back to ↑
  // and the length box was never reachable.
  riserDir: "↑",
  // US-67: last vertical distance (0.1–999 m), restored from localStorage at
  // boot / whenever the riser tool is entered; 3.0 only when nothing valid is
  // stored. It is a browser preference, never part of a project or export.
  riserMeters: 3,
  favoriteColors: (() => {
    const def = [PEN_RED, "#059669", "#059669", PEN_RED, "#a855f7", PEN_RED];
    const raw = readJSON("hiroisho_fav_colors", null);
    if (!Array.isArray(raw)) return def;
    const mapped = [...new Set(raw.filter(c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)).map(normalizeLegacyPenColor))];
    return mapped.length ? mapped : def;
  })(),
  // Visibility is one object with seven independent layers. Older builds kept
  // three shared flags, so the old values seed the new keys once; after that
  // the layer panel is the only source of truth.
  layers: readLayers(),
  // PDF review comments live here, keyed "pdfId:page".
  pdfComments: {},
  showPdfComments: readJSON("hiroisho_pdf_comments", true),
  // Style applied to the next annotation, remembered between sessions.
  annotStyle: readJSON("hiroisho_annot_style", { color: "#B91C1C", fontSize: 14, strokeWidth: 2,
    opacity: 1, fontFamily: "'Noto Sans Thai', Inter, sans-serif" }),
  selectedAnnotId: null,
  annotDraft: null,
  annotDrag: null,
  // Live move/resize/rotate gesture, and the inline text editor box.
  annotEdit: null,
  annotInline: null,
  countShape: normalizeCountShape(localStorage.getItem("hiroisho_marker_shape")),
  // US-71: default shape for riser (vertical-point) markers. Stored in
  // localStorage like the count shape so the choice is remembered.
  riserShape: normalizeRiserShape(localStorage.getItem("hiroisho_riser_shape")),
  // Per-kind default sizes for the next placed point, restored from their own
  // localStorage keys. Fresh installs start at the smallest size (1 px).
  markerSize: readMarkerSizePref("count"),
  wireRiserMarkerSize: readMarkerSizePref("wireRiser"),
  rackRiserMarkerSize: readMarkerSizePref("rackRiser"),
  // Old project points without their own markerSize keep the size they had
  // under the previous shared setting instead of shrinking to the new default.
  legacyMarkerSize: (() => {
    try {
      const raw = localStorage.getItem(LEGACY_MARKER_SIZE_KEY);
      if (raw != null) return normalizeMarkerSize(raw, 9);
    } catch (_) {}
    return 9;
  })(),
  tagSize: readTagSizePref(),
  // Opacity of the white plate painted behind every tag label only.
  // A browser-wide preference (latest use), default 0%; never overridden by
  // an older project's saved value.
  tagPlateAlpha: readTagPlateAlpha(),
  // US-38: thickness for NEW horizontal wires; remembered across projects.
  wireWidthMm: readWireWidthMm(),
  // US-51: settings for the next hub pin and its magnetic radius. Literals for
  // the same start-up ordering reason as the tag plate: this runs while `state`
  // is being created, before the hub consts below are live.
  hubMeters: 1.5,
  hubDir: "↑",
  hubSnapPx: 18,
  // US-51 rev: default boundary for the next hub pin (shape + size in base PDF
  // pixels). Edits to a selected hub are also remembered for the next pin.
  hubShape: "circle",
  hubSize: { w: 36, h: 36 },
  countPerClick: 1,
  inputMode: localStorage.getItem("hiroisho_input_mode") || "auto",
  lastPointerType: "mouse",
  penContact: false,
  penNavOnlyPointer: null,
  penSeen: (() => { try { return Number(localStorage.getItem("hiroisho_pen_seen") || 0) > Date.now(); } catch (e) { return false; } })(),
  penUndo: [],
  spaceKey: false,
  touchPan: null,
  palmRejection: localStorage.getItem("hiroisho_palm") !== "0",
  ortho: false,

  zoom: 1,
  panX: 24,
  panY: 24,
  baseW: 0,
  baseH: 0,
  fittedFor: null,
  // US-71 (feature 6): object URL/token for the current page's background image.
  bgImageUrl: null,
  bgImageToken: 0,
  // 1 = exactly screen pixels (fastest), up to 4 = supersampled (crisper, heavier)
  renderScale: clamp(Number(localStorage.getItem("hiroisho_pdf_render_scale")) || 1.5, 1, 4),
  // Which slice of the sheet is currently rasterised, see viewRegion().
  viewRegion: null,
  pdfRenderTask: null,

  project: freshProject(),
  pdfDocs: new Map(),
  // US-62: diagnostics for bundled pdf.js font assets that failed to load
  // (CMap or standard font), plus the resource keys the user dismissed in this
  // session. Session-only: never persisted into the project or exported.
  pdfFontDiagnostics: [],
  pdfWarningDismissedKeys: [],
  pdfWarningVisible: false,
  draft: null,
  calib: null,
  aiZone: null,
  ai: {
    box: null,
    mode: null,
    lastBatch: [],
    attachments: [],
    legend: null
  },
  drag: null,
  // US-57/58: guide draft gesture, wire drag-stroke gesture and the live
  // "armed" guide capture. None of these are persisted; they only describe
  // the gesture in progress.
  guideDrag: null,
  // US-60: which bend handle of the selected guide is the current target of
  // the inspector's "เอาจุดหักออก" button. Not persisted; null means the last bend.
  guideBendSel: null,
  wireDrag: null,
  wireArmed: null,
  wireArmedUi: false,
  // US-64: draft-only destination override chosen while an armed wire run is
  // touching a guide ({ guideId, targetIndex }). Never persisted into the project.
  wireTargetPick: null,
  pointers: new Map(),
  // Touches refused at pointerdown (a palm in pen-lock mode). Their pointerup
  // must be ignored too, or the tool would run on a touch that was never
  // accepted and the palm would still place/erase something.
  blockedPointers: new Set(),
  // Auto/mouse mode: the first finger of a press is held here until it lifts
  // (a tap) or travels past the pan slop (a drag). A second finger cancels it
  // so a pinch never places a stray point, erases, or drops an open draft.
  pendingTouch: null,
  pinch: null,
  mouse: null,
  // US-66: raw pointer + tiny input snapshot (pointerType/shiftKey) for the
  // shared snap/Ortho resolver; never persisted.
  mouseRaw: null,
  mouseMeta: null,
  history: { undo: [], redo: [] },
  rooms: { id: null, isHost: false, unsub: null, members: {}, heartbeat: null, sentAt: 0 },
  firebase: { app: null, auth: null, db: null },
  masterDb: JSON.parse(JSON.stringify(DEFAULT_MASTER_DB)),
  dbFallback: {},
  dbSelectDesired: {},
  drive: { token: null, expiresAt: 0, clientId: "", folderId: "", files: [] },
  sheets: { spreadsheetId: "", webAppUrl: "", lastPushAt: 0, lastPullAt: 0, status: "idle", statusText: "", refreshPending: false },
  aiState: { busy: false },
  pendingFloorCheck: null,
  pendingScale: null
};

/* ------------------------------------------------------------------ *
 * 3. Persistence: project & master DB
 * ------------------------------------------------------------------ */
function currentPdf() {
  return state.project.pdfs.find(p => p.id === state.project.activePdfId) || null;
}
function pageNumber() {
  return Number(state.project.activePage) || 1;
}
/** รายการของหน้า PDF; ถ้ายังไม่มีไฟล์ PDF ให้ใช้รายการที่ยังไม่ผูก PDF (กันของหายตอนปากกาวางจุดเร็ว) */
function pageItems(pdfId = state.project.activePdfId, page = pageNumber()) {
  if (!pdfId) return state.project.items.filter(i => !i.pdfId);
  return state.project.items.filter(i => i.pdfId === pdfId && Number(i.page) === Number(page));
}

// US-59: takeoff lists, counts and totals only ever see takeoff items. A guide
// is an on-screen drawing aid, not a run or a point, so it is filtered out here
// once and every list that reads this helper stays truthful.
function takeoffPageItems(pdfId = state.project.activePdfId, page = pageNumber()) {
  return pageItems(pdfId, page).filter(i => i && i.type !== "guide");
}

function saveMasterDb() {
  state.masterDb.updatedAt = Date.now();
  writeJSON("hiroisho_master_db", state.masterDb);
  scheduleMasterDbPush();
}
function loadMasterDb() {
  const saved = readJSON("hiroisho_master_db", null);
  if (saved && typeof saved === "object") {
    state.masterDb = { ...JSON.parse(JSON.stringify(DEFAULT_MASTER_DB)), ...saved };
  }
  // Legacy local data (default sample or previously saved) is normalized
  // into half-width katakana on load.
  if (Array.isArray(state.masterDb.catalog)) state.masterDb.catalog = state.masterDb.catalog.map(normalizeCatalogEntry);
  if (!state.masterDb.rackSpecs.includes("ﾚｰｽｳｪｲ")) state.masterDb.rackSpecs.push("ﾚｰｽｳｪｲ");
}

function persistProject() {
  const clean = JSON.parse(JSON.stringify(state.project, (key, value) => {
    if (key === "__bytes" || key === "data") return undefined;
    return value;
  }));
  clean.updatedAt = Date.now();
  state.project.updatedAt = clean.updatedAt;
  writeJSON("hiroisho_project", clean);
  // Keep every project body in its own key. Storing a full copy of all 30
  // projects inside one list made every save parse and re-stringify many
  // megabytes, which froze Chrome while drawing ("Page Unresponsive").
  try { localStorage.setItem("hiroisho_proj_" + clean.id, JSON.stringify(clean)); } catch (_) {}
  const list = readJSON("hiroisho_saved_projects", []);
  const meta = {
    id: clean.id,
    name: clean.name,
    password: clean.password || "",
    systems: clean.systems,
    pdfCount: clean.pdfs.length,
    updatedAt: clean.updatedAt
  };
  const idx = list.findIndex(p => p.id === clean.id);
  if (idx >= 0) list[idx] = meta; else list.unshift(meta);
  writeJSON("hiroisho_saved_projects", list.slice(0, 30));
  scheduleGDriveAutoSave();
}
// Older versions kept the whole project inside the saved-projects list.
// Move each body to its own key once, so the list stays small.
function migrateSavedProjects() {
  const list = readJSON("hiroisho_saved_projects", []);
  let changed = false;
  for (const p of list) {
    if (!p.data) continue;
    const key = "hiroisho_proj_" + p.id;
    let ok = false;
    try {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(p.data));
      ok = !!localStorage.getItem(key);
    } catch (_) { ok = false; }
    if (ok) { delete p.data; changed = true; }
  }
  if (changed) writeJSON("hiroisho_saved_projects", list);
}
let persistTimer = null;
function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistProject, 700);
}

function loadCurrentProject() {
  const saved = readJSON("hiroisho_project", null);
  if (saved && typeof saved === "object") {
    state.project = { ...freshProject(), ...saved };
    state.project.areas = { buildings: [], floors: [], zones: [], ...(saved.areas || {}) };
    state.project.activeArea = { building: "", floor: "", zone: "", ...(saved.activeArea || {}) };
    state.project.items = normalizeCountItemShapes(Array.isArray(saved.items) ? saved.items : []);
    state.project.pdfs = Array.isArray(saved.pdfs) ? saved.pdfs : [];
    state.project.annotations = Array.isArray(saved.annotations) ? saved.annotations : [];
    state.project.tagPlateAlpha = state.tagPlateAlpha;
  }
}

/* ------------------------------------------------------------------ *
 * 4. Master database UI (catalog / wire / conduit / rack)
 * ------------------------------------------------------------------ */
function catalogOptionText(item) {
  const specs = [item.spec1, item.spec2, item.spec3].filter(Boolean).join(" / ");
  return `[${item.category || "-"}] ${item.name}${specs ? " · " + specs : ""}`;
}
function currentCatalogItem() {
  const sel = $("selectCountEquipment");
  if (!sel || !sel.value) return null;
  return state.masterDb.catalog.find(c => c.id === sel.value) || null;
}
/* ---- US-39: equipment catalog auto-order --------------------------- *
 * One comparator, one sorter. Called after every add / edit / import /
 * delete and before every render or CSV export, so the table, the filter
 * dropdown and the file can never disagree. Sorting is in place on the
 * same array and never drops, duplicates or re-ids an entry: a duplicated
 * entry could only come from an insert path, and those paths are unchanged.
 * ------------------------------------------------------------------ */
function catalogText(v) {
  return String(v ?? "").normalize("NFC");
}
function compareCatalogText(a, b) {
  // Thai reads correctly under Intl with a Thai collator; Japanese categories
  // (照明器具, 配管...) fall back to a plain code-unit order, which is the
  // order the users already see for kana/kanji. Numeric-aware so 器具2 comes
  // before 器具10, which a plain string compare gets wrong.
  return catalogText(a).localeCompare(catalogText(b), "th", { numeric: true, sensitivity: "base" });
}
function compareCatalogEntry(a, b) {
  return compareCatalogText(a.category, b.category)
    || compareCatalogText(a.name, b.name)
    || compareCatalogText(a.spec1, b.spec1)
    || compareCatalogText(a.spec2, b.spec2)
    || compareCatalogText(a.spec3, b.spec3)
    // Last resort keeps the order stable for exact duplicates.
    || compareCatalogText(a.id, b.id);
}
function sortCatalog() {
  if (!Array.isArray(state.masterDb.catalog)) return;
  state.masterDb.catalog.sort(compareCatalogEntry);
}
function sortedCatalogCategories() {
  return [...new Set(state.masterDb.catalog.map(c => c.category).filter(Boolean))]
    .sort((a, b) => compareCatalogText(a, b));
}

function refreshCatalogSelects() {
  const filter = $("selectCatalogCategoryFilter");
  const catSel = $("selectCountEquipment");
  if (!filter || !catSel) return;
  sortCatalog();
  const aiSel = $("selectAiTargetEquipment");
  const prevFilter = filter.value;
  const filterChanged = filter.__lastValue !== undefined && filter.__lastValue !== prevFilter;
  const prevItem = catSel.value;
  const prevItemList = Array.isArray(catSel.__optionIds) ? catSel.__optionIds : null;
  const prevAi = aiSel ? aiSel.value : "";
  const prevAiList = aiSel && Array.isArray(aiSel.__optionIds) ? aiSel.__optionIds : null;
  const cats = sortedCatalogCategories();
  filter.innerHTML = `<option value="">ทั้งหมด (All)</option>` +
    cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  filter.value = cats.includes(prevFilter) ? prevFilter : "";
  filter.__lastValue = filter.value;

  const list = state.masterDb.catalog.filter(c => !filter.value || c.category === filter.value);
  // Keep an existing choice, and switch to a newly imported item when the
  // previous value was only the untouched default (or nothing was selected).
  const applyChoice = (sel, items, prev, prevList, allowAutoNew) => {
    if (!sel) return;
    const ids = items.map(c => c.id);
    sel.innerHTML = items.map(c =>
      `<option value="${c.id}">${escapeHtml(catalogOptionText(c))}</option>`
    ).join("");
    if (!items.length) sel.innerHTML = `<option value="">-- ไม่มีอุปกรณ์ในหมวดนี้ --</option>`;
    const prevSet = new Set(prevList || []);
    const fresh = prevList ? items.filter(c => !prevSet.has(c.id)) : [];
    const newest = fresh.length
      ? fresh.reduce((a, b) => (Number(b.updatedAt) || 0) >= (Number(a.updatedAt) || 0) ? b : a)
      : null;
    const hasPrev = items.some(c => c.id === prev);
    const picked = sel.dataset.userPicked === "1";
    if (hasPrev) {
      const prevWasAuto = prevList && (prevList.includes(prev) || prev === "");
      if (!picked && allowAutoNew && newest && prevWasAuto) sel.value = newest.id;
      else sel.value = prev;
    } else if (allowAutoNew && newest) {
      sel.value = newest.id;
    } else if (ids.length) {
      sel.value = ids[0];
    } else {
      sel.value = "";
    }
    sel.__optionIds = ids;
  };
  // A category filter change is an explicit navigation, not an import.
  applyChoice(catSel, list, prevItem, prevItemList, !filterChanged);
  applyChoice(aiSel, state.masterDb.catalog, prevAi, prevAiList, true);
}
function renderMasterCatalogTable() {
  const body = $("masterCatalogTableBody");
  if (!body) return;
  sortCatalog();
  if (!state.masterDb.catalog.length) {
    body.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-gray-300">ยังไม่มีอุปกรณ์ในฐานข้อมูล</td></tr>`;
    return;
  }
  body.innerHTML = state.masterDb.catalog.map(c => `
    <tr class="hover:bg-gray-100">
      <td class="py-1.5 px-2">${escapeHtml(c.category || "")}</td>
      <td class="py-1.5 px-2 text-gray-900">${escapeHtml(c.name || "")}</td>
      <td class="py-1.5 px-2">${escapeHtml(c.spec1 || "")}</td>
      <td class="py-1.5 px-2">${escapeHtml(c.spec2 || "")}</td>
      <td class="py-1.5 px-2">${escapeHtml(c.spec3 || "")}</td>
      <td class="py-1.5 px-2 text-right whitespace-nowrap">
        <button type="button" class="px-1.5 py-0.5 rounded bg-gray-100 hover:bg-sky-50 text-sky-700" data-cat-edit="${c.id}" title="แก้ไข">✏️</button>
        <button type="button" class="px-1.5 py-0.5 rounded bg-gray-100 hover:bg-rose-50 text-rose-700" data-cat-del="${c.id}" title="ลบ">🗑</button>
      </td>
    </tr>`).join("");
  body.querySelectorAll("[data-cat-edit]").forEach(btn => {
    btn.addEventListener("click", () => startEditCatalog(btn.dataset.catEdit));
  });
  body.querySelectorAll("[data-cat-del]").forEach(btn => {
    btn.addEventListener("click", () => deleteCatalog(btn.dataset.catDel));
  });
}
let editingCatalogId = null;
function startEditCatalog(id) {
  const c = state.masterDb.catalog.find(x => x.id === id);
  if (!c) return;
  editingCatalogId = id;
  $("catInputCategory").value = normalizeDbValue(c.category || "");
  $("catInputName").value = normalizeDbValue(c.name || "");
  $("catInputSpec1").value = normalizeDbValue(c.spec1 || "");
  $("catInputSpec2").value = normalizeDbValue(c.spec2 || "");
  $("catInputSpec3").value = normalizeDbValue(c.spec3 || "");
  $("btnAddCatalogRow").textContent = "✔ บันทึกการแก้ไข";
  $("btnCancelEditCatalogRow").classList.remove("hidden");
  $("catInputName").focus();
}
function resetCatalogForm() {
  editingCatalogId = null;
  for (const id of ["catInputCategory", "catInputName", "catInputSpec1", "catInputSpec2", "catInputSpec3"]) {
    const el = $(id); if (el) el.value = "";
  }
  $("btnAddCatalogRow").textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
  $("btnCancelEditCatalogRow").classList.add("hidden");
}
function saveCatalogRow() {
  const name = $("catInputName").value.trim();
  if (!name) { showToast("กรุณากรอกชื่ออุปกรณ์ (名称)", "warn"); return; }
  const data = {
    category: normalizeDbValue($("catInputCategory").value),
    name: normalizeDbValue(name),
    spec1: normalizeDbValue($("catInputSpec1").value),
    spec2: normalizeDbValue($("catInputSpec2").value),
    spec3: normalizeDbValue($("catInputSpec3").value),
    updatedAt: Date.now()
  };
  if (editingCatalogId) {
    const idx = state.masterDb.catalog.findIndex(c => c.id === editingCatalogId);
    if (idx >= 0) state.masterDb.catalog[idx] = { ...state.masterDb.catalog[idx], ...data };
    showToast("แก้ไขอุปกรณ์แล้ว", "success");
  } else {
    const dup = state.masterDb.catalog.find(c =>
      dbKey(c.name) === dbKey(data.name) && dbKey(c.category) === dbKey(data.category) &&
      dbKey(c.spec1) === dbKey(data.spec1) && dbKey(c.spec2) === dbKey(data.spec2) && dbKey(c.spec3) === dbKey(data.spec3));
    if (dup) { showToast("มีรายการนี้อยู่แล้วในฐานข้อมูล", "warn"); return; }
    state.masterDb.catalog.push({ id: uid("cat"), ...data });
    showToast("เพิ่มอุปกรณ์แล้ว", "success");
  }
  saveMasterDb();
  resetCatalogForm();
  refreshCatalogSelects();
  renderMasterCatalogTable();
}
function deleteCatalog(id) {
  const c = state.masterDb.catalog.find(x => x.id === id);
  if (!c) return;
  if (!confirm(`ลบอุปกรณ์ "${c.name}" ออกจากฐานข้อมูลกลางหรือไม่?`)) return;
  state.masterDb.catalog = state.masterDb.catalog.filter(x => x.id !== id);
  state.masterDb.deletions.push({ f: "catalog", k: id, at: Date.now() });
  saveMasterDb();
  refreshCatalogSelects();
  renderMasterCatalogTable();
}

/* ================================================================== *
 * US-52 — MASTER DB: INLINE EDIT, BULK ADD, RETRO-APPLY
 * ================================================================== */

// 全角カタカナ / 全角英数 → 半角. The DB has always meant to store half-width
// (the modal header says so) but nothing converted the input, so a pasted
// full-width「エコ」never matched the half-width「ｴｺ」already saved. This does
// the conversion once, on the way in, and is idempotent.
const KATA_FULL = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲンァィゥェォャュョッヴ";
const KATA_HALF = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝｧｨｩｪｫｬｭｮｯｳﾞ";
const DAKU = { "ｶ": "ｶﾞ", "ｷ": "ｷﾞ", "ｸ": "ｸﾞ", "ｹ": "ｹﾞ", "ｺ": "ｺﾞ", "ｻ": "ｻﾞ", "ｼ": "ｼﾞ", "ｽ": "ｽﾞ", "ｾ": "ｾﾞ", "ｿ": "ｿﾞ",
  "ﾀ": "ﾀﾞ", "ﾁ": "ﾁﾞ", "ﾂ": "ﾂﾞ", "ﾃ": "ﾃﾞ", "ﾄ": "ﾄﾞ", "ﾊ": "ﾊﾞ", "ﾋ": "ﾋﾞ", "ﾌ": "ﾌﾞ", "ﾍ": "ﾍﾞ", "ﾎ": "ﾎﾞ",
  "ｳ": "ｳﾞ", "ﾜ": "ﾜﾞ" };
const HAND = { "ｶ": "ｶﾞ", "ｷ": "ｷﾞ", "ｸ": "ｸﾞ", "ｹ": "ｹﾞ", "ｺ": "ｺﾞ", "ｻ": "ｻﾞ", "ｼ": "ｼﾞ", "ｽ": "ｽﾞ", "ｾ": "ｾﾞ", "ｿ": "ｿﾞ",
  "ﾀ": "ﾀﾞ", "ﾁ": "ﾁﾞ", "ﾂ": "ﾂﾞ", "ﾃ": "ﾃﾞ", "ﾄ": "ﾄﾞ", "ﾊ": "ﾊﾞ", "ﾋ": "ﾋﾞ", "ﾌ": "ﾌﾞ", "ﾍ": "ﾍﾞ", "ﾎ": "ﾎﾞ", "ｳ": "ｳﾞ" };
const HAND_P = { "ﾊ": "ﾊﾟ", "ﾋ": "ﾋﾟ", "ﾌ": "ﾌﾟ", "ﾍ": "ﾍﾟ", "ﾎ": "ﾎﾟ" };

function toHalfWidth(raw) {
  let t = String(raw == null ? "" : raw);
  // Full-width ASCII block (！ .. ～) down by 0xFEE0, and the ideographic space.
  t = t.replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  t = t.replace(/\u3000/g, " ");
  // Full-width katakana (+ the combined dakuten/handakuten marks).
  t = t.replace(/[\u30A1-\u30F6\u30FD\u30FE]/g, ch => {
    const i = KATA_FULL.indexOf(ch);
    if (i >= 0) return KATA_HALF[i] || ch;
    return ch;
  });
  t = t.replace(/\u309B/g, "ﾞ").replace(/\u309C/g, "ﾟ");
  // Merge a separate dakuten/handakuten mark into the preceding half-width kana.
  t = t.replace(/([ｶ-ﾎｳﾜ])([ﾞﾟ])/g, (m, k, mark) => {
    if (mark === "ﾞ") return HAND[k] || m;
    return HAND_P[k] || m;
  });
  return t;
}

// One canonical form for every value that enters the master DB or is compared
// against it: half-width kana, trimmed, inner whitespace collapsed.
function normalizeDbValue(raw) {
  const half = toHalfWidth(raw);
  return half.replace(/\s+/g, " ").trim();
}
// Duplicate test ignores letter case; the stored spelling is kept as typed.
function dbKey(v) { return normalizeDbValue(v).toLowerCase(); }

// Count catalog (Shared Count Catalog) rows keep their five fields
// (category, name, spec1..3) in half-width katakana, exactly like every
// other master DB value. normalizeCatalogEntry is idempotent.
const CATALOG_VALUE_FIELDS = ["category", "name", "spec1", "spec2", "spec3"];
function normalizeCatalogEntry(entry) {
  if (!entry || typeof entry !== "object") return entry;
  const out = { ...entry };
  for (const f of CATALOG_VALUE_FIELDS) {
    if (typeof out[f] === "string") out[f] = normalizeDbValue(out[f]);
  }
  return out;
}

// Split a bulk paste: commas (both , and ，) or newlines separate values.
function splitDbBulk(raw) {
  return String(raw == null ? "" : raw)
    .split(/[,\uFF0C\r\n]+/)
    .map(v => normalizeDbValue(v))
    .filter(Boolean);
}

// Which item fields hold a value from each list. Mirrors what newWireItem and
// the rack builder actually write.
const DB_ITEM_FIELDS = {
  wireTypes: ["wireType", "extraWireType"],
  wireSizes: ["wireSize", "extraWireSize"],
  conduitTypes: ["conduitType"],
  rackSpecs: ["spec"],
  rackFittings: ["fitting"]
};
const DB_SELECT_IDS = {
  wireTypes: "selectWireType",
  wireSizes: "selectWireSize",
  conduitTypes: "selectConduitType",
  rackSpecs: "selectRackSpec",
  rackFittings: "selectRackFitting"
};

// Every item that references a value, counted the honest way: an item with the
// same value in two places counts once as a "line" but reports both slots.
function itemsUsingDbValue(field, value) {
  const want = dbKey(value);
  const hits = [];
  for (const item of state.project.items) {
    const slots = [];
    for (const f of DB_ITEM_FIELDS[field] || []) {
      if (f.startsWith("extra")) {
        // US-55: every secondary cable counts, not only the first one.
        const key = f === "extraWireType" ? "wireType" : f === "extraWireSize" ? "wireSize" : f;
        const extras = Array.isArray(item.extras) ? item.extras : [];
        for (let i = 0; i < extras.length; i++) {
          if (dbKey((extras[i] || {})[key]) === want) slots.push({ where: "extras", key, index: i });
        }
      } else if (dbKey(item[f]) === want) {
        slots.push({ where: "item", key: f });
      }
    }
    if (slots.length) hits.push({ item, slots });
  }
  return hits;
}

// Distinct values from a list that the current project still references.
function dbValuesInUse(field) {
  const out = new Set();
  for (const item of state.project.items) {
    for (const f of DB_ITEM_FIELDS[field] || []) {
      if (f.startsWith("extra")) {
        const key = f === "extraWireType" ? "wireType" : f === "extraWireSize" ? "wireSize" : f;
        const extras = Array.isArray(item.extras) ? item.extras : [];
        for (const ex of extras) {
          if (ex && ex[key]) out.add(ex[key]);
        }
      } else if (item[f]) {
        out.add(item[f]);
      }
    }
  }
  return [...out];
}

function commitMasterDb(pushed) {
  saveMasterDb();
  // Direct, not scheduled: US-52 tests and the user both read the list right
  // after the action returns, so a debounced render is not good enough.
  refreshMasterDbUI();
  afterChange();
  if (!pushed) pushUndo();
}

// US-52.4: rename a value everywhere it is used. Metres are never touched, so
// 実測長 / 立上り stay exactly as they were.
function renameDbValueEverywhere(field, oldValue, newValue) {
  let changed = 0;
  for (const hit of itemsUsingDbValue(field, oldValue)) {
    for (const slot of hit.slots) {
      if (slot.where === "item") hit.item[slot.key] = newValue;
      else if (hit.item.extras && hit.item.extras[slot.index]) hit.item.extras[slot.index][slot.key] = newValue;
    }
    hit.item.updatedAt = Date.now();
    changed++;
  }
  return changed;
}

// Confirmation for a rename that is already in use. Resolves to
// "all" | "list" | "cancel".
function askRetroApply(field, oldValue, newValue, usedBy) {
  const n = usedBy.length;
  return new Promise(resolve => {
    const host = document.createElement("div");
    host.className = "fixed inset-0 z-[80] bg-white/80 backdrop-blur-sm flex items-center justify-center p-4";
    host.innerHTML = `
      <div class="bg-white border border-violet-300 rounded-2xl w-full max-w-sm p-5 space-y-3 shadow-2xl text-gray-800">
        <h3 class="text-sm font-bold text-violet-300">ค่า "${escapeHtml(oldValue)}" ถูกใช้ใน ${n} เส้น</h3>
        <p class="text-xs leading-relaxed text-gray-300">
          ต้องการอัปเดตเส้นที่วาดไว้แล้วให้เป็น "<span class="text-violet-300 font-bold">${escapeHtml(newValue)}</span>" ด้วยหรือไม่<br>
          <span class="text-gray-400">ระยะเมตร (実測長 / 立上り) จะไม่เปลี่ยน</span>
        </p>
        <div class="flex flex-col gap-1.5 pt-1">
          <button type="button" data-act="all" class="px-3 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold">อัปเดตเส้นทั้งหมด (${n})</button>
          <button type="button" data-act="list" class="px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium">แก้เฉพาะรายการ</button>
          <button type="button" data-act="cancel" class="px-3 py-2 rounded-lg bg-gray-50 hover:bg-gray-100 text-gray-600 text-xs">ยกเลิก</button>
        </div>
      </div>`;
    document.body.appendChild(host);
    const done = (v) => { host.remove(); resolve(v); };
    host.querySelectorAll("[data-act]").forEach(b => {
      b.addEventListener("click", () => done(b.dataset.act));
    });
  });
}

// Confirmation before deleting a value that lines still use.
function askDeleteInUse(field, value, usedBy) {
  const n = usedBy.length;
  return new Promise(resolve => {
    const host = document.createElement("div");
    host.className = "fixed inset-0 z-[80] bg-white/80 backdrop-blur-sm flex items-center justify-center p-4";
    host.innerHTML = `
      <div class="bg-white border border-rose-300 rounded-2xl w-full max-w-sm p-5 space-y-3 shadow-2xl text-gray-800">
        <h3 class="text-sm font-bold text-rose-300">ลบ "${escapeHtml(value)}" หรือไม่</h3>
        <p class="text-xs leading-relaxed text-gray-300">
          ค่านี้ยังถูกใช้ใน <span class="text-rose-300 font-bold">${n} เส้น</span>
          เส้นที่วาดไว้จะยังคงข้อความเดิมไว้ (ไม่ถูกลบ) และช่องเลือกในแผงเดินสายจะไม่ว่าง
        </p>
        <div class="flex flex-col gap-1.5 pt-1">
          <button type="button" data-act="del" class="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold">ลบรายการออกจากฐานข้อมูล</button>
          <button type="button" data-act="cancel" class="px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs">ยกเลิก</button>
        </div>
      </div>`;
    document.body.appendChild(host);
    const done = (v) => { host.remove(); resolve(v); };
    host.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", () => done(b.dataset.act)));
  });
}

// US-52.1: the row becomes an input. Nothing is copied to the box above.
let inlineEdit = null;
function startInlineEdit(field, value) {
  if (inlineEdit) cancelInlineEdit();
  inlineEdit = { field, value };
  renderDbLists();
  const row = document.querySelector(`[data-db-row][data-db-value-row="${CSS.escape(value)}"][data-db-field="${field}"]`);
  const input = row && row.querySelector("[data-inline-input]");
  if (input) { input.focus(); input.select(); }
}
function cancelInlineEdit() {
  inlineEdit = null;
  renderDbLists();
}
async function commitInlineEdit(field, oldValue, rawValue) {
  const value = normalizeDbValue(rawValue);
  const current = state.masterDb[field] || [];
  if (!value) { cancelInlineEdit(); showToast("ค่าว่างไม่ถูกบันทึก", "warn"); return; }
  if (dbKey(value) === dbKey(oldValue)) { cancelInlineEdit(); return; }
  if (current.some(v => dbKey(v) === dbKey(value))) {
    showToast(`มีค่า "${value}" อยู่แล้ว`, "warn");
    return; // leave the row open so the typo can be fixed
  }
  const usedBy = itemsUsingDbValue(field, oldValue);
  let mode = "list";
  if (usedBy.length) {
    mode = await askRetroApply(field, oldValue, value, usedBy);
    if (mode === "cancel") return;
  }
  pushUndo();
  state.masterDb[field] = current.includes(oldValue)
    ? current.map(v => (v === oldValue ? value : v))
    : (current.some(v => dbKey(v) === dbKey(value)) ? current : [...current, value]);
  // A rename is an add of the new spelling plus a tombstone for the old one:
  // Sheets list tabs keep old rows, so the tombstone is what hides them on a
  // later pull (and stops the old value from reappearing on another device).
  state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === field && (d.k === oldValue || d.k === value)));
  state.masterDb.deletions.push({ f: field, k: oldValue, at: Date.now() });
  const mainSel = $(DB_SELECT_IDS[field] || "");
  if (mainSel && mainSel.value === oldValue) state.dbSelectDesired[field] = value;
  let touched = 0;
  if (mode === "all") touched = renameDbValueEverywhere(field, oldValue, value);
  inlineEdit = null;
  commitMasterDb(true);
  showToast(mode === "all" && touched
    ? `แก้ไข "${oldValue}" → "${value}" · อัปเดต ${touched} เส้น`
    : `แก้ไข "${oldValue}" → "${value}" (เฉพาะรายการ)`, "success");
}

// US-52.2 + 52.3: add many values in one go.
function addDbValuesBulk(field, raw) {
  const list = splitDbBulk(raw);
  if (!list.length) { showToast("ยังไม่มีค่าที่จะเพิ่ม", "warn"); return 0; }
  if (!Array.isArray(state.masterDb[field])) state.masterDb[field] = [];
  pushUndo();
  let added = 0, dup = 0;
  for (const v of list) {
    const cur = state.masterDb[field];
    if (cur.some(x => dbKey(x) === dbKey(v))) { dup++; continue; }
    cur.push(v);
    state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === field && dbKey(d.k) === dbKey(v)));
    added++;
  }
  commitMasterDb(true);
  const tail = dup ? ` (ข้ามซ้ำ ${dup})` : "";
  if (!added && dup === 1 && list.length === 1) showToast("มีค่านี้อยู่แล้ว", "warn");
  else showToast(added ? `เพิ่ม ${added} รายการ${tail}` : `ไม่มีรายการใหม่ (ซ้ำ ${dup})`, added ? "success" : "warn");
  return added;
}

// US-52.6: delete with a count warning, and never let a live item lose its
// text just because the list entry went away.
async function deleteDbValueSafe(field, value) {
  const usedBy = itemsUsingDbValue(field, value);
  if (usedBy.length) {
    const ans = await askDeleteInUse(field, value, usedBy);
    if (ans !== "del") return;
  } else if (!confirm(`ลบ "${value}" หรือไม่?`)) {
    return;
  }
  pushUndo();
  state.masterDb[field] = (state.masterDb[field] || []).filter(v => v !== value);
  state.masterDb.deletions.push({ f: field, k: value, at: Date.now() });
  keepingFallback(field, value);
  commitMasterDb(true);
  showToast(usedBy.length ? `ลบ "${value}" แล้ว · ${usedBy.length} เส้นยังคงค่าเดิม` : `ลบ "${value}" แล้ว`, "success");
}
// If the deleted value was the one selected in the wire panel, put it back in
// the dropdown so the current selection is never silently lost.
function keepingFallback(field, value) {
  const sel = {
    wireTypes: "selectWireType", wireSizes: "selectWireSize", conduitTypes: "selectConduitType",
    rackSpecs: "selectRackSpec", rackFittings: "selectRackFitting"
  }[field];
  const el = sel && $(sel);
  if (el && el.value === value) state.dbFallback = { ...(state.dbFallback || {}), [field]: value };
}

function addDbValue(field, value) {
  const v = normalizeDbValue(value);
  if (!v) return false;
  if (!Array.isArray(state.masterDb[field])) state.masterDb[field] = [];
  if (state.masterDb[field].some(x => dbKey(x) === dbKey(v))) { showToast("มีค่านี้อยู่แล้ว", "warn"); return false; }
  state.masterDb[field].push(v);
  state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === field && dbKey(d.k) === dbKey(v)));
  saveMasterDb();
  refreshMasterDbUI();
  return true;
}
function deleteDbValue(field, value) {
  state.masterDb[field] = (state.masterDb[field] || []).filter(v => v !== value);
  state.masterDb.deletions.push({ f: field, k: value, at: Date.now() });
  saveMasterDb();
  refreshMasterDbUI();
}
function rowHtml(field, value) {
  // US-52.1: when this row is the one being edited it renders as an input, in
  // place. The box above the list is never touched.
  const editing = inlineEdit && inlineEdit.field === field && inlineEdit.value === value;
  // Row height is fixed at 32px in both states so swapping into edit mode never
  // makes the list jump. Buttons are 28×28 so they are a real finger target.
  if (editing) {
    return `<div class="flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-violet-300 min-h-[32px]" data-db-row data-db-field="${field}" data-db-value-row="${escapeHtml(value)}">
      <input type="text" data-inline-input value="${escapeHtml(value)}" data-inline-box
        style="height:30px;font-size:16px;line-height:1.15"
        class="min-w-0 flex-1 px-1.5 rounded bg-white border border-gray-300 text-gray-900 font-gothic" />
      <button type="button" data-inline-ok title="บันทึก (Enter)"
        class="shrink-0 w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold">✓</button>
      <button type="button" data-inline-cancel title="ยกเลิก (Esc)"
        class="shrink-0 w-7 h-7 flex items-center justify-center rounded bg-gray-200 hover:bg-gray-300 text-gray-700 text-sm font-bold">✕</button>
    </div>`;
  }
  return `<div class="flex items-center justify-between gap-1 px-2 py-0.5 rounded bg-white border border-gray-300 min-h-[32px]" data-db-row data-db-field="${field}" data-db-value-row="${escapeHtml(value)}">
    <span class="truncate text-gray-200">${escapeHtml(value)}</span>
    <span class="flex items-center gap-1 shrink-0">
      <button type="button" class="w-7 h-7 flex items-center justify-center rounded hover:bg-sky-50 text-sky-700 hover:text-sky-800 text-sm" data-db-edit="${field}" data-db-value="${escapeHtml(value)}" title="แก้ไขในแถว">✏️</button>
      <button type="button" class="w-7 h-7 flex items-center justify-center rounded hover:bg-rose-50 text-rose-700 hover:text-rose-800 text-sm" data-db-del="${field}" data-db-value="${escapeHtml(value)}" title="ลบ">✕</button>
    </span>
  </div>`;
}
let editingDb = null;
function renderDbLists() {
  // Make sure the inline-edit boxes really are 30px / 16px even inside a
  // text-xs container. One style element, applied once.
  if (!document.getElementById("dbInlineSizes")) {
    const st = document.createElement("style");
    st.id = "dbInlineSizes";
    // Both states share one row height (32px content + 2px border) so opening
    // or closing the editor never shifts the list under the finger.
    st.textContent = "[data-inline-box]{height:30px!important;font-size:16px!important;line-height:1.15!important}"
      + "[data-inline-box],[data-db-row] button{min-width:28px}"
      + "[data-db-row]{height:34px;box-sizing:border-box}";
    document.head.appendChild(st);
  }
  const map = {
    wireTypes: "listWireTypesDb",
    wireSizes: "listWireSizesDb",
    conduitTypes: "listConduitTypesDb",
    rackSpecs: "listRackSpecsDb",
    rackFittings: "listRackFittingsDb"
  };
  for (const [field, id] of Object.entries(map)) {
    const el = $(id);
    if (!el) continue;
    const values = state.masterDb[field] || [];
    el.innerHTML = values.length
      ? values.map(v => rowHtml(field, v)).join("")
      : `<div class="text-[11px] text-gray-400 italic px-1">ยังไม่มีข้อมูล</div>`;
    el.querySelectorAll("[data-db-edit]").forEach(btn => {
      btn.addEventListener("click", () => startInlineEdit(field, btn.dataset.dbValue));
    });
    el.querySelectorAll("[data-db-del]").forEach(btn => {
      btn.addEventListener("click", () => { deleteDbValueSafe(field, btn.dataset.dbValue); });
    });
    // Double-click anywhere on the row (the text span included) starts editing.
    el.querySelectorAll("[data-db-row]").forEach(row => {
      row.addEventListener("dblclick", (ev) => {
        if (ev.target.closest("[data-inline-input],[data-inline-ok],[data-inline-cancel]")) return;
        startInlineEdit(field, row.dataset.dbValueRow);
      });
      const input = row.querySelector("[data-inline-input]");
      if (input) {
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); commitInlineEdit(field, row.dataset.dbValueRow, input.value); }
          else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancelInlineEdit(); }
        });
        input.addEventListener("blur", () => { /* stays open until ✓ / Esc so a mis-tap does not lose typing */ });
      }
      row.querySelector("[data-inline-ok]")?.addEventListener("click", () => {
        commitInlineEdit(field, row.dataset.dbValueRow, row.querySelector("[data-inline-input]").value);
      });
      row.querySelector("[data-inline-cancel]")?.addEventListener("click", () => cancelInlineEdit());
    });
  }
}
function startEditDbValue(field, value) {
  editingDb = { field, value };
  const input = {
    wireTypes: "inputNewWireTypeDb",
    wireSizes: "inputNewWireSizeDb",
    conduitTypes: "inputNewConduitTypeDb",
    rackSpecs: "inputNewRackSpecDb",
    rackFittings: "inputNewRackFittingDb"
  }[field];
  const inputEl = $(input);
  if (inputEl) { inputEl.value = value; inputEl.focus(); }
  showToast("แก้ไขค่าแล้วกดปุ่ม + เพื่อบันทึก", "info");
}
function saveDbValue(field, inputId) {
  const input = $(inputId);
  if (!input) return;
  const value = input.value.trim();
  if (!value) return;
  if (editingDb && editingDb.field === field) {
    const old = editingDb.value;
    if (value !== old) {
      if (state.masterDb[field].some(x => x !== old && dbKey(x) === dbKey(value))) { showToast("มีค่านี้อยู่แล้ว", "warn"); return; }
      state.masterDb[field] = state.masterDb[field].map(v => v === old ? value : v);
      state.masterDb.deletions.push({ f: field, k: old, at: Date.now() });
      const mainSel = $(DB_SELECT_IDS[field] || "");
      if (mainSel && mainSel.value === old) state.dbSelectDesired[field] = value;
      saveMasterDb();
      refreshMasterDbUI();
      showToast("แก้ไขค่าแล้ว", "success");
    }
    editingDb = null;
  } else {
    if (!addDbValue(field, value)) return;
  }
  input.value = "";
}
function refreshMasterDbUI(opts = {}) {
  if (!opts.skipLists) renderDbLists();
  renderMasterCatalogTable();
  refreshCatalogSelects();
  rebuildWirePresetSelects();
  rebuildRackSelects();
  refreshSpecEditorSelects();
}
// Rebuild the selected run's spec selects too, so values imported while a run
// is selected become usable immediately without reselecting the run.
function refreshSpecEditorSelects() {
  const wrap = $("itemSpecEditor");
  if (!wrap || wrap.classList.contains("hidden")) return;
  const item = typeof selectedItem === "function" ? selectedItem() : null;
  if (!item || !["wire", "riser", "rack"].includes(item.type)) return;
  const active = document.activeElement;
  wrap.__sig = "";
  // Do not steal focus from a field the user is editing right now.
  if (active && wrap.contains(active)) return;
  const prevForce = wrap.__force;
  wrap.__force = true;
  syncItemSpecEditor(item);
  wrap.__force = prevForce;
}
// One rebuild for every master-DB dropdown. US-52.6: a value removed from the
// list but still selected / still used by a line stays selectable (dbFallback +
// dbValuesInUse). A newly imported value becomes the selected value when the
// previous selection was only the untouched default.
function rebuildDbSelect(sel, list, field, opts = {}) {
  if (!sel) return;
  const source = Array.isArray(list) ? list : [];
  const prev = sel.value;
  const prevList = Array.isArray(sel.__dbList) ? sel.__dbList : null;
  const fb = state.dbFallback && state.dbFallback[field];
  const extra = [];
  if (prev !== "" && !source.includes(prev)) extra.push(prev);
  if (fb && !source.includes(fb) && fb !== prev) extra.push(fb);
  for (const v of dbValuesInUse(field)) {
    if (v && !source.includes(v) && !extra.includes(v) && v !== prev) extra.push(v);
  }
  const blankLabel = opts.blankLabel == null ? null : opts.blankLabel;
  const head = blankLabel != null ? `<option value="">${escapeHtml(blankLabel)}</option>` : "";
  const all = [...source, ...extra];
  sel.innerHTML = head + all.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
  const hasOption = (v) => all.includes(v) || (blankLabel != null && v === "");
  const prevSet = new Set(prevList || []);
  const newValues = prevList ? source.filter(v => !prevSet.has(v)) : [];
  const picked = sel.dataset.userPicked === "1";
  const desired = state.dbSelectDesired && state.dbSelectDesired[field];
  let chosen;
  if (desired != null && hasOption(desired)) {
    chosen = desired;
    delete state.dbSelectDesired[field];
    sel.dataset.userPicked = "1";
  } else if (hasOption(prev)) {
    const prevWasAuto = prevList && (prevList.includes(prev) || (blankLabel != null && prev === ""));
    if (!picked && newValues.length && prevWasAuto) chosen = newValues[newValues.length - 1];
    else chosen = prev;
  } else if (newValues.length) {
    chosen = newValues[newValues.length - 1];
  } else if (source.length) {
    chosen = source[0];
  } else if (blankLabel != null) {
    chosen = "";
  } else {
    chosen = extra[0] ?? "";
  }
  if (chosen !== undefined && hasOption(chosen)) sel.value = String(chosen);
  sel.__dbList = [...source];
}
function rebuildWirePresetSelects() {
  rebuildDbSelect($("selectWireType"), state.masterDb.wireTypes, "wireTypes");
  rebuildDbSelect($("selectWireSize"), state.masterDb.wireSizes, "wireSizes");
  rebuildDbSelect($("selectConduitType"), state.masterDb.conduitTypes, "conduitTypes");
}
function rebuildRackSelects() {
  rebuildDbSelect($("selectRackSpec"), state.masterDb.rackSpecs, "rackSpecs");
  rebuildDbSelect($("selectRackFitting"), state.masterDb.rackFittings, "rackFittings", { blankLabel: "-- ไม่มีข้อต่อ --" });
}

/* CSV helpers */
function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ""));
}
function handleFileText(file, cb) {
  const reader = new FileReader();
  reader.onload = () => cb(String(reader.result || ""));
  reader.readAsText(file, "utf-8");
}
function importCatalogCsv(file) {
  handleFileText(file, text => {
    const rows = parseCsv(text);
    let added = 0;
    for (const r of rows) {
      const [category = "", name = "", spec1 = "", spec2 = "", spec3 = ""] = r.map(v => v.trim());
      if (!name) continue;
      // Skip CSV header row if present
      if ((category === "工種" || category.toLowerCase() === "category") && (name === "名称" || name.toLowerCase() === "name")) continue;
      const norm = normalizeCatalogEntry({ category, name, spec1, spec2, spec3 });
      if (state.masterDb.catalog.some(c =>
        dbKey(c.name) === dbKey(norm.name) && dbKey(c.category) === dbKey(norm.category) &&
        dbKey(c.spec1) === dbKey(norm.spec1) && dbKey(c.spec2) === dbKey(norm.spec2) && dbKey(c.spec3) === dbKey(norm.spec3))) continue;
      state.masterDb.catalog.push({ id: uid("cat"), ...norm, updatedAt: Date.now() });
      added++;
    }
    sortCatalog();
    saveMasterDb(); refreshMasterDbUI();
    showToast(`นำเข้าอุปกรณ์ ${added} รายการ`, added ? "success" : "warn");
  });
}
function exportCatalogCsv() {
  // US-39: the file follows the same order as the table on screen.
  sortCatalog();
  const rows = [["工種", "名称", "仕様1", "仕様2", "仕様3"]];
  for (const c of state.masterDb.catalog) rows.push([c.category, c.name, c.spec1, c.spec2, c.spec3]);
  downloadBlob(new Blob(["\ufeff" + rows.map(r => r.map(csvEscape).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }), "catalog.csv");
}
function importWireCsv(file) {
  handleFileText(file, text => {
    const rows = parseCsv(text);
    let n = 0;
    const seen = {};
    for (const field of ["wireTypes", "wireSizes", "conduitTypes"]) {
      if (!Array.isArray(state.masterDb[field])) state.masterDb[field] = [];
      seen[field] = new Set(state.masterDb[field].map(dbKey));
    }
    for (const r of rows) {
      if ((r[0] === "電線種別" || String(r[0]).toLowerCase() === "wire type") && (r[1] === "サイズ" || String(r[1]).toLowerCase() === "size")) continue;
      [r[0], r[1], r[2]].forEach((v, i) => {
        const field = ["wireTypes", "wireSizes", "conduitTypes"][i];
        const val = String(v || "").trim();
        const key = dbKey(val);
        if (val && !seen[field].has(key)) {
          state.masterDb[field].push(val);
          seen[field].add(key);
          state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === field && dbKey(d.k) === key));
          n++;
        }
      });
    }
    saveMasterDb(); refreshMasterDbUI();
    showToast(`นำเข้าข้อมูลสาย/ท่อ ${n} ค่า`, n ? "success" : "warn");
  });
}
function exportWireCsv() {
  const max = Math.max(state.masterDb.wireTypes.length, state.masterDb.wireSizes.length, state.masterDb.conduitTypes.length);
  const rows = [["電線種別", "サイズ", "管種"]];
  for (let i = 0; i < max; i++) {
    rows.push([state.masterDb.wireTypes[i] || "", state.masterDb.wireSizes[i] || "", state.masterDb.conduitTypes[i] || ""]);
  }
  downloadBlob(new Blob(["\ufeff" + rows.map(r => r.map(csvEscape).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }), "wire_conduit.csv");
}
function importRackCsv(file) {
  handleFileText(file, text => {
    const rows = parseCsv(text);
    let n = 0;
    const seen = {
      rackSpecs: new Set((state.masterDb.rackSpecs || []).map(dbKey)),
      rackFittings: new Set((state.masterDb.rackFittings || []).map(dbKey))
    };
    const addImported = (field, raw) => {
      const val = String(raw || "").trim();
      const key = dbKey(val);
      if (!val || seen[field].has(key)) return;
      if (!Array.isArray(state.masterDb[field])) state.masterDb[field] = [];
      state.masterDb[field].push(val);
      seen[field].add(key);
      state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === field && dbKey(d.k) === key));
      n++;
    };
    for (const r of rows) {
      const spec = String(r[0] || "").trim();
      const fit = String(r[1] || "").trim();
      if ((spec === "ﾗｯｸ種別・幅" || spec === "ラック種別・幅" || spec.toLowerCase() === "rack spec") && (fit === "継手・ﾌｨｯﾃｨﾝｸﾞ" || fit === "継手・フィッティング" || fit.toLowerCase() === "fitting")) continue;
      addImported("rackSpecs", spec);
      addImported("rackFittings", fit);
    }
    saveMasterDb(); refreshMasterDbUI();
    showToast(`นำเข้าข้อมูลราง/ข้อต่อ ${n} ค่า`, n ? "success" : "warn");
  });
}
function exportRackCsv() {
  const max = Math.max(state.masterDb.rackSpecs.length, state.masterDb.rackFittings.length);
  const rows = [["ﾗｯｸ種別・幅", "継手・ﾌｨｯﾃｨﾝｸﾞ"]];
  for (let i = 0; i < max; i++) rows.push([state.masterDb.rackSpecs[i] || "", state.masterDb.rackFittings[i] || ""]);
  downloadBlob(new Blob(["\ufeff" + rows.map(r => r.map(csvEscape).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }), "rack_fittings.csv");
}

/* ------------------------------------------------------------------ *
 * 5. Project, systems & site areas
 * ------------------------------------------------------------------ */
function refreshProjectUI() {
  const hp = $("headerProjectName");
  if (hp) hp.textContent = state.project.name || "โครงการใหม่";
  const sel = $("selectActiveSystem");
  if (sel) {
    sel.innerHTML = state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    if (!state.project.systems.includes(state.project.activeSystem)) state.project.activeSystem = state.project.systems[0] || "";
    sel.value = state.project.activeSystem;
  }
  refreshAreaSelects();
  renderManageSystems();
  renderSavedProjects();
  renderHiroishoFilters();
  const nameInput = $("newProjectNameInput");
  if (nameInput && !nameInput.value) nameInput.value = "";
}
function refreshAreaSelects() {
  const { buildings, floors, zones } = state.project.areas;
  const fill = (sel, values, placeholder, value) => {
    if (!sel) return;
    sel.innerHTML = `<option value="">${placeholder}</option>` +
      values.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
    sel.value = value && values.includes(value) ? value : "";
  };
  fill($("selectSiteBuilding"), buildings, "棟 (ว่าง)", state.project.activeArea.building);
  fill($("selectSiteFloor"), floors, "階 (ว่าง)", state.project.activeArea.floor);
  fill($("selectSiteZone"), zones, "区分け (ว่าง)", state.project.activeArea.zone);
  fill($("editSelBuilding"), buildings, "棟", state.project.activeArea.building);
  fill($("editSelFloor"), floors, "階", state.project.activeArea.floor);
  fill($("editSelZone"), zones, "区分け", state.project.activeArea.zone);
  fill($("bulkEditBuilding"), buildings, "棟", state.project.activeArea.building);
  fill($("bulkEditFloor"), floors, "階", state.project.activeArea.floor);
  fill($("bulkEditZone"), zones, "区分け", state.project.activeArea.zone);
  const fillSystem = (sel, keepPlaceholder) => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = `<option value="">${keepPlaceholder || "— ไม่ระบุระบบ —"}</option>` +
      state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    const keep = prev || "";
    sel.value = keep === "" || state.project.systems.includes(keep) ? keep : "";
  };
  fillSystem($("editSelSystem"));
  fillSystem($("bulkEditSystem"), "— คงระบบเดิม —");
  renderAreaLists();
  updatePageFloorHint();
}
function activeAreaLabel(area) {
  return [area?.building, area?.floor, area?.zone].filter(Boolean).join(" / ") || "-";
}
function renderAreaLists() {
  const list = (id, values, field, placeholder) => {
    const el = $(id);
    if (!el) return;
    el.innerHTML = values.length
      ? values.map(v => `<div class="flex items-center justify-between gap-1 px-2 py-1 rounded bg-white border border-gray-300">
          <span class="truncate text-gray-200">${escapeHtml(v)}</span>
          <button type="button" class="shrink-0 text-rose-400 hover:text-rose-300" data-area-del="${field}" data-area-value="${escapeHtml(v)}">✕</button>
        </div>`).join("")
      : `<div class="text-[10px] text-gray-400 italic">${placeholder}</div>`;
    el.querySelectorAll("[data-area-del]").forEach(btn => {
      btn.addEventListener("click", () => removeAreaValue(field, btn.dataset.areaValue));
    });
  };
  list("listBuildings", state.project.areas.buildings, "buildings", "ยังไม่มีอาคาร");
  list("listFloors", state.project.areas.floors, "floors", "ยังไม่มีชั้น");
  list("listZones", state.project.areas.zones, "zones", "ยังไม่มีพื้นที่");
}
function addAreaValue(field, value) {
  const v = value.trim();
  if (!v) return;
  if (!state.project.areas[field].includes(v)) {
    state.project.areas[field].push(v);
    schedulePersist();
  }
  refreshAreaSelects();
}
function removeAreaValue(field, value) {
  state.project.areas[field] = state.project.areas[field].filter(v => v !== value);
  for (const key of Object.keys(state.project.activeArea)) {
    if (state.project.activeArea[key] === value) state.project.activeArea[key] = "";
  }
  schedulePersist();
  refreshAreaSelects();
}
function renderManageSystems() {
  const el = $("manageSystemsList");
  if (!el) return;
  el.innerHTML = state.project.systems.map(s => `
    <div class="flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg bg-gray-50 border border-gray-200">
      <span class="text-xs text-gray-200">${escapeHtml(s)}</span>
      <button type="button" class="text-rose-400 hover:text-rose-300 text-xs" data-sys-del="${escapeHtml(s)}" ${state.project.systems.length <= 1 ? "disabled" : ""}>ลบ</button>
    </div>`).join("");
  el.querySelectorAll("[data-sys-del]").forEach(btn => {
    btn.addEventListener("click", () => {
      const s = btn.dataset.sysDel;
      if (state.project.systems.length <= 1) return;
      state.project.systems = state.project.systems.filter(x => x !== s);
      if (state.project.activeSystem === s) state.project.activeSystem = state.project.systems[0];
      refreshProjectUI();
      schedulePersist();
    });
  });
}
function addSystem(name, inputId) {
  const v = name.trim();
  if (!v) { showToast("กรุณาพิมพ์ชื่อระบบงานก่อน", "warn"); return; }
  if (state.project.systems.includes(v)) { showToast("ระบบงานนี้มีอยู่แล้ว", "warn"); return; }
  state.project.systems.push(v);
  if (inputId) $(inputId).value = "";
  refreshProjectUI();
  schedulePersist();
}
function renderSavedProjects() {
  const body = $("savedProjectsTableBody");
  if (!body) return;
  const list = readJSON("hiroisho_saved_projects", []);
  if (!list.length) {
    body.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-gray-400">ยังไม่มีโครงการที่บันทึกไว้</td></tr>`;
    return;
  }
  body.innerHTML = list.map(p => `
    <tr class="hover:bg-gray-100">
      <td class="py-2 px-3 text-gray-900 font-semibold">${escapeHtml(p.name)}</td>
      <td class="py-2 px-3 text-center text-gray-700">${p.password ? "🔒" : "—"}</td>
      <td class="py-2 px-3 text-gray-400">${escapeHtml((p.systems || []).join(", "))}</td>
      <td class="py-2 px-3 text-center font-mono text-gray-700">${p.pdfCount || 0}</td>
      <td class="py-2 px-3 text-gray-400">${new Date(p.updatedAt || 0).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" })}</td>
      <td class="py-2 px-3 text-right whitespace-nowrap">
        <button type="button" class="px-2 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1" data-proj-open="${p.id}"><i data-lucide="folder-open" class="w-3 h-3"></i>เปิด</button>
        <button type="button" class="px-2 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white inline-flex items-center gap-1" data-proj-del="${p.id}" title="ลบโครงการ"><i data-lucide="trash-2" class="w-3 h-3"></i>ลบ</button>
      </td>
    </tr>`).join("");
  if (window.lucide?.createIcons) window.lucide.createIcons();
  body.querySelectorAll("[data-proj-open]").forEach(btn => {
    btn.addEventListener("click", () => openSavedProject(btn.dataset.projOpen));
  });
  body.querySelectorAll("[data-proj-del]").forEach(btn => {
    btn.addEventListener("click", () => requestDeleteProject(btn.dataset.projDel));
  });
}
async function openSavedProject(id, dataOverride = null) {
  const list = readJSON("hiroisho_saved_projects", []);
  const entry = dataOverride ? { data: dataOverride } : list.find(p => p.id === id);
  let data = dataOverride || readJSON("hiroisho_proj_" + id, null) || entry?.data || null;
  if (!data && state.project.id === id) data = state.project;
  if (!data) { showToast("ไม่พบข้อมูลโครงการ", "error"); return; }
  state.project = { ...freshProject(), ...JSON.parse(JSON.stringify(data)) };
  state.project.areas = { buildings: [], floors: [], zones: [], ...(state.project.areas || {}) };
  state.project.activeArea = { building: "", floor: "", zone: "", ...(state.project.activeArea || {}) };
  state.project.items = normalizeCountItemShapes(Array.isArray(state.project.items) ? state.project.items : []);
  state.project.pdfs = Array.isArray(state.project.pdfs) ? state.project.pdfs : [];
  state.project.annotations = Array.isArray(state.project.annotations) ? state.project.annotations : [];
  // Tag plate opacity is a browser-wide latest-use preference, not an old
  // per-project lock: keep the current remembered value instead of reviving
  // an outdated project's tagPlateAlpha. The project copy only mirrors it.
  state.project.tagPlateAlpha = state.tagPlateAlpha;
  syncTagPlateUI();
  state.selectedAnnotId = null;
  state.selectedId = null;
  state.pdfDocs.clear();
  clearPdfResourceDiagnostics();
  state.history.undo = []; state.history.redo = [];
  closeModal("modalProjects");
  refreshProjectUI();
  await loadPdfFromIdbIfNeeded(currentPdf());
  await renderPdfPage();
  renderAll();
  showToast(`เปิดโครงการ "${state.project.name}"`, "success");
}
function requestDeleteProject(id) {
  const list = readJSON("hiroisho_saved_projects", []);
  const entry = list.find(p => p.id === id);
  if (!entry) return;
  if (!entry.password) {
    if (!confirm(`ลบโครงการ "${entry.name}" หรือไม่?`)) return;
    deleteSavedProject(id);
    return;
  }
  state.pendingDelete = id;
  $("pwdConfirmTitle").textContent = "ยืนยันรหัสผ่านเพื่อลบโครงการ";
  $("pwdConfirmDesc").textContent = `โครงการ "${entry.name}" ตั้งรหัสผ่านไว้ กรุณากรอกรหัสเพื่อลบ`;
  $("pwdConfirmInputGroup").classList.remove("hidden");
  $("pwdConfirmInput").value = "";
  openModal("modalPasswordConfirm");
  $("pwdConfirmInput").focus();
}
function deleteSavedProject(id) {
  const list = readJSON("hiroisho_saved_projects", []).filter(p => p.id !== id);
  writeJSON("hiroisho_saved_projects", list);
  try { localStorage.removeItem("hiroisho_proj_" + id); } catch (_) {}
  if (state.project.id === id) {
    localStorage.removeItem("hiroisho_project");
    state.project = freshProject();
    state.pdfDocs.clear();
    clearPdfResourceDiagnostics();
    refreshProjectUI();
    renderPdfPage();
  }
  renderSavedProjects();
  showToast("ลบโครงการแล้ว", "success");
}
function confirmPasswordDelete() {
  const list = readJSON("hiroisho_saved_projects", []);
  const entry = list.find(p => p.id === state.pendingDelete);
  if (!entry) { closeModal("modalPasswordConfirm"); return; }
  if ($("pwdConfirmInput").value !== (entry.password || "")) {
    showToast("รหัสผ่านไม่ถูกต้อง", "error");
    return;
  }
  closeModal("modalPasswordConfirm");
  deleteSavedProject(entry.id);
  state.pendingDelete = null;
}
function updatePageFloorHint() {
  const pdf = currentPdf();
  const hint = $("pageFloorHintText");
  const suggestBtn = $("btnUseSuggestedFloor");
  const forgetBtn = $("btnForgetPageFloor");
  if (!hint) return;
  if (!pdf) {
    hint.textContent = "ชั้นของหน้านี้: -";
    suggestBtn?.classList.add("hidden");
    forgetBtn?.classList.add("hidden");
    return;
  }
  const saved = pdf.pageFloors?.[pageNumber()] || "";
  hint.textContent = `ชั้นของหน้านี้: ${saved || "ยังไม่กำหนด"}`;
  const suggested = suggestFloorFromName(pdf.name);
  if (suggested && suggested !== saved) {
    suggestBtn.textContent = `ใช้ ${suggested}`;
    suggestBtn.dataset.floor = suggested;
    suggestBtn.classList.remove("hidden");
  } else {
    suggestBtn.classList.add("hidden");
  }
  forgetBtn.classList.toggle("hidden", !saved);
}
function suggestFloorFromName(name) {
  const s = String(name || "");
  let m = s.match(/(\d+)\s*階/);
  if (m) return `${m[1]}F`;
  m = s.match(/(\d+)\s*F(?![A-Za-z])/i);
  if (m) return `${m[1]}F`;
  if (/地下|B1/i.test(s)) return "B1F";
  if (/屋上|RF/i.test(s)) return "RF";
  return "";
}
function rememberPageFloor(floor) {
  const pdf = currentPdf();
  if (!pdf) return;
  pdf.pageFloors = pdf.pageFloors || {};
  if (floor) pdf.pageFloors[pageNumber()] = floor;
  else delete pdf.pageFloors[pageNumber()];
  schedulePersist();
  updatePageFloorHint();
}

/* ------------------------------------------------------------------ *
 * 6. PDF loading and rendering
 * ------------------------------------------------------------------ */
function rebuildPdfSelect() {
  const sel = $("selectActivePdf");
  if (!sel) return;
  sel.innerHTML = state.project.pdfs.length
    ? state.project.pdfs.map(p => `<option value="${p.id}">${escapeHtml(p.name)}${p.rev ? ` [Rev.${p.rev}]` : ""}</option>`).join("")
    : `<option value="">-- ยังไม่มีไฟล์ PDF --</option>`;
  if (currentPdf()) sel.value = currentPdf().id;
  const pageInput = $("pageInput");
  const total = $("pageTotalText");
  if (pageInput) {
    pageInput.disabled = !currentPdf();
    pageInput.value = pageNumber();
  }
  if (total) total.textContent = `/${currentPdf()?.pageCount || 0}`;
}
function syncScaleSelect() {
  const sel = $("selectPageScale");
  if (!sel) return;
  const pdf = currentPdf();
  const scale = pdf?.scales?.[pageNumber()] || 100;
  const known = ["50", "100", "150", "200", "250", "300"];
  if (known.includes(String(scale))) {
    sel.value = String(scale);
  } else {
    setSelectValue(sel, String(scale));
  }
}
/* ------------------------------------------------------------------ *
 * US-62 — local pdf.js font assets & failure diagnostics
 *
 * pdf.js silently drops glyphs when a CID CMap or a standard font file cannot
 * be fetched (a non-embedded MS-Gothic page loses whole lines and leaves only
 * their frames). The worker, CMaps and standard fonts now come from this
 * app's vendor/ folder; the factories below fetch them on the main thread,
 * record every failure in state.pdfFontDiagnostics and drive the in-flow Thai
 * warning strip. A successful fetch of the same resource marks its entries
 * recovered and hides the strip again. Benign system-font substitution
 * warnings ("Cannot load system font") are not asset failures and never
 * raise the strip by themselves.
 * ------------------------------------------------------------------ */
function configurePdfJs() {
  if (window.pdfjsLib?.GlobalWorkerOptions) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  }
}
configurePdfJs();

function pdfResourceKey(pdfId, type, name) {
  return `${pdfId || ""}|${type}|${name}`;
}
function pdfAssetRelativePath(type, name) {
  return type === "cmap"
    ? `${PDFJS_VENDOR_REL}cmaps/${name}.bcmap`
    : `${PDFJS_VENDOR_REL}standard_fonts/${name}`;
}
function recordPdfFontAssetError({ pdfId = null, fileName = null, resourceType, resourceName, message, page = null }) {
  const now = Date.now();
  const pageNo = Number(page) > 0 ? Number(page) : null;
  const name = resourceName || "(unknown)";
  const key = pdfResourceKey(pdfId, resourceType, name);
  const dismissed = (state.pdfWarningDismissedKeys || []).includes(key);
  const list = state.pdfFontDiagnostics || (state.pdfFontDiagnostics = []);
  let entry = list.find(d => d.pdfId === pdfId && d.resourceType === resourceType && d.resourceName === name && d.page === pageNo);
  if (entry) {
    entry.count = (entry.count || 1) + 1;
    entry.timestamp = now;
    entry.at = new Date(now).toISOString();
    entry.message = String(message || "");
    entry.recovered = false;
    entry.recoveredAt = null;
    if (dismissed) { entry.dismissed = true; entry.status = "dismissed"; }
    else if (!entry.dismissed) { entry.status = "active"; }
  } else {
    entry = {
      id: `pdfdiag_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: now,
      at: new Date(now).toISOString(),
      pdfId: pdfId || null,
      fileName: fileName || null,
      page: pageNo,
      resourceType,
      resourceName: name,
      resourcePath: pdfAssetRelativePath(resourceType, name),
      message: String(message || ""),
      recovered: false,
      recoveredAt: null,
      dismissed,
      status: dismissed ? "dismissed" : "active",
      count: 1
    };
    list.push(entry);
    while (list.length > PDF_FONT_DIAG_LIMIT) list.shift();
  }
  syncPdfResourceWarning();
  return entry;
}
function recordPdfFontAssetSuccess({ pdfId = null, resourceType, resourceName }) {
  const now = Date.now();
  let changed = false;
  for (const d of state.pdfFontDiagnostics || []) {
    if (d.pdfId !== pdfId || d.resourceType !== resourceType || d.resourceName !== resourceName) continue;
    if (d.status === "recovered" && d.recovered) continue;
    d.recovered = true;
    d.recoveredAt = new Date(now).toISOString();
    d.status = "recovered";
    changed = true;
  }
  if (changed || state.pdfWarningVisible) syncPdfResourceWarning();
}
function activePdfResourceWarnings() {
  const pdfId = currentPdf()?.id || null;
  const dismissed = new Set(state.pdfWarningDismissedKeys || []);
  return (state.pdfFontDiagnostics || []).filter(d =>
    d.pdfId === pdfId && d.status === "active" && !d.recovered && !d.dismissed &&
    !dismissed.has(pdfResourceKey(d.pdfId, d.resourceType, d.resourceName)));
}
function showPdfResourceWarning() {
  const el = $("pdfResourceWarning");
  if (!el) return;
  if (el.classList.contains("hidden")) {
    el.classList.remove("hidden");
    if (window.lucide?.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
  }
  state.pdfWarningVisible = true;
}
function hidePdfResourceWarning() {
  const el = $("pdfResourceWarning");
  if (el) el.classList.add("hidden");
  state.pdfWarningVisible = false;
}
function syncPdfResourceWarning() {
  if (activePdfResourceWarnings().length) showPdfResourceWarning();
  else hidePdfResourceWarning();
}
function dismissPdfResourceWarning({ restoreFocus = true } = {}) {
  const now = Date.now();
  const active = activePdfResourceWarnings();
  for (const d of active) {
    d.dismissed = true;
    d.dismissedAt = new Date(now).toISOString();
    if (!d.recovered) d.status = "dismissed";
    const key = pdfResourceKey(d.pdfId, d.resourceType, d.resourceName);
    if (!state.pdfWarningDismissedKeys.includes(key)) state.pdfWarningDismissedKeys.push(key);
  }
  hidePdfResourceWarning();
  if (restoreFocus) {
    // No dedicated "open PDF" button exists in the app bar; hand focus to the
    // canvas workspace without starting any render or gesture.
    const target = $("btnOpenPdfFiles") || $("canvasWorkspace");
    if (target) {
      if (target.id === "canvasWorkspace" && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      if (typeof target.focus === "function") { try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); } }
    }
  }
  return active.length;
}
function clearPdfResourceDiagnostics() {
  state.pdfFontDiagnostics = [];
  state.pdfWarningDismissedKeys = [];
  hidePdfResourceWarning();
}
function bindPdfResourceWarningUI() {
  const btn = $("btnDismissPdfResourceWarning");
  if (!btn || btn.__pdfWarnBound) return;
  btn.__pdfWarnBound = true;
  btn.addEventListener("click", () => dismissPdfResourceWarning({ restoreFocus: true }));
}
// Custom main-thread factories keep useWorkerFetch=false (as in s60) but
// fetch the bundled files directly so failures never disappear silently.
function makeLocalPdfFactories(pdf) {
  const fixedPdfId = pdf?.id || null;
  const fixedFileName = pdf?.name || null;
  // A document opened while importing has no id yet (openPdfDocWithPassword
  // runs before the project record exists), so resolve the active PDF at fetch
  // time when the creation-time id is null. The active project PDF is always
  // the one whose pages are being rendered.
  const activePdfId = () => fixedPdfId || currentPdf()?.id || null;
  const context = () => {
    const id = activePdfId();
    const cur = currentPdf();
    return {
      pdfId: id,
      fileName: fixedFileName || cur?.name || null,
      page: cur?.id === id ? pageNumber() : null
    };
  };
  class LocalCMapReaderFactory {
    constructor({ baseUrl = null, isCompressed = true } = {}) {
      this.baseUrl = baseUrl;
      this.isCompressed = isCompressed;
    }
    async fetch({ name } = {}) {
      if (!this.baseUrl) {
        const msg = 'The CMap "baseUrl" parameter must be specified, ensure that the "cMapUrl" and "cMapPacked" API parameters are provided.';
        recordPdfFontAssetError({ ...context(), resourceType: "cmap", resourceName: name || "(unknown)", message: msg });
        throw new Error(msg);
      }
      if (!name) throw new Error("CMap name must be specified.");
      const url = `${this.baseUrl}${name}${this.isCompressed ? ".bcmap" : ""}`;
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`);
        const data = new Uint8Array(await response.arrayBuffer());
        recordPdfFontAssetSuccess({ pdfId: activePdfId(), resourceType: "cmap", resourceName: name });
        return { cMapData: data, compressionType: this.isCompressed ? 1 : 0 };
      } catch (err) {
        recordPdfFontAssetError({ ...context(), resourceType: "cmap", resourceName: name, message: err?.message || String(err) });
        throw new Error(`Unable to load ${this.isCompressed ? "binary " : ""}CMap at: ${url}`);
      }
    }
  }
  class LocalStandardFontDataFactory {
    constructor({ baseUrl = null } = {}) {
      this.baseUrl = baseUrl;
    }
    async fetch({ filename } = {}) {
      if (!this.baseUrl) {
        const msg = 'The standard font "baseUrl" parameter must be specified, ensure that the "standardFontDataUrl" API parameter is provided.';
        recordPdfFontAssetError({ ...context(), resourceType: "standardFont", resourceName: filename || "(unknown)", message: msg });
        throw new Error(msg);
      }
      if (!filename) throw new Error("Font filename must be specified.");
      const url = `${this.baseUrl}${filename}`;
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`);
        const data = new Uint8Array(await response.arrayBuffer());
        recordPdfFontAssetSuccess({ pdfId: activePdfId(), resourceType: "standardFont", resourceName: filename });
        return data;
      } catch (err) {
        recordPdfFontAssetError({ ...context(), resourceType: "standardFont", resourceName: filename, message: err?.message || String(err) });
        throw new Error(`Unable to load font data at: ${url}`);
      }
    }
  }
  return { CMapReaderFactory: LocalCMapReaderFactory, StandardFontDataFactory: LocalStandardFontDataFactory };
}
function pdfSourceOptions(pdf, extra = {}) {
  return {
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONTS_URL,
    useSystemFonts: true,
    disableFontFace: false,
    isEvalSupported: false,
    useWorkerFetch: false,
    ...makeLocalPdfFactories(pdf),
    ...extra
  };
}
async function failedPdfFontAssetsReachable(pdf) {
  const failed = new Map();
  for (const d of state.pdfFontDiagnostics || []) {
    if (d.pdfId !== pdf.id || d.recovered) continue;
    failed.set(d.resourcePath, d);
  }
  if (!failed.size) return false;
  for (const d of failed.values()) {
    const assetRel = d.resourceType === "cmap" ? `cmaps/${d.resourceName}.bcmap` : `standard_fonts/${d.resourceName}`;
    const url = new URL(assetRel, PDFJS_VENDOR_BASE).href;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return false;
    } catch (_) {
      return false;
    }
  }
  return true;
}
async function getPdfDoc(pdf) {
  if (!pdf) return null;
  if (state.pdfDocs.has(pdf.id)) {
    // US-62: after a CMap/standard-font failure pdf.js keeps the ErrorFont in
    // the open document, so restoring the file and navigating would still show
    // the blank frame and the stale warning. When every failed bundled asset
    // is reachable again, rebuild the document from the original bytes; the
    // successful factory fetch marks the diagnostics recovered and hides the
    // strip, and the re-render draws the text that was missing.
    if (await failedPdfFontAssetsReachable(pdf)) state.pdfDocs.delete(pdf.id);
    else return state.pdfDocs.get(pdf.id);
  }
  let bytes = null;
  if (pdf.__bytes) bytes = pdf.__bytes;
  else if (pdf.data) bytes = bytesFromB64(pdf.data);
  else bytes = await idbGetPdf(pdf.id);
  if (!bytes) return null;
  if (!window.pdfjsLib) throw new Error("ยังโหลด pdf.js ไม่สำเร็จ กรุณาตรวจสอบโฟลเดอร์ vendor/pdfjs/3.11.174 ให้ติดตั้งครบ");
  configurePdfJs();
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), ...pdfSourceOptions(pdf) }).promise;
  state.pdfDocs.set(pdf.id, doc);
  return doc;
}
async function pdfBytes(pdf) {
  if (!pdf) return null;
  await loadPdfFromIdbIfNeeded(pdf);
  let bytes = pdf.__bytes || (pdf.data ? bytesFromB64(pdf.data) : null);
  if (!bytes || !bytes.byteLength) bytes = await idbGetPdf(pdf.id);
  if (bytes && bytes.byteLength) pdf.__bytes = bytes;
  return bytes && bytes.byteLength ? bytes : null;
}
async function loadPdfFromIdbIfNeeded(pdf) {
  if (!pdf || state.pdfDocs.has(pdf.id)) return;
  if (!pdf.__bytes && !pdf.data) {
    const bytes = await idbGetPdf(pdf.id);
    if (bytes) pdf.__bytes = bytes;
  }
}
// A drawing file that needs a password used to be dropped silently: pdf.js
// rejects it inside getDocument, the catch only logged to the console and the
// file never appeared in the list. Ask for the password and retry instead.
async function openPdfDocWithPassword(bytes, name) {
  // pdf.js transfers (detaches) the buffer it is given, so every attempt needs
  // its own fresh copy or the retry fails with "ArrayBuffer is detached".
  const makeData = () => bytes.slice();
  // US-62: use the same bundled CMap/font options on the first open and every
  // password retry so encrypted drawings render their non-embedded fonts too.
  const sourcePdf = { id: null, name: name || null };
  try {
    return await pdfjsLib.getDocument({ data: makeData(), ...pdfSourceOptions(sourcePdf) }).promise;
  } catch (err) {
    if (err?.name !== "PasswordException") throw err;
    for (let attempt = 0; attempt < 3; attempt++) {
      const pwd = window.prompt(`ไฟล์ "${name}" ถูกล็อกด้วยรหัสผ่าน\nกรุณากรอกรหัสผ่านเพื่อเปิดไฟล์`);
      if (pwd === null) throw new Error("ยกเลิกการเปิดไฟล์ที่ถูกล็อก");
      if (pwd === "") continue;
      try {
        return await pdfjsLib.getDocument({ data: makeData(), ...pdfSourceOptions(sourcePdf, { password: pwd }) }).promise;
      } catch (err2) {
        if (err2?.name !== "PasswordException") throw err2;
        if (attempt === 2) throw new Error("รหัสผ่านไม่ถูกต้อง (ลองครบ 3 ครั้งแล้ว)");
      }
    }
    throw new Error("รหัสผ่านไม่ถูกต้อง");
  }
}
async function addPdfFiles(fileList, { revision = false } = {}) {
  const files = [...fileList].filter(f => f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name)));
  if (!files.length) return;
  if (revision && !currentPdf()) {
    showToast("ยังไม่มีไฟล์ที่ต้องการอัปเดตแบบแก้ไข", "warn");
    return;
  }
  const target = revision ? currentPdf() : null;
  // Keep the outgoing page's zoom before an added PDF becomes the active one.
  if (!revision) rememberCurrentZoomPreset();
  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!window.pdfjsLib) throw new Error("pdf.js ยังโหลดไม่เสร็จ");
      // Files with a password are opened through a prompt instead of failing.
      const doc = await openPdfDocWithPassword(bytes, file.name);
      if (revision && target) {
        state.pdfDocs.delete(target.id);
        target.name = file.name;
        target.pageCount = doc.numPages;
        target.rev = (target.rev || 0) + 1;
        target.__bytes = bytes;
        await idbPutPdf(target.id, bytes);
        state.pdfDocs.set(target.id, doc);
        showToast(`อัปเดตแบบแก้ไข Rev.${target.rev} แล้ว (รายการเดิมยังอยู่ครบ)`, "success");
      } else {
        const id = uid("pdf");
        const rec = {
          id,
          name: file.name,
          pageCount: doc.numPages,
          rev: 0,
          scales: {},
          pageFloors: {},
          __bytes: bytes
        };
        state.project.pdfs.push(rec);
        state.project.activePdfId = id;
        state.project.activePage = 1;
        state.pdfDocs.set(id, doc);
        await idbPutPdf(id, bytes);
      }
    } catch (e) {
      console.error(e);
      const why = e?.name === "InvalidPDFException" ? "ไฟล์เสียหายหรือไม่ใช่ PDF ที่สมบูรณ์"
        : e?.name === "PasswordException" ? "ไฟล์ถูกล็อกด้วยรหัสผ่าน"
        : (e?.message || String(e));
      showToast(`เปิดไฟล์ "${file.name}" ไม่สำเร็จ: ${why}`, "error");
    }
  }
  rebuildPdfSelect();
  syncScaleSelect();
  schedulePersist();
  // A new PDF has no preset yet (fits); a revision restores the page's view.
  await renderPdfPage(false);
  renderAll();
}
/* ------------------------------------------------------------------ *
 * View-window rendering
 *
 * Earlier builds rasterised the whole PDF page (and the whole overlay)
 * into one giant canvas and let CSS scale it. An A1 drawing at 2x is
 * 40-60 million pixels, so Chrome had to re-raster that giant bitmap on
 * every pan and zoom step: the page froze for a second or more and
 * showed "Page Unresponsive".
 *
 * Now only the part of the page that is on screen is rasterised, at
 * roughly one screen worth of pixels. Panning just translates a small
 * layer, zooming stays smooth, and the drawing is re-rendered crisply
 * for the new view whenever the user stops moving. The overlay canvas
 * uses the same window, so its fill cost is one screen too instead of
 * the whole sheet.
 * ------------------------------------------------------------------ */
const MAX_CANVAS_PIXELS = 9e6;   // hard budget for one canvas
const MAX_CANVAS_DIM = 4096;     // keeps every canvas GPU/texture friendly
const VIEW_PAD = 0.35;           // extra page area rendered around the view
// The user can ask for up to 4x PDF quality; on a retina screen that is 8
// device pixels per page pixel. The view bitmap gets its own larger budget so
// the 3x/4x choices actually take effect instead of being clipped to the
// cheaper overlay-canvas limits.
const MAX_DETAIL = 8;
const PDF_VIEW_MAX_PIXELS = 36e6;
const PDF_VIEW_MAX_DIM = 8192;
const MIN_DETAIL = 1;      // never cheaper than 1:1 page pixels
// First pass shown as soon as possible: roughly one screen of pixels, so a
// large sheet opens in a fraction of the time. A sharp pass follows once the
// user stops moving.
const COARSE_PIXELS = 2.2e6;
const COARSE_DIM = 2048;
// A window that is already sharper than this (device pixels per page pixel)
// does not need re-drawing when the user zooms out or pans a little.
const DETAIL_SLACK = 0.15;
const MIN_REGION_PX = 4;         // ignore slivers when the page is almost off view

let viewBuf = null;              // reusable offscreen canvas for the PDF page
let viewRenderTimer = 0;
let viewRendering = false;
let viewRenderAgain = false;

function renderQuality() {
  return clamp(Number(state.renderScale) || 1.5, 1, 4);
}
function deviceScale() {
  return clamp(window.devicePixelRatio || 1, 1, 2.5);
}
// Visible part of the page, in PDF page pixels, padded a little so small
// pans do not need a new render.
function viewRegion() {
  const ws = $("canvasWorkspace");
  const W = state.baseW, H = state.baseH;
  const z = state.zoom || 1;
  if (!ws || !W || !H) return null;
  const vw = Math.max(1, ws.clientWidth) / z;
  const vh = Math.max(1, ws.clientHeight) / z;
  const x0 = -state.panX / z, y0 = -state.panY / z;
  const px = vw * VIEW_PAD, py = vh * VIEW_PAD;
  const rx0 = clamp(x0 - px, 0, W);
  const ry0 = clamp(y0 - py, 0, H);
  const rx1 = clamp(x0 + vw + px, 0, W);
  const ry1 = clamp(y0 + vh + py, 0, H);
  if (rx1 - rx0 < MIN_REGION_PX || ry1 - ry0 < MIN_REGION_PX) return null;
  return { x0: rx0, y0: ry0, w: rx1 - rx0, h: ry1 - ry0 };
}
// Device pixels per page pixel for the current zoom, capped so one canvas
// never grows past the budget.
function regionScale(reg) {
  // Page pixels -> device pixels for this zoom, never finer than MAX_DETAIL.
  // This is what keeps zooming in cheap: at 400% the window covers a small
  // slice of the sheet and is drawn at screen sharpness, not at 400%.
  // Never go below 1:1 either. Drawing a whole A1 sheet at 41% and letting
  // CSS blow it back up thickens every thin line, which made the zoomed-out
  // view look bolder than the drawing really is.
  let s = clamp((state.zoom || 1) * deviceScale() * renderQuality(), MIN_DETAIL, MAX_DETAIL);
  const dim = Math.max(reg.w, reg.h) * s;
  if (dim > PDF_VIEW_MAX_DIM) s *= PDF_VIEW_MAX_DIM / dim;
  const px = reg.w * reg.h * s * s;
  if (px > PDF_VIEW_MAX_PIXELS) s *= Math.sqrt(PDF_VIEW_MAX_PIXELS / px);
  return Math.max(0.02, s);
}
function viewRect() {
  const ws = $("canvasWorkspace");
  const z = state.zoom || 1;
  if (!ws) return null;
  const x0 = -state.panX / z, y0 = -state.panY / z;
  return { x0, y0, x1: x0 + ws.clientWidth / z, y1: y0 + ws.clientHeight / z };
}
// True when the bitmap we already have still covers the whole viewport at
// the right resolution: then panning needs no re-render at all.
function viewCovered(reg, s) {
  const cur = state.viewRegion;
  const v = viewRect();
  if (!cur || !v) return false;
  // A window that is sharper than needed still looks fine (Chrome scales the
  // bitmap down), so zooming out reuses it instead of re-rendering. A window
  // that is softer than the pass being drawn must not satisfy it, otherwise
  // the sharp pass would be skipped as "already covered".
  if (cur.s < s * (1 - DETAIL_SLACK)) return false;
  if (cur.s > s * (1 + DETAIL_SLACK) * 4) return false;
  if (s > cur.s * 1.02 && !cur.sharp) return false;
  // Compare against the page, not the raw viewport: when the sheet is smaller
  // than the workspace, the viewport extends past the page edges into empty
  // space that no render can ever cover. Clamping both to the page bounds is
  // what stops an endless re-render loop at fit zoom.
  const W = state.baseW, H = state.baseH;
  const vx0 = Math.max(v.x0, 0), vy0 = Math.max(v.y0, 0);
  const vx1 = Math.min(v.x1, W), vy1 = Math.min(v.y1, H);
  if (vx1 <= vx0 || vy1 <= vy0) return true;   // only empty margin in view
  return vx0 >= cur.x0 - 1 && vy0 >= cur.y0 - 1 &&
    vx1 <= cur.x0 + cur.w + 1 && vy1 <= cur.y0 + cur.h + 1;
}
function syncLayerBox() {
  const layer = $("canvasTransformLayer");
  if (!layer || !state.baseW) return;
  layer.style.width = `${state.baseW}px`;
  layer.style.height = `${state.baseH}px`;
  layer.style.background = "#ffffff";
}
function interactionActive() {
  return state.pointers.size > 0 || Boolean(state.drag) || Boolean(state.touchPan) ||
    Boolean(state.penZoomDrag);
}
function scheduleViewRender(delay) {
  // Always push the render back: while the user is still moving, each pan or
  // zoom step cancels the pending render, so the page is only re-drawn once
  // the movement settles instead of mid-gesture (which is what stuttered).
  cancelViewRenderTimer();
  const wait = Number.isFinite(delay) ? delay : (interactionActive() ? 260 : 90);
  viewRenderTimer = setTimeout(() => {
    viewRenderTimer = 0;
    if (viewRendering) { viewRenderAgain = true; return; }
    renderViewNow();
  }, wait);
}
function cancelViewRenderTimer() {
  if (viewRenderTimer) { clearTimeout(viewRenderTimer); viewRenderTimer = 0; }
}
async function renderViewNow() {
  if (viewRendering) {
    // A render is running for an older view. Drop it and let the loop below
    // draw the current one instead of queueing a second full pass.
    viewRenderAgain = true;
    if (state.pdfRenderTask) {
      try { state.pdfRenderTask.cancel(); state.pdfRenderTask = null; } catch (_) {}
    }
    return;
  }
  viewRendering = true;
  try {
    let guard = 0;
    do {
      viewRenderAgain = false;
      await renderViewOnce();
    } while (viewRenderAgain && ++guard < 4);
  } catch (e) {
    if (e?.name !== "RenderingCancelledException") console.error(e);
  } finally {
    viewRendering = false;
  }
}
function coarseScale(reg, fine) {
  let s = fine;
  const px = reg.w * reg.h * s * s;
  if (px > COARSE_PIXELS) s *= Math.sqrt(COARSE_PIXELS / px);
  const dim = Math.max(reg.w, reg.h) * s;
  if (dim > COARSE_DIM) s *= COARSE_DIM / dim;
  return Math.max(0.05, Math.min(fine, s));
}
// Which pass the next render should draw: "coarse" for a quick first look,
// "sharp" for the final quality.
let viewWantsSharp = false;
async function renderViewOnce() {
  const pdf = currentPdf();
  const layer = $("canvasTransformLayer");
  const pdfCanvas = $("pdfRenderCanvas");
  if (!pdf || !layer || !pdfCanvas || !state.baseW) return;
  const doc = await getPdfDoc(pdf);
  if (!doc) return;
  const page = await doc.getPage(pageNumber());
  const vp = page.getViewport({ scale: 1 });
  state.baseW = vp.width;
  state.baseH = vp.height;
  syncLayerBox();
  const reg = viewRegion();
  if (!reg) return;
  const fine = regionScale(reg);
  const wantSharp = viewWantsSharp;
  const s = wantSharp ? fine : coarseScale(reg, fine);
  // If what is on screen already covers this view at full quality, there is
  // nothing to do whatever pass this call would have drawn. Without this the
  // follow-up render after the sharp pass fell back to the coarse pass and the
  // drawing alternated soft/sharp forever.
  if (state.viewRegion?.sharp && viewCovered(reg, fine)) return;
  if (viewCovered(reg, s)) return;
  const bw = Math.max(1, Math.round(reg.w * s));
  const bh = Math.max(1, Math.round(reg.h * s));
  if (!viewBuf) viewBuf = document.createElement("canvas");
  if (viewBuf.width < bw) viewBuf.width = bw;
  if (viewBuf.height < bh) viewBuf.height = bh;
  const bctx = viewBuf.getContext("2d");
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.clearRect(0, 0, viewBuf.width, viewBuf.height);
  bctx.fillStyle = "#ffffff";
  bctx.fillRect(0, 0, bw, bh);
  const task = page.render({
    canvasContext: bctx,
    viewport: page.getViewport({ scale: s }),
    transform: [1, 0, 0, 1, -reg.x0 * s, -reg.y0 * s]
  });
  state.pdfRenderTask = task;
  try {
    await task.promise;
  } catch (err) {
    state.pdfRenderTask = null;
    if (err?.name === "RenderingCancelledException") { viewRenderAgain = true; return; }
    throw err;
  }
  state.pdfRenderTask = null;
  // Adopt the finished bitmap in one step so the user never sees a blank
  // page flash while Chrome copies it in.
  if (pdfCanvas.width !== bw) pdfCanvas.width = bw;
  if (pdfCanvas.height !== bh) pdfCanvas.height = bh;
  pdfCanvas.style.position = "absolute";
  pdfCanvas.style.left = `${reg.x0}px`;
  pdfCanvas.style.top = `${reg.y0}px`;
  pdfCanvas.style.width = `${reg.w}px`;
  pdfCanvas.style.height = `${reg.h}px`;
  const ctx = pdfCanvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bw, bh);
  ctx.drawImage(viewBuf, 0, 0, bw, bh, 0, 0, bw, bh);
  state.viewRegion = { ...reg, s, sharp: s >= fine * 0.999 };
  // Pick up the page's own comments once the page bitmap is in place, so a
  // reviewed drawing shows the annotation text instead of only the note icon.
  loadPageComments(pdf?.id || state.project.activePdfId, pageNumber());
  drawOverlayNow();
  // The coarse pass is on screen: queue the sharp one straight away. Doing it
  // in a separate pass keeps the first paint fast without a blurry end state.
  // Only a page change or an explicit reset clears the sharp flag; a later
  // render for the same view must not fall back to the coarse pass, which
  // made the drawing alternate between soft and sharp.
  if (!state.viewRegion.sharp) {
    viewWantsSharp = true;
    scheduleViewRender(140);
  } else {
    // Sharp pass done. Back to coarse-first for whatever view comes next.
    viewWantsSharp = false;
  }
  // Nothing more to draw for this exact view: drop stale requests so the
  // render loop cannot keep restarting itself.
  if (state.viewRegion.sharp && viewCovered(reg, fine)) viewRenderAgain = false;
}
async function renderPdfPage(refit = false) {
  // A different page or a refit starts again from the coarse pass so the
  // drawing appears quickly.
  viewWantsSharp = false;
  const pdf = currentPdf();
  const prompt = $("emptyPdfPrompt");
  const layer = $("canvasTransformLayer");
  // US-62: the strip belongs to the active document; switching documents or
  // clearing a project must not leave another file's warning hanging around.
  syncPdfResourceWarning();
  if (!pdf) {
    prompt?.classList.remove("hidden");
    layer?.classList.add("hidden");
    state.baseW = 0; state.baseH = 0;
    state.viewRegion = null;
    state.project.activePage = 1;
    clearBackgroundImageLayer();
    syncBackgroundImageUI();
    rebuildPdfSelect();
    renderPenHud();
    drawOverlay();
    return;
  }
  state.project.activePage = clamp(pageNumber(), 1, pdf.pageCount || 1);
  rebuildPdfSelect();
  syncScaleSelect();
  updatePageFloorHint();
  // pdf.js forbids two renders on the same canvas. Cancel the old render first,
  // otherwise the page stays blank and Chrome stalls.
  if (state.pdfRenderTask) {
    try { state.pdfRenderTask.cancel(); } catch (_) {}
    state.pdfRenderTask = null;
  }
  cancelViewRenderTimer();
  try {
    await loadPdfFromIdbIfNeeded(pdf);
    const doc = await getPdfDoc(pdf);
    if (!doc) {
      prompt?.classList.remove("hidden");
      layer?.classList.add("hidden");
      showToast("ไม่พบไฟล์ PDF ของโครงการนี้ กรุณาเปิดไฟล์ใหม่อีกครั้ง", "warn");
      return;
    }
    const page = await doc.getPage(state.project.activePage);
    const vp = page.getViewport({ scale: 1 });
    state.baseW = vp.width;
    state.baseH = vp.height;
    state.viewRegion = null;
    syncLayerBox();
    prompt?.classList.add("hidden");
    layer?.classList.remove("hidden");
    layer?.classList.add("absolute");
    // US-71 (feature 5): remember the view per PDF page. A page with a saved
    // preset restores its own zoom/pan; a page seen for the first time fits.
    const key = zoomPresetKey(pdf.id, state.project.activePage);
    if (!refit && restoreZoomPreset(pdf, state.project.activePage)) {
      state.fittedFor = key;
    } else if (refit || state.fittedFor !== key) {
      fitToScreen();
      state.fittedFor = key;
    } else {
      applyTransformNow();
    }
    applyPageBackgroundImage();
    drawOverlay();
    await renderViewNow();
    refreshPageItemsList();
    updateInspector();
  } catch (e) {
    state.pdfRenderTask = null;
    console.error(e);
    showToast(`แสดงแบบแปลนไม่สำเร็จ: ${e.message}`, "error");
  }
}
/* ---- US-71 (feature 5): per-page zoom preset ----------------------- *
 * Each PDF page keeps its own zoom + pan under pdf.zoomPresets[page].
 * Switching pages saves the outgoing view and restores the incoming one;
 * "พอดีจอ" (fitToScreen) overwrites the preset for the current page. -------- */
function zoomPresetKey(pdfId = state.project.activePdfId, page = pageNumber()) {
  return `${pdfId || ""}:${Number(page) || 1}`;
}
function zoomPresetFor(pdf, page) {
  const p = pdf?.zoomPresets?.[String(Number(page) || 1)];
  const z = Number(p?.zoom);
  return p && Number.isFinite(z) && z > 0 ? p : null;
}
function restoreZoomPreset(pdf, page) {
  const p = zoomPresetFor(pdf, page);
  if (!p) return false;
  state.zoom = clamp(Number(p.zoom), 0.03, 8);
  if (Number.isFinite(Number(p.panX))) state.panX = Number(p.panX);
  if (Number.isFinite(Number(p.panY))) state.panY = Number(p.panY);
  applyTransformNow();
  return true;
}
function rememberCurrentZoomPreset() {
  const pdf = currentPdf();
  if (!pdf || !state.baseW || !state.baseH || !Number.isFinite(Number(state.zoom))) return;
  const page = String(pageNumber());
  const prev = pdf.zoomPresets?.[page];
  const next = { zoom: Number(state.zoom), panX: Number(state.panX), panY: Number(state.panY) };
  if (prev && Math.abs(Number(prev.zoom) - next.zoom) < 1e-6 &&
      Math.abs(Number(prev.panX) - next.panX) < 0.01 && Math.abs(Number(prev.panY) - next.panY) < 0.01) return;
  pdf.zoomPresets = pdf.zoomPresets || {};
  pdf.zoomPresets[page] = next;
  schedulePersist();
}

/* ---- US-71 (feature 6): page background image --------------------- *
 * JPG/PNG is stored in IndexedDB (key "bgimg:<pdfId>:<page>") and painted
 * inside the sheet transform layer, BELOW the PDF canvas and the marker
 * overlay. When present the PDF canvas blends with multiply so the image
 * also remains visible beneath white-backed PDFs. ------------------------- */
function bgImageStoreKey(pdfId = state.project.activePdfId, page = pageNumber()) {
  return `bgimg:${pdfId || ""}:${Number(page) || 1}`;
}
function currentBgImageMeta(pdf = currentPdf(), page = pageNumber()) {
  return pdf?.bgImages?.[String(Number(page) || 1)] || null;
}
function clearBackgroundImageLayer() {
  state.bgImageToken = (state.bgImageToken || 0) + 1;
  const img = $("bgImageLayer");
  const layer = $("canvasTransformLayer");
  if (img) {
    img.onload = null;
    img.onerror = null;
    img.classList.add("hidden");
    img.removeAttribute("src");
  }
  layer?.classList.remove("has-bg-image");
  if (state.bgImageUrl) {
    try { URL.revokeObjectURL(state.bgImageUrl); } catch (_) {}
    state.bgImageUrl = null;
  }
}
function syncBackgroundImageUI() {
  const status = $("bgImageStatus");
  if (!status) return;
  const pdf = currentPdf();
  const meta = currentBgImageMeta(pdf);
  const chk = $("chkBgImageVisible");
  const del = $("btnRemoveBgImage");
  if (!pdf) {
    status.textContent = "เปิด PDF ก่อนจึงอัปโหลดภาพพื้นหลังได้";
  } else if (!meta) {
    status.textContent = `ยังไม่ได้อัปโหลดภาพพื้นหลังสำหรับหน้า ${pageNumber()}`;
  } else {
    const kb = Math.max(1, Math.round((Number(meta.size) || 0) / 1024));
    status.textContent = `${meta.name || "ภาพพื้นหลัง"} • ${kb} KB • ${meta.visible === false ? "ซ่อนอยู่" : "แสดงใต้แบบ"}${meta.missing ? " • ไม่พบไฟล์ในเครื่องนี้" : ""}`;
  }
  if (chk) {
    chk.checked = !!meta && meta.visible !== false;
    chk.disabled = !meta;
  }
  if (del) del.disabled = !meta;
}
async function applyPageBackgroundImage() {
  const pdf = currentPdf();
  const page = pageNumber();
  const meta = currentBgImageMeta(pdf, page);
  clearBackgroundImageLayer();
  syncBackgroundImageUI();
  if (!pdf || !meta || meta.visible === false) return;
  const token = state.bgImageToken;
  const blob = await idbGetFile(bgImageStoreKey(pdf.id, page));
  if (token !== state.bgImageToken) return;
  if (!blob) {
    meta.missing = true;
    syncBackgroundImageUI();
    return;
  }
  if (meta.missing) { delete meta.missing; syncBackgroundImageUI(); }
  const img = $("bgImageLayer");
  const layer = $("canvasTransformLayer");
  if (!img || !layer) return;
  const url = URL.createObjectURL(blob);
  state.bgImageUrl = url;
  img.onload = () => {
    if (token !== state.bgImageToken) return;
    img.classList.remove("hidden");
    layer.classList.add("has-bg-image");
  };
  img.onerror = () => {
    if (token !== state.bgImageToken) return;
    clearBackgroundImageLayer();
    syncBackgroundImageUI();
    showToast("แสดงภาพพื้นหลังไม่สำเร็จ", "error");
  };
  img.src = url;
}
async function uploadBackgroundImage(file) {
  const pdf = currentPdf();
  if (!pdf) { showToast("เปิด PDF ก่อนอัปโหลดภาพพื้นหลัง", "warn"); return; }
  if (!file) return;
  const okType = /^image\/(jpeg|png)$/i.test(file.type || "") || /\.(jpe?g|png)$/i.test(file.name || "");
  if (!okType) { showToast("รองรับเฉพาะไฟล์ JPG หรือ PNG", "warn"); return; }
  const page = pageNumber();
  try {
    // Decode once before saving so a renamed text file never becomes a broken layer.
    const probeUrl = URL.createObjectURL(file);
    try {
      await new Promise((res, rej) => {
        const probe = new Image();
        probe.onload = res;
        probe.onerror = () => rej(new Error("decode"));
        probe.src = probeUrl;
      });
    } finally { URL.revokeObjectURL(probeUrl); }
    await idbPutFile(bgImageStoreKey(pdf.id, page), file);
    pdf.bgImages = pdf.bgImages || {};
    pdf.bgImages[String(page)] = {
      name: file.name || `background-${page}`,
      type: file.type || (/\.png$/i.test(file.name || "") ? "image/png" : "image/jpeg"),
      size: Number(file.size) || 0,
      visible: true,
      updatedAt: Date.now()
    };
    schedulePersist();
    await applyPageBackgroundImage();
    showToast(`อัปโหลดภาพพื้นหลังหน้า ${page} แล้ว`, "success");
  } catch (e) {
    console.error(e);
    showToast("อัปโหลดภาพพื้นหลังไม่สำเร็จ: ตรวจว่าเป็นไฟล์ JPG/PNG ที่เปิดได้", "error");
  }
}
async function removeBackgroundImage() {
  const pdf = currentPdf();
  const meta = currentBgImageMeta(pdf);
  if (!pdf || !meta) return;
  if (!confirm(`ลบภาพพื้นหลังของหน้า ${pageNumber()}?`)) return;
  await idbDeleteFile(bgImageStoreKey(pdf.id, pageNumber()));
  if (pdf.bgImages) delete pdf.bgImages[String(pageNumber())];
  schedulePersist();
  await applyPageBackgroundImage();
  showToast(`ลบภาพพื้นหลังหน้า ${pageNumber()} แล้ว`, "info");
}
async function toggleBackgroundImage(visible) {
  const pdf = currentPdf();
  const meta = currentBgImageMeta(pdf);
  if (!pdf || !meta) return;
  meta.visible = !!visible;
  schedulePersist();
  await applyPageBackgroundImage();
}

// Smallest breathing room between the sheet and the rail/tray edges.
const SHEET_GUTTER = 8;
const SHEET_HUG = 0;
function fitToScreen(opts = {}) {
  // Layout-triggered refits pass { remember: false } so a boot/shell resize
  // never overwrites a saved per-page zoom preset. A real button click passes
  // a MouseEvent (no .remember) and therefore does save the new fit preset.
  const shouldRemember = !(opts && opts.remember === false);
  const ws = $("canvasWorkspace");
  if (!ws || !state.baseW || !state.baseH) return;
  // The sheet is placed by panX/panY from the workspace's padding edge, so the
  // usable box is the client box minus the 8px gutters on each side. Fitting
  // to this box (instead of clientWidth-32, which was measured for a centred
  // layout) keeps the whole sheet inside the canvas and puts its left edge on
  // the gutter when it fills the width.
  const cs = getComputedStyle(ws);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const padR = parseFloat(cs.paddingRight) || 0;
  const padB = parseFloat(cs.paddingBottom) || 0;
  // clientWidth is the padding box; the sheet lives inside it, so one gutter
  // is enough on each side. A 2px safety margin keeps the rounded zoom from
  // pushing the sheet even 1px past the edge (it did poke out by 7px).
  const boxW = Math.max(1, ws.clientWidth - padL - padR);
  const boxH = Math.max(1, ws.clientHeight - padT - padB);
  // No safety margin: the fit is computed from the exact box, and the 1px that
  // was subtracted here only cost a whole zoom step (124% instead of 125% at
  // 1440). Rounding is handled by the floor below.
  const z = Math.min(boxW / state.baseW, boxH / state.baseH, 8);
  state.zoom = clamp(z, 0.03, 8);
  // PM review: a sheet that fills the width hugs the left rail; a clearly
  // smaller one stays centred. Both cases divide the leftover space evenly, so
  // the sheet is always fully inside the canvas.
  const sheetW = state.baseW * state.zoom;
  const sheetH = state.baseH * state.zoom;
  const freeW = boxW - sheetW;
  const freeH = boxH - sheetH;
  state.panX = padL + Math.max(0, freeW) / 2;
  state.panY = padT + Math.max(0, freeH) / 2;
  applyTransform();
  if (shouldRemember) rememberCurrentZoomPreset();
}
// Apply pan/zoom once per animation frame (pan fires a pointermove per pixel).
let transformTimer = 0;
function applyTransform() {
  if (transformTimer) return;
  transformTimer = setTimeout(() => {
    transformTimer = 0;
    applyTransformNow();
  }, 16);
}
function applyTransformNow() {
  const zl = $("zoomLevelText");
  if (zl) zl.textContent = `${Math.round(state.zoom * 100)}%`;
  // The workspace no longer centres its content, and fitToScreen() puts panX
  // at the 8px gutter whenever the sheet fills the width, so the sheet always
  // hugs the left rail (PM review: it sat 88px away).
  const layer = $("canvasTransformLayer");
  if (layer) {
    layer.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
    layer.style.transformOrigin = "0 0";
    // US-54: the overlay canvas now sits directly in the workspace (not inside
    // the transformed layer, which resampled it on some zoom/DPR combinations).
    // While a pan or zoom is in flight, keep its old bitmap glued to the sheet
    // by moving its box with the layer; drawOverlayNow() re-aligns it to whole
    // device pixels as soon as the view settles.
    const oc = $("overlayRenderCanvas");
    const p = oc && oc._overlayPage;
    if (p) {
      const lr = layer.getBoundingClientRect();
      const ws = $("canvasWorkspace");
      const wr = ws ? ws.getBoundingClientRect() : { left: 0, top: 0 };
      const z = state.zoom || 1;
      oc.style.left = `${lr.left + p.x0 * z - wr.left}px`;
      oc.style.top = `${lr.top + p.y0 * z - wr.top}px`;
      oc.style.width = `${p.w * z}px`;
      oc.style.height = `${p.h * z}px`;
    }
  }
  // New view: repaint the PDF and the overlay for it once the user pauses.
  scheduleViewRender();
}
function zoomAt(clientX, clientY, factor) {
  const ws = $("canvasWorkspace");
  if (!ws || !state.baseW) return;
  const rect = ws.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  const next = clamp(state.zoom * factor, 0.03, 8);
  const ratio = next / state.zoom;
  state.panX = mx - (mx - state.panX) * ratio;
  state.panY = my - (my - state.panY) * ratio;
  state.zoom = next;
  applyTransform();
  rememberCurrentZoomPreset();
}
function setPage(n) {
  const pdf = currentPdf();
  if (!pdf) {
    // ยังไม่ได้เปิด PDF: กันปุ่มเลื่อนหน้า/คีย์บอร์ดไปล้างขนาดหน้างานที่ค้างอยู่
    showToast("ยังไม่มีไฟล์ PDF ในโครงการนี้", "info");
    return;
  }
  // Save the outgoing page's view before moving to the next page preset.
  rememberCurrentZoomPreset();
  state.project.activePage = clamp(n, 1, pdf.pageCount);
  state.selectedId = null;
  // US-58: a page switch clears any armed/live guide capture with the gesture.
  clearWireTransientState();
  if (state.draft && state.draft.type === "guide") { state.draft = null; state.guideDrag = null; }
  renderPdfPage(false);
  renderAll();
}
function setScaleDenom(value) {
  const pdf = currentPdf();
  if (!pdf) return;
  pdf.scales = pdf.scales || {};
  pdf.scales[pageNumber()] = Number(value) || 100;
  syncScaleSelect();
  schedulePersist();
  drawOverlay();
  if (isHiroishoOpen()) renderHiroishoTable();
}

/* ------------------------------------------------------------------ *
 * 7. Overlay drawing
 * ------------------------------------------------------------------ */
function pageScale() {
  const pdf = currentPdf();
  return Number(pdf?.scales?.[pageNumber()]) || 100;
}
function segMeters(a, b) {
  const dx = (b.x - a.x) * state.baseW;
  const dy = (b.y - a.y) * state.baseH;
  return Math.hypot(dx, dy) * MM_PER_PT / 1000 * pageScale();
}
function polyMeters(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += segMeters(points[i - 1], points[i]);
  return m;
}
function rackMeters(points, mode) {
  // The rack distance is the total length of the dragged line,
  // the same as a wire (เส้นแนวราบ) measured with polyMeters.
  return polyMeters(points);
}
// A rack vertical run is a point (same data shape as a wire riser, tagged
// rack:true), never a dragged line. Dragged rack lines are always horizontal.
function isRackRiserItem(item) {
  return !!(item && item.type === "riser" && item.rack === true);
}
function isRackVerticalMode() {
  return state.tool === "rack" && state.rackMode === "vertical";
}
function rackRiserLabel(item) {
  return `${item.dir === "↓" ? "↓" : "↑"} 垂直${formatMeters(item.meters)}`;
}
function toBase(x, y) {
  return { x: x * state.baseW, y: y * state.baseH };
}
/* ------------------------------------------------------------------ *
 * Annotation tools (P0): text, line, rectangle, ellipse
 *
 * These are markup drawn over a drawing, deliberately kept apart from the
 * equipment counter. An annotation has no catalogId, does not appear in the
 * summary report and never adds to a quantity. It lives in
 * state.project.annotations[] and is drawn on the same overlay canvas, so
 * it follows the existing view-window rendering instead of forcing a second
 * layer to be kept in sync.
 *
 * Coordinates are normalised 0..1 against the page (same convention as the
 * markers), so zooming, a sharper re-render or a different screen size moves
 * nothing.
 * ------------------------------------------------------------------ */
const ANNOT_TOOLS = [
  "annot:text", "annot:line", "annot:arrow", "annot:curve",
  "annot:rect", "annot:ellipse", "annot:freehand", "annot:eraser",
  "annot:highlight", "annot:underline", "annot:strike", "annot:stamp"
];
// Tools that are built by dragging a box or a stroke from one point to another.
const ANNOT_DRAG_TOOLS = new Set([
  "line", "arrow", "curve", "rect", "ellipse",
  "highlight", "underline", "strike"
]);
function isAnnotTool(tool = state.tool) {
  return ANNOT_TOOLS.includes(tool);
}
function annotType(tool = state.tool) {
  return String(tool || "").split(":")[1] || "";
}
// Markup tools share a box drag and differ in what is painted inside it.
// US-43: only highlight stays translucent; underline/strike are opaque lines.
const MARKUP_TYPES = new Set(["highlight", "underline", "strike"]);
function effectiveAnnotOpacity(a) {
  if (!a || a.type === "highlight") return clamp(Number(a?.opacity ?? 0.35), 0.05, 1);
  return 1;
}
function effectiveAnnotFillOpacity(a) {
  return a?.fillOpacityUserSet ? clamp(Number(a.fillOpacity ?? 1), 0, 1) : 1;
}
const STAMP_KINDS = {
  approved: { label: "อนุมัติแล้ว", color: "#10b34a", mark: "✓" },
  rejected: { label: "ไม่อนุมัติ", color: "#B91C1C", mark: "✗" },
  revise:   { label: "แก้ไขด่วน", color: "#F97316", mark: "!" },
  checked:  { label: "ตรวจแล้ว",   color: "#059669", mark: "✓" }
};
const STAMP_SHAPES = {
  rect: { label: "สี่เหลี่ยม" },
  circle: { label: "วงกลม" },
  star: { label: "ดาว" },
  heart: { label: "หัวใจ" }
};
function annotationNumber() {
  return Number(state.project.activePage) || 1;
}
function annotStyle() {
  const s = state.annotStyle || {};
  return {
    color: s.color || "#B91C1C",
    fontSize: clamp(Number(s.fontSize) || 14, 6, 96),
    strokeWidth: clamp(Number(s.strokeWidth) || 2, 0.5, 20),
    fontFamily: s.fontFamily || "'Noto Sans Thai', Inter, sans-serif",
    opacity: clamp(Number(s.opacity) ?? 1, 0.05, 1),
    // P1 additions: arrowheads, curve, freehand and stamp defaults
    arrowStart: !!s.arrowStart,
    arrowEnd: s.arrowEnd !== false,
    pressure: s.pressure !== false,
    stampKind: STAMP_KINDS[s.stampKind] ? s.stampKind : "approved",
    stampShape: STAMP_SHAPES[s.stampShape] ? s.stampShape : "rect",
    stampDate: s.stampDate !== false,
    fillOpacity: s.fillOpacityUserSet ? clamp(Number(s.fillOpacity ?? 1), 0, 1) : 1,
    fillOpacityUserSet: !!s.fillOpacityUserSet
  };
}
function annotationsForPage(pdfId = state.project.activePdfId, page = annotationNumber()) {
  const list = state.project.annotations || [];
  if (!pdfId) return list.filter(a => !a.pdfId && Number(a.page) === Number(page));
  return list.filter(a => a.pdfId === pdfId && Number(a.page) === Number(page));
}
function makeAnnotation(type, patch) {
  const now = Date.now();
  const style = annotStyle();
  const base = {
    id: uid("ann"),
    type,
    pdfId: state.project.activePdfId || null,
    page: annotationNumber(),
    ...style,
    createdAt: now,
    updatedAt: now,
    ...patch
  };
  // US-43: highlight is the only translucent annotation. A highlighter needs
  // a translucent yellow default so it does not hide the linework beneath it;
  // every other type is created fully opaque, regardless of saved style.
  if (type === "highlight") {
    if (patch?.color === undefined && (!state.annotStyle?.color || state.annotStyle.color === "#B91C1C")) {
      base.color = "#facc15";
    }
    if (patch?.opacity === undefined && (state.annotStyle?.opacity ?? 1) >= 0.9) {
      base.opacity = 0.35;
    }
  } else {
    base.opacity = 1;
  }
  if (type === "rect" || type === "ellipse") {
    const fillUserSet = !!(patch?.fillOpacityUserSet || state.annotStyle?.fillOpacityUserSet);
    const chosenFill = patch?.fillOpacityUserSet ? patch.fillOpacity
      : state.annotStyle?.fillOpacityUserSet ? state.annotStyle.fillOpacity
      : undefined;
    base.fillOpacity = chosenFill === undefined ? 1 : clamp(Number(chosenFill), 0, 1);
    base.fillOpacityUserSet = fillUserSet;
  }
  // A stamp carries its own colour from its kind, so approval reads green and
  // rejection red without the user touching a picker.
  if (type === "stamp" && patch?.color === undefined) {
    base.color = STAMP_KINDS[base.stampKind]?.color || base.color;
  }
  return base;
}
// eventPoint() already returns normalised 0..1 coordinates; this only clamps
// them, so a drag that leaves the canvas still ends on the sheet.
function normPointFromEvent(pt) {
  if (!state.baseW || !state.baseH) return null;
  return {
    x: clamp(pt.x, 0, 1),
    y: clamp(pt.y, 0, 1)
  };
}
function addAnnotation(ann) {
  pushUndo();
  state.project.annotations = state.project.annotations || [];
  state.project.annotations.push(ann);
  state.selectedAnnotId = ann.id;
  afterChange();
  drawOverlay();
  return ann;
}
function removeAnnotation(id) {
  const before = (state.project.annotations || []).length;
  pushUndo();
  state.project.annotations = (state.project.annotations || []).filter(a => a.id !== id);
  if (state.project.annotations.length === before) {
    // nothing was removed: drop the undo step we just pushed
    state.history.undo.pop();
    updateUndoButtons();
    return false;
  }
  if (state.selectedAnnotId === id) state.selectedAnnotId = null;
  afterChange();
  drawOverlay();
  return true;
}
function findAnnotationAt(pt) {
  // topmost first, so the last drawn annotation wins the click
  const list = annotationsForPage().slice().reverse();
  for (const a of list) {
    if (annotationHit(a, pt)) return a;
  }
  return null;
}
// How many page pixels a click may miss by and still count as a hit.
function annotTolerancePx() {
  return 8;
}
function annotToleranceNorm() {
  const scale = Math.max(1, state.zoom || 1);
  return annotTolerancePx() / scale / Math.max(1, state.baseW || 1);
}
// Distance from a point to the quadratic Bézier p1 → (via c) → p2. Sampled:
// a curve carries at most a few dozen samples, and exact maths would buy
// nothing at 8px tolerance.
function pointCurveDistance(p, p1, c, p2, samples = 24) {
  let best = Infinity;
  let prev = p1;
  for (let i = 1; i <= samples; i++) {
    const t = i / samples, u = 1 - t;
    const q = {
      x: u * u * p1.x + 2 * u * t * c.x + t * t * p2.x,
      y: u * u * p1.y + 2 * u * t * c.y + t * t * p2.y
    };
    best = Math.min(best, pointSegmentDistance(p, prev, q));
    prev = q;
  }
  return best;
}
// True for the stroke-style annotations (a thin path) rather than a filled box.
function isStrokeAnnotation(a) {
  return a.type === "line" || a.type === "arrow" || a.type === "curve" || a.type === "freehand";
}
/* ------------------------------------------------------------------ *
 * Editing geometry (E1)
 *
 * A rotated annotation stores `rotation` in degrees and turns around the
 * centre of its box. Everything that asks "did the user click this?" must
 * therefore undo the rotation first, or clicks drift as soon as the shape
 * is turned even slightly.
 * ------------------------------------------------------------------ */
const ANNOT_ROTATABLE = new Set(["rect", "ellipse", "stamp", "text"]);
function annotRotation(a) {
  return Number(a?.rotation) || 0;
}
function isAnnotRotatable(a) {
  return !!a && ANNOT_ROTATABLE.has(a.type) && !isStrokeAnnotation(a);
}
// Centre of an annotation in normalised coordinates.
function annotationCenter(a) {
  if (isStrokeAnnotation(a)) {
    const pts = a.type === "freehand" ? (a.points || []) : [a.p1, a.p2];
    if (!pts.length) return { x: 0, y: 0 };
    let sx = 0, sy = 0;
    for (const p of pts) { sx += p.x; sy += p.y; }
    return { x: sx / pts.length, y: sy / pts.length };
  }
  if (a.type === "text") {
    const box = annotationBox(a);
    return { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
  }
  return { x: a.x + a.w / 2, y: a.y + a.h / 2 };
}
// Rotate a normalised point around a centre, by -rotation to go back to the
// annotation's own local frame. Y is scaled by the page ratio so a visual 30°
// is a visual 30° even on a sheet that is not square in normalised units.
function rotatePointAbout(pt, center, deg) {
  if (!deg) return { x: pt.x, y: pt.y };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const W = Math.max(1, state.baseW || 1), H = Math.max(1, state.baseH || 1);
  // work in page pixels so the rotation is isotropic
  const dx = (pt.x - center.x) * W, dy = (pt.y - center.y) * H;
  return {
    x: center.x + (dx * cos - dy * sin) / W,
    y: center.y + (dx * sin + dy * cos) / H
  };
}
function annotToLocal(a, pt) {
  return rotatePointAbout(pt, annotationCenter(a), -annotRotation(a));
}
function annotToWorld(a, pt) {
  return rotatePointAbout(pt, annotationCenter(a), annotRotation(a));
}
function annotationHit(a, pt) {
  // Undo the rotation before any distance maths, otherwise a turned rect
  // only answers clicks along its unrotated edge.
  if (annotRotation(a)) pt = annotToLocal(a, pt);
  const tol = annotToleranceNorm();
  if (a.type === "line" || a.type === "arrow") {
    return pointSegmentDistance(pt, a.p1, a.p2) <= Math.max(tol, (a.strokeWidth || 2) / 2 / Math.max(1, state.baseW));
  }
  if (a.type === "curve") {
    return pointCurveDistance(pt, a.p1, a.c || a.p1, a.p2) <= tol * 2;
  }
  if (a.type === "freehand") {
    const pts = a.points || [];
    if (pts.length === 1) return Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y) <= tol * 2;
    for (let i = 1; i < pts.length; i++) {
      if (pointSegmentDistance(pt, pts[i - 1], pts[i]) <= tol * 2) return true;
    }
    return false;
  }
  const box = annotationBox(a);
  return pt.x >= box.x0 && pt.x <= box.x1 && pt.y >= box.y0 && pt.y <= box.y1;
}
function annotationBox(a) {
  if (a.type === "line" || a.type === "arrow") {
    return { x0: Math.min(a.p1.x, a.p2.x), x1: Math.max(a.p1.x, a.p2.x),
             y0: Math.min(a.p1.y, a.p2.y), y1: Math.max(a.p1.y, a.p2.y) };
  }
  if (a.type === "curve") {
    // the control point can sit outside the two ends, so grow the box to it
    const c = a.c || a.p1;
    const xs = [a.p1.x, a.p2.x, c.x], ys = [a.p1.y, a.p2.y, c.y];
    return { x0: Math.min(...xs), x1: Math.max(...xs),
             y0: Math.min(...ys), y1: Math.max(...ys) };
  }
  if (a.type === "freehand") {
    const pts = a.points || [];
    if (!pts.length) return { x0: 0, x1: 0, y0: 0, y1: 0 };
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
    }
    return { x0, x1, y0, y1 };
  }
  if (a.type === "text") {
    // a text block has no stored size: approximate from the string and size
    const w = (a.text || "").length * (a.fontSize || 14) * 0.6 / Math.max(1, state.baseW);
    const h = (a.fontSize || 14) * 1.3 / Math.max(1, state.baseH);
    return { x0: a.x, x1: a.x + w, y0: a.y, y1: a.y + h };
  }
  return { x0: Math.min(a.x, a.x + a.w), x1: Math.max(a.x, a.x + a.w),
           y0: Math.min(a.y, a.y + a.h), y1: Math.max(a.y, a.y + a.h) };
}
// Douglas–Peucker: drop points that sit within `eps` of the line they lie on.
// Freehand arrives at up to 120 points per second, which would bloat the
// project JSON and the Drive payload for no visible gain.
// eps is a tolerance in normalised units: ~1.5 screen pixels on an A1 sheet at
// fit, which keeps the stroke's shape while dropping the redundant samples.
function simplifyPath(points, eps) {
  eps = eps ?? (1.5 / Math.max(1, state.zoom || 1) / Math.max(1, state.baseW || 1));
  if (!points || points.length < 3) return points ? points.slice() : [];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    let worst = -1, idx = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = pointSegmentDistance(points[i], points[i0], points[i1]);
      if (d > worst) { worst = d; idx = i; }
    }
    if (worst > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}
// Today's date in the format stamped on drawings: 14/12/2025
function stampDateText(d = new Date()) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getFullYear()}`;
}
function pointSegmentDistance(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const len = vx * vx + vy * vy;
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}
// Draw one annotation. Everything goes through toBase() so the same code
// works on one screen today and a 4K sheet tomorrow.
// Dash patterns chosen in screen pixels, so "dashed" looks the same at every
// zoom instead of growing into long bars.
function applyDash(ctx, a) {
  const w = Math.max(1, a.strokeWidth || 2);
  if (a.dash === "dashed") ctx.setLineDash([w * 3.5, w * 2.5]);
  else if (a.dash === "dotted") { ctx.setLineDash([Math.max(0.8, w * 0.6), w * 2]); ctx.lineCap = "round"; }
  else ctx.setLineDash([]);
}
function annotFontString(a, sizePx) {
  const weight = a.bold ? "700" : "400";
  const style = a.italic ? "italic" : "normal";
  return `${style} ${weight} ${sizePx}px ${a.fontFamily || "'Noto Sans Thai', Inter, sans-serif"}`;
}
function drawAnnotation(ctx, a) {
  const color = a.color || "#B91C1C";
  const opacity = effectiveAnnotOpacity(a);
  ctx.save();
  // Rotate around the box centre. Only box-shaped marks carry a rotation, so
  // strokes keep their exact path and need no extra maths here.
  const rot = annotRotation(a);
  if (rot && isAnnotRotatable(a)) {
    const c = annotationCenter(a);
    const cc = toBase(c.x, c.y);
    ctx.translate(cc.x, cc.y);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.translate(-cc.x, -cc.y);
  }
  // keep the line weight constant on screen, not scaled with the page
  const pxPerPage = Math.max(1, state.baseW || 1);
  const lw = (a.strokeWidth || 2) * (pxPerPage / Math.max(1, state.baseW || 1));
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = a.strokeWidth || 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (a.type === "line") {
    const p1 = toBase(a.p1.x, a.p1.y), p2 = toBase(a.p2.x, a.p2.y);
    applyDash(ctx, a);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (a.type === "arrow") {
    applyDash(ctx, a);
    drawArrow(ctx, a);
    ctx.setLineDash([]);
  } else if (a.type === "curve") {
    const p1 = toBase(a.p1.x, a.p1.y), p2 = toBase(a.p2.x, a.p2.y);
    const c = toBase((a.c || a.p1).x, (a.c || a.p1).y);
    applyDash(ctx, a);
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.quadraticCurveTo(c.x, c.y, p2.x, p2.y);
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (a.type === "freehand") {
    drawFreehand(ctx, a);
  } else if (MARKUP_TYPES.has(a.type)) {
    drawMarkup(ctx, a);
  } else if (a.type === "stamp") {
    drawStamp(ctx, a);
  } else if (a.type === "rect") {
    const p = toBase(a.x, a.y), pb = toBase(a.x + a.w, a.y + a.h);
    const x = Math.min(p.x, pb.x), y = Math.min(p.y, pb.y);
    const w = Math.abs(pb.x - p.x), h = Math.abs(pb.y - p.y);
    if (a.fill) {
      ctx.globalAlpha = opacity * effectiveAnnotFillOpacity(a);
      ctx.fillStyle = a.fillColor || a.fill;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = opacity;
      ctx.fillStyle = color;
    }
    applyDash(ctx, a);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  } else if (a.type === "ellipse") {
    const p = toBase(a.x, a.y), pb = toBase(a.x + a.w, a.y + a.h);
    const cx = (p.x + pb.x) / 2, cy = (p.y + pb.y) / 2;
    const rx = Math.abs(pb.x - p.x) / 2, ry = Math.abs(pb.y - p.y) / 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
    if (a.fill) {
      ctx.save();
      ctx.globalAlpha = opacity * effectiveAnnotFillOpacity(a);
      ctx.fillStyle = a.fillColor || a.fill;
      ctx.fill();
      ctx.restore();
    }
    applyDash(ctx, a);
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (a.type === "text") {
    const p = toBase(a.x, a.y);
    ctx.font = annotFontString(a, a.fontSize || 14);
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    // a light backing so the words stay readable on top of dense linework
    const lines = String(a.text || "").split("\n");
    const lh = (a.fontSize || 14) * 1.25;
    if (a.backdrop !== false) {
      let widest = 0;
      for (const ln of lines) widest = Math.max(widest, ctx.measureText(ln).width);
      ctx.globalAlpha = opacity;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(p.x - 2, p.y - 2, widest + 4, lh * lines.length + 4);
      ctx.fillStyle = color;
      ctx.globalAlpha = opacity;
    }
    lines.forEach((ln, i) => {
      const ly = p.y + i * lh;
      ctx.fillText(ln, p.x, ly);
      if (a.underlineText) {
        const lw = ctx.measureText(ln).width;
        ctx.beginPath();
        ctx.moveTo(p.x, ly + (a.fontSize || 14) * 1.02);
        ctx.lineTo(p.x + lw, ly + (a.fontSize || 14) * 1.02);
        ctx.lineWidth = Math.max(1, (a.fontSize || 14) * 0.07);
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    });
  }

  ctx.restore();
}
// Selection frame plus handles, drawn last so nothing can cover them. Handles
// are sized in screen pixels: 32px on any zoom level.
function drawSelectionFrame(ctx, a) {
  if (!a) return;
  const box = annotationBox(a);
  const q = toBase(box.x0, box.y0), q2 = toBase(box.x1, box.y1);
  const x = Math.min(q.x, q2.x) - 3, y = Math.min(q.y, q2.y) - 3;
  const w = Math.abs(q2.x - q.x) + 6, h = Math.abs(q2.y - q.y) + 6;
  const rot = annotRotation(a) && isAnnotRotatable(a) ? annotRotation(a) : 0;
  ctx.save();
  if (rot) {
    const c = annotationCenter(a), cc = toBase(c.x, c.y);
    ctx.translate(cc.x, cc.y);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.translate(-cc.x, -cc.y);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "#facc15";
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  ctx.restore();
  if (!annotHasHandles(a)) return;
  const half = HANDLE_SIZE_PX / 2;
  ctx.save();
  ctx.globalAlpha = 1;
  for (const hdl of annotationHandles(a)) {
    if (hdl.kind === "rotate") {
      // stem from the knob down towards the top edge
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hdl.x, hdl.y + half);
      ctx.lineTo(hdl.x, hdl.y + half + 6);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hdl.x, hdl.y, half * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = "#059669";
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      ctx.fillStyle = "#059669";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      const s = HANDLE_SIZE_PX * 0.5;
      ctx.beginPath();
      ctx.rect(hdl.x - s / 2, hdl.y - s / 2, s, s);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}
// A line with a head on one or both ends. The head is drawn in page pixels so
// it keeps its size whatever the zoom.
function drawArrow(ctx, a) {
  const p1 = toBase(a.p1.x, a.p1.y), p2 = toBase(a.p2.x, a.p2.y);
  const head = clamp((a.strokeWidth || 2) * 4, 8, 40);
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.stroke();
  const arrowHead = (from, to) => {
    const ang = Math.atan2(to.y - from.y, to.x - from.x);
    if (!Number.isFinite(ang) || Math.hypot(to.x - from.x, to.y - from.y) < 1) return;
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(ang - Math.PI / 7), to.y - head * Math.sin(ang - Math.PI / 7));
    ctx.lineTo(to.x - head * Math.cos(ang + Math.PI / 7), to.y - head * Math.sin(ang + Math.PI / 7));
    ctx.closePath();
    ctx.fill();
  };
  if (a.arrowEnd !== false) arrowHead(p1, p2);
  if (a.arrowStart) arrowHead(p2, p1);
}
// Freehand keeps its width per point, so a stylus that presses harder draws a
// heavier line. Without pressure the whole path uses one weight.
function drawFreehand(ctx, a) {
  const pts = a.points || [];
  if (!pts.length) return;
  const base = a.strokeWidth || 2;
  const screen = pts.map(p => ({ ...toBase(p.x, p.y), w: Number(p.w) || 1 }));
  if (screen.length === 1) {
    ctx.beginPath();
    ctx.arc(screen[0].x, screen[0].y, Math.max(0.6, base / 2), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const varying = screen.some(p => Math.abs(p.w - screen[0].w) > 0.05);
  if (!varying) {
    ctx.beginPath();
    ctx.moveTo(screen[0].x, screen[0].y);
    for (let i = 1; i < screen.length; i++) ctx.lineTo(screen[i].x, screen[i].y);
    ctx.lineWidth = base;
    ctx.stroke();
    return;
  }
  // vary the width segment by segment; round caps hide the joins
  ctx.lineCap = "round";
  for (let i = 1; i < screen.length; i++) {
    const w = clamp(base * ((screen[i - 1].w + screen[i].w) / 2), base * 0.35, base * 2.2);
    ctx.beginPath();
    ctx.moveTo(screen[i - 1].x, screen[i - 1].y);
    ctx.lineTo(screen[i].x, screen[i].y);
    ctx.lineWidth = w;
    ctx.stroke();
  }
}
// Highlight / underline / strike share a box drag and differ only in what is
// painted inside it. US-43: highlight keeps its translucent fill; underline
// and strike are single opaque strokes in the selected colour, with no band.
function drawMarkup(ctx, a) {
  const p = toBase(a.x, a.y), pb = toBase(a.x + a.w, a.y + a.h);
  const x = Math.min(p.x, pb.x), y = Math.min(p.y, pb.y);
  const w = Math.abs(pb.x - p.x), h = Math.abs(pb.y - p.y);
  const color = a.color || "#facc15";
  ctx.save();
  if (a.type === "highlight") {
    ctx.globalAlpha = effectiveAnnotOpacity(a);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  } else {
    // a line across the middle (strike) or along the top of the box (underline)
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, (a.strokeWidth || 2) * 0.9);
    ctx.beginPath();
    if (a.type === "underline") {
      ctx.moveTo(x, y + 2);
      ctx.lineTo(x + w, y + 2);
    } else {
      ctx.moveTo(x, y + h / 2);
      ctx.lineTo(x + w, y + h / 2);
    }
    ctx.stroke();
  }
  ctx.restore();
}
/* ------------------------------------------------------------------ *
 * Annotation file format (P2)
 *
 * An .annotations.json file is deliberately separate from the project file:
 * markup can be handed to a reviewer on its own, and it carries a version so
 * a file written today can still be read after the shape set grows.
 * ------------------------------------------------------------------ */
const ANNOT_FILE_VERSION = 1;
const ANNOT_FILE_APP = "denkihiroisho";
const ANNOT_VALID_TYPES = new Set([
  "text", "line", "arrow", "curve", "rect", "ellipse",
  "freehand", "highlight", "underline", "strike", "stamp"
]);
function buildAnnotationsExport(opts = {}) {
  const scope = opts.scope || "all";   // all | page | project
  let list = state.project.annotations || [];
  if (scope === "page") list = annotationsForPage();
  return {
    app: ANNOT_FILE_APP,
    version: ANNOT_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    project: { name: state.project.name || "", activeSystem: state.project.activeSystem || null },
    counts: { annotations: list.length },
    annotations: list.map(cloneAnnotation)
  };
}
// A shallow copy with points copied too: export must never hand out a live
// reference that the editor can still mutate.
function cloneAnnotation(a) {
  const copy = { ...a };
  if (Array.isArray(a.points)) copy.points = a.points.map(p => ({ ...p }));
  if (a.p1) copy.p1 = { ...a.p1 };
  if (a.p2) copy.p2 = { ...a.p2 };
  if (a.c) copy.c = { ...a.c };
  return copy;
}
/** ตรวจไฟล์นำเข้า: คืน { ok, annotations, errors, skipped } */
function validateAnnotationsFile(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object") {
    return { ok: false, annotations: [], errors: ["ไฟล์ไม่ใช่ JSON object"], skipped: 0 };
  }
  if (raw.app && raw.app !== ANNOT_FILE_APP) errors.push(`ไฟล์นี้มาจากแอปอื่น (${raw.app})`);
  const version = Number(raw.version);
  if (!Number.isFinite(version)) errors.push("ไม่มีเลข version");
  else if (version > ANNOT_FILE_VERSION) errors.push(`version ${version} ใหม่กว่าที่แอปรองรับ (${ANNOT_FILE_VERSION})`);
  const list = Array.isArray(raw.annotations) ? raw.annotations
    : Array.isArray(raw) ? raw : null;
  if (!list) return { ok: false, annotations: [], errors: [...errors, "ไม่พบรายการ annotations"], skipped: 0 };
  const clean = [];
  let skipped = 0;
  for (const item of list) {
    const a = normalizeImportedAnnotation(item, errors);
    if (a) clean.push(a); else skipped++;
  }
  if (clean.length === 0 && list.length > 0) errors.push("ไม่มีรายการที่อ่านได้เลย");
  return { ok: clean.length > 0, annotations: clean, errors, skipped };
}
// Every imported record is rebuilt field by field: a file from someone else is
// untrusted input, and an unknown type would fail later at draw time.
function normalizeImportedAnnotation(item, errors) {
  if (!item || typeof item !== "object") { errors.push("มีรายการที่ไม่ใช่ object"); return null; }
  const type = String(item.type || "");
  if (!ANNOT_VALID_TYPES.has(type)) { errors.push(`ชนิดไม่รู้จัก: ${type || "(ว่าง)"}`); return null; }
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const pt = (p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))
    ? { x: clamp(Number(p.x), -0.5, 1.5), y: clamp(Number(p.y), -0.5, 1.5) }
    : null;
  const base = {
    id: String(item.id || uid("ann")),
    type,
    pdfId: item.pdfId ? String(item.pdfId) : null,
    page: Math.max(1, Math.round(num(item.page, 1))),
    color: /^#[0-9a-f]{6}$/i.test(String(item.color || "")) ? item.color : "#B91C1C",
    fontSize: clamp(num(item.fontSize, 14), 6, 96),
    strokeWidth: clamp(num(item.strokeWidth, 2), 0.5, 20),
    fontFamily: String(item.fontFamily || "'Noto Sans Thai', Inter, sans-serif"),
    opacity: type === "highlight" ? clamp(num(item.opacity, 0.35), 0.05, 1) : 1,
    createdAt: num(item.createdAt, Date.now()),
    updatedAt: Date.now()
  };
  if (type === "rect" || type === "ellipse") {
    base.fillOpacity = item.fillOpacityUserSet ? clamp(num(item.fillOpacity, 1), 0, 1) : 1;
    base.fillOpacityUserSet = !!item.fillOpacityUserSet;
  }
  if (type === "text") {
    const at = pt(item);
    if (!at || !String(item.text || "").length) { errors.push("ข้อความขาดตำแหน่งหรือเนื้อหา"); return null; }
    return { ...base, ...at, text: String(item.text).slice(0, 4000) };
  }
  if (type === "line" || type === "arrow" || type === "curve") {
    const p1 = pt(item.p1), p2 = pt(item.p2);
    if (!p1 || !p2) { errors.push(`${type} ขาดจุดปลาย`); return null; }
    const out = { ...base, p1, p2 };
    if (type === "curve") out.c = pt(item.c) || p1;
    if (type === "arrow") { out.arrowStart = !!item.arrowStart; out.arrowEnd = item.arrowEnd !== false; }
    return out;
  }
  if (type === "freehand") {
    const pts = Array.isArray(item.points) ? item.points.map(pt).filter(Boolean) : [];
    if (pts.length < 2) { errors.push("freehand มีจุดน้อยเกินไป"); return null; }
    return { ...base, points: pts.map(p => ({ ...p, w: clamp(num(p.w, 1), 0.2, 3) })) };
  }
  if (type === "stamp") {
    const box = boxOf(item);
    if (!box) { errors.push("stamp ขาดกรอบ"); return null; }
    const k = String(item.stampKind || "approved");
    return { ...base, ...box,
      stampKind: STAMP_KINDS[k] ? k : "approved",
      stampShape: STAMP_SHAPES[item.stampShape] ? item.stampShape : "rect",
      stampDate: item.stampDate !== false,
      stampDateText: String(item.stampDateText || stampDateText()) };
  }
  const box = boxOf(item);
  if (!box) { errors.push(`${type} ขาดกรอบ`); return null; }
  return { ...base, ...box };
}
function boxOf(item) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const x = num(item.x), y = num(item.y), w = num(item.w), h = num(item.h);
  if (x === null || y === null) return null;
  return { x: clamp(x, -0.5, 1.5), y: clamp(y, -0.5, 1.5),
           w: clamp(w || 0, -2, 2), h: clamp(h || 0, -2, 2) };
}
/** นำเข้า: mode = "merge" (เพิ่ม, ไม่ทับ id เดิม) หรือ "replace" (แทนทั้งชุด) */
function applyAnnotationsImport(parsed, mode = "merge") {
  pushUndo();
  const incoming = parsed.annotations || [];
  if (mode === "replace") {
    // replace only the current page, so importing a page file cannot wipe the
    // rest of a multi-page project
    const pageIds = new Set(annotationsForPage().map(a => a.id));
    state.project.annotations = (state.project.annotations || []).filter(a => !pageIds.has(a.id));
  }
  const existing = new Set((state.project.annotations || []).map(a => a.id));
  let added = 0;
  for (const a of incoming) {
    const copy = cloneAnnotation(a);
    if (existing.has(copy.id)) copy.id = uid("ann");
    // land the imported markup on the page the user is looking at, unless the
    // file names a PDF the project actually has
    if (!copy.pdfId || !(state.project.pdfs || []).some(p => p.id === copy.pdfId)) {
      copy.pdfId = state.project.activePdfId || null;
      copy.page = annotationNumber();
    }
    existing.add(copy.id);
    state.project.annotations.push(copy);
    added++;
  }
  afterChange();
  drawOverlay();
  return added;
}
function downloadAnnotations(scope = "all") {
  const data = buildAnnotationsExport({ scope });
  const name = `annotations-${(state.project.name || "project").replace(/[^\w\u0E00-\u0E7F-]+/g, "_")}`
    + `-${new Date().toISOString().slice(0, 10)}.annotations.json`;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  showToast(`ส่งออกหมายเหตุ ${data.counts.annotations} รายการ`, "success");
  return data;
}
async function readAnnotationsFile(file) {
  const text = await file.text();
  let raw;
  try { raw = JSON.parse(text); }
  catch (err) { showToast("อ่านไฟล์ไม่ได้: ไม่ใช่ JSON ที่ถูกต้อง", "error"); return null; }
  const parsed = validateAnnotationsFile(raw);
  if (!parsed.ok) {
    showToast(`นำเข้าไม่ได้: ${parsed.errors[0] || "ไฟล์ไม่ถูกต้อง"}`, "error");
    return null;
  }
  return parsed;
}
// A review stamp: coloured border, label, a tick/cross and the date. Sized to
// the box the user dragged, never smaller than a readable minimum.
function drawStamp(ctx, a) {
  const kind = STAMP_KINDS[a.stampKind] || STAMP_KINDS.approved;
  const p = toBase(a.x, a.y), pb = toBase(a.x + a.w, a.y + a.h);
  const w = Math.abs(pb.x - p.x), h = Math.abs(pb.y - p.y);
  const x = Math.min(p.x, pb.x), y = Math.min(p.y, pb.y);
  const color = a.color || kind.color;
  const shape = a.stampShape || "rect";
  const opacity = effectiveAnnotOpacity(a);
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1.5, (a.strokeWidth || 2));
  // translucent plate so the text under the stamp is still partly readable
  const plate = () => {
    ctx.save();
    ctx.globalAlpha = opacity * 0.10;
    ctx.fill();
    ctx.restore();
  };
  ctx.beginPath();
  if (shape === "circle") {
    ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    plate(); ctx.stroke();
  } else if (shape === "star" || shape === "heart") {
    starHeartPath(ctx, shape, x, y, w, h);
    plate(); ctx.stroke();
  } else {
    ctx.rect(x, y, w, h);
    plate(); ctx.stroke();
  }
  // label, then the date under it, scaled to fit the plate
  const pad = Math.min(w, h) * 0.12;
  const innerW = Math.max(10, w - pad * 2);
  const innerH = Math.max(10, h - pad * 2);
  const hasDate = a.stampDate !== false && a.stampDateText !== "";
  const rows = hasDate ? 2 : 1;
  let fs = Math.min(innerH / (rows * 1.28), innerW / Math.max(4, kind.label.length * 0.62));
  fs = clamp(fs, 5, 64);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${fs}px ${a.fontFamily || "'Noto Sans Thai', Inter, sans-serif"}`;
  const label = `${kind.mark} ${kind.label}`;
  const totalH = fs * 1.28 * rows;
  const top = y + h / 2 - totalH / 2 + fs * 0.62;
  ctx.fillText(label, x + w / 2, top, innerW);
  if (hasDate) {
    const dfs = clamp(fs * 0.68, 5, 40);
    ctx.font = `600 ${dfs}px ${a.fontFamily || "'Noto Sans Thai', Inter, sans-serif"}`;
    ctx.fillText(a.stampDateText || stampDateText(), x + w / 2, top + fs * 1.28, innerW);
  }
  ctx.restore();
}
// Basic shapes for stamps, expressed in the box the user dragged.
function starHeartPath(ctx, shape, x, y, w, h) {
  const cx = x + w / 2, cy = y + h / 2, rx = w / 2, ry = h / 2;
  ctx.beginPath();
  if (shape === "star") {
    const spikes = 5;
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? 1 : 0.45;
      const ang = -Math.PI / 2 + (i * Math.PI) / spikes;
      const px = cx + Math.cos(ang) * rx * r;
      const py = cy + Math.sin(ang) * ry * r;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else {
    // a heart can be two arcs plus a point; this is the cheap approximation
    ctx.moveTo(cx, y + h * 0.95);
    ctx.bezierCurveTo(x - w * 0.08, y + h * 0.55, x + w * 0.12, y - h * 0.10, cx, y + h * 0.30);
    ctx.bezierCurveTo(x + w * 0.88, y - h * 0.10, x + w * 1.08, y + h * 0.55, cx, y + h * 0.95);
    ctx.closePath();
  }
}
/* ------------------------------------------------------------------ *
 * Handles (E1)
 *
 * Handles are drawn in screen pixels so they stay 32px whatever the zoom:
 * on a tablet at 300% a page-sized handle would be impossible to grab.
 * ------------------------------------------------------------------ */
const HANDLE_SIZE_PX = 32;      
const HANDLE_HIT_PX = 20;       // generous grab radius, half of the visual size
const ROTATE_OFFSET_PX = 34;    // the rotation knob sits above the top edge
// The eight box handles, in the annotation's own local frame.
const CORNER_HANDLES = [
  { id: "nw", fx: 0, fy: 0 }, { id: "n", fx: 0.5, fy: 0 },
  { id: "ne", fx: 1, fy: 0 }, { id: "e", fx: 1, fy: 0.5 },
  { id: "se", fx: 1, fy: 1 }, { id: "s", fx: 0.5, fy: 1 },
  { id: "sw", fx: 0, fy: 1 }, { id: "w", fx: 0, fy: 0.5 }
];
// Map a client point to the page-pixel space the overlay draws in.
//
// The overlay canvas only covers the visible window (state.viewRegion) and is
// stretched to that window's size, so a straight rect-based division is wrong:
// the browser applies `rs` scale plus the region origin when it paints. Undo
// exactly that here so handle hit testing and handle drawing agree.
function screenToPagePx(clientX, clientY) {
  const canvas = $("overlayRenderCanvas");
  if (!canvas) return { x: 0, y: 0 };
  const r = canvas.getBoundingClientRect();
  const reg = state.viewRegion;
  if (!reg || !r.width) return { x: 0, y: 0 };
  // US-54: the overlay box is snapped to the device pixel grid, so it can sit a
  // fraction of a CSS pixel away from the view region. Use the page rectangle
  // the overlay was actually drawn for (stored by drawOverlayNow) instead of
  // recomputing from reg, or pointer picking would drift by that fraction.
  const o = canvas._overlayRect;
  const x0 = o ? o.x0 : reg.x0, y0 = o ? o.y0 : reg.y0;
  const w = o ? o.w : reg.w, h = o ? o.h : reg.h;
  // css px per page px inside the region
  const sx = r.width / Math.max(1, w);
  const sy = r.height / Math.max(1, h);
  return {
    x: x0 + (clientX - r.left) / sx,
    y: y0 + (clientY - r.top) / sy
  };
}
function pxToNormX(px) { return px / Math.max(1, state.baseW || 1) / Math.max(1, state.zoom || 1); }
function pxToNormY(px) { return px / Math.max(1, state.baseH || 1) / Math.max(1, state.zoom || 1); }
function annotHasHandles(a) {
  return !!a && (isAnnotRotatable(a) || a.type === "highlight" ||
                 a.type === "underline" || a.type === "strike" ||
                 a.type === "line" || a.type === "arrow");
}
// Screen-space rectangles for every handle of the given annotation: the eight
// box handles (or two endpoint handles for a line) plus the rotation knob.
function annotationHandles(a) {
  if (!a) return [];
  const out = [];
  const W = Math.max(1, state.baseW || 1), H = Math.max(1, state.baseH || 1);
  const rot = annotRotation(a);
  if (a.type === "line" || a.type === "arrow") {
    for (const [id, p] of [["p1", a.p1], ["p2", a.p2]]) {
      if (!p) continue;
      out.push({ id, kind: "endpoint", x: p.x * W, y: p.y * H,
                 cx: p.x, cy: p.y, rotated: false });
    }
    return out;
  }
  const box = annotationBox(a);
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const push = (id, kind, lx, ly) => {
    const w = rotatePointAbout({ x: lx, y: ly }, { x: cx, y: cy }, rot);
    out.push({ id, kind, x: w.x * W, y: w.y * H, cx: w.x, cy: w.y, rotated: true });
  };
  for (const h of CORNER_HANDLES) {
    push(h.id, "corner", box.x0 + (box.x1 - box.x0) * h.fx, box.y0 + (box.y1 - box.y0) * h.fy);
  }
  if (isAnnotRotatable(a)) {
    // rotation knob: above the top edge, offset in screen pixels
    const localN = { x: cx, y: box.y0 - pxToNormY(ROTATE_OFFSET_PX) };
    const w = rotatePointAbout(localN, { x: cx, y: cy }, rot);
    out.push({ id: "rotate", kind: "rotate", x: w.x * W, y: w.y * H, cx: w.x, cy: w.y, rotated: true });
  }
  return out;
}
// Screen-space hit test of the handles. Called before annotation hit testing,
// so a handle wins over the shape it belongs to and over anything beneath.
function handleAtScreenPoint(screenX, screenY) {
  const sel = selectedAnnotation();
  if (!sel) return null;
  if (!annotHasHandles(sel)) return null;
  // rotate first: it is drawn above everything and is the easiest to miss
  const handles = annotationHandles(sel);
  const ordered = [...handles.filter(h => h.kind === "rotate"),
                   ...handles.filter(h => h.kind !== "rotate")];
  const R = HANDLE_HIT_PX;
  for (const h of ordered) {
    if (Math.abs(screenX - h.x) <= R && Math.abs(screenY - h.y) <= R) return h;
  }
  return null;
}
function selectedAnnotation() {
  if (!state.selectedAnnotId) return null;
  return (state.project.annotations || []).find(a => a.id === state.selectedAnnotId) || null;
}
function drawAnnotations(ctx, reg, opts = {}) {
  const list = opts.page != null
    ? state.project.annotations.filter(a => a.pdfId === state.project.activePdfId && Number(a.page) === Number(opts.page))
    : annotationsForPage();
  if (!list.length) return;
  if (opts.cull === false) {
    for (const a of list) drawAnnotation(ctx, a);
    return;
  }
  for (const a of list) {
    // Same culling as the marker layer: only touch what is on screen.
    const box = annotationBox(a);
    const x0 = box.x0 * state.baseW, x1 = box.x1 * state.baseW;
    const y0 = box.y0 * state.baseH, y1 = box.y1 * state.baseH;
    if (x1 < reg.x0 - 20 || x0 > reg.x0 + reg.w + 20) continue;
    if (y1 < reg.y0 - 20 || y0 > reg.y0 + reg.h + 20) continue;
    drawAnnotation(ctx, a);
  }
}
/* ------------------------------------------------------------------ *
 * PDF comments (annotations that were never flattened)
 *
 * A drawing that came back from review carries its remarks as PDF
 * annotations, not as pixels. pdf.js paints the highlight, the note icon
 * and free text, but a text note is only an icon on the sheet: its words
 * live in the annotation dictionary and used to be unreachable inside the
 * app. Read them per page and show them as numbered callouts on the
 * overlay, so the operator can actually read what the reviewer wrote.
 * ------------------------------------------------------------------ */
const COMMENT_KINDS = new Set([
  "Highlight", "Underline", "Squiggly", "StrikeOut", "Text", "FreeText",
  "Stamp", "Square", "Circle", "Ink", "Line", "Polygon", "Caret", "FileAttachment"
]);
function commentsFor(pdfId, page) {
  return state.pdfComments?.[`${pdfId}:${page}`] || [];
}
async function loadPageComments(pdfId, page) {
  if (!pdfId) return;
  const key = `${pdfId}:${page}`;
  state.pdfComments = state.pdfComments || {};
  if (state.pdfComments[key]) { drawOverlay(); return; }
  state.pdfComments[key] = [];
  try {
    const pdf = state.project.pdfs.find(p => p.id === pdfId);
    const doc = await getPdfDoc(pdf);
    if (!doc) return;
    const pdfPage = await doc.getPage(page);
    const vp = pdfPage.getViewport({ scale: 1 });
    const annots = await pdfPage.getAnnotations({ intent: "display" });
    const list = [];
    for (const a of annots) {
      if (!a || !COMMENT_KINDS.has(a.subtype)) continue;
      const body = ((a.contentsObj && a.contentsObj.str) || "").trim();
      // Popups only carry the same words again, and a bare icon says nothing.
      if (a.subtype === "Popup") continue;
      if (!body && a.subtype !== "FreeText" && a.subtype !== "Stamp") continue;
      const rect = a.rect || null;
      if (!rect) continue;
      // annotation rects are in PDF user space (origin bottom-left)
      const x0 = rect[0], x1 = rect[2], y0 = rect[1], y1 = rect[3];
      list.push({
        subtype: a.subtype,
        title: (a.titleObj && a.titleObj.str) || "",
        body,
        // normalised, y measured from the top like every other overlay item
        x: clamp(x0 / vp.width, 0, 1),
        y: clamp(1 - y1 / vp.height, 0, 1),
        w: clamp((x1 - x0) / vp.width, 0, 1),
        h: clamp((y1 - y0) / vp.height, 0, 1)
      });
    }
    // stable numbering so the callout list and the sheet agree
    list.sort((a, b) => a.y - b.y || a.x - b.x);
    list.forEach((c, i) => { c.no = i + 1; });
    state.pdfComments[key] = list;
    if (state.showPdfComments !== false) drawOverlay();
  } catch (err) {
    console.warn("อ่าน comment ของ PDF ไม่สำเร็จ", err);
  }
}
function drawComments(ctx, reg, opts = {}) {
  if (state.showPdfComments === false) return;
  const list = opts.pdfId
    ? commentsFor(opts.pdfId, opts.page)
    : commentsFor(state.project.activePdfId, pageNumber());
  if (!list.length || !state.baseW || !state.baseH) return;
  for (const c of list) {
    const p = toBase(c.x, c.y);
    if (opts.cull !== false) {
      if (p.x < reg.x0 - 40 || p.x > reg.x0 + reg.w + 40) continue;
      if (p.y < reg.y0 - 40 || p.y > reg.y0 + reg.h + 40) continue;
    }
    // The annotation's own highlight/free text is already in the PDF bitmap;
    // what is missing is the readable text, so draw the marker plus a label.
    const r = 9;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = "#B91C1C";
    ctx.fill();
    ctx.strokeStyle = "#7c2d12";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "700 10px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(c.no), p.x, p.y + 0.5);
    ctx.textAlign = "left";
    const label = c.body || c.subtype;
    const text = label.length > 46 ? label.slice(0, 45) + "…" : label;
    // US-37: a remark is a tag like any other, so its text follows the same
    // plate rule. The old paper-white box with the amber border was a second,
    // hard-coded background that ignored ความโปร่งแสงพื้นหลังป้าย, which meant
    // setting 0% still left a white panel on every remark. Now the label is
    // drawn by the shared tag painter: plate at tagPlateAlpha, halo at 0%, and
    // the remark keeps its own amber ring on the marker dot for identification.
    const size = tagSizePx();
    ctx.font = tagFont(size);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const tw = ctx.measureText(text).width;
    const padX = 5;
    const plateAlpha = tagPlateAlpha();
    const tx = p.x + r + 5, ty = p.y - (size + 6) / 2;
    if (tw > 0 && plateAlpha > 0) {
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(tx, ty, tw + padX * 2, size + 6, 3);
      else ctx.rect(tx, ty, tw + padX * 2, size + 6);
      ctx.fillStyle = `rgba(255,255,255,${plateAlpha})`;
      ctx.fill();
    }
    if (plateAlpha <= 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = Math.max(1.2, size * 0.16);
      ctx.strokeStyle = "rgba(255,255,255,0.82)";
      ctx.strokeText(text, tx + padX, p.y + 0.5);
    }
    ctx.font = tagFont(size);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = REMARK_TAG_COLOR;
    ctx.fillText(text, tx + padX, p.y + 0.5);
    ctx.textAlign = "left";
  }
}
// Marker size floors are deliberately low: on a dense floor plan the default
// looked bulky, and users wanted to shrink points well below it. Picking stays
// easy because the click radius is separate (see hitTest), so a tiny dot is
// still grabbable without being drawn large.
// One PDF point is 1/72 inch, so a millimetre is 72/25.4 points. Everything
// drawn on the overlay is measured in PDF points (page pixels) and scaled by
// the canvas transform, which is what makes a real-world width come out the
// same at every zoom and every render-quality setting.
const PT_PER_MM = 72 / 25.4;
// The drawing office reference: a 0.5 mm pen tip on a sheet printed 1:1.
// On screen at 100% that is 1.417 pt, i.e. about 1.42 CSS px.
const PEN_MM = 0.5;
const PEN_TIP_PT = PEN_MM * PT_PER_MM;
// Racks are drawn twice as heavy as wires, as before.
const RACK_WEIGHT = 2;
// Below about a point a canvas arc stops looking round and renders as a
// 2x2 block, so the dot radius has a floor even though the line does not.
const ENDPOINT_RADIUS_MIN_PT = 1.2;
const ENDPOINT_RADIUS_PT = PEN_TIP_PT * 0.75;
// US-37: remark tags used to be brown text on a paper-white plate. The plate is
// gone (it is a tag, so it follows tagPlateAlpha), and the text keeps the old
// readable brown so a remark still reads differently from a count tag.
const REMARK_TAG_COLOR = "#7c2d12";
function penScale() {
  // Marker and tag sizes still follow the pen slider: they are symbols, not
  // line weights, and the user needs them big enough to see and to tap.
  const r = clamp(Number(state.markerSize) || PEN_TO_PX[DEFAULT_PEN], MARKER_MIN_PX, MARKER_MAX_PX);
  return r / PEN_TO_PX[DEFAULT_PEN];
}
function nearestPen(px) {
  const n = Number(px) || PEN_TO_PX[DEFAULT_PEN];
  let best = DEFAULT_PEN, bestD = Infinity;
  for (const k of Object.keys(PEN_TO_PX)) {
    const d = Math.abs(PEN_TO_PX[k] - n);
    if (d < bestD) { bestD = d; best = Number(k); }
  }
  return best;
}
function applyPenSize(pen) {
  const px = clamp(PEN_TO_PX[pen] || PEN_TO_PX[DEFAULT_PEN], MARKER_MIN_PX, MARKER_MAX_PX);
  // The chosen pen also becomes the latest remembered tag text size.
  setTagSize(clamp(px, TAG_MIN_PX, TAG_MAX_PX));
  // Choosing a pen size still sets all three point kinds together, and each
  // kind remembers that choice as its latest used size.
  for (const kind of Object.keys(MARKER_SIZE_KEYS)) setMarkerSizeForKind(kind, px);
  drawOverlay();
  afterChange();
}
function strokeWidthFor(item) {
  // A real width in points, independent of the pen slider. Multiplying by
  // penScale here is what used to let the marker slider fatten every line on
  // the sheet.
  //
  // Wires and racks share one adjustable pen thickness (default thin
  // 0.20 mm). An item keeps its own lineWidthPt so each project/line
  // stays stable when reopened; moving the slider updates every
  // wire/rack in the open project.
  if (item && (item.type === "wire" || item.type === "rack")) {
    const own = Number(item.lineWidthPt);
    if (Number.isFinite(own) && own > 0) return clamp(own, WIRE_WIDTH_MIN_MM * PT_PER_MM, 12);
  }
  return wireWidthPt(state.wireWidthMm);
}

/* ---- Wire/rack line thickness (shared pen width) ------------------- *
 * The value is remembered in localStorage and applies to new wires and
 * racks, and moving the slider updates every wire/rack in the open
 * project immediately. Vertical runs (risers) draw a marker, not a line,
 * so they are unaffected.
 * ------------------------------------------------------------------ */
const WIRE_WIDTH_LS_KEY = "hiroisho_wire_width_mm";
// US-48: the default is the slider's smallest size, 0.20 mm (0.5669 pt), so a
// plain wire stays hairline on a dense plan. The user can still choose up to
// 2.0 mm, and every wire keeps its own frozen width once placed.
const WIRE_WIDTH_MIN_MM = 0.2, WIRE_WIDTH_MAX_MM = 2.0, WIRE_WIDTH_DEFAULT_MM = WIRE_WIDTH_MIN_MM;
function readWireWidthMm() {
  // A literal 0.2 for the same start-up ordering reason as the tag plate: this
  // runs while `state` is being created, before the consts above are live.
  try {
    const raw = localStorage.getItem("hiroisho_wire_width_mm");
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0.2 && n <= 2.0 ? n : 0.2;
  } catch (_) { return 0.2; }
}
function wireWidthPt(mm) {
  const m = clamp(Number(mm) || WIRE_WIDTH_DEFAULT_MM, WIRE_WIDTH_MIN_MM, WIRE_WIDTH_MAX_MM);
  return clamp(m * PT_PER_MM, 0.25, 12);
}
function setWireWidthMm(mm, { persist = true } = {}) {
  const m = clamp(Number(mm) || WIRE_WIDTH_DEFAULT_MM, WIRE_WIDTH_MIN_MM, WIRE_WIDTH_MAX_MM);
  state.wireWidthMm = Math.round(m * 100) / 100;
  if (persist) {
    try { localStorage.setItem(WIRE_WIDTH_LS_KEY, String(state.wireWidthMm)); } catch (_) {}
  }
  const pt = wireWidthPt(state.wireWidthMm);
  if (state.project && Array.isArray(state.project.items)) {
    let touched = false;
    for (const item of state.project.items) {
      if (item && (item.type === "wire" || item.type === "rack")) {
        item.lineWidthPt = pt;
        item.updatedAt = Date.now();
        touched = true;
      }
    }
    if (touched && typeof schedulePersist === "function") schedulePersist();
  }
  syncWireWidthUI();
  drawOverlayNow();
}
function syncWireWidthUI() {
  const mm = Number(state.wireWidthMm) || WIRE_WIDTH_DEFAULT_MM;
  const slider = $("inputWireWidthMm");
  if (slider && document.activeElement !== slider) slider.value = String(mm);
  const label = $("wireWidthValueLabel");
  if (label) {
    label.textContent = `${mm.toFixed(2)} mm · ${wireWidthPt(mm).toFixed(4)} pt`;
  }
}
// US-71: default shape for riser (vertical-point) markers. It only feeds
// newly placed points; risers already placed keep their own shape.
function setRiserShape(shape) {
  const next = normalizeRiserShape(shape);
  if (state.riserShape === next) return;
  state.riserShape = next;
  try { localStorage.setItem("hiroisho_riser_shape", String(next)); } catch (_) {}
  syncRiserShapeUI();
  drawOverlayNow();
}
function syncRiserShapeUI() {
  const sel = $("selectRiserMarkerShape");
  if (sel) sel.value = normalizeRiserShape(state.riserShape);
}
// Wire endpoints used to follow the marker size at 30%, which made them three
// times thicker than the wire itself and turned a folded run into a chain of
// discs covering the drawing underneath. They are now locked to the 0.5 mm
// pen tip next to ENDPOINT_RADIUS_PT, with a minimum radius purely so the dot
// keeps its round shape instead of rasterising as a block.
// Plate painted behind a tag so a wire running through it stays readable and
// does not steal the click. The opacity is a browser-wide user preference
// (state.tagPlateAlpha, 0..1, default 0), so the padding stays a constant but
// the alpha is read per draw. Lines, dots, tag text and annotation opacity are
// deliberately NOT tied to this value.
const TAG_BG_PAD = 1.5;
// Text halo used when there is no filled plate behind a tag.
const TAG_HALO_WIDTH = 2.4;
// These two run while the state object is still being built; the constants
// above are declared before `state` so they are already initialised here.
function tagPlateAlpha() {
  const n = Number(state && state.tagPlateAlpha);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}
function parseTagPlateValue(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(1, Math.max(0, n));
}
// Read once at start-up. No saved value keeps the 0% default. A value under
// the new key is always the user's latest choice (80% included). Only values
// from the old key other than its built-in 80% default are carried over once.
function readTagPlateAlpha() {
  try {
    const raw = localStorage.getItem(TAG_PLATE_LS_KEY);
    if (raw !== null && raw !== "") {
      const v = parseTagPlateValue(raw);
      return v === null ? TAG_PLATE_DEFAULT : v;
    }
    const old = parseTagPlateValue(localStorage.getItem(TAG_PLATE_OLD_LS_KEY));
    if (old !== null && Math.abs(old - 0.8) > 1e-9) return old;
    return TAG_PLATE_DEFAULT;
  } catch (_) { return TAG_PLATE_DEFAULT; }
}

/* ---- US-51 Smart Riser Hub (立上りハブ) ------------------------- *
 * One pin on the plan stands for a shared vertical drop: a board feeding
 * several circuits leaves the same riser, so every flat run that ends on the
 * pin picks up the same vertical length. The pin is drawn once, with a single
 * summary tag "1.5m ↑ [xN]", instead of one marker per run stacked on top of
 * each other.
 *
 * The metres are NOT copied onto the wires. Each run keeps its own cable and
 * conduit spec, and hiroishoData() adds the hub's metres to that run's own row,
 * so VVF2.0-3C/EP25 and VVF1.6-2C/EP16 each get +1.5m in their own line and no
 * spec is ever multiplied by N.
 * ------------------------------------------------------------------ */
const HUB_SNAP_DEFAULT_PX = 18;
const HUB_DEFAULT_METERS = 1.5;
const HUB_COLOR = "#a855f7";
// Boundary size is stored in base PDF pixels (the same page units the overlay
// and PDF export both draw in), so a hub keeps its physical size at every zoom.
const HUB_SIZE_MIN = 4;
const HUB_SIZE_MAX = 800;
const HUB_DEFAULT_DIAMETER = 36;
function hubItems(list) {
  return (list || pageItems()).filter(i => i && i.type === "hub");
}
function hubMetersOf(hub) {
  const n = Number(hub && hub.meters);
  return Number.isFinite(n) && n > 0 ? clamp(n, 0.1, 999) : HUB_DEFAULT_METERS;
}
function hubSnapPx() {
  const n = Number(state.hubSnapPx);
  return Number.isFinite(n) && n > 0 ? clamp(n, 5, 40) : HUB_SNAP_DEFAULT_PX;
}
function hubClampSize(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? clamp(n, HUB_SIZE_MIN, HUB_SIZE_MAX) : fallback;
}
// Legacy hubs (no shape/size) keep the old ring radius: max(4, markerRadius*0.62).
function hubLegacyDiameter(hub) {
  return 2 * Math.max(4, markerRadius(hub) * 0.62);
}
// One source of truth for the boundary: drawing, hit-test, click binding and
// panel readouts all go through this, so they can never disagree.
function hubBoundaryOf(hub) {
  const shape = normalizeHubShape(hub && hub.shape);
  const legacy = hubLegacyDiameter(hub);
  const s = hub && hub.size && typeof hub.size === "object" ? hub.size : {};
  if (shape === "circle") {
    const w = hubClampSize(s.w, legacy);
    return { shape, w, h: w, r: w / 2 };
  }
  const w = hubClampSize(s.w, legacy);
  if (shape === "square") return { shape, w, h: w, r: w / 2 };
  const h = hubClampSize(s.h, legacy);
  return { shape, w, h, r: Math.min(w, h) / 2 };
}
function hubShapePath(ctx, x, y, b) {
  ctx.beginPath();
  if (b.shape === "circle") ctx.arc(x, y, b.r, 0, Math.PI * 2);
  else ctx.rect(x - b.w / 2, y - b.h / 2, b.w, b.h);
}
// True only when the point is inside the hub's shape (no magnetic margin).
function hubContainsPoint(hub, pt) {
  if (!hub || !pt) return false;
  const b = hubBoundaryOf(hub);
  const dx = (pt.x - hub.x) * (state.baseW || 1);
  const dy = (pt.y - hub.y) * (state.baseH || 1);
  if (b.shape === "circle") return dx * dx + dy * dy <= b.r * b.r;
  return Math.abs(dx) <= b.w / 2 && Math.abs(dy) <= b.h / 2;
}
// The hub whose boundary covers this point, or null. Never moves the point.
function hubAtPoint(pt) {
  const hubs = hubItems();
  if (!hubs.length) return null;
  let best = null, bestD = Infinity;
  for (const h of hubs) {
    if (!hubContainsPoint(h, pt)) continue;
    const d = Math.hypot((h.x - pt.x) * (state.baseW || 1), (h.y - pt.y) * (state.baseH || 1));
    if (d < bestD) { best = h; bestD = d; }
  }
  return best;
}
function sameHubSheet(a, b) {
  if (!a || !b) return false;
  return String(a.pdfId || "") === String(b.pdfId || "") &&
    Number(a.page || 0) === Number(b.page || 0);
}
// A wire is connected to a hub when its first or last point lies inside the
// hub's boundary, or when an armed guide completion stored the binding by id.
function wireEndsAtHub(wire, hub) {
  if (!wire || wire.type !== "wire" || !hub || hub.type !== "hub") return false;
  if (!Array.isArray(wire.points) || !wire.points.length) return false;
  if (!sameHubSheet(wire, hub)) return false;
  // US-58: a run that auto-completed onto a guide keeps its endpoint exactly
  // on the guide's far end; the binding is stored by id (draft.hubIds).
  if (Array.isArray(wire.hubIds) && wire.hubIds.includes(hub.id)) return true;
  // Ordinary runs bind geometrically: the endpoint the user placed inside the
  // boundary counts, no per-wire flag required. Changing shape/size or dragging
  // the endpoint out updates the binding immediately.
  return hubContainsPoint(hub, wire.points[0]) ||
    hubContainsPoint(hub, wire.points[wire.points.length - 1]);
}
function wiresAtHub(hub, list) {
  return (list || pageItems()).filter(w => wireEndsAtHub(w, hub));
}
// Total vertical metres a run inherits from the hubs it touches. Both ends are
// checked: a run may leave one hub and land on another.
function hubVerticalForWire(wire, hubs) {
  if (!wire || wire.type !== "wire" || !hubs || !hubs.length) return 0;
  let total = 0;
  for (const hub of hubs) {
    if (wireEndsAtHub(wire, hub)) total += hubMetersOf(hub);
  }
  return total;
}
// Total run count per hub, for the [xN] tag: one tag, one number.
function hubWireCount(hub, list) {
  return wiresAtHub(hub, list).length;
}
// US-53: hubs a selected wire is tied to. A run can only bind to a hub on its
// own sheet (the same set hubAtPoint sees while drawing), and both ends count.
function hubsLinkedToWire(wire) {
  if (!wire || wire.type !== "wire") return [];
  return (state.project.items || []).filter(h => h && h.type === "hub" &&
    wireEndsAtHub(wire, h));
}
// Purple "ผูก Hub 1.5m ↑" chip(s) for the inspector. Metres and direction are
// always read from the live hub item, never copied onto the wire or hardcoded.
function hubChipHtmlForWire(wire) {
  return hubsLinkedToWire(wire).map(h => {
    const m = formatMeters(hubMetersOf(h));
    const d = h.dir === "↓" ? "↓" : "↑";
    return `<span class="spec-hub-chip inline-flex items-center px-1.5 py-0.5 rounded-full text-[9.5px] font-bold leading-none whitespace-nowrap" data-hub-chip="${escapeHtml(h.id)}" title="เส้นนี้ผูกกับ Hub ${m}m ${d} — แก้สเปกเส้นได้โดยไม่หลุดการผูก">ผูก Hub ${m}m ${d}</span>`;
  }).join("");
}
function newHubItem(pt) {
  const meterInput = $("inputHubMeters");
  const typed = Number(meterInput && meterInput.value);
  const shape = normalizeHubShape(state.hubShape);
  const b = hubBoundaryOf({ shape, size: state.hubSize, markerSize: state.markerSize });
  return {
    id: uid("hub"),
    type: "hub",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    x: clamp(pt.x, 0, 1),
    y: clamp(pt.y, 0, 1),
    meters: clamp(Number.isFinite(typed) && typed > 0 ? typed : HUB_DEFAULT_METERS, 0.1, 999),
    dir: state.hubDir === "↓" ? "↓" : "↑",
    shape,
    size: { w: b.w, h: b.h },
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    color: HUB_COLOR,
    updatedAt: Date.now()
  };
}
// Place or move a hub. Returns the hub so the caller can tie a wire to it.
function placeHub(pt) {
  pushUndo();
  const hub = newHubItem(pt);
  state.project.items.push(hub);
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
  return hub;
}
// US-51 rev: kept as a compatibility helper for the debug API. It no longer
// magnetises a nearby point: it only reports a hub whose boundary already
// contains the point, and returns the original point unchanged.
function snapToHub(pt) {
  const hub = hubAtPoint(pt);
  if (!hub) return null;
  const dist = Math.hypot((hub.x - pt.x) * (state.baseW || 1), (hub.y - pt.y) * (state.baseH || 1));
  return { hub, dist, x: pt.x, y: pt.y };
}
function hubHitTest(pt) {
  return hubAtPoint(pt);
}
// One boundary per hub plus one summary tag. Never a shape per wire.
function drawRiserHub(ctx, hub, reg, list) {
  if (!layerOn("markerCount") && !layerOn("tagWire") && !layerOn("tagCount")) return;
  const p = toBase(hub.x, hub.y);
  const b = hubBoundaryOf(hub);
  const pad = Math.max(b.w, b.h) / 2 + 40;
  if (reg && (p.x < reg.x0 - pad || p.x > reg.x0 + reg.w + pad ||
              p.y < reg.y0 - pad || p.y > reg.y0 + reg.h + pad)) return;
  const n = hubWireCount(hub, list);
  ctx.save();
  ctx.globalAlpha = 1;
  // Hollow boundary (circle / square / rectangle) so the plan underneath stays
  // readable; its size and shape are the same ones the hit-test uses.
  hubShapePath(ctx, p.x, p.y, b);
  ctx.fillStyle = "rgba(168,85,247,0.18)";
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = HUB_COLOR;
  ctx.stroke();
  // A small direction glyph inside the boundary: the drop runs up or down.
  const halfMin = Math.min(b.w, b.h) / 2;
  ctx.fillStyle = "#000000";
  ctx.font = `700 ${clamp(halfMin * 1.5, 7, 28).toFixed(1)}px "Noto Sans JP", "M PLUS 1p", Inter, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(hub.dir === "↓" ? "↓" : "↑", p.x, p.y);
  // Connected wires show as a short dashed outline outside the boundary.
  if (n > 0) {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.strokeStyle = "rgba(168,85,247,0.75)";
    hubShapePath(ctx, p.x, p.y,
      b.shape === "circle"
        ? { ...b, w: b.w + 5, h: b.h + 5, r: b.r + 2.5 }
        : { ...b, w: Math.min(HUB_SIZE_MAX, b.w + 5), h: Math.min(HUB_SIZE_MAX, b.h + 5) });
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
  // Single summary tag: "1.5m ↑ [x3]".
  const text = `${formatMeters(hubMetersOf(hub))}m ${hub.dir === "↓" ? "↓" : "↑"}${n > 1 ? ` [x${n}]` : ""}`;
  drawMovableTag(ctx, hub, { cx: p.x, cy: p.y - b.h / 2 - 4, text });
}

/* ---- Layer visibility --------------------------------------------- *
 * One place decides whether a built-from-parts piece of a plan item is
 * drawn, clickable and exported. Screen, hit test and PDF export all call
 * these, so the three can never disagree about what is showing.
 * ------------------------------------------------------------------ */
function layerOn(key) {
  const l = state.layers;
  return !l || l[key] !== false;
}
function tagLayerKey(item) {
  if (!item) return null;
  if (item.type === "count") return "tagCount";
  if (item.type === "wire") return "tagWire";
  if (item.type === "rack") return "tagRack";
  // A vertical point carries its own label, so hiding wires must not take it.
  if (item.type === "riser") return "riser";
  // US-57: a guide has no tag, but shapeVisible()/tagVisible() together answer
  // "is this item on screen and clickable", so both keys follow the guide layer.
  if (item.type === "guide") return "guide";
  return null;
}
function shapeLayerKey(item) {
  if (!item) return null;
  if (item.type === "count") return "count";
  if (item.type === "riser") return "riser";
  if (item.type === "wire") return "lineWire";
  if (item.type === "rack") return "lineRack";
  if (item.type === "guide") return "guide";
  return null;
}
// The marker body of a vertical point belongs to the riser layer, while its
// text label belongs to the tag side; both are checked separately where drawn.
function shapeVisible(item) {
  const k = shapeLayerKey(item);
  return k ? layerOn(k) : true;
}
function tagVisible(item) {
  const k = tagLayerKey(item);
  return k ? layerOn(k) : true;
}
function setLayers(patch, opts) {
  const o = opts || {};
  const prevGuide = layerOn("guide");
  Object.assign(state.layers, patch);
  writeJSON("hiroisho_layers", state.layers);
  // US-59: hiding the guide layer drops any guide selection, gesture or armed
  // capture at once. The items themselves stay in project.items untouched.
  if (!layerOn("guide")) clearGuideTransientState();
  // Hide the thing that is selected rather than leaving an invisible item with
  // handles on it.
  if (!o.keepSelection && state.selectedId) {
    const sel = state.project.items.find(i => i.id === state.selectedId);
    if (sel && (!shapeVisible(sel) || !tagVisible(sel))) {
      state.selectedId = null;
      state.drag = null;
    }
  }
  if (prevGuide !== layerOn("guide") && o.toast !== false) {
    showToast(layerOn("guide") ? "แสดงเส้นนำสายแล้ว" : "ซ่อนเส้นนำสายแล้ว", "info");
  }
  afterChange();
  syncLayerPanel();
}
function clearGuideTransientState() {
  // Selected guide: drop the selection and handles.
  if (state.selectedId) {
    const sel = state.project.items.find(i => i.id === state.selectedId);
    if (sel && sel.type === "guide") { state.selectedId = null; state.drag = null; }
  }
  if (state.drag) {
    const dr = state.project.items.find(i => i.id === state.drag.itemId);
    if (dr && dr.type === "guide") state.drag = null;
  }
  if (state.draft && state.draft.type === "guide") { state.draft = null; state.guideDrag = null; }
  state.guideBendSel = null;
  clearWireTransientState();
}
function markerKindForItem(item) {
  if (!item) return null;
  if (item.type === "count") return "count";
  if (item.type === "riser") return item.rack ? "rackRiser" : "wireRiser";
  return null;
}
function markerSizeForKind(kind) {
  if (kind === "rackRiser") return normalizeMarkerSize(state.rackRiserMarkerSize);
  if (kind === "wireRiser") return normalizeMarkerSize(state.wireRiserMarkerSize);
  return normalizeMarkerSize(state.markerSize);
}
function setMarkerSizeForKind(kind, value) {
  const key = MARKER_SIZE_KEYS[kind] ? kind : "count";
  const v = normalizeMarkerSize(value, markerSizeForKind(key));
  if (key === "rackRiser") state.rackRiserMarkerSize = v;
  else if (key === "wireRiser") state.wireRiserMarkerSize = v;
  else state.markerSize = v;
  try { localStorage.setItem(MARKER_SIZE_KEYS[key], String(v)); } catch (_) {}
  syncMarkerSizeUI();
  return v;
}
function syncMarkerSizeUI() {
  const rows = [
    ["count", "inputMarkerSize", "markerSizeCountValue"],
    ["wireRiser", "inputRiserMarkerSize", "markerSizeRiserValue"],
    ["rackRiser", "inputRackRiserMarkerSize", "markerSizeRackRiserValue"]
  ];
  for (const [kind, inputId, valueId] of rows) {
    const v = markerSizeForKind(kind);
    const el = $(inputId);
    if (el && document.activeElement !== el) el.value = String(v);
    const label = $(valueId);
    if (label) label.textContent = `${v}px`;
  }
}
function markerRadius(item) {
  // A per-item size wins, so points already placed keep their own size and
  // never follow the latest default selected afterwards.
  const own = Number(item && item.markerSize);
  let base;
  if (Number.isFinite(own) && own > 0) base = own;
  else if (markerKindForItem(item)) base = Number(state.legacyMarkerSize) || 9;
  else base = markerSizeForKind("count");
  return clamp(base, MARKER_MIN_PX, MARKER_MAX_PX);
}
// The border of a point-shaped mark follows the mark's radius: the old
// fixed 2.5px was thicker than a 1px point, so a smallest-size count marker
// looked like a solid blob instead of a point.
function markerShapeStrokeWidth(r) {
  return Math.max(0.5, Math.min(2.5, r * 0.5));
}
// Wire and rack endpoints follow the marker size instead of a fixed 2.4px dot,
// which ignored the slider completely.
function endpointRadius(item) {
  // Follows the adjustable pen width on thick settings, with a floor so the
  // dot marks where a run starts and ends clearly and stays circular.
  return Math.max(ENDPOINT_RADIUS_PT, ENDPOINT_RADIUS_MIN_PT, 2.0, strokeWidthFor(item) * 0.85);
}
function tagSizePx() {
  return normalizeTagSize(state && state.tagSize);
}
function formatTagSizePx(v) {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(1)));
}
function syncTagSizeUI() {
  const v = tagSizePx();
  const slider = $("inputTagSize");
  const label = $("tagSizeValue");
  if (slider && document.activeElement !== slider) slider.value = String(v);
  if (label) label.textContent = `${formatTagSizePx(v)} px`;
  const down = $("btnTagSizeDown");
  const up = $("btnTagSizeUp");
  if (down) down.disabled = v <= TAG_MIN_PX;
  if (up) up.disabled = v >= TAG_MAX_PX;
}
// Apply a new tag text size and remember it as the latest choice (localStorage)
// so the next session/project starts from the same size. Returns the clamped px.
function setTagSize(value) {
  const fallback = tagSizePx();
  const n = Number(value);
  const next = normalizeTagSize(Number.isFinite(n) ? n : fallback, fallback);
  state.tagSize = next;
  try { localStorage.setItem(TAG_SIZE_LS_KEY, String(next)); } catch (_) {}
  syncTagSizeUI();
  return next;
}
function shapePath(ctx, x, y, r, shape, rotation = 0) {
  // US-71: accept count shapes and riser arrow shapes ("up"/"down").
  shape = (COUNT_SHAPES.has(shape) || RISER_SHAPES.has(shape)) ? shape : "circle";
  ctx.beginPath();
  const rot = (rotation || 0) * Math.PI / 180;
  switch (shape) {
    // Boxes used to ignore rotation: a turned square came out looking exactly
    // like an unturned one, so the rotation slider looked broken. Draw them
    // through a rotated frame so the stored angle actually shows.
    case "square":
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.rect(-r, -r, r * 2, r * 2);
      ctx.restore();
      break;
    case "rect":
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.rect(-r * 1.35, -r * 0.8, r * 2.7, r * 1.6);
      ctx.restore();
      break;
    case "triangle": {
      for (let i = 0; i < 3; i++) {
        const a = rot - Math.PI / 2 + i * (Math.PI * 2 / 3);
        const px = x + Math.cos(a) * r * 1.15;
        const py = y + Math.sin(a) * r * 1.15;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath(); break;
    }
    case "hexagon":
    case "octagon": {
      const n = shape === "hexagon" ? 6 : 8;
      for (let i = 0; i < n; i++) {
        const a = rot + i * (Math.PI * 2 / n);
        const px = x + Math.cos(a) * r;
        const py = y + Math.sin(a) * r;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath(); break;
    }
    case "star": {
      const spikes = 5;
      for (let i = 0; i < spikes * 2; i++) {
        const rr = i % 2 === 0 ? r * 1.15 : r * 0.5;
        const a = rot - Math.PI / 2 + i * Math.PI / spikes;
        const px = x + Math.cos(a) * rr;
        const py = y + Math.sin(a) * rr;
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.closePath(); break;
    }
    // US-71: up/down arrows for riser (vertical-point) markers. Open paths:
    // the shaft plus the arrowhead, no closePath (filling an arrow would
    // paint a bogus polygon).
    case "up":
      ctx.moveTo(x, y + r * 0.6);
      ctx.lineTo(x, y - r);
      ctx.lineTo(x - r * 0.4, y - r + r * 0.4);
      ctx.lineTo(x + r * 0.4, y - r + r * 0.4);
      break;
    case "down":
      ctx.moveTo(x, y - r * 0.6);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r * 0.4, y + r - r * 0.4);
      ctx.lineTo(x + r * 0.4, y + r - r * 0.4);
      break;
    default:
      ctx.arc(x, y, r, 0, Math.PI * 2);
  }
}
// Tag label: red text, thin (like a 0.5 pen), no border and no background.
// Drawn centered horizontally, sitting just above the anchor point.
const labelWidthCache = new Map();
// Where a tag sits and how wide it is, in page pixels.
// Hit testing used to guess a small box around the anchor, so clicking the
// visible text missed as soon as the tag was wider than that guess (long
// Japanese labels, or a user-raised tag size). Both drawing and picking now
// ask this one function, so what you see is what you can grab.
function tagMetrics(ctx, cx, cy, text) {
  const size = tagSizePx();
  const out = { x: cx, y: cy, w: 0, h: size, size, baseline: "bottom" };
  if (!text) return out;
  const key = `${size}|${text}`;
  let w = labelWidthCache.get(key);
  if (w === undefined) {
    const prevFont = ctx.font;
    ctx.font = tagFont(size);
    w = ctx.measureText(text).width;
    ctx.font = prevFont;
    if (labelWidthCache.size > 500) labelWidthCache.clear();
    labelWidthCache.set(key, w);
  }
  out.w = w;
  return out;
}
function tagFont(size) {
  // Japanese font first, so half-width katakana (e.g. ﾄﾞ) keeps its dakuten attached.
  return `400 ${size}px 'Noto Sans JP', Inter, 'Noto Sans Thai', sans-serif`;
}
// `opts.halo` forces the text-stroke halo and skips the filled plate. US-49
// uses it for a tag the user has moved off its anchor: a plate there would
// cover the plan it was moved to reveal.
function labelBox(ctx, cx, cy, text, opts) {
  if (!text) return 0;
  const opt = opts && typeof opts === "object" ? opts : {};
  const forceHalo = Boolean(opt.halo);
  const size = tagSizePx();
  ctx.save();
  // Japanese font first, so half-width katakana (e.g. ﾄﾞ) keeps its dakuten attached.
  ctx.font = tagFont(size);
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  const w = tagMetrics(ctx, cx, cy, text).w;
  // A wire crossing the tag used to run straight through the characters, so the
  // label read as part of the line and clicking it picked the wrong item. A
  // light plate behind the text lifts it off the drawing without hiding the
  // plan underneath.
  const plateAlpha = forceHalo ? 0 : tagPlateAlpha();
  if (w > 0 && plateAlpha > 0) {
    const pad = TAG_BG_PAD;
    ctx.fillStyle = `rgba(255,255,255,${plateAlpha})`;
    ctx.fillRect(cx - w / 2 - pad, cy - size - pad * 0.5, w + pad * 2, size + pad * 1.5);
    ctx.font = tagFont(size);
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
  }
  // US-37: with no plate the label still has to survive a dense drawing, so it
  // gets a thin light halo instead. This is a stroke around the glyphs, not a
  // filled panel, so the plan stays visible between the characters.
  if (plateAlpha <= 0) {
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(1.2, size * 0.16);
    ctx.strokeStyle = "rgba(255,255,255,0.82)";
    ctx.strokeText(text, cx, cy);
  }
  ctx.fillStyle = opt.fill || PEN_RED;
  ctx.fillText(text, cx, cy);
  ctx.restore();
  return w;
}
function wireMethodLabel(item) {
  // US-69: wiring method / conduit method / riser direction lead, length trails.
  // Separator is the half-width ideographic comma U+FF64, one ASCII space sits
  // before the length, and there is no trailing "m" (rack/hub/count keep their
  // own helpers; itemLabel/inspector/takeoff never call this function).
  const dir = item.type === "riser" ? (item.dir === "↓" ? "↓" : "↑") : "";
  const method = item.wiringMethod || "ｺ";
  let head = dir + method;
  if (method === "ｶ" || method === "PF") {
    if (item.sharedConduit) head += "､(同一配管)";
    else if (item.conduitMethod) head += `､${item.conduitMethod}`;
  }
  return `${head} ${formatMeters(item.meters)}`;
}
function rackFittingCode(name) {
  const s = String(name || "");
  if (/水平|横/.test(s) && /エルボ|ｴﾙﾎﾞ/.test(s)) return "L";
  if (/立上/.test(s) && /エルボ|ｴﾙﾎﾞ/.test(s)) return "U";
  if (/立下/.test(s) && /エルボ|ｴﾙﾎﾞ/.test(s)) return "D";
  if (/チーズ|ﾁｰｽﾞ/.test(s)) return "T";
  if (/クロス|ｸﾛｽ/.test(s)) return "X";
  if (/エンド|ｷｬｯﾌﾟ/.test(s)) return "E";
  if (/エルボ|ｴﾙﾎﾞ/.test(s)) return "L";
  return "";
}
function rackLabel(item) {
  // Rack lines are horizontal only; vertical racks are point items.
  const code = rackFittingCode(item.fitting);
  const fit = code && item.fittingQty ? `「${code}x${item.fittingQty}」` : "";
  return `水平${formatMeters(item.meters)}${fit}`;
}
// Draw at most once per animation frame: pointermove can fire many times per
// frame, and a full redraw for each event makes the page stutter.
let overlayTimer = 0;
function drawOverlay() {
  if (overlayTimer) return;
  // ~60 fps. A timer is used instead of requestAnimationFrame because a
  // background tab pauses rAF, which would block every later redraw.
  overlayTimer = setTimeout(() => {
    overlayTimer = 0;
    drawOverlayNow();
  }, 16);
}
// Bounding-box test in page pixels, with room for the marker and its tag.
function itemInRegion(item, reg) {
  if (!reg) return true;
  const pad = 56;
  const right = reg.x0 + reg.w + pad, bottom = reg.y0 + reg.h + pad;
  const left = reg.x0 - pad, top = reg.y0 - pad;
  // US-51: a hub is a single point like a marker. Without this it fell through
  // to the polyline branch, had no `points`, and was culled on every frame.
  if (item.type === "hub") {
    const hb = hubBoundaryOf(item);
    const x = (Number(item.x) || 0) * state.baseW;
    const y = (Number(item.y) || 0) * state.baseH;
    return x + hb.w / 2 >= left && x - hb.w / 2 <= right &&
      y + hb.h / 2 >= top && y - hb.h / 2 <= bottom;
  }
  if (item.type === "count" || item.type === "riser") {
    const x = (Number(item.x) || 0) * state.baseW;
    const y = (Number(item.y) || 0) * state.baseH;
    return x >= left && x <= right && y >= top && y <= bottom;
  }
  const pts = item.points || [];
  if (!pts.length) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    const x = (Number(p.x) || 0) * state.baseW;
    const y = (Number(p.y) || 0) * state.baseH;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= left && minX <= right && maxY >= top && minY <= bottom;
}
// One counted marker: shape, tag and, when it is the selection, the ring and
// rotate knob. Shared with the PDF export through drawPageLayers.
function drawMarkerItem(ctx, item, showSelection) {
  // US-59: guides are never part of a PDF export or any page-raster path.
  // They are painted only by drawGuides() on the screen overlay.
  if (item && item.type === "guide") return;
  const selected = showSelection && item.id === state.selectedId;
  // US-51: a hub draws itself once per pin, with one summary tag.
  if (item.type === "hub") { drawRiserHub(ctx, item, null, null); return; }
  // A count point is two things on a plan: the marker where the item sits, and
  // the quantity label above it. They hide separately now, so turning the tag
  // off leaves the marker in place and vice versa.
  if (item.type === "count" && shapeVisible(item)) {
    const p = toBase(item.x, item.y);
    const r = markerRadius(item);
    const color = penItemColor(item);
    ctx.beginPath();
    ctx.fillStyle = hexA(color, POINT_MARKER_OPACITY);
    ctx.strokeStyle = color;
    ctx.lineWidth = markerShapeStrokeWidth(r);
    shapePath(ctx, p.x, p.y, r, normalizeCountShape(item.shape), item.rotation || 0);
    ctx.fill(); ctx.stroke();
    // The quantity is carried by the tag above the point only. Repeating it
    // inside the shape made the mark "x3" and hard to read on a dense plan.
    if (selected) {
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(p.x, p.y - 24, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#facc15";
      ctx.fill();
    }
  }
  if (item.type === "count" && tagVisible(item)) {
    drawMovableTag(ctx, item, countTagAnchor(item));
  }
  // Hiding a tag must hide the label, not the line itself. These guards used
  // to skip the whole polyline, so turning tags off made every wire vanish
  // from the sheet.
  if (item.type === "wire" || item.type === "rack") {
    const color = penItemColor(item);
    if (shapeVisible(item)) drawPolyLine(ctx, item.points, color, item);
    drawPolyTag(ctx, item);
  }
  // The vertical point used to sit inside the wire-tag guard, so hiding wire
  // labels erased the arrow as well. Its marker and its label are separate now.
  if (item.type === "riser" && shapeVisible(item)) {
    const p = toBase(item.x, item.y);
    const color = penItemColor(item);
    const rr = markerRadius(item);
    // US-70 follow-up: the default shape is a circle. Screen overlay and
    // every PDF export path share this painter.
    const shape = normalizeRiserShape(item.shape);
    if (shape === "up" || shape === "down") {
      // Arrows are open paths: stroke only (no fill).
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = markerShapeStrokeWidth(rr);
      shapePath(ctx, p.x, p.y, rr, shape, 0);
      ctx.stroke();
    } else if (shape !== "circle") {
      // rect/square: count-style tinted frame + stroke.
      ctx.beginPath();
      ctx.fillStyle = hexA(color, POINT_MARKER_OPACITY);
      ctx.strokeStyle = color;
      ctx.lineWidth = markerShapeStrokeWidth(rr);
      shapePath(ctx, p.x, p.y, rr, shape, 0);
      ctx.fill(); ctx.stroke();
    } else {
      // The circle is a light/translucent disc with a thin outline, the
      // same treatment as count markers (not a solid filled dot).
      ctx.beginPath();
      ctx.fillStyle = hexA(color, POINT_MARKER_OPACITY);
      ctx.strokeStyle = color;
      ctx.lineWidth = markerShapeStrokeWidth(rr);
      shapePath(ctx, p.x, p.y, rr, "circle", 0);
      ctx.fill(); ctx.stroke();
    }
    if (selected) {
      ctx.strokeStyle = "#facc15";
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(p.x, p.y, 13, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      // Rotate knob, same place as the count marker so hands learn one spot.
      ctx.beginPath();
      ctx.arc(p.x, p.y - 24, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#facc15";
      ctx.fill();
    }
  }
  if (item.type === "riser" && tagVisible(item)) {
    drawMovableTag(ctx, item, riserTagAnchor(item));
  }
}
// US-54: backing-store scale for the overlay canvas. The overlay must map one
// backing pixel to one real screen (device) pixel: page pixels × zoom × DPR.
// The old code reused the PDF bitmap's scale (zoom × DPR × quality, capped at
// 2.5), so on a 2x screen the browser resampled a 2.5x canvas down to 2x and a
// 2.5x canvas up to 4x at 200% zoom, softening every line, dot and ring. The
// PDF bitmap keeps its own scale; only the overlay is locked to the screen.
function overlayScaleFor(reg) {
  let s = Math.max(0.02, (state.zoom || 1) * deviceScale());
  const dim = Math.max(reg.w, reg.h) * s;
  if (dim > MAX_CANVAS_DIM) s *= MAX_CANVAS_DIM / dim;
  const px = reg.w * reg.h * s * s;
  if (px > MAX_CANVAS_PIXELS) s *= Math.sqrt(MAX_CANVAS_PIXELS / px);
  return Math.max(0.02, s);
}
// Set while the overlay is being painted: backing pixels per page pixel, plus
// the backing coordinate of the page origin. 0 means "not the overlay", so the
// PDF export path (drawPageLayers) draws exactly as it did before.
let overlaySnapK = 0;
let overlaySnapOX = 0;
let overlaySnapOY = 0;
function overlaySnapValue(v, originDev, k, devW) {
  const off = Math.round(devW) % 2 !== 0 ? 0.5 : 0;
  const d = v * k - originDev;
  return (Math.round(d - off) + off + originDev) / k;
}
function drawOverlayNow() {
  const canvas = $("overlayRenderCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const reg = state.viewRegion;
  if (!state.baseW || !state.baseH || !reg) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas._overlayRect = null;
    return;
  }
  // The overlay lives on the same page window as the PDF bitmap, so a
  // pointer-move repaint touches one screen of pixels, not the whole sheet.
  const rs = overlayScaleFor(reg);
  const z = state.zoom || 1;
  const dpr = deviceScale();
  const dz = z * dpr;
  // Keep the overlay backing store inside one 2048 px raster tile. Larger
  // canvases get resampled along their long side by the browser at some zoom
  // and DPR combinations (seen at 200% on a 2x screen: horizontal runs were
  // crisp but vertical ones were smeared). When the padded window would cross
  // that size, use a tighter window around the visible part of the sheet.
  let ov = reg;
  if (reg.w * rs > 2040 || reg.h * rs > 2040) {
    const v = viewRect();
    const W = state.baseW, H = state.baseH;
    if (v) {
      const vx0 = clamp(v.x0, 0, W), vx1 = clamp(v.x1, 0, W);
      const vy0 = clamp(v.y0, 0, H), vy1 = clamp(v.y1, 0, H);
      const padX = Math.max(0, Math.min(vx0 - reg.x0, reg.x0 + reg.w - vx1, (2036 / rs - (vx1 - vx0)) / 2));
      const padY = Math.max(0, Math.min(vy0 - reg.y0, reg.y0 + reg.h - vy1, (2036 / rs - (vy1 - vy0)) / 2));
      const nx0 = Math.max(reg.x0, vx0 - padX), nx1 = Math.min(reg.x0 + reg.w, vx1 + padX);
      const ny0 = Math.max(reg.y0, vy0 - padY), ny1 = Math.min(reg.y0 + reg.h, vy1 + padY);
      if (nx1 - nx0 > 1 && ny1 - ny0 > 1) ov = { x0: nx0, y0: ny0, w: nx1 - nx0, h: ny1 - ny0 };
    }
  }
  // Position the overlay in the workspace (not inside the scaled layer). When
  // the backing store maps 1:1 to device pixels, place the box on whole CSS
  // pixels and size it in whole CSS pixels: together with DPR 2 that gives an
  // even number of backing pixels on each side, the case the browser shows
  // without any resampling. (Odd-sized, fractional or huge canvases were
  // observed to get a sub-pixel smear on one axis.) If the budget capped the
  // scale, fall back to the closest whole-device-pixel box.
  const layer = $("canvasTransformLayer");
  const ws = $("canvasWorkspace");
  const lr = layer ? layer.getBoundingClientRect() : null;
  const wr = ws ? ws.getBoundingClientRect() : { left: 0, top: 0 };
  const oneToOne = Math.abs(rs - dz) < 1e-6;
  let devL, devT, ox, oy, bw, bh, cssW, cssH;
  if (oneToOne) {
    const cssLeft = Math.round(lr && lr.width ? lr.left + ov.x0 * z : wr.left + ov.x0 * z);
    const cssTop = Math.round(lr && lr.height ? lr.top + ov.y0 * z : wr.top + ov.y0 * z);
    ox = lr && lr.width ? (cssLeft - lr.left) / z : ov.x0;
    oy = lr && lr.height ? (cssTop - lr.top) / z : ov.y0;
    cssW = Math.max(1, Math.ceil((ov.x0 + ov.w - ox) * z));
    cssH = Math.max(1, Math.ceil((ov.y0 + ov.h - oy) * z));
    bw = Math.max(1, Math.round(cssW * dpr));
    bh = Math.max(1, Math.round(cssH * dpr));
    devL = Math.round(cssLeft * dpr);
    devT = Math.round(cssTop * dpr);
  } else {
    devL = lr && lr.width ? Math.round(lr.left * dpr + ov.x0 * dz) : Math.round(wr.left * dpr + ov.x0 * dz);
    devT = lr && lr.height ? Math.round(lr.top * dpr + ov.y0 * dz) : Math.round(wr.top * dpr + ov.y0 * dz);
    ox = lr && lr.width ? (devL - lr.left * dpr) / dz : ov.x0;
    oy = lr && lr.height ? (devT - lr.top * dpr) / dz : ov.y0;
    bw = Math.max(1, Math.ceil((ov.x0 + ov.w - ox) * rs));
    bh = Math.max(1, Math.ceil((ov.y0 + ov.h - oy) * rs));
    cssW = (bw / rs) * z;
    cssH = (bh / rs) * z;
  }
  if (canvas.width !== bw) canvas.width = bw;
  if (canvas.height !== bh) canvas.height = bh;
  canvas.style.position = "absolute";
  let leftCss = devL / dpr - wr.left;
  let topCss = devT / dpr - wr.top;
  canvas.style.left = `${leftCss}px`;
  canvas.style.top = `${topCss}px`;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  // Layout rounds CSS boxes internally; measure once and trim any leftover
  // fraction so the canvas edges stay on the intended device pixels.
  for (let pass = 0; pass < 2; pass++) {
    const r = canvas.getBoundingClientRect();
    const dx = r.left * dpr - devL, dy = r.top * dpr - devT;
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) break;
    leftCss -= dx / dpr; topCss -= dy / dpr;
    canvas.style.left = `${leftCss}px`;
    canvas.style.top = `${topCss}px`;
  }
  const pageW = bw / rs, pageH = bh / rs;
  canvas._overlayRect = { x0: ox, y0: oy, w: pageW, h: pageH };
  canvas._overlayPage = { x0: ox, y0: oy, w: pageW, h: pageH };
  ctx.setTransform(rs, 0, 0, rs, -ox * rs, -oy * rs);
  ctx.clearRect(ox - 1, oy - 1, pageW + 2, pageH + 2);
  overlaySnapK = rs;
  overlaySnapOX = ox * rs;
  overlaySnapOY = oy * rs;
  ctx.save();
  ctx.textBaseline = "middle";
  try {
    const pdfId = state.project.activePdfId;
    const page = pageNumber();
    const items = pageItems(pdfId, page);

    for (const item of items) {
      // Skip items that fall outside the rendered window: on a busy sheet most
      // items are off screen, and drawing them costs time every pointer move.
      if (!itemInRegion(item, ov)) continue;
      // US-57: guides live on the screen overlay only; they have their own
      // pass below so the screen-space band/handles never touch the export.
      if (item.type === "guide") continue;
      drawMarkerItem(ctx, item, true);
    }

    // US-58: which visible guide (if any) would be armed for the current wire
    // preview. Only that one gets the amber glow; the rest stay normal.
    let armedGuideId = null;
    if (state.tool === "wire" && state.draft && state.draft.type === "wire") {
      const pv = wirePreviewState();
      if (pv && pv.armed) armedGuideId = pv.armed.guideId;
    } else if (state.tool === "wire") {
      setWireArmedUI(false);
    }
    drawGuides(ctx, armedGuideId);
    drawDraft(ctx);
    drawAiZone(ctx);
    drawCalibration(ctx);
    if (penModeActive() && state.mouse && !state.drag && !state.draft) drawPenPick(ctx);
    // Markup goes above the counted markers: the user just drew it and expects
    // to see it, while a marker under a note is still clickable elsewhere.
    drawAnnotations(ctx, ov);
    if (state.annotDraft) drawAnnotation(ctx, state.annotDraft);
    // Selection frame and handles go last: nothing may cover them.
    if (state.selectedAnnotId) drawSelectionFrame(ctx, selectedAnnotation());
    // PDF remarks last, so a review comment is never hidden under a marker tag.
    drawComments(ctx, ov);
  } finally {
    overlaySnapK = 0;
    ctx.restore();
  }
}
function hexA(hex, a) {
  const h = String(hex || PEN_RED).replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
// The line and its label are drawn by separate calls, so one can be hidden
// without the other. drawPoly keeps the line, drawPolyTag keeps the label.
function drawPolyLine(ctx, points, color, item) {
  if (!points || points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  const baseWidth = strokeWidthFor(item);
  ctx.lineWidth = baseWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // All horizontal wires use a continuous (solid) line, whatever the wiring method.
  if (item.type === "wire") ctx.setLineDash([]);
  // US-54: on the screen overlay only, put horizontal/vertical runs on the
  // device pixel grid so both edges are crisp. The stored points are never
  // changed and the export path (overlaySnapK === 0) draws as before.
  const basePts = points.map(pt => toBase(pt.x, pt.y));
  let drawPts = basePts;
  let drawWidth = baseWidth;
  if (overlaySnapK > 0 && basePts.length >= 2) {
    let ortho = true;
    for (let i = 1; i < basePts.length; i++) {
      const dx = Math.abs(basePts[i].x - basePts[i - 1].x);
      const dy = Math.abs(basePts[i].y - basePts[i - 1].y);
      if (dx > 0.01 && dy > 0.01) { ortho = false; break; }
    }
    if (ortho) {
      let devW = baseWidth * overlaySnapK;
      // Snap the stroke width to whole device pixels when it is within a third
      // of a pixel of one (1.13 -> 1, 2.27 -> 2 at DPR 2). This removes the
      // faint half-covered fringe row on each side without fattening the line;
      // hairline widths below 0.85 device px keep their true width.
      const rw = Math.round(devW);
      if (devW >= 0.85 && rw >= 1 && Math.abs(devW - rw) <= 0.35) {
        devW = rw;
        drawWidth = rw / overlaySnapK;
      }
      drawPts = basePts.map(p => ({ x: p.x, y: p.y }));
      for (let i = 1; i < basePts.length; i++) {
        const a = basePts[i - 1], b = basePts[i];
        if (Math.abs(a.y - b.y) <= 0.01) {
          const y = overlaySnapValue((a.y + b.y) / 2, overlaySnapOY, overlaySnapK, devW);
          drawPts[i - 1].y = y; drawPts[i].y = y;
        } else if (Math.abs(a.x - b.x) <= 0.01) {
          const x = overlaySnapValue((a.x + b.x) / 2, overlaySnapOX, overlaySnapK, devW);
          drawPts[i - 1].x = x; drawPts[i].x = x;
        }
      }
      ctx.lineWidth = drawWidth;
    }
  }
  ctx.beginPath();
  drawPts.forEach((p, i) => {
    i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
  });
  ctx.stroke();
  ctx.setLineDash([]);
  // Only the two ends get a dot. Drawing one at every bend buried the plan
  // under a chain of circles on any wire that folds a few times.
  const er = endpointRadius(item);
  const ends = points.length > 1 ? [points[0], points[points.length - 1]] : points;
  for (const pt of ends) {
    const p = toBase(pt.x, pt.y);
    ctx.beginPath();
    ctx.arc(p.x, p.y, er, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (item.id === state.selectedId) {
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    points.forEach((pt, i) => {
      const p = toBase(pt.x, pt.y);
      i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}
function drawPolyTag(ctx, item) {
  if (!tagVisible(item)) return;
  const tag = polyTagAnchor(item, ctx);
  drawMovableTag(ctx, item, tag);
}
/* ---- US-51 hub panel controls ----------------------------------- */
function hubPanelItems() {
  return hubItems(pageItems());
}
function hubShapeLabel(shape) {
  return shape === "rect" ? "▬ สี่เหลี่ยมผืนผ้า" : shape === "square" ? "■ สี่เหลี่ยม" : "● วงกลม";
}
function syncHubPanel() {
  const selAny = state.project.items.find(i => i.id === state.selectedId && i.type === "hub") || null;
  const sel = selAny && selAny.pdfId === state.project.activePdfId && Number(selAny.page) === pageNumber() ? selAny : null;
  const dir = sel ? (sel.dir === "↓" ? "↓" : "↑") : (state.hubDir === "↓" ? "↓" : "↑");
  const metersVal = sel ? hubMetersOf(sel) : (Number(state.hubMeters) || HUB_DEFAULT_METERS);
  const boundary = sel
    ? hubBoundaryOf(sel)
    : hubBoundaryOf({ shape: state.hubShape, size: state.hubSize, markerSize: state.markerSize });
  const mEl = $("inputHubMeters");
  if (mEl && document.activeElement !== mEl) mEl.value = String(metersVal);
  const snapEl = $("inputHubSnapPx");
  if (snapEl && document.activeElement !== snapEl) snapEl.value = String(hubSnapPx());
  const up = $("btnHubDirUp"), down = $("btnHubDirDown");
  if (up) up.className = `flex-1 px-2 py-1 rounded-lg font-bold text-xs ${dir === "↑" ? "bg-violet-600 text-white" : "bg-gray-100 hover:bg-gray-200 text-gray-700"}`;
  if (down) down.className = `flex-1 px-2 py-1 rounded-lg font-bold text-xs ${dir === "↓" ? "bg-violet-600 text-white" : "bg-gray-100 hover:bg-gray-200 text-gray-700"}`;
  if (up) up.setAttribute("aria-pressed", dir === "↑" ? "true" : "false");
  if (down) down.setAttribute("aria-pressed", dir === "↓" ? "true" : "false");
  document.querySelectorAll("#hubShapeGroup [data-hub-shape]").forEach(btn => {
    const active = btn.dataset.hubShape === boundary.shape;
    btn.className = `hub-shape-btn min-h-[36px] px-1.5 py-1.5 rounded-lg font-bold text-[11px] ${active ? "bg-violet-600 text-white" : "bg-gray-100 hover:bg-gray-200 text-gray-700"}`;
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const circWrap = $("hubSizeCircleWrap"), wWrap = $("hubSizeWidthWrap"), hWrap = $("hubSizeHeightWrap");
  if (circWrap) circWrap.classList.toggle("hidden", boundary.shape !== "circle");
  if (wWrap) wWrap.classList.toggle("hidden", boundary.shape === "circle");
  if (hWrap) hWrap.classList.toggle("hidden", boundary.shape !== "rect");
  const lblW = $("lblHubWidth");
  if (lblW) lblW.textContent = boundary.shape === "square" ? "ด้าน (px)" : "ความกว้าง (px)";
  const round1 = (v) => String(Math.round(v * 10) / 10);
  const rEl = $("inputHubRadius");
  if (rEl && document.activeElement !== rEl) rEl.value = round1(boundary.r);
  const wEl = $("inputHubWidth");
  if (wEl && document.activeElement !== wEl) wEl.value = round1(boundary.w);
  const hEl = $("inputHubHeight");
  if (hEl && document.activeElement !== hEl) hEl.value = round1(boundary.h);
  const hubs = hubPanelItems();
  let wires = 0;
  for (const h of hubs) wires += hubWireCount(h);
  const summary = $("hubSummary");
  if (summary) summary.textContent = `${hubs.length} จุด · ${wires} สาย`;
  const list = $("hubList");
  if (list) {
    if (!hubs.length) {
      list.innerHTML = `<div class="text-gray-500 italic px-1">ยังไม่มีจุดฮับในหน้านี้ — กด “เพิ่มจุดฮับ” แล้วแตะบนแบบ</div>`;
    } else {
      list.innerHTML = hubs.map((h, i) => {
        const n = hubWireCount(h);
        const hb = hubBoundaryOf(h);
        const sizeText = hb.shape === "circle"
          ? `r ${Math.round(hb.r)}`
          : hb.shape === "square" ? `${Math.round(hb.w)}×${Math.round(hb.w)}` : `${Math.round(hb.w)}×${Math.round(hb.h)}`;
        const active = !!(sel && sel.id === h.id);
        const wireText = n > 1 ? `x${n}` : n === 1 ? "1 เส้น" : "ยังไม่มีสาย";
        return `<div class="flex items-center gap-1 rounded ${active ? "bg-violet-50 ring-1 ring-violet-400" : "bg-gray-50 border border-gray-200"}">
          <button type="button" class="hub-list-pick flex-1 min-w-0 text-left px-1.5 py-1.5" data-hub-pick="${escapeHtml(h.id)}" aria-pressed="${active ? "true" : "false"}" title="เลือกจุดฮับ #${i + 1}">
            <span class="block truncate text-violet-300 font-mono">#${i + 1} · ${formatMeters(hubMetersOf(h))}m ${h.dir === "↓" ? "↓" : "↑"}</span>
            <span class="block truncate text-gray-500">${escapeHtml(hubShapeLabel(hb.shape))} ${sizeText}px · ${wireText}</span>
          </button>
          <button type="button" class="hub-list-del shrink-0 w-8 h-8 rounded-lg text-red-500 hover:bg-red-50 flex items-center justify-center" data-hub-del="${escapeHtml(h.id)}" title="ลบจุดฮับ #${i + 1}" aria-label="ลบจุดฮับ #${i + 1}">✕</button>
        </div>`;
      }).join("");
    }
  }
  // Show the hub panel while the hub tool is active or a hub is selected, so a
  // hub can be picked and retuned with the select tool as well.
  const hubPanel = $("panelHubSettings");
  if (hubPanel) hubPanel.classList.toggle("hidden", !(state.tool === "hub" || !!selAny));
  // A wire whose ends changed (delete/undo) must re-report its [xN] at once.
  if (typeof drawOverlay === "function") drawOverlay();
}
function bindHubPanel() {
  const selHub = () => state.project.items.find(i => i.id === state.selectedId && i.type === "hub") || null;
  // Number typing fires input on every keystroke. One undo step per field
  // session: capture the before-snapshot on the first input, push it on change.
  let pending = null;
  const flushHubEdit = () => {
    if (pending && pending.dirty && snapshotItems() !== pending.snapshot) {
      state.history.undo.push(pending.snapshot);
      if (state.history.undo.length > 50) state.history.undo.shift();
      state.history.redo = [];
      updateUndoButtons();
    }
    pending = null;
  };
  const beginHubEdit = (key) => {
    if (pending && pending.key !== key) flushHubEdit();
    if (!pending) pending = { key, snapshot: snapshotItems(), dirty: false };
  };
  const applyMeters = (commit) => {
    const el = $("inputHubMeters");
    if (!el) return;
    const v = Number(el.value);
    const valid = Number.isFinite(v) && v > 0;
    const sel = selHub();
    if (valid) {
      const val = clamp(v, 0.1, 999);
      if (sel) beginHubEdit(sel.id + ":meters");
      else flushHubEdit();
      state.hubMeters = val;
      if (sel) {
        sel.meters = val;
        sel.updatedAt = Date.now();
        if (pending) pending.dirty = true;
        afterChange();
      }
    }
    if (commit) {
      flushHubEdit();
      syncHubPanel();
      if (el && valid) el.value = String(sel ? hubMetersOf(sel) : (Number(state.hubMeters) || HUB_DEFAULT_METERS));
    } else {
      syncHubPanel();
    }
  };
  $("inputHubMeters")?.addEventListener("input", () => applyMeters(false));
  $("inputHubMeters")?.addEventListener("change", () => applyMeters(true));
  const applySize = (field, commit) => {
    const id = field === "r" ? "inputHubRadius" : field === "w" ? "inputHubWidth" : "inputHubHeight";
    const el = $(id);
    if (!el) return;
    const v = Number(el.value);
    if (!Number.isFinite(v) || v <= 0) { if (commit) syncHubPanel(); return; }
    const sel = selHub();
    const shape = normalizeHubShape(sel ? sel.shape : state.hubShape);
    const cur = sel
      ? hubBoundaryOf(sel)
      : hubBoundaryOf({ shape: state.hubShape, size: state.hubSize, markerSize: state.markerSize });
    let w = cur.w, h = cur.h;
    if (shape === "circle") { w = clamp(v * 2, HUB_SIZE_MIN, HUB_SIZE_MAX); h = w; }
    else if (shape === "square") { w = clamp(v, HUB_SIZE_MIN, HUB_SIZE_MAX); h = w; }
    else if (field === "w") w = clamp(v, HUB_SIZE_MIN, HUB_SIZE_MAX);
    else h = clamp(v, HUB_SIZE_MIN, HUB_SIZE_MAX);
    const size = { w, h };
    if (sel) {
      beginHubEdit(sel.id + ":size:" + shape);
      sel.shape = shape;
      sel.size = size;
      sel.updatedAt = Date.now();
      if (pending) pending.dirty = true;
      afterChange();
    } else {
      flushHubEdit();
    }
    state.hubShape = shape;
    state.hubSize = { ...size };
    if (commit) flushHubEdit();
    syncHubPanel();
    if (commit) {
      const b = sel
        ? hubBoundaryOf(sel)
        : hubBoundaryOf({ shape: state.hubShape, size: state.hubSize, markerSize: state.markerSize });
      const model = field === "r" ? b.r : field === "w" ? b.w : b.h;
      el.value = String(Math.round(model * 10) / 10);
    }
  };
  $("inputHubRadius")?.addEventListener("input", () => applySize("r", false));
  $("inputHubRadius")?.addEventListener("change", () => applySize("r", true));
  $("inputHubWidth")?.addEventListener("input", () => applySize("w", false));
  $("inputHubWidth")?.addEventListener("change", () => applySize("w", true));
  $("inputHubHeight")?.addEventListener("input", () => applySize("h", false));
  $("inputHubHeight")?.addEventListener("change", () => applySize("h", true));
  const setDir = (d) => {
    flushHubEdit();
    const sel = selHub();
    state.hubDir = d;
    if (sel) {
      if ((sel.dir === "↓" ? "↓" : "↑") !== d) {
        pushUndo();
        sel.dir = d;
        sel.updatedAt = Date.now();
        afterChange();
      }
    }
    syncHubPanel();
  };
  $("btnHubDirUp")?.addEventListener("click", () => setDir("↑"));
  $("btnHubDirDown")?.addEventListener("click", () => setDir("↓"));
  document.querySelectorAll("#hubShapeGroup [data-hub-shape]").forEach(btn => {
    btn.addEventListener("click", () => {
      const shape = normalizeHubShape(btn.dataset.hubShape);
      const sel = selHub();
      const cur = sel
        ? hubBoundaryOf(sel)
        : hubBoundaryOf({ shape: state.hubShape, size: state.hubSize, markerSize: state.markerSize });
      flushHubEdit();
      const w = clamp(Math.max(cur.w, cur.h), HUB_SIZE_MIN, HUB_SIZE_MAX);
      const h = shape === "rect" ? clamp(cur.h, HUB_SIZE_MIN, HUB_SIZE_MAX) : w;
      const size = { w, h };
      if (sel) {
        const prevShape = normalizeHubShape(sel.shape);
        if (!sel.shape || !sel.size || prevShape !== shape) pushUndo();
        sel.shape = shape;
        sel.size = size;
        sel.updatedAt = Date.now();
        afterChange();
      }
      state.hubShape = shape;
      state.hubSize = { ...size };
      syncHubPanel();
    });
  });
  $("inputHubSnapPx")?.addEventListener("input", (e) => {
    const v = Number(e.target.value);
    state.hubSnapPx = clamp(Number.isFinite(v) && v > 0 ? v : HUB_SNAP_DEFAULT_PX, 5, 40);
    syncHubPanel();
  });
  $("btnHubReset")?.addEventListener("click", () => {
    flushHubEdit();
    const sel = selHub();
    state.hubMeters = HUB_DEFAULT_METERS;
    state.hubDir = "↑";
    state.hubShape = "circle";
    state.hubSize = { w: HUB_DEFAULT_DIAMETER, h: HUB_DEFAULT_DIAMETER };
    state.hubSnapPx = HUB_SNAP_DEFAULT_PX;
    if (sel) {
      pushUndo();
      sel.meters = HUB_DEFAULT_METERS;
      sel.dir = "↑";
      sel.shape = "circle";
      sel.size = { w: HUB_DEFAULT_DIAMETER, h: HUB_DEFAULT_DIAMETER };
      sel.updatedAt = Date.now();
      afterChange();
    }
    syncHubPanel();
    showToast("รีเซ็ตฮับเป็น 1.5m ↑ · วงกลม", "info");
  });
  // UXUI button: arm the hub tool with no hub selected so the next tap on the
  // plan creates a new pin using the current defaults, then edits that pin.
  $("btnHubAdd")?.addEventListener("click", () => {
    flushHubEdit();
    state.selectedId = null;
    setTool("hub");
    syncHubPanel();
    showToast("แตะตำแหน่งบนแบบเพื่อเพิ่มจุดฮับใหม่", "info");
  });
  // Hub list: pick a hub to edit it individually, or delete just that hub.
  $("hubList")?.addEventListener("click", (e) => {
    const del = e.target.closest("[data-hub-del]");
    if (del) {
      e.stopPropagation();
      const id = del.dataset.hubDel;
      const hub = state.project.items.find(i => i.id === id && i.type === "hub");
      if (!hub) return;
      flushHubEdit();
      pushUndo();
      removeItemIds([id]);
      if (state.selectedId === id) state.selectedId = null;
      afterChange();
      syncHubPanel();
      showToast("ลบจุดฮับแล้ว", "info");
      return;
    }
    const pick = e.target.closest("[data-hub-pick]");
    if (pick) {
      flushHubEdit();
      if (pick.dataset.hubPick) selectItem(pick.dataset.hubPick);
    }
  });
}

/* ---- US-49 Draggable tag + leader line ----------------------------- *
 * A tag never moves the item it describes: the user shifts only the text,
 * and the wire, rack or marker stays exactly where it was drawn. The shift
 * is stored on the item as tagOffset {dx, dy} in base PDF units, so it is
 * part of the project file and survives a page change or a reload.
 *
 * The offset is applied here rather than inside each anchor, so the anchor
 * still reports the true anchor point (the place the leader line must end)
 * and every tag kind (wire, rack, count, riser, remark) behaves the same.
 * ------------------------------------------------------------------ */
const TAG_OFFSET_HALO_PX = 12;   // room kept white around a shifted tag
const TAG_LEADER_MIN_PX = 3;     // below this a tag counts as unshifted
function tagOffsetOf(item) {
  const o = item && item.tagOffset;
  if (!o) return { dx: 0, dy: 0 };
  const dx = Number(o.dx), dy = Number(o.dy);
  return { dx: Number.isFinite(dx) ? dx : 0, dy: Number.isFinite(dy) ? dy : 0 };
}
function tagIsShifted(item) {
  const o = tagOffsetOf(item);
  return Math.abs(o.dx) > 0.01 || Math.abs(o.dy) > 0.01;
}
// US-65 + FIX-1: a wire the user moved under the old midpoint anchor stays
// exactly where it was saved. An untouched old file has a non-zero legacy
// offset without a marker; once the user drags such a tag we record the
// optional marker anchor:'mid' so it remains legacy even when the offset is
// dragged back to {0,0} (no jump to the start-point anchor). Offsets carrying
// anchor:'start' always use the new start-point anchor; everything without a
// marker and with a zero offset is an unshifted old tag and uses the new default.
function wireTagUsesLegacyMid(item) {
  if (!(item && item.type === "wire" && Array.isArray(item.points) && item.points.length >= 2)) return false;
  const anchor = item.tagOffset && item.tagOffset.anchor;
  if (anchor === "mid") return true;
  if (anchor === "start") return false;
  return tagIsShifted(item);
}
// US-65 + FIX-1: tag text colour. Every tag (wire, rack, count, riser,
// hub, remark) uses the bright red-pen ink PEN_RED so lines, tags, rails
// and up/down vertical points read as one uniform red pen. Font, halo,
// plate, leader colour and layer behaviour are unchanged.
function tagTextColor(item) {
  // Bright red-pen ink for every tag (wire, rack, riser, count, hub, remark).
  return PEN_RED;
}
// The point the leader line points back to: the centre of the line or marker
// the tag belongs to, never the tag itself. US-65: new/moved wire tags point
// back to P0 (the start of the run); legacy shifted wire tags keep the old
// midpoint leader so old projects stay pixel-identical.
function tagAnchorBase(item) {
  if (!item) return null;
  if (item.type === "wire" && Array.isArray(item.points) && item.points.length >= 2) {
    if (wireTagUsesLegacyMid(item)) return polyMidBase(item.points);
    return { x: item.points[0].x * state.baseW, y: item.points[0].y * state.baseH };
  }
  if (item.points && item.points.length) return polyMidBase(item.points);
  if (Number.isFinite(item.x) && Number.isFinite(item.y)) {
    return { x: item.x * state.baseW, y: item.y * state.baseH };
  }
  return null;
}
// Thin dotted leader from the shifted tag back to its anchor. Drawn before the
// text so the halo of the label covers the line where the two meet.
function drawLeaderLine(ctx, item, shifted) {
  const anchor = tagAnchorBase(item);
  if (!anchor) return;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = tagLeaderColor(item);
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(shifted.cx, shifted.cy);
  ctx.stroke();
  ctx.setLineDash([]);
  // A small dot on the anchor says where the tag came from, so the reader can
  // tell that the text is a label for that line and not for a neighbour.
  ctx.fillStyle = tagLeaderColor(item);
  ctx.beginPath();
  ctx.arc(anchor.x, anchor.y, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function tagLeaderColor(item) {
  return penItemColor(item);
}
// Draw one tag at its anchor plus any user shift. Shifted tags always use the
// halo (no filled plate) so a moved label can never hide the plan underneath.
function drawMovableTag(ctx, item, anchor) {
  if (!anchor || !anchor.text) return;
  const off = tagOffsetOf(item);
  const cx = anchor.cx + off.dx;
  const cy = anchor.cy + off.dy;
  const shifted = Math.abs(off.dx) > TAG_LEADER_MIN_PX || Math.abs(off.dy) > TAG_LEADER_MIN_PX;
  if (shifted) drawLeaderLine(ctx, item, { cx, cy });
  labelBox(ctx, cx, cy, anchor.text, { halo: shifted, fill: tagTextColor(item) });
}
// The tag as the pointer sees it: anchor plus shift.
function tagHitAnchor(item) {
  const anchor = tagAnchorFor(item);
  if (!anchor) return null;
  const off = tagOffsetOf(item);
  return { cx: anchor.cx + off.dx, cy: anchor.cy + off.dy, text: anchor.text };
}

// Point at half of the polyline length (base PDF units), so the tag sits
// centered on the line instead of at its last point.
function polyMidBase(points) {
  if (!points || !points.length) return { x: 0, y: 0 };
  if (points.length === 1) return toBase(points[0].x, points[0].y);
  const pts = points.map(pt => toBase(pt.x, pt.y));
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  if (!total) return pts[0];
  let left = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dy = pts[i].y - pts[i - 1].y;
    const len = Math.hypot(dx, dy) || 1;
    if (left <= len) {
      const t = left / len;
      return { x: pts[i - 1].x + dx * t, y: pts[i - 1].y + dy * t };
    }
    left -= len;
  }
  return pts[pts.length - 1];
}
/* ================================================================== *
 * US-57..US-59 — Guide line (เส้นนำสาย)
 * A guide is a project item { type:"guide", points:[A,B], pdfId, page,
 * area, system } with no Tag, no cable/conduit spec and no takeoff row.
 * It is drawn on the screen overlay only, in CSS-pixel units so the
 * 16 px band, 1 px axis, handles and badge keep their size at every zoom.
 * ================================================================== */
const GUIDE_T = Object.freeze({
  bandPx: 16, bandAlpha: 0.35, armedBandAlpha: 0.40,
  axisPx: 1, selectSlopPx: 4, capturePx: 8, minLenPx: 6,
  horizSnapDeg: 8, handlePx: 16, handleSizePx: 12,
  colorAxis: "#A16207", colorBand: "250,204,21",
  colorStartFill: "#FFFFFF", colorEndFill: "#F59E0B", colorEndStroke: "#78350F",
  colorSelected: "#2563EB", colorArmed: "#F59E0B",
  colorAutoOuter: "#064E3B", colorAutoInner: "#10B981",
  colorBadgeBg: "#0F172A", colorBadgeText: "#F8FAFC", colorBadgeArmedText: "#FEF3C7",
  // US-60/US-61 tokens from design_tokens.guide_bend_us60_us61.
  bendSizePx: 14, bendFill: "#DBEAFE", midFill: "#FFFFFF",
  targetActiveBg: "#2563EB", targetActiveText: "#FFFFFF",
  targetInactiveBg: "#FFFFFF", targetInactiveText: "#1F2937", targetInactiveBorder: "#64748B",
  // US-63/US-64 tokens (UI spec US-63/US-64).
  chainMinDupPx: 2, dragSlopPx: 4, chainRubberAxis: "#2563EB",
  chainStartFill: "#F59E0B", chainStartStroke: "#78350F",
  chainPointStroke: "#2563EB", chainPointFill: "#FFFFFF",
  targetMarkerStroke: "#A16207", targetRingOuter: "#047857", targetRingFill: "#D1FAE5",
  targetTagBg: "#064E3B", targetTagText: "#FFFFFF"
});
function guideItems(list) {
  return (list || pageItems()).filter(i => i && i.type === "guide" && Array.isArray(i.points) && i.points.length >= 2);
}
function guideLengthMeters(points) {
  return Array.isArray(points) && points.length >= 2 ? polyMeters(points) : 0;
}
// US-61: an older guide saved before autoTarget existed is read as "B" without
// rewriting the user's project. Only an explicit "A" changes the target.
// US-64 keeps this helper as the backward-compatible A/B view; the real target
// is now guideTargetIndex(), which can point at any waypoint.
function guideAutoTarget(item) {
  return item && item.autoTarget === "A" ? "A" : "B";
}
// US-64: 0..n-1 is the source of truth when present. Legacy guides without
// autoTargetIndex read autoTarget 'A' as 0 and anything else as the last point.
function guideTargetIndex(item) {
  if (!item || !Array.isArray(item.points) || item.points.length < 2) return 0;
  const n = item.points.length;
  const raw = item.autoTargetIndex;
  if (Number.isInteger(raw) && raw >= 0 && raw < n) return raw;
  return item.autoTarget === "A" ? 0 : n - 1;
}
function guideTargetLabelAt(n, index, full) {
  if (index <= 0) return full ? "A (ต้นเส้น)" : "A";
  if (index >= n - 1) return full ? "B (ปลายเส้น)" : "B";
  return `จุดหัก ${index}`;
}
function guideTargetLabel(item, index, full) {
  const n = item && Array.isArray(item.points) ? item.points.length : 2;
  const idx = Number.isInteger(index) ? index : guideTargetIndex(item);
  return guideTargetLabelAt(n, idx, full);
}
// Internal write: keeps autoTarget:'A'|'B' in sync for callers that still read
// the s60/s61 field. Never touches coordinates or already drawn wires.
function guideApplyTargetIndex(item, index) {
  if (!item || !Array.isArray(item.points) || item.points.length < 2) return -1;
  const n = item.points.length;
  const idx = clamp(Math.round(Number(index) || 0), 0, n - 1);
  item.autoTargetIndex = idx;
  item.autoTarget = idx === 0 ? "A" : "B";
  return idx;
}
function guideIsStraight(points) {
  return Array.isArray(points) && points.length === 2;
}
// Angle from the horizontal axis, folded into (-90, 90] so a guide drawn
// right-to-left is still 0° when it is horizontal. Only straight guides have
// one angle; bent guides show their total length instead (US-60).
function guideAngleDeg(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  const a = points[0], b = points[points.length - 1];
  const dx = (b.x - a.x) * (state.baseW || 1), dy = (b.y - a.y) * (state.baseH || 1);
  if (!dx && !dy) return 0;
  let deg = Math.atan2(dy, dx) * 180 / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg <= -90) deg += 180;
  return deg;
}
function formatGuideAngle(deg) {
  const n = Number(deg) || 0;
  if (Math.abs(n) < 0.05) return "0°";
  if (Math.abs(Math.abs(n) - 90) < 0.05) return "90°";
  return `${n.toFixed(1)}°`;
}
function guideBadgeText(points) {
  const len = `${guideLengthMeters(points).toFixed(2)} m`;
  // US-60: the angle belongs to a straight line only; a bent guide's badge
  // reports the total polyline length across all of its legs.
  return guideIsStraight(points) ? `${len} • ${formatGuideAngle(guideAngleDeg(points))}` : len;
}
// US-64: one undo step for choosing any waypoint as the auto-follow destination.
// Coordinates, segments and already drawn wires are deliberately untouched.
function setGuideTargetIndex(item, index) {
  if (!item || item.type !== "guide" || !Array.isArray(item.points) || item.points.length < 2) return false;
  const n = item.points.length;
  const next = Number(index);
  if (!Number.isInteger(next) || next < 0 || next >= n) return false;
  if (guideTargetIndex(item) === next && item.autoTargetIndex === next) return false;
  pushUndo();
  guideApplyTargetIndex(item, next);
  item.updatedAt = Date.now();
  afterChange();
  return true;
}
// US-61 compatible A/B setter for straight guides and older tests.
function setGuideTarget(item, target) {
  if (!item || item.type !== "guide" || !Array.isArray(item.points) || item.points.length < 2) return false;
  const nextIndex = target === "A" ? 0 : item.points.length - 1;
  return setGuideTargetIndex(item, nextIndex);
}
// US-60: choose which bend the inspector button targets: the bend last grabbed
// on the canvas when it is still valid, otherwise the last bend of the guide.
function selectedGuideBendIndex(item) {
  const n = item && Array.isArray(item.points) ? item.points.length : 0;
  if (n < 3) return -1;
  const sel = state.guideBendSel;
  if (sel && sel.guideId === item.id && Number.isInteger(sel.index) && sel.index >= 1 && sel.index <= n - 2) return sel.index;
  return n - 2;
}
// US-60: deleting one waypoint joins its two neighbouring legs back into one
// straight leg. One undo step; the final bend leaves a plain [A,B] guide.
function removeGuideBend(item, index) {
  if (!item || item.type !== "guide" || !Array.isArray(item.points) || item.points.length <= 2) return false;
  const n = item.points.length;
  let idx = index;
  if (!Number.isInteger(idx) || idx < 1 || idx > n - 2) idx = n - 2;
  const curTarget = guideTargetIndex(item);
  pushUndo();
  item.points.splice(idx, 1);
  // US-64: keep the same waypoint selected. Removing the destination itself
  // falls back to the new last point B; removing an earlier bend shifts the
  // index down by one so an inner destination stays the same point.
  let nextTarget;
  if (idx === curTarget) nextTarget = item.points.length - 1;
  else nextTarget = idx < curTarget ? curTarget - 1 : curTarget;
  guideApplyTargetIndex(item, nextTarget);
  if (state.guideBendSel && state.guideBendSel.guideId === item.id) state.guideBendSel = null;
  item.updatedAt = Date.now();
  afterChange();
  showToast("เอาจุดหักออกแล้ว", "success");
  return true;
}
// Drawing rule shared by the guide tool and by handle drags: Shift locks to
// 0°/90°, a near-horizontal drag (≤8°) snaps to exactly 0°, anything else is
// kept as drawn. Returns a normalised point (x, y) relative to the fixed end a.
function guideSnapPoint(a, b, shiftKey) {
  const W = state.baseW || 1, H = state.baseH || 1;
  const dx = (b.x - a.x) * W, dy = (b.y - a.y) * H;
  if (!dx && !dy) return { x: b.x, y: b.y };
  let ex = b.x, ey = b.y;
  if (shiftKey) {
    if (Math.abs(dx) >= Math.abs(dy)) ey = a.y; else ex = a.x;
  } else {
    const ang = Math.abs(dx) < 1e-9 ? 90 : Math.atan2(Math.abs(dy), Math.abs(dx)) * 180 / Math.PI;
    if (ang <= GUIDE_T.horizSnapDeg + 1e-9) ey = a.y;
  }
  return { x: ex, y: ey };
}
function guideChainActive() {
  return !!(state.draft && state.draft.type === "guide" && state.draft.mode === "chain");
}
// US-63: press-drag still draws the old straight A→B guide. Until the pointer
// travels past the small drag slop it is treated as the first click of a chain.
function beginGuideDraft(pt, e) {
  const a = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
  state.draft = { type: "guide", mode: "pending", points: [{ ...a }] };
  state.guideDrag = { pointerId: e?.pointerId, start: a, shiftKey: !!e?.shiftKey, moved: false };
  state.selectedId = null;
  state.selectedAnnotId = null;
  state.wireTargetPick = null;
  updateInspector();
  drawOverlay();
}
function updateGuideDraft(pt, e) {
  const d = state.draft;
  if (!d || d.type !== "guide" || !state.guideDrag) return;
  const gd = state.guideDrag;
  const raw = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
  const a = d.points[0];
  const movedPx = Math.hypot((raw.x - a.x) * (state.baseW || 1), (raw.y - a.y) * (state.baseH || 1)) * (state.zoom || 1);
  if (!gd.moved && movedPx >= GUIDE_T.dragSlopPx - 1e-9) {
    gd.moved = true;
    d.mode = "drag";
  }
  if (d.mode === "drag") {
    // US-66: Ortho on = Shift-equivalent 0°/90° lock for new guide legs.
    const b = guideSnapPoint(a, raw, !!state.ortho || !!e?.shiftKey);
    d.points = [{ x: a.x, y: a.y }, { x: clamp(b.x, 0, 1), y: clamp(b.y, 0, 1) }];
  }
  gd.shiftKey = !!e?.shiftKey;
  gd.lastRaw = { x: raw.x, y: raw.y };
}
// US-63: total CSS-pixel length of every placed leg (chain) or the single
// A→B leg (drag). The minimum-length gate is measured on the committed points.
function guideDraftLengthPx(d) {
  if (!d || !Array.isArray(d.points) || d.points.length < 2) return 0;
  let px = 0;
  for (let i = 1; i < d.points.length; i++) {
    px += Math.hypot((d.points[i].x - d.points[i - 1].x) * (state.baseW || 1),
                     (d.points[i].y - d.points[i - 1].y) * (state.baseH || 1)) * (state.zoom || 1);
  }
  return px;
}
// US-63 chain: the preview only snaps 0°/90° while Shift is held; it never
// applies the old horizontal auto-snap, so L/U/Z routes follow the clicks.
function guideChainPreviewPoint(d) {
  if (!guideChainActive() || !state.mouse || !Array.isArray(d.points) || !d.points.length) return null;
  if (!insidePage(state.mouse)) return null;
  const last = d.points[d.points.length - 1];
  const raw = { x: clamp(state.mouse.x, 0, 1), y: clamp(state.mouse.y, 0, 1) };
  // US-66: Ortho on locks every open chain leg like Shift; with Ortho off the
  // s63 behaviour is untouched (free rubber-band, Shift locks temporarily).
  const snapped = (state.ortho || d.shiftKey) ? guideSnapPoint(last, raw, true) : raw;
  return { x: clamp(snapped.x, 0, 1), y: clamp(snapped.y, 0, 1) };
}
// A pen tap in the guide tool starts the same chain directly (no drag gesture).
function startGuideChainAt(pt) {
  const a = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
  state.draft = { type: "guide", mode: "chain", points: [{ ...a }], shiftKey: false };
  state.guideDrag = null;
  state.selectedId = null;
  state.selectedAnnotId = null;
  state.wireTargetPick = null;
  state.mouse = { x: a.x, y: a.y };
  updateInspector();
  syncGuideChainUI();
  drawOverlay();
}
function appendGuideChainPoint(norm, e) {
  if (!guideChainActive()) return -1;
  const d = state.draft;
  const last = d.points[d.points.length - 1];
  let p = { x: clamp(norm.x, 0, 1), y: clamp(norm.y, 0, 1) };
  if ((state.ortho || e?.shiftKey) && last) {
    const snapped = guideSnapPoint(last, p, true);
    p = { x: clamp(snapped.x, 0, 1), y: clamp(snapped.y, 0, 1) };
  }
  const dupPx = Math.hypot((p.x - last.x) * (state.baseW || 1), (p.y - last.y) * (state.baseH || 1)) * (state.zoom || 1);
  if (dupPx < GUIDE_T.chainMinDupPx - 1e-9) return -1;
  d.points.push(p);
  d.shiftKey = !!e?.shiftKey;
  state.mouse = { x: p.x, y: p.y };
  syncGuideChainUI();
  drawOverlay();
  return d.points.length - 1;
}
function removeLastGuideChainPoint() {
  if (!guideChainActive()) return false;
  const d = state.draft;
  d.points.pop();
  if (!d.points.length) {
    state.draft = null;
    state.guideDrag = null;
    state.mouse = null;
  } else {
    const last = d.points[d.points.length - 1];
    state.mouse = { x: last.x, y: last.y };
  }
  syncGuideChainUI();
  drawOverlay();
  return true;
}
function cancelGuideChainDraft() {
  if (!guideChainActive()) return false;
  state.draft = null;
  state.guideDrag = null;
  state.mouse = null;
  syncGuideChainUI();
  drawOverlay();
  return true;
}
// One click/tap chain becomes one guide item with every waypoint in order and
// the US-64 defaults: autoTarget 'B' (last point) plus autoTargetIndex n-1.
function finishGuideChainDraft() {
  if (!guideChainActive()) return false;
  const d = state.draft;
  if (!Array.isArray(d.points) || d.points.length < 2) return false;
  if (guideDraftLengthPx(d) < GUIDE_T.minLenPx - 1e-6) return false;
  const pts = d.points.map(p => ({ x: p.x, y: p.y }));
  state.draft = null;
  state.guideDrag = null;
  state.mouse = null;
  const item = {
    id: uid("gd"),
    type: "guide",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    points: pts,
    autoTarget: "B",
    autoTargetIndex: pts.length - 1,
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  };
  pushUndo();
  state.project.items.push(item);
  state.selectedId = item.id;
  state.guideBendSel = null;
  rememberPageFloor(state.project.activeArea.floor);
  syncGuideChainUI();
  afterChange();
  return true;
}
// Floating 'จบเส้นนำสาย' bar is shown only while a click/tap chain is open.
function syncGuideChainUI() {
  syncGuideChainHint();
  const bar = $("guideChainFloatingBar");
  const on = guideChainActive();
  const btn = $("btnFinishGuideChain");
  if (btn) btn.disabled = !on || !state.draft || state.draft.points.length < 2;
  if (!bar) return;
  bar.classList.toggle("hidden", !on);
  if (!on) {
    bar.classList.remove("is-bottom");
    bar.dataset.side = "top";
    return;
  }
  floatRestorePos("guideChainFloatingBar");
  positionGuideChainBar();
}
function positionGuideChainBar() {
  if (!guideChainActive()) return;
  const bar = $("guideChainFloatingBar"), ws = $("canvasWorkspace"), layer = $("canvasTransformLayer");
  if (!bar || !ws || bar.classList.contains("hidden") || !state.mouse) return;
  // Once the user has dragged this window, its chosen position owns it; do
  // not make it jump between top/bottom while the pen moves around.
  if (bar.dataset.floatMoved === "1") return;
  const wr = ws.getBoundingClientRect(), br = bar.getBoundingClientRect();
  const lr = layer ? layer.getBoundingClientRect() : null;
  if (!wr.width || !wr.height || !lr || !lr.width) return;
  const cx = lr.left + state.mouse.x * lr.width, cy = lr.top + state.mouse.y * lr.height;
  const pad = 48;
  const near = cx >= br.left - pad && cx <= br.right + pad && cy >= br.top - pad && cy <= br.bottom + pad;
  if (!near) return;
  let side = bar.dataset.side === "bottom" ? "bottom" : "top";
  const preferred = cy < wr.top + wr.height / 2 ? "bottom" : "top";
  side = preferred === side ? (side === "top" ? "bottom" : "top") : preferred;
  bar.dataset.side = side;
  bar.classList.toggle("is-bottom", side === "bottom");
}
function endGuideDraft(commit) {
  const d = state.draft;
  const gd = state.guideDrag;
  state.guideDrag = null;
  if (!d || d.type !== "guide") { syncGuideChainUI(); drawOverlay(); return; }
  if (!commit) {
    state.draft = null;
    state.mouse = null;
    syncGuideChainUI();
    drawOverlay();
    return;
  }
  // A press that never moved past the slop is a click: keep A and enter the
  // multi-point chain mode with the floating finish bar visible.
  if (d.mode === "pending") {
    const a = d.points[0];
    d.mode = "chain";
    d.points = [{ x: a.x, y: a.y }];
    d.shiftKey = false;
    state.mouse = { x: a.x, y: a.y };
    syncGuideChainUI();
    drawOverlay();
    return;
  }
  if (d.mode !== "drag") { syncGuideChainUI(); drawOverlay(); return; }
  state.draft = null;
  if (guideDraftLengthPx(d) < GUIDE_T.minLenPx - 1e-6) { drawOverlay(); return; }
  const item = {
    id: uid("gd"),
    type: "guide",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    points: [{ x: d.points[0].x, y: d.points[0].y }, { x: d.points[1].x, y: d.points[1].y }],
    // US-61: every new guide follows to B (the line end) until the inspector
    // is used to switch it. US-64 adds the explicit index (1 for this 2-point guide).
    autoTarget: "B",
    autoTargetIndex: 1,
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  };
  pushUndo();
  state.project.items.push(item);
  state.selectedId = item.id;
  state.guideBendSel = null;
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
}

/* ---- Guide screen drawing (overlay only, never export) ------------- */
function guideCanvasMetrics() {
  const layer = $("canvasTransformLayer"), ws = $("canvasWorkspace");
  if (!layer || !ws) return null;
  const lr = layer.getBoundingClientRect(), wr = ws.getBoundingClientRect();
  if (!lr.width || !wr.width) return null;
  const z = state.zoom || 1;
  return { x0: (wr.left - lr.left) / z, y0: (wr.top - lr.top) / z, x1: (wr.right - lr.left) / z, y1: (wr.bottom - lr.top) / z };
}
function drawGuideBadge(ctx, anchor, text, u, opts) {
  const armed = !!(opts && opts.armed);
  ctx.save();
  ctx.font = `600 ${11 * u}px Inter, "Noto Sans Thai", system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const tw = ctx.measureText(text).width;
  const padX = 6 * u, padY = 3 * u;
  const bw = tw + padX * 2, bh = 11 * u + padY * 2;
  let top = anchor.y - 12 * u - bh;
  let cx = anchor.x;
  const m = guideCanvasMetrics();
  if (m) {
    // Near the top edge the badge flips below the axis, and it never leaves
    // the visible workspace horizontally.
    if (top < m.y0 + 4 * u) top = anchor.y + 12 * u;
    const minC = m.x0 + 4 * u + bw / 2, maxC = m.x1 - 4 * u - bw / 2;
    if (maxC >= minC) cx = clamp(cx, minC, maxC);
  }
  const x = cx - bw / 2, y = top, r = 4 * u;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, bw, bh, r); else ctx.rect(x, y, bw, bh);
  ctx.fillStyle = GUIDE_T.colorBadgeBg;
  ctx.fill();
  ctx.fillStyle = armed ? GUIDE_T.colorBadgeArmedText : GUIDE_T.colorBadgeText;
  ctx.fillText(text, x + padX, y + bh / 2 + 0.5 * u);
  ctx.restore();
}
// US-60: offset one side of a polyline by a fixed screen distance. Interior
// vertices use the miter intersection of the neighbouring leg normals, so the
// selected outline / armed glow follows every bend without gaps. For a straight
// two-point guide this reduces exactly to the s59 parallel line.
function guideOffsetPolyline(pts, off, side) {
  const n = pts.length, out = [];
  const segN = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y;
    const len = Math.hypot(dx, dy) || 1;
    segN.push({ x: -dy / len, y: dx / len });
  }
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      out.push({ x: pts[0].x + side * off * segN[0].x, y: pts[0].y + side * off * segN[0].y });
    } else if (i === n - 1) {
      const nn = segN[n - 2];
      out.push({ x: pts[i].x + side * off * nn.x, y: pts[i].y + side * off * nn.y });
    } else {
      const n1 = segN[i - 1], n2 = segN[i];
      const denom = 1 + (n1.x * n2.x + n1.y * n2.y);
      let mx, my;
      if (Math.abs(denom) < 1e-6) { mx = n1.x; my = n1.y; }
      else {
        mx = (n1.x + n2.x) / denom; my = (n1.y + n2.y) / denom;
        const ml = Math.hypot(mx, my);
        if (ml > 4) { mx = mx * 4 / ml; my = my * 4 / ml; }
      }
      out.push({ x: pts[i].x + side * off * mx, y: pts[i].y + side * off * my });
    }
  }
  return out;
}
function drawGuideSideLines(ctx, pts, u, offsetPx, widthPx, style) {
  const P = Array.isArray(pts) ? pts : [];
  if (P.length < 2) return;
  ctx.save();
  ctx.strokeStyle = style;
  ctx.lineWidth = widthPx * u;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  for (const s of [-1, 1]) {
    const q = guideOffsetPolyline(P, offsetPx * u, s);
    ctx.beginPath();
    q.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.stroke();
  }
  ctx.restore();
}
function drawGuideShape(ctx, pts, u, opts) {
  const o = opts || {};
  const armed = !!o.armed, selected = !!o.selected;
  const P = (Array.isArray(pts) ? pts : []).filter(Boolean);
  if (P.length < 2) return;
  const n = P.length;
  // US-64: any waypoint can be the destination. End targets keep the exact
  // s60/s61 arrow/ring drawing; an inner target draws the arrow over that
  // bend and leaves both outer endpoints labelled A and B.
  const targetIdx = Number.isInteger(o.targetIndex)
    ? clamp(o.targetIndex, 0, n - 1)
    : (o.target === "A" ? 0 : n - 1);
  const isStartTarget = targetIdx === 0;
  const isEndTarget = targetIdx === n - 1;
  const T = P[targetIdx];
  const adj = P[targetIdx === 0 ? 1 : targetIdx - 1];
  const dx = T.x - adj.x, dy = T.y - adj.y;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-6 ? dx / len : 1, uy = len > 1e-6 ? dy / len : 0;
  const px = -uy, py = ux;
  ctx.save();
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  // Highlight band: 16 CSS px, butt caps, opacity ≤ 0.40, normal blend. One
  // path over all waypoints with a round join only at the bends, so the band
  // stays continuous through every corner and never opens a seam.
  ctx.strokeStyle = `rgba(${GUIDE_T.colorBand},${armed ? GUIDE_T.armedBandAlpha : GUIDE_T.bandAlpha})`;
  ctx.lineWidth = GUIDE_T.bandPx * u;
  ctx.beginPath();
  P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.stroke();
  // Armed: 4 CSS px amber glow just outside each edge of the band (winning
  // guide only), drawn as two side strips so the band itself stays clean.
  if (armed) drawGuideSideLines(ctx, P, u, GUIDE_T.bandPx / 2 + 2, 4, "rgba(245,158,11,0.55)");
  // Selected: 2 CSS px blue outline hugging the outside of the 16 px band.
  if (selected) drawGuideSideLines(ctx, P, u, GUIDE_T.bandPx / 2 + 1, 2, GUIDE_T.colorSelected);
  // Solid 1 CSS px axis. #A16207 keeps ≥4.2:1 on white and on black.
  ctx.strokeStyle = selected ? GUIDE_T.colorSelected : GUIDE_T.colorAxis;
  ctx.lineWidth = GUIDE_T.axisPx * u;
  ctx.beginPath();
  P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.stroke();

  let lpx = px, lpy = py;
  if (lpy < -0.01 || (Math.abs(lpy) <= 0.01 && lpx < 0)) { lpx = -lpx; lpy = -lpy; }
  ctx.font = `700 ${10 * u}px Inter, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const drawRing = (p) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4 * u, 0, Math.PI * 2);
    ctx.fillStyle = GUIDE_T.colorStartFill; ctx.fill();
    ctx.lineWidth = 2 * u;
    ctx.strokeStyle = selected ? GUIDE_T.colorSelected : GUIDE_T.colorAxis;
    ctx.stroke();
  };
  const drawEndLetter = (letter, p) => {
    const lx = p.x + lpx * 10 * u, ly = p.y + lpy * 10 * u;
    ctx.lineWidth = 2.5 * u;
    ctx.strokeStyle = "#FFFFFF";
    ctx.strokeText(letter, lx, ly);
    ctx.fillStyle = GUIDE_T.colorEndStroke;
    ctx.fillText(letter, lx, ly);
  };

  // Start end (the opposite of the target for the old A/B cases): ring 8 CSS
  // px across (white fill, 2 px axis-coloured stroke) plus its letter. With
  // an inner target both outer endpoints stay labelled A and B.
  if (isStartTarget) {
    drawRing(P[n - 1]);
    drawEndLetter("B", P[n - 1]);
  } else {
    drawRing(P[0]);
    drawEndLetter("A", P[0]);
    if (!isEndTarget) {
      drawRing(P[n - 1]);
      drawEndLetter("B", P[n - 1]);
    }
  }
  // Target end: arrowhead 12 CSS px long centred on the target, pointing
  // outward from its neighbour (US-61: it moves to A; US-64: to any waypoint).
  const tipX = T.x + ux * 6 * u, tipY = T.y + uy * 6 * u;
  const baseX = T.x - ux * 6 * u, baseY = T.y - uy * 6 * u;
  const half = 5 * u;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseX + px * half, baseY + py * half);
  ctx.lineTo(baseX - px * half, baseY - py * half);
  ctx.closePath();
  ctx.fillStyle = GUIDE_T.colorEndFill; ctx.fill();
  ctx.lineWidth = 1.5 * u; ctx.strokeStyle = GUIDE_T.colorEndStroke; ctx.lineJoin = "round"; ctx.stroke();
  if (isStartTarget || isEndTarget) drawEndLetter(isStartTarget ? "A" : "B", T);
  ctx.restore();
}
// US-60: midpoint handle at the centre of one leg. It is omitted on legs too
// short to hold a 12 px diamond clear of the vertex handles, so it can never
// sit on top of A/B or a bend handle. Shared by drawing, hit-testing and the
// debug helpers so all three agree on where the handle is.
function guideMidHandleBase(ptsBase, i, u) {
  if (!Array.isArray(ptsBase) || i < 0 || i >= ptsBase.length - 1) return null;
  const a = ptsBase[i], b = ptsBase[i + 1];
  if (Math.hypot(b.x - a.x, b.y - a.y) < 24 * u) return null;
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  for (let k = 0; k < ptsBase.length; k++) {
    if (k === i || k === i + 1) continue;
    if (Math.hypot(ptsBase[k].x - m.x, ptsBase[k].y - m.y) < 22 * u) return null;
  }
  return m;
}
function drawGuideHandles(ctx, ptsBase, u, bendSelIndex) {
  const P = Array.isArray(ptsBase) ? ptsBase : [];
  const n = P.length;
  if (n < 2) return;
  ctx.save();
  // Midpoint handles: 12 CSS px white diamonds. A drag from one inserts a new
  // bend right there (startDrag), so they are drawn first and sit below the
  // real vertex handles.
  for (let i = 0; i < n - 1; i++) {
    const m = guideMidHandleBase(P, i, u);
    if (!m) continue;
    const r = 6 * u;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y - r); ctx.lineTo(m.x + r, m.y); ctx.lineTo(m.x, m.y + r); ctx.lineTo(m.x - r, m.y);
    ctx.closePath();
    ctx.fillStyle = GUIDE_T.midFill; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorSelected; ctx.lineJoin = "round"; ctx.stroke();
  }
  // Bend handles: 14 CSS px circles in pale blue. The bend last grabbed gets a
  // thin extra halo so the inspector's "เอาจุดหักออก" target is obvious.
  for (let i = 1; i < n - 1; i++) {
    const p = P[i];
    if (i === bendSelIndex) {
      ctx.beginPath(); ctx.arc(p.x, p.y, 10 * u, 0, Math.PI * 2);
      ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorSelected; ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(p.x, p.y, (GUIDE_T.bendSizePx / 2) * u, 0, Math.PI * 2);
    ctx.fillStyle = GUIDE_T.bendFill; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorSelected; ctx.stroke();
    // Centre dot in the handle stroke colour (UX token: bend handle has a
    // #2563EB centre) so a bend is distinguishable from a plain white handle.
    ctx.beginPath(); ctx.arc(p.x, p.y, 2 * u, 0, Math.PI * 2);
    ctx.fillStyle = GUIDE_T.colorSelected; ctx.fill();
  }
  // End handles A/B: 12 CSS px white squares, same look as s57..s59.
  const s = GUIDE_T.handleSizePx * u, hs = s / 2;
  for (const p of [P[0], P[n - 1]]) {
    ctx.beginPath();
    ctx.rect(p.x - hs, p.y - hs, s, s);
    ctx.fillStyle = "#FFFFFF"; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorSelected; ctx.stroke();
  }
  ctx.restore();
}
function drawGuides(ctx, armedGuideId) {
  if (!layerOn("guide") || !state.baseW || !state.baseH) return;
  const u = 1 / (state.zoom || 1);
  const list = guideItems(pageItems());
  if (!list.length) return;
  const reg = state.viewRegion;
  // Selected guide last so its outline and handles sit above other guides.
  const ordered = list.slice().sort((a, b) => (a.id === state.selectedId ? 1 : 0) - (b.id === state.selectedId ? 1 : 0));
  for (const g of ordered) {
    if (!itemInRegion(g, reg)) continue;
    const ptsBase = g.points.map(p => toBase(p.x, p.y));
    if (ptsBase.length < 2) continue;
    const targetIdx = guideTargetIndex(g);
    const selected = g.id === state.selectedId;
    const armed = g.id === armedGuideId;
    drawGuideShape(ctx, ptsBase, u, { selected, armed, targetIndex: targetIdx });
    const targetNorm = g.points[targetIdx] || g.points[g.points.length - 1];
    drawGuideBadge(ctx, toBase(targetNorm.x, targetNorm.y), guideBadgeText(g.points), u, { armed });
    if (selected) {
      const bendSel = state.guideBendSel && state.guideBendSel.guideId === g.id ? state.guideBendSel.index : -1;
      drawGuideHandles(ctx, ptsBase, u, bendSel);
    }
  }
}
// US-63: live badge for the click chain. Keeps its distance perpendicular to
// the current leg and clamps inside the visible workspace.
function drawGuideChainBadge(ctx, anchorNorm, prevNorm, text, u) {
  const P = toBase(anchorNorm.x, anchorNorm.y);
  const Q = prevNorm ? toBase(prevNorm.x, prevNorm.y) : P;
  let vx = P.x - Q.x, vy = P.y - Q.y;
  const vl = Math.hypot(vx, vy);
  let nx = 0, ny = -1;
  if (vl > 1e-6) { nx = -vy / vl; ny = vx / vl; if (ny > 0.01) { nx = -nx; ny = -ny; } }
  ctx.save();
  ctx.font = `600 ${11 * u}px Inter, "Noto Sans Thai", system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const tw = ctx.measureText(text).width;
  const padX = 6 * u, padY = 3 * u;
  const bw = tw + padX * 2, bh = 11 * u + padY * 2;
  let cx = P.x + nx * 12 * u, cy = P.y + ny * 12 * u;
  const m = guideCanvasMetrics();
  if (m) {
    cx = clamp(cx, m.x0 + 4 * u + bw / 2, m.x1 - 4 * u - bw / 2);
    cy = clamp(cy, m.y0 + 4 * u + bh / 2, m.y1 - 4 * u - bh / 2);
  }
  const x = cx - bw / 2, y = cy - bh / 2, r = 4 * u;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, bw, bh, r); else ctx.rect(x, y, bw, bh);
  ctx.fillStyle = GUIDE_T.colorBadgeBg; ctx.fill();
  ctx.fillStyle = GUIDE_T.colorBadgeText;
  ctx.fillText(text, x + padX, y + bh / 2 + 0.5 * u);
  ctx.restore();
}
function drawGuideChainDraft(ctx, d, u) {
  const P = d.points.map(p => toBase(p.x, p.y));
  if (!P.length) return;
  const preview = guideChainPreviewPoint(d);
  const previewBase = preview ? toBase(preview.x, preview.y) : null;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([]);
  // All placed legs: the same 16 CSS px translucent highlighter band and
  // 1 CSS px #A16207 axis as a finished guide.
  if (P.length >= 2) {
    ctx.strokeStyle = `rgba(${GUIDE_T.colorBand},${GUIDE_T.bandAlpha})`;
    ctx.lineWidth = GUIDE_T.bandPx * u;
    ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke();
    ctx.strokeStyle = GUIDE_T.colorAxis;
    ctx.lineWidth = GUIDE_T.axisPx * u;
    ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke();
  }
  // Rubber band from the latest placed point to the cursor/pen: same band,
  // blue 1 CSS px axis, no automatic horizontal snap.
  if (previewBase) {
    const lastP = P[P.length - 1];
    if (Math.hypot(previewBase.x - lastP.x, previewBase.y - lastP.y) > 1e-4) {
      ctx.strokeStyle = `rgba(${GUIDE_T.colorBand},${GUIDE_T.bandAlpha})`;
      ctx.lineWidth = GUIDE_T.bandPx * u;
      ctx.beginPath(); ctx.moveTo(lastP.x, lastP.y); ctx.lineTo(previewBase.x, previewBase.y); ctx.stroke();
      ctx.strokeStyle = GUIDE_T.chainRubberAxis;
      ctx.lineWidth = GUIDE_T.axisPx * u;
      ctx.beginPath(); ctx.moveTo(lastP.x, lastP.y); ctx.lineTo(previewBase.x, previewBase.y); ctx.stroke();
    }
  }
  // Placed point markers: A is the prominent amber square; intermediate
  // points are white circles with a blue rim and their 1..k number when the
  // 10 px disc has room. The latest point carries a blue ring.
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  P.forEach((p, i) => {
    if (i === 0) {
      const s = 12 * u, hs = s / 2;
      ctx.beginPath(); ctx.rect(p.x - hs, p.y - hs, s, s);
      ctx.fillStyle = GUIDE_T.chainStartFill; ctx.fill();
      ctx.lineWidth = 1.5 * u; ctx.strokeStyle = GUIDE_T.chainStartStroke; ctx.stroke();
      ctx.font = `700 ${10 * u}px Inter, system-ui, sans-serif`;
      ctx.lineWidth = 2.5 * u; ctx.strokeStyle = "#FFFFFF";
      ctx.strokeText("A", p.x + 12 * u, p.y - 10 * u);
      ctx.fillStyle = GUIDE_T.chainStartStroke;
      ctx.fillText("A", p.x + 12 * u, p.y - 10 * u);
    } else {
      ctx.beginPath(); ctx.arc(p.x, p.y, 5 * u, 0, Math.PI * 2);
      ctx.fillStyle = GUIDE_T.chainPointFill; ctx.fill();
      ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.chainPointStroke; ctx.stroke();
      const num = String(i);
      ctx.font = `700 ${8 * u}px Inter, system-ui, sans-serif`;
      if (ctx.measureText(num).width <= 8.5 * u) {
        ctx.fillStyle = "#1D4ED8";
        ctx.fillText(num, p.x, p.y + 0.3 * u);
      }
    }
  });
  const lastP = P[P.length - 1];
  ctx.beginPath(); ctx.arc(lastP.x, lastP.y, 9 * u, 0, Math.PI * 2);
  ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.chainPointStroke; ctx.stroke();
  ctx.restore();
  const totalPts = preview ? [...d.points, preview] : d.points.slice();
  const total = totalPts.length >= 2 ? polyMeters(totalPts) : 0;
  const anchorNorm = preview || d.points[d.points.length - 1];
  const prevNorm = preview ? d.points[d.points.length - 1] : (d.points.length >= 2 ? d.points[d.points.length - 2] : d.points[0]);
  drawGuideChainBadge(ctx, anchorNorm, prevNorm, `รวม ${total.toFixed(2)} m · ${d.points.length} จุด`, u);
}
function drawGuideDraft(ctx, d) {
  if (!d || !Array.isArray(d.points) || !d.points.length) return;
  const u = 1 / (state.zoom || 1);
  // Old press-drag mode keeps the s60 straight preview untouched.
  if (d.mode === "drag") {
    if (d.points.length < 2) return;
    const A0 = d.points[0], B0 = d.points[1];
    const ptsBase = [toBase(A0.x, A0.y), toBase(B0.x, B0.y)];
    drawGuideShape(ctx, ptsBase, u, { selected: false, armed: false, target: "B" });
    drawGuideBadge(ctx, ptsBase[1], guideBadgeText([A0, B0]), u, {});
    return;
  }
  // US-63 click chain (and the tiny pending press before it becomes a drag).
  drawGuideChainDraft(ctx, d, u);
  if (d.mode === "chain") positionGuideChainBar();
}

/* ---- US-58: guide capture (screen-space 8 CSS px) and auto-follow ---- */
function guideVisibleForCapture() {
  if (!layerOn("guide")) return [];
  const pdfId = state.project.activePdfId, page = pageNumber();
  return state.project.items.filter(i => i && i.type === "guide" &&
    i.pdfId === pdfId && Number(i.page) === Number(page) &&
    Array.isArray(i.points) && i.points.length >= 2);
}
// US-60/US-61: every leg of a guide can be captured. US-64 adds an arbitrary
// destination index: from the projection the armed path follows the guide's
// polyline through every intermediate waypoint, forward or backward, and stops
// exactly at the chosen target (never walking past it to B).
function guideArmedPath(armed) {
  if (!armed) return [];
  // An armed object built outside findGuideCapture (older helpers/tests) only
  // carries proj + farEnd; treat that as a straight one-leg follow.
  if (Array.isArray(armed.path) && armed.path.length) return armed.path.map(p => ({ x: p.x, y: p.y }));
  if (armed.farEnd) return [{ x: armed.farEnd.x, y: armed.farEnd.y }];
  return [];
}
// Waypoints after the projection, in travel order, up to targetIndex. The
// projection itself is not included: callers prepend it (or completeGuideWire
// pushes it) and drop any coincident duplicate there.
function guidePathTowardTarget(g, segment, projNorm, targetIndex) {
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return { path: [], farEnd: null };
  const W = state.baseW || 1, H = state.baseH || 1;
  const n = g.points.length;
  const seg = clamp(Number(segment) || 0, 0, n - 2);
  const tIdx = clamp(Number(targetIndex) || 0, 0, n - 1);
  const projBase = { x: (projNorm.x || 0) * W, y: (projNorm.y || 0) * H };
  const sameBase = (a, b) => Math.hypot((a.x - b.x) * W, (a.y - b.y) * H) < 1e-4;
  const raw = [];
  if (tIdx <= seg) {
    for (let j = seg; j >= tIdx; j--) raw.push(g.points[j]);
  } else {
    for (let j = seg + 1; j <= tIdx; j++) raw.push(g.points[j]);
  }
  const path = [];
  let lastBase = projBase;
  for (const rp of raw) {
    if (!rp) continue;
    const bp = { x: rp.x * W, y: rp.y * H };
    if (sameBase(bp, lastBase)) continue;
    path.push({ x: rp.x, y: rp.y });
    lastBase = bp;
  }
  return { path, farEnd: { x: g.points[tIdx].x, y: g.points[tIdx].y } };
}
// Current destination for an armed run on guide g: the draft-only quick pick
// wins while it belongs to this same guide; otherwise the guide's own target.
function guideEffectiveTargetForArmed(armed, g) {
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return 0;
  const n = g.points.length;
  const pick = state.wireTargetPick;
  if (pick && pick.guideId === g.id) {
    const pi = Number(pick.targetIndex);
    if (Number.isInteger(pi) && pi >= 0 && pi < n) return pi;
  }
  if (armed && Number.isInteger(armed.targetIndex) && armed.targetIndex >= 0 && armed.targetIndex < n) return armed.targetIndex;
  return guideTargetIndex(g);
}
// Rebuild only the destination-dependent fields of an armed capture. Used when
// Tab / marker click / quick-pick buttons change the draft's target mid-run.
function retargetGuideArmed(armed, targetIndex) {
  if (!armed) return armed;
  const g = state.project.items.find(i => i.id === armed.guideId && i.type === "guide");
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return armed;
  const n = g.points.length;
  const tIdx = clamp(Number(targetIndex) || 0, 0, n - 1);
  const leg = guidePathTowardTarget(g, armed.segment, armed.proj, tIdx);
  return {
    ...armed,
    path: leg.path,
    farEnd: leg.farEnd,
    target: tIdx === 0 ? "A" : (tIdx === n - 1 ? "B" : tIdx),
    targetIndex: tIdx,
    targetLabel: guideTargetLabelAt(n, tIdx, false),
    extra: leg.path.length > 0
  };
}
// The armed capture that is on screen right now: during a drag stroke it lives
// in state.wireArmed; for the older click-click flow the hover preview is
// resolved on demand from state.mouse.
function currentGuideArmed() {
  if (state.wireArmed) return state.wireArmed;
  const d = state.draft;
  if (d && d.type === "wire" && Array.isArray(d.points) && d.points.length >= 1 && state.mouse) {
    const prev = d.points[d.points.length - 1];
    const res = resolveWireAt(state.mouse, prev);
    if (res.armed) return res.armed;
  }
  return null;
}
// US-64 quick pick: change the destination for THIS open draft only. Never
// pushes undo, never edits the guide, never moves a point or completes a wire.
function setWireTargetPick(targetIndex) {
  const cur = currentGuideArmed();
  if (!cur || !cur.guideId) return false;
  const g = state.project.items.find(i => i.id === cur.guideId && i.type === "guide");
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return false;
  const n = g.points.length;
  const idx = Number(targetIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= n) return false;
  state.wireTargetPick = { guideId: g.id, targetIndex: idx };
  if (state.wireArmed && state.wireArmed.guideId === g.id) state.wireArmed = retargetGuideArmed(state.wireArmed, idx);
  const shown = state.wireArmed || cur;
  syncWireTargetQuickPickUI(shown);
  drawOverlay();
  return true;
}
function cycleGuideTargetPick(dir) {
  const cur = currentGuideArmed();
  if (!cur || !cur.guideId) return false;
  const g = state.project.items.find(i => i.id === cur.guideId && i.type === "guide");
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return false;
  const n = g.points.length;
  const curIdx = guideEffectiveTargetForArmed(cur, g);
  const next = ((curIdx + (dir < 0 ? -1 : 1)) % n + n) % n;
  return setWireTargetPick(next);
}
function findGuideCapture(cursor, prev, pointerType) {
  const guides = guideVisibleForCapture();
  if (!guides.length || !state.baseW || !state.baseH) return null;
  const W = state.baseW, H = state.baseH;
  const zoom = state.zoom || 1;
  const cx = cursor.x * W, cy = cursor.y * H;
  const order = new Map();
  state.project.items.forEach((it, i) => order.set(it.id, i));
  const draftIsWire = !!(state.draft && state.draft.type === "wire");
  const pick = draftIsWire ? state.wireTargetPick : null;
  // US-68: a press/tap inside any waypoint's marker hit box (28x28 CSS px for
  // mouse/pen, 44x44 for touch) enters the guide at that waypoint's exact
  // projection and finishes toward the stored destination. It never retargets.
  const ptype = pointerType || state.lastPointerType || "mouse";
  const markerRadiusPx = ptype === "touch" ? 22 : 14;
  let best = null;
  for (const g of guides) {
    const pts = g.points.map(p => ({ x: p.x * W, y: p.y * H }));
    const n = pts.length;
    if (n < 2) continue;
    // US-64: guide default target is any index; a draft-only quick pick for
    // this guide overrides it until the draft ends or another guide is reached.
    let targetIndex = guideTargetIndex(g);
    if (pick && pick.guideId === g.id) {
      const pi = Number(pick.targetIndex);
      if (Number.isInteger(pi) && pi >= 0 && pi < n) targetIndex = pi;
    }
    const idx = order.has(g.id) ? order.get(g.id) : -1;
    let lineCand = null;
    let minPerpPx = Infinity;
    for (let i = 0; i < n - 1; i++) {
      const A = pts[i], B = pts[i + 1];
      const dx = B.x - A.x, dy = B.y - A.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-9) continue;
      const rawT = ((cx - A.x) * dx + (cy - A.y) * dy) / len2;
      const perpPx = Math.abs((cx - A.x) * dy - (cy - A.y) * dx) / Math.sqrt(len2) * zoom;
      if (perpPx < minPerpPx) minPerpPx = perpPx;
      // Inside a bent guide the nearest point must lie on the leg; only past
      // the two outer ends may the leg's infinite extension capture.
      if (rawT < 0 && i !== 0) continue;
      if (rawT > 1 && i !== n - 2) continue;
      if (perpPx > GUIDE_T.capturePx + 1e-6) continue;
      if (lineCand && !(perpPx < lineCand.perpPx - 1e-6 || (Math.abs(perpPx - lineCand.perpPx) <= 1e-6 && i > lineCand.segment))) continue;
      const t = clamp(rawT, 0, 1);
      lineCand = { projBase: { x: A.x + t * dx, y: A.y + t * dy }, perpPx, segment: i };
    }
    // Marker hit at any waypoint (including non-target and interior bends):
    // projection snaps to the waypoint itself so the committed path carries no
    // duplicate point and no extra segment past it.
    let wpCand = null;
    for (let i = 0; i < n; i++) {
      const dPx = Math.hypot(cx - pts[i].x, cy - pts[i].y) * zoom;
      if (dPx <= markerRadiusPx + 1e-6 && (!wpCand || dPx < wpCand.dPx - 1e-6)) {
        wpCand = { projBase: { x: pts[i].x, y: pts[i].y }, perpPx: Math.min(minPerpPx, dPx), segment: i };
      }
    }
    const cand = wpCand || lineCand;
    if (!cand) continue;
    // Across guides the closest centerline wins; equal distance prefers the
    // guide created last (same rule as s64).
    const rankPx = cand.perpPx;
    if (best && !(rankPx < best.perpPx - 1e-6 || (Math.abs(rankPx - best.perpPx) <= 1e-6 && idx > best.order))) continue;
    const projNorm = { x: cand.projBase.x / W, y: cand.projBase.y / H };
    const leg = guidePathTowardTarget(g, cand.segment, projNorm, targetIndex);
    best = {
      guideId: g.id, order: idx, perpPx: rankPx,
      proj: projNorm,
      farEnd: leg.farEnd,
      path: leg.path,
      target: targetIndex === 0 ? "A" : (targetIndex === n - 1 ? "B" : targetIndex),
      targetIndex,
      targetLabel: guideTargetLabelAt(n, targetIndex, false),
      segment: cand.segment,
      extra: leg.path.length > 0
    };
  }
  // Reaching a different guide starts that guide's own destination: forget an
  // override that belonged to the previous guide (returning later starts fresh).
  if (best && pick && pick.guideId !== best.guideId) state.wireTargetPick = null;
  return best;
}
// US-66: lock a free candidate to the dominant axis from the previous point.
// Distances are measured in base/page pixels so zoom, pan and viewport never
// change which axis wins. Equality always picks horizontal (0°).
function orthoLockPoint(prev, cand) {
  if (!prev || !cand) return cand;
  const W = state.baseW || 1, H = state.baseH || 1;
  const dx = (cand.x - prev.x) * W, dy = (cand.y - prev.y) * H;
  if (dx === 0 && dy === 0) return { x: prev.x, y: prev.y };
  if (Math.abs(dx) >= Math.abs(dy)) return { x: cand.x, y: prev.y };
  return { x: prev.x, y: cand.y };
}
// Shared free-point resolver for wire/rack drafts. Priority high→low:
// inside a hub boundary -> pen vertex magnet -> Ortho (or Shift when held on
// its own) -> cursor. No magnetic pull: a hub only binds when the user places
// the point inside its shape, and the point stays where the cursor is.
// Guide armed capture is checked before this by resolveWireAt.
function resolveFreePoint(cursor, prev, e) {
  const hub = hubAtPoint(cursor);
  if (hub) return { pt: { x: cursor.x, y: cursor.y }, armed: null, hub };
  let p = cursor;
  if (e && typeof e === "object") {
    const magnet = snapPoint(cursor, e);
    // A higher-priority pen/vertex magnet wins outright; Ortho must not drag
    // the endpoint back onto the axis (AC US-66 priority list).
    if (magnet && magnet !== cursor) return { pt: { x: magnet.x, y: magnet.y }, armed: null, hub: null, magnet: true };
  }
  const lock = !!state.ortho || !!(e && e.shiftKey);
  if (lock && prev) p = orthoLockPoint(prev, p);
  return { pt: { x: p.x, y: p.y }, armed: null, hub: null };
}
// One resolved cursor point: armed guide projection wins over every other
// snap; then a hub whose boundary contains the cursor; then pen magnet; then
// Ortho; then the free cursor. `e` may be the original pointer event or a
// {pointerType, shiftKey} snapshot.
function resolveWireAt(cursor, prev, e) {
  if (prev) {
    const ptype = e && typeof e === "object" ? e.pointerType : null;
    const cap = findGuideCapture(cursor, prev, ptype);
    if (cap) return { pt: { x: cap.proj.x, y: cap.proj.y }, armed: cap, hub: null };
  }
  return resolveFreePoint(cursor, prev, e);
}
// Racks share the free-point resolver (Hub/magnet/Ortho/cursor) but never
// capture a guide: only wires arm and auto-follow guide lines.
function resolveRackAt(cursor, prev, e) {
  return resolveFreePoint(cursor, prev, e);
}
function wirePreviewState() {
  const d = state.draft;
  if (!d || d.type !== "wire" || !Array.isArray(d.points)) return null;
  if (state.wireDrag && state.wireDrag.moved) {
    return { pts: d.points.map(p => ({ x: p.x, y: p.y })), armed: state.wireArmed || null, dragging: true };
  }
  if (d.points.length >= 1 && state.mouse) {
    const prev = d.points[d.points.length - 1];
    const raw = state.mouseRaw || state.mouse;
    const res = resolveWireAt(raw, prev, state.mouseMeta || null);
    return { pts: [...d.points.map(p => ({ x: p.x, y: p.y })), { x: res.pt.x, y: res.pt.y }], armed: res.armed || null, dragging: false };
  }
  return { pts: d.points.map(p => ({ x: p.x, y: p.y })), armed: null, dragging: false };
}
function setWireArmedUI(armed) {
  const on = !!armed;
  if (state.wireArmedUi === on) return;
  state.wireArmedUi = on;
  const row = $("wireArmedStatus");
  if (row) {
    row.classList.toggle("hidden", !on);
    row.classList.toggle("flex", on);
  }
}
// US-64: the quick-pick strip adds a row to the floating wire bar. If the
// armed projection lands under that bar (e.g. the guide's first leg sits near
// the top-left corner), flip the whole bar to the bottom of the workspace so
// the user can still release/click on the guide. The decision follows the
// projection, not the cursor, so moving onto the bar to press prev/next does
// not chase the buttons; when the strip is hidden the bar returns to the exact
// s60 top-left position.
function positionWireFloatingBarForProjection(projNorm) {
  const bar = $("wireTouchFloatingBar"), q = $("wireTargetQuickPickBar"), ws = $("canvasWorkspace"), layer = $("canvasTransformLayer");
  if (!bar || !q || !ws || !layer) return;
  // A window the user has dragged stays where they put it.
  if (bar.dataset.floatMoved === "1") return;
  const show = !q.classList.contains("hidden") && !bar.classList.contains("hidden");
  if (!show || !projNorm) { bar.classList.remove("is-qp-bottom"); return; }
  const wr = ws.getBoundingClientRect(), lr = layer.getBoundingClientRect(), br = bar.getBoundingClientRect();
  if (!wr.width || !lr.width || !br.width) return;
  const cx = lr.left + projNorm.x * lr.width, cy = lr.top + projNorm.y * lr.height;
  const pad = 8;
  const covers = cx >= br.left - pad && cx <= br.right + pad && cy >= br.top - pad && cy <= br.bottom + pad;
  if (covers) bar.classList.toggle("is-qp-bottom", !bar.classList.contains("is-qp-bottom"));
}
// US-64 quick-pick strip in the existing floating wire bar. Only shown while
// an armed run is on a guide with 3+ points; 2-point guides keep the s60 UI.
function syncWireTargetQuickPickUI(armed) {
  const bar = $("wireTargetQuickPickBar"), label = $("wireTargetQuickPickLabel");
  let show = false, text = "";
  if (armed && state.draft && state.draft.type === "wire" && layerOn("guide")) {
    const g = state.project.items.find(i => i.id === armed.guideId && i.type === "guide");
    if (g && Array.isArray(g.points) && g.points.length >= 3) {
      const idx = guideEffectiveTargetForArmed(armed, g);
      show = true;
      text = `จุดหมาย: ${guideTargetLabel(g, idx, false)}`;
    }
  }
  if (bar) bar.classList.toggle("hidden", !show);
  if (label && show && label.textContent !== text) label.textContent = text;
}
function hideWireTargetQuickPickUI() {
  const bar = $("wireTargetQuickPickBar");
  if (bar) bar.classList.add("hidden");
  $("wireTouchFloatingBar")?.classList.remove("is-qp-bottom");
}
// US-64: while an armed wire run is touching a guide, every guide waypoint is
// a destination marker (not a diamond midpoint handle). The current target is
// a 22 CSS px green ring/fill with a 'จุดหมาย' tag; the others are 12 CSS px
// white circles with an amber rim and A / 1..k / B labels. Screen-only.
function drawGuideTargetPickMarkers(ctx, armed, u) {
  if (!armed || !layerOn("guide")) return;
  const g = state.project.items.find(i => i.id === armed.guideId && i.type === "guide");
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return;
  const n = g.points.length;
  const active = guideEffectiveTargetForArmed(armed, g);
  const P = g.points.map(p => toBase(p.x, p.y));
  const m = guideCanvasMetrics();
  let cx = 0, cy = 0;
  for (const p of P) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;
  ctx.save();
  ctx.setLineDash([]);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const clampPos = (x, y, padX, padY) => {
    if (!m) return { x, y };
    return {
      x: clamp(x, m.x0 + padX + 2 * u, m.x1 - padX - 2 * u),
      y: clamp(y, m.y0 + padY + 2 * u, m.y1 - padY - 2 * u)
    };
  };
  // Non-target markers first, then the destination ring on top so a tight
  // corner never hides which point is currently chosen.
  const order = [];
  for (let i = 0; i < n; i++) if (i !== active) order.push(i);
  order.push(active);
  for (const i of order) {
    const p = P[i];
    const isTarget = i === active;
    if (isTarget) {
      ctx.beginPath(); ctx.arc(p.x, p.y, 9.5 * u, 0, Math.PI * 2);
      ctx.fillStyle = GUIDE_T.targetRingFill; ctx.fill();
      ctx.lineWidth = 3 * u; ctx.strokeStyle = GUIDE_T.targetRingOuter; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.arc(p.x, p.y, 6 * u, 0, Math.PI * 2);
      ctx.fillStyle = GUIDE_T.chainPointFill; ctx.fill();
      ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.targetMarkerStroke; ctx.stroke();
    }
    // Point label A / 1..k / B. Non-target labels sit 8 px outside the marker
    // edge along the leg normal; the target label sits to the right so it
    // never collides with the total-length badge above or 'จุดหมาย' below.
    const num = guideTargetLabelAt(n, i, false);
    ctx.font = `700 ${10 * u}px Inter, system-ui, sans-serif`;
    let lx, ly;
    if (isTarget) {
      lx = p.x + 18 * u; ly = p.y;
    } else {
      let dx, dy;
      if (i === 0) { dx = P[1].x - P[0].x; dy = P[1].y - P[0].y; }
      else if (i === n - 1) { dx = P[n - 1].x - P[n - 2].x; dy = P[n - 1].y - P[n - 2].y; }
      else { dx = P[i + 1].x - P[i - 1].x; dy = P[i + 1].y - P[i - 1].y; }
      let nx = -dy, ny = dx;
      const nl = Math.hypot(nx, ny);
      if (nl > 1e-6) { nx /= nl; ny /= nl; } else { nx = 0; ny = -1; }
      if ((p.x - cx) * nx + (p.y - cy) * ny < 0) { nx = -nx; ny = -ny; }
      lx = p.x + nx * 16 * u; ly = p.y + ny * 16 * u;
    }
    const lp = clampPos(lx, ly, 9 * u, 7 * u);
    ctx.lineWidth = 2.5 * u; ctx.strokeStyle = "#FFFFFF";
    ctx.strokeText(num, lp.x, lp.y);
    ctx.fillStyle = GUIDE_T.colorEndStroke;
    ctx.fillText(num, lp.x, lp.y);
  }
  // 'จุดหมาย' tag under the chosen target ring.
  const T = P[active];
  const tagText = "จุดหมาย";
  ctx.font = `700 ${10 * u}px Inter, "Noto Sans Thai", system-ui, sans-serif`;
  const tw = ctx.measureText(tagText).width;
  const padX = 5 * u, padY = 2.5 * u;
  const bw = tw + padX * 2, bh = 10 * u + padY * 2;
  const tc = clampPos(T.x, T.y + 9.5 * u + 4 * u + bh / 2, bw / 2 + 2 * u, bh / 2 + 2 * u);
  const tx = tc.x - bw / 2, ty = tc.y - bh / 2, rr = 3 * u;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(tx, ty, bw, bh, rr); else ctx.rect(tx, ty, bw, bh);
  ctx.fillStyle = GUIDE_T.targetTagBg; ctx.fill();
  ctx.fillStyle = GUIDE_T.targetTagText;
  ctx.fillText(tagText, tc.x, tc.y + 0.5 * u);
  ctx.restore();
}
// Hit-test only the US-64 destination markers of the currently armed guide.
// Mouse/pen uses a 28x28 CSS px box, touch 44x44; the visual circle stays small.
function guideTargetMarkerAt(pt, pointerType) {
  if (!layerOn("guide")) return null;
  const armed = currentGuideArmed();
  if (!armed || !armed.guideId) return null;
  const g = state.project.items.find(i => i.id === armed.guideId && i.type === "guide");
  if (!g || !Array.isArray(g.points) || g.points.length < 2) return null;
  const W = state.baseW, H = state.baseH, zoom = state.zoom || 1;
  if (!W || !H) return null;
  const P = { x: pt.x * W, y: pt.y * H };
  const radius = pointerType === "touch" ? 22 : 14;
  let best = null, bestD = Infinity;
  for (let i = 0; i < g.points.length; i++) {
    const b = toBase(g.points[i].x, g.points[i].y);
    const d = Math.hypot(P.x - b.x, P.y - b.y) * zoom;
    if (d <= radius + 1e-6 && d < bestD) {
      bestD = d;
      best = { guideId: g.id, index: i, distancePx: d, targetIndex: guideEffectiveTargetForArmed(armed, g) };
    }
  }
  return best;
}
function clearWireTransientState() {
  state.wireDrag = null;
  state.wireArmed = null;
  state.wireTargetPick = null;
  hideWireTargetQuickPickUI();
  setWireArmedUI(false);
}
// Move the provisional last point of the wire/rack draft for a drag stroke.
// The first press on an empty sheet appended only the start; the first
// movement appends the moving end, later moves replace it. US-66: the endpoint
// goes through the same resolver as the click preview, so preview = commit.
function moveWireDrag(wd, d, raw, e) {
  if (!wd || !d || (d.type !== "wire" && d.type !== "rack")) return;
  if (wd.pendingAppend) {
    d.points.push({ x: raw.x, y: raw.y });
    wd.pendingAppend = false;
  }
  const idx = d.points.length - 1;
  const prev = d.points[idx - 1];
  if (!prev) return;
  const res = d.type === "rack" ? resolveRackAt(raw, prev, e) : resolveWireAt(raw, prev, e);
  d.points[idx] = { x: res.pt.x, y: res.pt.y };
  state.wireArmed = d.type === "wire" ? (res.armed || null) : null;
}
// Armed click or drag release: build [previous..., projection, farEnd] as one
// normal wire (real metres, usual Tag, one undo step) and end the draft now.
function completeGuideWire(armed, basePoints) {
  const pts = (basePoints || []).map(p => ({ x: p.x, y: p.y }));
  const same = (a, b) => Math.hypot((a.x - b.x) * state.baseW, (a.y - b.y) * state.baseH) < 1e-4;
  if (!pts.length || !same(pts[pts.length - 1], armed.proj)) pts.push({ x: armed.proj.x, y: armed.proj.y });
  // US-60/US-61: follow every remaining waypoint toward the target end in
  // order, dropping a waypoint that coincides with the projection or with the
  // previous point (projection exactly on a bend / target end, no duplicates).
  for (const wp of guideArmedPath(armed)) {
    if (same(wp, pts[pts.length - 1])) continue;
    pts.push({ x: wp.x, y: wp.y });
  }
  state.wireArmed = null;
  state.wireDrag = null;
  state.guideDrag = null;
  if (pts.length < 2) { setWireArmedUI(false); drawOverlay(); return; }
  // US-51 + US-58: if the guide's far end lies inside a hub's boundary the run
  // is tied to that hub by id; the endpoint itself stays exactly on the guide.
  // No magnetic pull: a far end outside the boundary is not bound.
  const end = pts[pts.length - 1];
  const hubEnd = hubAtPoint(end);
  state.draft = { type: "wire", points: pts, autoGuide: true, hubIds: hubEnd ? [hubEnd.id] : [] };
  finishDraft();
}
function finishWireDragInteraction(e, cancelled) {
  const wd = state.wireDrag;
  if (!wd) return false;
  if (!wd.moved || cancelled) {
    state.wireDrag = null;
    state.wireArmed = null;
    setWireArmedUI(false);
    return true;
  }
  const d = state.draft;
  if (!d || (d.type !== "wire" && d.type !== "rack")) {
    state.wireDrag = null; state.wireArmed = null; setWireArmedUI(false);
    return true;
  }
  // Resolve the final point one last time from the release coordinates.
  let raw;
  try {
    raw = eventPoint(e);
  } catch (_) {
    raw = state.mouseRaw || state.mouse || d.points[d.points.length - 1];
  }
  state.wireDrag = null;
  moveWireDrag(wd, d, raw, e);
  if (state.wireArmed) completeGuideWire(state.wireArmed, d.points.slice(0, -1));
  else finishDraft();
  return true;
}

function drawDraft(ctx) {
  const d = state.draft;
  if (!d) { hideWireTargetQuickPickUI(); return; }
  // US-57: guide draft has its own highlighter preview (band, axis, A, B, badge).
  if (d.type === "guide") { hideWireTargetQuickPickUI(); drawGuideDraft(ctx, d); return; }
  let pts;
  let armed = null;
  if (d.type === "wire") {
    const pv = wirePreviewState();
    pts = pv ? pv.pts.map(p => ({ x: p.x, y: p.y })) : [];
    armed = pv ? pv.armed : null;
  } else {
    pts = [...d.points];
    // US-66: rack previews use the same resolver as rack commits. During a
    // drag stroke the last draft point already is the resolved provisional end.
    if (!(state.wireDrag && state.wireDrag.moved) && state.mouse) {
      const prev = d.points[d.points.length - 1];
      const raw = state.mouseRaw || state.mouse;
      const res = resolveRackAt(raw, prev, state.mouseMeta || null);
      pts.push(res.pt);
    }
  }
  if (pts.length < 2) {
    if (pts.length === 1) {
      // The very first point, before any line exists, in the same colours the
      // rest of the run will use.
      const p = toBase(pts[0].x, pts[0].y);
      const c = d.type === "rack" ? "#f97316" : "#0284c7";
      ctx.save();
      ctx.globalAlpha = DRAFT_DOT_ALPHA;
      // US-26: the start point is a hollow ring only, so the line and any
      // wire/conduit underneath stay visible and clickable.
      ctx.beginPath(); ctx.arc(p.x, p.y, DRAFT_DOT_RADIUS, 0, Math.PI * 2);
      ctx.lineWidth = 1.2; ctx.strokeStyle = c; ctx.stroke();
      ctx.restore();
    }
    if (d.type === "wire") { setWireArmedUI(false); hideWireTargetQuickPickUI(); }
    return;
  }
  const u = 1 / (state.zoom || 1);
  ctx.save();
  ctx.strokeStyle = d.type === "rack" ? "#f97316" : "#38bdf8";
  // Both wire and rack previews match the finished line at the current slider
  // setting, so what the user sees while dragging is the final thin/thick look.
  ctx.lineWidth = Math.max(0.4, wireWidthPt(state.wireWidthMm));
  // Preview line is continuous too, so the drawn line looks the same as the preview.
  ctx.setLineDash([]);
  ctx.beginPath();
  pts.forEach((pt, i) => {
    const p = toBase(pt.x, pt.y);
    i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
  });
  ctx.stroke();
  ctx.setLineDash([]);
  // Every placed point gets a dot (hollow ring at the start, small discs after).
  const dotColor = d.type === "rack" ? "#f97316" : "#0284c7";
  ctx.globalAlpha = DRAFT_DOT_ALPHA;
  d.points.forEach((pt, i) => {
    const p = toBase(pt.x, pt.y);
    ctx.beginPath();
    ctx.arc(p.x, p.y, DRAFT_DOT_RADIUS, 0, Math.PI * 2);
    if (i === 0) {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = dotColor;
      ctx.stroke();
    } else {
      ctx.fillStyle = dotColor;
      ctx.fill();
    }
  });
  ctx.globalAlpha = 1;
  // US-42: the live cursor dot (and its blue ring) hides equipment under the
  // point during wire/rack draft, so it is skipped for those tools.
  const last = toBase(pts[pts.length - 1].x, pts[pts.length - 1].y);
  if (d.type !== "wire" && d.type !== "rack") {
    ctx.beginPath(); ctx.arc(last.x, last.y, DRAFT_LIVE_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = dotColor; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.stroke();
  }
  // US-40: while a wire/rack run is open, the magnet must be visible. While a
  // guide is armed the endpoint belongs to the guide, so only the guide's own
  // projection/auto-follow marks are shown (US-58: no other snap may pull it).
  if ((d.type === "wire" || d.type === "rack") && state.mouse && !armed) {
    const m = toBase(state.mouse.x, state.mouse.y);
    const nearStart = draftStartAt(state.mouse);
    ctx.beginPath();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = nearStart ? "rgba(250,204,21,0.95)" : "rgba(56,189,248,0.9)";
    ctx.setLineDash(nearStart ? [] : [3, 3]);
    ctx.arc(m.x, m.y, nearStart ? 9 : 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (nearStart) {
      const s0 = toBase(pts[0].x, pts[0].y);
      ctx.beginPath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "rgba(250,204,21,0.95)";
      ctx.arc(s0.x, s0.y, 7, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  // US-58 armed preview, US-60/US-61 polyline + target aware: projection
  // ring, double-stroke green auto-follow polyline through the remaining
  // waypoints to the autoTarget end, and a green ring at that target end.
  const armedPath = (d.type === "wire" && armed) ? guideArmedPath(armed) : [];
  if (d.type === "wire" && armed) {
    const proj = pts[pts.length - 1];
    const P = toBase(proj.x, proj.y);
    const followPts = [P, ...armedPath.map(p => toBase(p.x, p.y))];
    const lastFollow = followPts[followPts.length - 1];
    const F = lastFollow && Math.hypot(lastFollow.x - P.x, lastFollow.y - P.y) > 1e-4
      ? lastFollow
      : (armed.farEnd ? toBase(armed.farEnd.x, armed.farEnd.y) : P);
    ctx.save();
    if (Math.hypot(F.x - P.x, F.y - P.y) > 1e-4) {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.setLineDash([]);
      ctx.strokeStyle = GUIDE_T.colorAutoOuter;
      ctx.lineWidth = 5 * u;
      ctx.beginPath(); followPts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke();
      ctx.strokeStyle = GUIDE_T.colorAutoInner;
      ctx.lineWidth = 3 * u;
      ctx.beginPath(); followPts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke();
    }
    // Projection: 10 CSS px amber ring with a dark centre dot.
    ctx.beginPath(); ctx.arc(P.x, P.y, 5 * u, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.92)"; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorArmed; ctx.stroke();
    ctx.beginPath(); ctx.arc(P.x, P.y, 1.8 * u, 0, Math.PI * 2);
    ctx.fillStyle = "#0F172A"; ctx.fill();
    // Target end: 12 CSS px green ring.
    ctx.beginPath(); ctx.arc(F.x, F.y, 6 * u, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(6,78,59,0.28)"; ctx.fill();
    ctx.lineWidth = 2 * u; ctx.strokeStyle = GUIDE_T.colorAutoInner; ctx.stroke();
    ctx.restore();
  }
  // US-64: quick-pick destination markers sit above the green preview; the
  // current destination uses the 22 px ring/fill + 'จุดหมาย' tag.
  if (d.type === "wire" && armed) drawGuideTargetPickMarkers(ctx, armed, u);
  ctx.globalAlpha = 1;
  let totalPts = pts;
  if (d.type === "wire" && armed) totalPts = [...pts, ...armedPath];
  const total = d.type === "rack" ? rackMeters(pts, "horizontal") : polyMeters(totalPts);
  const labelText = armed ? `รวม ${total.toFixed(2)} m` : `${formatMeters(total)} m`;
  const anchorNorm = armed && armedPath.length ? armedPath[armedPath.length - 1] : (armed ? armed.farEnd : null);
  const anchorBase = armed && anchorNorm ? toBase(anchorNorm.x, anchorNorm.y) : last;
  labelBox(ctx, anchorBase.x + 10, anchorBase.y - 10, labelText, armed ? "#10B981" : "#38bdf8");
  ctx.restore();
  if (d.type === "wire") {
    setWireArmedUI(!!armed);
    syncWireTargetQuickPickUI(armed || null);
    positionWireFloatingBarForProjection(armed && pts.length ? pts[pts.length - 1] : null);
  } else {
    hideWireTargetQuickPickUI();
  }
  const badge = $("liveWireLengthBadge");
  if (badge) badge.textContent = armed ? `รวม ${total.toFixed(2)} m` : `${formatMeters(total)} m`;
}
function drawAiZone(ctx) {
  const z = state.aiZone;
  if (!z) return;
  const a = toBase(Math.min(z.x1, z.x2), Math.min(z.y1, z.y2));
  const b = toBase(Math.max(z.x1, z.x2), Math.max(z.y1, z.y2));
  ctx.save();
  ctx.fillStyle = "rgba(168,85,247,0.18)";
  ctx.strokeStyle = "#c084fc";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.restore();
}

/* ------------------------------------------------------------------ *
 * 8. Editing: history, items, selection
 * ------------------------------------------------------------------ */
// One undo step covers both layers. Markers and annotations are edited
// through the same buttons, so two separate stacks would leave the user
// undoing one layer while the other stayed changed.
function snapshotItems() {
  return JSON.stringify({
    items: state.project.items,
    annotations: state.project.annotations || [],
    // US-52.5: a rename or delete of a master-DB value also touches the items,
    // so one Ctrl+Z has to put both the list and every line back together.
    masterDb: masterDbSnapshot()
  });
}
function masterDbSnapshot() {
  const copy = {};
  for (const f of ["wireTypes", "wireSizes", "conduitTypes", "rackSpecs", "rackFittings"]) {
    copy[f] = [...(state.masterDb[f] || [])];
  }
  return copy;
}
function restoreMasterDbSnapshot(snap) {
  if (!snap) return;
  for (const f of ["wireTypes", "wireSizes", "conduitTypes", "rackSpecs", "rackFittings"]) {
    if (Array.isArray(snap[f])) state.masterDb[f] = [...snap[f]];
  }
  saveMasterDb();
  refreshMasterDbUI();
}
function pushUndo() {
  state.history.undo.push(snapshotItems());
  if (state.history.undo.length > 50) state.history.undo.shift();
  state.history.redo = [];
  updateUndoButtons();
}
function applySnapshot(json) {
  const parsed = JSON.parse(json);
  // Older steps were a bare array of items; keep them readable.
  if (Array.isArray(parsed)) {
    state.project.items = parsed;
  } else {
    state.project.items = Array.isArray(parsed.items) ? parsed.items : [];
    state.project.annotations = Array.isArray(parsed.annotations) ? parsed.annotations : [];
  }
  normalizeCountItemShapes(state.project.items);
  // US-52.5: restore the master-DB lists captured with the same step.
  if (parsed && !Array.isArray(parsed) && parsed.masterDb) restoreMasterDbSnapshot(parsed.masterDb);
  state.selectedId = null;
  state.selectedAnnotId = null;
  state.guideBendSel = null;
}
function undo() {
  if (!state.history.undo.length) return;
  state.history.redo.push(snapshotItems());
  applySnapshot(state.history.undo.pop());
  updateUndoButtons();
  afterChange();
}
function redo() {
  if (!state.history.redo.length) return;
  state.history.undo.push(snapshotItems());
  applySnapshot(state.history.redo.pop());
  updateUndoButtons();
  afterChange();
}
function updateUndoButtons() {
  const u = $("btnUndo"), r = $("btnRedo");
  if (u) u.disabled = !state.history.undo.length;
  if (r) r.disabled = !state.history.redo.length;
}
function afterChange() {
  schedulePersist();
  drawOverlay();
  refreshPageItemsList();
  updateInspector();
  if (typeof syncHubPanel === "function") syncHubPanel();
  renderHiroishoFilters();
  if (isHiroishoOpen()) renderHiroishoTable();
  syncRoomItems();
  // Cloud auto-save works for anyone connected to Google Drive (not only the room host).
  if (typeof driveReady === "function" && driveReady() && $("chkGDriveAutoSave")?.checked) scheduleGDriveAutoSave();
}
function itemLabel(item) {
  if (item.type === "count") return `${item.name} ×${item.qty}`;
  if (item.type === "wire") return `${item.wireType} ${item.wireSize} ${formatMeters(item.meters)}m`;
  if (isRackRiserItem(item)) return `${item.spec || "ราง"} ${rackRiserLabel(item)}m`;
  if (item.type === "riser") return `${item.dir} ${formatMeters(item.meters)}m`;
  if (item.type === "rack") return `${item.spec} ${formatMeters(item.meters)}m`;
  if (item.type === "hub") return `ฮับ ${formatMeters(hubMetersOf(item))}m ${item.dir === "↓" ? "↓" : "↑"}`;
  if (item.type === "guide") return `เส้นนำสาย ${guideLengthMeters(item.points).toFixed(2)} m`;
  return item.type;
}
function selectedItem() {
  return state.project.items.find(i => i.id === state.selectedId) || null;
}
function selectItem(id) {
  // เลือกของแล้วให้คีย์บอร์ด (Delete) ทำงานได้ทันที ไม่ค้างโฟกัสในช่องกรอก
  const ae = document.activeElement;
  if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT" || ae.isContentEditable)) ae.blur();
  // A layer that is off cannot be selected, so clicking where a hidden piece
  // used to be picks whatever is really visible there.
  const target = id ? state.project.items.find(i => i.id === id) : null;
  if (target && !shapeVisible(target) && !tagVisible(target)) id = null;
  // US-60: a bend-handle choice belongs to one guide only; switching guides
  // clears it so the inspector falls back to that guide's last bend.
  if (state.guideBendSel && state.guideBendSel.guideId !== id) state.guideBendSel = null;
  state.selectedId = id;
  updateInspector();
  if (typeof syncHubPanel === "function") syncHubPanel();
  refreshPageItemsList();
  drawOverlay();
}
function noteRoomDeletion(ids) {
  if (!state.rooms.id) return;
  state.rooms.deletions = state.rooms.deletions || {};
  const at = Date.now();
  for (const id of ids) state.rooms.deletions[id] = at;
}
function removeItemIds(ids) {
  const set = new Set(ids);
  noteRoomDeletion([...set]);
  state.project.items = state.project.items.filter(i => !set.has(i.id));
}
function addItems(items) {
  normalizeCountItemShapes(items);
  state.project.items.push(...items);
  afterChange();
}
function newCountItem(pt, catalog, qty) {
  return {
    id: uid("cnt"),
    type: "count",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    x: pt.x, y: pt.y,
    qty,
    catalogId: catalog.id,
    category: catalog.category,
    name: catalog.name,
    spec1: catalog.spec1,
    spec2: catalog.spec2,
    spec3: catalog.spec3,
    color: state.selectedColor,
    shape: normalizeCountShape(state.countShape),
    markerSize: markerSizeForKind("count"),
    rotation: 0,
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  };
}
function placeCount(pt) {
  const cat = currentCatalogItem();
  if (!cat) { showToast("กรุณาเลือกอุปกรณ์ก่อนนับ", "warn"); return; }
  const qty = clamp(Number($("inputCountPerClick")?.value) || 1, 1, 999);
  const existing = pageItems().find(i => i.type === "count" && i.catalogId === cat.id &&
    Math.hypot((i.x - pt.x) * state.baseW, (i.y - pt.y) * state.baseH) < 9);
  pushUndo();
  if (existing) {
    existing.qty = (existing.qty || 1) + qty;
    existing.updatedAt = Date.now();
    state.selectedId = existing.id;
    showToast(`เพิ่มจำนวน ${existing.name} เป็น ${existing.qty}`, "success");
  } else {
    const item = newCountItem(pt, cat, qty);
    state.project.items.push(item);
    state.selectedId = item.id;
  }
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
}
function wirePreset() {
  if (state.confirmedWirePreset) return state.confirmedWirePreset;
  return readWireForm();
}
function newWireItem(points, cfg, opts) {
  const item = {
    id: uid("wire"),
    type: "wire",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    points: points.map(p => ({ x: p.x, y: p.y })),
    meters: polyMeters(points),
    // US-38: freeze the thickness on the item so later setting changes never
    // restyle work that is already on the sheet.
    lineWidthPt: wireWidthPt(state.wireWidthMm),
    color: state.selectedColor,
    side: cfg.side,
    circuit: cfg.circuit,
    wireType: cfg.wireType,
    wireSize: cfg.wireSize,
    wireCount: cfg.wireCount,
    conduitCount: cfg.conduitCount,
    wiringMethod: cfg.wiringMethod,
    conduitMethod: cfg.conduitMethod,
    conduitType: cfg.conduitType,
    sharedConduit: Boolean(cfg.sharedConduit),
    extras: cfg.extras || [],
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  };
  // US-58: guides can bind a run to a hub that sat in snap range of the guide
  // far end without moving the endpoint off the guide (see wireEndsAtHub).
  const hubIds = opts && Array.isArray(opts.hubIds) ? [...new Set(opts.hubIds.filter(Boolean))] : [];
  if (hubIds.length) item.hubIds = hubIds;
  return item;
}
function finishDraft() {
  const d = state.draft;
  state.draft = null;
  state.wireDrag = null;
  state.wireArmed = null;
  state.wireTargetPick = null;
  hideWireTargetQuickPickUI();
  setWireArmedUI(false);
  hideWireTouchBar();
  $("liveWireLengthBadge") && ($("liveWireLengthBadge").textContent = "0.0 m");
  // US-57: a guide draft is finalised only by endGuideDraft (drag release).
  if (!d || d.type === "guide" || !Array.isArray(d.points) || d.points.length < 2) { drawOverlay(); return; }
  // US-40: closing on purpose is allowed, and a deliberate close usually leaves
  // the last point sitting on the first one. Drop that duplicate so the closed
  // run is not a degenerate two-point line, and say what happened.
  // FIX-1 (s58 review / US-58 AC3/AC4/AC7): an armed guide completion must
  // keep its far end even when the stroke started within CLOSE_TOL of it;
  // only ordinary wire drafts use the close-loop trim.
  if (d.points.length >= 3 && !d.autoGuide) {
    const f = d.points[0], l = d.points[d.points.length - 1];
    if (Math.hypot((f.x - l.x) * state.baseW, (f.y - l.y) * state.baseH) <= Pen.CLOSE_TOL) {
      d.points.pop();
      if (d.points.length < 2) { drawOverlay(); return; }
    }
  }
  pushUndo();
  let autoWire = null;
  if (d.type === "rack") {
    const spec = $("selectRackSpec")?.value || state.masterDb.rackSpecs[0] || "CR";
    const count = clamp(Number($("inputRackCount")?.value) || 1, 1, 99);
    const fitting = $("selectRackFitting")?.value || "";
    const fittingQty = clamp(Number($("inputRackFittingQty")?.value) || 0, 0, 99);
    // Every dragged rack line is horizontal (水平), whatever button was active.
    const mode = "horizontal";
    state.project.items.push({
      id: uid("rack"),
      type: "rack",
      pdfId: state.project.activePdfId,
      page: pageNumber(),
      points: d.points.map(p => ({ x: p.x, y: p.y })),
      meters: rackMeters(d.points, mode),
      spec, count, fitting, fittingQty, mode,
      lineWidthPt: wireWidthPt(state.wireWidthMm),
      color: state.selectedColor || PEN_RED,
      area: { ...state.project.activeArea },
      system: state.project.activeSystem,
      updatedAt: Date.now()
    });
  } else {
    const cfg = wirePreset();
    // Normal runs bind to a hub geometrically (the endpoint itself sits on the
    // hub centre); only an armed guide completion carries an id binding, so
    // the endpoint can stay exactly on the guide far end.
    const wire = newWireItem(d.points, cfg, { hubIds: d.autoGuide ? (d.hubIds || []) : [] });
    state.project.items.push(wire);
    // Only an armed guide completion announces the auto-follow toast; an
    // ordinary wire (click-click or plain drag) stays silent like before.
    autoWire = d.autoGuide ? wire : null;
  }
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
  if (autoWire) {
    // US-64: the run follows the guide to the chosen destination (any waypoint).
    showToast(`ต่ออัตโนมัติถึงจุดหมายแล้ว • ${(Number(autoWire.meters) || 0).toFixed(2)} m`, "success", 2500);
  }
}
function placeRiser(pt) {
  const cfg = wirePreset();
  // US-34: the length comes from the live state (typing in the box or the
  // drag-to-stretch gesture both write it), not only from the input node.
  const typed = Number($("quickVerticalPresetInput")?.value);
  const meters = clamp(Number.isFinite(typed) && typed > 0
    ? typed
    : (Number(state.riserMeters) || 3), 0.1, 999);
  state.riserMeters = meters;
  saveRiserMemo(meters);
  state.riserDir = state.riserDir === "↓" ? "↓" : "↑";
  pushUndo();
  state.project.items.push({
    id: uid("riser"),
    type: "riser",
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    x: pt.x, y: pt.y,
    dir: state.riserDir || "↑",
    shape: normalizeRiserShape(state.riserShape),
    markerSize: markerSizeForKind("wireRiser"),
    meters,
    color: state.selectedColor,
    side: cfg.side,
    circuit: cfg.circuit,
    wireType: cfg.wireType,
    wireSize: cfg.wireSize,
    conduitCount: cfg.conduitCount,
    conduitType: cfg.conduitType,
    sharedConduit: Boolean(cfg.sharedConduit),
    wiringMethod: cfg.wiringMethod,
    conduitMethod: cfg.conduitMethod,
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  });
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
}
function placeRackRiser(pt) {
  // Same click-place-length flow as a wire riser, but the point carries the
  // rack spec/fitting and is counted in the rack table, not the cable table.
  const typed = Number($("quickVerticalPresetInput")?.value);
  const meters = clamp(Number.isFinite(typed) && typed > 0
    ? typed
    : (Number(state.riserMeters) || 3), 0.1, 999);
  state.riserMeters = meters;
  saveRiserMemo(meters);
  state.riserDir = state.riserDir === "↓" ? "↓" : "↑";
  const spec = $("selectRackSpec")?.value || state.masterDb.rackSpecs[0] || "CR";
  const count = clamp(Number($("inputRackCount")?.value) || 1, 1, 99);
  const fitting = $("selectRackFitting")?.value || "";
  const fittingQty = clamp(Number($("inputRackFittingQty")?.value) || 0, 0, 99);
  pushUndo();
  state.project.items.push({
    id: uid("riser"),
    type: "riser",
    rack: true,
    pdfId: state.project.activePdfId,
    page: pageNumber(),
    x: pt.x, y: pt.y,
    dir: state.riserDir || "↑",
    shape: normalizeRiserShape(state.riserShape),
    markerSize: markerSizeForKind("rackRiser"),
    meters,
    spec, count, fitting, fittingQty,
    color: state.selectedColor || PEN_RED,
    area: { ...state.project.activeArea },
    system: state.project.activeSystem,
    updatedAt: Date.now()
  });
  rememberPageFloor(state.project.activeArea.floor);
  afterChange();
}
function deleteSelected() {
  if (!state.selectedId) return;
  pushUndo();
  removeItemIds([state.selectedId]);
  state.selectedId = null;
  state.guideBendSel = null;
  afterChange();
  showToast("ลบรายการแล้ว", "success");
}

/* ------------------------------------------------------------------ *
 * 9. Canvas pointer interaction
 * ------------------------------------------------------------------ */
function eventPoint(e) {
  const ws = $("canvasWorkspace");
  const rect = ws.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) - state.panX) / state.zoom / state.baseW,
    y: ((e.clientY - rect.top) - state.panY) / state.zoom / state.baseH
  };
}
function insidePage(pt) {
  return pt.x >= -0.02 && pt.x <= 1.02 && pt.y >= -0.02 && pt.y <= 1.02;
}
function distToSegmentPx(p, a, b) {
  const A = toBase(a.x, a.y), B = toBase(b.x, b.y), P = toBase(p.x, p.y);
  const dx = B.x - A.x, dy = B.y - A.y;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
}
// ระยะ (พิกเซล) จากจุดชี้เมาส์ไปยังจุดในหน่วย PDF
function nearBasePx(pt, bx, by, tolPx) {
  return Math.hypot(pt.x * state.baseW - bx, pt.y * state.baseH - by) < tolPx;
}
// Where each tag is drawn, in page pixels. Drawing and picking share this so a
// tag you can see is a tag you can grab, at any tag size.
function countTagAnchor(item) {
  const r = markerRadius(item);
  const text = (item.qty || 1) > 1 ? `×${item.qty}` : "";
  return { cx: item.x * state.baseW, cy: item.y * state.baseH - r - 3, text };
}
// Half extents (page px) of the actual riser marker shape, including the
// 2.5 px stroke carried by rect / square / arrow markers. The old tag anchor
// assumed a radius-sized circle for every shape, so on square/rect/arrow
// markers the up tag (baseline at the shape's top-right corner, centred on the
// radius) sat right on top of the marker.
function riserShapeExtents(item, r) {
  const shape = normalizeRiserShape(item && item.shape);
  if (shape === "rect") return { hw: r * 1.35, hh: r * 0.8 };
  if (shape === "up" || shape === "down") return { hw: r * 0.4 + 2, hh: r + 2 };
  return { hw: r, hh: r };
}
function riserTagAnchor(item, ctx) {
  // US-69 / US-71: the "method + length" label is placed outside the marker's
  // real shape bounding box with a 6 px clear gap, and the whole text plate is
  // kept inside the 4 px page margin. Up goes top-right of the shape; Down
  // stays below the shape, nudged left, with its top edge clear of the shape.
  // tagOffset is applied later by drawMovableTag/tagHitAnchor exactly like
  // every other tag.
  const W = state.baseW || 1, H = state.baseH || 1;
  const r = markerRadius(item);
  const text = isRackRiserItem(item) ? rackRiserLabel(item) : wireMethodLabel(item);
  const mctx = ctx || hitCanvasCtx();
  const m = tagMetrics(mctx, 0, 0, text);
  const w = m.w, size = m.size;
  const ext = riserShapeExtents(item, r);
  const pad = TAG_BG_PAD, gap = 6;
  const x = item.x * W, y = item.y * H;
  // Text plate spans [cx - w/2 - pad, cx + w/2 + pad] x [cy - size - pad/2, cy + pad].
  const minCx = 4 + pad + w / 2, maxCx = W - 4 - pad - w / 2;
  const fitsCx = (cx) => W < w + 8 || (cx >= minCx && cx <= maxCx);
  const fitsCy = (cy) => cy >= 4 + pad * 0.5 + size && cy <= H - 4 - pad;
  const topCy = y - ext.hh - gap - pad;                 // plate bottom = shape top - gap
  const bottomCy = y + ext.hh + gap + pad * 0.5 + size; // plate top = shape bottom + gap
  const placeClamped = (cx, cy) => {
    const outCx = W < w + 8 ? W / 2 : clamp(cx, minCx, Math.max(minCx, maxCx));
    const minCy = 4 + pad * 0.5 + size;
    const outCy = clamp(cy, minCy, Math.max(minCy, H - 4 - pad));
    return { cx: outCx, cy: outCy };
  };
  let pos;
  if (item.dir === "↑") {
    const right = x + ext.hw + gap + pad + w / 2; // plate left = shape right + gap
    const left = x - ext.hw - gap - pad - w / 2;   // plate right = shape left - gap
    // Top-right is the default; near the right/top sheet edge fall back to
    // another side so clamping can never push the label back over the marker.
    const candidates = [
      { cx: right, cy: topCy }, { cx: left, cy: topCy },
      { cx: right, cy: bottomCy }, { cx: left, cy: bottomCy },
      { cx: x, cy: topCy }, { cx: x, cy: bottomCy },
    ];
    const pick = candidates.find(c => fitsCx(c.cx) && fitsCy(c.cy)) || candidates[0];
    pos = placeClamped(pick.cx, pick.cy);
  } else {
    // Down: below the marker (same slight left nudge as before) and clear of
    // the shape's bottom edge; near the bottom sheet edge move above it.
    const below = { cx: x - 4, cy: bottomCy };
    const above = { cx: x - 4, cy: topCy };
    const pick = fitsCy(below.cy) ? below : (fitsCy(above.cy) ? above : below);
    pos = placeClamped(pick.cx, pick.cy);
  }
  return { cx: pos.cx, cy: pos.cy, text };
}
// US-65: does segment a→b touch/intersect the axis-aligned rectangle r?
// Liang-Barsky clipping with inclusive edges so a leg grazing the 2 px
// clearance box counts as hitting it.
function segIntersectsRect(a, b, r) {
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - r.x0, r.x1 - a.x, a.y - r.y0, r.y1 - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return false;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return t0 <= t1 + 1e-9;
}
// US-65: one anchor helper for wire tags, used by screen drawing, hit-test,
// drag/leader and PDF/PNG export. Default is right-above points[0] with an
// 8 px horizontal gap and a 12 px baseline lift; if the padded text box would
// cut the first leg it flips to left-above, then clamps inside the 4 px page
// margin. Legacy shifted wires keep the old midpoint-6 anchor; their offset is
// added by drawMovableTag/tagHitAnchor exactly as before.
function wireTagAnchor(item, ctx) {
  const text = wireMethodLabel(item);
  if (wireTagUsesLegacyMid(item)) {
    const mid = polyMidBase(item.points);
    return { cx: mid.x, cy: mid.y - 6, text };
  }
  const W = state.baseW || 1, H = state.baseH || 1;
  const p0 = item.points[0];
  const P0 = { x: p0.x * W, y: p0.y * H };
  const mctx = ctx || hitCanvasCtx();
  const m = tagMetrics(mctx, 0, 0, text);
  const w = m.w, size = m.size;
  let cx = P0.x + 8 + w / 2;
  let cy = P0.y - 12;
  if (item.points.length >= 2) {
    const p1 = item.points[1];
    const P1 = { x: p1.x * W, y: p1.y * H };
    const box = { x0: cx - w / 2 - 2, x1: cx + w / 2 + 2, y0: cy - size - 2, y1: cy + 2 };
    if (segIntersectsRect(P0, P1, box)) cx = P0.x - 8 - w / 2;
  }
  if (W < w + 8) cx = W / 2;
  else cx = clamp(cx, 4 + w / 2, W - 4 - w / 2);
  cy = clamp(cy, 4 + size, H - 4);
  return { cx, cy, text };
}
function polyTagAnchor(item, ctx) {
  if (item.type === "wire" && Array.isArray(item.points) && item.points.length >= 2) {
    return wireTagAnchor(item, ctx);
  }
  const mid = polyMidBase(item.points);
  return {
    cx: mid.x, cy: mid.y - 6,
    text: item.type === "wire" ? wireMethodLabel(item) : rackLabel(item)
  };
}
function tagAnchorFor(item) {
  if (item.type === "count") return countTagAnchor(item);
  if (item.type === "riser") return riserTagAnchor(item);
  if (item.points && item.points.length) return polyTagAnchor(item);
  return null;
}
// True when the point is on the tag text itself, measured from the same font
// the renderer uses, with a few pixels of slack for a fingertip.
function pointInTag(item, pt, ctx) {
  // US-57: guides carry no tag, so they never answer a tag hit.
  if (item.type === "guide") return false;
  // Each kind answers to its own layer. A rack tag used to be gated on the
  // wire flag as well, so hiding wire labels made visible rack tags dead.
  if (!tagVisible(item)) return false;
  // US-49: click the tag where it is now, not where it was anchored.
  const anchor = tagHitAnchor(item);
  if (!anchor || !anchor.text) return false;
  const m = tagMetrics(ctx, anchor.cx, anchor.cy, anchor.text);
  if (!m.w) return false;
  const slack = 6;
  const px = pt.x * state.baseW, py = pt.y * state.baseH;
  const left = anchor.cx - m.w / 2 - slack, right = anchor.cx + m.w / 2 + slack;
  // The label is drawn with its baseline at cy, so it occupies the pixels
  // above that line.
  const bottom = anchor.cy + slack, top = anchor.cy - m.size - slack;
  return px >= left && px <= right && py >= top && py <= bottom;
}
// One measuring context, reused: creating a canvas per pointer move would be
// far more expensive than the measureText call itself.
let hitCtx = null;
function hitCanvasCtx() {
  if (!hitCtx) {
    const c = document.createElement("canvas");
    hitCtx = c.getContext("2d");
  }
  return hitCtx;
}
function hitTest(pt) {
  // Hidden pieces are not clickable. Without this, a user could grab an item
  // they cannot see and drag it around blind.
  const items = pageItems().filter(item => shapeVisible(item) || tagVisible(item));
  let best = null, bestDist = Infinity;
  const mctx = hitCanvasCtx();
  // A handle that is showing always wins: it sits on top of every other item.
  const sel = items.find(i => i.id === state.selectedId);
  if (sel && (sel.type === "count" || sel.type === "riser")) {
    const handleY = sel.y - 24 / state.baseH;
    const hd = Math.hypot((sel.x - pt.x) * state.baseW, (handleY - pt.y) * state.baseH);
    if (hd < 12) return { item: sel, dist: 0, part: "handle", vertex: -1 };
  }
  // US-57/60: a selected guide's vertex handles (A, B and every bend) win
  // inside 16 CSS px, so they can always be grabbed even when a wire runs over
  // them. Midpoint handles are checked next only when no vertex handle is hit,
  // and both use the same geometry as drawGuideHandles().
  if (sel && sel.type === "guide" && layerOn("guide") && Array.isArray(sel.points) && sel.points.length >= 2) {
    const z = state.zoom || 1;
    const pb = { x: pt.x * state.baseW, y: pt.y * state.baseH };
    const ptsBase = sel.points.map(p => toBase(p.x, p.y));
    let bestV = -1, bestVD = Infinity;
    for (let i = 0; i < ptsBase.length; i++) {
      const hd = Math.hypot(pb.x - ptsBase[i].x, pb.y - ptsBase[i].y) * z;
      if (hd <= GUIDE_T.handlePx && hd < bestVD) { bestVD = hd; bestV = i; }
    }
    if (bestV >= 0) return { item: sel, dist: 0, vertex: bestV, part: "vertex" };
    let bestM = -1, bestMD = Infinity;
    for (let i = 0; i < ptsBase.length - 1; i++) {
      const m = guideMidHandleBase(ptsBase, i, 1 / z);
      if (!m) continue;
      const hd = Math.hypot(pb.x - m.x, pb.y - m.y) * z;
      if (hd <= GUIDE_T.handlePx && hd < bestMD) { bestMD = hd; bestM = i; }
    }
    if (bestM >= 0) return { item: sel, dist: 0, vertex: bestM, part: "mid" };
  }
  // Tags are checked in their own pass, before dots and lines. A wire running
  // through a tag used to win on distance (0px) against the tag's fixed score,
  // so clicking the visible label selected the unrelated line underneath. Any
  // tag under the pointer now wins outright; among several, the last drawn
  // (topmost) one wins.
  //
  // US-49: a press on the label now moves only the label. Returning "move"
  // here made grabbing the visible tag drag the whole wire, which is the bug
  // the user reported: they tried to nudge the text aside and the line left
  // the drawing. "tag" is handled in startDrag/updateDrag and never touches
  // the item's geometry.
  let tagHit = null;
  for (const item of items) {
    // Count and riser labels never pick them (their dots do), so their
    // labels must not select the marker either.
    if (item.type === "count" || item.type === "riser") continue;
    if (pointInTag(item, pt, mctx)) tagHit = item;
  }
  if (tagHit) return { item: tagHit, dist: 0, vertex: -1, part: "tag" };
  // US-51: a hub is grabbed by its ring, before dots and lines, so a wire
  // arriving from underneath can never steal the click.
  const hubHit = hubHitTest(pt);
  if (hubHit) return { item: hubHit, dist: 0, vertex: -1, part: "move" };
  // Dots and line vertices are checked before the line bodies, for the same
  // reason: a wire drawn under a dot is closer to the pointer (0px) than the
  // dot's centre, so the dot could never be picked where it crossed a line.
  for (const item of items) {
    // A marker whose layer is off must not be grabbable by its dot; only its
    // visible label can pick it.
    if ((item.type === "count" || item.type === "riser") && shapeVisible(item)) {
      const d = Math.hypot((item.x - pt.x) * state.baseW, (item.y - pt.y) * state.baseH);
      // Picking radius tracks the drawn dot (US-26): just past its edge,
      // with a 6px floor so a shrunk marker stays tappable on a tablet.
      // The old flat 14px floor swallowed clicks meant for wires/conduits
      // placed right next to a marker.
      const pick = Math.max(6, markerRadius(item) + 2);
      if (d < pick && d < bestDist) { best = { item, dist: d, vertex: -1 }; bestDist = d; }
    } else if (item.points && item.points.length >= 2 && shapeVisible(item) && item.type !== "guide") {
      for (let i = 0; i < item.points.length; i++) {
        const vp = item.points[i];
        const vd = Math.hypot((vp.x - pt.x) * state.baseW, (vp.y - pt.y) * state.baseH);
        if (vd < 10 && vd < bestDist) { best = { item, dist: vd, vertex: i }; bestDist = vd; }
      }
    }
  }
  for (const item of items) {
    if (!item.points || item.points.length < 2) continue;
    if (!shapeVisible(item)) continue;
    if (item.type === "guide") continue;
    for (let i = 1; i < item.points.length; i++) {
      const d = distToSegmentPx(pt, item.points[i - 1], item.points[i]);
      if (d < 8 && d < bestDist) { best = { item, dist: d, vertex: -1 }; bestDist = d; }
    }
  }
  // US-57/59/60: the guide band is checked last. It is 16 px wide plus 4 CSS px
  // slack on each side (24 px total, constant in screen pixels) around every
  // leg of the polyline, and only wins when no wire, point, riser, rack, tag
  // or hub sits under the pointer. A bend handle is grabbed earlier above.
  if (!best && layerOn("guide")) {
    const zoom = state.zoom || 1;
    const halfPx = GUIDE_T.bandPx / 2 + GUIDE_T.selectSlopPx;
    const P = { x: pt.x * state.baseW, y: pt.y * state.baseH };
    let guideHit = null;
    for (const g of items) {
      if (g.type !== "guide" || !Array.isArray(g.points) || g.points.length < 2) continue;
      let minD = Infinity;
      for (let i = 0; i < g.points.length - 1; i++) {
        const A = toBase(g.points[i].x, g.points[i].y), B = toBase(g.points[i + 1].x, g.points[i + 1].y);
        const dx = B.x - A.x, dy = B.y - A.y;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1e-9) continue;
        const t = clamp(((P.x - A.x) * dx + (P.y - A.y) * dy) / len2, 0, 1);
        const dPx = Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy)) * zoom;
        if (dPx < minD) minD = dPx;
      }
      if (minD <= halfPx + 1e-6 && (!guideHit || minD <= guideHit.dist)) {
        guideHit = { item: g, dist: minD, vertex: -1, part: "move" };
      }
    }
    if (guideHit) return guideHit;
  }
  return best;
}
function startDrag(hit, pt) {
  pushUndo();
  const item = hit.item;
  let part = hit.part === "handle" ? "rotate" : (hit.part || (hit.vertex >= 0 ? "vertex" : "move"));
  let vertex = hit.vertex;
  let insertedBend = false;
  if (item && item.type === "guide" && Array.isArray(item.points)) {
    if (part === "mid" && vertex >= 0 && vertex < item.points.length - 1) {
      // US-60: dragging a midpoint handle inserts a real waypoint at the
      // centre of that leg and turns the gesture into a normal bend drag, so
      // the original leg becomes two legs through the new point.
      // US-64: if the guide's destination lies at/after this leg, shift its
      // index by one so it still points at the same physical waypoint (an
      // untouched end-B default keeps pointing at the new last point B).
      const a = item.points[vertex], b = item.points[vertex + 1];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const curTarget = guideTargetIndex(item);
      item.points.splice(vertex + 1, 0, mid);
      const nextTarget = curTarget > vertex ? curTarget + 1 : curTarget;
      guideApplyTargetIndex(item, nextTarget);
      vertex = vertex + 1;
      part = "vertex";
      state.guideBendSel = { guideId: item.id, index: vertex };
      insertedBend = true;
    } else if (part === "vertex" && vertex > 0 && vertex < item.points.length - 1) {
      // Grabbing an existing bend makes it the target of the inspector's
      // "เอาจุดหักออก" button.
      state.guideBendSel = { guideId: item.id, index: vertex };
    }
  }
  state.drag = {
    itemId: item.id,
    part,
    vertex,
    start: { x: pt.x, y: pt.y },
    origin: JSON.parse(JSON.stringify(item)),
    // US-49: a tag drag starts from the tag's own offset, so grabbing a moved
    // label a second time continues from where it sits instead of snapping
    // back to the anchor.
    tagStart: part === "tag" ? tagOffsetOf(item) : null,
    // FIX-1: freeze whether this tag started as a legacy midpoint tag so the
    // anchor never flips mid-drag when a legacy offset passes through {0,0}.
    tagLegacy: part === "tag" ? wireTagUsesLegacyMid(item) : false,
    moved: false
  };
  if (insertedBend) {
    item.updatedAt = Date.now();
    afterChange();
  } else if (item && item.type === "guide" && part === "vertex") {
    updateInspector();
    drawOverlay();
  }
}
function updateDrag(pt) {
  const d = state.drag;
  if (!d) return;
  const item = state.project.items.find(i => i.id === d.itemId);
  if (!item) return;
  d.lastPt = { x: pt.x, y: pt.y };
  const dx = pt.x - d.start.x;
  const dy = pt.y - d.start.y;
  if (Math.abs(dx) > 0.0005 || Math.abs(dy) > 0.0005) d.moved = true;
  if (d.part === "tag") {
    // US-49: only the text moves. The points, metres and colour of the item are
    // left untouched, so the wire stays on the drawing and the tag steps aside.
    const px = dx * state.baseW, py = dy * state.baseH;
    const start = d.tagStart || { dx: 0, dy: 0 };
    // US-65 + FIX-1: a wire tag moved for the first time records that its
    // offset is relative to the new points[0] anchor (optional field, no
    // schema bump). A legacy midpoint wire keeps its midpoint-relative {dx,dy}
    // and gets the optional marker anchor:'mid' from the first drag move on,
    // so dragging it through {0,0} or reloading it never jumps; untouched old
    // files are still not rewritten or migrated.
    const next = {
      dx: Math.round((start.dx + px) * 10) / 10,
      dy: Math.round((start.dy + py) * 10) / 10
    };
    if (item.type === "wire") next.anchor = d.tagLegacy ? "mid" : "start";
    item.tagOffset = next;
    item.updatedAt = Date.now();
    state.drag.moved = true;
    drawOverlay();
    return;
  }
  if (d.part === "rotate") {
    const cx = d.origin.x, cy = d.origin.y;
    item.rotation = Math.round((Math.atan2(pt.y - cy, pt.x - cx) * 180 / Math.PI + 90 + 360) % 360);
    if (item.id === state.selectedId) {
      if ($("inputCountMarkerRotation")) $("inputCountMarkerRotation").value = item.rotation;
      if ($("countMarkerRotationValue")) $("countMarkerRotationValue").textContent = `${item.rotation}°`;
      if ($("countMarkerSummary")) $("countMarkerSummary").textContent = `${shapeLabel(item.shape)} • ${item.rotation}°`;
      if ($("inputRiserRotation")) $("inputRiserRotation").value = item.rotation;
      if ($("riserRotationValue")) $("riserRotationValue").textContent = `${item.rotation}°`;
    }
  } else if (d.part === "vertex" && d.vertex >= 0 && item.points) {
    if (item.type === "guide" && item.points.length >= 2 && d.vertex < item.points.length) {
      // US-57/60 + UI spec US-60: dragging a guide handle moves only that
      // vertex (end or bend) at a free angle. Holding Shift locks the affected
      // leg to 0°/90° against its fixed neighbour: A uses points[1], B uses
      // points[n-2], an inner bend uses the previous waypoint. The ≤8°
      // horizontal snap belongs to drawing a new straight guide only.
      const anchorIdx = d.vertex === 0 ? 1 : d.vertex - 1;
      const anchor = (d.origin.points && d.origin.points[anchorIdx]) || item.points[anchorIdx];
      const cand = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
      // US-66: Ortho on makes a guide bend/end drag behave exactly like Shift
      // held on that handle; Ortho off keeps the s63 free drag.
      const snapped = (d.shiftKey || state.ortho) ? guideSnapPoint(anchor, cand, true) : cand;
      item.points[d.vertex] = { x: clamp(snapped.x, 0, 1), y: clamp(snapped.y, 0, 1) };
    } else {
      item.points[d.vertex] = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
      if (item.type === "wire") item.meters = polyMeters(item.points);
      if (item.type === "rack") item.meters = rackMeters(item.points, item.mode);
    }
  } else if (item.points) {
    item.points = d.origin.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
    if (item.type === "wire") item.meters = polyMeters(item.points);
    if (item.type === "rack") item.meters = rackMeters(item.points, item.mode);
  } else {
    item.x = clamp(d.origin.x + dx, -0.02, 1.02);
    item.y = clamp(d.origin.y + dy, -0.02, 1.02);
  }
  item.updatedAt = Date.now();
  drawOverlay();
  updateInspector();
}
function endDrag() {
  const had = state.drag;
  state.drag = null;
  state.touchPan = null;
  if (had && had.moved) afterChange();
}
function shapeLabel(shape) {
  const normalized = normalizeCountShape(shape);
  return ({ circle: "● วงกลม", square: "■ สี่เหลี่ยม", rect: "▬ ผืนผ้า", triangle: "▲ สามเหลี่ยม", hexagon: "⬢ หกเหลี่ยม", octagon: "⬣ แปดเหลี่ยม", star: "★ ดาว" })[normalized];
}
/* ---- Pen / touch input helpers ----------------------------------- *
 * โหมดปากกา: เช็คการป้อนข้อมูลจาก e.pointerType ทุกครั้ง ฝ่ามือ (touch
 * ขณะปากกาจ่อหรือแตะหน้าจอ) จะถูกบล็อก ไม่ให้เกิดจุดนับหลอก
 * ------------------------------------------------------------------ */
const Pen = Object.freeze({ PAN_THRESHOLD: 8, CLOSE_TOL: 12, ZOOM_STEP: 1.6 });
const Palm = Object.freeze({ REJECT_MS: 700, SAME_TICK_MS: 10, SEEN_TTL: 90 * 24 * 60 * 60 * 1000 });
const PEN_ICON = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>';

function isPenPointer(e) {
  return (e.pointerType || "") === "pen";
}
function isTouchPointer(e) {
  return (e.pointerType || "") === "touch";
}
/** โหมดปากกาแบบเต็ม (ล็อกด้วยปุ่ม หรืออัตโนมัติเมื่อตรวจพบปากกา) */
function penModeActive() {
  if (state.inputMode === "pen") return true;
  return state.inputMode !== "mouse" && state.lastPointerType === "pen";
}
function penNavActive() {
  return penModeActive() || state.inputMode === "mouse";
}
/**
 * A finger landing now is a resting palm, not the start of a pinch.
 * Works in every input mode (auto is the default on iPad / Galaxy Tab /
 * MatePad): while the pen nib is on the glass, hovering, or just lifted, the
 * first finger that arrives is refused at pointerdown so it can never place a
 * stray count, wipe an open wire draft or start a pen+finger "pinch".
 * A second finger after an accepted finger is a real pinch and is let through.
 */
function isPalmTouchAtDown(e) {
  if (!isTouchPointer(e) || !state.palmRejection) return false;
  let fingerOnGlass = false, penOnGlass = false;
  for (const p of state.pointers.values()) {
    if (p.type === "touch") fingerOnGlass = true;
    else if (p.type === "pen") penOnGlass = true;
  }
  if (fingerOnGlass) return false;
  // A pen nib on the glass is never part of a two-finger pinch.
  if (penOnGlass) return true;
  return isPalmContact(e);
}
/** ปุ่มข้างปากกา (ซูม) ไม่ใช่การเขียน: ไม่ควรเปิดหน้าต่างจับฝ่ามือ */
function notePenNavOnly() {
  state.penContact = false;
  state.penContactAt = Date.now() - Palm.REJECT_MS;
}
/** ฝ่ามือ: นิ้วที่แตะจอในจังหวะเดียวกับปากกา (หรือตอนปากกาล็อกโหมดไว้) */
/** ช่วงเวลาที่ยังถือว่า "ปากกาเพิ่งลงจอ" (เกิน 10 ms กันเหตุการณ์ในจังหวะเดียวกัน) */
function penWindowActive() {
  const ago = Date.now() - (state.penContactAt || 0);
  return ago >= Palm.SAME_TICK_MS && ago < Palm.REJECT_MS;
}
function isPalmContact(e) {
  if (!isTouchPointer(e)) return false;
  if (!state.palmRejection) return false;
  // ปากกาเพิ่งแตะ/ขยับบนจอ = นิ้วที่เข้ามาตอนนี้คือฝ่ามือ
  if (penWindowActive()) return true;
  // อุปกรณ์ไม่มีสไตลัสเลย (ใช้ปากกาธรรมดา/นิ้ว): ปล่อยให้นิ้วทำงานได้ ปุ่มซูมยังใช้ได้
  if (!state.penSeen && state.inputMode !== "pen") return false;
  return state.penContact;
}
/** ปัดหน้าจอ (1 นิ้ว) ด้วยปากกา/เมาส์ หรือช่องว่างค้าง = เลื่อนภาพ */
function panGestureActive(e) {
  if (state.drag?.pan) return true;
  if (state.spaceKey) return true;
  // In an annotation tool a pen or mouse drag draws. This used to return true
  // for any pen/mouse whenever pen mode was on, so the canvas panned before
  // the annot block could run: freehand, line, rectangle and text could not be
  // drawn with a pen at all (the button promises pen-pressure support).
  // Panning stays available: two fingers, a pen side button, space-drag, or
  // the select tool.
  // A pen's side button (barrel key) is the one-handed zoom gesture, so it
  // must pan/zoom even inside an annot tool: only the primary button draws.
  // US-58: the wire tool also draws on a primary pen/mouse drag now (drag
  // stroke); panning there stays on two fingers, Space-drag or the pen's
  // side button, exactly like the annotation and guide tools.
  // Rack drags now draw a rack stroke just like wire drags; before this the
  // rack tool was missing from the list and every pen/mouse drag in rack mode
  // panned the sheet instead of drawing.
  if ((isAnnotTool() || state.tool === "guide" || state.tool === "wire" || state.tool === "rack") && !penSecondaryButton(e) && (isPenPointer(e) || e.pointerType === "mouse")) return false;
  return penNavActive() && (isPenPointer(e) || e.pointerType === "mouse");
}
// True when a pen press came from a button other than the nib (side/barrel key).
// Chrome reports the barrell button in `button` and the pressed mask in
// `buttons`, which arrives as 3 while the nib is reported as 0 / mask 1.
function penSecondaryButton(e) {
  if (!isPenPointer(e)) return false;
  const btns = typeof e.buttons === "number" ? e.buttons : 1;
  const btn = typeof e.button === "number" ? e.button : 0;
  if (btn !== 0 && btn !== -1) return true;
  // Chrome can report a barell press as button 0 with buttons 2 or 3 (the nib
  // bit plus the barrell bit), so anything above the primary nib bit counts.
  return btns > 1;
}
function notePenSeen() {
  if (state.penSeen) return;
  state.penSeen = true;
  const exp = Date.now() + Palm.SEEN_TTL;
  try { localStorage.setItem("hiroisho_pen_seen", String(exp)); } catch (e) {}
}
function notePenRelease() {
  clearTimeout(notePenRelease._t);
  notePenRelease._t = setTimeout(() => { state.penContact = false; }, Palm.REJECT_MS);
}
/** ล้างธงปากกาเมื่อปลายปากกาออกจากจอ — ต้องเรียกทุกเส้นทางออกจาก pointerup */
function releasePenContact(e) {
  if (!isPenPointer(e)) return;
  state.penContact = false;
  // Closing the window, not reopening it: this timestamp used to be set to
  // "now", which kept penWindowActive() true for another 700 ms after every
  // pen-up. A finger arriving just after a stroke or a zoom was then refused
  // as a palm, so one-finger panning looked broken (US-31 #2).
  state.penContactAt = Date.now() - Palm.REJECT_MS;
  notePenRelease();
}
function penMagnetEnabled() {
  const el = $("chkPenSnap");
  return el ? !!el.checked : localStorage.getItem("hiroisho_pen_snap") !== "0";
}
/** ดูดจุดเข้าหาจุดเดิม/ปลายเส้น เมื่อปากกา (หรือ Shift) กำลังใช้งาน */
function snapPoint(pt, e) {
  if (!penMagnetEnabled()) return pt;
  // US-66 FIX-1: while Ortho is on, a held Shift on a mouse must not enable
  // the pen vertex magnet, so Ortho+Shift behaves exactly like Ortho alone.
  // A real pen pointer and pen input mode keep the magnet as before.
  const snapOn = isPenPointer(e) || (!!e.shiftKey && !state.ortho) || state.inputMode === "pen";
  if (!snapOn) return pt;
  const tol = 12;
  let best = null, bestD = tol;
  // US-40: while a run is being drawn, the magnet must not drag the next point
  // onto this run's OWN first/last vertex. Being pulled exactly onto the start
  // is what made dense parallel runs and tight corners close themselves. The
  // run's other vertices are fine to snap to (the user wants sharp joins), so
  // only the two ends are excluded.
  const own = state.draft?.points || [];
  const ownStart = own.length ? own[0] : null;
  const ownEnd = own.length ? own[own.length - 1] : null;
  const isOwnEnd = (p) => ownStart && ownEnd &&
    ((Math.abs(p.x - ownStart.x) < 1e-9 && Math.abs(p.y - ownStart.y) < 1e-9) ||
     (Math.abs(p.x - ownEnd.x) < 1e-9 && Math.abs(p.y - ownEnd.y) < 1e-9));
  for (const item of pageItems()) {
    if (state.draft && item.id === state.draft.id) continue;
    if ((item.type === "count" || item.type === "riser")) {
      const d = Math.hypot((item.x - pt.x) * state.baseW, (item.y - pt.y) * state.baseH);
      if (d < bestD) { bestD = d; best = { x: item.x, y: item.y }; }
    } else if (item.points) {
      if (item.type === "guide") continue;
      for (const vp of item.points) {
        if (isOwnEnd(vp)) continue;
        const d = Math.hypot((vp.x - pt.x) * state.baseW, (vp.y - pt.y) * state.baseH);
        if (d < bestD) { bestD = d; best = { x: vp.x, y: vp.y }; }
      }
    }
  }
  if (!best && own.length) {
    // The last point of the run the user is drawing is NOT a snap target: it
    // would collapse the new point onto the previous one and look like a dead
    // tap. Nearby vertices of finished items still snap.
    for (const item of pageItems()) {
      if (!item.points || item.type === "guide") continue;
      for (const vp of item.points) {
        if (item.id === state.draft?.id) continue;
        const d = Math.hypot((vp.x - pt.x) * state.baseW, (vp.y - pt.y) * state.baseH);
        if (d < bestD) { bestD = d; best = { x: vp.x, y: vp.y }; }
      }
    }
  }
  return best || pt;
}

/**
 * US-40: the only path that may close a shape is an explicit order. The start
 * point is checked here, never on a plain tap, so pressing Enter / the finish
 * button / the context command while the pointer sits on the first point still
 * closes the polygon deliberately.
 */
function draftStartAt(pt) {
  const first = state.draft?.points?.[0];
  if (!first || !pt) return false;
  return Math.hypot((first.x - pt.x) * state.baseW, (first.y - pt.y) * state.baseH) <= Pen.CLOSE_TOL;
}
/** หมุดเป้าสำหรับโหมดปากกา (จะได้เห็นว่าปลายปากกาจะลงจุดตรงไหน) */
function drawPenPick(ctx) {
  const m = state.mouse;
  if (!m) return;
  const p = toBase(m.x, m.y);
  const r = 13;
  ctx.save();
  ctx.strokeStyle = "#22d3ee";
  ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = "#059669";
  ctx.lineWidth = 1;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.beginPath();
    ctx.moveTo(p.x + dx * (r - 4), p.y + dy * (r - 4));
    ctx.lineTo(p.x + dx * (r + 4), p.y + dy * (r + 4));
    ctx.stroke();
  }
  ctx.fillStyle = "#f472b6";
  ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
/** แถบลอยบนแบบแปลน: แสดงโหมดปากกา + ปุ่มลัดที่ใช้บ่อย */
function renderPenHud() {
  const hud = $("penModeHud");
  if (!hud) return;
  const on = penModeActive();
  const show = on && !!state.baseW;
  hud.classList.toggle("hidden", !show);
  if (!show) return;
  syncPenHudState();
  floatRestorePos("penModeHud");
}
function syncPenHudState() {
  const label = $("penHudNavLabel");
  if (label) label.textContent = state.spaceKey ? "ปัดจอ: เปิด" : (penNavActive() ? "ปัดจอ: 1 นิ้ว" : "ปัดจอ: 2 นิ้ว");
  const boost = $("btnPenZoomBoost");
  if (boost) {
    const z = window.__penZoomBoost || 1.6;
    const boostOn = z > 2;
    // The light HUD palette overrides Tailwind colour classes, so the on/off
    // state is carried by an explicit class + aria-pressed that stylesheet.css
    // paints (before this, boost and magnet looked identical on every click).
    boost.className = `px-2 py-1 rounded-lg font-semibold flex items-center gap-1 ${boostOn ? "is-on" : ""}`;
    boost.setAttribute("aria-pressed", boostOn ? "true" : "false");
    boost.title = `ปัดขึ้น-ลงเพื่อซูม (x${z}) · กดเพื่อสลับ ${boostOn ? "x1.6" : "x2.4"}`;
    boost.textContent = `ซูม x${z}`;
  }
  const mag = $("btnPenMagnet");
  if (mag) {
    const on = penMagnetEnabled();
    mag.className = `px-2 py-1 rounded-lg font-semibold flex items-center gap-1 ${on ? "is-on" : "is-off"}`;
    mag.setAttribute("aria-pressed", on ? "true" : "false");
    mag.title = on ? "แม่เหล็ก: เปิด — ดูดจุดเข้าหาจุดเดิม/ปลายเส้น (กดเพื่อปิด)" : "แม่เหล็ก: ปิด — วางจุดอิสระ (กดเพื่อเปิด)";
    mag.textContent = on ? "แม่เหล็ก: เปิด" : "แม่เหล็ก: ปิด";
    const chk = $("chkPenSnap");
    if (chk) chk.checked = on;
  }
}
function rememberPenUndo(id) {
  if (!id) return;
  state.penUndo.push(id);
  if (state.penUndo.length > 40) state.penUndo.shift();
}
function penUndoLast() {
  // While a click/tap stroke is still open, "ย้อนจุด" should take back its
  // latest point first. Only after the stroke is closed does it remove the
  // most recently placed point item.
  if (state.draft && Array.isArray(state.draft.points) && state.draft.points.length) {
    if (guideChainActive()) removeLastGuideChainPoint();
    else {
      state.draft.points.pop();
      if (!state.draft.points.length) state.draft = null;
      state.wireArmed = null;
      drawOverlay();
    }
    showToast("ปากกา: ย้อนจุดล่าสุดในเส้นที่กำลังวาด", "success");
    return;
  }
  let id = null;
  while (state.penUndo.length) {
    const cand = state.penUndo.pop();
    if (state.project.items.some(i => i.id === cand)) { id = cand; break; }
  }
  if (!id) { showToast("ปากกา: ไม่มีรายการที่เพิ่งวางให้ย้อน", "info"); return; }
  pushUndo();
  removeItemIds([id]);
  if (state.selectedId === id) state.selectedId = null;
  afterChange();
  showToast("ปากกา: ย้อนลบจุดล่าสุด", "success");
}
function setPenZoomBoost(on) {
  window.__penZoomBoost = on ? 2.4 : 1.6;
  try { localStorage.setItem("hiroisho_pen_zoom", on ? "2.4" : "1.6"); } catch (e) {}
  const b = $("btnPenZoomBoost");
  if (b) b.title = `ปัดขึ้น-ลงเพื่อซูม (x${window.__penZoomBoost})`;
  syncPenHudState();
  showToast(`ปัดขึ้น-ลงเพื่อซูม: x${window.__penZoomBoost}`, "info");
}
function bindPenHud() {
  const hud = $("penModeHud");
  if (!hud) return;
  hud.querySelectorAll("[data-pen-tool]").forEach(b => {
    b.addEventListener("click", () => setTool(b.dataset.penTool));
  });
  $("btnPenUndoLast")?.addEventListener("click", penUndoLast);
  $("btnPenZoomBoost")?.addEventListener("click", () => setPenZoomBoost(!((window.__penZoomBoost || 1.6) > 2)));
  $("btnPenMagnet")?.addEventListener("click", () => {
    const el = $("chkPenSnap");
    const next = !penMagnetEnabled();
    if (el) el.checked = next;
    localStorage.setItem("hiroisho_pen_snap", next ? "1" : "0");
    syncPenHudState();
  });
  window.__penZoomBoost = Number(localStorage.getItem("hiroisho_pen_zoom")) || 1.6;
  syncPenHudState();
}
// US-66: the existing wire/rack floating bar title carries the Ortho state
// while a draft is open; the off copy is byte-identical to s63.
function syncWireFloatingModeTitle() {
  const title = $("wireFloatingModeTitle");
  if (!title) return;
  const d = state.draft;
  const type = d && (d.type === "wire" || d.type === "rack") ? d.type : (state.tool === "rack" ? "rack" : "wire");
  let base = "เดินสายแนวราบ";
  let icon = "〰";
  if (state.tool === "riser") { base = "แนวดิ่งสาย (จุด)"; icon = "↕"; }
  else if (state.tool === "rack" && state.rackMode === "vertical") { base = "แนวดิ่งราง (จุด)"; icon = "↕"; }
  else if (type === "rack") { base = "ถอดราง CR/RW"; icon = "═"; }
  const label = state.ortho ? `${base} · Ortho เปิด` : base;
  const iconEl = $("wireFloatingModeIcon");
  const labelEl = $("wireFloatingModeLabel");
  if (iconEl && labelEl) {
    iconEl.textContent = icon;
    labelEl.textContent = label;
  } else {
    title.textContent = `${icon} ${label}`;
  }
}
function addDraftPoint(pt, e) {
  // US-58: returns the index of the point it appended, or -1 when the press
  // was ignored (outside the page or a duplicate press). The wire tool uses
  // this to decide whether the press can become a drag stroke.
  if (!insidePage(pt)) return -1;
  const type = state.tool === "rack" ? "rack" : "wire";
  if (!state.draft) state.draft = { type, points: [] };
  const last = state.draft.points[state.draft.points.length - 1];
  // US-66: one shared resolver for preview and click commit. The first point
  // has no previous point, so Ortho leaves it free (Hub/pen magnet still apply).
  const res = type === "rack" ? resolveRackAt(pt, last, e) : resolveWireAt(pt, last, e);
  const next = { x: res.pt.x, y: res.pt.y };
  // US-51 rev: a point placed inside a hub's boundary records that hub id for
  // the draft. The point itself stays at the cursor (no suction to the centre);
  // ordinary runs bind geometrically through wireEndsAtHub().
  if (res.hub) {
    state.draft.hubIds = state.draft.hubIds || [];
    const hitId = res.hub.id || (res.hub.hub && res.hub.hub.id);
    if (hitId && !state.draft.hubIds.includes(hitId)) state.draft.hubIds.push(hitId);
  }
  if (last && Math.hypot((last.x - next.x) * state.baseW, (last.y - next.y) * state.baseH) < 2) return -1;
  state.draft.points.push(next);
  showWireTouchBar();
  syncWireFloatingModeTitle();
  drawOverlay();
  return state.draft.points.length - 1;
}

/* ------------------------------------------------------------------ *
 * CAD crosshair + context menu
 *
 * The crosshair markup and the `cad-crosshair-active` rule have been in the
 * page since the first build but nothing ever drove them, so the user never
 * saw a crosshair. The section below is that driver: it positions the two
 * full-screen lines with a transform (never left/top, which forces layout and
 * makes a full-screen repaint stutter on every pointer move), and it owns the
 * right-click menu.
 * ------------------------------------------------------------------ */
const CROSSHAIR_MIN_PX = 0.5;

// Draft (in-progress) wire points. Kept translucent and small so the run being
// drawn stays visible through them; a solid disc read as a blob over its own
// line and over the plan underneath.
const DRAFT_DOT_ALPHA = 0.4;
const DRAFT_DOT_RADIUS = 1.8;
const DRAFT_LIVE_RADIUS = 3.2;
// Tools where a crosshair genuinely helps aim. Select/drag keeps the normal
// cursor because the arrow already tells the user what is about to be grabbed.
const CROSSHAIR_TOOLS = new Set(["wire", "rack", "riser", "count", "guide"]);

function crosshairWanted(tool = state.tool) {
  if (state.penMode === true) return false;
  if (state.inputMode === "pen") return false;
  // Distance measurement is its own mode, not a tool: the button switches to
  // "select" first, so the aim aid never appeared exactly where picking two
  // precise reference points matters most.
  if (state.calib) return true;
  return CROSSHAIR_TOOLS.has(tool) || isAnnotTool(tool);
}

// True when an item vertex (or the last placed draft point) sits within the
// magnet tolerance of this spot, so the centre box can turn red before the
// click actually snaps there.
function crosshairSnapNear(pt) {
  if (!pt || !state.baseW) return false;
  const tol = 12;
  for (const item of pageItems()) {
    if (item.type === "guide") continue;
    const verts = (item.type === "count" || item.type === "riser")
      ? [{ x: item.x, y: item.y }]
      : (item.points || []);
    for (const v of verts) {
      if (Math.hypot((v.x - pt.x) * state.baseW, (v.y - pt.y) * state.baseH) < tol) return true;
    }
  }
  if (state.draft?.points?.length) {
    const last = state.draft.points[state.draft.points.length - 1];
    if (Math.hypot((last.x - pt.x) * state.baseW, (last.y - pt.y) * state.baseH) < tol) return true;
  }
  return false;
}

let crosshairRaf = 0;
let crosshairNext = null;

function paintCrosshair() {
  crosshairRaf = 0;
  const p = crosshairNext;
  if (!p) return;
  // One transform per element, on the compositor. The horizontal line uses
  // translateY plus a CSS width of 100vw, so it always spans the screen and
  // the vertical line starts at the pointer's x.
  const h = $("cadCrosshairH"), v = $("cadCrosshairV"), box = $("cadCrosshairCenterBox");
  if (h) h.style.transform = `translate(0px, ${p.y}px)`;
  if (v) v.style.transform = `translate(${p.x}px, 0px)`;
  if (box) box.style.transform = `translate(${p.x}px, ${p.y}px)`;
  const ov = $("cadCrosshairOverlay");
  if (ov) ov.classList.toggle("ch-snapped", !!p.snapped);
}

function moveCrosshair(clientX, clientY, snappedFlag) {
  crosshairNext = { x: clientX, y: clientY, snapped: snappedFlag };
  if (crosshairRaf) return;
  crosshairRaf = requestAnimationFrame(paintCrosshair);
}

function setCrosshairVisible(on) {
  const ov = $("cadCrosshairOverlay");
  const ws = $("canvasWorkspace");
  if (!ov || !ws) return;
  if (on === state.crosshairShown) return;
  state.crosshairShown = on;
  ov.classList.toggle("hidden", !on);
  ws.classList.toggle("cad-crosshair-active", on);
}

function syncCrosshair() {
  // A modal or a floating HUD under the pointer needs the real cursor back.
  const blocked = document.body.classList.contains("hud-hover-active") ||
    !!document.querySelector("[id^=\"modal\"]:not(.hidden)");
  const on = crosshairWanted() && !blocked && !state.penContact;
  setCrosshairVisible(on);
}

/* ---- context menu --------------------------------------------------- */
let ctxMenuOutside = null;

function contextMenuItems() {
  const has = !!state.draft;
  const pts = state.draft?.points?.length || 0;
  const chain = guideChainActive();
  return {
    undoPoint: pts >= 1,
    finishGuide: chain && pts >= 2,
    finishH: !chain && pts >= 2,
    finishV: !chain && pts >= 2,
    cancel: has,
    deleteItem: !!state.selectedId,
    // Switching tools clears the draft, so it stays dead while a run is open.
    tool: !has
  };
}

function syncContextMenu() {
  const menu = $("canvasContextMenu");
  if (!menu) return;
  const allow = contextMenuItems();
  const chain = guideChainActive();
  const pts = state.draft?.points?.length || 0;
  menu.querySelectorAll("[data-ctx]").forEach(btn => {
    const kind = btn.dataset.ctx;
    const ok = kind === "tool" ? allow.tool : !!allow[kind];
    btn.classList.toggle("is-disabled", !ok);
  });
  // US-63: while a click chain is open the menu leads with 'จบเส้นนำสาย';
  // the wire/riser finish commands are hidden and undoPoint removes the latest
  // chain waypoint. Other tools keep the exact s60 menu.
  const fg = menu.querySelector('[data-ctx="finishGuide"]');
  if (fg) fg.style.display = chain ? "" : "none";
  menu.querySelectorAll('[data-ctx="finishH"], [data-ctx="finishV"]').forEach(b => { b.style.display = chain ? "none" : ""; });
  const undoBtn = menu.querySelector('[data-ctx="undoPoint"] span:last-child');
  if (undoBtn) undoBtn.textContent = chain ? "ลบจุดล่าสุด" : "ถอย 1 จุด";
  const title = $("ctxMenuTitle");
  if (title) {
    title.textContent = state.draft ? `กำลังวาด · ${pts} จุด` : "เมนูวาด";
  }
}

function closeContextMenu() {
  const menu = $("canvasContextMenu");
  if (menu) menu.classList.add("hidden");
  state.ctxMenuOpen = false;
  if (ctxMenuOutside) {
    document.removeEventListener("pointerdown", ctxMenuOutside, true);
    ctxMenuOutside = null;
  }
  syncCrosshair();
}

function openContextMenu(clientX, clientY) {
  const menu = $("canvasContextMenu");
  if (!menu) return;
  menu.classList.remove("hidden");
  state.ctxMenuOpen = true;
  syncContextMenu();

  // Put the menu 14px away from the pointer along both axes so the crosshair
  // centre stays clear, then flip whichever side would fall off the screen.
  const GAP = 14;
  const r = menu.getBoundingClientRect();
  let x = clientX + GAP;
  let y = clientY + GAP;
  if (x + r.width > window.innerWidth - 4) x = clientX - GAP - r.width;
  if (y + r.height > window.innerHeight - 4) y = clientY - GAP - r.height;
  x = Math.max(4, Math.min(x, window.innerWidth - r.width - 4));
  y = Math.max(4, Math.min(y, window.innerHeight - r.height - 4));
  menu.style.left = `${Math.round(x)}px`;
  menu.style.top = `${Math.round(y)}px`;

  // The crosshair stays up while the menu is open. It used to be hidden here,
  // which is why every screenshot taken right after a right-click showed a
  // plain arrow instead of the CAD plus the user asked for. The menu is placed
  // 14px away, so the two never overlap.

  if (!ctxMenuOutside) {
    ctxMenuOutside = (ev) => {
      if (menu.contains(ev.target)) return;
      // Capture runs before the canvas listener, so stopping propagation here is
      // what keeps the dismiss click from also placing a point on the sheet.
      ev.preventDefault();
      ev.stopPropagation();
      closeContextMenu();
    };
    document.addEventListener("pointerdown", ctxMenuOutside, true);
  }
}

/**
 * US-34: the vertical panel has to be visible and the two direction buttons
 * have to look like a real radio pair. Before this, #verticalRiserControls kept
 * its `hidden` class for good (nothing ever removed it) and the ↑ button was
 * hard-coded sky-blue in the markup, so the user saw "only rising runs".
 */
function syncRiserUI() {
  const on = state.tool === "riser" || isRackVerticalMode();
  $("verticalRiserControls")?.classList.toggle("hidden", !on);
  const painted = [
    ["btnRiserDirUp", state.riserDir === "↑"],
    ["btnRiserDirDown", state.riserDir === "↓"]
  ];
  for (const [id, active] of painted) {
    const b = $(id);
    if (!b) continue;
    b.className = `wire-dir-btn ${active ? "is-active" : ""}`;
    b.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const input = $("quickVerticalPresetInput");
  if (input && document.activeElement !== input) {
    input.value = String(state.riserMeters ?? 3);
  }
  const label = state.riserDir === "↓" ? "ดิ่งลง" : "ดิ่งขึ้น";
  const hint = $("riserLengthHint");
  if (hint) {
    hint.textContent = `ระยะ ${formatMeters(state.riserMeters ?? 3)}m ${label}`;
  }
  // In vertical mode the header badge shows the remembered distance/direction
  // instead of a 0.00m draft length, so the compact card needs no big callout.
  if (on) {
    const badge = $("liveWireLengthBadge");
    if (badge) badge.textContent = `${formatMeters(state.riserMeters ?? 3)}m ${state.riserDir === "↓" ? "↓" : "↑"}`;
    const inputEl = $("quickVerticalPresetInput");
    if (inputEl) inputEl.title = `${hint ? hint.textContent : label} · ระยะแนวดิ่ง (m) 0.1-999`;
  }
}

/** ตั้งระยะแนวดิ่งแล้วอัปเดตแผง (ใช้ทั้งช่องเลขและ debug) */
function setRiserMeters(m) {
  state.riserMeters = clamp(Number(m) || 3, 0.1, 999);
  saveRiserMemo(state.riserMeters);
  const input = $("quickVerticalPresetInput");
  if (input && document.activeElement !== input) input.value = String(state.riserMeters);
  syncRiserUI();
}

/**
 * US-34: "ลากเมาส์/ปากกาขึ้น-ลงเพื่อยืดระยะ" is what the panel has always told
 * the user, so the gesture is implemented here. A press places the riser at the
 * current length; a vertical drag then rewrites that length live (10 px per
 * 0.1 m), and release commits the last value. One press = one undo entry.
 */
const RISER_DRAG_PX_PER_M = 100;
// The documented starting values for a vertical step (see the panel label).
const RISER_DEFAULT_METERS = 3;
// US-67: remember the last vertical distance the user actually set. Stored as
// a plain number string in localStorage under this key. Valid range is
// 0.1–999 inclusive (R3: anything above 999, even 999.9, is out of range and
// falls back to 3.0 silently). A memory copy keeps the in-page session usable
// if storage itself is blocked.
const RISER_MEMO_KEY = "hiroisho_riser_meters";
let riserMemoCache = null;
function parseRiserMemoValue(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0.1 || n > 999) return null;
  return n;
}
function loadRiserMemo() {
  try {
    const raw = window.localStorage.getItem(RISER_MEMO_KEY);
    const v = parseRiserMemoValue(raw);
    if (v != null) { riserMemoCache = v; return v; }
    return RISER_DEFAULT_METERS;
  } catch (_) {
    return riserMemoCache != null ? riserMemoCache : RISER_DEFAULT_METERS;
  }
}
function saveRiserMemo(m) {
  const n = Number(m);
  if (!Number.isFinite(n) || n < 0.1 || n > 999) return false;
  riserMemoCache = n;
  try { window.localStorage.setItem(RISER_MEMO_KEY, String(n)); } catch (_) {}
  return true;
}
// Apply the remembered distance to the live panel state (boot / enter riser).
function applyRiserMemo() {
  state.riserMeters = loadRiserMemo();
  return state.riserMeters;
}
function beginRiserPlace(pt, e, rack = false) {
  if (rack) placeRackRiser(pt);
  else placeRiser(pt);
  const item = state.project.items[state.project.items.length - 1];
  if (!item || item.type !== "riser") return;
  state.selectedId = item.id;
  state.riserPlacedId = item.id;
  if (e && e.pointerType === "pen") rememberPenUndo(item.id);
  state.riserDrag = {
    pointerId: e?.pointerId,
    itemId: item.id,
    startY: e?.clientY ?? 0,
    baseMeters: item.meters,
    moved: false
  };
  syncRiserUI();
}
function updateRiserDrag(e) {
  const d = state.riserDrag;
  if (!d) return false;
  const item = state.project.items.find(i => i.id === d.itemId);
  if (!item) { state.riserDrag = null; return false; }
  const dy = e.clientY - d.startY;
  // A pen grab is held to the pan slop (8 px) so a hand jitter on a tap cannot
  // nudge the length; the mouse gesture right after placing keeps its 3 px.
  const slop = d.grab ? Pen.PAN_THRESHOLD : 3;
  if (Math.abs(dy) < slop && !d.moved) return true;
  d.moved = true;
  // Free movement in any direction.
  const next = clamp(d.baseMeters + dy / RISER_DRAG_PX_PER_M, 0.1, 999);
  item.meters = Math.round(next * 10) / 10;
  state.riserMeters = item.meters;
  saveRiserMemo(item.meters);
  const input = $("quickVerticalPresetInput");
  if (input) input.value = String(item.meters);
  syncRiserUI();
  drawOverlay();
  return true;
}
function endRiserDrag() {
  const d = state.riserDrag;
  state.riserDrag = null;
  if (d?.moved) {
    saveRiserMemo(state.riserMeters);
    afterChange();
  }
  return d;
}

/**
 * US-34 (2nd fix): the phone tray narrows only while the riser bar is on
 * screen, so the bar gets a readable column instead of a sliver. The bar is
 * shown and hidden from six places, so its visibility is mirrored onto the
 * body here and re-checked after any change instead of at each call site.
 */
function syncRiserBarOpenClass() {
  const bar = $("wireTouchFloatingBar");
  const open = !!bar && !bar.classList.contains("hidden");
  document.body.classList.toggle("riser-bar-open", open);
}
function showWireTouchBar() {
  const bar = $("wireTouchFloatingBar");
  bar?.classList.remove("hidden");
  syncRiserBarOpenClass();
  if (bar && !bar.classList.contains("hidden")) floatRestorePos("wireTouchFloatingBar");
}
function hideWireTouchBar() {
  $("wireTouchFloatingBar")?.classList.add("hidden");
  $("wireTouchFloatingBar")?.classList.remove("is-qp-bottom");
  setWireArmedUI(false);
  syncRiserBarOpenClass();
}

/** ตั้งทิศแนวดิ่งแล้วอัปเดตหน้าตาแผงทันที */
/** US-34 + US-67: leaving riser mode resets direction to ↑ and shows the
 * remembered vertical distance again, not a hard-coded 3.0 m. */
function resetRiserDefaults() {
  state.riserDir = "↑";
  state.riserMeters = loadRiserMemo();
  const input = $("quickVerticalPresetInput");
  const shown = state.riserMeters ?? RISER_DEFAULT_METERS;
  if (input) input.value = String(shown);
  const hint = $("riserLengthHint");
  if (hint) hint.textContent = `ระยะ ${formatMeters(shown)}m ดิ่งขึ้น`;
  if (typeof syncRiserUI === "function") syncRiserUI();
}

function setRiserDir(dir) {
  state.riserDir = dir === "↓" ? "↓" : "↑";
  const typed = parseRiserMemoValue($("quickVerticalPresetInput")?.value);
  state.riserMeters = clamp(typed != null ? typed : (Number($("quickVerticalPresetInput")?.value) || state.riserMeters || 3), 0.1, 999);
  syncRiserUI();
  drawOverlay();
}

/**
 * จบแนวราบก่อนแล้วค่อยสลับไปแนวดิ่ง (ชื่อปุ่มต้องตรงกับสิ่งที่เกิดขึ้นจริง)
 * US-34: the button promises a riser at the end of the run, so place it here
 * instead of only switching tools and leaving the user with nothing.
 */
function finishThenRiser(dir) {
  const pts = state.draft?.points;
  const end = pts?.length >= 2 ? pts[pts.length - 1] : null;
  if (pts?.length >= 2) finishDraft();
  else { state.draft = null; drawOverlay(); }
  state.riserDir = dir === "↓" ? "↓" : "↑";
  state.riserMeters = clamp(Number($("quickVerticalPresetInput")?.value) || 3, 0.1, 999);
  saveRiserMemo(state.riserMeters);
  if (end) state.mouse = { x: end.x, y: end.y };
  else state.mouse = null;
  setTool("riser");
  // setTool hides the floating bar; the vertical panel is the follow-up UI.
  syncRiserUI();
  showToast(end
    ? `จบแนวราบ + วางแนวดิ่ง${state.riserDir === "↓" ? "ลง" : "ขึ้น"} — ตั้งระยะแนวดิ่ง แล้วกด บันทึกแนวดิ่ง`
    : `โหมดแนวดิ่ง${state.riserDir === "↓" ? "ลง" : "ขึ้น"} — แตะบนแบบเพื่อวางจุด`);
}

function runContextCommand(btn) {
  const kind = btn.dataset.ctx;
  if (btn.classList.contains("is-disabled")) return;
  closeContextMenu();
  switch (kind) {
    case "undoPoint":
      if (guideChainActive()) { removeLastGuideChainPoint(); break; }
      if (state.draft?.type !== "guide" && state.draft?.points?.length) state.draft.points.pop();
      if (state.draft && !state.draft.points.length) state.draft = null;
      state.wireArmed = null;
      drawOverlay();
      break;
    case "finishGuide":
      finishGuideChainDraft();
      break;
    case "finishH":
      if (guideChainActive()) finishGuideChainDraft(); else finishDraft();
      break;
    case "finishV":
      finishThenRiser("↑");
      break;
    case "cancel":
      state.draft = null;
      state.guideDrag = null;
      state.wireArmed = null;
      state.wireTargetPick = null;
      state.mouse = null;
      hideWireTargetQuickPickUI();
      syncGuideChainUI();
      setWireArmedUI(false);
      hideWireTouchBar();
      $("liveWireLengthBadge") && ($("liveWireLengthBadge").textContent = "0.0 m");
      drawOverlay();
      showToast("ยกเลิกเส้นแล้ว", "info");
      break;
    case "deleteItem":
      deleteSelected();
      break;
    case "tool":
      setTool(btn.dataset.tool || "select");
      drawOverlay();
      break;
  }
}

/* ------------------------------------------------------------------ *
 * 10. Canvas events
 * ------------------------------------------------------------------ */
function setTool(tool) {
  const prevTool = state.tool;
  const prevRackVert = prevTool === "rack" && state.rackMode === "vertical";
  // US-57: choosing the guide tool while its layer is hidden turns the layer
  // back on first (setLayers shows 'แสดงเส้นนำสายแล้ว').
  if (tool === "guide" && typeof layerOn === "function" && !layerOn("guide")) setLayers({ guide: true });
  state.tool = tool;
  state.draft = null;
  state.riserPlacedId = null;
  state.calib = null;
  state.aiZone = null;
  // US-57/58: leaving a tool drops any live guide/wire gesture and armed UI.
  state.guideDrag = null;
  state.wireTargetPick = null;
  syncGuideChainUI();
  clearWireTransientState();
  // US-34: the floating bar carries the live hint ("ระยะ 5m ดิ่งลง") and the
  // preset box. Once riser mode ends those values are stale, so the old hint
  // kept flying up from a direction the user had already left and the box kept
  // its last number. Reset both to the documented defaults (↑ / 3 m) so the
  // next riser starts clean.
  const nextRackVert = tool === "rack" && state.rackMode === "vertical";
  if ((prevTool === "riser" && tool !== "riser") || (prevRackVert && !nextRackVert)) resetRiserDefaults();
  // US-67: entering the riser tool always shows the last remembered distance
  // (0.1–999 m); leaving keeps it too instead of forcing 3.0 m again.
  if (tool === "riser" || nextRackVert) applyRiserMemo();
  document.querySelectorAll(".tool-btn").forEach(b => {
    const active = b.dataset.tool === tool;
    b.className = `tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 ${active ? "bg-amber-500 text-gray-950" : "text-gray-700 hover:bg-gray-200"}`;
  });
  document.querySelectorAll("[data-pen-tool]").forEach(b => {
    const active = b.dataset.penTool === tool;
    b.className = `px-2 py-1 rounded-lg font-semibold ${active ? "bg-amber-500 text-gray-950" : "bg-gray-100 text-gray-700"}`;
    b.setAttribute("aria-pressed", active ? "true" : "false");
  });
  $("panelCountSettings")?.classList.toggle("hidden", tool !== "count");
  $("panelHubSettings")?.classList.toggle("hidden", !(tool === "hub" || selectedItem()?.type === "hub"));
  if (typeof syncHubPanel === "function") syncHubPanel();
  $("panelWireSettings")?.classList.toggle("hidden", !(tool === "wire" || tool === "riser"));
  // US-34: the riser sub-panel follows the tool and reflects the live direction.
  if (typeof syncRiserUI === "function") syncRiserUI();
  $("panelRackSettings")?.classList.toggle("hidden", tool !== "rack");
  $("panelAnnotSettings")?.classList.toggle("hidden", !isAnnotTool(tool));
  // US-57: the tool-specific settings tray shows the flat-wire form only for
  // the tools that place wires/risers; guide has no spec form at all.
  document.body.classList.toggle("guide-tool-active", tool === "guide");
  // US-30: mirror the tool onto the phone dock and open the tray's tool
  // section the first time a drawing tool is chosen.
  if (typeof syncDockActive === "function") syncDockActive();
  if (typeof followToolInTray === "function") followToolInTray(tool);
  // US-34: the floating bar also carries #verticalRiserControls, so hiding it in
  // riser mode would hide the direction buttons and the length box with it.
  // That was why the panel could never be seen even after unhiding it.
  // The floating bar's title and the panel inside it must follow the current
  // tool: wire horizontal, wire riser (point), rack horizontal or rack
  // vertical (point). Before this the rack-vertical bar kept saying
  // "เดินสายแนวราบ" whenever there was no draft open.
  syncWireFloatingModeTitle();
  const showVerticalBar = tool === "riser" || (tool === "rack" && state.rackMode === "vertical");
  if (showVerticalBar) showWireTouchBar();
  else {
    hideWireTouchBar();
    const badge = $("liveWireLengthBadge");
    if (badge) badge.textContent = "0.00m";
  }
  // In riser / rack-vertical-point mode only the vertical step is meaningful:
  // the horizontal button row belongs to a run that does not exist yet.
  $("wireHorizontalControls")?.classList.toggle("hidden", showVerticalBar);
  state.annotDraft = null;
  state.annotDrag = null;
  syncAnnotToolButtons();
  // setTool clears the measurement mode above, so the aim aid has to be
  // re-evaluated or it would stay on after leaving the mode.
  syncCrosshair();
  drawOverlay();
}
function syncAnnotSettingsInputs() {
  const s = annotStyle();
  const set = (id, val) => { const el = $(id); if (el && val !== undefined) el.value = val; };
  const toolType = annotType();
  const isShapeTool = toolType === "rect" || toolType === "ellipse";
  $("inputAnnotOpacity")?.closest("label")?.classList.toggle("hidden", toolType !== "highlight");
  $("inputAnnotFillOpacity")?.closest("label")?.classList.toggle("hidden", !isShapeTool);
  set("inputAnnotColor", s.color);
  set("inputAnnotOpacity", Math.round((toolType === "highlight" ? (s.opacity ?? 0.35) : 1) * 100));
  set("inputAnnotFillOpacity", Math.round(effectiveAnnotFillOpacity(s) * 100));
  set("inputAnnotWidth", s.strokeWidth);
  set("inputAnnotFontSize", s.fontSize);
  set("selectAnnotFont", s.fontFamily);
  set("selectStampKind", s.stampKind);
  set("selectStampShape", s.stampShape);
  const chk = (id, on) => { const el = $(id); if (el) el.checked = !!on; };
  chk("inputArrowStart", s.arrowStart);
  chk("inputArrowEnd", s.arrowEnd);
  chk("inputPressure", s.pressure);
  chk("inputStampDate", s.stampDate);
}
// Push the selected annotation's values into the panel, so the panel always
// shows what is selected rather than what will be drawn next.
function syncAnnotPanelToSelection() {
  const sel = selectedAnnotation();
  const badge = $("annotSelectionBadge");
  const fields = $("annotSelectedFields");
  const styleFields = $("annotStyleFields");
  if (!sel) {
    if (badge) { badge.textContent = "ยังไม่ได้เลือก — ค่านี้ใช้กับชิ้นใหม่"; badge.className = "text-[10px] text-gray-500"; }
    if (fields) fields.classList.add("hidden");
    if (styleFields) styleFields.classList.remove("hidden");
    syncAnnotSettingsInputs();
    return;
  }
  if (badge) {
    const names = { text: "ข้อความ", line: "เส้น", arrow: "ลูกศร", curve: "เส้นโค้ง", rect: "สี่เหลี่ยม",
      ellipse: "วงกลม", freehand: "วาดมือ", highlight: "ไฮไลต์", underline: "ขีดเส้นใต้",
      strike: "ขีดฆ่า", stamp: "ตราประทับ" };
    badge.textContent = `กำลังแก้: ${names[sel.type] || sel.type}`;
    badge.className = "text-[10px] text-amber-300 font-semibold";
  }
  if (fields) fields.classList.remove("hidden");
  if (styleFields) styleFields.classList.add("hidden");
  const t = sel.type;
  const isText = t === "text" || t === "stamp";
  const isStroke = t === "line" || t === "arrow" || t === "curve";
  const isShape = t === "rect" || t === "ellipse";
  const show = (id, on) => { const el = $(id); if (el) el.closest("label")?.classList.toggle("hidden", !on); };
  show("inputAnnotFontSize", isText);
  show("selectAnnotFont", isText);
  show("inputAnnotWidth", !isText);
  show("selectAnnotDash", isStroke || isShape);
  show("inputAnnotFill", isShape);
  show("inputAnnotFillOpacity", isShape);
  show("inputAnnotOpacity", t === "highlight");
  const setVal = (id, v) => { const el = $(id); if (el && v !== undefined && v !== null) el.value = v; };
  const setChk = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
  setVal("inputAnnotColor", sel.color);
  setVal("inputAnnotOpacity", Math.round(effectiveAnnotOpacity(sel) * 100));
  setVal("inputAnnotWidth", sel.strokeWidth);
  setVal("inputAnnotFontSize", sel.fontSize);
  setVal("selectAnnotFont", sel.fontFamily);
  setVal("selectAnnotDash", sel.dash || "solid");
  setVal("inputAnnotFill", sel.fill || "#facc15");
  setVal("inputAnnotFillOpacity", Math.round(effectiveAnnotFillOpacity(sel) * 100));
  setVal("inputAnnotRotation", Math.round(annotRotation(sel)));
  setChk("inputAnnotBold", sel.bold);
  setChk("inputAnnotItalic", sel.italic);
  setChk("inputAnnotUnderlineText", sel.underlineText);
  setChk("inputArrowStart", sel.arrowStart);
  setChk("inputArrowEnd", sel.arrowEnd !== false);
  const rotLabel = $("annotRotValue");
  if (rotLabel) rotLabel.textContent = `${Math.round(annotRotation(sel))}°`;
  const rotField = $("inputAnnotRotation");
  if (rotField) rotField.closest("label")?.classList.toggle("hidden", !isAnnotRotatable(sel));
}
// Inline text editor (E2). A floating input sits exactly where the words are,
// so editing feels like editing the page rather than filling a form.
function openInlineEditor(a) {
  if (!a) return;
  closeInlineEditor(true);
  const ws = $("canvasWorkspace");
  if (!ws) return;
  pushUndo();
  const box = annotationBox(a);
  const p = toBase(box.x0, box.y0);
  const pad = 6;
  const size = Math.max(12, (a.fontSize || 14) * (state.zoom || 1));
  const input = document.createElement("textarea");
  input.value = a.type === "stamp" ? (a.stampDateText || "") : (a.text || "");
  input.className = "annot-inline-edit";
  input.style.cssText = `position:absolute;left:${p.x + pad}px;top:${p.y + pad}px;`
    + `width:${Math.max(120, Math.abs(box.x1 - box.x0) * state.baseW)}px;`
    + `height:${Math.max(28, Math.abs(box.y1 - box.y0) * state.baseH)}px;`
    + `font-size:${size}px;z-index:60;`;
  ws.appendChild(input);
  const commit = () => {
    const val = input.value;
    if (a.type === "stamp") a.stampDateText = val;
    else a.text = val;
    a.updatedAt = Date.now();
    state.annotInline = null;
    if (input.parentNode) input.parentNode.removeChild(input);
    afterChange();
    drawOverlay();
    renderAnnotList();
    syncAnnotPanelToSelection();
  };
  const cancel = () => {
    state.annotInline = null;
    if (input.parentNode) input.parentNode.removeChild(input);
    state.history.undo.pop();
    updateUndoButtons();
    drawOverlay();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
    else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
  });
  input.addEventListener("blur", () => { if (state.annotInline) commit(); });
  state.annotInline = { id: a.id, el: input };
  input.focus();
  input.select();
}
function closeInlineEditor(keepStep) {
  const cur = state.annotInline;
  state.annotInline = null;
  if (!cur) return;
  if (cur.el?.parentNode) cur.el.parentNode.removeChild(cur.el);
  if (keepStep) { state.history.undo.pop(); updateUndoButtons(); }
}
function syncAnnotToolButtons() {
  document.querySelectorAll("[data-annot-tool]").forEach(b => {
    const active = b.dataset.annotTool === state.tool;
    b.className = `px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 ${active ? "bg-amber-500 text-gray-950" : "text-gray-700 hover:bg-gray-200"}`;
  });
  const panel = $("panelAnnotSettings");
  if (panel) panel.classList.toggle("hidden", !isAnnotTool());
  // Show only the options that belong to the tool in hand, so the panel stays
  // short instead of becoming a wall of controls.
  const t = annotType();
  $("annotArrowOpts")?.classList.toggle("hidden", !(t === "arrow"));
  $("annotPenOpts")?.classList.toggle("hidden", !(t === "freehand" || t === "eraser"));
  $("annotMarkupOpts")?.classList.toggle("hidden", !MARKUP_TYPES.has(t));
  $("annotStampOpts")?.classList.toggle("hidden", !(t === "stamp"));
  syncAnnotPanelToSelection();
  syncAnnotListPanel();
}
// The per-page list of markup (US-12): click a row to select and jump to it.
function syncAnnotListPanel() {
  const hidden = $("annotListPanel")?.classList.contains("hidden");
  if (hidden) return;
  renderAnnotList();
}
function renderAnnotList() {
  const body = $("annotListBody");
  const count = $("annotListCount");
  if (!body) return;
  const list = annotationsForPage();
  if (count) count.textContent = `(${list.length})`;
  const labels = {
    text: ["type", "ข้อความ"], line: ["minus", "เส้น"], arrow: ["move-up-right", "ลูกศร"],
    curve: ["spline", "เส้นโค้ง"], rect: ["square", "สี่เหลี่ยม"], ellipse: ["circle", "วงกลม"],
    freehand: ["pencil", "วาดมือ"], highlight: ["highlighter", "ไฮไลต์"],
    underline: ["underline", "ขีดเส้นใต้"], strike: ["strikethrough", "ขีดฆ่า"],
    stamp: ["stamp", "ตราประทับ"]
  };
  if (!list.length) {
    body.innerHTML = `<div class="text-gray-500 py-2 text-center">ยังไม่มีหมายเหตุในหน้านี้</div>`;
    return;
  }
  body.innerHTML = list.map(a => {
    const [icon, name] = labels[a.type] || ["circle-help", a.type];
    const detail = a.type === "text" ? escapeHtml(String(a.text || "").slice(0, 24))
      : a.type === "stamp" ? escapeHtml(STAMP_KINDS[a.stampKind]?.label || "ตรา")
      : `${Math.round((a.w || 0) * 100)}×${Math.round((a.h || 0) * 100)}%`;
    const sel = a.id === state.selectedAnnotId;
    return `<div class="annot-row flex items-center gap-2 px-2 py-1 rounded cursor-pointer ${sel ? "bg-amber-500/20 text-amber-900" : "hover:bg-gray-200 text-gray-700"}" data-annot-row="${a.id}">
      <span class="w-2 h-2 rounded-full shrink-0" style="background:${escapeHtml(a.color || "#B91C1C")}"></span>
      <span class="font-semibold shrink-0">${name}</span>
      <span class="truncate text-gray-400 flex-1">${detail}</span>
      <button class="px-1 text-rose-300 hover:text-rose-200 shrink-0" data-annot-del="${a.id}" title="ลบ">×</button>
    </div>`;
  }).join("");
  if (window.lucide?.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
}
// Text needs a different flow from the drag tools: click, type, confirm.
async function placeTextAnnotation(norm) {
  const text = typeof window.prompt === "function"
    ? window.prompt("พิมพ์ข้อความที่ต้องการวางบนแบบแปลน", "")
    : "";
  if (!text || !text.trim()) return null;
  return addAnnotation(makeAnnotation("text", { x: norm.x, y: norm.y, text: text.trim() }));
}
// Start a drag for line/rect/ellipse. The undo step is pushed here, when the
// gesture begins, so a drag that is cancelled never leaves a dead step.
/* ------------------------------------------------------------------ *
 * Move / resize / rotate (E1 + E3)
 *
 * One gesture = one undo step. pushUndo() runs when the gesture starts so an
 * Esc in the middle never leaves a dead step in the stack, and pointerup only
 * commits the values it already applied.
 * ------------------------------------------------------------------ */
// Snapshot of the fields a transform can change, used to restore on Esc.
function annotTransformSnapshot(a) {
  return {
    x: a.x, y: a.y, w: a.w, h: a.h, rotation: annotRotation(a),
    p1: a.p1 ? { ...a.p1 } : undefined,
    p2: a.p2 ? { ...a.p2 } : undefined,
    c: a.c ? { ...a.c } : undefined,
    points: Array.isArray(a.points) ? a.points.map(p => ({ ...p })) : undefined,
    fontSize: a.fontSize
  };
}
function annotTransformRestore(a, snap) {
  for (const k of ["x", "y", "w", "h", "fontSize"]) {
    if (snap[k] !== undefined) a[k] = snap[k];
  }
  // rotation always lands on a number, so an undone turn reads back as 0
  a.rotation = Number(snap.rotation) || 0;
  if (snap.p1) a.p1 = { ...snap.p1 };
  if (snap.p2) a.p2 = { ...snap.p2 };
  if (snap.c) a.c = { ...snap.c };
  if (snap.points) a.points = snap.points.map(p => ({ ...p }));
}
function beginAnnotMove(a, norm, handle) {
  pushUndo();
  state.annotEdit = {
    kind: "move", handle: handle || null, id: a.id,
    start: { ...norm }, snap: annotTransformSnapshot(a), moved: false
  };
  state.selectedAnnotId = a.id;
}
function updateAnnotMove(norm) {
  const ed = state.annotEdit;
  if (!ed || ed.kind !== "move") return;
  const a = selectedAnnotation();
  if (!a) return;
  const dx = norm.x - ed.start.x, dy = norm.y - ed.start.y;
  if (Math.abs(dx) * state.baseW + Math.abs(dy) * state.baseH > 0.2) ed.moved = true;
  annotTransformRestore(a, ed.snap);
  if (isStrokeAnnotation(a)) {
    if (a.type === "freehand") {
      a.points = ed.snap.points.map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
    } else {
      a.p1 = { x: ed.snap.p1.x + dx, y: ed.snap.p1.y + dy };
      a.p2 = { x: ed.snap.p2.x + dx, y: ed.snap.p2.y + dy };
      if (a.c) a.c = { x: ed.snap.c.x + dx, y: ed.snap.c.y + dy };
    }
  } else {
    a.x = ed.snap.x + dx;
    a.y = ed.snap.y + dy;
  }
  a.updatedAt = Date.now();
  drawOverlay();
}
function beginAnnotResize(a, norm, handle) {
  pushUndo();
  state.annotEdit = {
    kind: "resize", handle: handle.id, id: a.id,
    start: { ...norm }, snap: annotTransformSnapshot(a), moved: false,
    center: annotationCenter(a)
  };
  state.selectedAnnotId = a.id;
}
function updateAnnotResize(norm) {
  const ed = state.annotEdit;
  if (!ed || ed.kind !== "resize") return;
  const a = selectedAnnotation();
  if (!a) return;
  ed.moved = true;
  annotTransformRestore(a, ed.snap);
  // Work in the annotation's own frame so a rotated box resizes along its own
  // edges instead of the screen axes.
  const local = annotRotation(a) && isAnnotRotatable(a) ? annotToLocal(a, norm) : norm;
  const minW = pxToNormX(8), minH = pxToNormY(8);
  if (a.type === "line" || a.type === "arrow") {
    // Line endpoints move independently, so either end can be re-aimed.
    if (ed.handle === "p1") a.p1 = { ...local };
    else a.p2 = { ...local };
    return;
  }
  if (a.type === "text") {
    // Text scales by font size, never by stretching the glyphs.
    const grew = Math.abs(local.x - ed.start.x) + Math.abs(local.y - ed.start.y);
    const dir = ed.handle.includes("w") || ed.handle.includes("n") ? -1 : 1;
    const next = clamp((ed.snap.fontSize || 14) * (1 + dir * grew * 6), 6, 96);
    a.fontSize = Math.round(next);
    return;
  }
  const s = ed.snap;
  let x0 = s.x, y0 = s.y, x1 = s.x + s.w, y1 = s.y + s.h;
  const h = ed.handle;
  if (h.includes("w")) x0 = local.x;
  if (h.includes("e")) x1 = local.x;
  if (h.includes("n")) y0 = local.y;
  if (h.includes("s")) y1 = local.y;
  // A minimum keeps a shape from collapsing to a line that can never be
  // grabbed again.
  const w = Math.max(Math.abs(x1 - x0), minW);
  const hh = Math.max(Math.abs(y1 - y0), minH);
  a.x = Math.min(x0, x1);
  a.y = Math.min(y0, y1);
  a.w = w;
  a.h = hh;
  a.updatedAt = Date.now();
  drawOverlay();
}
// Angle of a normalised point around a centre, measured in page pixels so a
// quarter turn on screen is always 90° whatever the page proportions.
function annotAngleAt(norm, center) {
  const W = Math.max(1, state.baseW || 1), H = Math.max(1, state.baseH || 1);
  return Math.atan2((norm.y - center.y) * H, (norm.x - center.x) * W);
}
function beginAnnotRotate(a, norm) {
  pushUndo();
  const c = annotationCenter(a);
  state.annotEdit = {
    kind: "rotate", id: a.id,
    center: c,
    startAngle: annotAngleAt(norm, c),
    snapRotation: annotRotation(a), moved: false
  };
  state.selectedAnnotId = a.id;
}
function updateAnnotRotate(norm, altKey) {
  const ed = state.annotEdit;
  if (!ed || ed.kind !== "rotate") return;
  const a = selectedAnnotation();
  if (!a) return;
  ed.moved = true;
  const ang = annotAngleAt(norm, ed.center);
  let deg = ed.snapRotation + ((ang - ed.startAngle) * 180) / Math.PI;
  // Shift snaps to 15° steps: the usual way to straighten a stamp by eye.
  if (altKey) deg = Math.round(deg / 15) * 15;
  deg = ((deg + 180) % 360 + 360) % 360 - 180;
  a.rotation = Math.round(deg * 10) / 10;
  a.updatedAt = Date.now();
  drawOverlay();
}
function nudgeAnnotation(a, dx, dy) {
  if (isStrokeAnnotation(a)) {
    if (a.type === "freehand") {
      a.points = (a.points || []).map(p => ({ ...p, x: p.x + dx, y: p.y + dy }));
    } else {
      a.p1 = { x: a.p1.x + dx, y: a.p1.y + dy };
      a.p2 = { x: a.p2.x + dx, y: a.p2.y + dy };
      if (a.c) a.c = { x: a.c.x + dx, y: a.c.y + dy };
    }
  } else {
    a.x += dx;
    a.y += dy;
  }
  a.updatedAt = Date.now();
  return a;
}
function endAnnotEdit(cancelled) {
  const ed = state.annotEdit;
  state.annotEdit = null;
  if (!ed) return false;
  const a = selectedAnnotation();
  if (cancelled) {
    if (a) annotTransformRestore(a, ed.snap);
    // drop the undo step we pushed at the start of the gesture
    state.history.undo.pop();
    updateUndoButtons();
    drawOverlay();
    return true;
  }
  if (!ed.moved) {
    // A click that never moved: keep the selection but leave no undo step.
    state.history.undo.pop();
    updateUndoButtons();
    return false;
  }
  if (a) a.updatedAt = Date.now();
  afterChange();
  drawOverlay();
  return true;
}
function beginAnnotDrag(norm, pressure) {
  const type = annotType();
  if (!type || type === "eraser") return;
  state.annotDrag = { type, start: norm, force: Number(pressure) || 1, pressure: annotStyle().pressure };
  if (type === "freehand") {
    state.annotDraft = makeAnnotation("freehand", {
      points: [{ x: norm.x, y: norm.y, w: annotStyle().pressure ? (Number(pressure) || 1) : 1 }],
      // Without the pen-pressure option every point carries the same weight,
      // which also lets the renderer take the fast single-stroke path.
      pressure: annotStyle().pressure
    });
  } else if (type === "stamp") {
    // the stamp is placed by dragging its plate, like any other box
    state.annotDraft = makeAnnotation("stamp", {
      x: norm.x, y: norm.y, w: 0, h: 0,
      stampKind: annotStyle().stampKind,
      stampShape: annotStyle().stampShape,
      stampDate: annotStyle().stampDate,
      stampDateText: stampDateText(),
      color: STAMP_KINDS[annotStyle().stampKind]?.color
    });
  } else if (type === "line" || type === "arrow" || type === "curve") {
    state.annotDraft = makeAnnotation(type, {
      p1: norm, p2: norm, c: { ...norm },
      arrowStart: annotStyle().arrowStart,
      arrowEnd: annotStyle().arrowEnd
    });
  } else {
    state.annotDraft = makeAnnotation(type, { x: norm.x, y: norm.y, w: 0, h: 0 });
  }
  drawOverlay();
}
function updateAnnotDrag(norm, pressure) {
  const d = state.annotDrag;
  if (!d || !state.annotDraft) return;
  const draft = state.annotDraft;
  if (d.type === "freehand") {
    const pts = draft.points || (draft.points = []);
    const last = pts[pts.length - 1];
    // Skip points less than half a screen pixel apart: a 120 Hz stylus makes
    // far more samples than the sheet can show.
    const minStep = 0.5 / Math.max(1, state.zoom || 1) / Math.max(1, state.baseW || 1);
    if (last && Math.hypot(last.x - norm.x, last.y - norm.y) < minStep) return;
    pts.push({ x: norm.x, y: norm.y, w: draft.pressure ? (Number(pressure) || 1) : 1 });
  } else if (d.type === "line" || d.type === "arrow") {
    draft.p2 = norm;
  } else if (d.type === "curve") {
    draft.p2 = norm;
    // Bow the curve out of the straight line by a quarter of its length, on a
    // fixed side: predictable, and one drag is all it takes.
    const dx = norm.x - d.start.x, dy = norm.y - d.start.y;
    draft.c = { x: (d.start.x + norm.x) / 2 - dy * 0.25, y: (d.start.y + norm.y) / 2 + dx * 0.25 };
  } else {
    draft.x = Math.min(d.start.x, norm.x);
    draft.y = Math.min(d.start.y, norm.y);
    draft.w = Math.abs(norm.x - d.start.x);
    draft.h = Math.abs(norm.y - d.start.y);
  }
  drawOverlay();
}
function endAnnotDrag(norm) {
  const d = state.annotDrag;
  const draft = state.annotDraft;
  state.annotDrag = null;
  state.annotDraft = null;
  if (!d || !draft) return;
  if (norm) {
    if (d.type === "line" || d.type === "arrow" || d.type === "curve") {
      if (d.type === "curve") {
        const dx = norm.x - d.start.x, dy = norm.y - d.start.y;
        draft.p2 = norm;
        draft.c = { x: (d.start.x + norm.x) / 2 - dy * 0.25, y: (d.start.y + norm.y) / 2 + dx * 0.25 };
      } else {
        draft.p2 = norm;
      }
    } else if (d.type === "freehand") {
      draft.points = draft.points || [];
      draft.points.push({ x: norm.x, y: norm.y, w: draft.pressure ? (Number(d.force) || 1) : 1 });
    } else {
      draft.x = Math.min(d.start.x, norm.x);
      draft.y = Math.min(d.start.y, norm.y);
      draft.w = Math.abs(norm.x - d.start.x);
      draft.h = Math.abs(norm.y - d.start.y);
    }
  }
  // A click with no drag makes a dot at best: ignore it instead of leaving a
  // zero-size shape that can never be clicked again.
  const minPx = 4;
  const tooSmall =
    d.type === "freehand" ? (draft.points || []).length < 2 || freehandLengthPx(draft.points) < minPx :
    d.type === "line" || d.type === "arrow" || d.type === "curve"
      ? Math.hypot((draft.p2.x - draft.p1.x) * state.baseW, (draft.p2.y - draft.p1.y) * state.baseH) < minPx
      : (draft.w * state.baseW < minPx && draft.h * state.baseH < minPx);
  if (tooSmall) { drawOverlay(); return; }
  const final = { ...draft, id: uid("ann") };
  if (d.type === "freehand") {
    // Store the compressed path, not every sample the stylus produced.
    final.points = simplifyPath(draft.points || []);
  }
  if (d.type === "stamp") {
    // A stamp is a label, not a drawing: keep it above a readable minimum even
    // if the user only tapped the sheet.
    const minW = 120 / Math.max(1, state.baseW || 1) / Math.max(1, state.zoom || 1);
    if (final.w < minW) { final.w = minW; final.h = minW * 0.55; }
  }
  addAnnotation(final);
}
function freehandLengthPx(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot((points[i].x - points[i - 1].x) * state.baseW,
                        (points[i].y - points[i - 1].y) * state.baseH);
  }
  return total;
}
// Eraser: remove whole strokes whose path passes near the pointer. Deleting a
// stroke (not a pixel) keeps undo honest and keeps one eraser swipe cheap.
function eraseAnnotationAt(norm) {
  const tol = annotToleranceNorm() * 3;
  const list = annotationsForPage().slice().reverse();
  for (const a of list) {
    let hit = false;
    if (a.type === "freehand") {
      const pts = a.points || [];
      hit = pts.some(p => Math.hypot(p.x - norm.x, p.y - norm.y) <= tol);
    } else if (isStrokeAnnotation(a)) {
      hit = annotationHit(a, norm);
    }
    if (!hit) continue;
    // Only strokes are erasable; boxes, text and stamps use Delete.
    if (!(a.type === "freehand" || a.type === "line" || a.type === "arrow" || a.type === "curve")) continue;
    return removeAnnotation(a.id);
  }
  return false;
}
/** ตัดสินใจตอนปลายปากกาปล่อย: ของเครื่องมือปัจจุบัน */
function handlePenTap(pt, e) {
  if (!state.baseW) return;
  const snapped = snapPoint(pt, e);
  if (state.ai.mode === "count-region" || state.ai.mode === "wire-region" || state.ai.mode === "legend-region") return;
  if (state.tool === "count") {
    placeCount(snapped);
    rememberPenUndo(state.selectedId);
    return;
  }
  if (isRackVerticalMode()) {
    // Rack vertical mode places a point (like a wire riser), never a line.
    beginRiserPlace(snapped, e, true);
    if (state.riserDrag && !state.riserDrag.moved) state.riserDrag = null;
    return;
  }
  if (state.tool === "wire" || state.tool === "rack") {
    // US-68: with an open wire draft, a pen tap anywhere on a visible guide
    // (including any waypoint marker) enters at the projection and completes
    // toward the guide's stored destination — it never retargets.
    if (state.tool === "wire" && state.draft && state.draft.type === "wire" &&
        Array.isArray(state.draft.points) && state.draft.points.length >= 1 && insidePage(pt)) {
      const prevPt = state.draft.points[state.draft.points.length - 1];
      const res = resolveWireAt(pt, prevPt, e);
      if (res.armed) { completeGuideWire(res.armed, state.draft.points.slice()); return; }
    }
    // US-40: a pen tap NEVER ends the run, however close it lands to the first
    // point or to a neighbouring vertex. Dense parallel runs and tight corners
    // used to trip the old CLOSE_TOL=12 rule and the line closed itself. Ending
    // is now only an explicit order: Enter, the finish button on the floating
    // bar, the right-click "จบเส้น" command, or a double-click.
    addDraftPoint(snapped, e);
    return;
  }
  if (state.tool === "guide") {
    // US-63: pen taps place chain points at the tapped position, in order.
    if (!insidePage(pt)) return;
    if (state.draft && state.draft.type === "guide" && !guideChainActive()) return;
    if (guideChainActive()) { appendGuideChainPoint(pt, e); return; }
    startGuideChainAt(pt);
    return;
  }
  if (state.tool === "hub") {
    // US-51: a tap pins one hub. If a hub already sits there, reuse it instead
    // of stacking a second pin on the same spot.
    const existing = hubHitTest(pt);
    if (existing) { selectItem(existing.id); showToast("จุดฮับนี้มีอยู่แล้ว", "info"); return; }
    const hub = placeHub(normPointFromEvent(pt));
    selectItem(hub.id);
    if (e && e.pointerType === "pen") rememberPenUndo(hub.id);
    showToast(`ปักฮับ ${formatMeters(hubMetersOf(hub))}m ${hub.dir} — ลากสายมาปล่อยใกล้จุดนี้`, "success");
    drawOverlay();
    return;
  }
  if (state.tool === "riser") {
    beginRiserPlace(snapped, e);
    // A pen tap only places the point. beginRiserPlace armed a drag record for
    // the mouse; with no pointerId it could never be closed, so drop it here.
    if (state.riserDrag && !state.riserDrag.moved) state.riserDrag = null;
    return;
  }
  if (isAnnotTool()) {
    // A pen tap is a click, so text is placed right away and the shape tools
    // fall back to a small default size instead of a drag nobody performed.
    if (annotType() === "text") { placeTextAnnotation(normPointFromEvent(pt)); return; }
    if (annotType() === "eraser") { const n = normPointFromEvent(pt); if (n) eraseAnnotationAt(n); return; }
    if (annotType() === "stamp") {
      // a tap drops a stamp at a readable default size instead of nothing
      const n = normPointFromEvent(pt);
      if (!n) return;
      const s = annotStyle();
      const w = 120 / Math.max(1, state.baseW || 1) / Math.max(1, state.zoom || 1);
      addAnnotation(makeAnnotation("stamp", {
        x: n.x, y: n.y, w, h: w * 0.55,
        stampKind: s.stampKind, stampShape: s.stampShape,
        stampDate: s.stampDate, stampDateText: stampDateText(),
        color: STAMP_KINDS[s.stampKind]?.color
      }));
    }
    return;
  }
  if (state.tool === "select") {
    const hit = hitTest(snapped);
    if (hit) { selectItem(hit.item.id); }
    else {
      state.selectedId = null;
      updateInspector();
      refreshPageItemsList();
      drawOverlay();
    }
  }
}
/** กัน error บนอุปกรณ์ที่ pointer ไม่ active (palm ถูกทิ้งไปแล้ว ฯลฯ) */
function safeCapture(target, pointerId) {
  try { target.setPointerCapture?.(pointerId); } catch (err) { /* ไม่ต้องทำอะไร */ }
}
function bindCanvas() {
  const canvas = $("overlayRenderCanvas");
  const ws = $("canvasWorkspace");
  if (!canvas || !ws) return;
  canvas.style.pointerEvents = "auto";
  canvas.style.touchAction = "none";

  // ให้กล่องเครื่องมือ/แถบลอยไม่โดน canvas แย่งการแตะ
  ["wireTouchFloatingBar", "guideChainFloatingBar", "penModeHud"].forEach(id => {
    const el = $(id);
    if (el) el.style.pointerEvents = "auto";
  });

  // Bound on the workspace, not the canvas: the sheet does not fill the whole
  // workspace, and a right-click in the grey margin has to open the menu too.
  ws.addEventListener("contextmenu", e => {
    e.preventDefault();
    // A long-press that opened this menu is not a tap: drop any held first
    // finger so lifting it later cannot place a point.
    state.pendingTouch = null;
    // Right-click does not always follow a pointermove, so park the plus on the
    // click position before the menu opens; otherwise the crosshair and the
    // menu appear at two different places.
    if (crosshairWanted()) {
      setCrosshairVisible(true);
      moveCrosshair(e.clientX, e.clientY, crosshairSnapNear(eventPoint(e)));
    }
    // Right-click used to throw a half-drawn run away on the spot. It now opens
    // a menu instead: losing a twenty-point wire to a misclick cost more than
    // one extra click costs.
    openContextMenu(e.clientX, e.clientY);
  });
  const onPointerDown = async (e, replay = false) => {
    if (!state.baseW) return;

    // ---- ติดตามปากกา: ใช้แยกฝ่ามือ/นิ้ว ----
    if (isPenPointer(e)) {
      state.penContact = true;
      state.penContactAt = Date.now();
      notePenSeen();
    }
    // ฝ่ามือ/นิ้วแตะจอทันทีหลังปากกา → ทิ้ง (กันจุดหลอก)
    // ยกเว้น: มีนิ้วอื่นค้างอยู่แล้ว = กำลังจะซูม 2 นิ้ว ให้ผ่านไปซูมได้
    // โหมดล็อกปากกาเคยปล่อยผ่านไปЧтобыให้ซูมด้วย 2 นิ้วได้ แล้วไปลบทีหลังตอน pointerup
    // แต่ pointerdown ไปวาง marker/riser/draft ไปแล้วก่อนถึงจุดนั้น — การย้อนลบทีหลัง
    // ทำไม่ได้ครบ (eraser ไปลบของจริงไปแล้ว) ฝ่ามือจึงต้องถูกกันที่ pointerdown เลย
    // และยอมทิ้งการซูมด้วย 2 นิ้วในโหมดนี้ (โหมดล็อกปากกาตั้งใจให้ปากกาเป็นตัวหลัก)
    const palmInPen = isPalmTouchAtDown(e);
    if (state.blockedPointers.has(e.pointerId)) { e.preventDefault(); return; }
    e.preventDefault();
    const prevPointerType = state.lastPointerType;
    state.lastPointerType = e.pointerType || "mouse";
    // In auto mode the first stylus touch switches the HUD on; the next mouse
    // press switches it off again. Without this the HUD stayed hidden unless
    // the user pressed the mode button or the P shortcut.
    if (prevPointerType !== state.lastPointerType) renderPenHud();
    safeCapture(canvas, e.pointerId);
    const pt = eventPoint(e);
    // A palm still joins the pointer list (flagged as blocked) so it leaves
    // with its own pointerup, but it never reaches a tool and never becomes
    // half of a pinch.
    if (palmInPen) state.blockedPointers.add(e.pointerId);
    if (state.calib) { handleCalibrationClick(pt); return; }
    // A pinch only ever starts between two fingers. A pen on the glass plus a
    // finger is never a pinch (the finger is a palm), so a resting palm cannot
    // clear an open draft or zoom the sheet in the middle of a pen stroke.
    const otherPts = [...state.pointers.values()];
    const firstOther = otherPts.length === 1 ? otherPts[0] : null;
    if (firstOther && isTouchPointer(e) && firstOther.type === "touch") {
      state.pinch = { d: Math.hypot(e.clientX - firstOther.x, e.clientY - firstOther.y), zoom: state.zoom };
    } else {
      state.pinch = null;
    }
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType || "mouse" });
    if (palmInPen) return;
    if (state.pointers.size === 2 && state.pinch) {
      // Real two-finger pinch: the held first finger never reached a tool, so
      // only the pan candidate is dropped. An open click-chain draft (wire or
      // rack points already placed with the pen) must survive a pinch-zoom.
      state.pendingTouch = null;
      state.drag = null;
      state.touchPan = null;
      state.pinchMoved = false;
      state.pointers.forEach(p => { p.pinched = true; });
      return;
    }
    // Pen grab-to-stretch: with a riser selected, a nib press on its dot
    // stretches the length (what the mouse gets by pressing and dragging).
    // A pen drag anywhere else still pans the sheet; the barrel button too.
    const rackPointTool = isRackVerticalMode();
    if ((state.tool === "riser" || rackPointTool) && isPenPointer(e) && !penSecondaryButton(e) && state.selectedId) {
      const selR = state.project.items.find(it => it.id === state.selectedId);
      if (selR && selR.type === "riser" && Boolean(selR.rack) === rackPointTool && (selR.page ?? 1) === pageNumber() && selR.pdfId === state.project.activePdfId) {
        const grabDist = Math.hypot((selR.x - pt.x) * state.baseW * state.zoom, (selR.y - pt.y) * state.baseH * state.zoom);
        if (grabDist <= 22) {
          state.riserDrag = { pointerId: e.pointerId, itemId: selR.id, startY: e.clientY, baseMeters: selR.meters, moved: false, grab: true };
          return;
        }
      }
    }
    // ---- โหมดปากกา: ลากปากกา 1 จุด = เลื่อนภาพ ----
    //   ใช้ "แตะ=วางจุด, ลาก=เลื่อนภาพ": จุดจะถูกวางจริงตอน pointerup
    //   ถ้าปลายปากกาไม่ขยับเกิน Pen.PAN_THRESHOLD พิกเซล
    // Remember at press time: on pointerup `buttons` is 0, so the barrel bit is
    // gone and penSecondaryButton() would report a normal nib release.
    state.penNavOnlyPointer = panGestureActive(e) && penSecondaryButton(e) ? e.pointerId : null;
    if (state.penNavOnlyPointer !== null) notePenNavOnly();
    if (panGestureActive(e)) {
      state.drag = null;
      // A side-button zoom can start in the middle of a stroke: drop the
      // unfinished annotation so zooming never leaves a stray line behind.
      if (state.annotDrag || state.annotDraft) {
        state.annotDrag = null;
        state.annotDraft = null;
        drawOverlay();
      }
      state.touchPan = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        panX: state.panX,
        panY: state.panY,
        pt,
        event: { pointerType: e.pointerType, shiftKey: e.shiftKey },
        secondary: penSecondaryButton(e),
        moved: false
      };
      canvas.style.cursor = "crosshair";
      return;
    }
    // Touch is navigation only: one intended finger pans even inside an
    // annotation tool, where a pen or mouse press draws instead. Without this
    // the finger fell through to the annot branch and drew a stray shape.
    if (isTouchPointer(e) && state.inputMode === "pen") {
      state.drag = null;
      state.touchPan = {
        pointerId: e.pointerId,
        startX: e.clientX, startY: e.clientY,
        panX: state.panX, panY: state.panY,
        pt, event: { pointerType: e.pointerType, shiftKey: e.shiftKey },
        secondary: false, moved: false, touch: true
      };
      canvas.style.cursor = "crosshair";
      return;
    }
    // Auto / mouse mode: a finger is a normal pointer (tap places, drag draws),
    // but the tool must not fire on the first finger of a pinch. Hold the
    // press until the finger lifts (a tap) or passes the pan slop (a drag);
    // a second finger arriving first cancels it and becomes the pinch.
    if (!replay && isTouchPointer(e) && state.inputMode !== "pen" && state.pointers.size === 1) {
      state.pendingTouch = { event: e, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
      return;
    }
    if (state.ai.mode === "count-region" || state.ai.mode === "wire-region" || state.ai.mode === "legend-region") {
      state.aiZone = { x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      drawOverlay();
      return;
    }
    const snapped = snapPoint(pt, e);
    if (state.tool === "guide") {
      // US-57: one press-drag from A to B, like a highlighter stroke.
      // US-63: a click/tap without drag starts a multi-point chain instead.
      if (!insidePage(pt)) return;
      const rawGuide = { x: clamp(pt.x, 0, 1), y: clamp(pt.y, 0, 1) };
      if (guideChainActive()) { appendGuideChainPoint(rawGuide, e); return; }
      beginGuideDraft(rawGuide, e);
      return;
    }
    if (state.tool === "select") {
      const hit = hitTest(pt);
      const normSel = normPointFromEvent(pt);
      // Hit order: rotate handle, then corner handle, then the topmost
      // annotation, then a marker. Handles come first or they would sit under
      // their own shape and never be grabbable.
      // Handle geometry is in page pixels; convert the click the same way the
      // renderer does, through zoom rather than through the canvas' CSS size.
      const pagePx = screenToPagePx(e.clientX, e.clientY);
      const hdl = handleAtScreenPoint(pagePx.x, pagePx.y);
      if (hdl && normSel) {
        const sel = selectedAnnotation();
        if (sel) {
          if (hdl.kind === "rotate") beginAnnotRotate(sel, normSel);
          else if (hdl.kind === "endpoint") beginAnnotResize(sel, normSel, hdl);
          else beginAnnotResize(sel, normSel, hdl);
          if (state.annotEdit) {
            safeCapture(canvas, e.pointerId);
            canvas.style.cursor = hdl.kind === "rotate" ? "grabbing" : "nwse-resize";
          }
          drawOverlay();
          return;
        }
      }
      const annHit = normSel ? findAnnotationAt(normSel) : null;
      if (annHit) {
        state.selectedId = null;
        updateInspector();
        // Select, then start a move in the same press: one gesture to drag.
        beginAnnotMove(annHit, normSel, null);
        syncAnnotPanelToSelection();
        renderAnnotList();
        safeCapture(canvas, e.pointerId);
        canvas.style.cursor = "move";
        drawOverlay();
        return;
      }
      state.selectedAnnotId = null;
      state.annotEdit = null;
      if (hit) {
        selectItem(hit.item.id);
        startDrag(hit, pt);
      } else {
        state.selectedId = null;
        updateInspector();
        refreshPageItemsList();
        safeCapture(canvas, e.pointerId);
        state.drag = { pan: true, startX: e.clientX, startY: e.clientY, panX: state.panX, panY: state.panY };
      }
      return;
    }
    if (state.tool === "count") {
      placeCount(snapped);
      rememberPenUndo(state.selectedId);
      return;
    }
    if (isRackVerticalMode()) {
      // Rack 垂直 = point placement, mirroring the wire riser tool.
      beginRiserPlace(snapped, e, true);
      return;
    }
    if (state.tool === "wire" || state.tool === "rack") {
      // US-58 + US-66 + US-68: while a wire run is already open, a press on a
      // visible guide — line zone or any waypoint marker — enters the guide at
      // the projection and completes the run toward the stored destination at
      // once. Marker hits no longer retarget the draft; changing the target
      // stays on prev/next, Tab/Shift+Tab and the inspector.
      if (state.tool === "wire" && state.draft && state.draft.type === "wire" &&
          Array.isArray(state.draft.points) && state.draft.points.length >= 1 && insidePage(pt)) {
        const prevPt = state.draft.points[state.draft.points.length - 1];
        const res = resolveWireAt(pt, prevPt, e);
        if (res.armed) {
          completeGuideWire(res.armed, state.draft.points.slice());
          canvas.style.cursor = "";
          return;
        }
      }
      // US-40: same rule on the mouse path, so the two input methods cannot
      // disagree about when a run ends. US-66: addDraftPoint uses the same
      // resolver as the live preview (Hub -> magnet -> Ortho -> cursor).
      const appended = addDraftPoint(pt, e);
      // US-58 + US-66: every press on wire/rack may become a drag stroke.
      // Until the pointer travels 8 CSS px it is still an ordinary click, so
      // the click-click flow is untouched; after that the last point follows
      // the pointer/resolver and releasing commits the run (auto-complete if
      // a wire is armed on a guide).
      if ((state.tool === "wire" || state.tool === "rack") && appended >= 0 && state.draft &&
          (state.draft.type === "wire" || state.draft.type === "rack")) {
        state.wireArmed = null;
        state.wireDrag = {
          pointerId: e.pointerId,
          downX: e.clientX,
          downY: e.clientY,
          moved: false,
          pendingAppend: state.draft.points.length === 1,
          shiftKey: !!e.shiftKey
        };
      }
      return;
    }
    if (state.tool === "hub") {
    // US-51: a tap pins one hub. If a hub already sits there, reuse it instead
    // of stacking a second pin on the same spot.
    const existing = hubHitTest(pt);
    if (existing) { selectItem(existing.id); showToast("จุดฮับนี้มีอยู่แล้ว", "info"); return; }
    const hub = placeHub(normPointFromEvent(pt));
    selectItem(hub.id);
    if (e && e.pointerType === "pen") rememberPenUndo(hub.id);
    showToast(`ปักฮับ ${formatMeters(hubMetersOf(hub))}m ${hub.dir} — ลากสายมาปล่อยใกล้จุดนี้`, "success");
    drawOverlay();
    return;
  }
  if (state.tool === "riser") { beginRiserPlace(snapped, e); return; }
    if (isAnnotTool()) {
      const norm = normPointFromEvent(pt);
      if (!norm) return;
      if (annotType() === "text") { placeTextAnnotation(norm); return; }
      if (annotType() === "eraser") {
        // the eraser works on press as well as on drag, so a tap erases; keep a
        // drag marker so pointermove keeps erasing along the swipe
        eraseAnnotationAt(norm);
        state.annotDrag = { type: "eraser", start: norm };
        return;
      }
      beginAnnotDrag(norm, e.pressure);
      return;
    }
  };
  canvas.addEventListener("pointerdown", (e) => { onPointerDown(e, false); });
  canvas.addEventListener("pointermove", (e) => {
    // A side-button zoom is still a pen on the glass, but it is navigation, not
    // writing: it must not keep the palm window open (that refused the intended
    // one-finger pan for 700 ms after every zoom).
    const penNavOnly = state.penNavOnlyPointer === e.pointerId && penSecondaryButton(e);
    if (isPenPointer(e) && !penNavOnly) { state.penContact = true; state.penContactAt = Date.now(); notePenSeen(); }
    if (state.pointers.has(e.pointerId)) {
      const prevPtr = state.pointers.get(e.pointerId);
      state.pointers.set(e.pointerId, { ...prevPtr, x: e.clientX, y: e.clientY });
    }
    // First finger held in auto/mouse mode: it stays a tap until it travels
    // past the pan slop. Then replay the original press at the contact point
    // so the tool starts exactly where the finger landed, and let this move
    // continue as the normal drag.
    if (state.pendingTouch && state.pendingTouch.pointerId === e.pointerId) {
      const pd = state.pendingTouch;
      if (Math.hypot(e.clientX - pd.startX, e.clientY - pd.startY) < Pen.PAN_THRESHOLD) return;
      state.pendingTouch = null;
      onPointerDown(pd.event, true);
    }
    if (state.pointers.size === 2 && state.pinch) {
      const pts = [...state.pointers.values()];
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2;
      const rect = ws.getBoundingClientRect();
      const next = clamp(state.zoom * (d / (state.pinch.d || d)), 0.03, 8);
      const ratio = next / state.zoom;
      state.panX = (cx - rect.left) - ((cx - rect.left) - state.panX) * ratio;
      state.panY = (cy - rect.top) - ((cy - rect.top) - state.panY) * ratio;
      state.zoom = next;
      state.pinch.d = d;
      state.pinchMoved = true;
      state.pointers.forEach(p => { p.pinched = true; });
      applyTransform();
      rememberCurrentZoomPreset();
      return;
    }
    // A refused palm (or the first finger held for a possible pinch) never
    // drives the pick ring, drafts or drags.
    if (state.blockedPointers.has(e.pointerId)) return;
    if (!state.baseW) return;
    const raw = eventPoint(e);
    const pt = snapPoint(raw, e);
    state.mouse = pt;
    // US-66: keep the raw pointer + tiny input snapshot for the shared
    // guide/hub/magnet/Ortho resolver used by previews and commits.
    state.mouseRaw = raw;
    state.mouseMeta = { pointerType: e.pointerType || "mouse", shiftKey: !!e.shiftKey };
    // US-63: an open click chain uses the raw pointer (no automatic horizontal
    // snap); Shift still locks the rubber-band leg to 0°/90° inside the helper.
    if (guideChainActive()) {
      state.mouse = raw;
      state.draft.shiftKey = !!e.shiftKey;
      drawOverlay();
      return;
    }
    // US-57: the guide highlighter stroke follows the raw pointer (snapping
    // near-horizontal to 0° and Shift to 0°/90° inside updateGuideDraft).
    if (state.draft && state.draft.type === "guide" && state.guideDrag && state.guideDrag.pointerId === e.pointerId) {
      updateGuideDraft(raw, e);
      drawOverlay();
      return;
    }
    // An edit gesture (move / resize / rotate) owns the pointer until release.
    if (state.annotEdit) {
      const norm = normPointFromEvent(raw);
      if (norm) {
        if (state.annotEdit.kind === "move") updateAnnotMove(norm);
        else if (state.annotEdit.kind === "resize") updateAnnotResize(norm);
        else if (state.annotEdit.kind === "rotate") updateAnnotRotate(norm, e.shiftKey);
      }
      return;
    }
    // A shape drag in progress owns the pointer until it is released.
    if (state.annotDrag) {
      const norm = normPointFromEvent(raw);
      if (norm) {
        if (state.annotDrag.type === "eraser") eraseAnnotationAt(norm);
        else updateAnnotDrag(norm, e.pressure);
      }
      return;
    }
    if (state.touchPan && state.touchPan.pointerId === e.pointerId) {
      const tp = state.touchPan;
      const dx = e.clientX - tp.startX;
      const dy = e.clientY - tp.startY;
      if (!tp.moved && Math.hypot(dx, dy) < Pen.PAN_THRESHOLD) return;
      // The pen barrel/side button is a zoom gesture only. It used to run
      // through this pan branch at the same time as the zoom branch, so the
      // sheet zoomed and slid sideways together. Let the zoom handler own it.
      if (tp.secondary && state.penZoomDrag) { tp.moved = true; return; }
      tp.moved = true;
      state.panX = tp.panX + dx;
      state.panY = tp.panY + dy;
      applyTransform();
      return;
    }
    if (state.drag?.pan) {
      state.panX = state.drag.panX + (e.clientX - state.drag.startX);
      state.panY = state.drag.panY + (e.clientY - state.drag.startY);
      applyTransform();
      return;
    }
    // US-34: a vertical drag after placing a riser stretches its length.
    if (state.riserDrag && state.riserDrag.pointerId === e.pointerId) {
      if (updateRiserDrag(e)) return;
    }
    // US-58 + US-66: a drag stroke in wire/rack owns the pointer while it
    // moves. The raw pointer goes through the same shared resolver as the
    // click preview, so Hub/magnet/Ortho/guide all agree at release.
    if (state.wireDrag && state.wireDrag.pointerId === e.pointerId && state.draft &&
        (state.draft.type === "wire" || state.draft.type === "rack")) {
      // 8 CSS px, the same slop as a one-finger pan: a jittery click/tap stays
      // a click-click point, while a deliberate drag becomes a stroke at once.
      const wdist = Math.hypot(e.clientX - state.wireDrag.downX, e.clientY - state.wireDrag.downY);
      if (!state.wireDrag.moved && wdist >= Pen.PAN_THRESHOLD) state.wireDrag.moved = true;
      if (state.wireDrag.moved) {
        state.wireDrag.shiftKey = !!e.shiftKey;
        moveWireDrag(state.wireDrag, state.draft, raw, e);
        drawOverlay();
        return;
      }
    }
    if (state.drag) { state.drag.shiftKey = !!e.shiftKey; updateDrag(pt); }
    else if (state.draft) { drawOverlay(); }

    else if (penModeActive() && (isPenPointer(e) || e.pointerType === "mouse")) drawOverlay();
    if (state.aiZone) {
      state.aiZone.x2 = pt.x;
      state.aiZone.y2 = pt.y;
      drawOverlay();
    }
  });

  // Crosshair follows the mouse only. A finger or a pen has its own feedback
  // (the pen has the pick ring), so a full-screen crosshair there just adds noise.
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    if (!crosshairWanted()) { setCrosshairVisible(false); return; }
    const inside = !!$("canvasWorkspace")?.contains(e.target) || state.ctxMenuOpen;
    if (!inside) { setCrosshairVisible(false); return; }
    setCrosshairVisible(true);
    moveCrosshair(e.clientX, e.clientY, crosshairSnapNear(eventPoint(e)));
  }, { passive: true });

  const hideCrosshair = () => { if (!state.ctxMenuOpen) setCrosshairVisible(false); };
  document.addEventListener("pointerleave", hideCrosshair, { passive: true });
  // Right-click moves nothing, so repaint the crosshair at the menu's origin.
  // Without this the plus stays at the previous mouse position while the menu
  // opens somewhere else.
  $("canvasContextMenu")?.addEventListener("contextmenu", (ev) => ev.preventDefault());
  window.addEventListener("blur", () => { setCrosshairVisible(false); closeContextMenu(); });
  $("canvasContextMenu")?.querySelectorAll("[data-ctx]").forEach(btn => {
    btn.addEventListener("click", () => runContextCommand(btn));
  });
  const endPointer = (e, replay = false) => {
    // First finger held in auto/mouse mode lifted without ever becoming a
    // drag: it is a real tap. Replay the press for the tool, then finish it
    // with this same pointerup so the tap behaves exactly like a mouse click.
    if (!replay && state.pendingTouch && state.pendingTouch.pointerId === e.pointerId) {
      const pd = state.pendingTouch;
      state.pendingTouch = null;
      state.pointers.delete(e.pointerId);
      if (state.pointers.size < 2) { state.pinch = null; state.pinchMoved = false; }
      if (e.type === "pointerup") {
        onPointerDown(pd.event, true);
        endPointer(e, true);
      }
      return;
    }
    // A touch that was refused at pointerdown must not run any tool logic now,
    // but it still has to leave the pointer list or the next pinch would pair
    // against a finger that is no longer on the glass.
    if (state.blockedPointers.has(e.pointerId)) {
      state.blockedPointers.delete(e.pointerId);
      state.pointers.delete(e.pointerId);
      if (state.pointers.size < 2) { state.pinch = null; state.pinchMoved = false; }
      return;
    }
    const touch = state.pointers.get(e.pointerId);
    // นิ้วที่แตะโดด ๆ (ไม่ใช่การซูม 2 นิ้ว) ไม่มีสิทธิ์วางจุด:
    //  - มีนิ้วอื่นค้างอยู่ = กำลังซูม
    //  - ใช้ปากกาอยู่ (ปากกาเพิ่งขยับ หรือล็อกโหมดปากกาไว้) = ฝ่ามือ
    let palmStray = false;
    if (isTouchPointer(e) && touch) {
      const zooming = state.pointers.size > 1 || state.pinchMoved || touch.pinched;
      const penCtx = penWindowActive() ||
        (state.palmRejection && (state.penContact || (state.penSeen && state.inputMode === "pen")));
      palmStray = zooming || penCtx;
    }
    state.pointers.delete(e.pointerId);
    if (state.pointers.size < 2) { state.pinch = null; state.pinchMoved = false; }
    // US-34: closing a riser length-stretch. Done before the pen paths so a
    // pen drag does not turn into a second placement on release.
    if (state.riserDrag && state.riserDrag.pointerId === e.pointerId) {
      endRiserDrag();
      canvas.style.cursor = "";
      releasePenContact(e);
      return;
    }
    // Finish a move/resize/rotate before the marker/pen paths can claim it.
    if (state.annotEdit) {
      endAnnotEdit(e.type !== "pointerup");
      canvas.style.cursor = "";
      return;
    }
    // Finish an annotation drag before the marker/pen paths below can claim it.
    if (state.annotDrag) {
      const norm = normPointFromEvent(eventPoint(e));
      if (state.annotDrag.type === "eraser") {
        state.annotDrag = null;
        state.annotDraft = null;
        drawOverlay();
        canvas.style.cursor = "";
        return;
      }
      if (e.type === "pointerup") endAnnotDrag(norm);
      else { state.annotDrag = null; state.annotDraft = null; drawOverlay(); }
      // This used to return before the pen-release flag was cleared, so after
      // the first stroke `penContact` stayed true for good and a finger could
      // no longer pan in pen mode (only pinching still worked).
      releasePenContact(e);
      canvas.style.cursor = "";
      return;
    }
    // ---- ปากกาแตะจอ (ไม่ลาก) = วางจุดตรงปลายปากกา ----
    const tp = state.touchPan;
    if (tp && tp.pointerId === e.pointerId) {
      state.touchPan = null;
      // A side-button zoom is navigation, not a pen-down: clear the palm-window
      // timestamp so the next intended one-finger pan is not mistaken for a
      // palm. Without this a finger stayed refused for 700 ms after a zoom.
      if ((tp.secondary || state.penNavOnlyPointer === e.pointerId) && isPenPointer(e)) {
        notePenNavOnly();
      }
      state.penNavOnlyPointer = null;
      // Only a pen nib that stayed still counts as a tool tap. A finger tap and
      // a side-button gesture only ever navigate.
      if (!tp.moved && e.type === "pointerup" && !tp.secondary && !tp.touch) handlePenTap(tp.pt, { pointerType: tp.event.pointerType, shiftKey: tp.event.shiftKey });
      // The nib is off the glass now, wherever the gesture went.
      releasePenContact(e);
      return;
    }
    if (palmStray) { releasePenContact(e); return; }
    releasePenContact(e);
    if (state.aiZone) {
      const z = state.aiZone;
      state.aiZone = null;
      const box = { x1: Math.min(z.x1, z.x2), y1: Math.min(z.y1, z.y2), x2: Math.max(z.x1, z.x2), y2: Math.max(z.y1, z.y2) };
      if (Math.abs(box.x2 - box.x1) > 0.01 && Math.abs(box.y2 - box.y1) > 0.01) {
        state.ai.box = box;
        state.ai.lastBox = box;
        runAiRegionJob();
      }
      drawOverlay();
      return;
    }
    // US-57: finish the guide highlighter stroke on release.
    if (state.draft && state.draft.type === "guide" && state.guideDrag && state.guideDrag.pointerId === e.pointerId) {
      if (e.type === "pointerup") updateGuideDraft(eventPoint(e), e);
      endGuideDraft(e.type === "pointerup");
      canvas.style.cursor = "";
      return;
    }
    // US-58: release of a wire drag stroke either completes onto the guide or
    // commits an ordinary run from the start to the release point.
    if (state.wireDrag && state.wireDrag.pointerId === e.pointerId) {
      finishWireDragInteraction(e, e.type === "pointercancel");
      canvas.style.cursor = "";
      return;
    }
    endDrag();
    canvas.style.cursor = "";
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("pointerout", (e) => {
    if (isPenPointer(e)) { state.penContact = false; state.penContactAt = Date.now(); notePenRelease(); }
  });
  // US-64: moving the mouse from the sheet onto the floating wire bar or the
  // chain finish bar is still interacting with the draft. Keep the last armed
  // preview/last pointer position alive there so the quick-pick prev/next
  // buttons work with a mouse; clear it as soon as the pointer leaves the bar
  // somewhere else (or leaves the canvas to anything that is not these bars).
  const isFloatingBarTarget = (target) => !!(target && target.closest &&
    (target.closest("#wireTouchFloatingBar") || target.closest("#guideChainFloatingBar")));
  canvas.addEventListener("pointerleave", (e) => {
    if (state.drag) return;
    if (isFloatingBarTarget(e.relatedTarget)) return;
    state.mouse = null; drawOverlay();
  });
  ["wireTouchFloatingBar", "guideChainFloatingBar"].forEach(id => {
    $(id)?.addEventListener("pointerleave", (e) => {
      if (state.drag || (state.wireDrag && state.wireDrag.moved)) return;
      const toCanvas = !!(e.relatedTarget && (e.relatedTarget.id === "overlayRenderCanvas" ||
        (e.relatedTarget.closest && e.relatedTarget.closest("#canvasWorkspace"))));
      if (!toCanvas) { state.mouse = null; drawOverlay(); }
    });
  });
  // US-64: a mouse hovering over the floating wire bar's non-button area while
  // a click-click wire is open may be pointing at a guide that sits underneath.
  // Resolve that page point; if a guide would arm there, the projection flip
  // moves the bar (with its quick-pick strip) to the other side so the guide is
  // reachable. Buttons/inputs are excluded so quick-pick controls never run away.
  $("wireTouchFloatingBar")?.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    if (!(state.tool === "wire" && state.draft && state.draft.type === "wire" && Array.isArray(state.draft.points) && state.draft.points.length >= 1)) return;
    if (state.wireDrag && state.wireDrag.moved) return;
    const q = $("wireTargetQuickPickBar");
    if (!q || q.classList.contains("hidden")) return;
    if (e.target && e.target.closest && e.target.closest("button,select,input,textarea,label,a")) return;
    const raw = eventPoint(e);
    const prev = state.draft.points[state.draft.points.length - 1];
    const res = resolveWireAt(raw, prev);
    if (res.armed && res.armed.proj) positionWireFloatingBarForProjection(res.armed.proj);
  });
  canvas.addEventListener("dblclick", (e) => {
    e.preventDefault();
    // US-63: double-clicking the last chain point finishes the guide without
    // adding a duplicate point; one lone point is ignored (no item/undo).
    if (guideChainActive()) { finishGuideChainDraft(); return; }
    if (state.draft && state.draft.type !== "guide") finishDraft();
    // Double-click a text or stamp opens the inline editor right where the
    // words sit, instead of asking for the value in a separate dialog.
    if (state.tool !== "select") return;
    const raw = eventPoint(e);
    const norm = normPointFromEvent(raw);
    if (!norm) return;
    // US-60: double-clicking a bend handle removes just that waypoint; the two
    // neighbouring legs join back into one straight leg. Delete still removes
    // the whole guide.
    if (state.selectedId) {
      const gh = hitTest(norm);
      if (gh && gh.item && gh.item.type === "guide" && gh.part === "vertex" &&
          gh.vertex >= 1 && gh.vertex <= gh.item.points.length - 2) {
        removeGuideBend(gh.item, gh.vertex);
        return;
      }
    }
    const hit = findAnnotationAt(norm);
    if (!hit) return;
    if (hit.type !== "text" && hit.type !== "stamp") return;
    state.selectedAnnotId = hit.id;
    state.selectedId = null;
    drawOverlay();
    openInlineEditor(hit);
  });
  // ---- ปากกาลอยเหนือจอ (Apple Pencil 2 / M-Pencil): ปัดขึ้น-ลงเพื่อซูม ----
  ["pointerenter", "pointermove", "pointerdown"].forEach(type => {
    canvas.addEventListener(type, (e) => {
      if (isPenPointer(e) && e.pointerType === "pen" && e.buttons === 0) {
        const barrel = e.twist || e.tiltX || e.tiltY;
        if (barrel) e.preventDefault();
      }
    }, { passive: false });
  });
  // ปุ่มด้านข้างปากกา (pointerType pen + ปุ่ม) = ลากเพื่อซูม
  canvas.addEventListener("pointerdown", (e) => {
    if (!isPenPointer(e) || !e.button) return;
    state.penZoomDrag = { y: e.clientY, zoom: state.zoom, x: e.clientX };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!state.penZoomDrag || !isPenPointer(e)) return;
    const dy = state.penZoomDrag.y - e.clientY;
    const f = Math.min(4, Math.max(0.25, 1 + dy / 180));
    zoomAt(e.clientX, e.clientY, (state.penZoomDrag.zoom * f) / state.zoom);
  });
  const endPenZoom = (e) => {
    if (!state.penZoomDrag) return;
    state.penZoomDrag = null;
    applyTransform();
  };
  canvas.addEventListener("pointerup", endPenZoom);
  canvas.addEventListener("pointercancel", endPenZoom);
  // ---- ล้อ/แทร็กแพด ----
  ws.addEventListener("wheel", (e) => {
    if (!state.baseW) return;
    e.preventDefault();
    if (e.ctrlKey) { zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 0.89); return; }
    state.panX -= e.deltaX;
    state.panY -= e.deltaY;
    applyTransform();
  }, { passive: false });
  ws.addEventListener("dragover", e => { e.preventDefault(); });
  ws.addEventListener("drop", async (e) => {
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (files?.length) await addPdfFiles(files);
  });
}

function bindKeyboard() {
  document.addEventListener("keydown", (e) => {
    const key = String(e.key || "");
    if (!key) return;
    const active = document.activeElement;
    const tag = active?.tagName;
    const tgt = e.target;
    const ce = tgt && tgt.closest ? tgt.closest("[contenteditable]") : null;
    const editingTarget = !!(ce && ce.getAttribute("contenteditable") !== "false");
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || active?.isContentEditable || editingTarget) return;
    const lower = key.toLowerCase();
    // US-71: never fire canvas shortcuts behind an open dialog. Esc closes the
    // dialog through its own close button so its existing cleanup still runs.
    const topModal = [...document.querySelectorAll('[id^="modal"]')].filter(el => !el.classList.contains("hidden")).pop();
    if (topModal) {
      if (key === "Escape") {
        const closeBtn = topModal.querySelector('[id^="btnClose"], [id^="btnCancel"]');
        if (closeBtn) { e.preventDefault(); closeBtn.click(); }
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (lower === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      if (lower === "y") { e.preventDefault(); redo(); }
      return;
    }
    // US-64: while an armed wire run is on a guide, Tab / Shift+Tab cycles the
    // draft's destination and keeps keyboard focus from leaving the canvas UI.
    if (key === "Tab" && state.draft && state.draft.type === "wire") {
      const armedNow = currentGuideArmed();
      if (armedNow) { e.preventDefault(); cycleGuideTargetPick(e.shiftKey ? -1 : 1); return; }
    }
    // US-63: Backspace removes only the latest placed chain point; once the
    // chain is empty the canvas is back to its idle state (no item/undo).
    if (key === "Backspace" && guideChainActive()) {
      e.preventDefault();
      if (state.ctxMenuOpen) closeContextMenu();
      removeLastGuideChainPoint();
      return;
    }
    if (key === "1") setTool("select");
    if (key === "2") setTool("count");
    if (key === "3") setTool("wire");
    if (key === "4") setTool("riser");
    if (key === "5") setTool("rack");
    if (key === "6") setTool("annot:text");
    if (key === "7") setTool("annot:line");
    if (key === "8") setTool("annot:rect");
    if (key === "9") setTool("annot:ellipse");
    // P1 shortcuts. They are letters that the existing tools do not use; the
    // chat/typing guard above keeps them out of text fields.
    if (lower === "a") setTool("annot:arrow");
    if (lower === "c") setTool("annot:curve");
    if (lower === "f") setTool("annot:freehand");
    if (lower === "x") setTool("annot:eraser");
    if (lower === "h") setTool("annot:highlight");
    if (lower === "u") setTool("annot:underline");
    if (lower === "k") setTool("annot:strike");
    if (lower === "s") setTool("annot:stamp");
    // US-57: G toggles the guide-line tool in and out.
    if (lower === "g") setTool(state.tool === "guide" ? "select" : "guide");
    if (lower === "l") $("btnAnnotPanel")?.click();
    if (key === "Delete" || key === "Backspace") {
      const checked = state.checkedItemIds || new Set();
      if (checked.size) {
        e.preventDefault();
        const ids = [...checked];
        pushUndo();
        removeItemIds(ids);
        state.checkedItemIds = new Set();
        state.selectedId = null;
        afterChange();
        showToast(`ลบ ${ids.length} รายการที่ติ๊กเลือกแล้ว (Delete)`, "success");
      } else if (state.selectedAnnotId) {
        e.preventDefault();
        if (removeAnnotation(state.selectedAnnotId)) showToast("ลบหมายเหตุแล้ว (Delete)", "success");
      } else if (state.selectedId) {
        e.preventDefault();
        deleteSelected();
      }
    }
    if (key === "Escape") {
      if (state.ctxMenuOpen) { e.preventDefault(); closeContextMenu(); return; }
      state.draft = null; state.calib = null; state.aiZone = null;
      // US-57/58: Esc cancels a guide draft, a wire drag stroke and any armed
      // guide capture without creating or consuming anything.
      state.guideDrag = null;
      state.wireTargetPick = null;
      state.mouse = null;
      syncGuideChainUI();
      clearWireTransientState();
      // cancel a shape that is still being dragged
      if (state.annotDrag) { state.annotDrag = null; state.annotDraft = null; }
      // cancel an in-flight move/resize/rotate, restoring the starting values
      if (state.annotEdit) endAnnotEdit(true);
      // Esc also clears a finished selection
      else if (state.selectedAnnotId) { state.selectedAnnotId = null; syncAnnotPanelToSelection(); drawOverlay(); }
      if (state.ai.mode) { state.ai.mode = null; closeAiBar(); }
      // US-71: Esc also clears a selected takeoff item and its inspector.
      if (state.selectedId) state.selectedId = null;
      state.drag = null;
      // Escape also leaves the measurement mode, so drop the crosshair with it.
      // When Esc is pressed inside count/wire/riser/rack, switch to select tool immediately
      if (state.tool !== "select") setTool("select");
      else drawOverlay();
      updateInspector();
      if (typeof syncHubPanel === "function") syncHubPanel();
      return;
    }
    if (key === "Enter") {
      if (guideChainActive()) { e.preventDefault(); finishGuideChainDraft(); }
      else if (state.draft && state.draft.type !== "guide") { e.preventDefault(); finishDraft(); }
    }
    // The three old tag shortcuts keep working: E is the count label, W covers
    // the wire and rack labels together, R is the rack label alone.
    if (lower === "e") toggleLayerGroup(["tagCount"]);
    if (lower === "w") toggleLayerGroup(["tagWire", "tagRack"]);
    if (lower === "r") toggleLayerGroup(["tagRack"]);
    if (lower === "t") {
      const allOn = LAYER_KEYS.every(k => layerOn(k));
      setLayers(LAYER_KEYS.reduce((acc, k) => (acc[k] = !allOn, acc), {}));
    }
    if (lower === "o" && !e.altKey) toggleOrtho();
    // US-45 arrow keys: pan like a PDF viewer (40px, Shift = 400px), except
    // Shift+Arrow with an annotation selected in the select tool keeps the
    // original nudge (1px, Shift already accounted for by that branch).
    // The typing guard at the top keeps arrows in text fields untouched.
    if (/^Arrow/.test(key)) {
      const a = state.selectedAnnotId && state.tool === "select" ? selectedAnnotation() : null;
      if (a && e.shiftKey) {
        e.preventDefault();
        pushUndo();
        const stepX = pxToNormX(10);
        const stepY = pxToNormY(10);
        const dx = key === "ArrowLeft" ? -stepX : key === "ArrowRight" ? stepX : 0;
        const dy = key === "ArrowUp" ? -stepY : key === "ArrowDown" ? stepY : 0;
        nudgeAnnotation(a, dx, dy);
        afterChange();
        drawOverlay();
        syncAnnotPanelToSelection();
        return;
      }
      e.preventDefault();
      const step = e.shiftKey ? 400 : 40;
      if (key === "ArrowLeft") state.panX += step;
      else if (key === "ArrowRight") state.panX -= step;
      else if (key === "ArrowUp") state.panY += step;
      else if (key === "ArrowDown") state.panY -= step;
      applyTransform();
      return;
    }
    if (lower === "v" && !state.annotEdit) setTool("select");
    if (key === "PageUp") { e.preventDefault(); setPage(pageNumber() - 1); }
    if (key === "PageDown") { e.preventDefault(); setPage(pageNumber() + 1); }
    // ปากกา/คีย์บอร์ด: ถอยจุดล่าสุด, ปัดจอด้วย Space, ซูมหยาบ
    if (key === " ") {
      // US-62: a focused button/link must receive Space for its native
      // activation (e.g. the warning's dismiss button). Swallow the pan
      // shortcut there instead of preventing the button's default click.
      const active = document.activeElement;
      const activeTag = active?.tagName;
      if (activeTag === "BUTTON" || activeTag === "A" || active?.getAttribute?.("role") === "button") return;
      if (!e.repeat) { e.preventDefault(); state.spaceKey = true; const c = $("overlayRenderCanvas"); if (c) c.style.cursor = "grab"; }
    }
    if (key === "Backspace" && state.draft?.points?.length && state.draft.type !== "guide") { e.preventDefault(); state.draft.points.pop(); state.wireArmed = null; drawOverlay(); }
    if (key === "n") {
      const p = state.mouse;
      if (p && state.tool === "count") { placeCount(snapPoint(p, {})); rememberPenUndo(state.selectedId); }
    }
    if (key === "+" || key === "=") { e.preventDefault(); const c = $("canvasWorkspace"); const r = c?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25); }
    if (key === "-") { e.preventDefault(); const c = $("canvasWorkspace"); const r = c?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8); }
    if (lower === "p") {
      state.inputMode = state.inputMode === "pen" ? "auto" : "pen";
      localStorage.setItem("hiroisho_input_mode", state.inputMode);
      syncInputModeUI(); renderPenHud();
      showToast(state.inputMode === "pen" ? "โหมดปากกา: เปิด" : "โหมดปากกา: ปิด", "info");
    }
    if (key === "m") { togglePalm(); }
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      state.spaceKey = false;
      const c = $("overlayRenderCanvas");
      if (c && !state.drag) c.style.cursor = "";
    }
  });
  // Releasing Space after alt-tab must not leave the canvas stuck in pan mode.
  window.addEventListener("blur", () => {
    if (!state.spaceKey) return;
    state.spaceKey = false;
    const c = $("overlayRenderCanvas");
    if (c && !state.drag) c.style.cursor = "";
  });
}
function closeAiBar() {
  $("aiRegionBanner")?.classList.add("hidden");
  drawOverlay();
}
// US-66: copy and live-region strings are binding from 02_ui_specs.json.
const ORTHO_COPY = Object.freeze({
  off: "Ortho: ปิด",
  on: "Ortho: เปิด",
  titleOff: "Ortho: ปิด — เปิดเพื่อล็อกช่วงเส้นใหม่ของสาย/ราง/เส้นนำเป็น 0°/90° (คีย์ลัด: O หรือกด Shift ค้างเมื่อ Ortho ปิด)",
  titleOn: "Ortho: เปิด — ล็อกช่วงเส้นใหม่ของสาย/ราง/เส้นนำเป็น 0°/90° ตามแกนเด่น (คีย์ลัด: O เพื่อปิด)",
  liveOn: "Ortho: เปิด — ล็อกช่วงเส้นใหม่ 0°/90°",
  liveOff: "Ortho: ปิด — วาดช่วงเส้นใหม่อิสระ",
  guideHintOn: "คลิกเพื่อเพิ่มจุด · Ortho: ล็อกแนวตรง 0°/90° · Backspace: ลบจุดล่าสุด · Esc: ยกเลิก",
  guideHintOff: "คลิกเพื่อเพิ่มจุด · Shift: ล็อกแนวตรง · Backspace: ลบจุดล่าสุด · Esc: ยกเลิก"
});
function syncOrthoUI() {
  const on = !!state.ortho;
  const b = $("btnOrthoLock");
  if (b) {
    b.setAttribute("aria-pressed", on ? "true" : "false");
    b.title = on ? ORTHO_COPY.titleOn : ORTHO_COPY.titleOff;
    const span = b.querySelector("span:last-child");
    if (span) span.textContent = on ? ORTHO_COPY.on : ORTHO_COPY.off;
  }
  const live = $("orthoLiveText");
  if (live) live.textContent = on ? ORTHO_COPY.liveOn : ORTHO_COPY.liveOff;
}
function syncGuideChainHint() {
  const hint = $("guideChainHint");
  if (!hint) return;
  const text = state.ortho ? ORTHO_COPY.guideHintOn : ORTHO_COPY.guideHintOff;
  if (hint.textContent !== text) hint.textContent = text;
}
// Toggling Ortho mid-gesture must take effect on the still-uncommitted leg of
// the active wire/rack drag, guide A→B drag or guide bend/end drag. Committed
// points are left untouched. The click-click preview is repainted from the
// resolver by drawOverlay() itself.
function refreshOrthoDraft() {
  if (state.draft && (state.draft.type === "wire" || state.draft.type === "rack") &&
      state.wireDrag && state.wireDrag.moved) {
    const raw = state.mouseRaw || state.mouse;
    if (raw) {
      const meta = state.mouseMeta || { pointerType: "mouse", shiftKey: !!state.wireDrag.shiftKey };
      moveWireDrag(state.wireDrag, state.draft, raw, meta);
    }
  }
  if (state.draft && state.draft.type === "guide" && state.guideDrag && state.draft.mode === "drag" &&
      state.guideDrag.lastRaw) {
    updateGuideDraft(state.guideDrag.lastRaw, { shiftKey: !!state.guideDrag.shiftKey });
  }
  if (state.drag && state.drag.lastPt) {
    const item = state.project.items.find(i => i.id === state.drag.itemId);
    if (item && item.type === "guide" && state.drag.part === "vertex") updateDrag(state.drag.lastPt);
  }
}
function toggleOrtho() {
  state.ortho = !state.ortho;
  syncOrthoUI();
  if (state.draft && (state.draft.type === "wire" || state.draft.type === "rack")) {
    syncWireFloatingModeTitle();
  }
  if (guideChainActive()) syncGuideChainUI();
  else syncGuideChainHint();
  refreshOrthoDraft();
  // Repaint so click-click previews, badges and the guide rubber band reflect
  // the new lock immediately without waiting for the next pointer move.
  drawOverlay();
}
// Toggling a group of layers together: if every one of them is on, this turns
// them all off; otherwise it turns them all on. That matches how a group
// checkbox behaves in a drawing program.
function toggleLayerGroup(keys) {
  const allOn = keys.every(k => layerOn(k));
  const patch = {};
  for (const k of keys) patch[k] = !allOn;
  setLayers(patch);
}
function layerGroupState(keys) {
  const on = keys.filter(k => layerOn(k)).length;
  return on === 0 ? "off" : (on === keys.length ? "on" : "mixed");
}
// Reflect state.layers into the panel: ticked boxes, group tri-state, labels.
function syncLayerPanel() {
  const root = $("layerPanel");
  if (!root) return;
  root.querySelectorAll("input[type=checkbox][data-layer]").forEach(cb => {
    const on = layerOn(cb.dataset.layer);
    cb.checked = on;
    const row = cb.closest(".layer-row");
    if (row) row.classList.toggle("layer-off", !on);
  });
  root.querySelectorAll("[data-layergroup]").forEach(btn => {
    const keys = LAYER_GROUPS[btn.dataset.layergroup] || [];
    const st = layerGroupState(keys);
    btn.dataset.state = st;
    btn.setAttribute("aria-checked", st === "mixed" ? "mixed" : String(st === "on"));
    btn.classList.toggle("layer-group-on", st === "on");
    btn.classList.toggle("layer-group-mixed", st === "mixed");
  });
  const count = $("layerVisibleCount");
  if (count) count.textContent = `${LAYER_KEYS.filter(k => layerOn(k)).length}/${LAYER_KEYS.length}`;
  // US-28: the eye in the toggle row reflects whether anything is hidden.
  const anyOff = LAYER_KEYS.some(k => !layerOn(k));
  const eyeOn = $("layerEyeOn"), eyeOff = $("layerEyeOff");
  if (eyeOn) eyeOn.classList.toggle("hidden", anyOff);
  if (eyeOff) eyeOff.classList.toggle("hidden", !anyOff);
  // US-30: the tray section head shows the same eye state, so a collapsed
  // section still tells you that something is hidden.
  const headEye = $("trayLayerEye");
  if (headEye) {
    headEye.classList.toggle("is-off", anyOff);
    headEye.innerHTML = `<i data-lucide="${anyOff ? "eye-off" : "eye"}" class="w-3.5 h-3.5"></i><span class="sr-only">${anyOff ? "มีเลเยอร์ซ่อน" : "แสดงทุกเลเยอร์"}</span>`;
    if (window.lucide?.createIcons) window.lucide.createIcons();
  }
}
let layerPanelOpen = false;
function setLayerPanelOpen(on) {
  layerPanelOpen = !!on;
  const panel = $("layerDropdownPanel");
  const btn = $("btnLayersEye");
  if (panel) panel.classList.toggle("hidden", !layerPanelOpen);
  if (btn) btn.setAttribute("aria-expanded", String(layerPanelOpen));
}
function initLayerPanel() {
  const root = $("layerPanel");
  if (!root) return;
  // US-28: eye toggle opens/closes the dropdown; closed by default.
  $("btnLayersEye")?.addEventListener("click", () => setLayerPanelOpen(!layerPanelOpen));
  document.addEventListener("pointerdown", e => {
    if (layerPanelOpen && !root.contains(e.target)) setLayerPanelOpen(false);
  }, true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && layerPanelOpen) setLayerPanelOpen(false);
  });
  setLayerPanelOpen(false);
  root.addEventListener("change", e => {
    const cb = e.target.closest("input[type=checkbox][data-layer]");
    if (!cb) return;
    setLayers({ [cb.dataset.layer]: cb.checked });
  });
  root.addEventListener("click", e => {
    const g = e.target.closest("[data-layergroup]");
    if (g) { toggleLayerGroup(LAYER_GROUPS[g.dataset.layergroup] || []); return; }
    const all = e.target.closest("[data-layerall]");
    if (all) {
      const on = all.dataset.layerall === "on";
      setLayers(LAYER_KEYS.reduce((acc, k) => (acc[k] = on, acc), {}));
    }
  });
  syncLayerPanel();
}

/* ------------------------------------------------------------------ *
 * 11. Right sidebar & inspector
 * ------------------------------------------------------------------ */
function refreshPageItemsList() {
  const list = $("pageItemsList");
  if (!list) return;
  const items = takeoffPageItems();
  const badge = $("rightSidebarCountBadge");
  if (badge) badge.textContent = String(items.length);
  // US-30: the collapsed rail shows the same count.
  const railBadge = $("trayRailRecordsBadge");
  if (railBadge) railBadge.textContent = String(items.length);
  if (typeof syncTrayBadges === "function") syncTrayBadges();
  if (!items.length) {
    // US-35: the tray background is themed, but these rows paint their own dark
    // slate panel (bg-gray-900/70). Text therefore may NOT inherit the tray's
    // dark --ws-text (#1f2937): that measured 2.21:1. Rows carry light text.
    list.innerHTML = `<div class="text-center text-gray-500 py-6 text-[11px]">ยังไม่มีรายการถอดแบบในหน้านี้</div>`;
    updateCheckedUI();
    return;
  }
  const icon = { count: "📍", wire: "〰️", riser: "↕️", rack: "▤" };
  list.innerHTML = items.map(item => {
    const selected = item.id === state.selectedId;
    const detail = item.type === "count"
      ? `${item.category || ""} · ${[item.spec1, item.spec2, item.spec3].filter(Boolean).join(" ")}`
      : item.type === "wire"
        ? `${item.side} ${item.circuit || ""} · ${formatMeters(item.meters)} m`
        : isRackRiserItem(item)
          ? `${item.spec || ""} ×${item.count || 1} · ${item.dir || "↑"} ${formatMeters(item.meters)} m (จุดแนวดิ่ง)`
          : item.type === "riser"
            ? `${item.side} · ${item.dir} ${formatMeters(item.meters)} m`
            : `${item.spec} ×${item.count} · ${formatMeters(item.meters)} m · 水平`;
    // US-35: bg-gray-900/70 is not remapped by the tray's light theme, so it
    // stayed dark under dark text (2.21:1). --ws-panel-bg keeps the row on the
    // same surface the rest of the tray uses, where the text colour matches.
    return `<div class="page-item-row rounded-lg border ${selected ? "border-amber-500/70 bg-amber-500/10" : "border-gray-300 bg-white"} p-1.5 flex items-start gap-1.5 cursor-pointer" data-item-row="${item.id}">
      <input type="checkbox" class="mt-0.5 rounded bg-white border-gray-300 text-amber-600 focus:ring-0" data-item-check="${item.id}" ${state.checkedItemIds?.has(item.id) ? "checked" : ""} />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1">
          <span>${icon[item.type] || ""}</span>
          <span class="font-bold truncate ${selected ? "text-amber-100" : "text-gray-100"}">${escapeHtml(itemLabel(item))}</span>
        </div>
        <div class="text-[10px] text-gray-200 truncate">${escapeHtml(detail)}</div>
        <div class="text-[9.5px] text-gray-300 truncate">${escapeHtml(activeAreaLabel(item.area))} · ${escapeHtml(item.system || "")}</div>
      </div>
      <button type="button" class="shrink-0 text-rose-400 hover:text-rose-300 px-1" data-item-del="${item.id}" aria-label="ลบรายการนี้">✕</button>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-item-row]").forEach(row => {
    row.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-item-del]") || ev.target.closest("[data-item-check]")) return;
      selectItem(row.dataset.itemRow);
    });
  });
  list.querySelectorAll("[data-item-del]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.itemDel;
      pushUndo();
      removeItemIds([id]);
      if (state.selectedId === id) state.selectedId = null;
      afterChange();
    });
  });
  list.querySelectorAll("[data-item-check]").forEach(chk => {
    chk.addEventListener("change", () => {
      state.checkedItemIds = state.checkedItemIds || new Set();
      if (chk.checked) state.checkedItemIds.add(chk.dataset.itemCheck);
      else state.checkedItemIds.delete(chk.dataset.itemCheck);
      updateCheckedUI();
    });
  });
  updateCheckedUI();
  if (typeof syncTrayBadges === "function") syncTrayBadges();
  const counter = $("layerVisibleCount");
  if (counter) counter.textContent = `${LAYER_KEYS.filter(k => layerOn(k)).length}/${LAYER_KEYS.length}`;
}
function updateCheckedUI() {
  const set = state.checkedItemIds || new Set();
  const count = pageItems().filter(i => set.has(i.id)).length;
  const cnt = $("checkedItemsCount");
  if (cnt) cnt.textContent = String(count);
  $("bulkAreaUpdateBar")?.classList.toggle("hidden", count === 0);
  const chk = $("chkSelectAllPageItems");
  const takeoff = takeoffPageItems();
  if (chk) chk.checked = takeoff.length > 0 && count === takeoff.length;
}
function updateInspector() {
  const box = $("selectedItemInspector");
  if (!box) return;
  const item = selectedItem();
  if (!item) {
    box.classList.add("hidden");
    box.__sig = "";
    // US-53: clearing the pick ends the "same selected run" session, so the
    // remembered conduit values must not leak to a later pick of this wire.
    if (box.__lastItemId) {
      box.__lastItemId = null;
      if (typeof specResetConduitMemory === "function") specResetConduitMemory();
    }
    if (typeof followSelectionInTray === "function") followSelectionInTray();
    return;
  }
  // US-53: a new item means a new undo step even in the same field, and a new
  // selection session for the remembered conduit values.
  if (box.__lastItemId !== item.id) {
    box.__lastItemId = item.id;
    if (typeof specResetUndoCoalesce === "function") specResetUndoCoalesce();
    if (typeof specResetConduitMemory === "function") specResetConduitMemory();
  }
  box.classList.remove("hidden");
  // US-30: reveal the "ข้อมูลที่เลือก" tray section when something is picked.
  if (typeof followSelectionInTray === "function") followSelectionInTray();
  // During a drag this runs on every pointermove. Rebuild the panel only when
  // the selected item really changed.
  // US-53: the spec editor has its own change detection, so it is refreshed
  // even when the read-only summary above is unchanged.
  if (typeof syncItemSpecEditor === "function") syncItemSpecEditor(item);
  // US-53 AC-6: the read-only summary above the editor must also redraw when a
  // hub it points at changes (metres, direction, deleted) without the wire
  // itself being touched. Put the live chip markup in the comparison key.
  const hubChips = item.type === "wire" ? hubChipHtmlForWire(item) : "";
  // US-60/US-64: the guide inspector's remove-bend button targets the bend last
  // grabbed on the canvas; include that choice in the rebuild key so clicking a
  // different bend updates the button before it is pressed.
  const guideBendKey = item.type === "guide"
    ? `|gb:${state.guideBendSel && state.guideBendSel.guideId === item.id ? state.guideBendSel.index : ""}`
    : "";
  const sig = JSON.stringify(item) + (hubChips ? `|hub:${hubChips}` : "") + guideBendKey;
  if (box.__sig === sig) return;
  box.__sig = sig;
  const details = $("selectedItemDetails");
  if (details) {
    if (item.type === "count") {
      details.innerHTML = `<div class="font-bold text-amber-200">${escapeHtml(item.name)} ×${item.qty}</div>
        <div>${escapeHtml([item.category, item.spec1, item.spec2, item.spec3].filter(Boolean).join(" / "))}</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))} · ${escapeHtml(item.system || "")}</div>`;
    } else if (item.type === "wire") {
      details.innerHTML = `<div class="font-bold text-sky-200">${escapeHtml(item.wireType)} ${escapeHtml(item.wireSize)} ×${item.wireCount}</div>
        <div class="flex flex-wrap items-center gap-1"><span>${escapeHtml(item.side)} ${escapeHtml(item.circuit || "")} · ระยะ ${formatMeters(item.meters)} m</span>${hubChips}</div>
        <div>ท่อ: ${escapeHtml(item.conduitType || "-")} ×${item.conduitCount || 0} · ${escapeHtml(item.wiringMethod || "")}</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))}</div>`;
    } else if (isRackRiserItem(item)) {
      details.innerHTML = `<div class="font-bold text-orange-200">จุดแนวดิ่งราง ${item.dir === "↓" ? "↓" : "↑"} ${formatMeters(item.meters)} m</div>
        <div>${escapeHtml(item.spec || "")} ×${Number(item.count) || 1} · ข้อต่อ ${escapeHtml(item.fitting || "-")} ×${Number(item.fittingQty) || 0}</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))} · ${escapeHtml(item.system || "")}</div>`;
    } else if (item.type === "riser") {
      details.innerHTML = `<div class="font-bold text-sky-200">แนวดิ่ง ${item.dir} ${formatMeters(item.meters)} m</div>
        <div>${escapeHtml(item.wireType)} ${escapeHtml(item.wireSize)} · ${escapeHtml(item.circuit || "")}</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))}</div>`;
    } else if (item.type === "guide") {
      // US-57/60/61: a guide is not a run. The inspector shows its name, total
      // length (plus angle only while straight, or segment/bend counts once
      // bent), the A/B auto-follow target toggle, a remove-bend button when
      // there is at least one bend, and the delete button — no spec form.
      const gLen = guideLengthMeters(item.points).toFixed(2);
      const gN = item.points.length;
      const gBends = Math.max(0, gN - 2);
      const gStraight = gN === 2;
      const gIdx = guideTargetIndex(item);
      const gTarget = gIdx === 0 ? "A" : "B";
      const bendIdx = selectedGuideBendIndex(item);
      // UI spec US-60/US-61: straight guides keep the old angle and show
      // "จุดหัก 0 จุด · 1 ช่วง"; bent guides show total length + bend/leg counts
      // with no combined angle. The auto-follow destination field sits right
      // under the name and above the length, then the bend hint and buttons.
      const meta = gStraight
        ? `ความยาว ${gLen} m · จุดหัก 0 จุด · 1 ช่วง · มุม ${escapeHtml(formatGuideAngle(guideAngleDeg(item.points)))}`
        : `ความยาว ${gLen} m · จุดหัก ${gBends} จุด · ${gN - 1} ช่วง`;
      // US-64: 2-point guides keep the exact s60 'ไป A/ไป B' segmented pair.
      // From 3 points up, every waypoint (A, จุดหัก 1..k, B) is a native select
      // option; changing it is one undo step and never moves guide coordinates.
      const targetControl = gN === 2
        ? `<div class="guide-target-label" id="guideTargetLabel">ปลายทางอัตโนมัติ</div>
          <div class="guide-target-group" role="group" aria-labelledby="guideTargetLabel">
            <button type="button" id="btnGuideTargetA" class="guide-target-btn${gTarget === "A" ? " is-active" : ""}" data-guide-target="A" aria-pressed="${gTarget === "A"}" title="ไป A (ต้นเส้น)">ไป A (ต้นเส้น)</button>
            <button type="button" id="btnGuideTargetB" class="guide-target-btn${gTarget === "B" ? " is-active" : ""}" data-guide-target="B" aria-pressed="${gTarget === "B"}" title="ไป B (ปลายเส้น)">ไป B (ปลายเส้น)</button>
          </div>`
        : `<label class="guide-target-label" id="guideTargetLabel" for="selectGuideTarget">จุดหมาย</label>
          <select id="selectGuideTarget" class="guide-target-select" title="เลือกปลายทางบนเส้นนำสาย" aria-describedby="guideTargetSummary">
            ${Array.from({ length: gN }, (_, i) => `<option value="${i}"${i === gIdx ? " selected" : ""}>${escapeHtml(guideTargetLabelAt(gN, i, true))}</option>`).join("")}
          </select>
          <div class="guide-target-summary" id="guideTargetSummary">สายจะเดินตามเส้นไปจุดหมาย: ${escapeHtml(guideTargetLabelAt(gN, gIdx, true))}</div>`;
      details.innerHTML = `<div class="font-bold text-amber-200">เส้นนำสาย</div>
        <div class="guide-target-block" data-guide-target-active="${gTarget}" data-guide-target-index="${gIdx}">
          ${targetControl}
        </div>
        <div data-guide-length="${gLen}" data-guide-bends="${gBends}" data-guide-segments="${gN - 1}"${gStraight ? ` data-guide-angle="${escapeHtml(formatGuideAngle(guideAngleDeg(item.points)))}"` : ""}>${meta}</div>
        ${gBends > 0 ? `<button type="button" id="btnRemoveGuideBend" class="guide-remove-bend-btn" data-guide-bend-index="${bendIdx}" title="เอาจุดหักลำดับที่ ${bendIdx} ออก">เอาจุดหักออก</button>` : ""}
        <div class="guide-bend-hint">ลากข้าวหลามตัดเพื่อเพิ่มจุด · ดับเบิลคลิกวงกลมเพื่อเอาจุดออก</div>
        <button type="button" id="btnDeleteGuideItem" class="mt-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold">ลบเส้นนำสาย</button>`;
    } else if (item.type === "hub") {
      const hb = hubBoundaryOf(item);
      const hbSize = hb.shape === "circle"
        ? `รัศมี ${Math.round(hb.r)}px`
        : `${Math.round(hb.w)}×${Math.round(hb.h)}px`;
      details.innerHTML = `<div class="font-bold text-violet-200">ฮับ ${formatMeters(hubMetersOf(item))}m ${item.dir === "↓" ? "↓" : "↑"}</div>
        <div>${escapeHtml(hubShapeLabel(hb.shape))} · ${hbSize} · ผูก ${hubWireCount(item)} เส้น</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))}</div>`;
    } else {
      details.innerHTML = `<div class="font-bold text-orange-200">${escapeHtml(item.spec)} ×${item.count}</div>
        <div>${item.mode === "vertical" ? "แนวดิ่ง" : "แนวราบ"} · ${formatMeters(item.meters)} m</div>
        <div>ข้อต่อ: ${escapeHtml(item.fitting || "-")} ×${item.fittingQty || 0}</div>
        <div class="text-gray-400">${escapeHtml(activeAreaLabel(item.area))}</div>`;
    }
  }
  const countEditor = $("countMarkerEditor");
  if (countEditor) {
    countEditor.classList.toggle("hidden", item.type !== "count");
    if (item.type === "count") {
      $("inputCountMarkerRotation").value = item.rotation || 0;
      $("countMarkerRotationValue").textContent = `${item.rotation || 0}°`;
      $("countMarkerSummary").textContent = `${shapeLabel(item.shape)} • ${item.rotation || 0}°`;
    }
  }
  const riserEditor = $("riserEditor");
  if (riserEditor) {
    riserEditor.classList.toggle("hidden", item.type !== "riser");
    if (item.type === "riser") {
      $("inputRiserRotation").value = item.rotation || 0;
      $("riserRotationValue").textContent = `${item.rotation || 0}°`;
    }
  }
  const sizeEditor = $("selectedMarkerSizeEditor");
  if (sizeEditor) {
    sizeEditor.classList.toggle("hidden", !["count", "riser"].includes(item.type));
    if (["count", "riser"].includes(item.type)) {
      $("inputSelectedMarkerSize").value = String(markerRadius(item));
      $("selectedMarkerSizeValue").textContent = `${markerRadius(item)}px`;
    }
  }
  // US-53: the spec editor for this item (wire / riser / rack).
  if (typeof syncItemSpecEditor === "function") syncItemSpecEditor(item);
  const areaEditor = $("selectedItemAreaEditor");
  if (areaEditor) areaEditor.classList.toggle("hidden", !["count", "wire", "rack", "riser"].includes(item.type));
  setSelectValue($("editSelBuilding"), item.area?.building || "");
  setSelectValue($("editSelFloor"), item.area?.floor || "");
  setSelectValue($("editSelZone"), item.area?.zone || "");
  setSelectValue($("editSelSystem"), item.system || "");
}
function updateSelectedArea() {
  const item = selectedItem();
  if (!item) return;
  item.area = {
    building: $("editSelBuilding").value,
    floor: $("editSelFloor").value,
    zone: $("editSelZone").value
  };
  item.system = $("editSelSystem")?.value || "";
  item.updatedAt = Date.now();
  afterChange();
  showToast(`อัปเดตระบบเป็น ${item.system || "ไม่ระบุ"} แล้ว`, "success");
}

/* ================================================================== *
 * US-53 — EDIT A DRAWN RUN'S SPEC
 * The inspector used to describe a picked wire and nothing more. Now the
 * wire/riser/rack it shows can be corrected in place: wrong cable type,
 * forgotten secondary cable, wrong conduit, wrong vertical length.
 * Only the selected item is touched. Metres and points never move.
 * ================================================================== */

// Pipe methods only. Same rule the drawing form uses, so a run edited here
// behaves exactly like one drawn from the panel.
function specMethodHasConduit(method) {
  return method === "ｶ" || method === "PF";
}

// US-53 AC-4 follow-up: leaving a pipe method (ｶ/PF) for ｺ etc. clears the
// run's conduit, as the rule requires. Remember what was there for THIS
// selection only, so choosing a pipe method again brings EP16/ﾛ/count back
// instead of silently swapping in the first catalog type and the defaults.
let specConduitMemory = null;
function specResetConduitMemory() { specConduitMemory = null; }

// Options for one of the master lists, always keeping the item's own value
// selectable even if that value was deleted from the list.
function specOptionsHtml(list, current) {
  const opts = [...(list || [])];
  if (current && !opts.includes(current)) opts.unshift(current);
  return opts.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
}
// Put a value into a box even when the master list has no such option (an old
// project may hold a spec that was later deleted from the DB). Without this the
// select silently falls to "" and an edit looks like it erased the value.
function specSetValue(el, value) {
  if (!el) return;
  const want = value == null ? "" : String(value);
  if (el.tagName === "SELECT") {
    const has = [...el.options].some(o => o.value === want);
    if (!has) {
      const opt = document.createElement("option");
      opt.value = want;
      opt.textContent = want || "-";
      el.appendChild(opt);
    }
  }
  el.value = want;
}

// ---------- undo coalescing ----------
// Typing a circuit name must not leave 12 undo steps behind. Consecutive edits
// of the same field on the same item share one history entry until the field
// changes, the item changes, or a second passes.
let specEditKey = null, specEditLast = 0;
function specUndoStep(key) {
  const now = Date.now();
  // Coalesce only a rapid burst while the value is still being refined with
  // the SAME key. A different value gets its own step, so undo is never
  // ambiguous about which change it reverts.
  if (specEditKey === key && now - specEditLast < 1000) { specEditLast = now; return; }
  pushUndo();
  specEditKey = key;
  specEditLast = now;
}
function specResetUndoCoalesce() { specEditKey = null; specEditLast = 0; }

// ---------- render ----------
let specRenderGuard = false;
function syncItemSpecEditor(item) {
  const wrap = $("itemSpecEditor");
  if (!wrap) return;
  const isRackPoint = isRackRiserItem(item);
  const isWireish = item && (item.type === "wire" || item.type === "riser") && !isRackPoint;
  const isRack = Boolean(item && (item.type === "rack" || isRackPoint));
  wrap.classList.toggle("hidden", !(isWireish || isRack));
  if (!(isWireish || isRack)) { wrap.__sig = ""; return; }

  // Never fight the user's cursor: skip the rebuild when the active element
  // lives inside the editor and we are re-synchronising the same item.
  const active = document.activeElement;
  if (active && wrap.contains(active) && wrap.__itemId === item.id && !wrap.__force) return;
  const sig = JSON.stringify([item.id, item.type, item.side, item.circuit, item.wireType, item.wireSize,
    item.wireCount, item.wiringMethod, item.conduitMethod, item.conduitType, item.conduitCount,
    item.extras, item.spec, item.fitting, item.count, item.fittingQty, item.meters]);
  if (wrap.__sig === sig) return;
  wrap.__sig = sig;
  wrap.__itemId = item.id;
  specRenderGuard = true;

  $("specWireGroup")?.classList.toggle("hidden", !isWireish);
  $("specRackGroup")?.classList.toggle("hidden", !isRack);
  $("specRiserMetersRow")?.classList.toggle("hidden", !(item.type === "riser"));

  if (isWireish) {
    const isPipe = specMethodHasConduit(item.wiringMethod);
    specSetValue($("specSelSide"), item.side || "一般");
    if ($("specInputCircuit")) $("specInputCircuit").value = item.circuit || "";
    $("specSelWireType").innerHTML = specOptionsHtml(state.masterDb.wireTypes, item.wireType);
    specSetValue($("specSelWireType"), item.wireType);
    $("specSelWireSize").innerHTML = specOptionsHtml(state.masterDb.wireSizes, item.wireSize);
    specSetValue($("specSelWireSize"), item.wireSize);
    if ($("specInputWireCount")) $("specInputWireCount").value = String(Math.max(1, Number(item.wireCount) || 1));
    specSetValue($("specSelWiringMethod"), item.wiringMethod || "ｺ");
    // Conduit fields are disabled, not merely hidden, for non-pipe methods.
    $("specConduitGroup")?.classList.toggle("hidden", !isPipe);
    $("specConduitBlocked")?.classList.toggle("hidden", isPipe);
    if (isPipe) {
      specSetValue($("specSelConduitMethod"), item.conduitMethod || "ｲ");
      $("specSelConduitType").innerHTML = specOptionsHtml(state.masterDb.conduitTypes, item.conduitType);
      specSetValue($("specSelConduitType"), item.conduitType);
      if ($("specInputConduitCount")) $("specInputConduitCount").value = String(Math.max(0, Number(item.conduitCount) || 0));
    }
  }
  if (item.type === "riser" && $("specInputRiserMeters")) {
    $("specInputRiserMeters").value = String(Number(item.meters) || 0.1);
  }
  if (isRack) {
    $("specSelRackSpec").innerHTML = specOptionsHtml(state.masterDb.rackSpecs, item.spec);
    specSetValue($("specSelRackSpec"), item.spec);
    if ($("specInputRackCount")) $("specInputRackCount").value = String(Math.max(1, Number(item.count) || 1));
    const fList = ["", ...(state.masterDb.rackFittings || [])];
    $("specSelRackFitting").innerHTML = fList.map(v =>
      `<option value="${escapeHtml(v)}">${escapeHtml(v || "-- ไม่มีข้อต่อ --")}</option>`).join("");
    specSetValue($("specSelRackFitting"), item.fitting || "");
    if ($("specInputRackFittingQty")) $("specInputRackFittingQty").value = String(Math.max(0, Number(item.fittingQty) || 0));
  }
  renderSpecExtras(item);
  specRenderGuard = false;
}

// Secondary / shared-conduit runs. Shown one card per entry, each editable and
// removable, with an add button below.
function renderSpecExtras(item) {
  const group = $("specExtrasGroup");
  const list = $("specExtrasList");
  if (!group || !list) return;
  const isWireish = item && (item.type === "wire" || (item.type === "riser" && !isRackRiserItem(item)));
  group.classList.toggle("hidden", !isWireish);
  if (!isWireish) { list.innerHTML = ""; return; }
  const extras = Array.isArray(item.extras) ? item.extras : [];
  if ($("specExtrasCount")) $("specExtrasCount").textContent = `${extras.length} เส้น`;
  list.innerHTML = extras.length
    ? extras.map((e, i) => `
      <div class="rounded-lg bg-emerald-50 border border-emerald-200 px-1.5 py-1 space-y-1" data-extra-card="${i}">
        <div class="flex items-center justify-between">
          <span class="text-[9.5px] font-bold text-emerald-300">สายรอง #${i + 1}</span>
          <button type="button" data-extra-remove="${i}" class="w-6 h-6 flex items-center justify-center rounded bg-gray-100 hover:bg-rose-100 text-rose-700 hover:text-rose-900 text-[11px] font-bold" title="ลบสายรองเส้นนี้">✕</button>
        </div>
        <div class="grid grid-cols-3 gap-1">
          <select data-extra-field="wireType" data-extra-index="${i}" class="min-w-0 bg-white border border-gray-300 rounded px-1 py-1 text-[10px] text-gray-900 font-gothic">${specOptionsHtml(state.masterDb.wireTypes, e.wireType)}</select>
          <select data-extra-field="wireSize" data-extra-index="${i}" class="min-w-0 bg-white border border-gray-300 rounded px-1 py-1 text-[10px] text-gray-900 font-gothic">${specOptionsHtml(state.masterDb.wireSizes, e.wireSize)}</select>
          <input type="number" data-extra-field="wireCount" data-extra-index="${i}" min="1" max="99" step="1" value="${Math.max(1, Number(e.wireCount) || 1)}" class="min-w-0 bg-white border border-gray-300 rounded px-1 py-1 text-[10px] text-gray-900 font-mono" />
        </div>
      </div>`).join("")
    : `<div class="text-[9.5px] text-gray-500 italic">ยังไม่มีสายรอง — กด "＋ เพิ่มสายรอง" ถ้าลืมใส่สายร่วมท่อ</div>`;
  // Set the selects to their stored values (options may lack them).
  list.querySelectorAll("[data-extra-field]").forEach(el => {
    const i = Number(el.dataset.extraIndex);
    const e = extras[i] || {};
    const v = e[el.dataset.extraField];
    specSetValue(el, el.dataset.extraField === "wireCount" ? Math.max(1, Number(v) || 1) : v);
  });
}

function specFlash(message) {
  const hint = $("specSavedHint");
  if (hint) {
    hint.textContent = message;
    hint.classList.remove("hidden");
    clearTimeout(specFlash.__t);
    specFlash.__t = setTimeout(() => hint.classList.add("hidden"), 1800);
  }
  showToast(message, "success");
}

// ---------- commit ----------
function applySpecChange(mutator, fieldKey, message, coalesceKey) {
  const item = selectedItem();
  if (!item) return;
  specRenderGuard = true;
  // `coalesceKey` is the value for a discrete choice (so each different choice
  // is its own step) or a stable marker for free-text typing (so a burst of
  // keystrokes stays one step).
  specUndoStep(`${item.id}:${fieldKey}:${coalesceKey == null ? fieldKey : coalesceKey}`);
  mutator(item);
  item.updatedAt = Date.now();
  // Force the next sync to rebuild even though focus is inside the editor.
  const wrap = $("itemSpecEditor");
  if (wrap) { wrap.__sig = ""; wrap.__force = true; }
  afterChange();
  if (wrap) { wrap.__force = false; }
  specRenderGuard = false;
  if (message) specFlash(message);
}

function specReadWireField(field) {
  return {
    side: () => $("specSelSide")?.value || "一般",
    circuit: () => $("specInputCircuit")?.value.trim() || "",
    wireType: () => $("specSelWireType")?.value || "",
    wireSize: () => $("specSelWireSize")?.value || "",
    wireCount: () => clamp(Number($("specInputWireCount")?.value) || 1, 1, 99),
    wiringMethod: () => $("specSelWiringMethod")?.value || "ｺ",
    conduitMethod: () => $("specSelConduitMethod")?.value || "ｲ",
    conduitType: () => $("specSelConduitType")?.value || "",
    conduitCount: () => clamp(Number($("specInputConduitCount")?.value) || 0, 0, 99)
  }[field]();
}

function wireSpecSummary(item) {
  const extra = item.extras && item.extras.length ? ` + สายรอง ${item.extras.length}` : "";
  return `${item.wireType} ${item.wireSize} ×${item.wireCount}${extra}`;
}

// One handler per field. `change` for selects/numbers (one step per choice),
// and a debounced path for free text so typing stays a single undo step.
function bindItemSpecEditor() {
  const wireFields = [
    ["specSelSide", "side", "区分"],
    ["specInputCircuit", "circuit", "ชื่อวงจร"],
    ["specSelWireType", "wireType", "ชนิดสาย"],
    ["specSelWireSize", "wireSize", "ขนาดสาย"],
    ["specInputWireCount", "wireCount", "จำนวนสาย"],
    ["specSelWiringMethod", "wiringMethod", "วิธีเดินสาย"],
    ["specSelConduitMethod", "conduitMethod", "วิธีท่อ"],
    ["specSelConduitType", "conduitType", "ชนิดท่อ"],
    ["specInputConduitCount", "conduitCount", "จำนวนท่อ"]
  ];
  const wireMap = {
    specSelSide: "side", specInputCircuit: "circuit", specSelWireType: "wireType",
    specSelWireSize: "wireSize", specInputWireCount: "wireCount", specSelWiringMethod: "wiringMethod",
    specSelConduitMethod: "conduitMethod", specSelConduitType: "conduitType",
    specInputConduitCount: "conduitCount"
  };
  const commitWireField = (field) => {
    const value = specReadWireField(field);
    // Guard: a select that resolved to "" would erase the spec. Keep the old.
    if (["wireType", "wireSize", "conduitType"].includes(field) && !String(value).trim()) return;
    applySpecChange((item) => {
      if (field === "wiringMethod") {
        const wasPipe = specMethodHasConduit(item.wiringMethod);
        const nowPipe = specMethodHasConduit(value);
        item.wiringMethod = value;
        // Same rule as the drawing form: a non-pipe method clears the conduit.
        if (!nowPipe) {
          // Remember only when actually leaving a pipe method, so switching
          // around among non-pipe methods never overwrites what EP16/ﾛ was.
          if (wasPipe) {
            specConduitMemory = {
              itemId: item.id,
              conduitType: item.conduitType || "",
              conduitCount: clamp(Number(item.conduitCount) || 0, 0, 99),
              conduitMethod: item.conduitMethod || ""
            };
          }
          item.conduitCount = 0;
          item.conduitType = "";
          item.conduitMethod = "";
          item.sharedConduit = false;
        } else {
          // Coming back to a pipe method from a non-pipe one: restore this
          // selection's saved conduit verbatim if there is one; first-time
          // non-pipe runs still get the usual defaults.
          const mem = wasPipe ? null
            : (specConduitMemory && specConduitMemory.itemId === item.id ? specConduitMemory : null);
          if (mem) {
            item.conduitMethod = mem.conduitMethod || "ｲ";
            item.conduitType = mem.conduitType || state.masterDb.conduitTypes[0] || "";
            item.conduitCount = clamp(Number(mem.conduitCount) || 0, 0, 99);
          } else {
            if (!item.conduitMethod) item.conduitMethod = "ｲ";
            if (!Number(item.conduitCount)) item.conduitCount = 1;
            if (!item.conduitType) item.conduitType = state.masterDb.conduitTypes[0] || "";
          }
        }
      } else {
        item[field] = value;
        if (field === "conduitCount" && Number(value) === 0) { /* keep type for later */ }
      }
    }, field, {
      side: `区分: ${value}`, circuit: `วงจร: ${value || "-"}`,
      wireType: `ชนิดสาย: ${value}`, wireSize: `ขนาดสาย: ${value}`,
      wireCount: `จำนวนสาย: ${value}`,
      wiringMethod: specMethodHasConduit(value) ? `วิธีเดินสาย: ${value} (มีท่อ)` : `วิธีเดินสาย: ${value} · ปิดช่องท่อแล้ว`,
      conduitMethod: `วิธีท่อ: ${value}`, conduitType: `ชนิดท่อ: ${value}`,
      conduitCount: `จำนวนท่อ: ${value}`
    }[field], field === "circuit" ? "typing" : `${String(value)}`);
  };
  for (const [id, field] of Object.entries(wireMap)) {
    const el = $(id);
    if (!el || el.dataset.specBound) continue;
    el.dataset.specBound = "1";
    const isText = el.tagName === "INPUT" && el.type === "text";
    if (isText) {
      let t = null;
      el.addEventListener("input", () => {
        clearTimeout(t);
        t = setTimeout(() => commitWireField(field), 400);
      });
      el.addEventListener("change", () => { clearTimeout(t); commitWireField(field); });
    } else {
      el.addEventListener("change", () => commitWireField(field));
    }
  }

  // riser metres
  const rm = $("specInputRiserMeters");
  if (rm && !rm.dataset.specBound) {
    rm.dataset.specBound = "1";
    const commitMeters = () => {
      const v = clamp(Number(rm.value) || 0, 0.1, 999);
      saveRiserMemo(v);
      applySpecChange((item) => { item.meters = v; }, "riserMeters", `ระยะแนวดิ่ง: ${formatMeters(v)} m`);
    };
    rm.addEventListener("change", commitMeters);
  }

  // rack fields
  const rackMap = {
    specSelRackSpec: ["spec", "ชนิดราง", "str"],
    specInputRackCount: ["count", "จำนวนราง", "int1"],
    specSelRackFitting: ["fitting", "ข้อต่อ", "str"],
    specInputRackFittingQty: ["fittingQty", "จำนวนข้อต่อ", "int0"]
  };
  for (const [id, [field, label, kind]] of Object.entries(rackMap)) {
    const el = $(id);
    if (!el || el.dataset.specBound) continue;
    el.dataset.specBound = "1";
    el.addEventListener("change", () => {
      const raw = el.value;
      const value = kind === "str" ? raw
        : kind === "int1" ? clamp(Number(raw) || 1, 1, 99)
          : clamp(Number(raw) || 0, 0, 99);
      applySpecChange((item) => { item[field] = value; }, field, `${label}: ${value || "-"}`);
    });
  }

  // extras: edit / remove / add
  const list = $("specExtrasList");
  if (list && !list.dataset.specBound) {
    list.dataset.specBound = "1";
    list.addEventListener("change", (ev) => {
      const el = ev.target.closest("[data-extra-field]");
      if (!el) return;
      const i = Number(el.dataset.extraIndex);
      const key = el.dataset.extraField;
      const raw = el.value;
      const isCount = key === "wireCount";
      // A blank select means the option was never there; keep the old value
      // rather than quietly wiping the spec.
      if (!isCount && !String(raw).trim()) return;
      const value = isCount ? clamp(Number(raw) || 1, 1, 99) : raw;
      applySpecChange((item) => {
        if (!Array.isArray(item.extras) || !item.extras[i]) return;
        item.extras[i][key] = value;
      }, `extra${i}.${key}`, `สายรอง #${i + 1}: ${isCount ? `จำนวน ${value}` : value}`);
    });
    list.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-extra-remove]");
      if (!btn) return;
      const i = Number(btn.dataset.extraRemove);
      applySpecChange((item) => {
        if (Array.isArray(item.extras)) item.extras.splice(i, 1);
      }, `extraRemove${i}`, `ลบสายรอง #${i + 1} แล้ว`);
    });
  }
  const addExtra = $("btnSpecAddExtra");
  if (addExtra && !addExtra.dataset.specBound) {
    addExtra.dataset.specBound = "1";
    addExtra.addEventListener("click", () => {
      const item = selectedItem();
      if (!item || !(item.type === "wire" || (item.type === "riser" && !isRackRiserItem(item)))) return;
      const extra = {
        wireType: $("specSelWireType")?.value || state.masterDb.wireTypes[0] || "",
        wireSize: $("specSelWireSize")?.value || state.masterDb.wireSizes[0] || "",
        wireCount: 1
      };
      applySpecChange((it) => {
        if (!Array.isArray(it.extras)) it.extras = [];
        it.extras.push(extra);
      }, `extraAdd${Date.now()}`, `เพิ่มสายรอง: ${extra.wireType} ${extra.wireSize} ×1`);
    });
  }
}

/* ------------------------------------------------------------------ *
 * 12. ตารางสรุป summary & exports
 * ------------------------------------------------------------------ */
function isHiroishoOpen() {
  return !$("modalHiroisho")?.classList.contains("hidden");
}
function renderHiroishoFilters() {
  const sys = $("selectHiroishoSystemFilter");
  const page = $("selectHiroishoPageFilter");
  if (sys) {
    const prev = sys.value;
    sys.innerHTML = `<option value="__ALL__">ทุกระบบงานรวมกัน</option>` +
      state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    sys.value = state.project.systems.includes(prev) || prev === "__ALL__" ? prev : "__ALL__";
  }
  if (page) {
    const prev = page.value;
    const opts = [];
    for (const p of state.project.pdfs) {
      for (let n = 1; n <= (p.pageCount || 0); n++) {
        opts.push(`<option value="${p.id}:${n}">${escapeHtml(p.name)} · น.${n}</option>`);
      }
    }
    page.innerHTML = `<option value="__ALL_PAGES__">ทุกหน้า PDF</option>` + opts.join("");
    page.value = prev === "__ALL_PAGES__" || opts.some(o => o.includes(`value="${prev}"`)) ? prev : "__ALL_PAGES__";
  }
}
function pageLabelOf(item) {
  return `${item.page}`;
}
// US-25: combined spec text with lowercase x, e.g. EM-IE2.0mmx6 / EP25x2.
// A count of 1 shows no suffix; never x0 or x1. Text/counts only — lengths
// are never multiplied by these counts.
function wireSpecLabel(type, size, count) {
  const base = `${type || ""}${size || ""}`;
  if (!base) return "";
  const n = Math.max(1, Number(count) || 1);
  return n > 1 ? `${base}x${n}` : base;
}
// US-55: all secondary cables of one run as one string, "A + B + C". A single
// extra produces exactly the old wireSpecLabel text (backward compatible), and
// no extras produces "". The same string is used on screen and in Excel.
function extrasSpecLabel(extras) {
  return (Array.isArray(extras) ? extras : [])
    .map(e => wireSpecLabel(e && (e.type ?? e.wireType), e && (e.size ?? e.wireSize), e && (e.count ?? e.wireCount)))
    .filter(Boolean)
    .join(" + ");
}
// Same text as extrasSpecLabel, but each cable token is its own inline-block so
// a line may wrap only at the " + " separators, never inside a spec token.
function extrasSpecHtml(extras) {
  return (Array.isArray(extras) ? extras : [])
    .map(e => wireSpecLabel(e && (e.type ?? e.wireType), e && (e.size ?? e.wireSize), e && (e.count ?? e.wireCount)))
    .filter(Boolean)
    .map(t => `<span class="wire-spec-token">${escapeHtml(t)}</span>`)
    .join(" + ");
}
function conduitSpecLabel(type, count) {
  if (!type) return "";
  // US-51 hard rule from the user: the conduit column in Excel carries the bare
  // spec only (EP25, EP16). The circuit belongs in its own column, so any
  // "(วงจร)" style suffix is stripped here rather than trusted to upstream data.
  const bare = String(type).replace(/\s*[（(]\s*วงจร[^）)]*[）)]/g, "").trim();
  if (!bare) return "";
  const n = Math.max(0, Number(count) || 0);
  return n > 1 ? `${bare}x${n}` : bare;
}
function hiroishoData(opts = {}) {
  // US-71: one filter pipeline for the table, single exports and Export All.
  // opts.all === true ignores the quick filters so Export All always contains
  // every page/system/status.
  const all = !!(opts && opts.all);
  const sys = all ? "__ALL__" : ($("selectHiroishoSystemFilter")?.value || "__ALL__");
  const pg = all ? "__ALL_PAGES__" : ($("selectHiroishoPageFilter")?.value || "__ALL_PAGES__");
  const st = all ? "__ALL__" : ($("selectHiroishoStatusFilter")?.value || "__ALL__");
  const match = (i) => {
    if (sys !== "__ALL__" && i.system !== sys) return false;
    if (pg !== "__ALL_PAGES__") {
      const [pid, n] = pg.split(":");
      if (i.pdfId !== pid || Number(i.page) !== Number(n)) return false;
    }
    return true;
  };
  const items = state.project.items.filter(match);
  // US-51: hubs are read from the whole project, not only the filtered page, so
  // a run keeps its vertical metres whichever filter the user is looking at.
  const hubs = state.project.items.filter(i => i && i.type === "hub");
  const counts = new Map();
  const wires = new Map();
  const racks = new Map();
  const rackRowFor = (item) => {
    const key = [item.system, item.pdfId, item.page, item.area?.building, item.area?.floor, item.area?.zone, item.spec].join("|");
    if (!racks.has(key)) racks.set(key, {
      system: item.system, area: activeAreaLabel(item.area), page: pageLabelOf(item),
      building: item.area?.building || "", floor: item.area?.floor || "", zone: item.area?.zone || "",
      pdfId: item.pdfId, pageNo: item.page, spec: item.spec,
      horizontal: 0, vertical: 0, risers: 0, fittings: new Map(), hVals: [], vVals: []
    });
    return racks.get(key);
  };
  for (const item of items) {
    if (item.type === "count") {
      const key = [item.system, item.pdfId, item.page, item.category, item.name, item.spec1, item.spec2, item.spec3, item.area?.building, item.area?.floor, item.area?.zone].join("|");
      const row = counts.get(key) || {
        system: item.system, area: activeAreaLabel(item.area), page: pageLabelOf(item),
        building: item.area?.building || "", floor: item.area?.floor || "", zone: item.area?.zone || "",
        pdfId: item.pdfId, pageNo: item.page, category: item.category, name: item.name,
        spec1: item.spec1, spec2: item.spec2, spec3: item.spec3, qty: 0, values: []
      };
      const q = Number(item.qty) || 1;
      row.qty += q;
      row.values.push(q);
      counts.set(key, row);
    }
    if ((item.type === "wire" || item.type === "riser") && !isRackRiserItem(item)) {
      // US-55: the whole secondary-cable list (order, type, size, count) is
      // part of the group key, so runs with different extras can never merge.
      const extraList = (Array.isArray(item.extras) ? item.extras : []).map(e => ({
        type: (e && e.wireType) || "",
        size: (e && e.wireSize) || "",
        count: Math.max(1, Number(e && e.wireCount) || 1)
      }));
      const firstExtra = extraList[0] || { type: "", size: "", count: 1 };
      const key = [item.system, item.pdfId, item.page, item.area?.building, item.area?.floor, item.area?.zone,
        item.side, item.circuit, item.wireType, item.wireSize, JSON.stringify(extraList),
        item.conduitType, item.wiringMethod, item.conduitMethod,
        Math.max(1, Number(item.wireCount) || 1),
        Math.max(0, Number(item.conduitCount) || 0)].join("|");
      const row = wires.get(key) || {
        system: item.system, area: activeAreaLabel(item.area), page: pageLabelOf(item),
        building: item.area?.building || "", floor: item.area?.floor || "", zone: item.area?.zone || "",
        pdfId: item.pdfId, pageNo: item.page, side: item.side, circuit: item.circuit,
        type1: item.wireType, size1: item.wireSize, type2: firstExtra.type, size2: firstExtra.size,
        wireCount: Math.max(1, Number(item.wireCount) || 1),
        extraCount: firstExtra.count,
        extras: extraList,
        conduitCount: Math.max(0, Number(item.conduitCount) || 0),
        conduit: item.conduitType, method: `${item.wiringMethod || ""}${item.conduitMethod ? "/" + item.conduitMethod : ""}`,
        meters: 0, risers: 0, points: 0, wirePoints: 0, riserPoints: 0, metersVals: [], riserVals: []
      };
      if (item.type === "wire") {
        const mm = Number(item.meters) || 0;
        row.meters += mm; row.metersVals.push(mm); row.points++; row.wirePoints = (row.wirePoints || 0) + 1;
        // US-51: every hub this run lands on adds its vertical metres to THIS
        // run's own row, next to this run's own cable and conduit spec. Two
        // circuits sharing one hub each get +1.5m in their own line; the hub's
        // spec is never copied onto the wire and never multiplied by N.
        const vert = hubVerticalForWire(item, hubs);
        if (vert > 0) { row.risers += vert; row.riserVals.push(vert); }
      }
      if (item.type === "riser") { const rr = Number(item.meters) || 0; row.risers += rr; row.riserVals.push(rr); row.points++; row.riserPoints = (row.riserPoints || 0) + 1; }
      wires.set(key, row);
    }
    if (item.type === "rack" || isRackRiserItem(item)) {
      const row = rackRowFor(item);
      const rm = Number(item.meters) || 0;
      if (isRackRiserItem(item)) {
        // Vertical rack = point: its own configured length + one 立上り point.
        row.vertical += rm; row.vVals.push(rm);
        row.risers += 1;
      } else {
        // Dragged rack lines are always horizontal, even legacy vertical data.
        row.horizontal += rm; row.hVals.push(rm);
      }
      if (item.fitting && item.fittingQty) row.fittings.set(item.fitting, (row.fittings.get(item.fitting) || 0) + Number(item.fittingQty));
    }
  }
  // US-47: one shared order for the on-screen table and Excel (both read
  // this function's return value): system -> building -> floor (existing
  // floorRank, empty last) -> zone -> source PDF order -> page -> the
  // table's own key. Text compares in Japanese collation with natural
  // numbers, and empty values sort after non-empty ones within a group.
  const pdfOrder = new Map((state.project.pdfs || []).map((p, i) => [p.id, i]));
  const jaCmp = (a, b) => {
    const av = String(a ?? "").trim(), bv = String(b ?? "").trim();
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;
    return av.localeCompare(bv, "ja", { numeric: true });
  };
  const floorCmp = (a, b) => {
    const av = String(a ?? "").trim(), bv = String(b ?? "").trim();
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;
    return floorRank(av) - floorRank(bv) || jaCmp(av, bv);
  };
  const pdfRank = (id) => pdfOrder.has(id) ? pdfOrder.get(id) : Number.MAX_SAFE_INTEGER;
  const byCommon = (a, b) =>
    jaCmp(a.system, b.system) ||
    jaCmp(a.building, b.building) ||
    floorCmp(a.floor, b.floor) ||
    jaCmp(a.zone, b.zone) ||
    pdfRank(a.pdfId) - pdfRank(b.pdfId) ||
    (Number(a.pageNo) || 0) - (Number(b.pageNo) || 0);
  const numCmp = (a, b) => (Number(a) || 0) - (Number(b) || 0);
  const sortCounts = (a, b) =>
    byCommon(a, b) ||
    jaCmp(a.category, b.category) ||
    jaCmp(a.name, b.name) ||
    jaCmp(a.spec1, b.spec1) ||
    jaCmp(a.spec2, b.spec2) ||
    jaCmp(a.spec3, b.spec3);
  // US-55: the full ordered extras list is the secondary sort key (for a single
  // extra this compares type, size, count in the same order US-47 did).
  const extrasCmp = (a, b) => {
    const ea = a.extras || [], eb = b.extras || [];
    const n = Math.max(ea.length, eb.length);
    for (let i = 0; i < n; i++) {
      const x = ea[i], y = eb[i];
      // No extra at this position sorts after a present one, matching the
      // existing "empty values sort last" rule for type2/size2.
      if (!x || !y) return x ? -1 : y ? 1 : 0;
      const c = jaCmp(x.type, y.type) || jaCmp(x.size, y.size) || numCmp(x.count, y.count);
      if (c) return c;
    }
    return 0;
  };
  const sortWires = (a, b) =>
    byCommon(a, b) ||
    jaCmp(a.side, b.side) ||
    jaCmp(a.circuit, b.circuit) ||
    jaCmp(a.type1, b.type1) ||
    jaCmp(a.size1, b.size1) ||
    numCmp(a.wireCount, b.wireCount) ||
    extrasCmp(a, b) ||
    jaCmp(a.conduit, b.conduit) ||
    numCmp(a.conduitCount, b.conduitCount) ||
    jaCmp(a.method, b.method);
  const sortRacks = (a, b) =>
    byCommon(a, b) ||
    jaCmp(a.spec, b.spec);
  const allCounts = [...counts.values()].sort(sortCounts);
  const allWires = [...wires.values()].sort(sortWires);
  const allRacks = [...racks.values()].sort(sortRacks);
  // US-71 (feature 9): status filter. A wire row may contain both measured
  // runs and vertical risers, so each has its own point counter.
  let outCounts = allCounts, outWires = allWires, outRacks = allRacks;
  if (st === "count") { outWires = []; outRacks = []; }
  else if (st === "wire") { outCounts = []; outRacks = []; outWires = allWires.filter(r => (r.wirePoints || 0) > 0); }
  else if (st === "riser") { outCounts = []; outWires = allWires.filter(r => (r.riserPoints || 0) > 0); outRacks = allRacks.filter(r => (r.risers || 0) > 0); }
  else if (st === "rack") { outCounts = []; outWires = []; }
  return { counts: outCounts, wires: outWires, racks: outRacks };
}
function hiroishoFilterActive() {
  return ($("selectHiroishoSystemFilter")?.value || "__ALL__") !== "__ALL__"
    || ($("selectHiroishoPageFilter")?.value || "__ALL_PAGES__") !== "__ALL_PAGES__"
    || ($("selectHiroishoStatusFilter")?.value || "__ALL__") !== "__ALL__";
}
function totalRow(cols, label) {
  return `<tr class="bg-amber-50 font-bold text-amber-800"><td colspan="${cols - 1}" class="py-2 px-2 text-right">${label}</td><td class="py-2 px-2 text-right"></td></tr>`;
}
function renderHiroishoTable() {
  const data = hiroishoData();
  const filtered = hiroishoFilterActive();
  const countBody = $("hiroishoCountTableBody");
  if (countBody) {
    if (!data.counts.length) {
      countBody.innerHTML = `<tr><td colspan="7" class="py-5 text-center text-gray-400">${filtered ? "ไม่พบรายการที่ตรงกับตัวกรอง" : "ยังไม่มีรายการนับอุปกรณ์"}</td></tr>`;
    } else {
      countBody.innerHTML = data.counts.map(r => `
        <tr class="hover:bg-gray-100">
          <td class="py-1.5 px-2">${escapeHtml(r.system)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.area)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.page)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.category)}</td>
          <td class="py-1.5 px-2 text-gray-900">${escapeHtml(r.name)}</td>
          <td class="py-1.5 px-2">${escapeHtml([r.spec1, r.spec2, r.spec3].filter(Boolean).join(" / "))}</td>
          <td class="py-1.5 px-2 text-right font-bold text-amber-300">${r.qty}</td>
        </tr>`).join("") + totalRow(7, `รวมทั้งสิ้น ${data.counts.reduce((s, r) => s + r.qty, 0)} 個`);
    }
  }
  const wireBody = $("hiroishoWireTableBody");
  if (wireBody) {
    if (!data.wires.length) {
      wireBody.innerHTML = `<tr><td colspan="11" class="py-5 text-center text-gray-400">${filtered ? "ไม่พบรายการที่ตรงกับตัวกรอง" : "ยังไม่มีรายการเดินสาย/ท่อ"}</td></tr>`;
    } else {
      wireBody.innerHTML = data.wires.map(r => `
        <tr class="hover:bg-gray-100">
          <td class="py-1.5 px-1.5">${escapeHtml(r.system)}</td>
          <td class="py-1.5 px-1.5">${escapeHtml(r.side)} ${escapeHtml(r.circuit || "")}</td>
          <td class="py-1.5 px-1.5">${escapeHtml(r.area)}</td>
          <td class="py-1.5 px-1.5">${escapeHtml(r.page)}</td>
          <td class="py-1.5 px-1.5">${escapeHtml(wireSpecLabel(r.type1, r.size1, r.wireCount))}</td>
          <td class="py-1.5 px-1.5 hiroisho-extras-cell"><div class="hiroisho-extras-wrap">${extrasSpecHtml(r.extras)}</div></td>
          <td class="py-1.5 px-1.5">${escapeHtml(conduitSpecLabel(r.conduit, r.conduitCount) || "-")}</td>
          <td class="py-1.5 px-1.5">${escapeHtml(r.method)}</td>
          <td class="py-1.5 px-1.5 text-right text-sky-300">${formatMeters(r.meters)}</td>
          <td class="py-1.5 px-1.5 text-right text-emerald-300">${formatMeters(r.risers)}</td>
          <td class="py-1.5 px-1.5 text-right">${r.points}</td>
        </tr>`).join("") +
        totalRow(11, `รวม ${formatMeters(data.wires.reduce((s, r) => s + r.meters, 0))} m · 立上 ${formatMeters(data.wires.reduce((s, r) => s + r.risers, 0))} m`);
    }
  }
  const rackBody = $("hiroishoRackTableBody");
  if (rackBody) {
    if (!data.racks.length) {
      rackBody.innerHTML = `<tr><td colspan="8" class="py-5 text-center text-gray-400">${filtered ? "ไม่พบรายการที่ตรงกับตัวกรอง" : "ยังไม่มีรายการราง CR/RW"}</td></tr>`;
    } else {
      rackBody.innerHTML = data.racks.map(r => {
        const fit = [...r.fittings.entries()].map(([k, v]) => `${k}x${v}`).join(", ");
        return `<tr class="hover:bg-gray-100">
          <td class="py-1.5 px-2">${escapeHtml(r.system)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.area)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.page)}</td>
          <td class="py-1.5 px-2">${escapeHtml(r.spec)}</td>
          <td class="py-1.5 px-2 text-right text-orange-300">${formatMeters(r.horizontal)}</td>
          <td class="py-1.5 px-2 text-right text-orange-300">${formatMeters(r.vertical)}</td>
          <td class="py-1.5 px-2 text-right">${r.risers}</td>
          <td class="py-1.5 px-2">${escapeHtml(fit || "-")}</td>
        </tr>`;
      }).join("") +
        totalRow(8, `รวม ${formatMeters(data.racks.reduce((s, r) => s + r.horizontal + r.vertical, 0))} m`);
    }
  }
}
// Excel: the total cell is a sum formula of every recorded item (e.g. =5.0+5.0+5.0),
// with one decimal place for lengths. The web table still shows the total number.
function sumFormulaCell(values, decimals) {
  const nums = (values || []).map(v => Number(v) || 0);
  if (!nums.length) return null;
  const fmt = n => decimals ? n.toFixed(decimals) : String(Math.round(n));
  const roundTotal = n => decimals ? Number(n.toFixed(decimals)) : n;
  if (nums.length === 1) return { t: "n", v: roundTotal(nums[0]), z: decimals ? "0.0" : "0" };
  // The total cell must be a real Excel formula (leading "="), and SheetJS
  // only treats a cell as a formula when it has an "f"; set "v" to the
  // computed total so the cached value matches the formula result.
  const total = nums.reduce((a, b) => a + b, 0);
  return { t: "n", v: roundTotal(total), f: "=" + nums.map(fmt).join("+"), z: decimals ? "0.0" : "0" };
}
function setNumFormat(ws, r, c) {
  const addr = XLSX.utils.encode_cell({ r, c });
  if (ws[addr] && typeof ws[addr].v === "number") ws[addr].z = "0.0";
}
function applyOneDecimal(ws, cols) {
  if (!ws || !ws["!ref"]) return;
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) {
    for (const c of cols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && (typeof cell.v === "number" || cell.f)) cell.z = "0.0";
    }
  }
}
// US-55: the community build of SheetJS does not write cell alignment or the
// exact column width back into the .xlsx, so the generated zip is patched in
// memory: column F gets width 44 and every data cell in F gets
// wrapText + vertical top through one extra cell format in styles.xml.
let __xlsxCrcTable = null;
function xlsxCrc32(u8) {
  if (!__xlsxCrcTable) {
    __xlsxCrcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      __xlsxCrcTable[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = __xlsxCrcTable[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
async function patchHiroishoWorkbook(raw) {
  if (typeof DecompressionStream === "undefined") return raw;
  const u8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return raw;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const td = new TextDecoder(), te = new TextEncoder();
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory");
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
    const mtime = dv.getUint16(p + 12, true), mdate = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lo = dv.getUint32(p + 42, true);
    const name = td.decode(u8.subarray(p + 46, p + 46 + nlen));
    const extra = u8.slice(p + 46 + nlen, p + 46 + nlen + elen);
    const comment = u8.slice(p + 46 + nlen + elen, p + 46 + nlen + elen + clen);
    const lnlen = dv.getUint16(lo + 26, true), lelen = dv.getUint16(lo + 28, true);
    const dstart = lo + 30 + lnlen + lelen;
    entries.push({ name, flags: flags & ~0x08, method, mtime, mdate, crc, csize, usize, extra, comment, data: u8.slice(dstart, dstart + csize) });
    p += 46 + nlen + elen + clen;
  }
  const inflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
  let alignStyle = -1;
  for (const e of entries) {
    if (e.name !== "xl/styles.xml" && e.name !== "xl/worksheets/sheet2.xml") continue;
    let txt;
    try {
      const plain = e.method === 0 ? e.data : await inflate(e.data);
      txt = td.decode(plain);
    } catch (_) { continue; }
    if (e.name === "xl/styles.xml") {
      const m = txt.match(/<cellXfs count="(\d+)">/);
      if (m && txt.includes("</cellXfs>")) {
        alignStyle = Number(m[1]);
        txt = txt.replace(`<cellXfs count="${alignStyle}">`, `<cellXfs count="${alignStyle + 1}">`)
          .replace("</cellXfs>", `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>`);
      }
    } else if (alignStyle >= 0 && txt.includes("電線仕様2")) {
      // Column F width is set through SheetJS wch:44 (the library maps it to
      // its own Excel width and reads it back as wch 44). Here we only add the
      // wrap/top cell format to every data cell in column F (F2, F3, ...).
      txt = txt.replace(/<c r="F(\d+)"([^>]*)>/g, (all, rowNo, attrs) => {
        if (Number(rowNo) < 2) return all;
        const clean = attrs.replace(/\s+s="\d+"/g, "");
        return `<c r="F${rowNo}"${clean} s="${alignStyle}">`;
      });
    } else continue;
    e.data = te.encode(txt);
    e.method = 0; e.crc = xlsxCrc32(e.data); e.csize = e.data.length; e.usize = e.data.length;
  }
  // Rebuild the zip: local headers, data, central directory, end record.
  const chunks = [];
  const central = [];
  let offset = 0;
  const w16 = (arr, v) => { arr.push(v & 0xFF, (v >>> 8) & 0xFF); };
  const w32 = (arr, v) => { arr.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF); };
  for (const e of entries) {
    const nameB = te.encode(e.name);
    const lh = [0x50, 0x4B, 0x03, 0x04];
    w16(lh, 20); w16(lh, e.flags); w16(lh, e.method); w16(lh, e.mtime); w16(lh, e.mdate);
    w32(lh, e.crc); w32(lh, e.csize); w32(lh, e.usize); w16(lh, nameB.length); w16(lh, e.extra.length);
    chunks.push(new Uint8Array(lh), nameB, e.extra, e.data);
    const ch = [0x50, 0x4B, 0x01, 0x02];
    w16(ch, 20); w16(ch, 20); w16(ch, e.flags); w16(ch, e.method); w16(ch, e.mtime); w16(ch, e.mdate);
    w32(ch, e.crc); w32(ch, e.csize); w32(ch, e.usize); w16(ch, nameB.length); w16(ch, e.extra.length); w16(ch, e.comment.length);
    w16(ch, 0); w16(ch, 0); w32(ch, 0); w32(ch, offset);
    central.push(new Uint8Array(ch), nameB, e.extra, e.comment);
    offset += lh.length + nameB.length + e.extra.length + e.data.length;
  }
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = [0x50, 0x4B, 0x05, 0x06];
  w16(end, 0); w16(end, 0); w16(end, entries.length); w16(end, entries.length);
  w32(end, centralSize); w32(end, offset); w16(end, 0);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of [...chunks, ...central, new Uint8Array(end)]) { out.set(c, pos); pos += c.length; }
  return out;
}
function exportExcel(opts = {}) {
  // Called with { all: true } by Export All so quick filters never trim the
  // batch workbook. A normal click passes a MouseEvent without .all.
  const data = hiroishoData(opts && opts.all === true ? { all: true } : {});
  const wb = XLSX.utils.book_new();

  const countAoa = [["ระบบ", "棟/階/区分け", "หน้า PDF", "工種", "名称", "仕様1 / 2 / 3", "รวม (個)"]];
  data.counts.forEach(r => countAoa.push([r.system, r.area, Number(r.page), r.category, r.name, [r.spec1, r.spec2, r.spec3].filter(Boolean).join(" / "), r.qty]));
  countAoa.push(["", "", "", "", "", "รวมทั้งสิ้น", data.counts.reduce((s, r) => s + r.qty, 0)]);
  const ws1 = XLSX.utils.aoa_to_sheet(countAoa);
  data.counts.forEach((r, i) => { const cell = sumFormulaCell(r.values, 0); if (cell) ws1[XLSX.utils.encode_cell({ r: i + 1, c: 6 })] = cell; });
  ws1["!cols"] = [{ wch: 10 }, { wch: 18 }, { wch: 22 }, { wch: 14 }, { wch: 22 }, { wch: 30 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, ws1, "個数");

  const wireAoa = [["ระบบ", "区分/回路", "棟/階/区分け", "หน้า PDF", "電線仕様1", "電線仕様2", "配管仕様", "配線・配管方法", "実測長(m)", "立上り(m)", "箇所"]];
  data.wires.forEach(r => wireAoa.push([r.system, [r.side, r.circuit].filter(Boolean).join(" "), r.area, Number(r.page), wireSpecLabel(r.type1, r.size1, r.wireCount), extrasSpecLabel(r.extras), conduitSpecLabel(r.conduit, r.conduitCount), r.method, Number(formatMeters(r.meters)), Number(formatMeters(r.risers)), r.points]));
  wireAoa.push(["", "", "", "", "", "", "", "รวม", Number(formatMeters(data.wires.reduce((s, r) => s + r.meters, 0))), Number(formatMeters(data.wires.reduce((s, r) => s + r.risers, 0))), data.wires.reduce((s, r) => s + r.points, 0)]);
  const ws2 = XLSX.utils.aoa_to_sheet(wireAoa);
  data.wires.forEach((r, i) => {
    setNumFormat(ws2, i + 1, 8); setNumFormat(ws2, i + 1, 9);
    const mCell = sumFormulaCell(r.metersVals, 1); if (mCell) ws2[XLSX.utils.encode_cell({ r: i + 1, c: 8 })] = mCell;
    const rCell = sumFormulaCell(r.riserVals, 1); if (rCell) ws2[XLSX.utils.encode_cell({ r: i + 1, c: 9 })] = rCell;
    // US-55: column F (電線仕様2) is 44 wch, wraps, and sits at the top; the
    // row height stays automatic so long extra lists are never clipped.
    const fCell = ws2[XLSX.utils.encode_cell({ r: i + 1, c: 5 })];
    if (fCell) fCell.s = { alignment: { wrapText: true, vertical: "top" } };
  });
  ws2["!cols"] = Array.from({ length: 11 }, (_, i) => ({ wch: i === 5 ? 44 : i === 7 ? 18 : 12 }));
  XLSX.utils.book_append_sheet(wb, ws2, "ケーブル");

  const rackAoa = [["ระบบ", "棟/階/区分け", "หน้า PDF", "ラック種別", "水平長(m)", "垂直長(m)", "立上り箇所", "継手"]];
  data.racks.forEach(r => rackAoa.push([r.system, r.area, Number(r.page), r.spec, Number(formatMeters(r.horizontal)), Number(formatMeters(r.vertical)), r.risers, [...r.fittings.entries()].map(([k, v]) => `${k}x${v}`).join(", ")]));
  rackAoa.push(["", "", "", "รวม", Number(formatMeters(data.racks.reduce((s, r) => s + r.horizontal, 0))), Number(formatMeters(data.racks.reduce((s, r) => s + r.vertical, 0))), 0, ""]);
  const ws3 = XLSX.utils.aoa_to_sheet(rackAoa);
  data.racks.forEach((r, i) => {
    setNumFormat(ws3, i + 1, 4); setNumFormat(ws3, i + 1, 5);
    const hCell = sumFormulaCell(r.hVals, 1); if (hCell) ws3[XLSX.utils.encode_cell({ r: i + 1, c: 4 })] = hCell;
    const vCell = sumFormulaCell(r.vVals, 1); if (vCell) ws3[XLSX.utils.encode_cell({ r: i + 1, c: 5 })] = vCell;
  });
  ws3["!cols"] = [{ wch: 10 }, { wch: 18 }, { wch: 22 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 26 }];
  XLSX.utils.book_append_sheet(wb, ws3, "ラック");
  // Item 12: every number in the workbook shows one decimal place.
  // Apply 0.0 format to ALL columns in each sheet
  const ws1Cols = [];
  for (let i = 0; i < 7; i++) ws1Cols.push(i);
  const ws2Cols = [];
  for (let i = 0; i < 11; i++) ws2Cols.push(i);
  const ws3Cols = [];
  for (let i = 0; i < 8; i++) ws3Cols.push(i);
  applyOneDecimal(ws1, ws1Cols);
  applyOneDecimal(ws2, ws2Cols);
  applyOneDecimal(ws3, ws3Cols);
  const safe = (state.project.name || "hiroisho").replace(/[\\/:*?"<>|]/g, "_");
  const fileName = `${safe}_ตารางสรุป.xlsx`;
  let raw;
  try { raw = XLSX.write(wb, { bookType: "xlsx", type: "array" }); }
  catch (_) { XLSX.writeFile(wb, fileName); showToast("สร้างไฟล์ Excel แล้ว", "success"); return; }
  const finish = (bytes) => {
    const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast("สร้างไฟล์ Excel แล้ว", "success");
  };
  patchHiroishoWorkbook(raw).then(finish).catch(() => finish(raw));
}
// US-71 (feature 2): one click = one unfiltered Excel workbook + one PDF that
// merges every marked page from every source PDF. Both builders reuse the
// existing exporters so there is a single definition of each file.
let hiroishoExportAllBusy = false;
async function exportAllHiroisho() {
  if (hiroishoExportAllBusy) return;
  hiroishoExportAllBusy = true;
  const btn = $("btnExportAllHiroisho");
  const originalHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.classList.add("opacity-60", "cursor-wait");
    btn.textContent = "กำลังสร้าง Excel + PDF...";
  }
  try {
    let pdfFile = null;
    if (state.project.pdfs.length) {
      if (!window.PDFLib) { showToast("pdf-lib ยังโหลดไม่เสร็จ", "error"); return; }
      showToast("กำลังสร้าง Excel + PDF ทุกหน้า...", "info");
      pdfFile = await buildCombinedPdfFile();
    }
    if (pdfFile) downloadBlob(pdfFile.blob, pdfFile.name);
    exportExcel({ all: true });
    if (pdfFile) showToast(`Export All แล้ว: Excel + PDF ${pdfFile.pageCount} หน้า`, "success");
    else if (!state.project.pdfs.length) showToast("Export Excel แล้ว (ยังไม่มีไฟล์ PDF สำหรับ PDF รวม)", "info");
    else showToast("Export Excel แล้ว แต่ไม่มีหน้าที่มี Mark สำหรับ PDF", "warn");
  } catch (e) {
    console.error(e);
    showToast("Export All ไม่สำเร็จ: " + e.message, "error");
  } finally {
    hiroishoExportAllBusy = false;
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("opacity-60", "cursor-wait");
      btn.innerHTML = originalHtml;
      if (window.lucide?.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
    }
  }
}
// US-46: one definition of "marked page" and one overlay raster builder,
// shared by the per-page export and the combined all-pages export so the
// two files can never drift apart in what they include or how they look.
function markedPagesFor(pdf, maxN) {
  const markedPages = [];
  for (let n = 1; n <= maxN; n++) {
    // A page counts as marked when it carries a marker or an annotation:
    // any layer the export draws.
    // US-59: a guide never reaches an export, so it must not mark a page either
    // (a page carrying only a guide stays unmarked, exactly like no guide).
    const hasMarker = state.project.items.some(i => i.type !== "guide" && i.pdfId === pdf.id && Number(i.page) === n);
    const hasAnnot = state.project.annotations.some(a => a.pdfId === pdf.id && Number(a.page) === n);
    if (hasMarker || hasAnnot) markedPages.push(n);
  }
  return markedPages;
}
async function renderMarkedPagePng(pdf, pdfjsDoc, n) {
  const items = state.project.items.filter(i => i.pdfId === pdf.id && Number(i.page) === n);
  const pdfjsPage = await pdfjsDoc.getPage(n);
  const vp = pdfjsPage.getViewport({ scale: 1 });
  // US-27: target ~4x raster (288 DPI effective) so text, lines and count
  // points stay crisp in print and at high zoom, capped by total pixels
  // and canvas side so A-series sheets stay within safe limits. The same
  // drawPageLayers() renderer is used, so layout stays 0px-delta vs screen.
  const EXPORT_MAX_PX = 64000000, EXPORT_MAX_SIDE = 16000;
  let overlayScale = Math.min(4,
    Math.sqrt(EXPORT_MAX_PX / Math.max(1, vp.width * vp.height)),
    EXPORT_MAX_SIDE / Math.max(1, Math.max(vp.width, vp.height)));
  // Rounding the canvas dimensions can push the pixel count just over
  // EXPORT_MAX_PX (or a side past EXPORT_MAX_SIDE); pull the scale back
  // until the rounded canvas satisfies both caps.
  for (;;) {
    const cw0 = Math.round(vp.width * overlayScale);
    const ch0 = Math.round(vp.height * overlayScale);
    if (cw0 * ch0 <= EXPORT_MAX_PX && cw0 <= EXPORT_MAX_SIDE && ch0 <= EXPORT_MAX_SIDE) break;
    overlayScale = Math.max(0, overlayScale * 0.999);
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(vp.width * overlayScale);
  canvas.height = Math.round(vp.height * overlayScale);
  const ctx = canvas.getContext("2d");
  // Comments load lazily for the page on screen; the export needs its own
  // page loaded or the callouts would be missing from the sheet.
  await loadPageComments(pdf.id, n);
  drawItemsToContext(ctx, items, vp.width, vp.height, overlayScale, { pdfId: pdf.id, page: n });
  const png = await new Promise(res => canvas.toBlob(res, "image/png"));
  const pngBytes = new Uint8Array(await png.arrayBuffer());
  canvas.width = canvas.height = 0; // release the (now larger) raster promptly
  return pngBytes;
}
async function buildMarkedPdfFiles() {
  const { PDFDocument } = PDFLib;
  const files = [];
  const usedNames = new Map();
  for (const pdf of state.project.pdfs) {
    await loadPdfFromIdbIfNeeded(pdf);
    const bytes = await pdfBytes(pdf);
    if (!bytes) continue;
    const srcDoc = await PDFDocument.load(bytes);
    const pages = srcDoc.getPages();
    const maxN = Math.min(pages.length, pdf.pageCount || pages.length);
    const markedPages = markedPagesFor(pdf, maxN);
    if (!markedPages.length) continue;
    const pdfjsDoc = await getPdfDoc(pdf);
    for (const n of markedPages) {
      const outDoc = await PDFDocument.create();
      const [copied] = await outDoc.copyPages(srcDoc, [n - 1]);
      outDoc.addPage(copied);
      const pngBytes = await renderMarkedPagePng(pdf, pdfjsDoc, n);
      const img = await outDoc.embedPng(pngBytes);
      const page = outDoc.getPages()[0];
      const { width, height } = page.getSize();
      page.drawImage(img, { x: 0, y: 0, width, height });
      const out = await outDoc.save();
      const seen = usedNames.get(n) || 0;
      usedNames.set(n, seen + 1);
      const name = seen ? `${n} (${seen + 1}).pdf` : `${n}.pdf`;
      files.push({ name, blob: new Blob([out], { type: "application/pdf" }) });
    }
  }
  return files;
}
async function exportOverlayPdf() {
  if (!window.PDFLib) { showToast("pdf-lib ยังโหลดไม่เสร็จ", "error"); return; }
  const pdfs = state.project.pdfs;
  if (!pdfs.length) { showToast("ยังไม่มีไฟล์ PDF", "warn"); return; }
  showToast("กำลังสร้าง PDF แยกหน้า...", "info");
  try {
    const files = await buildMarkedPdfFiles();
    if (!files.length) { showToast("ยังไม่มีหน้าที่มี Mark ให้ Export", "warn"); return; }
    for (const f of files) downloadBlob(f.blob, f.name);
    showToast(`Export PDF แยกหน้าแล้ว ${files.length} ไฟล์ (ชื่อตามเลขหน้า)`, "success");
  } catch (e) {
    console.error(e);
    showToast("Export PDF ไม่สำเร็จ: " + e.message, "error");
  }
}
// US-46: every marked page from every source PDF, in order (source file
// order, then page number), merged into ONE pdf-lib document. Each copied
// page keeps its own source size and gets the same overlay raster the
// per-page export draws. Pages are rendered and embedded one at a time so
// a large project never holds every raster in memory at once.
async function buildCombinedPdfFile() {
  const { PDFDocument } = PDFLib;
  const outDoc = await PDFDocument.create();
  let pageCount = 0;
  for (const pdf of state.project.pdfs) {
    await loadPdfFromIdbIfNeeded(pdf);
    const bytes = await pdfBytes(pdf);
    if (!bytes) continue;
    const srcDoc = await PDFDocument.load(bytes);
    const pages = srcDoc.getPages();
    const maxN = Math.min(pages.length, pdf.pageCount || pages.length);
    const markedPages = markedPagesFor(pdf, maxN);
    if (!markedPages.length) continue;
    const pdfjsDoc = await getPdfDoc(pdf);
    for (const n of markedPages) {
      const [copied] = await outDoc.copyPages(srcDoc, [n - 1]);
      outDoc.addPage(copied);
      const pngBytes = await renderMarkedPagePng(pdf, pdfjsDoc, n);
      const img = await outDoc.embedPng(pngBytes);
      const page = outDoc.getPage(pageCount);
      const { width, height } = page.getSize();
      page.drawImage(img, { x: 0, y: 0, width, height });
      pageCount++;
    }
  }
  if (!pageCount) return null;
  const out = await outDoc.save();
  const safe = (state.project.name || "hiroisho").replace(/[\\/:*?"<>|]/g, "_");
  return { name: `${safe}_all_pages.pdf`, blob: new Blob([out], { type: "application/pdf" }), pageCount };
}
async function exportCombinedPdf() {
  if (!window.PDFLib) { showToast("pdf-lib ยังโหลดไม่เสร็จ", "error"); return; }
  if (!state.project.pdfs.length) { showToast("ยังไม่มีไฟล์ PDF", "warn"); return; }
  showToast("กำลังสร้าง PDF รวมทุกหน้า...", "info");
  try {
    const file = await buildCombinedPdfFile();
    if (!file) { showToast("ยังไม่มีหน้าที่มี Mark ให้ Export", "warn"); return; }
    downloadBlob(file.blob, file.name);
    showToast(`Export PDF รวมทุกหน้าแล้ว ${file.pageCount} หน้า (${file.name})`, "success");
  } catch (e) {
    console.error(e);
    showToast("Export PDF ไม่สำเร็จ: " + e.message, "error");
  }
}
// One renderer for both the screen and the exported PDF.
//
// These used to be two separate drawing routines: drawOverlayNow for the
// screen and drawItemsToContext for the PDF. The export copy drifted, and in
// the end it only drew markers, so annotations and review comments were
// missing from every exported sheet. Both paths now call this function, so a
// change here shows up in the PDF automatically.
//
// ctx       target 2d context
// reg       visible page region in page pixels
// opts.scale raster scale of the target (export uses 2-3x)
// opts.includeComments draw PDF review remarks
function drawPageLayers(ctx, reg, opts = {}) {
  const includeComments = opts.includeComments !== false;
  // drawItemsToContext sets state.baseW/baseH to the page size only for the
  // duration of this call. drawComments needs them (it maps its normalised
  // coordinates with toBase), so the page size has to be captured here rather
  // than measured from state: it used to be read from state, which is 0 when
  // no PDF is open and was already restored for some callers. That is why a
  // PDF review comment showed on screen but never in the exported file.
  const pageW = Number(state.baseW) || (reg && reg.w) || 0;
  const pageH = Number(state.baseH) || (reg && reg.h) || 0;
  const oldW = state.baseW, oldH = state.baseH;
  ctx.save();
  ctx.textBaseline = "middle";
  const items = opts.items || pageItems();
  for (const item of items) {
    // US-59: EVERY export path funnels through here, so this single guard keeps
    // guides out of per-page PDF, combined PDF and any raster export even while
    // the guide layer is on or a guide is selected/armed.
    if (item && item.type === "guide") continue;
    if (opts.cull !== false && !itemInRegion(item, reg)) continue;
    drawMarkerItem(ctx, item, opts.showSelection === true);
  }
  ctx.restore();
  // Markup goes above the counted markers, exactly as on screen.
  drawAnnotations(ctx, reg, { cull: opts.cull !== false, page: opts.page });
  if (includeComments) {
    if (!state.baseW) state.baseW = pageW;
    if (!state.baseH) state.baseH = pageH;
    drawComments(ctx, reg, { cull: opts.cull !== false, pdfId: opts.pdfId, page: opts.page });
    state.baseW = oldW;
    state.baseH = oldH;
  }
}
function drawItemsToContext(ctx, items, w, h, scale, pageOpts = {}) {
  // The transform is applied first, so the clear rectangle must be expressed in
  // device pixels or it wipes only 1/scale of the page (at scale 1 it cleared
  // 842x595 device pixels after scaling, i.e. the whole canvas was scaled but
  // the clear was also scaled, leaving the previous frame on high-DPI sheets).
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const oldW = state.baseW, oldH = state.baseH, oldPdf = state.project.activePdfId;
  state.baseW = w; state.baseH = h;
  try {
    // With baseW/baseH set to the page size, a full-page region drawn at the
    // page grid is exactly the on-screen result, just at higher resolution.
    const reg = { x0: 0, y0: 0, w, h, s: 1, sharp: true };
    drawPageLayers(ctx, reg, {
      items, cull: false, showSelection: false, includeComments: true,
      pdfId: pageOpts.pdfId, page: pageOpts.page
    });
  } finally {
    state.baseW = oldW; state.baseH = oldH;
    state.project.activePdfId = oldPdf;
  }
}
/* ------------------------------------------------------------------ *
 * 13. Project files (.hiroisho.json)
 * ------------------------------------------------------------------ */
async function buildProjectExport({ includePdfs = true } = {}) {
  // Drops the cached drawing bytes (pdf.__bytes, tens of MB per sheet) while
  // copying. Without this the deep copy turned a multi-megabyte Uint8Array
  // into a plain object on every save, which took seconds of main-thread time
  // even though the bytes were thrown away a few lines later.
  const data = JSON.parse(JSON.stringify(state.project, (key, value) => {
    if (key === "__bytes" || key === "data") return undefined;
    return value;
  }));
  data.exportedAt = new Date().toISOString();
  data.pdfs = [];
  for (const pdf of state.project.pdfs) {
    const meta = {
      id: pdf.id, name: pdf.name, pageCount: pdf.pageCount, rev: pdf.rev || 0,
      scales: pdf.scales || {}, pageFloors: pdf.pageFloors || {},
      // US-71: per-page view presets and background-image metadata travel
      // with the project JSON. (Blobs stay in IndexedDB on this device.)
      zoomPresets: pdf.zoomPresets || {}, bgImages: pdf.bgImages || {}
    };
    // Drive auto-save sends the drawing list without the drawing bytes.
    // Encoding every PDF to base64 on every auto-save blocked the main thread
    // for ~450 ms per save; the drawings themselves do not change while the
    // user is placing markers.
    if (includePdfs) {
      await loadPdfFromIdbIfNeeded(pdf);
      const bytes = await pdfBytes(pdf);
      meta.data = bytes ? b64FromBytes(bytes) : "";
    }
    data.pdfs.push(meta);
  }
  data.masterDb = JSON.parse(JSON.stringify(state.masterDb));
  return data;
}
async function saveProjectJson() {
  persistProject();
  try {
    // If Google Drive is connected, save to the cloud immediately (do not wait for auto-save),
    // then also download the file for the next session.
    if (driveReady()) await saveToDrive(false);
    const data = await buildProjectExport();
    const safe = (state.project.name || "hiroisho").replace(/[\\/:*?"<>|]/g, "_");
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${safe}.hiroisho.json`);
    showToast("บันทึกไฟล์โปรเจกต์แล้ว", "success");
  } catch (e) {
    showToast("บันทึกไม่สำเร็จ: " + e.message, "error");
  }
}
async function importProjectFile(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || typeof data !== "object") throw new Error("ไฟล์ไม่ถูกต้อง");
    const pdfs = Array.isArray(data.pdfs) ? data.pdfs : [];
    for (const pdf of pdfs) {
      if (pdf.data) {
        const bytes = bytesFromB64(pdf.data);
        delete pdf.data;
        pdf.__bytes = bytes;
        await idbPutPdf(pdf.id, bytes);
      }
    }
    if (data.masterDb) {
      state.masterDb = { ...state.masterDb, ...data.masterDb };
      writeJSON("hiroisho_master_db", state.masterDb);
    }
    data.pdfs = pdfs;
    data.__importedAt = Date.now();
    state.project = { ...freshProject(), ...data };
    state.project.areas = { buildings: [], floors: [], zones: [], ...(data.areas || {}) };
    state.project.activeArea = { building: "", floor: "", zone: "", ...(data.activeArea || {}) };
    state.project.items = normalizeCountItemShapes(Array.isArray(data.items) ? data.items : []);
    // Keep the latest browser-wide tag plate opacity instead of an imported
    // project's stale copy, then mirror it into the imported project.
    state.project.tagPlateAlpha = state.tagPlateAlpha;
    syncTagPlateUI();
    state.pdfDocs.clear();
    clearPdfResourceDiagnostics();
    state.selectedId = null;
    state.history.undo = []; state.history.redo = [];
    persistProject();
    closeModal("modalProjects");
    refreshProjectUI();
    rebuildPdfSelect();
    await renderPdfPage(false);
    renderAll();
    showToast(`นำเข้าโครงการ "${state.project.name}" สำเร็จ`, "success");
  } catch (e) {
    console.error(e);
    showToast("นำเข้าไม่สำเร็จ: " + e.message, "error");
  }
}

/* ------------------------------------------------------------------ *
 * 14. Google Drive
 * ------------------------------------------------------------------ */
const GD_CLIENT_ID = "797549581309-r114d80ps7ja0kecsq1vejc6p6esoe69.apps.googleusercontent.com";
const GD_FOLDER_ID = "1OPc5GK2wM3lK3TaRuvfdUzqnBlOxIZhT";
function loadDriveConfig() {
  state.drive.clientId = localStorage.getItem("gdrive_client_id") || GD_CLIENT_ID;
  state.drive.folderId = localStorage.getItem("gdrive_folder_id") || GD_FOLDER_ID;
  const ci = $("inputGDriveClientId");
  const fi = $("inputGDriveFolderId");
  if (ci) ci.value = state.drive.clientId;
  if (fi) fi.value = state.drive.folderId;
  const hint = $("currentOriginHint");
  if (hint) hint.textContent = location.origin;
  const auto = $("chkGDriveAutoSave");
  // Auto-save is on by default for anyone connected to Drive; only an explicit "0" turns it off.
  if (auto) auto.checked = localStorage.getItem("gdrive_autosave") !== "0";
}
function saveDriveConfig() {
  state.drive.clientId = $("inputGDriveClientId").value.trim() || GD_CLIENT_ID;
  state.drive.folderId = $("inputGDriveFolderId").value.trim();
  localStorage.setItem("gdrive_client_id", state.drive.clientId);
  localStorage.setItem("gdrive_folder_id", state.drive.folderId);
  $("gdriveConfigPanel")?.classList.add("hidden");
  $("gdriveConnectedArea")?.classList.remove("hidden");
  $("gdriveConnectBtnText") && ($("gdriveConnectBtnText").textContent = "เชื่อมต่อ Google Drive");
  showToast("บันทึกการตั้งค่า Google Drive แล้ว", "success");
}
async function waitForGoogle(timeout = 8000) {
  const start = Date.now();
  while (!(window.google?.accounts?.oauth2)) {
    if (Date.now() - start > timeout) throw new Error("โหลด Google Identity ไม่สำเร็จ (อาจถูกบล็อก)");
    await new Promise(r => setTimeout(r, 200));
  }
}
async function connectGoogleDrive() {
  const btnText = $("gdriveConnectBtnText");
  if (!state.drive.clientId) {
    $("gdriveConfigPanel")?.classList.remove("hidden");
    $("inputGDriveClientId")?.focus();
    showToast("กรุณาตั้งค่า Client ID ของ Google Drive ก่อนเชื่อมต่อ", "warn");
    return;
  }
  try {
    if (btnText) btnText.textContent = "กำลังเชื่อมต่อ...";
    await waitForGoogle();
    const token = await new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: state.drive.clientId,
        scope: "https://www.googleapis.com/auth/drive",
        callback: (resp) => {
          if (resp && resp.access_token) resolve(resp);
          else reject(new Error(resp?.error_description || resp?.error || "ไม่ได้รับอนุญาต"));
        },
        error_callback: (err) => reject(new Error(err?.message || "Google ปฏิเสธการเชื่อมต่อ (ตรวจ Authorized Origin)")),
      });
      client.requestAccessToken({ prompt: "consent" });
    });
    state.drive.token = token.access_token;
    state.drive.expiresAt = Date.now() + (Number(token.expires_in || 3600) - 60) * 1000;
    $("gdriveConnectedArea")?.classList.remove("hidden");
    $("gdriveConfigPanel")?.classList.add("hidden");
    const label = $("gdriveStatusLabel");
    if (label) label.textContent = "🟢 เชื่อมต่อ Google Drive แล้ว";
    showToast("เชื่อมต่อ Google Drive สำเร็จ", "success");
    await listDriveProjects();
  } catch (e) {
    console.error(e);
    const label = $("gdriveStatusLabel");
    if (label) label.textContent = "🔴 เชื่อมต่อไม่สำเร็จ: " + e.message;
    showToast("เชื่อมต่อ Drive ไม่สำเร็จ: " + e.message, "error");
  } finally {
    if (btnText) btnText.textContent = "เชื่อมต่อ Google Drive";
  }
}
function driveReady() {
  return state.drive.token && Date.now() < state.drive.expiresAt;
}
const DRIVE_TIMEOUT_MS = 30000;

async function driveFetch(url, options = {}) {
  if (!driveReady()) throw new Error("token หมดอายุ กรุณากดเชื่อมต่อ Google Drive ใหม่");
  // Without a deadline a stalled connection left the request pending for
  // minutes while the auto-save tick kept firing more of them at the same file.
  const ctrl = new AbortController();
  const killer = setTimeout(() => ctrl.abort(), DRIVE_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      ...options,
      signal: ctrl.signal,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${state.drive.token}` }
    });
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(`Drive ไม่ตอบสนองภายใน ${DRIVE_TIMEOUT_MS / 1000} วินาที`);
    throw err;
  } finally {
    clearTimeout(killer);
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); msg = j.error?.message || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res;
}
// Drive returns at most `pageSize` files per request and hands back a
// nextPageToken for the rest. The old code asked for 50 and never followed the
// token, so every file past the 50th silently vanished from the list.
const DRIVE_PAGE_SIZE = 1000;   // Drive's maximum for files.list
const DRIVE_MAX_FILES = 5000;   // stop a runaway loop on a huge shared drive
async function fetchAllDriveFiles(folderId) {
  const q = folderId ? `'${folderId}' in parents and trashed=false` : "trashed=false";
  const all = [];
  let pageToken = "";
  let guard = 0;
  do {
    const url = "https://www.googleapis.com/drive/v3/files" +
      `?q=${encodeURIComponent(q)}` +
      "&fields=nextPageToken,files(id,name,size,modifiedTime)" +
      "&orderBy=modifiedTime desc" +
      `&pageSize=${DRIVE_PAGE_SIZE}` +
      "&supportsAllDrives=true&includeItemsFromAllDrives=true" +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
    const json = await (await driveFetch(url)).json();
    if (Array.isArray(json.files)) all.push(...json.files);
    pageToken = json.nextPageToken || "";
  } while (pageToken && all.length < DRIVE_MAX_FILES && ++guard < 50);
  return all;
}
// One cached formatter instead of building a new one per row (68 ms per 500
// rows became 1.5 ms), plus event delegation instead of one listener per button.
let driveDateFormatter = null;
function formatDriveDate(iso) {
  if (!iso) return "—";
  try {
    if (!driveDateFormatter) {
      driveDateFormatter = new Intl.DateTimeFormat("th-TH", { dateStyle: "short", timeStyle: "short" });
    }
    return driveDateFormatter.format(new Date(iso));
  } catch (_) {
    return new Date(iso).toLocaleString("th-TH");
  }
}
function wireDriveTableActions(body) {
  if (!body || body.dataset.wired === "1") return;
  body.dataset.wired = "1";
  body.addEventListener("click", (e) => {
    const openBtn = e.target.closest("[data-drive-open]");
    if (openBtn) { openDriveProject(openBtn.dataset.driveOpen); return; }
    const delBtn = e.target.closest("[data-drive-del]");
    if (delBtn) { deleteDriveProject(delBtn.dataset.driveDel); }
  });
}
async function listDriveProjects() {
  if (!driveReady()) { showToast("กรุณาเชื่อมต่อ Google Drive ก่อน", "warn"); return; }
  const body = $("gdriveProjectsTableBody");
  try {
    state.drive.files = await fetchAllDriveFiles(state.drive.folderId);
    if (body) {
      body.innerHTML = state.drive.files.length
        ? state.drive.files.map(f => `
          <tr class="hover:bg-gray-100">
            <td class="py-2 px-3 text-gray-900">${escapeHtml(f.name)}</td>
            <td class="py-2 px-3 text-center text-gray-400">${f.size ? (Number(f.size) / 1024).toFixed(0) + " KB" : "—"}</td>
            <td class="py-2 px-3 text-gray-400">${formatDriveDate(f.modifiedTime)}</td>
            <td class="py-2 px-3 text-right whitespace-nowrap"><button type="button" class="px-2 py-1 rounded bg-sky-700 hover:bg-sky-800 text-white inline-flex items-center gap-1" data-drive-open="${f.id}"><i data-lucide="folder-open" class="w-3 h-3"></i>เปิด</button> <button type="button" class="px-2 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white inline-flex items-center gap-1" data-drive-del="${f.id}" title="ลบไฟล์บน Drive"><i data-lucide="trash-2" class="w-3 h-3"></i>ลบ</button></td>
          </tr>`).join("")
        : `<tr><td colspan="4" class="py-4 text-center text-gray-500">ไม่พบไฟล์โครงการในโฟลเดอร์นี้</td></tr>`;
      wireDriveTableActions(body);
      if (window.lucide?.createIcons) window.lucide.createIcons();
    }
    showToast(`พบโครงการบน Drive ${state.drive.files.length} ไฟล์`, "success");
  } catch (e) {
    if (body) body.innerHTML = `<tr><td colspan="4" class="py-4 text-center text-rose-400">${escapeHtml(e.message)}</td></tr>`;
    showToast("โหลดรายการ Drive ไม่สำเร็จ: " + e.message, "error");
  }
}
function driveMetadata(name, folderId, existingId = null) {
  const meta = { name, mimeType: "application/json" };
  if (!existingId && folderId) meta.parents = [folderId];
  return meta;
}
async function uploadDriveProject(existingId, filename, content) {
  if (!driveReady()) throw new Error("token หมดอายุ");
  const folder = state.drive.folderId;
  const boundary = "hiroisho_" + Math.random().toString(36).slice(2);
  const meta = driveMetadata(filename, folder, existingId);
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingId)}?uploadType=multipart&supportsAllDrives=true`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true`;
  const res = await driveFetch(url, {
    method: existingId ? "PATCH" : "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body
  });
  return await res.json();
}
// Cheap fingerprint of everything that goes into the Drive file. Used to skip
// an upload when nothing has actually changed.
function drivePayloadHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}
let lastDriveHash = "";
// Cheap fingerprint of only the fields the user can change. Built without the
// deep copy so an auto-save with nothing to send costs almost nothing; it used
// to build the whole payload every 3 minutes just to discover it was identical.
function driveChangeHash() {
  const p = state.project;
  return drivePayloadHash(JSON.stringify({
    items: p.items || [],
    annotations: p.annotations || [],
    areas: p.areas || null,
    activeArea: p.activeArea || null,
    name: p.name || "",
    settings: p.settings || null,
    masterDb: state.masterDb || null
  }));
}
let lastDriveQuickHash = "";
let driveSaveInFlight = null;
let driveSaveQueued = false;

async function saveToDrive(silent = false) {
  if (!driveReady()) {
    if (!silent) {
      showToast("กรุณาเชื่อมต่อ Google Drive ก่อน", "warn");
      if ($("gdriveConnectedArea")?.classList.contains("hidden")) $("gdriveConnectedArea")?.classList.remove("hidden");
    }
    return;
  }
  // One upload at a time against a single Drive file. Four triggers landing
  // together (the 180 s tick, a tab switch, a manual save) used to start four
  // concurrent uploads of the same file, which is what made the page stall.
  // Triggers that arrive during a save are queued, not dropped, so nothing is
  // lost: they run once, right after the current upload finishes.
  if (driveSaveInFlight) {
    driveSaveQueued = true;
    if (!silent) showToast("กำลังเซฟอยู่ ระบบจะเซฟต่อให้ทันที", "info");
    return driveSaveInFlight;
  }
  driveSaveInFlight = (async () => {
    try {
      await runDriveSave(silent);
    } finally {
      driveSaveInFlight = null;
      if (driveSaveQueued) {
        driveSaveQueued = false;
        // Deferred so the caller's stack can unwind before the next upload.
        setTimeout(() => { if (driveReady()) saveToDrive(true); }, 0);
      }
    }
  })();
  return driveSaveInFlight;
}

async function runDriveSave(silent = false) {
  try {
    if (!silent) showToast("กำลังอัปโหลดขึ้น Google Drive...", "info");
    // Auto-save with no real change: stop here, before building anything.
    const quickHash = driveChangeHash();
    if (silent && quickHash === lastDriveQuickHash && state.project.driveFileId) return;
    lastDriveQuickHash = quickHash;
    // Auto-save (silent) sends the project without the drawing bytes: that is
    // what used to block the page for ~450 ms and push 43 MB every 25 s.
    const data = await buildProjectExport({ includePdfs: !silent });
    // These three fields must stay out of the fingerprint, or it can never
    // match and every auto-save would upload again:
    //  - exportedAt: a fresh timestamp on every call
    //  - updatedAt: saveToDrive itself rewrites it after a successful upload
    //  - driveFileId: the upload fills it in on first save
    // Everything the user can actually change (markers, areas, drawings list,
    // master data) stays in, so real edits are still detected.
    const { exportedAt, updatedAt, driveFileId, ...fingerprintable } = data;
    const hash = drivePayloadHash(JSON.stringify(fingerprintable));
    const text = JSON.stringify(data);
    // Nothing changed since the last successful upload: do not touch Drive.
    if (silent && hash === lastDriveHash && state.project.driveFileId) {
      return;
    }
    const filename = `${state.project.name || "hiroisho"}.hiroisho.json`;
    const json = await uploadDriveProject(state.project.driveFileId, filename, text);
    if (json?.id) state.project.driveFileId = json.id;
    lastDriveHash = hash;
    lastDriveQuickHash = quickHash;

    state.project.updatedAt = Date.now();
    persistProject();
    if (!silent) {
      showToast("อัปโหลดโครงการขึ้น Google Drive แล้ว", "success");
      // The list is not reloaded here: it forced a second round of Drive work
      // and a full table rebuild on every single save. The refresh button does it.
    } else {
      const st = $("gdriveAutoSaveStatus");
      if (st) st.textContent = `เซฟอัตโนมัติล่าสุด ${new Date().toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}`;
    }
  } catch (e) {
    console.error(e);
    showToast("อัปโหลด Drive ไม่สำเร็จ: " + e.message, "error");
  }
}
async function openDriveProject(fileId) {
  try {
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`);
    const data = await res.json();
    await importProjectFile(new File([JSON.stringify(data)], (data.name || "drive") + ".hiroisho.json", { type: "application/json" }));
    state.project.driveFileId = fileId;
    persistProject();
  } catch (e) {
    console.error(e);
    showToast("เปิดโครงการจาก Drive ไม่สำเร็จ: " + e.message, "error");
  }
}
async function deleteDriveProject(fileId) {
  if (!driveReady()) { showToast("กรุณาเชื่อมต่อ Google Drive ก่อน", "warn"); return; }
  if (!confirm("ลบไฟล์โครงการนี้ออกจาก Google Drive หรือไม่?")) return;
  try {
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, { method: "DELETE" });
    if (state.project.driveFileId === fileId) { state.project.driveFileId = null; persistProject(); }
    showToast("ลบไฟล์บน Google Drive แล้ว", "success");
    await listDriveProjects();
  } catch (e) {
    showToast("ลบไฟล์บน Drive ไม่สำเร็จ: " + e.message, "error");
  }
}
async function uploadDriveProjectFromFile(file) {
  if (!driveReady()) { showToast("กรุณาเชื่อมต่อ Google Drive ก่อน", "warn"); return; }
  try {
    const text = await file.text();
    JSON.parse(text);
    const name = (file.name || "project").replace(/\.hiroisho\.json$/i, "").replace(/\.json$/i, "");
    await uploadDriveProject(null, `${name}.hiroisho.json`, text);
    showToast("เพิ่มโครงการขึ้น Google Drive แล้ว", "success");
    await listDriveProjects();
  } catch (e) {
    showToast("เพิ่มโครงการบน Drive ไม่สำเร็จ: " + e.message, "error");
  }
}
let driveAutoTimer = null;
// 60 s of quiet before an auto-save, instead of 25 s. Every edit (each marker
// placed) restarts this timer, so a busy session no longer fires an upload
// up to 144 times an hour.
const DRIVE_AUTOSAVE_DELAY = 60000;
function scheduleGDriveAutoSave() {
  const enabled = $("chkGDriveAutoSave")?.checked;
  if (!enabled || !driveReady()) return;
  clearTimeout(driveAutoTimer);
  driveAutoTimer = setTimeout(() => {
    if ($("chkGDriveAutoSave")?.checked && driveReady()) saveToDrive(true);
  }, DRIVE_AUTOSAVE_DELAY);
}

/* ------------------------------------------------------------------ *
 * 15. Firebase: collaboration rooms only (master DB uses Apps Script below)
 * ------------------------------------------------------------------ */
const FIREBASE_CONFIG_KEY = "hiroisho_firebase_config";
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyC5B4CiCmgdldhGFo53dM40Iryk-04OEHU",
  authDomain: "hiroisho-collab.firebaseapp.com",
  projectId: "hiroisho-collab",
  storageBucket: "hiroisho-collab.firebasestorage.app",
  messagingSenderId: "797549581309",
  appId: "1:797549581309:web:d91807232df6aefe27bf94"
};
function getFirebaseConfig() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(FIREBASE_CONFIG_KEY) || "null"); } catch (_) {}
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    const merged = { ...DEFAULT_FIREBASE_CONFIG, ...saved };
    if (merged.apiKey && merged.authDomain && merged.projectId && merged.appId) return merged;
  }
  return { ...DEFAULT_FIREBASE_CONFIG };
}
function syncFirebaseConfigUI() {
  const ta = $("firebaseConfigTextarea");
  if (!ta) return;
  ta.value = JSON.stringify(getFirebaseConfig(), null, 2);
}
async function ensureFirebase() {
  if (state.firebase.db) return state.firebase.db;
  if (state.firebase.loading) return state.firebase.loading;
  state.firebase.loading = (async () => {
    const [{ initializeApp, getApps }, authMod, fsMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js")
    ]);
    const cfg = getFirebaseConfig();
    const app = getApps().length ? getApps()[0] : initializeApp(cfg);
    state.firebase.app = app;
    fsMod.setLogLevel("error");
    const auth = authMod.getAuth(app);
    state.firebase.auth = auth;
    let db;
    try { db = fsMod.initializeFirestore(app, { experimentalAutoDetectLongPolling: true }); }
    catch (_) { db = fsMod.getFirestore(app); }
    state.firebase.db = db;
    state.firebase.fs = fsMod;
    try {
      if (!auth.currentUser) await authMod.signInAnonymously(auth);
      state.firebase.uid = auth.currentUser?.uid || null;
    } catch (e) { console.warn("Firebase auth unavailable", e); }
    const badge = $("firebaseConnStatusBadge");
    if (badge) { badge.textContent = "🟢 เชื่อมต่อคลาวด์แล้ว"; badge.className = "font-bold text-emerald-400"; }
    return db;
  })();
  try { return await state.firebase.loading; }
  catch (e) {
    console.warn("Firebase init failed", e);
    const badge = $("firebaseConnStatusBadge");
    if (badge) { badge.textContent = "🔴 เชื่อมต่อคลาวด์ไม่ได้ (" + (e?.code || e?.message || "offline") + ")"; badge.className = "font-bold text-rose-400"; }
    state.firebase.loading = null;
    return null;
  }
}
/* ------------------------------------------------------------------ *
 * 15b. Google Apps Script Web App master DB sync
 *      (replaces Firestore / Sheets API for the master DB)
 * ------------------------------------------------------------------ */
const SHEETS_CONFIG_KEY = "hiroisho_sheets_config";
// Configuration, not secrets: the Google Sheet ID and the deployed Apps Script
// Web App URL. Both are saved locally under hiroisho_sheets_config.
const DEFAULT_SHEETS_CONFIG = { spreadsheetId: "1h87_ukcu7rUT1_QXmPpDyiXpixIaE5m5foUwb9nTkbU", webAppUrl: "https://script.google.com/macros/s/AKfycbzRmT3_RLY_RI2TuoZyvxX6ccIlVOK0Z62fR4SAE9MMnOeQZHjwmF3GFWkmCMLLhtcd/exec" };
const SHEETS_LIST_FIELDS = ["wireTypes", "wireSizes", "conduitTypes", "rackSpecs", "rackFittings"];
const SHEETS_TABS = ["deletions", "catalog", ...SHEETS_LIST_FIELDS];
const SHEETS_HEADERS = {
  catalog: ["id", "category", "fields", "updatedAt"],
  wireTypes: ["value", "updatedAt"],
  wireSizes: ["value", "updatedAt"],
  conduitTypes: ["value", "updatedAt"],
  rackSpecs: ["value", "updatedAt"],
  rackFittings: ["value", "updatedAt"],
  deletions: ["f", "k", "at"]
};
const SHEETS_PUSH_DEBOUNCE_MS = 900;
// Two-way auto sync: edits push after the short debounce above; remote changes
// are pulled on this interval while the Sheet is configured and the tab is
// visible, idle and online. Both directions share masterSyncChain.
const SHEETS_AUTO_PULL_INTERVAL_MS = 120000;
const APPS_SCRIPT_TIMEOUT_MS = 20000;
let masterPushTimer = null;
let masterAutoPullTimer = null;
let masterSyncChain = Promise.resolve();

function sanitizeSheetId(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : s;
}
function sanitizeWebAppUrl(raw) {
  return String(raw == null ? "" : raw).trim();
}
function readStoredSheetsConfig() {
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem(SHEETS_CONFIG_KEY) || "null"); } catch (_) {}
  return {
    spreadsheetId: sanitizeSheetId(cfg && cfg.spreadsheetId) || DEFAULT_SHEETS_CONFIG.spreadsheetId,
    webAppUrl: sanitizeWebAppUrl(cfg && cfg.webAppUrl) || DEFAULT_SHEETS_CONFIG.webAppUrl
  };
}
function syncSheetsConfigUI() {
  const stored = readStoredSheetsConfig();
  const sid = state.sheets.spreadsheetId || stored.spreadsheetId;
  const url = state.sheets.webAppUrl || stored.webAppUrl;
  const inp = $("inputSheetId");
  if (inp) inp.value = sid;
  const urlInp = $("inputSheetWebAppUrl");
  if (urlInp) urlInp.value = url;
  const st = $("sheetsConfigStatus");
  if (st) {
    const showStatus = state.sheets.statusText && ["ok", "warn", "error"].includes(state.sheets.status);
    st.textContent = showStatus
      ? state.sheets.statusText
      : (url ? "ตั้งค่า Apps Script Web App แล้ว — กดทดสอบเชื่อมต่อหรือรีเฟรชฐานข้อมูลได้" : "ยังไม่ได้ตั้งค่า Apps Script Web App");
  }
}
function loadSheetsConfig() {
  const cfg = readStoredSheetsConfig();
  state.sheets.spreadsheetId = cfg.spreadsheetId;
  state.sheets.webAppUrl = cfg.webAppUrl;
  syncSheetsConfigUI();
}
function saveSheetsConfigFromUI() {
  const sid = sanitizeSheetId($("inputSheetId")?.value || "");
  const url = sanitizeWebAppUrl($("inputSheetWebAppUrl")?.value || "");
  if (!sid) { showToast("กรุณากรอก Google Sheet ID", "warn"); return; }
  if (!url || !/^https?:\/\//i.test(url)) { showToast("กรุณากรอก Apps Script Web App URL (ขึ้นต้นด้วย https://)", "warn"); return; }
  state.sheets.spreadsheetId = sid;
  state.sheets.webAppUrl = url;
  try { localStorage.setItem(SHEETS_CONFIG_KEY, JSON.stringify({ spreadsheetId: sid, webAppUrl: url })); } catch (_) {}
  if ($("inputSheetId")) $("inputSheetId").value = sid;
  if ($("inputSheetWebAppUrl")) $("inputSheetWebAppUrl").value = url;
  showToast("บันทึกการตั้งค่า Google Apps Script แล้ว", "success");
  if (sheetsReady()) {
    pullMasterDb({ reason: "config" }).then(() => pushMasterDb()).catch(() => {});
  } else {
    updateMasterDbSyncStatus();
  }
}
function sheetsReady() {
  return !!(state.sheets.webAppUrl && state.sheets.spreadsheetId);
}
function setMasterDbSyncStatus(kind, text) {
  state.sheets.status = kind;
  state.sheets.statusText = text;
  const cls = kind === "ok" ? "text-emerald-700" : kind === "error" ? "text-rose-700" : kind === "warn" ? "text-amber-700" : "text-gray-500";
  for (const id of ["masterDbSyncStatus", "masterDbSyncStatusRack", "masterDbSyncStatusCount"]) {
    const st = $(id);
    if (!st) continue;
    st.textContent = text;
    st.dataset.syncState = kind;
    st.className = "master-db-sync-status text-[11px] mt-1 " + cls;
  }
}
function updateMasterDbSyncStatus() {
  if (!state.sheets.spreadsheetId) return setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Google Sheet ID — ข้อมูลยังอยู่ในเครื่อง");
  if (!state.sheets.webAppUrl) return setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง");
  return setMasterDbSyncStatus("idle", `พร้อมซิงก์ Google Sheet${syncTimeSuffix()}`);
}
// Latest sync time (state.masterDb.lastSyncedAt) for the status lines.
function formatSyncTime(ts) {
  return new Date(ts || Date.now()).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
}
function syncTimeSuffix() {
  const t = Number(state.masterDb.lastSyncedAt) || 0;
  return t ? ` ล่าสุด ${formatSyncTime(t)}` : "";
}
// JSONP read: Apps Script doGet returns <callback>(<json>); this works without
// OAuth, API keys or CORS preflight.
function appsScriptGet(params, timeoutMs = APPS_SCRIPT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    if (!state.sheets.webAppUrl) {
      const err = new Error("ยังไม่ได้ตั้งค่า Apps Script Web App URL");
      err.code = "APPS_NO_CONFIG";
      reject(err);
      return;
    }
    const cb = "__hiroishoSheetsCb_" + Date.now() + "_" + Math.floor(Math.random() * 1e6);
    const qs = new URLSearchParams({ ...params, callback: cb, _: String(Date.now()) });
    const url = state.sheets.webAppUrl + (state.sheets.webAppUrl.includes("?") ? "&" : "?") + qs.toString();
    const script = document.createElement("script");
    let done = false;
    const cleanup = () => {
      clearTimeout(timer);
      try { delete window[cb]; } catch (_) { window[cb] = undefined; }
      script.onload = null;
      script.onerror = null;
      script.remove();
    };
    const finish = (fn, value) => { if (done) return; done = true; cleanup(); fn(value); };
    const timer = setTimeout(() => {
      const err = new Error("Apps Script Web App ไม่ตอบสนอง");
      err.code = "APPS_TIMEOUT";
      finish(reject, err);
    }, timeoutMs);
    window[cb] = (data) => {
      if (data && data.ok) finish(resolve, data);
      else {
        const err = new Error((data && data.error) || "Apps Script Web App ตอบกลับไม่สำเร็จ");
        err.code = "APPS_ERROR";
        err.payload = data;
        finish(reject, err);
      }
    };
    script.onerror = () => {
      const err = new Error("เชื่อมต่อ Apps Script Web App ไม่ได้");
      err.code = "APPS_OFFLINE";
      finish(reject, err);
    };
    script.async = true;
    script.src = url;
    document.head.appendChild(script);
  });
}
// Plain text/plain POST avoids a CORS preflight. If the deployment blocks CORS
// on the response, fall back to no-cors; the server-side merge is idempotent,
// so a retry can never create duplicate rows.
async function appsScriptPost(payload, timeoutMs = APPS_SCRIPT_TIMEOUT_MS) {
  if (!state.sheets.webAppUrl) {
    const err = new Error("ยังไม่ได้ตั้งค่า Apps Script Web App URL");
    err.code = "APPS_NO_CONFIG";
    throw err;
  }
  const ctrl = new AbortController();
  const killer = setTimeout(() => ctrl.abort(), timeoutMs);
  const body = JSON.stringify(payload);
  try {
    let res;
    try {
      res = await fetch(state.sheets.webAppUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body,
        redirect: "follow",
        signal: ctrl.signal
      });
    } catch (netErr) {
      if (ctrl.signal.aborted) {
        const err = new Error("Apps Script Web App ไม่ตอบสนอง");
        err.code = "APPS_TIMEOUT";
        throw err;
      }
      // Last resort for a deployment that does not expose CORS headers.
      const res2 = await fetch(state.sheets.webAppUrl, { method: "POST", mode: "no-cors", body, signal: ctrl.signal });
      if (res2 && (res2.type === "opaque" || res2.ok)) return { ok: true, opaque: true };
      throw netErr;
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) {
      const err = new Error("Apps Script Web App HTTP " + res.status);
      err.code = "APPS_HTTP";
      throw err;
    }
    if (json == null) { const err = new Error("Apps Script Web App ตอบกลับไม่ใช่ JSON"); err.code = "APPS_BAD_RESPONSE"; throw err; }
    if (json.ok === false) { const err = new Error(json.error || "Apps Script Web App ตอบกลับไม่สำเร็จ"); err.code = "APPS_ERROR"; throw err; }
    return json;
  } finally {
    clearTimeout(killer);
  }
}
function parseCatalogRows(values) {
  const rows = [];
  let hasHeader = false;
  (values || []).forEach((r, i) => {
    const cells = Array.isArray(r) ? r : [];
    const c0 = String(cells[0] ?? "").trim();
    if (i === 0 && c0.toLowerCase() === "id" && String(cells[1] ?? "").trim().toLowerCase() === "category") { hasHeader = true; return; }
    if (!c0) return;
    let extra = {};
    const rawFields = cells[2];
    if (rawFields != null && String(rawFields).trim() !== "") {
      try {
        const p = typeof rawFields === "object" ? rawFields : JSON.parse(String(rawFields));
        if (p && typeof p === "object" && !Array.isArray(p)) extra = p;
      } catch (_) {}
    }
    const rawAt = Number(cells[3]);
    const at = Number.isFinite(rawAt) ? rawAt : 0;
    rows.push({
      rowNumber: i + 1,
      id: c0,
      category: String(cells[1] ?? ""),
      fields: extra,
      updatedAt: at,
      entry: normalizeCatalogEntry({ id: c0, category: String(cells[1] ?? ""), ...extra, updatedAt: at })
    });
  });
  return { hasHeader, rows };
}
function parseListRows(tab, values) {
  const rows = [];
  let hasHeader = false;
  (values || []).forEach((r, i) => {
    const cells = Array.isArray(r) ? r : [];
    const val = String(cells[0] ?? "").trim();
    if (i === 0 && val.toLowerCase() === "value" && String(cells[1] ?? "").trim().toLowerCase() === "updatedat") { hasHeader = true; return; }
    if (!val) return;
    const rawAt = Number(cells[1]);
    rows.push({
      rowNumber: i + 1,
      value: val,
      key: dbKey(val),
      updatedAt: Number.isFinite(rawAt) ? rawAt : 0
    });
  });
  return { hasHeader, rows };
}
function parseDeletionsRows(values) {
  const rows = [];
  let hasHeader = false;
  (values || []).forEach((r, i) => {
    const cells = Array.isArray(r) ? r : [];
    const f = String(cells[0] ?? "").trim();
    const k = String(cells[1] ?? "").trim();
    if (i === 0 && f.toLowerCase() === "f" && k.toLowerCase() === "k") { hasHeader = true; return; }
    if (!f || !k) return;
    const rawAt = Number(cells[2]);
    const at = Number.isFinite(rawAt) ? rawAt : 0;
    rows.push({ rowNumber: i + 1, f, k, at, tombstone: { f, k, at } });
  });
  return { hasHeader, rows };
}
function dedupeListRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = r.key || dbKey(r.value);
    const prev = map.get(k);
    if (!prev || (r.updatedAt || 0) > (prev.updatedAt || 0)) map.set(k, r);
  }
  return [...map.values()];
}
function dedupeCatalogRows(rows) {
  const map = new Map();
  for (const r of rows) {
    const prev = map.get(r.id);
    if (!prev || (r.updatedAt || 0) > (prev.updatedAt || 0)) map.set(r.id, r);
  }
  return [...map.values()];
}
function appsScriptPushTab(tab) {
  let data;
  if (tab === "catalog") data = state.masterDb.catalog || [];
  else if (tab === "deletions") data = mergeDeletions(state.masterDb.deletions || [], []);
  else data = state.masterDb[tab] || [];
  return appsScriptPost({ action: "push", sheetId: state.sheets.spreadsheetId, tab, data });
}
async function doPushMasterDb() {
  if (!state.sheets.spreadsheetId) { setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Google Sheet ID — ข้อมูลยังอยู่ในเครื่อง"); return false; }
  if (!state.sheets.webAppUrl) { setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง"); return false; }
  try {
    setMasterDbSyncStatus("syncing", "กำลังซิงก์ Google Sheet…");
    // Sequential, one tab at a time: never post the seven tabs in parallel.
    for (const tab of SHEETS_TABS) await appsScriptPushTab(tab);
    const now = Date.now();
    state.masterDb.lastSyncedAt = now;
    state.masterDb.updatedAt = now;
    state.sheets.lastPushAt = now;
    writeJSON("hiroisho_master_db", state.masterDb);
    setMasterDbSyncStatus("ok", `✔ ซิงก์ Google Sheet ล่าสุด ${formatSyncTime(now)}`);
    return true;
  } catch (e) {
    console.warn("master db apps script push failed", e);
    if (e?.code === "APPS_NO_CONFIG") setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง");
    else if (e?.code === "APPS_TIMEOUT" || e?.code === "APPS_OFFLINE") setMasterDbSyncStatus("error", "เชื่อมต่อ Apps Script ไม่ได้ — ข้อมูลยังอยู่ในเครื่อง");
    else setMasterDbSyncStatus("error", "ซิงก์ Google Sheet ไม่สำเร็จ — ข้อมูลยังอยู่ในเครื่อง");
    return false;
  }
}
function pushMasterDb() {
  const p = masterSyncChain.then(() => doPushMasterDb(), () => doPushMasterDb());
  masterSyncChain = p.catch(() => false);
  return p;
}
function scheduleMasterDbPush() {
  clearTimeout(masterPushTimer);
  masterPushTimer = setTimeout(() => { masterPushTimer = null; pushMasterDb().catch(() => {}); }, SHEETS_PUSH_DEBOUNCE_MS);
}
function scheduleSheetsPush() { return scheduleMasterDbPush(); }
function isEditingMasterDbInput() {
  if (typeof inlineEdit !== "undefined" && inlineEdit) return true;
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable === true;
}
function applyRemoteMasterDb(remote) {
  const deletions = mergeDeletions(state.masterDb.deletions, remote.deletions);
  const catalogMap = new Map();
  for (const c of [...(remote.catalog || []).map(normalizeCatalogEntry), ...state.masterDb.catalog.map(normalizeCatalogEntry)]) {
    if (!c?.id) continue;
    const prev = catalogMap.get(c.id);
    if (!prev || (c.updatedAt || 0) > (prev.updatedAt || 0)) catalogMap.set(c.id, c);
  }
  const catalog = [...catalogMap.values()].filter(c => {
    const del = latestDeletion(deletions, "catalog", c.id);
    return !(del && del > (c.updatedAt || 0));
  });
  const mergeList = (field) => {
    const local = state.masterDb[field] || [];
    const localKeys = new Set(local.map(v => dbKey(v)));
    // Normalized keys stop a differently-cased/width spelling of the same
    // value from sneaking in beside the local one.
    const fresh = (remote[field] || []).filter(v => !localKeys.has(dbKey(v)));
    const set = new Set([...local, ...fresh]);
    return [...set].filter(v => !latestDeletion(deletions, field, v));
  };
  state.masterDb.catalog = catalog;
  for (const f of SHEETS_LIST_FIELDS) state.masterDb[f] = mergeList(f);
  state.masterDb.deletions = deletions;
  if (!state.masterDb.rackSpecs.includes("ﾚｰｽｳｪｲ")) state.masterDb.rackSpecs.push("ﾚｰｽｳｪｲ");
  return state.masterDb;
}
async function doPullMasterDb(opts = {}) {
  // The auto pull may have waited in masterSyncChain behind a push or another
  // pull. Re-check the skip conditions at the moment it runs so a background
  // pull never replaces lists while the user is typing, and never jumps ahead
  // of a pending (debounced) push.
  if (opts.reason === "auto" && !canAutoPullMasterDb()) return false;
  if (!state.sheets.spreadsheetId) {
    if (!opts.silent) setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Google Sheet ID — ข้อมูลยังอยู่ในเครื่อง");
    return false;
  }
  if (!state.sheets.webAppUrl) {
    if (!opts.silent) setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง");
    return false;
  }
  try {
    setMasterDbSyncStatus("syncing", "กำลังดึงข้อมูลจาก Google Sheet…");
    const resp = await appsScriptGet({ action: "pull", sheetId: state.sheets.spreadsheetId });
    const tabs = resp.tabs || {};
    const remote = { catalog: [], wireTypes: [], wireSizes: [], conduitTypes: [], rackSpecs: [], rackFittings: [], deletions: [] };
    for (const tab of SHEETS_TABS) {
      const values = Array.isArray(tabs[tab]) ? tabs[tab] : [];
      if (tab === "catalog") remote.catalog = dedupeCatalogRows(parseCatalogRows(values).rows).map(r => r.entry);
      else if (tab === "deletions") remote.deletions = mergeDeletions(parseDeletionsRows(values).rows.map(r => r.tombstone), []);
      else remote[tab] = dedupeListRows(parseListRows(tab, values).rows).map(r => r.value);
    }
    applyRemoteMasterDb(remote);
    const now = Date.now();
    state.masterDb.lastSyncedAt = now;
    state.sheets.lastPullAt = now;
    writeJSON("hiroisho_master_db", state.masterDb);
    if (isEditingMasterDbInput()) {
      state.sheets.refreshPending = true;
      // Still refresh every dropdown/report immediately; only the inline-edit
      // row list waits so a field being typed in is not replaced.
      refreshMasterDbUI({ skipLists: true });
    } else refreshMasterDbUI();
    setMasterDbSyncStatus("ok", "✔ ข้อมูลตรงกับ Google Sheet" + syncTimeSuffix());
    return true;
  } catch (e) {
    console.warn("master db apps script pull failed", e);
    if (e?.code === "APPS_NO_CONFIG") setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง");
    else if (e?.code === "APPS_TIMEOUT" || e?.code === "APPS_OFFLINE") setMasterDbSyncStatus("error", "เชื่อมต่อ Apps Script ไม่ได้ — ข้อมูลยังอยู่ในเครื่อง");
    else setMasterDbSyncStatus("error", "ดึงข้อมูล Google Sheet ไม่สำเร็จ — ข้อมูลยังอยู่ในเครื่อง");
    return false;
  }
}
function pullMasterDb(opts = {}) {
  const p = masterSyncChain.then(() => doPullMasterDb(opts), () => doPullMasterDb(opts));
  masterSyncChain = p.catch(() => false);
  return p;
}
function canAutoPullMasterDb() {
  return sheetsReady() && !document.hidden && navigator.onLine !== false &&
    !masterPushTimer && !isEditingMasterDbInput();
}
function autoPullMasterDb() {
  // A skipped tick is simply retried on the next interval; nothing is lost.
  if (!canAutoPullMasterDb()) return Promise.resolve(false);
  return pullMasterDb({ reason: "auto", silent: true });
}
function startMasterDbAutoPull() {
  if (masterAutoPullTimer) return;
  masterAutoPullTimer = setInterval(() => { autoPullMasterDb().catch(() => {}); }, SHEETS_AUTO_PULL_INTERVAL_MS);
}
async function testSheetsConnection() {
  if (!state.sheets.spreadsheetId) { showToast("กรุณากรอก Google Sheet ID ก่อน", "warn"); return false; }
  if (!state.sheets.webAppUrl) {
    const msg = "กรุณากรอก Apps Script Web App URL ก่อน";
    if ($("sheetsConfigStatus")) $("sheetsConfigStatus").textContent = msg;
    setMasterDbSyncStatus("warn", "ยังไม่ได้ตั้งค่า Apps Script Web App URL — ข้อมูลยังอยู่ในเครื่อง");
    showToast(msg, "warn");
    return false;
  }
  try {
    const meta = await appsScriptGet({ action: "ping", sheetId: state.sheets.spreadsheetId });
    const have = new Set(meta.tabs || []);
    const ok = SHEETS_TABS.every(t => have.has(t));
    const text = `เชื่อมต่อ "${meta.title || state.sheets.spreadsheetId}" สำเร็จ (${SHEETS_TABS.length} แท็บ${ok ? "ครบ" : "ไม่ครบ"})`;
    if ($("sheetsConfigStatus")) $("sheetsConfigStatus").textContent = text;
    setMasterDbSyncStatus(ok ? "ok" : "warn", (ok ? "✔ " : "⚠ ") + text);
    showToast(text, ok ? "success" : "warn");
    return ok;
  } catch (e) {
    const text = "ทดสอบ Apps Script ไม่สำเร็จ: " + (e?.message || "offline");
    if ($("sheetsConfigStatus")) $("sheetsConfigStatus").textContent = text;
    setMasterDbSyncStatus("error", "เชื่อมต่อ Apps Script ไม่ได้ — ข้อมูลยังอยู่ในเครื่อง");
    showToast(text, "error");
    return false;
  }
}
function refreshMasterDbFromSheets() {
  if (!sheetsReady()) {
    showToast("กรุณาตั้งค่า Google Sheet ID และ Apps Script Web App URL ก่อน", "warn");
    updateMasterDbSyncStatus();
    return Promise.resolve(false);
  }
  return pullMasterDb({ reason: "manual" }).then(ok => {
    if (ok) showToast("รีเฟรชฐานข้อมูลจาก Google Sheet แล้ว", "success");
    return ok;
  });
}
function ensureSheetsMasterDbModal() {
  if (sheetsReady()) pullMasterDb({ reason: "open", silent: true }).catch(() => {});
  else updateMasterDbSyncStatus();
}

function mergeDeletions(a, b) {
  const map = new Map();
  for (const d of [...(a || []), ...(b || [])]) {
    if (!d?.f || !d?.k) continue;
    const key = d.f + "|" + d.k;
    const prev = map.get(key);
    if (!prev || (d.at || 0) >= (prev.at || 0)) map.set(key, d);
  }
  return [...map.values()].sort((x, y) => (x.at || 0) - (y.at || 0)).slice(-2000);
}
function latestDeletion(list, field, key) {
  let at = 0;
  for (const d of list || []) if (d.f === field && d.k === key) at = Math.max(at, d.at || 0);
  return at;
}
function roomRef(code) {
  const fs = state.firebase.fs, db = state.firebase.db;
  return fs.doc(db, "artifacts", APP_ID, "public", "data", "rooms", code);
}
function currentClientId() {
  if (state.firebase.uid) return state.firebase.uid;
  let id = localStorage.getItem("hiroisho_client_id");
  if (!id) {
    id = "cli_" + Math.random().toString(36).slice(2, 10);
    localStorage.setItem("hiroisho_client_id", id);
  }
  return id;
}
function memberName() {
  return localStorage.getItem("hiroisho_username") || `ช่างเทคนิค_${Math.floor(100 + Math.random() * 899)}`;
}
async function createHostRoom() {
  const name = $("collabUserNameInput")?.value.trim();
  if (name) localStorage.setItem("hiroisho_username", name);
  const db = await ensureFirebase();
  if (!db) { showToast("เชื่อมต่อคลาวด์ไม่ได้", "error"); return; }
  try {
    const fs = state.firebase.fs;
    const code = Math.random().toString(36).slice(2, 8).toUpperCase();
    const me = { name: memberName(), role: "host", lastSeen: Date.now() };
    await fs.setDoc(roomRef(code), {
      hostUid: currentClientId(),
      projectName: state.project.name,
      systems: state.project.systems,
      activeSystem: state.project.activeSystem,
      areas: state.project.areas,
      activeArea: state.project.activeArea,
      activePdfId: state.project.activePdfId,
      activePage: state.project.activePage,
      items: state.project.items,
      deletions: {},
      members: { [currentClientId()]: me },
      updatedAt: Date.now()
    });
    state.rooms.id = code;
    state.rooms.isHost = true;
    state.rooms.members = { [currentClientId()]: me };
    subscribeRoom(code);
    startRoomHeartbeat(code);
    renderCollabUI();
    showToast(`สร้างห้องแชร์รหัส ${code} สำเร็จ`, "success");
  } catch (e) {
    console.error(e);
    showToast("สร้างห้องไม่สำเร็จ: " + e.message, "error");
  }
}
async function joinRoomByCode(codeRaw, nameOverride = "") {
  const code = String(codeRaw || "").trim().toUpperCase();
  if (!code) { showToast("กรุณากรอกรหัสห้อง", "warn"); return; }
  if (nameOverride && nameOverride.trim()) localStorage.setItem("hiroisho_username", nameOverride.trim());
  const db = await ensureFirebase();
  if (!db) { showToast("เชื่อมต่อคลาวด์ไม่ได้", "error"); return; }
  try {
    const fs = state.firebase.fs;
    const snap = await fs.getDoc(roomRef(code));
    if (!snap.exists()) { showToast(`ไม่พบห้อง "${code}"`, "error"); return; }
    const data = snap.data();
    const uid = currentClientId();
    const me = { name: memberName(), role: data.hostUid === uid ? "host" : "member", lastSeen: Date.now() };
    await fs.setDoc(roomRef(code), { members: { [uid]: me } }, { merge: true });
    state.rooms.id = code;
    state.rooms.isHost = data.hostUid === uid;
    state.rooms.members = { ...(data.members || {}), [uid]: me };
    state.project.name = data.projectName || state.project.name;
    if (Array.isArray(data.systems) && data.systems.length) state.project.systems = data.systems;
    if (data.activeSystem) state.project.activeSystem = data.activeSystem;
    if (data.areas) state.project.areas = data.areas;
    if (data.activeArea) state.project.activeArea = data.activeArea;
    if (data.activePdfId) state.project.activePdfId = data.activePdfId;
    if (data.activePage) state.project.activePage = data.activePage;
    state.project.items = mergeItems(state.project.items, data.items || [], data.deletions || {});
    refreshProjectUI();
    subscribeRoom(code);
    startRoomHeartbeat(code);
    renderCollabUI();
    closeModal("modalProjects");
    await renderPdfPage(false);
    renderAll();
    showToast(`เข้าร่วมห้อง ${code} สำเร็จ`, "success");
  } catch (e) {
    console.error(e);
    showToast("เข้าร่วมห้องไม่สำเร็จ: " + e.message, "error");
  }
}
function mergeItems(localItems, remoteItems, deletions = {}) {
  const map = new Map();
  for (const item of [...remoteItems, ...localItems]) {
    if (!item?.id) continue;
    const prev = map.get(item.id);
    if (!prev || (item.updatedAt || 0) > (prev.updatedAt || 0)) map.set(item.id, item);
  }
  return normalizeCountItemShapes([...map.values()].filter(i => !(deletions[i.id] && deletions[i.id] > (i.updatedAt || 0))));
}
function subscribeRoom(code) {
  const fs = state.firebase.fs;
  if (state.rooms.unsub) state.rooms.unsub();
  state.rooms.unsub = fs.onSnapshot(roomRef(code), snap => {
    if (!snap.exists()) return;
    const data = snap.data();
    state.rooms.members = data.members || {};
    state.rooms.applyingRemote = true;
    state.project.items = mergeItems(state.project.items, data.items || [], data.deletions || {});
    renderCollabUI();
    drawOverlay();
    refreshPageItemsList();
    updateInspector();
    if (isHiroishoOpen()) renderHiroishoTable();
    state.rooms.applyingRemote = false;
  }, err => console.warn("room listener", err));
}
let roomSyncTimer = null;
function syncRoomItems() {
  if (!state.rooms.id || !state.firebase.db || state.rooms.applyingRemote) return;
  const code = state.rooms.id;
  clearTimeout(roomSyncTimer);
  roomSyncTimer = setTimeout(async () => {
    if (state.rooms.id !== code) return;
    const fs = state.firebase.fs;
    try {
      await fs.setDoc(roomRef(code), {
        items: state.project.items,
        deletions: state.rooms.deletions || {},
        updatedAt: Date.now()
      }, { merge: true });
    } catch (e) { console.warn("room sync failed", e); }
  }, 700);
}
function startRoomHeartbeat(code) {
  clearInterval(state.rooms.heartbeat);
  const beat = async () => {
    if (state.rooms.id !== code) return;
    const fs = state.firebase.fs;
    const uid = currentClientId();
    const me = { name: memberName(), role: state.rooms.isHost ? "host" : "member", lastSeen: Date.now() };
    try { await fs.setDoc(roomRef(code), { members: { [uid]: me } }, { merge: true }); }
    catch (_) {}
  };
  beat();
  state.rooms.heartbeat = setInterval(beat, 20000);
}
function renderCollabUI() {
  const active = $("collabActiveRoomPanel"), join = $("collabJoinOrCreatePanel");
  if (!active || !join) return;
  if (state.rooms.id) {
    active.classList.remove("hidden");
    join.classList.add("hidden");
    const codeEl = $("activeRoomCodeDisplay");
    if (codeEl) codeEl.textContent = state.rooms.id;
    const link = $("activeRoomLinkInput");
    if (link) link.value = `${location.origin}${location.pathname}?room=${state.rooms.id}`;
    const count = $("collabMemberCountBadge");
    if (count) count.textContent = String(Object.keys(state.rooms.members || {}).length);
    const list = $("collabMembersList");
    if (list) {
      list.innerHTML = Object.values(state.rooms.members || {}).map(m => `
        <div class="flex items-center justify-between px-2 py-1 rounded bg-gray-50 border border-gray-200">
          <span class="text-gray-200">${escapeHtml(m.name || "ไม่ทราบชื่อ")}</span>
          <span class="text-[10px] ${m.role === "host" ? "text-amber-300" : "text-gray-400"}">${m.role === "host" ? "Host" : "Member"}</span>
        </div>`).join("");
    }
    const badge = $("collabBadgeText");
    if (badge) badge.textContent = `ห้อง ${state.rooms.id}`;
  } else {
    active.classList.add("hidden");
    join.classList.remove("hidden");
    const badge = $("collabBadgeText");
    if (badge) badge.textContent = "แชร์ห้อง";
  }
}
async function closeOrLeaveRoom() {
  if (!state.rooms.id) return;
  const code = state.rooms.id;
  try {
    const fs = state.firebase.fs;
    if (state.rooms.isHost) await fs.deleteDoc(roomRef(code));
    else await fs.setDoc(roomRef(code), { members: { [currentClientId()]: fs.deleteField() } }, { merge: true });
  } catch (e) { console.warn(e); }
  state.rooms.unsub?.();
  clearInterval(state.rooms.heartbeat);
  clearTimeout(roomSyncTimer);
  state.rooms = { id: null, isHost: false, unsub: null, members: {}, heartbeat: null, sentAt: 0 };
  renderCollabUI();
  showToast("ออกจากห้องแล้ว", "success");
}

/* ------------------------------------------------------------------ *
 * 16. AI assistant (OpenRouter / OpenAI / Gemini compatible)
 * ------------------------------------------------------------------ */
const DEFAULT_AI_MODEL = "openrouter/free";
const DEFAULT_BACKUP_MODEL = "openrouter/auto";
// Fallback list of known model ids. refreshAiModelSelect() replaces these
// with the provider-specific list (or the live catalog) when one is available
// (window.__hiroishoAiModels or window.__openbotModels), so newly published
// models appear without a reload.
const AI_MODEL_SUGGESTIONS = [
  "deepseek/deepseek-v4.1-flash-1017",
  "deepseek/deepseek-v4.1-flash",
  "google/gemini-3.5-flash-lite",
  "google/gemini-3.5-flash",
  "google/gemini-3.8-flash",
  "google/gemini-3.1-pro-preview",
  "anthropic/claude-sonnet-5",
  "openrouter/free",
  "openai/gpt-5.4",
  "gemini-3.5-flash",
  "gemini-3.1-pro-preview",
  "gpt-4o"
];
// Model ids per provider (used to fill the Model ID / Backup Models dropdowns).
const AI_MODELS_BY_PROVIDER = {
  openrouter: ["anthropic/claude-sonnet-5.5", "z-ai/glm-5.3:free", "google/gemma-4-31b-it:free", "nvidia/nemotron-3.5-lightning:free", "nvidia/nemotron-3.5-super-vl:free", "recursive/flint-v1.1:free", "openrouter/free"],
  opencode: ["opencode/big-pickle", "opencode/deepseek-v4.1-flash-free", "opencode/hy4-flash-free", "opencode/mimo-v2.6-flash-free", "opencode/iceman-free", "opencode/muse-ember-1.1-free", "opencode-go/deepseek-v4.1-flash", "opencode-go/hy4-flash", "opencode-go/mimo-v2.6-flash"],
  openai: ["openai/gpt-5.4"],
  gemini: ["gemini-3.5-flash", "gemini-3.8-flash", "gemini-3.1-pro"]
};
function aiModelCatalog() {
  const g = window.__hiroishoAiModels || window.__openbotModels;
  if (Array.isArray(g) && g.length) return g;
  if (g && Array.isArray(g.models)) return g.models.map(m => typeof m === "string" ? m : (m && (m.id || m.value)) || "");
  return AI_MODEL_SUGGESTIONS.slice();
}
function aiModelsForProvider(provider) {
  if (provider === "custom") return [];
  // Prefer the live catalog when available (it reflects model updates).
  if (window.__hiroishoAiModels || window.__openbotModels) {
    const catalog = aiModelCatalog();
    if (catalog && catalog.length) return catalog.slice();
  }
  if (AI_MODELS_BY_PROVIDER[provider]) return AI_MODELS_BY_PROVIDER[provider].slice();
  return aiModelCatalog();
}
function allModelIds() {
  const ids = [];
  for (const p of Object.keys(AI_MODELS_BY_PROVIDER)) {
    for (const m of AI_MODELS_BY_PROVIDER[p]) if (ids.indexOf(m) < 0) ids.push(m);
  }
  if (window.__hiroishoAiModels || window.__openbotModels) {
    const cat = aiModelCatalog();
    for (const m of cat) if (ids.indexOf(m) < 0) ids.push(m);
  }
  return ids;
}
function modelEndpoint(model, fallback) {
  for (const p of Object.keys(AI_MODELS_BY_PROVIDER)) {
    if (AI_MODELS_BY_PROVIDER[p].indexOf(model) >= 0) return endpointForProvider(p) || fallback;
  }
  return fallback;
}
function anyModelWorksWithoutKey(s) {
  const models = [s.model, ...s.backupModels.filter(m => m)].filter(Boolean);
  for (const m of models) {
    let ep = (m === s.model) ? s.endpoint : modelEndpoint(m, s.endpoint);
    if (!ep) continue;
    if (ep === endpointForProvider("opencode")) return true;
  }
  return false;
}
function firstFreeModelId(ids) {
  for (const id of ids) {
    if (id.indexOf(":free") >= 0 || id.indexOf("-free") >= 0) return id;
  }
  return "";
}
function refreshAiModelSelect() {
  const sel = $("inputAiModelName");
  if (!sel || sel.tagName !== "SELECT") return;
  const provider = $("selectAiProvider")?.value || "openrouter";
  const ids = aiModelsForProvider(provider);
  let current = sel.dataset.current || sel.value || "";
  if (ids.indexOf(current) < 0) current = "";
  if (!current) current = firstFreeModelId(ids) || (ids.length ? ids[0] : "");
  const opts = ['<option value="">— เลือกโมเดล —</option>'];
  for (const id of ids) {
    opts.push('<option value="' + escapeHtml(id) + '"' + (id === current ? " selected" : "") + ">" + escapeHtml(id) + "</option>");
  }
  sel.innerHTML = opts.join("");
  if (current) sel.value = current;
}
function refreshAiBackupSelect() {
  const sel = $("inputAiBackupModels");
  if (!sel || sel.tagName !== "SELECT") return;
  const ids = allModelIds();
  // Only keep selections that are still available for this provider.
  const current = ids.filter(id => Array.from(sel.options).some(o => o.value === id && o.selected));
  const opts = ids.map(id => '<option value="' + escapeHtml(id) + '">' + escapeHtml(id) + '</option>');
  sel.innerHTML = opts.join("");
  for (const id of current) {
    const o = sel.querySelector('option[value="' + escapeHtml(id) + '"]');
    if (o) o.selected = true;
  }
}
function applyAiModelControlMode() {
  const provider = $("selectAiProvider")?.value || "";
  const isCustom = provider === "custom";
  $("inputAiModelName")?.classList.toggle("hidden", isCustom);
  $("inputAiBackupModels")?.classList.toggle("hidden", isCustom);
  $("aiModelNameInputGroup")?.classList.toggle("hidden", !isCustom);
  $("aiBackupModelsInputGroup")?.classList.toggle("hidden", !isCustom);
}
window.__refreshAiModelSelect = refreshAiModelSelect;
function aiModelValue() {
  const sel = $("inputAiModelName");
  if (sel && !sel.classList.contains("hidden")) {
    return sel.value.trim() || localStorage.getItem("hiroisho_ai_model") || DEFAULT_AI_MODEL;
  }
  const inp = $("inputAiModelNameCustom");
  if (inp) return inp.value.trim() || localStorage.getItem("hiroisho_ai_model") || DEFAULT_AI_MODEL;
  return localStorage.getItem("hiroisho_ai_model") || DEFAULT_AI_MODEL;
}
function aiBackupModelsValue() {
  const sel = $("inputAiBackupModels");
  if (sel && !sel.classList.contains("hidden")) {
    return Array.from(sel.options).filter(o => o.selected).map(o => o.value);
  }
  const inp = $("inputAiBackupModelsCustom");
  if (inp) return inp.value.split(">").map(s => s.trim()).filter(Boolean);
  const backupModelsStr = localStorage.getItem("hiroisho_ai_backup_models");
  return backupModelsStr ? JSON.parse(backupModelsStr) : [];
}
function endpointForProvider(provider) {
  if (provider === "openrouter") return "https://openrouter.ai/api/v1/chat/completions";
  if (provider === "opencode") return "https://opencode.ai/api/v1/chat/completions";
  if (provider === "openai") return "https://api.openai.com/v1/chat/completions";
  if (provider === "gemini") return "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
  return "";
}
function aiSettings() {
  const provider = $("selectAiProvider")?.value || "openrouter";
  let endpoint = "";
  if (provider === "custom") endpoint = $("inputAiCustomEndpoint")?.value.trim() || "";
  else endpoint = endpointForProvider(provider);
  const model = aiModelValue();
  const backupModels = aiBackupModelsValue();
  return {
    provider,
    endpoint,
    key: $("inputOpenRouterApiKey")?.value.trim() || localStorage.getItem("hiroisho_ai_key") || "",
    model,
    backupModels
  };
}
function loadAiSettings() {
  const saved = readJSON("hiroisho_ai_config", null) || {};
  if ($("selectAiProvider")) $("selectAiProvider").value = saved.provider || "openrouter";
  if ($("inputAiCustomEndpoint")) $("inputAiCustomEndpoint").value = saved.endpoint || "";
  if ($("inputAiModelName")) {
    const modelSel = $("inputAiModelName");
    modelSel.dataset.current = saved.model || DEFAULT_AI_MODEL;
  }
  if ($("inputAiModelNameCustom") && (saved.model || DEFAULT_AI_MODEL)) {
    $("inputAiModelNameCustom").value = saved.model || DEFAULT_AI_MODEL;
  }
  refreshAiModelSelect();
  refreshAiBackupSelect();
  if (saved.backupModels && Array.isArray(saved.backupModels)) {
    for (const m of saved.backupModels) {
      const o = $("inputAiBackupModels")?.querySelector('option[value="' + escapeHtml(m) + '"]');
      if (o) o.selected = true;
    }
  }
  if ($("inputAiBackupModelsCustom") && saved.backupModels) {
    $("inputAiBackupModelsCustom").value = saved.backupModels.join(">");
  }
  if ($("inputOpenRouterApiKey")) $("inputOpenRouterApiKey").value = localStorage.getItem("hiroisho_ai_key") || "";
  toggleAiCustomEndpoint();
}
function saveAiSettings() {
  const s = aiSettings();
  if (!anyModelWorksWithoutKey(s) && !s.key) { showToast("กรุณากรอก API Key", "warn"); return; }
  if (s.provider === "custom" && !s.endpoint) { showToast("กรุณากรอก Endpoint", "warn"); return; }
  localStorage.setItem("hiroisho_ai_key", s.key);
  localStorage.setItem("hiroisho_ai_model", s.model);
  localStorage.setItem("hiroisho_ai_backup_models", JSON.stringify(s.backupModels));
  writeJSON("hiroisho_ai_config", { provider: s.provider, endpoint: s.endpoint, model: s.model, backupModels: s.backupModels });
  showToast("บันทึกการตั้งค่า AI แล้ว", "success");
  closeModal("modalAiDockSettings");
}
function toggleAiCustomEndpoint() {
  const provider = $("selectAiProvider")?.value || "";
  $("aiCustomEndpointGroup")?.classList.toggle("hidden", provider !== "custom");
  applyAiModelControlMode();
  refreshAiModelSelect();
  refreshAiBackupSelect();
}
function aiBubble(text, who = "ai") {
  const list = $("aiChatMessagesList");
  if (!list) return null;
  const div = document.createElement("div");
  div.className = who === "user"
    ? "p-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-[11px] whitespace-pre-wrap"
    : who === "error"
      ? "p-2 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-[11px] whitespace-pre-wrap"
      : "p-2 rounded-xl bg-white border border-gray-300 text-gray-200 text-[11px] whitespace-pre-wrap";
  div.textContent = text;
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
  return div;
}
// AI helpers need the whole page, not just the on-screen window, so draw a
// fresh copy of the page straight from pdf.js at a sane size.
async function capturePageBitmap(maxWidth = 1600) {
  const pdf = currentPdf();
  if (!pdf) return null;
  const doc = await getPdfDoc(pdf);
  if (!doc) return null;
  const page = await doc.getPage(pageNumber());
  const vp = page.getViewport({ scale: 1 });
  const scale = clamp(maxWidth / Math.max(1, vp.width), 0.3, 3);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(vp.width * scale));
  canvas.height = Math.max(1, Math.round(vp.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const task = page.render({ canvasContext: ctx, viewport: page.getViewport({ scale }) });
  await task.promise;
  return canvas;
}
// A scanned-looking drawing sometimes carries real text that the glyphs fail
// to draw (a subset font missing the Latin range is the usual cause). The
// picture alone then reaches the AI as empty boxes. Extract the page text as
// well, normalised and de-duplicated, so reading a drawing does not depend on
// the font being complete.
async function extractPageText(maxChars = 6000) {
  const pdf = currentPdf();
  if (!pdf) return "";
  try {
    const doc = await getPdfDoc(pdf);
    if (!doc) return "";
    const page = await doc.getPage(pageNumber());
    const tc = await page.getTextContent();
    const seen = new Set();
    const parts = [];
    for (const item of tc.items) {
      if (typeof item.str !== "string") continue;
      // Glyph ids that map to nothing arrive as \u0000; a run of them is noise.
      const cleaned = item.str.replace(/\u0000+/g, " ").replace(/\s+/g, " ").trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      parts.push(cleaned);
      if (parts.join(" ").length > maxChars) break;
    }
    return parts.join(" ").slice(0, maxChars);
  } catch (err) {
    console.warn("ดึงข้อความจาก PDF ไม่สำเร็จ", err);
    return "";
  }
}
async function aiImageDataUrl(crop = null, maxWidth = 1600) {
  const canvas = await capturePageBitmap(maxWidth);
  if (!canvas) return "";
  let source = canvas;
  if (crop) {
    const sx = clamp(Math.min(crop.x1, crop.x2), 0, 1) * canvas.width;
    const sy = clamp(Math.min(crop.y1, crop.y2), 0, 1) * canvas.height;
    const sw = Math.max(1, Math.abs(crop.x2 - crop.x1) * canvas.width);
    const sh = Math.max(1, Math.abs(crop.y2 - crop.y1) * canvas.height);
    const c = document.createElement("canvas");
    c.width = Math.round(sw); c.height = Math.round(sh);
    c.getContext("2d").drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
    source = c;
  }
  let out = source;
  if (source.width > maxWidth) {
    const c = document.createElement("canvas");
    c.width = maxWidth;
    c.height = Math.round(source.height * maxWidth / source.width);
    c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
    out = c;
  }
  return out.toDataURL("image/jpeg", 0.8);
}
async function aiRequest(messages) {
  const s = aiSettings();
  
  // Try primary model first, then fallback models
  const modelsToTry = [s.model, ...s.backupModels.filter(m => m !== "")].filter(m => m);
  
  let lastError = null;
  for (const model of modelsToTry) {
    // Backup models may belong to a different provider; use that provider's endpoint.
    const endpoint = (model === s.model) ? s.endpoint : modelEndpoint(model, s.endpoint);
    if (!endpoint) {
      lastError = new Error("ยังไม่ได้ตั้งค่า Endpoint สำหรับโมเดล " + model);
      continue;
    }
    try {
      const headers = {
        "Content-Type": "application/json",
        "HTTP-Referer": location.origin,
        "X-Title": "Hiroisho Pro"
      };
      if (s.key) headers["Authorization"] = `Bearer ${s.key}`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ model, messages, temperature: 0.2 })
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { const j = await res.json(); msg = j.error?.message || j.message || msg; } catch (_) {}
        lastError = new Error(msg);
        continue; // Try next model
      }
      const json = await res.json();
      const content = json.choices?.[0]?.message?.content;
      if (Array.isArray(content)) return content.map(p => p.text || "").join("\n");
      return String(content || "");
    } catch (e) {
      lastError = e;
      continue; // Try next model
    }
  }
  
  // All models failed
  throw lastError || new Error("AI ตอบไม่สำเร็จ: ไม่มีโมเดลใดตอบสำเร็จ");
}
function parseJsonBlock(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.search(/[[{]/);
  if (start < 0) return null;
  const open = raw[start];
  const close = open === "{" ? "}" : "]";
  const end = raw.lastIndexOf(close);
  if (end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (_) {
    return null;
  }
}
async function aiSendQa() {
  if (state.aiState.busy) return;
  const input = $("inputAiQaPrompt");
  const prompt = input?.value.trim();
  if (!prompt) return;
  const s = aiSettings();
  if (!anyModelWorksWithoutKey(s) && !s.key) {
    aiBubble("กรุณาตั้งค่า API Key ก่อนใช้งาน AI (กดปุ่ม ⚙️ API ด้านบน)", "error");
    $("aiApiSettingsPanel")?.classList.remove("hidden");
    return;
  }
  input.value = "";
  aiBubble(prompt, "user");
  const content = [{ type: "text", text: prompt }];
  if ($("chkAiAttachBlueprint")?.checked) {
    const img = await aiImageDataUrl();
    if (img) content.push({ type: "image_url", image_url: { url: img } });
  }
  for (const att of state.ai.attachments) {
    content.push({ type: "image_url", image_url: { url: att.dataUrl } });
  }
  const pending = aiBubble("กำลังคิด…");
  state.aiState.busy = true;
  try {
    const answer = await aiRequest([
      { role: "system", content: "You are a Japanese electrical drawing takeoff assistant. Answer in Thai unless asked otherwise. Be concise and practical." },
      { role: "user", content }
    ]);
    pending?.remove();
    aiBubble(answer || "(ไม่มีคำตอบ)");
  } catch (e) {
    pending?.remove();
    aiBubble("AI ตอบไม่สำเร็จ: " + e.message, "error");
  } finally {
    state.aiState.busy = false;
  }
}
async function aiCountTarget(crop, label) {
  const aiId = $("selectAiTargetEquipment")?.value;
  const cat = state.masterDb.catalog.find(c => c.id === aiId) || currentCatalogItem();
  if (!cat) { showToast("เลือกอุปกรณ์เป้าหมายก่อน", "warn"); return; }
  const img = await aiImageDataUrl(crop);
  if (!img) { showToast("ยังไม่มีแบบแปลนให้ AI อ่าน", "warn"); return; }
  aiBubble(`กำลังนับ "${cat.name}" ${label}…`);
  const prompt = [
    "อ่านภาพแบบไฟฟ้านี้และนับอุปกรณ์เป้าหมาย",
    `อุปกรณ์: ${cat.name}, หมวด: ${cat.category || "-"}, สเปค: ${[cat.spec1, cat.spec2, cat.spec3].filter(Boolean).join(" / ")}`,
    "ตอบเป็น JSON เท่านั้น รูปแบบ: {\"items\":[{\"x\":0.12,\"y\":0.34,\"qty\":1}]}",
    "x,y เป็นพิกัดกึ่งกลางของอุปกรณ์แต่ละชิ้นในภาพ อัตราส่วน 0..1 (ซ้ายบน=0,0)",
    "ถ้าไม่พบอุปกรณ์ให้ตอบ {\"items\":[]}"
  ].join("\n");
  try {
    const answer = await aiRequest([
      { role: "system", content: "You are a precise electrical blueprint symbol counter. Return only JSON." },
      { role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: img } }] }
    ]);
    const parsed = parseJsonBlock(answer);
    const found = Array.isArray(parsed?.items) ? parsed.items : [];
    if (!found.length) { aiBubble("AI ไม่พบอุปกรณ์ในพื้นที่นี้", "error"); return; }
    const box = crop || { x1: 0, y1: 0, x2: 1, y2: 1 };
    pushUndo();
    const ids = [];
    found.forEach(it => {
      const nx = clamp(Number(it.x), 0, 1);
      const ny = clamp(Number(it.y), 0, 1);
      const pt = {
        x: box.x1 + nx * (box.x2 - box.x1),
        y: box.y1 + ny * (box.y2 - box.y1)
      };
      const item = newCountItem(pt, cat, clamp(Number(it.qty) || 1, 1, 99));
      item.color = "#a855f7";
      state.project.items.push(item);
      ids.push(item.id);
    });
    state.ai.lastBatch = ids;
    afterChange();
    aiBubble(`นับได้ ${found.length} จุด (${found.reduce((s, i) => s + (Number(i.qty) || 1), 0)} ตัว)`, "ai");
    showToast(`AI นับอุปกรณ์ ${found.length} จุด`, "success");
  } catch (e) {
    aiBubble("AI นับไม่สำเร็จ: " + e.message, "error");
  }
}
async function aiScanLegend(crop) {
  const img = await aiImageDataUrl(crop);
  if (!img) { showToast("ยังไม่มีแบบแปลน", "warn"); return; }
  aiBubble("กำลังสแกนตาราง Legend…");
  try {
    const answer = await aiRequest([
      { role: "system", content: "You read Japanese electrical drawing legends. Return only JSON." },
      { role: "user", content: [
        { type: "text", text: "อ่านตาราง 凡例/シンボル ในภาพ แล้วตอบ JSON: {\"items\":[{\"category\":\"\",\"name\":\"\",\"spec1\":\"\",\"spec2\":\"\",\"spec3\":\"\"}]} ใช้ชื่ออุปกรณ์ภาษาญี่ปุ่นหรือครึ่งความกว้างคาตาคานะตามที่เห็น" },
        { type: "image_url", image_url: { url: img } }
      ] }
    ]);
    const parsed = parseJsonBlock(answer);
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    if (!items.length) { aiBubble("ไม่พบรายการ Legend", "error"); return; }
    state.ai.legend = items;
    const box = $("aiLegendPreviewBox");
    if (box) {
      box.classList.remove("hidden");
      $("aiLegendPreviewSummary").textContent = `พบ ${items.length} รายการ พร้อมบันทึก`;
    }
    aiBubble(`อ่าน Legend ได้ ${items.length} รายการ กด "บันทึกลงฐานข้อมูล" เพื่อเพิ่ม`, "ai");
  } catch (e) {
    aiBubble("สแกน Legend ไม่สำเร็จ: " + e.message, "error");
  }
}
function saveScannedLegend() {
  const items = state.ai.legend || [];
  if (!items.length) return;
  let added = 0;
  for (const it of items) {
    const name = String(it.name || "").trim();
    if (!name) continue;
    const norm = normalizeCatalogEntry({
      category: String(it.category || "").trim(),
      name,
      spec1: String(it.spec1 || "").trim(),
      spec2: String(it.spec2 || "").trim(),
      spec3: String(it.spec3 || "").trim()
    });
    if (state.masterDb.catalog.some(c =>
      dbKey(c.name) === dbKey(norm.name) && dbKey(c.category) === dbKey(norm.category))) continue;
    state.masterDb.catalog.push({ id: uid("cat"), ...norm, updatedAt: Date.now() });
    added++;
  }
  sortCatalog();
  saveMasterDb();
  refreshMasterDbUI();
  showToast(`บันทึก Legend ${added} รายการลงฐานข้อมูล`, "success");
  if (added) { $("aiLegendPreviewBox")?.classList.add("hidden"); state.ai.legend = null; }
}
function startAiRegion(mode) {
  const s = aiSettings();
  if (!s.key) {
    aiBubble("กรุณาตั้งค่า API Key ก่อน", "error");
    $("aiApiSettingsPanel")?.classList.remove("hidden");
    return;
  }
  if (!state.baseW) { showToast("เปิดแบบแปลนก่อน", "warn"); return; }
  state.ai.mode = mode;
  setTool("select");
  $("aiRegionBanner")?.classList.remove("hidden");
  floatRestorePos("aiRegionBanner");
  const text = $("aiRegionBannerText");
  if (text) text.textContent = mode === "legend-region" ? "ลากกรอบครอบตาราง Legend" : "ลากกรอบพื้นที่ที่ต้องการให้ AI อ่าน";
  $("btnConfirmPolyZone")?.classList.add("hidden");
  $("btnUndoPolyPoint")?.classList.add("hidden");
  $("btnRedrawAiRegion")?.classList.toggle("hidden", !state.ai.lastBox);
  showToast("ลากกรอบบนแบบแปลน", "info");
}
function runAiRegionJob() {
  const mode = state.ai.mode;
  state.ai.mode = null;
  $("aiRegionBanner")?.classList.add("hidden");
  if (!state.ai.box) return;
  if (mode === "legend-region") aiScanLegend(state.ai.box);
  else if (mode === "wire-region") aiWireRegion(state.ai.box);
  else aiCountTarget(state.ai.box, "ในโซน");
}
async function aiWireRegion(crop) {
  const cfg = wirePreset();
  const img = await aiImageDataUrl(crop);
  aiBubble("กำลังอ่านเส้นสายในโซน…");
  try {
    const answer = await aiRequest([
      { role: "system", content: "You trace cable routes on electrical drawings. Return only JSON." },
      { role: "user", content: [
        { type: "text", text: "อ่านเส้นสายไฟ/ท่อในภาพ ตอบ JSON: {\"runs\":[{\"points\":[[0.1,0.2],[0.5,0.6]],\"label\":\"VVF 2.0-2C\"}]} โดย points เป็นพิกัด 0..1 ของภาพ" },
        { type: "image_url", image_url: { url: img } }
      ] }
    ]);
    const parsed = parseJsonBlock(answer);
    const runs = Array.isArray(parsed?.runs) ? parsed.runs : [];
    if (!runs.length) { aiBubble("AI ไม่พบเส้นสายในพื้นที่นี้", "error"); return; }
    pushUndo();
    for (const run of runs) {
      const points = (run.points || []).map(p => ({
        x: crop.x1 + clamp(Number(p[0]), 0, 1) * (crop.x2 - crop.x1),
        y: crop.y1 + clamp(Number(p[1]), 0, 1) * (crop.y2 - crop.y1)
      }));
      if (points.length < 2) continue;
      const item = newWireItem(points, cfg);
      item.color = "#38bdf8";
      state.project.items.push(item);
    }
    afterChange();
    aiBubble(`เพิ่มเส้นสาย ${runs.length} เส้น (ตรวจสอบและปรับระยะได้)`, "ai");
  } catch (e) {
    aiBubble("AI อ่านสายไม่สำเร็จ: " + e.message, "error");
  }
}
function aiUndoLastBatch() {
  if (!state.ai.lastBatch.length) return;
  pushUndo();
  removeItemIds(state.ai.lastBatch);
  state.ai.lastBatch = [];
  afterChange();
  showToast("ลบรายการที่ AI เพิ่มล่าสุดแล้ว", "success");
}

/* ------------------------------------------------------------------ *
 * 17. Tool panels: wire preset, rack mode, favorites
 * ------------------------------------------------------------------ */
function readWireForm() {
  const wiringMethod = $("selectWiringMethod")?.value || "ｺ";
  const isPipe = wiringMethod === "ｶ" || wiringMethod === "PF";
  const sharedConduit = Boolean($("chkUseSharedConduit")?.checked);
  const allowConduit = isPipe && !sharedConduit;
  return {
    side: $("selectWireSideType")?.value || "一般",
    circuit: $("inputWireCircuitName")?.value.trim() || "",
    wireType: $("selectWireType")?.value || state.masterDb.wireTypes[0] || "",
    wireSize: $("selectWireSize")?.value || state.masterDb.wireSizes[0] || "",
    wireCount: clamp(Number($("inputWireCount")?.value) || 1, 1, 99),
    conduitCount: allowConduit ? clamp(Number($("inputConduitCount")?.value) || 0, 0, 99) : 0,
    wiringMethod,
    conduitMethod: allowConduit ? ($("selectConduitMethod")?.value || "ｲ") : "",
    conduitType: allowConduit ? ($("selectConduitType")?.value || state.masterDb.conduitTypes[0] || "") : "",
    sharedConduit: isPipe && sharedConduit,
    extras: []
  };
}
function invalidateWirePreset() {
  renderWirePresetBox();
}
function confirmWirePreset() {
  state.confirmedWirePreset = { ...readWireForm(), extras: [...(state.confirmedWirePreset?.extras || [])] };
  renderWirePresetBox();
  showToast("ตั้งชุดสายหลักแล้ว ลากเส้นได้เลย", "success");
}
function addExtraWire() {
  const cfg = state.confirmedWirePreset || readWireForm();
  const extra = {
    wireType: $("selectWireType")?.value || cfg.wireType,
    wireSize: $("selectWireSize")?.value || cfg.wireSize,
    wireCount: clamp(Number($("inputWireCount")?.value) || 1, 1, 99)
  };
  if (!extra.wireType || !extra.wireSize) { showToast("เลือกชนิด/ขนาดสายก่อน", "warn"); return; }
  if (!state.confirmedWirePreset) state.confirmedWirePreset = { ...cfg, extras: [] };
  state.confirmedWirePreset.extras.push(extra);
  renderWirePresetBox();
  showToast("เพิ่มสายร่วมท่อแล้ว", "success");
}
function renderWirePresetBox() {
  const box = $("confirmedWirePresetContent");
  const list = $("extraWireBundleList");
  if (!box || !list) return;
  const cfg = state.confirmedWirePreset;
  if (!cfg) {
    box.innerHTML = `ยังไม่ได้กดยืนยันชุดสาย — เลือกสเปคด้านบนแล้วกด "✔ ตั้งเป็นสายหลัก" (ค่าที่ตั้งไว้จะคงอยู่ให้ลากต่อเนื่องได้จนกว่าจะกดล้างค่า)`;
    box.className = "text-[10px] font-gothic text-gray-400 italic";
    list.innerHTML = "";
    return;
  }
  box.className = "text-[10px] font-gothic text-amber-200";
  box.innerHTML = `${escapeHtml(cfg.side)} ${escapeHtml(cfg.circuit || "")} · ${escapeHtml(cfg.wireType)} ${escapeHtml(cfg.wireSize)} ×${cfg.wireCount} · ท่อ ${escapeHtml(cfg.conduitType || "-")} ×${cfg.conduitCount}`;
  list.innerHTML = (cfg.extras || []).map((e, i) => `
    <div class="flex items-center justify-between px-1.5 py-0.5 rounded bg-gray-50 border border-gray-200">
      <span>+ ${escapeHtml(e.wireType)} ${escapeHtml(e.wireSize)} ×${e.wireCount}</span>
      <button type="button" class="text-rose-400" data-extra-del="${i}">✕</button>
    </div>`).join("");
  list.querySelectorAll("[data-extra-del]").forEach(btn => {
    btn.addEventListener("click", () => {
      cfg.extras.splice(Number(btn.dataset.extraDel), 1);
      renderWirePresetBox();
    });
  });
}
function updateConduitVisibility() {
  const method = $("selectWiringMethod")?.value || "ｺ";
  const isPipe = method === "ｶ" || method === "PF";
  const sharedConduit = Boolean($("chkUseSharedConduit")?.checked);
  // The shared-conduit checkbox applies to pipe methods only.
  $("sharedConduitRow")?.classList.toggle("hidden", !isPipe);
  // Conduit type/method show only for pipe methods that are NOT shared.
  const showConduit = isPipe && !sharedConduit;
  $("conduitConfigRow")?.classList.toggle("hidden", !showConduit);
  const cc = $("inputConduitCount");
  if (cc) {
    if (!showConduit) cc.value = "0";
    else if (isPipe && Number(cc.value) < 1) cc.value = "1";
  }
  invalidateWirePreset();
}
function setRackMode(mode) {
  const next = mode === "vertical" ? "vertical" : "horizontal";
  state.rackMode = next;
  localStorage.setItem("hiroisho_rack_mode", next);
  const h = $("btnRackModeHoriz"), v = $("btnRackModeVert");
  if (h) h.className = `py-1 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 ${next === "horizontal" ? "bg-orange-600 text-white" : "bg-gray-100 text-gray-700"}`;
  if (v) v.className = `py-1 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 ${next === "vertical" ? "bg-orange-600 text-white" : "bg-gray-100 text-gray-700"}`;
  if (state.tool === "rack") {
    state.draft = null;
    state.wireDrag = null;
    state.wireArmed = null;
    state.riserDrag = null;
    state.riserPlacedId = null;
    if (next === "vertical") {
      applyRiserMemo();
      showWireTouchBar();
    } else {
      resetRiserDefaults();
      hideWireTouchBar();
      const badge = $("liveWireLengthBadge");
      if (badge) badge.textContent = "0.00m";
    }
    $("wireHorizontalControls")?.classList.toggle("hidden", next === "vertical");
    syncWireFloatingModeTitle();
    syncRiserUI();
    drawOverlay();
  }
}
function renderFavorites() {
  const box = $("favoriteColorsContainer");
  if (!box) return;
  box.innerHTML = state.favoriteColors.map(c => `
    <button type="button" class="w-6 h-6 rounded-full border-2 ${c === state.selectedColor ? "border-white scale-110" : "border-gray-600"}" style="background:${c}" data-color="${c}" title="${c}"></button>
  `).join("");
  box.querySelectorAll("[data-color]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.selectedColor = btn.dataset.color;
      const item = selectedItem();
      if (item) { item.color = state.selectedColor; item.updatedAt = Date.now(); afterChange(); }
      renderFavorites();
    });
  });
}
function addFavoriteColor(color) {
  if (!state.favoriteColors.includes(color)) state.favoriteColors.push(color);
  writeJSON("hiroisho_fav_colors", state.favoriteColors);
  state.selectedColor = color;
  renderFavorites();
}
function syncInputModeUI() {
  document.querySelectorAll(".input-mode-btn").forEach(b => {
    const active = b.dataset.inputmode === state.inputMode;
    b.className = `input-mode-btn px-1.5 py-0.5 rounded text-[11px] font-semibold ${active ? "bg-sky-500 text-gray-950" : "text-gray-700 hover:bg-gray-200"}`;
  });
  // Keep the pen HUD in step with every route into/out of pen mode (button,
  // P shortcut, restored saved mode at boot, and the first detected stylus).
  renderPenHud();
}
function togglePalm() {
  state.palmRejection = !state.palmRejection;
  localStorage.setItem("hiroisho_palm", state.palmRejection ? "1" : "0");
  syncPalmButton();
  if (state.palmRejection) showToast("กันฝ่ามือ: เปิด (ใช้ปากกาแตะจอได้เท่านั้น)", "success");
  else showToast("กันฝ่ามือ: ปิด", "info");
}
function syncPalmButton() {
  const b = $("btnPalmRejection");
  if (!b) return;
  const span = b.querySelector("span:last-child");
  if (span) span.textContent = `กันฝ่ามือ: ${state.palmRejection ? "เปิด" : "ปิด"}`;
  b.classList.toggle("bg-sky-600", state.palmRejection);
  b.classList.toggle("text-white", state.palmRejection);
}
/* ---- US-29: tag plate opacity (white background behind tag labels) ---- *
 * This slider owns ONE thing: the white plate under the tag text. Wires,
 * count dots, tag text colour and annotation opacity are separate settings
 * and are never touched from here, so the 0.5 mm line rule and the export
 * match the screen exactly (same renderer, same state value).
 * --------------------------------------------------------------------- */
function syncTagPlateUI() {
  const pct = Math.round(tagPlateAlpha() * 100);
  const slider = $("inputTagPlateOpacity");
  const num = $("inputTagPlateOpacityNumber");
  const val = $("tagPlateOpacityValue");
  const help = $("tagPlateOpacityHelp");
  const reset = $("btnResetTagPlateOpacity");
  if (slider && document.activeElement !== slider) slider.value = String(pct);
  if (num && document.activeElement !== num) num.value = String(pct);
  if (val) val.textContent = `${pct} %`;
  if (help) help.classList.toggle("tag-plate-help-warn", pct < 40);
  // Reset is only meaningful when something differs from the 0% default.
  if (reset) reset.disabled = pct === Math.round(TAG_PLATE_DEFAULT * 100);
}
// a is 0..1. Nothing else in the drawing reads this value.
function setTagPlateAlpha(a, { persist = true } = {}) {
  const next = clamp(Number(a), 0, 1);
  state.tagPlateAlpha = Number.isFinite(next) ? next : TAG_PLATE_DEFAULT;
  state.project.tagPlateAlpha = state.tagPlateAlpha;
  if (persist) {
    try { localStorage.setItem(TAG_PLATE_LS_KEY, String(state.tagPlateAlpha)); } catch (_) {}
    schedulePersist();
  }
  syncTagPlateUI();
  // Screen preview is immediate: overlay and the exported layer share this.
  drawOverlayNow();
}
function bindTagPlateOpacity() {
  const commit = (raw) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    setTagPlateAlpha(clamp(Math.round(n), 0, 100) / 100);
  };
  const slider = $("inputTagPlateOpacity");
  // "input" previews live while dragging; the value is stored on every step,
  // which is cheap (one localStorage write per step of 5%).
  slider?.addEventListener("input", (e) => commit(e.target.value));
  const num = $("inputTagPlateOpacityNumber");
  num?.addEventListener("change", (e) => {
    const n = Number(e.target.value);
    // Out of range (typed 500 or -3) is clamped, not rejected, so the field
    // never keeps a number the slider cannot show.
    commit(Number.isFinite(n) ? clamp(Math.round(n), 0, 100) : Math.round(tagPlateAlpha() * 100));
    num.value = String(Math.round(tagPlateAlpha() * 100));
  });
  // Enter commits at once instead of waiting for the blur.
  num?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); num.blur(); commit(num.value); }
  });
  $("btnResetTagPlateOpacity")?.addEventListener("click", () => setTagPlateAlpha(TAG_PLATE_DEFAULT));
}
function setupHeaderMore() {
  const slot = $("headerMoreSlot");
  if (!slot) return;
  slot.innerHTML = "";
  // The folded app-bar buttons live in this slot as well, in their own list so
  // the extra commands below never move them.
  const folded = document.createElement("div");
  folded.id = "headerFoldedList";
  folded.className = "space-y-1.5";
  slot.appendChild(folded);
  const actions = [
    ["folder-kanban", "โครงการ", () => { renderSavedProjects(); openModal("modalProjects"); }],
    ["clipboard-list", "ตารางสรุป", () => openHiroisho()],
    // These two fold into this menu below 1100px; the rows above are the
    // always-present shortcuts, so the real buttons are reached by id.
    ["sparkles", "ผู้ช่วย AI", () => $("btnOpenAiAssistant")?.click()],
    ["users", "แชร์ห้อง", () => { renderCollabUI(); openModal("modalCollab"); }],
    ["ruler", "Ortho", () => toggleOrtho()],
    ["hand", "กันฝ่ามือ", () => togglePalm()]
  ];
  for (const [icon, label, fn] of actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "px-2 py-1.5 rounded-lg bg-white hover:bg-gray-100 border border-gray-300 text-gray-700 text-xs font-semibold flex items-center gap-1.5";
    b.innerHTML = `<i data-lucide="${icon}" class="w-3.5 h-3.5 text-amber-300"></i><span>${escapeHtml(label)}</span>`;
    b.addEventListener("click", () => { $("headerMoreMenu")?.classList.add("hidden"); fn(); });
    slot.appendChild(b);
  }
  const moreBtn = $("btnHeaderMore");
  const moreMenu = $("headerMoreMenu");
  moreBtn?.addEventListener("click", () => {
    if (!moreMenu) return;
    const opening = moreMenu.classList.contains("hidden");
    moreMenu.classList.toggle("hidden", !opening);
    moreBtn.setAttribute("aria-expanded", opening ? "true" : "false");
    if (!opening) return;
    // Only one overlay at a time on tablet/phone: an expanded data tray would
    // sit on top of the menu and the two would look like they are fighting.
    if (window.innerWidth < 1280 && trayExpanded()) setTrayExpanded(false);
    placeHeaderMoreMenu();
  });
  window.addEventListener("resize", () => {
    if (!moreMenu || moreMenu.classList.contains("hidden")) return;
    // Above 1100px the folded buttons are back on the bar itself.
    if (window.innerWidth >= 1100) {
      moreMenu.classList.add("hidden");
      moreBtn?.setAttribute("aria-expanded", "false");
      return;
    }
    placeHeaderMoreMenu();
  });
}
/* The menu hangs under the ⋯ button, which sits at the far right of the bar,
   so at every width it used to run underneath the right-hand control rail
   (52px) and lose to it in the paint order: the rail's icons were drawn on top
   of the menu rows and the menu looked cut in half. The panel now ends 4px
   before that rail (or before the expanded tray) and never overlaps it. */
function placeHeaderMoreMenu() {
  const menu = $("headerMoreMenu");
  const cluster = $("headerRightCluster");
  if (!menu || !cluster) return;
  const cr = cluster.getBoundingClientRect();
  const sb = $("rightSidebar");
  const sr = sb ? sb.getBoundingClientRect() : null;
  let shift = 0;
  if (sr && sr.width > 0 && sr.left < cr.right) shift = Math.round(cr.right - sr.left) + 4;
  // Never push the panel so far left that it leaves the screen.
  const width = menu.offsetWidth || 256;
  const maxShift = Math.max(0, Math.round(cr.right - 8 - width));
  menu.style.right = Math.min(shift, maxShift) + "px";
}
function openHiroisho() {
  renderHiroishoFilters();
  renderHiroishoTable();
  openModal("modalHiroisho");
}
function renderAll() {
  drawOverlay();
  refreshPageItemsList();
  updateInspector();
  updateUndoButtons();
  syncLayerPanel();
  syncCrosshair();
  rebuildPdfSelect();
  syncScaleSelect();
  refreshProjectUI();
  renderWirePresetBox();
  syncBackgroundImageUI();
  setRackMode(state.rackMode || "horizontal");
  renderPenHud();
}

/* ===================================================================== *
 * US-30 — SketchUp-style workspace shell
 *
 * Only layout moves here. Every button keeps its id, data attribute and
 * handler: the five takeoff tools are MOVED (not cloned) from the header
 * into the left rail, the annotation tools into the tool shelf, and the
 * right sidebar becomes an accordion tray. Drawing, hit test, export and
 * the project schema are untouched.
 * ===================================================================== */
const US30_LS_PREFIX = "hiroisho_us30_";
// US-36: plan first (it is the setup step), records last (it is the output).
const TRAY_SECTIONS = ["plan", "selection", "tool", "colors", "layers", "records"];

function us30Stored(key, fallback) {
  try {
    const raw = localStorage.getItem(US30_LS_PREFIX + key);
    return raw === null ? fallback : raw;
  } catch (_) { return fallback; }
}
function us30Store(key, value) {
  try { localStorage.setItem(US30_LS_PREFIX + key, value); } catch (_) {}
}

/* ---- Right tray: expand / collapse + accordion ---------------------- *
 * Wide desktop starts expanded; tablet and mobile start collapsed and the
 * tray opens as an overlay sheet with a scrim, so it never squeezes the
 * drawing area on a small screen.
 * -------------------------------------------------------------------- */
function trayIsPhone() { return window.innerWidth < 640; }
function trayIsTablet() { return window.innerWidth >= 640 && window.innerWidth < 1024; }
function trayDefaultExpanded() { return window.innerWidth >= 1280; }

function traySectionOpen(sid) {
  const sec = document.querySelector(`[data-tray-section="${sid}"]`);
  return !!sec && sec.classList.contains("is-open");
}
// State is kept per section in localStorage so a reload opens the same parts.
function applyTraySectionState() {
  for (const sid of TRAY_SECTIONS) {
    const sec = document.querySelector(`[data-tray-section="${sid}"]`);
    if (!sec) continue;
    const btn = sec.querySelector("[data-tray-toggle]");
    // layers/plan/tool stay closed until the user opens them (SketchUp tray).
    const saved = us30Stored("sec_" + sid, sid === "records" ? "1" : "0");
    const open = saved === "1";
    sec.classList.toggle("is-open", open);
    if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  }
}
function setTraySection(sid, open) {
  const sec = document.querySelector(`[data-tray-section="${sid}"]`);
  if (!sec) return;
  sec.classList.toggle("is-open", !!open);
  const btn = sec.querySelector("[data-tray-toggle]");
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  us30Store("sec_" + sid, open ? "1" : "0");
}
function toggleTraySection(sid) { setTraySection(sid, !traySectionOpen(sid)); }

// Open a section without closing the others, the way a tray behaves.
function ensureTraySectionOpen(sid) {
  if (!traySectionOpen(sid)) setTraySection(sid, true);
}

function trayExpanded() {
  const sb = $("rightSidebar");
  return !!sb && !sb.classList.contains("is-collapsed");
}
function setTrayExpanded(expand) {
  const sb = $("rightSidebar");
  if (!sb) return;
  const want = !!expand;
  sb.classList.remove("hidden");
  sb.classList.toggle("is-collapsed", !want);
  sb.classList.toggle("is-overlay", want && !(window.innerWidth >= 1280));
  // The dim only exists for the small-screen overlay tray. Between 1024 and
  // 1279 the tray is still an overlay, but dimming the drawing there is wrong
  // (it hid the sheet), so the scrim is limited to the phone layout.
  $("trayScrim")?.classList.toggle("is-visible", want && window.innerWidth < 640);
  document.body.classList.toggle("tray-open-overlay", want && window.innerWidth < 1024);
  us30Store("tray_expanded", want ? "1" : "0");
  // A drawer that grows back needs the sheet re-fitted to the new size.
  requestAnimationFrame(() => {
    try { fitToScreen({ remember: false }); } catch (_) {}
    floatSyncAll();
  });
  if (window.lucide?.createIcons) window.lucide.createIcons();
}
function toggleTray() { setTrayExpanded(!trayExpanded()); }
// Rail icon on a collapsed tray: expand, then open that section.
function openTraySectionFromRail(sid) {
  if (!trayExpanded()) setTrayExpanded(true);
  ensureTraySectionOpen(sid);
  const sec = document.querySelector(`[data-tray-section="${sid}"]`);
  sec?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/* ---- Left rail: the five takeoff tools ----------------------------- */
function leftRailCollapsed() {
  return document.body.classList.contains("rail-collapsed");
}
function setLeftRailCollapsed(collapsed) {
  document.body.classList.toggle("rail-collapsed", !!collapsed);
  us30Store("rail_collapsed", collapsed ? "1" : "0");
  requestAnimationFrame(() => {
    try { fitToScreen({ remember: false }); } catch (_) {}
    floatSyncAll();
  });
}

/* ---- Moving the controls (never cloning) --------------------------- */
function bootShell() {
  // 1. The five takeoff tools: header cluster -> left rail.
  const cluster = $("headerToolCluster");
  const rail = $("railTools");
  if (cluster && rail) {
    // Every button is moved by reference: listeners and ids survive.
    [...cluster.querySelectorAll("button")].forEach((btn) => {
      btn.classList.add("rail-tool");
      // The Thai label moves from the button text into a hover card, so the
      // rail stays 52px wide without losing the name.
      const label = btn.querySelector("span")?.textContent?.trim() || "";
      const tip = `${label}${btn.title && /คีย์ลัด:/.test(btn.title) ? " (" + (btn.title.match(/คีย์ลัด:\s*([^)\s]+)/) || ["", ""])[1] + ")" : ""}`;
      if (label) btn.dataset.tip = tip;
      // US-57/63: the guide tool's hover card explains both straight drag and
      // the click-by-click chain that ends with Enter or 'จบเส้นนำสาย'.
      if (btn.dataset.tool === "guide") btn.dataset.tip = "เส้นนำสาย (G) — ลาก A ไป B เพื่อได้เส้นตรง หรือคลิกทีละจุดเพื่อหักเลี้ยว แล้วกด Enter หรือ ‘จบเส้นนำสาย’";
      // aria-label keeps the name for screen readers after the span is hidden.
      if (label) btn.setAttribute("aria-label", label);
      rail.appendChild(btn);
    });
    cluster.remove();
  }
  // 2. Annotation tools + utility toggles already live in the shelf markup,
  //    which is where they end up; only their classes are tagged here.
  document.querySelectorAll("#shelfAnnotTools button").forEach((b) => b.classList.add("shelf-tool"));

  // 3. Tray/rail state, then the shortcut-visible aria labels.
  applyTraySectionState();
  const expandPref = us30Stored("tray_expanded", trayDefaultExpanded() ? "1" : "0");
  setTrayExpanded(expandPref === "1");
  if (us30Stored("rail_collapsed", "0") === "1") setLeftRailCollapsed(true);

  buildMobileDock();
  fillMobileSheet();
  layoutAppBar();
  bindAppBarLayout();
  syncShellForWidth();
}

/* ---- Mobile dock + sheet ------------------------------------------ */
function buildMobileDock() {
  const dock = $("mobileDockTools");
  const rail = $("railTools");
  if (!dock || !rail) return;
  dock.innerHTML = "";
  for (const btn of rail.querySelectorAll("button")) {
    // A visual mirror of the rail tool for the bottom dock. It calls the same
    // rail button, so there is still exactly one handler per tool.
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "dock-tool";
    copy.dataset.dockTool = btn.dataset.tool || "";
    copy.title = btn.title || "";
    copy.innerHTML = btn.innerHTML;
    // Thai short name from the rail tooltip ("นับอุปกรณ์ (2)" -> "นับอุปกรณ์").
    copy.setAttribute("aria-label", (btn.dataset.tip || btn.title || "").replace(/\s*\(.*$/, ""));
    copy.dataset.tip = copy.getAttribute("aria-label");
    copy.querySelectorAll("span").forEach((s) => s.remove());
    copy.addEventListener("click", () => btn.click());
    dock.appendChild(copy);
  }
  syncDockActive();
}
function syncDockActive() {
  const tool = state.tool;
  document.querySelectorAll("#mobileDockTools [data-dock-tool]").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.dockTool === tool);
  });
}

// The phone sheet holds the same shelf controls, moved in and out of the
// sheet, so again nothing is duplicated.
function fillMobileSheet() {
  const body = $("mobileToolsBody");
  const annot = $("shelfAnnotTools");
  const util = $("shelfUtility");
  if (!body || !annot || !util) return;
  body.innerHTML = "";
  const wrapA = document.createElement("div");
  wrapA.className = "sheet-group";
  wrapA.dataset.sheetGroup = "annot";
  const wrapU = document.createElement("div");
  wrapU.className = "sheet-group";
  wrapU.dataset.sheetGroup = "util";
  body.appendChild(wrapA);
  body.appendChild(wrapU);
}
function moveShelfIntoSheet() {
  const body = $("mobileToolsBody");
  if (!body || body.dataset.filled === "1") return;
  const annot = $("shelfAnnotTools");
  const util = $("shelfUtility");
  const wa = body.querySelector('[data-sheet-group="annot"]');
  const wu = body.querySelector('[data-sheet-group="util"]');
  if (annot && wa) wa.appendChild(annot);
  if (util && wu) wu.appendChild(util);
  body.dataset.filled = "1";
}
function moveShelfBack() {
  const shelf = $("toolShelf");
  const annot = $("shelfAnnotTools");
  const util = $("shelfUtility");
  const body = $("mobileToolsBody");
  if (!shelf) return;
  const sep = shelf.querySelector(".shelf-sep");
  if (annot && annot.parentElement !== shelf) shelf.insertBefore(annot, sep || null);
  // US-66: keep the Ortho chip to the LEFT of 'เครื่องมือวาด' after the sheet
  // closes instead of appending it to the right.
  if (util && util.parentElement !== shelf) shelf.insertBefore(util, $("btnMobileTools") || null);
  if (body) body.dataset.filled = "0";
}
function setMobileSheetOpen(open) {
  const sheet = $("mobileToolsSheet");
  if (!sheet) return;
  if (open) moveShelfIntoSheet(); else moveShelfBack();
  sheet.classList.toggle("hidden", !open);
  $("btnMobileTools")?.setAttribute("aria-expanded", open ? "true" : "false");
  document.body.classList.toggle("mobile-sheet-open", !!open);
  if (window.lucide?.createIcons) window.lucide.createIcons();
}
function toggleMobileSheet() {
  setMobileSheetOpen($("mobileToolsSheet")?.classList.contains("hidden"));
}

/* ---- Width reactions ---------------------------------------------- */
/* ---- App bar: fold, never clip (PM review) ------------------------- *
 * Above 1099px every secondary action sits on the bar. Below that the four
 * that matter least (AI, share, save, Drive) move into the ⋯ menu, which
 * appears at the same moment. Moving the BUTTONS (not copies) keeps their
 * ids, handlers and the Drive "hidden" rule intact, and the bar can never
 * push its rightmost control off the screen.
 * -------------------------------------------------------------------- */
function layoutAppBar() {
  const bar = $("appBar");
  const slot = $("headerMoreSlot");
  const more = $("btnHeaderMore");
  if (!bar || !slot || !more) return;
  const compact = window.innerWidth < 1100;
  const items = [...bar.querySelectorAll("[data-more-item]")];
  for (const btn of items) {
    if (compact) {
      // A placeholder holds the exact spot on the bar while the real button
      // moves into the ⋯ menu: ids, handlers and CSS follow the node.
      let home = btn.previousElementSibling;
      if (!home || !home.classList.contains("appbar-home") || home.dataset.for !== btn.id) {
        home = document.createElement("span");
        home.className = "appbar-home";
        home.dataset.for = btn.id;
        home.hidden = true;
        btn.parentElement.insertBefore(home, btn);
      }
      ($("headerFoldedList") || slot).appendChild(btn);
    } else {
      const holder = [...bar.querySelectorAll(".appbar-home")].find(h => h.dataset.for === btn.id);
      if (holder) holder.after(btn);
    }
  }
  more.style.display = compact ? "inline-flex" : "none";
  more.setAttribute("aria-expanded", "false");
  if (!compact) $("headerMoreMenu")?.classList.add("hidden");
}

function bindAppBarLayout() {
  let t = null;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => { layoutAppBar(); syncShellForWidth(); }, 120);
  });
  window.addEventListener("load", layoutAppBar);
}

function syncShellForWidth() {
  const sb = $("rightSidebar");
  if (!sb) return;
  // Below 1280 the tray is an overlay; it must not stay "expanded" in the
  // flex row or the canvas would shrink instead.
  if (window.innerWidth < 1280) {
    sb.classList.add("is-overlay");
  } else if (trayExpanded()) {
    sb.classList.remove("is-overlay");
  }
  // A dim behind the tray is only for the overlay mode (tablet/phone). On a
  // desktop the tray sits inline and dimming the drawing is wrong.
  $("trayScrim")?.classList.toggle("is-visible",
    trayExpanded() && window.innerWidth < 640);
  if (window.innerWidth >= 640) $("trayScrim")?.classList.remove("is-visible");
  // Narrow screens keep the tools in the dock: an open sheet there would
  // cover the drawing for no reason.
  if (window.innerWidth >= 1024) setMobileSheetOpen(false);
  syncDockActive();
  requestAnimationFrame(() => { try { fitToScreen({ remember: false }); } catch (_) {} });
}

/* ---- Section followers: selection, tool, records ------------------- */
// Selecting an item on the canvas opens the selection section without
// closing anything else. updateInspector() runs on every selection change.
function followSelectionInTray() {
  const inspector = $("selectedItemInspector");
  const empty = $("traySelectionEmpty");
  const has = !!inspector && !inspector.classList.contains("hidden");
  if (empty) empty.classList.toggle("hidden", has);
  if (has && trayExpanded()) ensureTraySectionOpen("selection");
}
// Switching to a drawing tool opens the tool settings; the user can still
// close it by hand afterwards.
function followToolInTray(tool) {
  const count = $("panelCountSettings"), wire = $("panelWireSettings"), rack = $("panelRackSettings");
  const hub = $("panelHubSettings");
  const annot = $("panelAnnotSettings");
  const own = (tool === "count" && count) || ((tool === "wire" || tool === "riser") && wire)
    || (tool === "hub" && hub)
    || (tool === "rack" && rack) || (typeof isAnnotTool === "function" && isAnnotTool(tool) && annot);
  const empty = $("trayToolSettingsEmpty");
  if (empty) empty.classList.toggle("hidden", !!own);
  const lineWeight = $("panelLineWeight");
  if (lineWeight) lineWeight.classList.toggle("hidden", typeof isAnnotTool === "function" && isAnnotTool(tool));
  const riserShapePanel = $("panelRiserShape");
  if (riserShapePanel) riserShapePanel.classList.toggle("hidden", typeof isAnnotTool === "function" && isAnnotTool(tool));
  if (own && trayExpanded() && tool !== state.us30LastTool) ensureTraySectionOpen("tool");
  state.us30LastTool = tool;
}
// Keep the tray record badge and the rail badge in step with the page list.
function syncTrayBadges() {
  // Same count the records head shows (items on the current page), so the two
  // badges can never disagree.
  const n = takeoffPageItems().length;
  // The layer counter lives in the tray; refresh it here too so a page-item or
  // page change never leaves a stale 7/7 behind.

  const a = $("rightSidebarCountBadge");
  const b = $("trayRailRecordsBadge");
  if (a) a.textContent = String(n);
  if (b) b.textContent = String(n);
}

/* ---- Annotation palette ------------------------------------------- */
// The list now floats over the canvas. Its open/closed state is remembered,
// and a click outside it or Esc closes it.
function syncAnnotPalettePosition() {
  const el = $("annotListPanel");
  if (!el || el.classList.contains("hidden")) return;
  // Anchored above the zoom HUD, inside the canvas, never over the tray.
  const main = $("canvasWorkspace");
  if (!main) return;
  const r = main.getBoundingClientRect();
  el.style.maxHeight = Math.max(200, Math.min(r.height * 0.55, 520)) + "px";
}

// Open/close the floating markup list. force === undefined toggles.
function toggleAnnotPalette(force) {
  const el = $("annotListPanel");
  if (!el) return;
  const show = force === undefined ? el.classList.contains("hidden") : !!force;
  el.classList.toggle("hidden", !show);
  $("btnAnnotPanel")?.classList.toggle("is-active", show);
  if (show) { renderAnnotList(); syncAnnotPalettePosition(); floatRestorePos("annotListPanel"); }
}

/* ---- Floating windows: free drag, remembered position, kept on screen ---- *
 * Every small overlay that floats over the drawing (pen HUD, wire/riser/rack
 * bar, guide finish bar, zoom bar, AI region banner and annotation palette)
 * can be dragged by its grip. Positions are stored relative to the workspace
 * so they survive reloads and are clamped when the screen or tray changes.
 * The AI chat window keeps its own existing viewport-fixed drag behaviour.
 * ------------------------------------------------------------------------- */
const FLOAT_POS_LS_KEY = "hiroisho_float_positions";
const FLOAT_WINDOW_IDS = ["penModeHud", "wireTouchFloatingBar", "guideChainFloatingBar",
  "zoomHudBar", "aiRegionBanner", "annotListPanel"];
const FLOAT_EDGE_PAD = 4;
function floatPositionsRead() {
  try {
    const raw = readJSON(FLOAT_POS_LS_KEY, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (_) { return {}; }
}
function floatPositionsWrite(all) {
  try { writeJSON(FLOAT_POS_LS_KEY, all); } catch (_) {}
}
function floatSavePosition(id, relX, relY) {
  if (!id || !Number.isFinite(relX) || !Number.isFinite(relY)) return;
  const all = floatPositionsRead();
  all[id] = { x: Math.round(relX), y: Math.round(relY) };
  floatPositionsWrite(all);
}
function floatDeletePosition(id) {
  const all = floatPositionsRead();
  if (!(id in all)) return;
  delete all[id];
  floatPositionsWrite(all);
}
// Visible workspace bounds minus the collapsed side rails that overlay the
// canvas on phones/tablets, so a dragged panel never disappears under them.
function floatSafeBounds() {
  const ws = $("canvasWorkspace");
  if (!ws) return null;
  const wr = ws.getBoundingClientRect();
  if (!wr.width || !wr.height) return null;
  let left = wr.left, top = wr.top, right = wr.right, bottom = wr.bottom;
  const lr = $("leftRail");
  if (lr) {
    const r = lr.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.right > wr.left + 1 && r.right < wr.right - 1) left = Math.max(left, r.right);
  }
  const sb = $("rightSidebar");
  if (sb) {
    const r = sb.getBoundingClientRect();
    // Exclude any right-side panel that overlays the workspace: the collapsed
    // rail (52px) on phones/tablets and also the expanded overlay tray at
    // 640-1279px, so a dragged window can never sit hidden underneath it.
    if (r.width > 0 && r.height > 0 && r.left > wr.left + 1 && r.left < wr.right - 1) right = Math.min(right, r.left);
  }
  left += FLOAT_EDGE_PAD; top += FLOAT_EDGE_PAD; right -= FLOAT_EDGE_PAD; bottom -= FLOAT_EDGE_PAD;
  if (right - left < 60) { left = wr.left + FLOAT_EDGE_PAD; right = wr.right - FLOAT_EDGE_PAD; }
  if (bottom - top < 40) { top = wr.top + FLOAT_EDGE_PAD; bottom = wr.bottom - FLOAT_EDGE_PAD; }
  return { left, top, right, bottom };
}
function floatApplyPosition(el, absX, absY, { save = false } = {}) {
  if (!el) return null;
  const b = floatSafeBounds();
  if (!b) return null;
  const w = el.offsetWidth || 0, h = el.offsetHeight || 0;
  const x = clamp(absX, b.left, Math.max(b.left, b.right - w));
  const y = clamp(absY, b.top, Math.max(b.top, b.bottom - h));
  const ws = $("canvasWorkspace").getBoundingClientRect();
  const host = (el.offsetParent && el.offsetParent !== document.body) ? el.offsetParent.getBoundingClientRect() : ws;
  el.style.left = `${Math.round(x - host.left)}px`;
  el.style.top = `${Math.round(y - host.top)}px`;
  el.style.right = "auto";
  el.style.bottom = "auto";
  el.style.transform = "none";
  el.dataset.floatMoved = "1";
  if (save) floatSavePosition(el.id, x - ws.left, y - ws.top);
  return { x, y };
}
function floatRestorePos(id) {
  const el = $(id);
  if (!el || el.classList.contains("hidden") || !el.getClientRects().length) return;
  const pos = floatPositionsRead()[id];
  if (!pos || !Number.isFinite(Number(pos.x)) || !Number.isFinite(Number(pos.y))) return;
  const ws = $("canvasWorkspace");
  if (!ws) return;
  const wr = ws.getBoundingClientRect();
  // Clamp on screen without overwriting the remembered spot: after rotating
  // back to a wider screen the window can return to where it was left.
  floatApplyPosition(el, wr.left + Number(pos.x), wr.top + Number(pos.y));
}
function floatSyncAll() {
  const all = floatPositionsRead();
  const ws = $("canvasWorkspace");
  if (!ws) return;
  const wr = ws.getBoundingClientRect();
  for (const id of FLOAT_WINDOW_IDS) {
    const el = $(id);
    if (!el || el.classList.contains("hidden") || !el.getClientRects().length) continue;
    const pos = all[id];
    if (!pos || !Number.isFinite(Number(pos.x)) || !Number.isFinite(Number(pos.y))) continue;
    floatApplyPosition(el, wr.left + Number(pos.x), wr.top + Number(pos.y));
  }
}
function floatResetPos(id) {
  const el = $(id);
  if (!el) return;
  el.style.left = "";
  el.style.top = "";
  el.style.right = "";
  el.style.bottom = "";
  el.style.transform = "";
  delete el.dataset.floatMoved;
  el.classList.remove("is-dragging");
  if (id === "wireTouchFloatingBar") el.classList.remove("is-qp-bottom");
  if (id === "guideChainFloatingBar") { el.classList.remove("is-bottom"); el.dataset.side = "top"; }
  floatDeletePosition(id);
  if (id === "annotListPanel") syncAnnotPalettePosition();
}
function floatBindWindows() {
  document.querySelectorAll("[data-float-drag]").forEach(handle => {
    if (handle.dataset.floatDragBound === "1") return;
    handle.dataset.floatDragBound = "1";
    const id = handle.getAttribute("data-float-drag");
    const el = $(id);
    if (!el) return;
    const isCtl = (t) => !!(t && t.closest && t.closest("button,input,select,textarea,a,label"));
    let drag = null;
    let lastTap = 0, lastTapX = 0, lastTapY = 0;
    handle.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (isCtl(e.target)) return;
      if (el.classList.contains("hidden")) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    });
    handle.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        el.classList.add("is-dragging");
        document.body.classList.add("float-window-dragging");
      }
      e.preventDefault();
      floatApplyPosition(el, drag.ox + dx, drag.oy + dy);
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
      const moved = drag.moved;
      drag = null;
      el.classList.remove("is-dragging");
      document.body.classList.remove("float-window-dragging");
      if (moved) {
        const r = el.getBoundingClientRect();
        floatApplyPosition(el, r.left, r.top, { save: true });
        lastTap = 0;
      } else if (e.type === "pointerup" && e.pointerType !== "mouse") {
        // Touch and pen have no mouse double-click: a quick second tap on the
        // grip returns the window to its home spot, same as double-click.
        const now = performance.now();
        if (now - lastTap <= 380 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 24) {
          lastTap = 0;
          floatResetPos(id);
        } else {
          lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;
        }
      }
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", (e) => { if (drag && e.pointerId === drag.id) end(e); });
    handle.addEventListener("dblclick", (e) => {
      if (isCtl(e.target)) return;
      e.preventDefault();
      floatResetPos(id);
    });
  });
}

function bindShellUI() {
  // Tray collapse / expand (header, panel head, rail shortcut).
  $("btnTrayCollapse")?.addEventListener("click", () => setTrayExpanded(false));
  $("btnTrayClose")?.addEventListener("click", () => setTrayExpanded(false));
  $("trayScrim")?.addEventListener("click", () => setTrayExpanded(false));
  // The collapsed icon rail has no expand button of its own on narrow
  // screens: tapping the rail (not its icons) opens the tray again.
  $("rightSidebar")?.addEventListener("click", (e) => {
    if (!trayExpanded() && (e.target === e.currentTarget)) setTrayExpanded(true);
  });
  // Accordion heads.
  document.querySelectorAll("[data-tray-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => toggleTraySection(btn.dataset.trayToggle));
  });
  // Collapsed-rail icons open their section.
  document.querySelectorAll("[data-tray-rail]").forEach((btn) => {
    btn.addEventListener("click", () => openTraySectionFromRail(btn.dataset.trayRail));
  });
  // Left rail collapse.
  $("railHandle")?.addEventListener("click", () => setLeftRailCollapsed(false));

  // Phone tools sheet.
  $("btnMobileTools")?.addEventListener("click", toggleMobileSheet);
  $("btnCloseMobileTools")?.addEventListener("click", () => setMobileSheetOpen(false));
  // Esc closes the sheet, the palette and the overlay tray.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("mobileToolsSheet") && !$("mobileToolsSheet").classList.contains("hidden")) {
      setMobileSheetOpen(false);
    } else if ($("annotListPanel") && !$("annotListPanel").classList.contains("hidden")) {
      toggleAnnotPalette(false);
    } else if (trayExpanded() && window.innerWidth < 1024) {
      setTrayExpanded(false);
    }
  });
  // A click outside the palette closes it, like a CAD palette.
  document.addEventListener("pointerdown", (e) => {
    const pal = $("annotListPanel");
    if (!pal || pal.classList.contains("hidden")) return;
    if (pal.contains(e.target) || e.target.closest("#btnAnnotPanel")) return;
    toggleAnnotPalette(false);
  }, true);
  // Width changes: tablet/mobile overlays follow the viewport.
  let rzTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(() => { syncShellForWidth(); syncAnnotPalettePosition(); floatSyncAll(); }, 140);
  });
  floatBindWindows();
  floatRestorePos("zoomHudBar");
}

/* ------------------------------------------------------------------ *
 * 18. Bind all UI
 * ------------------------------------------------------------------ */
function bindUI() {
  // header
  // US-30: the old left sidebar is retired; this button now folds the tool rail.
  $("btnToggleLeftSidebar")?.addEventListener("click", () => { setLeftRailCollapsed(!leftRailCollapsed()); syncShellForWidth(); });
  // US-30: the tray collapses to a 52px icon rail instead of hiding.
  $("btnToggleRightSidebar")?.addEventListener("click", () => { toggleTray(); syncShellForWidth(); });
  const openProjectHub = () => {
    renderSavedProjects();
    openModal("modalProjects");
    // Always land on the top of the hub (create form first, saved lists below).
    const hubScroller = $("modalProjects")?.querySelector(".overflow-y-auto");
    if (hubScroller) hubScroller.scrollTop = 0;
  };
  $("btnOpenProjects")?.addEventListener("click", openProjectHub);
  // Brand lockup (icon + wordmark) is the "home" button: back to the project hub.
  $("btnBrandHome")?.addEventListener("click", openProjectHub);
  $("btnManageSystems")?.addEventListener("click", () => { renderManageSystems(); openModal("modalManageSystems"); });
  // US-71: keyboard shortcuts (tools, undo/redo, Esc, Space-pan) are handled
  // once in bindKeyboard(). The earlier duplicate listener here mapped
  // "3"/"4" to non-existent tool names and made Space a no-op.
  $("selectActiveSystem")?.addEventListener("change", (e) => {
    state.project.activeSystem = e.target.value;
    schedulePersist();
    refreshPageItemsList();
    drawOverlay();
  });
  $("btnUndo")?.addEventListener("click", undo);
  $("btnRedo")?.addEventListener("click", redo);
  // ---- Annotation toolbar + settings panel ----
  document.querySelectorAll("[data-annot-tool]").forEach(b => {
    b.addEventListener("click", () => setTool(b.dataset.annotTool));
  });
  syncAnnotSettingsInputs();
  // Two-way binding: with nothing selected every control edits the style for
  // the next shape; with a selection it edits that shape and creates one undo
  // step per gesture, not one per pixel of slider travel.
  const applyAnnotStyle = (patch, target) => {
    const sel = target || selectedAnnotation();
    const next = { ...patch };
    const targetType = sel?.type || annotType();
    if (next.opacity !== undefined) {
      next.opacity = targetType === "highlight" ? clamp(Number(next.opacity), 0.05, 1) : 1;
    }
    if (next.fillOpacity !== undefined) next.fillOpacityUserSet = true;
    if (sel) {
      for (const k of Object.keys(next)) sel[k] = next[k];
      sel.updatedAt = Date.now();
      afterChange();
      drawOverlay();
      renderAnnotList();
    } else {
      state.annotStyle = { ...annotStyle(), ...next };
      writeJSON("hiroisho_annot_style", state.annotStyle);
    }
  };
  // A single undo step per continuous slider drag. The step is pushed on the
  // first input of the gesture and not again until pointerup/blur.
  let styleGestureOpen = false;
  const styleGestureStart = () => {
    if (!selectedAnnotation()) return;
    if (styleGestureOpen) return;
    styleGestureOpen = true;
    pushUndo();
  };
  const styleGestureEnd = () => { styleGestureOpen = false; };
  const bindStyleControl = (id, event, read, cycle = false) => {
    const el = $(id);
    if (!el) return;
    // discrete controls push their own step; ranges and colour pickers use the
    // gesture guard so dragging produces exactly one undo entry
    if (cycle) {
      el.addEventListener(event, (e) => {
        const sel = selectedAnnotation();
        if (sel) pushUndo();
        applyAnnotStyle(read(e), sel);
      });
    } else {
      el.addEventListener("pointerdown", styleGestureStart);
      el.addEventListener("focus", styleGestureStart);
      el.addEventListener(event, (e) => {
        styleGestureStart();
        applyAnnotStyle(read(e));
      });
      el.addEventListener("pointerup", styleGestureEnd);
      el.addEventListener("change", styleGestureEnd);
      el.addEventListener("blur", styleGestureEnd);
    }
  };
  bindStyleControl("inputAnnotColor", "input", (e) => ({ color: e.target.value }));
  bindStyleControl("inputAnnotOpacity", "input", (e) => ({ opacity: clamp(Number(e.target.value) / 100, 0.1, 1) }));
  bindStyleControl("inputAnnotWidth", "input", (e) => ({ strokeWidth: Number(e.target.value) }));
  bindStyleControl("inputAnnotFontSize", "input", (e) => ({ fontSize: Number(e.target.value) }));
  bindStyleControl("selectAnnotFont", "change", (e) => ({ fontFamily: e.target.value }), true);
  bindStyleControl("inputArrowStart", "change", (e) => ({ arrowStart: e.target.checked }), true);
  bindStyleControl("inputArrowEnd", "change", (e) => ({ arrowEnd: e.target.checked }), true);
  bindStyleControl("selectAnnotDash", "change", (e) => ({ dash: e.target.value }), true);
  bindStyleControl("inputAnnotFill", "input", (e) => ({ fill: e.target.value, fillColor: e.target.value }));
  bindStyleControl("inputAnnotFillOpacity", "input", (e) => ({ fillOpacity: clamp(Number(e.target.value) / 100, 0.02, 1) }));
  $("inputAnnotBold")?.addEventListener("change", (e) => {
    const sel = selectedAnnotation();
    if (sel) pushUndo();
    applyAnnotStyle({ bold: e.target.checked }, sel);
  });
  $("inputAnnotItalic")?.addEventListener("change", (e) => {
    const sel = selectedAnnotation();
    if (sel) pushUndo();
    applyAnnotStyle({ italic: e.target.checked }, sel);
  });
  $("inputAnnotUnderlineText")?.addEventListener("change", (e) => {
    const sel = selectedAnnotation();
    if (sel) pushUndo();
    applyAnnotStyle({ underlineText: e.target.checked }, sel);
  });
  $("inputAnnotRotation")?.addEventListener("input", (e) => {
    const sel = selectedAnnotation();
    if (!sel) return;
    styleGestureStart();
    sel.rotation = Number(e.target.value);
    sel.updatedAt = Date.now();
    afterChange();
    drawOverlay();
  });
  $("inputAnnotRotation")?.addEventListener("pointerdown", styleGestureStart);
  $("inputAnnotRotation")?.addEventListener("pointerup", styleGestureEnd);
  $("btnAnnotDelete")?.addEventListener("click", () => {
    if (!state.selectedAnnotId) { showToast("ยังไม่ได้เลือกหมายเหตุ", "info"); return; }
    if (removeAnnotation(state.selectedAnnotId)) showToast("ลบหมายเหตุแล้ว", "success");
    syncAnnotPanelToSelection();
  });
  $("inputPressure")?.addEventListener("change", (e) => applyAnnotStyle({ pressure: e.target.checked }));
  $("inputStampDate")?.addEventListener("change", (e) => applyAnnotStyle({ stampDate: e.target.checked }));
  // Choosing a stamp kind also sets its colour, so the choice reads at a glance.
  $("selectStampKind")?.addEventListener("change", (e) => {
    const kind = e.target.value;
    applyAnnotStyle({ stampKind: kind, color: STAMP_KINDS[kind]?.color || "#059669" });
    syncAnnotSettingsInputs();
  });
  $("selectStampShape")?.addEventListener("change", (e) => applyAnnotStyle({ stampShape: e.target.value }));
  // US-29: tag plate opacity (slider + number + reset), 80% default.
  bindTagPlateOpacity();
  syncTagPlateUI();
  // ---- Annotation list panel (US-12) ----
  // US-30: the list floats on the canvas (annotListPanel). The old in-sidebar
  // wrapper (panelAnnotList) is gone, so the toggle drives the palette instead
  // and keeps the same button ids and the L shortcut.
  const toggleAnnotList = (force) => toggleAnnotPalette(force);
  $("btnAnnotPanel")?.addEventListener("click", () => toggleAnnotList());
  $("btnCloseAnnotList")?.addEventListener("click", () => toggleAnnotList(false));
  // One delegated handler for every row, including rows drawn later.
  $("annotListBody")?.addEventListener("click", (e) => {
    const delBtn = e.target.closest("[data-annot-del]");
    if (delBtn) {
      e.stopPropagation();
      removeAnnotation(delBtn.dataset.annotDel);
      renderAnnotList();
      return;
    }
    const row = e.target.closest("[data-annot-row]");
    if (!row) return;
    state.selectedAnnotId = row.dataset.annotRow;
    state.selectedId = null;
    drawOverlay();
    renderAnnotList();
  });
  // ---- Export / Import (US-13) ----
  $("btnExportAnnots")?.addEventListener("click", () => downloadAnnotations("all"));
  $("btnImportAnnots")?.addEventListener("click", () => $("inputImportAnnots")?.click());
  $("inputImportAnnots")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";   // allow re-picking the same file
    if (!file) return;
    const parsed = await readAnnotationsFile(file);
    if (!parsed) return;
    const added = applyAnnotationsImport(parsed, "merge");
    const note = parsed.skipped ? ` (ข้าม ${parsed.skipped} รายการที่อ่านไม่ได้)` : "";
    showToast(`นำเข้าหมายเหตุ ${added} รายการ${note}`, "success");
    renderAnnotList();
  });
  $("btnClearPageAnnots")?.addEventListener("click", () => {
    const list = annotationsForPage();
    if (!list.length) { showToast("หน้านี้ยังไม่มีหมายเหตุ", "info"); return; }
    pushUndo();
    const ids = new Set(list.map(a => a.id));
    state.project.annotations = (state.project.annotations || []).filter(a => !ids.has(a.id));
    state.selectedAnnotId = null;
    afterChange();
    drawOverlay();
    showToast(`ลบหมายเหตุในหน้านี้ ${ids.size} รายการ`, "success");
  });
  $("btnOrthoLock")?.addEventListener("click", () => {
    toggleOrtho();
    // US-66: tapping Ortho inside the phone tools sheet applies the toggle and
    // returns to the canvas; the shelf chip shows the new pressed state.
    const sheet = $("mobileToolsSheet");
    if (window.innerWidth < 640 && sheet && !sheet.classList.contains("hidden")) setMobileSheetOpen(false);
  });
  $("btnPalmRejection")?.addEventListener("click", togglePalm);
  document.querySelectorAll(".input-mode-btn").forEach(b => {
    b.addEventListener("click", () => {
      state.inputMode = b.dataset.inputmode || "auto";
      localStorage.setItem("hiroisho_input_mode", state.inputMode);
      if (state.inputMode === "pen" && !state.palmRejection) {
        state.palmRejection = true;
        localStorage.setItem("hiroisho_palm", "1");
        syncPalmButton();
      }
      syncInputModeUI();
      renderPenHud();
      if (state.inputMode === "pen") showToast("โหมดปากกา: แตะ=วางจุด · ปัด 1 นิ้ว=เลื่อนภาพ · 2 นิ้ว=ซูม", "info");
    });
  });
  document.querySelectorAll(".tool-btn").forEach(b => {
    b.addEventListener("click", () => setTool(b.dataset.tool));
  });
  // US-33: the AI assistant is a floating chat window. Opening it puts it at
  // the bottom-right (or its last dragged position), never resizes the
  // workspace and never folds the tray - it simply sits above the canvas.
  $("btnOpenAiAssistant")?.addEventListener("click", () => {
    const dock = $("aiTakeoffDock");
    if (!dock) return;
    if (dock.classList.contains("hidden")) window.openAiTakeoffDock();
    else window.closeAiTakeoffDock();
  });
  // ---- US-33 floating AI chat window ----------------------------------
  // Drag by the header bar only (mouse / touch / pen via Pointer Events with
  // pointer capture). Clamped to the viewport with >= 8px on every edge, on
  // drag, on open and on window resize. Last position lives in
  // localStorage (hiroisho_ai_panel_pos); if it is off-screen (smaller
  // viewport, rotated, zoomed) it is reset to the default bottom-right.
  const AI_POS_KEY = "hiroisho_ai_panel_pos";
  const aiFloatClamp = (drawer, x, y) => {
    const m = 8;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const w = drawer.offsetWidth || Math.min(360, vw - 2 * m);
    const h = drawer.offsetHeight || Math.min(560, vh - 2 * m);
    return {
      x: Math.round(Math.min(Math.max(m, x), Math.max(m, vw - w - m))),
      y: Math.round(Math.min(Math.max(m, y), Math.max(m, vh - h - m)))
    };
  };
  const aiFloatDefault = (drawer) => {
    const m = 8;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const w = drawer.offsetWidth || Math.min(360, vw - 2 * m);
    const h = drawer.offsetHeight || Math.min(560, vh - 2 * m);
    return { x: Math.max(m, vw - w - m), y: Math.max(m, vh - h - m) };
  };
  const aiFloatApply = (drawer, x, y) => {
    drawer.style.left = x + "px";
    drawer.style.top = y + "px";
    drawer.style.right = "auto";
    drawer.style.bottom = "auto";
  };
  const aiFloatRead = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(AI_POS_KEY) || "null");
      if (raw && Number.isFinite(+raw.x) && Number.isFinite(+raw.y)) return { x: +raw.x, y: +raw.y };
    } catch (err) { /* ignore corrupt value */ }
    return null;
  };
  const aiFloatSave = (drawer) => {
    const m = 8;
    const walker = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const vw = window.innerWidth, vh = window.innerHeight;
      if (x < m - 1 || y < m - 1 || x + drawer.offsetWidth > vw - m + 1 || y + drawer.offsetHeight > vh - m + 1) return null;
      return { x: Math.round(x), y: Math.round(y) };
    };
    const p = walker(+drawer.style.left.replace("px", ""), +drawer.style.top.replace("px", ""));
    try { localStorage.setItem(AI_POS_KEY, JSON.stringify(p)); } catch (err) { /* storage blocked */ }
  };
  // `allowSaved`: reopen should restore the last dragged spot, but if the
  // viewport has shrunk so it no longer fits fully on screen, reset to the
  // default bottom-right corner.
  const aiFloatPlace = (drawer, allowSaved) => {
    void drawer.offsetWidth; // force layout so the measured size is real
    let pos = null;
    if (allowSaved) {
      const saved = aiFloatRead();
      if (saved) {
        const m = 8, vw = window.innerWidth, vh = window.innerHeight;
        const w = drawer.offsetWidth, h = drawer.offsetHeight;
        const fits = saved.x >= m - 1 && saved.y >= m - 1 && saved.x + w <= vw - m + 1 && saved.y + h <= vh - m + 1;
        pos = fits ? { x: saved.x, y: saved.y } : null;
        if (!fits) { try { localStorage.removeItem(AI_POS_KEY); } catch (err) {} }
      }
    }
    if (!pos) {
      // keep the last position if it is still reachable, otherwise bottom-right
      const cur = drawer.style.left ? { x: parseFloat(drawer.style.left), y: parseFloat(drawer.style.top) } : null;
      pos = cur && Number.isFinite(cur.x) && Number.isFinite(cur.y) ? cur : aiFloatDefault(drawer);
    }
    const c = aiFloatClamp(drawer, pos.x, pos.y);
    aiFloatApply(drawer, c.x, c.y);
  };
  const aiFloatInit = (drawer) => {
    if (!drawer || drawer.dataset.aiFloatInit) return;
    drawer.dataset.aiFloatInit = "1";
    const head = drawer.firstElementChild;
    if (!head) return;
    let drag = null;
    let lastTap = 0, lastTapX = 0, lastTapY = 0;
    const aiReset = () => {
      try { localStorage.removeItem(AI_POS_KEY); } catch (err) { /* storage blocked */ }
      drawer.dataset.aiPos = "";
      const d = aiFloatDefault(drawer);
      const c = aiFloatClamp(drawer, d.x, d.y);
      aiFloatApply(drawer, c.x, c.y);
    };
    head.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.target.closest("button, select, input, textarea, a, label")) return; // buttons keep working
      const r = drawer.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
      try { head.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    head.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved) {
        if (Math.abs(dx) + Math.abs(dy) < 3) return; // ignore jitter, let taps pass
        drag.moved = true;
        drawer.classList.add("dragging");
      }
      const c = aiFloatClamp(drawer, drag.ox + dx, drag.oy + dy);
      aiFloatApply(drawer, c.x, c.y);
      drawer.dataset.aiPos = `${c.x},${c.y}`;
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      try { head.releasePointerCapture(e.pointerId); } catch (err) {}
      const moved = drag.moved;
      drag = null;
      drawer.classList.remove("dragging");
      if (moved) {
        aiFloatSave(drawer);
        lastTap = 0;
      } else if (e.type === "pointerup" && e.pointerType !== "mouse") {
        // Touch/pen double-tap also returns the chat window to its home spot.
        const now = performance.now();
        if (now - lastTap <= 380 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 24) {
          lastTap = 0;
          aiReset();
        } else {
          lastTap = now; lastTapX = e.clientX; lastTapY = e.clientY;
        }
      }
    };
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
    head.addEventListener("lostpointercapture", (e) => { if (drag && e.pointerId === drag.id) end(e); });
    // Double-clicking the title returns the chat window to its bottom-right
    // home, matching the grip hint on every other floating window.
    head.addEventListener("dblclick", (e) => {
      if (e.target.closest("button, select, input, textarea, a, label")) return;
      e.preventDefault();
      aiReset();
    });
  };
  const aiChatDrawerEl = $("aiChatDrawer");
  if (aiChatDrawerEl) {
    aiFloatInit(aiChatDrawerEl);
    // Keep the whole window on screen when its height changes: new chat
    // bubbles, the API settings panel opening, attachments bar.
    const aiKeepOnScreen = () => {
      if (aiChatDrawerEl.classList.contains("hidden")) return;
      const r = aiChatDrawerEl.getBoundingClientRect();
      const c = aiFloatClamp(aiChatDrawerEl, r.left, r.top);
      if (c.x !== Math.round(r.left) || c.y !== Math.round(r.top)) aiFloatApply(aiChatDrawerEl, c.x, c.y);
    };
    if (typeof ResizeObserver === "function") {
      try { new ResizeObserver(aiKeepOnScreen).observe(aiChatDrawerEl); } catch (err) {}
    }
    window.addEventListener("resize", () => {
      if (aiChatDrawerEl.classList.contains("hidden")) return;
      const r = aiChatDrawerEl.getBoundingClientRect();
      const c = aiFloatClamp(aiChatDrawerEl, r.left, r.top);
      aiFloatApply(aiChatDrawerEl, c.x, c.y);
      if (aiChatDrawerEl.dataset.aiPos) {
        // window shrank: the saved spot may no longer be fully on screen
        const vw = window.innerWidth, vh = window.innerHeight;
        if (c.x + aiChatDrawerEl.offsetWidth > vw - 7 || c.y + aiChatDrawerEl.offsetHeight > vh - 7) {
          try { localStorage.removeItem(AI_POS_KEY); } catch (err) {}
          aiChatDrawerEl.dataset.aiPos = "";
        } else {
          aiChatDrawerEl.dataset.aiPos = `${c.x},${c.y}`;
        }
      }
    });
  }

  $("btnOpenHiroisho")?.addEventListener("click", openHiroisho);
  $("btnOpenCollab")?.addEventListener("click", async () => {
    renderCollabUI();
    openModal("modalCollab");
    ensureFirebase().then(() => { if (state.rooms.id) syncRoomItems(); });
  });
  $("btnSaveProjectJson")?.addEventListener("click", saveProjectJson);
  $("btnSaveGoogleDriveHeader")?.addEventListener("click", () => {
    if (driveReady()) saveToDrive();
    else openModal("modalProjects");
  });
  setupHeaderMore();

  // PDF
  for (const id of ["inputPdfFiles", "inputPdfFilesCenter"]) {
    $(id)?.addEventListener("change", async (e) => {
      await addPdfFiles(e.target.files);
      e.target.value = "";
    });
  }
  $("inputRevisionPdf")?.addEventListener("change", async (e) => {
    await addPdfFiles(e.target.files, { revision: true });
    e.target.value = "";
  });
  $("selectActivePdf")?.addEventListener("change", async (e) => {
    rememberCurrentZoomPreset();
    state.project.activePdfId = e.target.value;
    state.project.activePage = 1;
    state.selectedId = null;
    schedulePersist();
    // false = restore page 1's zoom preset when one exists, otherwise fit.
    await renderPdfPage(false);
    renderAll();
  });
  $("btnPrevPage")?.addEventListener("click", () => setPage(pageNumber() - 1));
  $("btnNextPage")?.addEventListener("click", () => setPage(pageNumber() + 1));
  $("pageInput")?.addEventListener("change", (e) => setPage(Number(e.target.value) || 1));
  $("pageInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); setPage(Number(e.target.value) || 1); }
  });
  $("selectPageScale")?.addEventListener("change", (e) => {
    if (e.target.value === "custom") {
      state.pendingScale = { type: "custom" };
      $("scaleModalTitle").textContent = "กำหนดมาตราส่วนหน้านี้ (1 : ?)";
      $("scaleModalDesc").textContent = "พิมพ์ตัวเลขมาตราส่วน เช่น 100 สำหรับ 1:100";
      $("scaleModalLabel").textContent = "ตัวเลขมาตราส่วน (1 : ?)";
      $("scaleModalNumberInput").value = pageScale();
      openModal("modalScaleInput");
      $("scaleModalNumberInput").focus();
    } else {
      setScaleDenom(Number(e.target.value));
    }
  });
  // Reflect the remembered sharpness choice in the selector on boot/reload.
  const renderScaleSelect = $("selectPdfRenderScale");
  if (renderScaleSelect) renderScaleSelect.value = String(state.renderScale);
  $("selectPdfRenderScale")?.addEventListener("change", async (e) => {
    state.renderScale = clamp(Number(e.target.value) || 1.5, 1, 4);
    localStorage.setItem("hiroisho_pdf_render_scale", String(state.renderScale));
    state.viewRegion = null;
    await renderViewNow();
  });
  $("btnCalibrate2Pt")?.addEventListener("click", () => {
    if (!state.baseW) { showToast("เปิดแบบแปลนก่อน", "warn"); return; }
    setTool("select");
    state.calib = { points: [] };
    showToast("คลิก 2 จุดบนแบบที่ทราบระยะจริง", "info");
    syncCrosshair();
  });
  $("btnCancelScaleModal")?.addEventListener("click", () => { closeModal("modalScaleInput"); state.pendingScale = null; syncScaleSelect(); });
  $("btnConfirmScaleModal")?.addEventListener("click", confirmScaleModal);

  // areas
  $("btnOpenAreaSetup")?.addEventListener("click", () => openModal("modalAreaSetup"));
  $("btnCloseAreaSetup")?.addEventListener("click", () => closeModal("modalAreaSetup"));
  $("btnAddBuilding")?.addEventListener("click", () => { addAreaValue("buildings", $("inputNewBuilding").value); $("inputNewBuilding").value = ""; });
  $("btnAddFloor")?.addEventListener("click", () => { addAreaValue("floors", $("inputNewFloor").value); $("inputNewFloor").value = ""; });
  $("btnAddZone")?.addEventListener("click", () => { addAreaValue("zones", $("inputNewZone").value); $("inputNewZone").value = ""; });
  $("selectSiteBuilding")?.addEventListener("change", (e) => { state.project.activeArea.building = e.target.value; schedulePersist(); });
  $("selectSiteFloor")?.addEventListener("change", (e) => {
    state.project.activeArea.floor = e.target.value;
    rememberPageFloor(e.target.value);
    schedulePersist();
  });
  $("selectSiteZone")?.addEventListener("change", (e) => { state.project.activeArea.zone = e.target.value; schedulePersist(); });
  $("btnUseSuggestedFloor")?.addEventListener("click", (e) => {
    const floor = e.currentTarget.dataset.floor;
    if (!floor) return;
    if (!state.project.areas.floors.includes(floor)) state.project.areas.floors.push(floor);
    state.project.activeArea.floor = floor;
    rememberPageFloor(floor);
    refreshAreaSelects();
    showToast(`ใช้ชั้น ${floor}`, "success");
  });
  $("btnForgetPageFloor")?.addEventListener("click", () => { rememberPageFloor(""); showToast("ลืมชั้นของหน้านี้แล้ว", "info"); });

  // colors & tags
  $("inputAddFavoriteColor")?.addEventListener("change", (e) => addFavoriteColor(e.target.value));
  syncMarkerSizeUI();
  syncTagSizeUI();
  if ($("selectPenSize")) $("selectPenSize").value = String(nearestPen(state.tagSize || TAG_SIZE_DEFAULT));
  for (const [inputId, kind] of [
    ["inputMarkerSize", "count"],
    ["inputRiserMarkerSize", "wireRiser"],
    ["inputRackRiserMarkerSize", "rackRiser"]
  ]) {
    const el = $(inputId);
    if (!el) continue;
    const apply = (e) => {
      setMarkerSizeForKind(kind, Number(e.target.value));
      drawOverlay();
    };
    el.addEventListener("input", apply);
    el.addEventListener("change", apply);
  }
  const applyTagSize = (value) => {
    setTagSize(value);
    drawOverlay();
  };
  $("inputTagSize")?.addEventListener("input", (e) => applyTagSize(e.target.value));
  $("inputTagSize")?.addEventListener("change", (e) => applyTagSize(e.target.value));
  $("btnTagSizeDown")?.addEventListener("click", () => applyTagSize(tagSizePx() - 1));
  $("btnTagSizeUp")?.addEventListener("click", () => applyTagSize(tagSizePx() + 1));
  // One pen choice moves the marker, the tag text and the line weight together,
  // which is how a draughtsman thinks about line weight. The detail sliders stay
  // for fine tuning.
  $("selectPenSize")?.addEventListener("change", (e) => {
    applyPenSize(Number(e.target.value));
  });
  // Each selected point can carry its own size, so a dense area can be small
  // while the rest stays readable. Editing one point also remembers that size
  // as the next default for its own kind only.
  $("inputSelectedMarkerSize")?.addEventListener("input", (e) => {
    const item = selectedItem();
    const kind = markerKindForItem(item);
    if (!kind) return;
    const v = setMarkerSizeForKind(kind, Number(e.target.value) || markerRadius(item));
    item.markerSize = v;
    $("selectedMarkerSizeValue").textContent = `${v}px`;
    item.updatedAt = Date.now();
    drawOverlay();
    afterChange();
  });
  // US-53: wire/riser/rack spec editor in the selection tray.
  bindItemSpecEditor();

  // count panel
  // US-39: opening the catalog also re-sorts and rebuilds the category filter,
  // otherwise the dropdown kept whatever categories existed at boot.
  $("btnOpenMasterCatalog")?.addEventListener("click", () => {
    sortCatalog();
    refreshCatalogSelects();
    renderMasterCatalogTable();
    openModal("modalMasterCatalog");
    ensureSheetsMasterDbModal();
  });
  $("selectCatalogCategoryFilter")?.addEventListener("change", refreshCatalogSelects);
  $("inputCountPerClick")?.addEventListener("change", (e) => { state.countPerClick = clamp(Number(e.target.value) || 1, 1, 999); });
  const countShapeSel = $("selectCountMarkerShape");
  if (countShapeSel) {
    state.countShape = normalizeCountShape(state.countShape);
    countShapeSel.value = state.countShape;
  }
  countShapeSel?.addEventListener("change", (e) => {
    state.countShape = normalizeCountShape(e.target.value);
    e.target.value = state.countShape;
    localStorage.setItem("hiroisho_marker_shape", state.countShape);
  });

  // inspector
  $("btnDeleteSelectedItem")?.addEventListener("click", deleteSelected);
  $("selectedItemDetails")?.addEventListener("click", (ev) => {
    const item = selectedItem();
    if (ev.target.closest("#btnDeleteGuideItem")) { deleteSelected(); return; }
    // US-61: switch the guide's auto-follow destination (one undo step).
    const tbtn = ev.target.closest("[data-guide-target]");
    if (tbtn && item && item.type === "guide") { setGuideTarget(item, tbtn.dataset.guideTarget); return; }
    // US-60: remove the chosen bend (or the last bend when none was grabbable).
    const rbtn = ev.target.closest("#btnRemoveGuideBend");
    if (rbtn && item && item.type === "guide") { removeGuideBend(item, Number(rbtn.dataset.guideBendIndex)); }
  });
  // US-64: native select chooses any waypoint destination (one undo step,
  // coordinates untouched). Existing 2-point guides still use their buttons.
  $("selectedItemDetails")?.addEventListener("change", (ev) => {
    const sel = ev.target.closest && ev.target.closest("#selectGuideTarget");
    if (!sel) return;
    const item = selectedItem();
    if (item && item.type === "guide") setGuideTargetIndex(item, Number(sel.value));
  });
  // US-61 UI spec: Left/Right arrows move focus between the two destination
  // buttons; Enter/Space keep their native button activation.
  $("selectedItemDetails")?.addEventListener("keydown", (ev) => {
    const tb = ev.target.closest && ev.target.closest("[data-guide-target]");
    if (!tb || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight")) return;
    ev.preventDefault();
    const otherId = tb.dataset.guideTarget === "A" ? "btnGuideTargetB" : "btnGuideTargetA";
    document.getElementById(otherId)?.focus();
  });
  $("inputRiserRotation")?.addEventListener("input", (e) => {
    const item = selectedItem();
    if (!item || item.type !== "riser") return;
    item.rotation = Number(e.target.value) || 0;
    $("riserRotationValue").textContent = `${item.rotation}°`;
    item.updatedAt = Date.now();
    drawOverlay();
    afterChange();
  });
  $("inputCountMarkerRotation")?.addEventListener("input", (e) => {
    const item = selectedItem();
    if (!item || item.type !== "count") return;
    item.rotation = Number(e.target.value) || 0;
    $("countMarkerRotationValue").textContent = `${item.rotation}°`;
    $("countMarkerSummary").textContent = `${shapeLabel(item.shape)} • ${item.rotation}°`;
    item.updatedAt = Date.now();
    drawOverlay();
    schedulePersist();
  });
  for (const id of ["editSelBuilding", "editSelFloor", "editSelZone", "editSelSystem"]) $(id)?.addEventListener("change", updateSelectedArea);

  // wire panel
  $("btnOpenWireMasterDb")?.addEventListener("click", () => { refreshMasterDbUI(); openModal("modalWireMasterDb"); ensureSheetsMasterDbModal(); });
  $("btnSaveSheetsConfig")?.addEventListener("click", saveSheetsConfigFromUI);
  $("btnTestSheets")?.addEventListener("click", testSheetsConnection);
  $("btnRefreshSheetsMasterDb")?.addEventListener("click", refreshMasterDbFromSheets);
  $("btnRefreshSheetsRackDb")?.addEventListener("click", refreshMasterDbFromSheets);
  $("btnRefreshSheetsCatalog")?.addEventListener("click", refreshMasterDbFromSheets);
  // Unified "ตั้งค่าการเชื่อมต่อ" modal: refresh both groups from saved config
  // every time it opens, and keep every old id/listener working after the move.
  document.querySelectorAll("[data-open-connection-settings]").forEach(btn => {
    if (btn.dataset.connSettingsBound) return;
    btn.dataset.connSettingsBound = "1";
    btn.addEventListener("click", () => {
      syncSheetsConfigUI();
      syncFirebaseConfigUI();
      openModal("modalConnectionSettings");
    });
  });
  $("btnCloseConnectionSettings")?.addEventListener("click", () => closeModal("modalConnectionSettings"));
  // A real pick by the user must be preserved on later master-DB refreshes.
  for (const id of ["selectWireType", "selectWireSize", "selectConduitType", "selectRackSpec", "selectRackFitting", "selectCountEquipment", "selectAiTargetEquipment"]) {
    const el = $(id);
    if (!el || el.dataset.dbPickBound) continue;
    el.dataset.dbPickBound = "1";
    el.addEventListener("change", () => { el.dataset.userPicked = "1"; });
  }
  document.addEventListener("focusout", () => {
    if (state.sheets.refreshPending && !isEditingMasterDbInput()) {
      state.sheets.refreshPending = false;
      refreshMasterDbUI();
    }
  });
  for (const id of ["selectWireType", "selectWireSize", "selectConduitType", "selectWiringMethod", "selectConduitMethod", "selectWireSideType", "inputWireCircuitName", "inputWireCount", "inputConduitCount"]) {
    $(id)?.addEventListener("change", invalidateWirePreset);
    $(id)?.addEventListener("input", invalidateWirePreset);
  }
  $("selectWiringMethod")?.addEventListener("change", updateConduitVisibility);
  $("chkUseSharedConduit")?.addEventListener("change", updateConduitVisibility);
  $("btnConfirmPrimaryWire")?.addEventListener("click", confirmWirePreset);
  $("btnAddExtraWireToBundle")?.addEventListener("click", addExtraWire);
  $("btnClearConfirmedWirePreset")?.addEventListener("click", () => { state.confirmedWirePreset = null; renderWirePresetBox(); showToast("ล้างชุดสายแล้ว", "info"); });
  if (typeof bindHubPanel === "function") bindHubPanel();
  document.querySelectorAll("[data-quickadd]").forEach(btn => {
    btn.addEventListener("click", () => openQuickAdd(btn.dataset.quickadd));
  });

  // rack panel
  $("btnOpenRackMasterDb")?.addEventListener("click", () => { refreshMasterDbUI(); openModal("modalRackMasterDb"); ensureSheetsMasterDbModal(); });
  $("btnRackModeHoriz")?.addEventListener("click", () => setRackMode("horizontal"));
  $("btnRackModeVert")?.addEventListener("click", () => setRackMode("vertical"));

  // zoom
  $("btnZoomIn")?.addEventListener("click", () => zoomAt(innerWidth / 2, innerHeight / 2, 1.2));
  $("btnZoomOut")?.addEventListener("click", () => zoomAt(innerWidth / 2, innerHeight / 2, 0.83));
  $("btnZoomFit")?.addEventListener("click", fitToScreen);

  // US-71 (feature 6): background image under the PDF + marker layers.
  $("inputBgImageFile")?.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) await uploadBackgroundImage(file);
  });
  $("chkBgImageVisible")?.addEventListener("change", (e) => toggleBackgroundImage(e.target.checked));
  $("btnRemoveBgImage")?.addEventListener("click", removeBackgroundImage);

  // right sidebar
  $("chkSelectAllPageItems")?.addEventListener("change", (e) => {
    state.checkedItemIds = new Set(e.target.checked ? takeoffPageItems().map(i => i.id) : []);
    refreshPageItemsList();
  });
  $("btnDeleteCheckedItems")?.addEventListener("click", () => {
    const set = state.checkedItemIds || new Set();
    if (!set.size) return;
    if (!confirm(`ลบรายการที่ติ๊ก ${set.size} รายการ?`)) return;
    pushUndo();
    removeItemIds([...set]);
    state.checkedItemIds = new Set();
    state.selectedId = null;
    afterChange();
  });
  $("btnDeleteAllPageItems")?.addEventListener("click", () => {
    const items = takeoffPageItems();
    if (!items.length) return;
    if (!confirm(`ลบรายการทั้งหมดในหน้านี้ (${items.length} รายการ)?`)) return;
    const ids = new Set(items.map(i => i.id));
    pushUndo();
    removeItemIds([...ids]);
    state.selectedId = null;
    afterChange();
  });
  $("btnApplyBulkAreaUpdate")?.addEventListener("click", () => {
    const set = state.checkedItemIds || new Set();
    if (!set.size) return;
    const area = {
      building: $("bulkEditBuilding").value,
      floor: $("bulkEditFloor").value,
      zone: $("bulkEditZone").value
    };
    const sys = $("bulkEditSystem")?.value || "";
    pushUndo();
    state.project.items.forEach(i => {
      if (set.has(i.id)) {
        i.area = { ...area };
        if (sys) i.system = sys;
        i.updatedAt = Date.now();
      }
    });
    afterChange();
    showToast(`ย้ายพื้นที่ ${set.size} รายการ${sys ? ` · ระบบ ${sys}` : " (คงระบบเดิม)"}`, "success");
  });

  // AI
  $("btnCloseAiChatDrawer")?.addEventListener("click", () => {
    const drawer = $("aiChatDrawer");
    if (!drawer) return;
    if (drawer.dataset.aiPos) aiFloatSave(drawer);
    drawer.classList.add("hidden");
    drawer.classList.remove("flex");
  });
  $("btnToggleAiApiSettings")?.addEventListener("click", () => {
    $("aiApiSettingsPanel")?.classList.toggle("hidden");
    toggleAiCustomEndpoint();
  });
  $("selectAiProvider")?.addEventListener("change", toggleAiCustomEndpoint);
  $("btnSaveOpenRouterConfig")?.addEventListener("click", saveAiSettings);
  $("btnAiSendQa")?.addEventListener("click", aiSendQa);
  $("inputAiQaPrompt")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); aiSendQa(); }
  });
  $("btnClearAiChat")?.addEventListener("click", () => {
    const list = $("aiChatMessagesList");
    if (list) list.innerHTML = `<div class="p-2 rounded-xl bg-white border border-gray-300 text-gray-300 text-[11px]">เริ่มบทสนทนาใหม่</div>`;
    state.ai.attachments = []; renderAiAttachments();
  });
  $("btnAiStartRegionCount")?.addEventListener("click", () => startAiRegion("count-region"));
  $("btnAiFullPageCount")?.addEventListener("click", () => aiCountTarget(null, "ทั้งหน้า"));
  $("btnAiStartRegionWire")?.addEventListener("click", () => startAiRegion("wire-region"));
  $("btnAiFullPageWire")?.addEventListener("click", () => aiWireRegion({ x1: 0, y1: 0, x2: 1, y2: 1 }));
  $("btnAiStartRegionLegend")?.addEventListener("click", () => startAiRegion("legend-region"));
  $("btnAiCountAllLegendZone")?.addEventListener("click", () => startAiRegion("legend-region"));
  $("btnAiCountAllLegendFull")?.addEventListener("click", () => aiScanLegend(null));
  $("btnAiRepeatLastZone")?.addEventListener("click", () => {
    if (!state.ai.lastBox) { showToast("ยังไม่มีโซนที่เคยใช้", "warn"); return; }
    state.ai.box = state.ai.lastBox;
    aiCountTarget(state.ai.box, "ในโซนเดิม");
  });
  $("btnAiUndoLastBatch")?.addEventListener("click", aiUndoLastBatch);
  $("btnAiSetLegendRef")?.addEventListener("click", async () => {
    const data = await aiImageDataUrl();
    if (!data) return;
    state.ai.legendRef = data;
    $("btnAiClearLegendRef")?.classList.remove("hidden");
    const st = $("aiLegendRefStatus");
    if (st) st.textContent = "📌 ภาพ Legend อ้างอิง: เลือกแล้ว";
    showToast("จับภาพ Legend อ้างอิงแล้ว (ใช้ประกอบการนับ)", "success");
  });
  $("btnAiClearLegendRef")?.addEventListener("click", () => {
    state.ai.legendRef = null;
    $("btnAiClearLegendRef")?.classList.add("hidden");
    const st = $("aiLegendRefStatus");
    if (st) st.textContent = "📌 ภาพ Legend อ้างอิง: ยังไม่ได้เลือก";
  });
  $("btnAiSaveScannedLegend")?.addEventListener("click", saveScannedLegend);
  $("btnAiSnapToChat")?.addEventListener("click", async () => {
    const data = await aiImageDataUrl();
    if (!data) { showToast("เปิดแบบแปลนก่อน", "warn"); return; }
    state.ai.attachments.push({ name: `หน้า ${pageNumber()}`, dataUrl: data });
    renderAiAttachments();
  });
  $("inputAiAttachFiles")?.addEventListener("change", async (e) => {
    for (const file of e.target.files) {
      if (!file.type.startsWith("image/")) { showToast("แนบได้เฉพาะรูปภาพ", "warn"); continue; }
      const dataUrl = await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(file); });
      state.ai.attachments.push({ name: file.name, dataUrl });
    }
    e.target.value = "";
    renderAiAttachments();
  });
  document.querySelectorAll(".ai-quick-prompt").forEach(btn => {
    btn.addEventListener("click", () => {
      $("inputAiQaPrompt").value = btn.dataset.aiprompt || "";
      aiSendQa();
    });
  });
  $("btnCancelAiRegion")?.addEventListener("click", () => { state.ai.mode = null; $("aiRegionBanner")?.classList.add("hidden"); });
  $("btnRedrawAiRegion")?.addEventListener("click", () => { if (state.ai.mode) { state.aiZone = null; drawOverlay(); } });
  $("btnConfirmPolyZone")?.addEventListener("click", runAiRegionJob);
  $("btnUndoPolyPoint")?.addEventListener("click", () => { state.aiZone = null; drawOverlay(); });

  // project modal
  $("btnCloseProjectModal")?.addEventListener("click", () => closeModal("modalProjects"));
  $("btnAddNewSystemTag")?.addEventListener("click", () => addSystemChip($("newSystemNameInput").value));
  $("newSystemNameInput")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addSystemChip($("newSystemNameInput").value); }
  });
  $("btnCreateProjectSubmit")?.addEventListener("click", createNewProject);
  $("inputImportProjectJson")?.addEventListener("change", async (e) => {
    if (e.target.files[0]) await importProjectFile(e.target.files[0]);
    e.target.value = "";
  });
  $("btnStartupJoinRoom")?.addEventListener("click", () => joinRoomByCode($("startupJoinRoomCodeInput").value, $("startupJoinUserNameInput").value));
  $("btnToggleGDriveConfig")?.addEventListener("click", () => $("gdriveConfigPanel")?.classList.toggle("hidden"));
  $("btnConnectGoogleDrive")?.addEventListener("click", connectGoogleDrive);
  $("btnSaveGDriveConfig")?.addEventListener("click", saveDriveConfig);
  $("btnRefreshGDriveProjects")?.addEventListener("click", listDriveProjects);
  $("btnSaveCurrentToGDrive")?.addEventListener("click", () => saveToDrive(false));
  $("btnAddDriveProject")?.addEventListener("click", () => $("inputDriveProjectUpload")?.click());
  $("inputDriveProjectUpload")?.addEventListener("change", async (e) => {
    if (e.target.files[0]) await uploadDriveProjectFromFile(e.target.files[0]);
    e.target.value = "";
  });
  $("chkGDriveAutoSave")?.addEventListener("change", (e) => {
    localStorage.setItem("gdrive_autosave", e.target.checked ? "1" : "0");
    const st = $("gdriveAutoSaveStatus");
    if (st) st.textContent = e.target.checked ? "เปิด: จะเซฟหลังแก้ไข ~25 วินาที" : "ปิด";
    if (e.target.checked) scheduleGDriveAutoSave();
  });

  // systems modal
  $("btnCloseManageSystems")?.addEventListener("click", () => closeModal("modalManageSystems"));
  $("btnAddSystemLater")?.addEventListener("click", () => addSystem($("inputAddSystemLater").value, "inputAddSystemLater"));
  $("inputAddSystemLater")?.addEventListener("keydown", (e) => { if (e.key === "Enter") addSystem(e.target.value, "inputAddSystemLater"); });

  // master catalog
  $("btnCloseMasterCatalog")?.addEventListener("click", () => closeModal("modalMasterCatalog"));
  $("btnAddCatalogRow")?.addEventListener("click", saveCatalogRow);
  $("btnCancelEditCatalogRow")?.addEventListener("click", resetCatalogForm);
  $("inputImportCatalogCsv")?.addEventListener("change", async (e) => { if (e.target.files[0]) importCatalogCsv(e.target.files[0]); e.target.value = ""; });
  $("btnExportCatalogCsv")?.addEventListener("click", exportCatalogCsv);
  // The count catalog takes its five fields in half-width katakana:
  // convert full-width input as it is typed (idempotent).
  for (const id of ["catInputCategory", "catInputName", "catInputSpec1", "catInputSpec2", "catInputSpec3"]) {
    const el = $(id);
    if (el) el.addEventListener("input", () => { const v = toHalfWidth(el.value); if (v !== el.value) el.value = v; });
  }

  // wire master
  $("btnCloseWireMasterDb")?.addEventListener("click", () => closeModal("modalWireMasterDb"));
  $("inputImportWireDbCsv")?.addEventListener("change", async (e) => { if (e.target.files[0]) importWireCsv(e.target.files[0]); e.target.value = ""; });
  $("btnExportWireDbCsv")?.addEventListener("click", exportWireCsv);
  // US-52.2: the + button now accepts a whole list, so "EP16, EP22, EP28" adds
  // three in one go. Enter in the box does the same.
  document.querySelectorAll("[data-addwiredb]").forEach(btn => {
    btn.addEventListener("click", () => {
      const field = btn.dataset.addwiredb;
      const inputId = { wireTypes: "inputNewWireTypeDb", wireSizes: "inputNewWireSizeDb", conduitTypes: "inputNewConduitTypeDb" }[field];
      const input = $(inputId);
      if (!input) return;
      if (!input.value.trim()) { showToast("พิมพ์ค่าที่ต้องการเพิ่มก่อน", "warn"); return; }
      const n = addDbValuesBulk(field, input.value);
      if (n) input.value = "";
    });
  });
  ["inputNewWireTypeDb", "inputNewWireSizeDb", "inputNewConduitTypeDb", "inputNewRackSpecDb", "inputNewRackFittingDb"].forEach(id => {
    const el = $(id);
    if (!el || el.dataset.bulkBound) return;
    el.dataset.bulkBound = "1";
    el.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      // In the multi-value textarea Enter must make a new line, so a whole list
      // can be typed by hand. Ctrl/Cmd+Enter adds instead.
      if (ev.target && ev.target.tagName === "TEXTAREA" && !(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const field = { inputNewWireTypeDb: "wireTypes", inputNewWireSizeDb: "wireSizes", inputNewConduitTypeDb: "conduitTypes",
        inputNewRackSpecDb: "rackSpecs", inputNewRackFittingDb: "rackFittings" }[id];
      if (!el.value.trim()) return;
      if (addDbValuesBulk(field, el.value)) el.value = "";
    });
  });
  document.querySelectorAll("[data-cancelwiredb]").forEach(btn => {
    btn.addEventListener("click", () => {
      editingDb = null;
      const field = btn.dataset.cancelwiredb;
      const inputId = { wireTypes: "inputNewWireTypeDb", wireSizes: "inputNewWireSizeDb", conduitTypes: "inputNewConduitTypeDb" }[field];
      $(inputId).value = "";
    });
  });

  // rack master
  $("btnCloseRackMasterDb")?.addEventListener("click", () => closeModal("modalRackMasterDb"));
  $("inputImportRackDbCsv")?.addEventListener("change", async (e) => { if (e.target.files[0]) importRackCsv(e.target.files[0]); e.target.value = ""; });
  $("btnExportRackDbCsv")?.addEventListener("click", exportRackCsv);
  $("btnSaveRackSpecDb")?.addEventListener("click", () => {
    const el = $("inputNewRackSpecDb");
    if (!el) return;
    if (!el.value.trim()) { showToast("พิมพ์ค่าที่ต้องการเพิ่มก่อน", "warn"); return; }
    if (addDbValuesBulk("rackSpecs", el.value)) el.value = "";
  });
  $("btnSaveRackFittingDb")?.addEventListener("click", () => {
    const el = $("inputNewRackFittingDb");
    if (!el) return;
    if (!el.value.trim()) { showToast("พิมพ์ค่าที่ต้องการเพิ่มก่อน", "warn"); return; }
    if (addDbValuesBulk("rackFittings", el.value)) el.value = "";
  });
  $("btnCancelEditRackSpec")?.addEventListener("click", () => { editingDb = null; $("inputNewRackSpecDb").value = ""; });
  $("btnCancelEditRackFitting")?.addEventListener("click", () => { editingDb = null; $("inputNewRackFittingDb").value = ""; });

  // hiroisho
  $("btnCloseHiroisho")?.addEventListener("click", () => closeModal("modalHiroisho"));
  $("selectHiroishoSystemFilter")?.addEventListener("change", renderHiroishoTable);
  $("selectHiroishoPageFilter")?.addEventListener("change", renderHiroishoTable);
  $("selectHiroishoStatusFilter")?.addEventListener("change", renderHiroishoTable);
  $("btnResetHiroishoFilters")?.addEventListener("click", () => {
    const sys = $("selectHiroishoSystemFilter"); if (sys) sys.value = "__ALL__";
    const pg = $("selectHiroishoPageFilter"); if (pg) pg.value = "__ALL_PAGES__";
    const st = $("selectHiroishoStatusFilter"); if (st) st.value = "__ALL__";
    renderHiroishoTable();
  });
  $("btnExportExcelHiroisho")?.addEventListener("click", () => exportExcel());
  $("btnExportNonFlattenPdf")?.addEventListener("click", exportOverlayPdf);
  $("btnExportCombinedPdf")?.addEventListener("click", exportCombinedPdf);
  $("btnExportAllHiroisho")?.addEventListener("click", exportAllHiroisho);

  // collab
  $("btnCloseCollab")?.addEventListener("click", () => closeModal("modalCollab"));
  $("btnCreateHostRoom")?.addEventListener("click", createHostRoom);
  $("btnJoinRoom")?.addEventListener("click", () => joinRoomByCode($("joinRoomCodeInput").value, $("collabUserNameInput").value));
  $("btnCloseOrLeaveRoom")?.addEventListener("click", closeOrLeaveRoom);
  $("btnCopyRoomCode")?.addEventListener("click", async () => {
    if (!state.rooms.id) return;
    try { await navigator.clipboard.writeText(state.rooms.id); showToast("คัดลอกรหัสห้องแล้ว", "success"); }
    catch (_) { showToast("คัดลอกไม่สำเร็จ: " + state.rooms.id, "warn"); }
  });
  $("btnCopyRoomLink")?.addEventListener("click", async () => {
    if (!state.rooms.id) return;
    const link = `${location.origin}${location.pathname}?room=${state.rooms.id}`;
    try { await navigator.clipboard.writeText(link); showToast("คัดลอกลิงก์ห้องแล้ว", "success"); }
    catch (_) { showToast(link, "warn"); }
  });
  $("btnSaveFirebaseConfig")?.addEventListener("click", () => {
    try {
      const cfg = JSON.parse($("firebaseConfigTextarea").value);
      localStorage.setItem(FIREBASE_CONFIG_KEY, JSON.stringify(cfg));
      state.firebase.db = null;
      state.firebase.loading = null;
      ensureFirebase().then(() => showToast("บันทึกและเชื่อมต่อ Firebase ใหม่แล้ว", "success"));
    } catch (e) {
      showToast("JSON ไม่ถูกต้อง: " + e.message, "error");
    }
  });

  // quick add
  $("btnCloseQuickAddModal")?.addEventListener("click", () => closeModal("modalQuickAddWireDb"));
  $("btnCancelQuickAddModal")?.addEventListener("click", () => closeModal("modalQuickAddWireDb"));
  $("btnConfirmQuickAddModal")?.addEventListener("click", confirmQuickAdd);
  $("quickAddModalInput")?.addEventListener("keydown", (e) => { if (e.key === "Enter") confirmQuickAdd(); });

  // password
  $("btnClosePwdConfirm")?.addEventListener("click", () => closeModal("modalPasswordConfirm"));
  $("btnCancelPwdConfirm")?.addEventListener("click", () => closeModal("modalPasswordConfirm"));
  $("btnSubmitPwdConfirm")?.addEventListener("click", confirmPasswordDelete);

  // floor warning (legacy buttons close the dialog)
  for (const id of ["btnFloorWarnPick", "btnFloorWarnUseRemembered", "btnFloorWarnSave", "btnFloorWarnCancel"]) {
    $(id)?.addEventListener("click", () => closeModal("modalFloorWarning"));
  }

  // wire floating bar
  $("btnWireUndoPoint")?.addEventListener("click", () => {
    if (state.draft?.type !== "guide" && state.draft?.points.length) { state.draft.points.pop(); state.wireArmed = null; drawOverlay(); }
    if (state.draft && !state.draft.points.length) state.draft = null;
  });
  $("btnWireCancelAll")?.addEventListener("click", () => { state.draft = null; state.guideDrag = null; state.wireArmed = null; setWireArmedUI(false); hideWireTouchBar(); drawOverlay(); });
  $("btnWireFinishHorizontal")?.addEventListener("click", finishDraft);
  // US-63: floating chain bar's finish button and US-64 quick-pick arrows.
  $("btnFinishGuideChain")?.addEventListener("click", (e) => {
    e.preventDefault();
    const btn = $("btnFinishGuideChain");
    if (finishGuideChainDraft() && document.activeElement === btn) btn.blur();
  });
  $("btnGuideTargetPrevious")?.addEventListener("click", (e) => {
    e.preventDefault();
    cycleGuideTargetPick(-1);
  });
  $("btnGuideTargetNext")?.addEventListener("click", (e) => {
    e.preventDefault();
    cycleGuideTargetPick(1);
  });
  // The label says "จบราบ + ดิ่งขึ้น". It used to switch the tool and silently
  // drop the horizontal run it was meant to keep, so both this button and the
  // context menu go through one helper that finishes first.
  $("btnWireSwitchToRiserUp")?.addEventListener("click", () => finishThenRiser("↑"));
  $("btnWireSwitchToRiserDown")?.addEventListener("click", () => finishThenRiser("↓"));
  $("btnRiserDirUp")?.addEventListener("click", () => setRiserDir("↑"));
  $("btnRiserDirDown")?.addEventListener("click", () => setRiserDir("↓"));
  // US-67: typing a valid 0.1–999 m value updates state immediately and saves
  // it as the remembered distance. Empty / non-numeric / out-of-range input
  // keeps the old clamp behaviour for the live field but never overwrites the
  // last valid remembered value.
  const onQuickRiserInput = () => {
    const el = $("quickVerticalPresetInput");
    if (!el) return;
    const raw = el.value;
    const typedValid = parseRiserMemoValue(raw);
    state.riserMeters = clamp(Number(raw) || 3, 0.1, 999);
    if (typedValid != null) saveRiserMemo(typedValid);
    syncRiserUI();
  };
  $("quickVerticalPresetInput")?.addEventListener("input", onQuickRiserInput);
  $("quickVerticalPresetInput")?.addEventListener("change", onQuickRiserInput);
  // Global pen thickness slider: updates the setting and every wire/rack
  // in the open project immediately.
  $("inputWireWidthMm")?.addEventListener("input", (e) => setWireWidthMm(e.target.value));
  $("btnResetLineWidth")?.addEventListener("click", () => setWireWidthMm(WIRE_WIDTH_DEFAULT_MM));
  $("selectRiserMarkerShape")?.addEventListener("change", (e) => setRiserShape(e.target.value));
  syncWireWidthUI();
  syncRiserShapeUI();
  $("btnRiserCancel")?.addEventListener("click", () => {
    state.draft = null;
    state.riserDrag = null;
    setTool("select");
  });
  $("btnRiserCommit")?.addEventListener("click", () => {
    // US-34: the length box is the source of truth here, so a typed value
    // commits the same way a placed point does.
    state.riserMeters = clamp(Number($("quickVerticalPresetInput")?.value) || 3, 0.1, 999);
    saveRiserMemo(state.riserMeters);
    const justPlaced = state.riserPlacedId
      ? state.project.items.find(i => i.id === state.riserPlacedId && i.type === "riser" && Boolean(i.rack) === (state.tool === "rack"))
      : null;
    if (state.draft?.points?.length) finishDraft();
    else if (justPlaced) {
      // A point placed by the last canvas tap is the one this commit edits;
      // state.mouse still sits there, so it must not place a second item.
      pushUndo();
      justPlaced.meters = state.riserMeters;
      justPlaced.dir = state.riserDir;
      justPlaced.updatedAt = Date.now();
      afterChange();
    }
    else if (state.mouse) {
      // Respect rack vertical mode: never leak a cable riser from rack mode.
      if (isRackVerticalMode()) placeRackRiser(state.mouse);
      else placeRiser(state.mouse);
    }
    else if (state.selectedId) {
      const item = state.project.items.find(i => i.id === state.selectedId);
      if (item && item.type === "riser") {
        pushUndo();
        item.meters = state.riserMeters;
        item.dir = state.riserDir;
        item.updatedAt = Date.now();
        afterChange();
      }
    }
    // The placed point has been committed; drop the stale hover point so a
    // repeated save cannot place a duplicate, and later saves target selection.
    state.riserPlacedId = null;
    state.mouse = null;
    syncRiserUI();
  });
}
function openQuickAdd(field) {
  const map = {
    wireTypes: { inputId: "inputNewWireTypeDb", selectId: "selectWireType", title: "เพิ่มชนิดสาย (電線種別)" },
    wireSizes: { inputId: "inputNewWireSizeDb", selectId: "selectWireSize", title: "เพิ่มขนาดสาย (サイズ)" },
    conduitTypes: { inputId: "inputNewConduitTypeDb", selectId: "selectConduitType", title: "เพิ่มชนิดท่อ (管種)" },
    rackSpecs: { inputId: "inputNewRackSpecDb", selectId: "selectRackSpec", title: "เพิ่มชนิด/ขนาดราง" },
    rackFittings: { inputId: "inputNewRackFittingDb", selectId: "selectRackFitting", title: "เพิ่มข้อต่อราง" }
  };
  const cfg = map[field];
  if (!cfg) return;
  state.quickAdd = { field, ...cfg };
  $("quickAddModalTitle").textContent = cfg.title;
  $("quickAddModalLabel").textContent = cfg.title;
  $("quickAddModalInput").value = "";
  openModal("modalQuickAddWireDb");
  $("quickAddModalInput").focus();
}
function confirmQuickAdd() {
  const qa = state.quickAdd;
  if (!qa) return;
  const value = $("quickAddModalInput").value.trim();
  if (!value) return;
  if (!state.masterDb[qa.field].includes(value)) {
    state.masterDb[qa.field].push(value);
    state.masterDb.deletions = (state.masterDb.deletions || []).filter(d => !(d.f === qa.field && dbKey(d.k) === dbKey(value)));
    saveMasterDb();
    refreshMasterDbUI();
  }
  const quickSel = $(qa.selectId);
  setSelectValue(quickSel, value);
  if (quickSel) quickSel.dataset.userPicked = "1";
  closeModal("modalQuickAddWireDb");
  showToast(`เพิ่ม "${value}" แล้ว`, "success");
  state.quickAdd = null;
}
function confirmScaleModal() {
  const value = Number($("scaleModalNumberInput").value);
  if (!value || value <= 0) { showToast("กรุณากรอกตัวเลขมากกว่า 0", "warn"); return; }
  const pending = state.pendingScale;
  if (pending?.type === "calib") {
    const pts = pending.points;
    const distPts = Math.hypot((pts[0].x - pts[1].x) * state.baseW, (pts[0].y - pts[1].y) * state.baseH);
    const paperMeters = distPts * MM_PER_PT / 1000;
    const denom = Math.round(value / paperMeters);
    if (!Number.isFinite(denom) || denom < 1) { showToast("คำนวณสเกลไม่สำเร็จ", "error"); return; }
    setScaleDenom(denom);
    showToast(`คำนวณสเกลได้ 1:${denom}`, "success");
  } else {
    setScaleDenom(Math.round(value));
    showToast(`ตั้งมาตราส่วน 1:${Math.round(value)}`, "success");
  }
  closeModal("modalScaleInput");
  state.pendingScale = null;
}
function addSystemChip(name) {
  const v = String(name || "").trim();
  if (!v) return;
  const box = $("newProjectSystemsChips");
  if (!box) return;
  if (box.querySelector(`[data-chip="${CSS.escape(v)}"]`)) { showToast("มีระบบนี้แล้ว", "warn"); return; }
  box.querySelector(".italic")?.remove();
  const chip = document.createElement("span");
  chip.className = "system-chip inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-300 text-emerald-800 text-[11px] font-semibold";
  chip.dataset.chip = v;
  chip.innerHTML = `${escapeHtml(v)} <button type="button" class="ml-1 text-emerald-700 hover:text-red-700" aria-label="ลบระบบงาน ${escapeHtml(v)}">✕</button>`;
  chip.querySelector("button").addEventListener("click", () => chip.remove());
  box.appendChild(chip);
  $("newSystemNameInput").value = "";
}
function createNewProject() {
  const name = $("newProjectNameInput").value.trim();
  if (!name) { showToast("กรุณาพิมพ์ชื่อโครงการ", "warn"); return; }
  const systems = [...$("newProjectSystemsChips").querySelectorAll(".system-chip")].map(c => c.dataset.chip).filter(Boolean);
  if (!systems.length) { showToast("กรุณาเพิ่มชื่อระบบงานอย่างน้อย 1 ระบบ", "warn"); return; }
  const password = $("newProjectPasswordInput").value.trim();
  const selected = currentPdf();
  state.project = freshProject();
  state.project.name = name;
  state.project.password = password;
  state.project.systems = systems;
  state.project.activeSystem = systems[0];
  state.project.areas = { buildings: [], floors: [], zones: [] };
  state.project.activeArea = { building: "", floor: "", zone: "" };
  state.pdfDocs.clear();
  clearPdfResourceDiagnostics();
  state.selectedId = null;
  state.history.undo = []; state.history.redo = [];
  state.fittedFor = null;
  persistProject();
  closeModal("modalProjects");
  refreshProjectUI();
  renderAll();
  renderPdfPage(true);
  showToast(`สร้างโครงการ "${name}" สำเร็จ`, "success");
}
function renderAiAttachments() {
  const bar = $("aiChatAttachmentsBar");
  if (!bar) return;
  bar.classList.toggle("hidden", !state.ai.attachments.length);
  bar.innerHTML = state.ai.attachments.map((a, i) => `
    <div class="relative w-12 h-12 rounded border border-gray-700 overflow-hidden">
      <img src="${a.dataUrl}" alt="" class="w-full h-full object-cover" />
      <button type="button" class="absolute top-0 right-0 bg-white/90 text-rose-700 text-[9px] px-1" data-att-del="${i}">✕</button>
    </div>`).join("");
  bar.querySelectorAll("[data-att-del]").forEach(btn => {
    btn.addEventListener("click", () => { state.ai.attachments.splice(Number(btn.dataset.attDel), 1); renderAiAttachments(); });
  });
}

/* ------------------------------------------------------------------ *
 * 19. Calibration click handling + boot
 * ------------------------------------------------------------------ */
function handleCalibrationClick(pt) {
  if (!state.calib) return false;
  if (!insidePage(pt)) return true;
  state.calib.points.push(pt);
  if (state.calib.points.length === 1) {
    showToast("เลือกจุดแรกแล้ว คลิกจุดที่สอง", "info");
    drawOverlay();
    return true;
  }
  const pts = state.calib.points.slice(0, 2);
  state.calib = null;
  syncCrosshair();
  state.pendingScale = { type: "calib", points: pts };
  const distPx = Math.hypot((pts[0].x - pts[1].x) * state.baseW, (pts[0].y - pts[1].y) * state.baseH);
  const paper = distPx * MM_PER_PT / 1000;
  $("scaleModalTitle").textContent = "ระยะจริงระหว่าง 2 จุด";
  $("scaleModalDesc").textContent = `ระยะบนกระดาษ ≈ ${paper.toFixed(3)} m — กรอกระยะจริงเป็นเมตรเพื่อคำนวณสเกล`;
  $("scaleModalLabel").textContent = "ระยะจริง (เมตร) เช่น 5.0";
  $("scaleModalNumberInput").value = "";
  openModal("modalScaleInput");
  $("scaleModalNumberInput").focus();
  drawOverlay();
  return true;
}
function drawCalibration(ctx) {
  if (!state.calib?.points?.length) return;
  ctx.save();
  // Hollow rings instead of solid 5px amber balls: the old dot measured about
  // 8.9 CSS px across, roughly six times the locked 0.5 mm wire stroke, and it
  // covered plan detail underneath. A thin ring still marks the point.
  for (const p of state.calib.points) {
    const b = toBase(p.x, p.y);
    ctx.beginPath(); ctx.arc(b.x, b.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.55)"; ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "#0284c7"; ctx.stroke();
  }
  if (state.calib.points.length > 1) {
    const a = toBase(state.calib.points[0].x, state.calib.points[0].y);
    const b = toBase(state.calib.points[1].x, state.calib.points[1].y);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "#0284c7"; ctx.setLineDash([5, 4]); ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

async function boot() {
  window.__hiroishoBooted = false;
  configurePdfJs();
  loadMasterDb();
  loadCurrentProject();
  migrateSavedProjects();
  state.rackMode = localStorage.getItem("hiroisho_rack_mode") || "horizontal";
  state.checkedItemIds = new Set();
  loadAiSettings();
  loadDriveConfig();
  loadSheetsConfig();
  updateMasterDbSyncStatus();
  // Cloud auto-save keeps running while connected to Google Drive (independent of room host).
  setInterval(() => { if ($("chkGDriveAutoSave")?.checked && driveReady()) saveToDrive(true); }, 180000);
  document.addEventListener("visibilitychange", () => {
    // Only meaningful when the tab is being hidden. saveToDrive() itself skips
    // the upload when nothing changed and queues instead of overlapping, so
    // switching tabs repeatedly no longer stacks up Drive work.
    if (document.hidden && $("chkGDriveAutoSave")?.checked && driveReady()) saveToDrive(true);
  });
  bindUI();
  bindPdfResourceWarningUI();
  bindCanvas();
  bindKeyboard();
  bindPenHud();
  syncPalmButton();
  syncOrthoUI();
  initLayerPanel();
  syncLayerPanel();
  syncInputModeUI();
  setTool("select");
  renderFavorites();
  refreshMasterDbUI();
  // Pull on boot only when an OAuth token is already available. Opening the app
  // never forces a Google login; localStorage remains fully usable offline.
  if (sheetsReady()) pullMasterDb({ reason: "boot", silent: true }).catch(() => {});
  startMasterDbAutoPull();
  refreshProjectUI();
  setRackMode(state.rackMode);
  updateConduitVisibility();
  renderWirePresetBox();
  rebuildPdfSelect();
  // Restore the active page's saved zoom preset on reload (fits if none).
  await renderPdfPage(false);
  renderAll();
  updatePageFloorHint();
  // US-30 shell: move the tools into rail/shelf, restore tray state.
  bootShell();
  bindShellUI();
  applyRiserMemo();
  setTool(state.tool);
  // US-71: bootShell/syncShellForWidth schedule a layout refit on the next
  // frame. Re-apply the active page's saved zoom after that refit so a reload
  // lands on the user's preset instead of the fit view.
  if (currentPdf() && zoomPresetFor(currentPdf(), pageNumber())) {
    requestAnimationFrame(() => {
      const pdf = currentPdf();
      if (pdf && zoomPresetFor(pdf, pageNumber())) restoreZoomPreset(pdf, pageNumber());
    });
  }

  window.__hiroishoBooted = true;
  window.__hiroishoState = state;
  // Small handle for automated checks and for the browser console: it makes
  // it possible to ask "what did the renderer actually draw?".
  window.__hiroishoDebug = {
    state,
    // US-69: read-only text helper exposed for unit probes. Returns the exact
    // wire/riser tag label string with no UI, data or formatting side effects.
    wireMethodLabel,
    viewRegion,
    renderViewNow,
    applyTransformNow,
    drawOverlayNow,
    renderPdfPage,
    currentPdf,
    pageItems,
    pageNumber,
    // Click picking on the plan and the point-shape outline stroke width,
    // exposed so the count/riser pick rule can be checked without a mouse.
    hitTest,
    markerShapeStrokeWidth,
    // Drive module, exposed so the save/list behaviour can be checked from the
    // console without a real Google account.
    drive: { saveToDrive, listDriveProjects, buildProjectExport, fetchAllDriveFiles },
    // PDF pipeline, exposed so the render output can be inspected and compared
    // against a reference raster without opening a real drawing by hand.
    pdf: { getPdfDoc, pdfBytes, renderPdfPage, capturePageBitmap, openPdfDocWithPassword, addPdfFiles,
           fontAssetErrors: () => (state.pdfFontDiagnostics || []).map(d => ({ ...d })),
           clearFontAssetErrors: clearPdfResourceDiagnostics,
           dismissFontAssetWarning: dismissPdfResourceWarning,
           fontAssetWarningVisible: () => !!$("pdfResourceWarning") && !$("pdfResourceWarning").classList.contains("hidden"),
           workerSrc: () => window.pdfjsLib?.GlobalWorkerOptions?.workerSrc || null,
           assetPaths: () => ({ version: window.pdfjsLib?.version || null, vendorBase: PDFJS_VENDOR_BASE, workerSrc: PDFJS_WORKER_URL, cMapUrl: PDFJS_CMAP_URL, standardFontDataUrl: PDFJS_STANDARD_FONTS_URL }) },
    // PDF review comments, exposed so their extraction can be checked on a
    // reviewed drawing without clicking through the sheet.
    comments: { loadPageComments, commentsFor, drawComments, extractPageText },
    // Annotation tools, exposed so the P0 behaviour can be checked from the
    // console without clicking every shape by hand.
    annot: { addAnnotation, removeAnnotation, makeAnnotation, annotationsForPage,
             findAnnotationAt, drawAnnotations, setTool, isAnnotTool,
             eraseAnnotationAt, simplifyPath, stampDateText, freehandLengthPx,
             annotationHandles, handleAtScreenPoint, selectedAnnotation, annotationHit,
             beginAnnotMove, updateAnnotMove, beginAnnotResize, updateAnnotResize,
             beginAnnotRotate, updateAnnotRotate, endAnnotEdit, nudgeAnnotation,
             openInlineEditor, syncAnnotPanelToSelection, annotToLocal, annotToWorld,
             buildAnnotationsExport, validateAnnotationsFile, applyAnnotationsImport,
             downloadAnnotations, readAnnotationsFile, renderAnnotList },
    // Layer visibility, exposed so each of the seven layers can be switched on
    // its own and the render, hit test and export results compared.
    layers: { layerOn, tagLayerKey, shapeLayerKey, shapeVisible, tagVisible, setLayers, syncLayerPanel, LAYER_KEYS, LAYER_GROUPS },
    // Tag geometry, exposed because tags now take the click before the lines
    // drawn under them and that ordering has to be checked on a real layout.
    tags: { tagAnchorFor, pointInTag, polyTagAnchor, countTagAnchor, tagMetrics, labelBox,
            wireTagAnchor, tagAnchorBase, tagHitAnchor, tagTextColor, wireTagUsesLegacyMid, segIntersectsRect, polyMidBase },
    // US-66: Ortho helpers exposed so alignment/priority/toggle can be checked
    // directly as well as through real pointer input.
    ortho: { lock: orthoLockPoint, resolveFree: resolveFreePoint, resolveWire: resolveWireAt,
             resolveRack: resolveRackAt, toggle: toggleOrtho, sync: syncOrthoUI,
             refresh: refreshOrthoDraft, copy: ORTHO_COPY, guideSnap: guideSnapPoint },
    // US-51: Smart Riser Hub, exposed for acceptance runs.
    // US-53: drawn-run spec editor, exposed for acceptance runs.
    afterChange: afterChange, updateInspector: updateInspector,
    spec: { sync: syncItemSpecEditor, apply: applySpecChange, resetCoalesce: specResetUndoCoalesce,
            hasConduit: specMethodHasConduit, extras: renderSpecExtras },
    // US-52: master DB editing, exposed for acceptance runs.
    master: { normalize: normalizeDbValue, toHalf: toHalfWidth, split: splitDbBulk,
              add: addDbValue, bulkAdd: addDbValuesBulk, inline: startInlineEdit, commitInline: commitInlineEdit,
              used: itemsUsingDbValue, renameAll: renameDbValueEverywhere,
              delSafe: deleteDbValueSafe, lists: () => masterDbSnapshot(),
              rows: renderDbLists, rebuild: refreshMasterDbUI, list: (f) => [...(state.masterDb[f]||[])],
              sheets: { tabs: SHEETS_TABS, listFields: SHEETS_LIST_FIELDS, headers: SHEETS_HEADERS,
                        push: pushMasterDb, pull: pullMasterDb, schedule: scheduleMasterDbPush,
                        autoPull: autoPullMasterDb, autoPullIntervalMs: SHEETS_AUTO_PULL_INTERVAL_MS,
                        autoPullRunning: () => !!masterAutoPullTimer, canAutoPull: canAutoPullMasterDb,
                        test: testSheetsConnection, saveConfig: saveSheetsConfigFromUI,
                        config: () => ({ ...state.sheets }), status: () => state.sheets.statusText,
                        setConfig: (webAppUrl, spreadsheetId) => {
                          state.sheets.webAppUrl = sanitizeWebAppUrl(webAppUrl);
                          if (spreadsheetId) state.sheets.spreadsheetId = sanitizeSheetId(spreadsheetId);
                        },
                        clearConfig: () => { state.sheets.webAppUrl = ""; },
                        applyRemote: applyRemoteMasterDb, parseList: parseListRows, parseCatalog: parseCatalogRows,
                        parseDeletions: parseDeletionsRows, dbKey } },
    hub: { items: hubPanelItems, place: placeHub, snap: snapToHub, hit: hubHitTest,
           at: hubAtPoint, boundary: hubBoundaryOf, contains: hubContainsPoint,
           wiresAt: wiresAtHub, count: hubWireCount, draw: drawRiserHub,
           sync: syncHubPanel, meters: hubMetersOf, snapPx: hubSnapPx },
    // US-57..US-59: guide-line helpers for acceptance runs.
    guide: { items: guideItems, capture: findGuideCapture, resolve: resolveWireAt, preview: wirePreviewState,
             complete: completeGuideWire, angleDeg: guideAngleDeg, formatAngle: formatGuideAngle,
             length: guideLengthMeters, snap: guideSnapPoint, draw: drawGuides, takeoff: takeoffPageItems,
             autoTarget: guideAutoTarget, setTarget: setGuideTarget, removeBend: removeGuideBend,
             selectedBendIndex: selectedGuideBendIndex, armedPath: guideArmedPath,
             badgeText: guideBadgeText, midHandleBase: guideMidHandleBase,
             targetIndex: guideTargetIndex, targetLabel: guideTargetLabel, setTargetIndex: setGuideTargetIndex,
             retargetArmed: retargetGuideArmed, markerAt: guideTargetMarkerAt,
             targetPick: {
               get: () => state.wireTargetPick ? { ...state.wireTargetPick } : null,
               set: setWireTargetPick, cycle: cycleGuideTargetPick,
               clear: () => {
                 state.wireTargetPick = null;
                 const cur = state.wireArmed || currentGuideArmed();
                 if (cur) {
                   const g = state.project.items.find(i => i.id === cur.guideId && i.type === "guide");
                   if (state.wireArmed && g) state.wireArmed = retargetGuideArmed(state.wireArmed, guideTargetIndex(g));
                   syncWireTargetQuickPickUI(state.wireArmed || cur);
                 }
                 drawOverlay();
               }
             },
             chain: {
               active: guideChainActive,
               points: () => (guideChainActive() ? state.draft.points.map(p => ({ x: p.x, y: p.y })) : []),
               preview: () => { const p = guideChainPreviewPoint(state.draft); return p ? { ...p } : null; },
               append: appendGuideChainPoint, finish: finishGuideChainDraft,
               removeLast: removeLastGuideChainPoint, cancel: cancelGuideChainDraft,
               start: startGuideChainAt,
               lengthPx: () => (state.draft && state.draft.type === "guide" ? guideDraftLengthPx(state.draft) : 0),
               badgeText: () => {
                 if (!guideChainActive()) return "";
                 const d = state.draft, pv = guideChainPreviewPoint(d);
                 const pts = pv ? [...d.points, pv] : d.points.slice();
                 const total = pts.length >= 2 ? polyMeters(pts) : 0;
                 return `รวม ${total.toFixed(2)} m · ${d.points.length} จุด`;
               }
             },
             get armed() { return state.wireArmed; }, get drag() { return state.guideDrag; },
             get bendSel() { return state.guideBendSel; }, T: GUIDE_T }, 
    undo, redo, pushUndo, applySnapshot, snapshotItems, persistProject,
    setTool,
    // US-29: read/set the tag plate opacity (0..1) from the console.
    tagPlate: { get: tagPlateAlpha, set: (a) => { setTagPlateAlpha(a); return tagPlateAlpha(); },
                sync: syncTagPlateUI, DEFAULT: TAG_PLATE_DEFAULT },
    // US-44: count-marker shape normalisation and creation, for acceptance runs.
    countShape: { valid: [...COUNT_SHAPES], normalize: normalizeCountShape,
                  normalizeItems: normalizeCountItemShapes, newItem: newCountItem, place: placeCount },
    // US-34/US-38/US-39: new settings and the catalog order, exposed for the
    // acceptance runs so each rule can be measured without hand-clicking.
    riser: { get dir() { return state.riserDir; }, set dir(v) { setRiserDir(v); },
             get meters() { return state.riserMeters; }, set meters(v) { setRiserMeters(v); },
             sync: syncRiserUI, place: placeRiser, finishThenRiser,
             memo: { KEY: RISER_MEMO_KEY, load: loadRiserMemo, save: saveRiserMemo, apply: applyRiserMemo, parse: parseRiserMemoValue } },
    wireWidth: { get mm() { return state.wireWidthMm; }, set mm(v) { setWireWidthMm(v); },
                 pt: wireWidthPt, sync: syncWireWidthUI, LS_KEY: WIRE_WIDTH_LS_KEY },
    catalog: { sort: sortCatalog, categories: sortedCatalogCategories, compare: compareCatalogEntry,
                refresh: refreshCatalogSelects, render: renderMasterCatalogTable,
                optionText: catalogOptionText, csvRows: () => state.masterDb.catalog.map(c => [c.category, c.name, c.spec1, c.spec2, c.spec3]) },
    buildMarkedPdfFiles, buildCombinedPdfFile, exportCombinedPdf, drawItemsToContext, drawPageLayers,
    // Takeoff rows + the combined spec labels, exposed so US-25/US-47 can be
    // checked without exporting and unzipping the workbook.
    hiroishoData, wireSpecLabel, conduitSpecLabel,
    applyPenSize, strokeWidthFor, penScale,
    // Crosshair + right-click menu, exposed so their behaviour can be driven
    // from the console without a real mouse hovering over the sheet.
    // US-30: shell helpers, exposed so the tray, palette and dock can be
    // driven from the console without hunting for the right element.
    shell: { setTrayExpanded, toggleTray, setTraySection, toggleTraySection, trayExpanded,
             openTraySectionFromRail, setLeftRailCollapsed, leftRailCollapsed,
             toggleAnnotPalette, setMobileSheetOpen, syncShellForWidth, refreshPageItemsList,
             // Sheet framing, exposed so the gutter rule can be checked without
             // hunting for the right button in the toolbar.
             fitToScreen, layoutAppBar },
    crosshair: { wanted: crosshairWanted, sync: syncCrosshair, show: setCrosshairVisible,
                 move: moveCrosshair, snapNear: crosshairSnapNear, shown: () => !!state.crosshairShown },
    ctx: { open: openContextMenu, close: closeContextMenu, items: contextMenuItems,
           run: runContextCommand, finishThenRiser, isOpen: () => !!state.ctxMenuOpen },
    togglePdfComments() {
      state.showPdfComments = state.showPdfComments === false;
      writeJSON("hiroisho_pdf_comments", state.showPdfComments);
      drawOverlayNow();
      return state.showPdfComments;
    },
    viewStats() {
      const p = $("pdfRenderCanvas"), o = $("overlayRenderCanvas");
      const reg = state.viewRegion;
      return {
        baseW: state.baseW, baseH: state.baseH, zoom: state.zoom,
        pageMegapixels: +(state.baseW * state.baseH / 1e6).toFixed(2),
        pdfMegapixels: +(p.width * p.height / 1e6).toFixed(2),
        overlayMegapixels: +(o.width * o.height / 1e6).toFixed(2),
        region: reg ? { x0: Math.round(reg.x0), y0: Math.round(reg.y0), w: Math.round(reg.w), h: Math.round(reg.h), s: +reg.s.toFixed(3) } : null
      };
    },
    // US-71: feature-level probes for zoom presets, background images,
    // quick filtering and Export All.
    us71: { zoomPresetKey, zoomPresetFor, restoreZoomPreset, rememberCurrentZoomPreset,
            currentBgImageMeta, applyPageBackgroundImage, uploadBackgroundImage, syncBackgroundImageUI,
            hiroishoData, renderHiroishoTable, exportAllHiroisho }
  };
  // US-69: also expose the read-only label helper directly on window so unit
  // probes can call window.wireMethodLabel(item) without touching app state.
  window.wireMethodLabel = wireMethodLabel;
  if (window.lucide?.createIcons) window.lucide.createIcons();

  // default systems on fresh project modal
  if (!$("newProjectSystemsChips").querySelector(".system-chip")) {
    ["強電", "弱電"].forEach(addSystemChip);
  }
  syncFirebaseConfigUI();

  // resume room from link
  const room = new URLSearchParams(location.search).get("room");
  if (room) {
    $("startupJoinRoomCodeInput").value = room;
    ensureFirebase().then(() => joinRoomByCode(room, ""));
  }
}

// ==================== AI TO TAKEOFF DOCK (AI Takeoff Copilot) ====================
// New assistant panel: 1) scope  2) AI draft  3) human review -> real takeoff rows.
// Old floating chat drawer stays hidden and is only used as the model-settings host.
const aiTakeoff = { candidates: [], index: 0, busy: false, step: 1, accepted: 0, rejected: 0 };
const AI_KIND_LABEL = { count: "นับจุด", wire: "เดินสาย", riser: "แนวดิ่ง", rack: "ราง" };

window.toggleAiTakeoffDock = function() {
  const dock = $("aiTakeoffDock");
  if (!dock) return;
  if (dock.classList.contains("hidden")) window.openAiTakeoffDock();
  else window.closeAiTakeoffDock();
};

window.populateAiTakeoffPages = function() {
  const sel = $("aiSelectPdfPage");
  if (!sel) return;
  const pdfs = state.project.pdfs || [];
  const cur = sel.value || (state.project.activePdfId ? `${state.project.activePdfId}::${pageNumber()}` : "");
  const opts = [];
  for (const pdf of pdfs) {
    const n = Math.max(1, Number(pdf.pageCount) || 1);
    for (let p = 1; p <= n; p++) {
      opts.push(`<option value="${escapeHtml(pdf.id + "::" + p)}">${escapeHtml(pdf.name || "PDF")} · หน้า ${p}</option>`);
    }
  }
  sel.innerHTML = opts.length ? opts.join("") : '<option value="">— เปิดไฟล์ PDF ก่อน —</option>';
  if (cur && [...sel.options].some(o => o.value === cur)) sel.value = cur;
  else if (state.project.activePdfId) sel.value = `${state.project.activePdfId}::${pageNumber()}`;
};

function aiDockSetStatus(message, tone) {
  const el = $("aiDockStatus");
  if (!el) return;
  if (!message) { el.className = "hidden shrink-0 mx-3 mt-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug"; el.textContent = ""; return; }
  const tones = {
    info: "bg-sky-50 border-sky-200 text-sky-800",
    success: "bg-emerald-50 border-emerald-200 text-emerald-800",
    warn: "bg-amber-50 border-amber-200 text-amber-800",
    error: "bg-rose-50 border-rose-200 text-rose-700"
  };
  el.className = `shrink-0 mx-3 mt-2 rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${tones[tone] || tones.info}`;
  el.textContent = message;
}
function aiDockEmptyCard(text) {
  return `<div class="rounded-xl border border-dashed border-gray-300 bg-gray-50 p-3 text-[11px] leading-relaxed text-gray-600">${text}</div>`;
}
function aiConfidenceInfo(c) {
  const key = c === "high" ? "high" : c === "low" ? "low" : "medium";
  const map = {
    high: ["ความมั่นใจสูง", "bg-emerald-50 text-emerald-700 border-emerald-200"],
    medium: ["ความมั่นใจกลาง", "bg-amber-50 text-amber-700 border-amber-200"],
    low: ["ควรตรวจเพิ่ม", "bg-rose-50 text-rose-700 border-rose-200"]
  };
  return { label: map[key][0], cls: map[key][1] };
}

window.updateOverlayLayer = function() {
  const overlay = $("aiOverlayLayer");
  const ws = $("canvasWorkspace");
  if (!overlay || !ws) return;
  overlay.innerHTML = "";
  const r = ws.getBoundingClientRect();
  overlay.style.width = Math.max(0, Math.round(r.width)) + "px";
  overlay.style.height = Math.max(0, Math.round(r.height)) + "px";
};

window.openAiTakeoffDock = function() {
  const dock = $("aiTakeoffDock");
  if (!dock) return;
  window.populateAiTakeoffPages();
  dock.classList.remove("hidden");
  dock.setAttribute("aria-hidden", "false");
  $("btnOpenAiAssistant")?.setAttribute("aria-expanded", "true");
  window.selectStepperItem(aiTakeoff.step || 1);
  window.updateOverlayLayer();
  if (!currentPdf()) aiDockSetStatus("ยังไม่มีไฟล์ PDF — เปิดไฟล์แบบแปลนก่อน แล้วจึงให้ AI ช่วยอ่านแบบ", "warn");
  const focusTarget = dock.querySelector("#aiStepScope:not(.hidden) select, #aiStepScope:not(.hidden) button, #aiStepReview:not(.hidden) button");
  if (focusTarget) requestAnimationFrame(() => { try { focusTarget.focus({ preventScroll: true }); } catch (_) {} });
};

window.closeAiTakeoffDock = function() {
  const dock = $("aiTakeoffDock");
  if (!dock) return;
  dock.classList.add("hidden");
  dock.setAttribute("aria-hidden", "true");
  $("btnOpenAiAssistant")?.setAttribute("aria-expanded", "false");
  window.updateOverlayLayer();
};

window.showStepContent = function(step) {
  ["aiStepScope", "aiStepTakeoff", "aiStepReview"].forEach(id => $(id)?.classList.add("hidden"));
  const target = { 1: "aiStepScope", 2: "aiStepTakeoff", 3: "aiStepReview" }[step];
  if (target) $(target)?.classList.remove("hidden");
};

window.selectStepperItem = function(step) {
  const locked = aiTakeoff.candidates.length === 0;
  if (step > 1 && locked) {
    showToast("กด \"ให้ AI อ่านแบบ\" เพื่อสร้างร่างรายการก่อน", "info");
    step = 1;
  }
  aiTakeoff.step = step;
  document.querySelectorAll("#aiTakeoffDock .stepper-item").forEach(el => {
    const n = Number(el.dataset.step);
    const active = n === step;
    el.classList.toggle("is-active", active);
    el.setAttribute("aria-disabled", n > 1 && locked ? "true" : "false");
    if (active) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
  });
  window.showStepContent(step);
  if (step === 2) renderAiDraftCards();
  if (step === 3) renderAiReviewCard();
};

window.handleAiModeChange = function() { window.showStepContent(1); };

function aiKindSummary(c) {
  if (c.kind === "count") return `${c.qty} จุด`;
  if (c.kind === "riser") return `${c.qty} จุด · สูง ${Number(c.meters || 0).toFixed(1)} ม.`;
  return `${c.points.length} จุดบนเส้น`;
}
function renderAiDraftCards() {
  const box = $("aiTakeoffCards");
  const countEl = $("aiDraftCount");
  const next = $("btnAiNextStep");
  if (!box) return;
  const list = aiTakeoff.candidates;
  if (countEl) countEl.textContent = list.length ? `${list.length} รายการ` : "";
  if (next) next.disabled = list.length === 0;
  if (!list.length) {
    box.innerHTML = aiDockEmptyCard("ยังไม่มีร่างรายการ — กลับไปขั้นที่ 1 แล้วกด \"ให้ AI อ่านแบบ\" อีกครั้ง");
    return;
  }
  box.innerHTML = list.map((c, i) => {
    const conf = aiConfidenceInfo(c.confidence);
    const status = c.status === "accepted"
      ? '<span class="text-[10px] font-semibold text-emerald-700">รับแล้ว</span>'
      : c.status === "rejected"
        ? '<span class="text-[10px] font-semibold text-rose-600">ปฏิเสธแล้ว</span>'
        : '<span class="text-[10px] text-gray-400">รอตรวจ</span>';
    return `<div class="rounded-xl border border-gray-200 bg-white p-2.5 space-y-1.5">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-bold shrink-0">${i + 1}</span>
            <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full border border-emerald-200 bg-emerald-50 text-emerald-700">${escapeHtml(AI_KIND_LABEL[c.kind] || c.kind)}</span>
            <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${conf.cls}">${conf.label}</span>
          </div>
          <div class="mt-1 text-xs font-bold text-gray-900 break-words">${escapeHtml(c.label || "รายการจาก AI")}</div>
          <div class="text-[11px] text-gray-600">${escapeHtml(aiKindSummary(c))}</div>
        </div>
        ${status}
      </div>
    </div>`;
  }).join("");
}
function renderAiReviewCard() {
  const box = $("aiReviewCards");
  const accept = $("btnAiAccept");
  const reject = $("btnAiReject");
  const finish = $("btnAiFinish");
  if (!box) return;
  const total = aiTakeoff.candidates.length;
  const pendingCount = aiTakeoff.candidates.filter(c => c.status === "pending").length;
  if (finish) finish.disabled = total === 0 || pendingCount > 0;
  if (!total || aiTakeoff.index >= total) {
    if (accept) accept.disabled = true;
    if (reject) reject.disabled = true;
    box.innerHTML = aiDockEmptyCard(`ตรวจครบ ${total} รายการแล้ว — รับเข้าตาราง ${aiTakeoff.accepted} รายการ · ปฏิเสธ ${aiTakeoff.rejected} รายการ` + (pendingCount === 0 && total > 0 ? '<div class="mt-1 text-emerald-700 font-semibold">พร้อมสรุปและ export</div>' : ""));
    return;
  }
  if (accept) accept.disabled = false;
  if (reject) reject.disabled = false;
  const c = aiTakeoff.candidates[aiTakeoff.index];
  const conf = aiConfidenceInfo(c.confidence);
  box.innerHTML = `<div class="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-[10px] font-semibold text-gray-500">รายการที่ ${aiTakeoff.index + 1} / ${total}</span>
      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${conf.cls}">${conf.label}</span>
    </div>
    <div class="text-sm font-bold text-gray-900 break-words">${escapeHtml(c.label || "รายการจาก AI")}</div>
    <div class="flex items-center gap-1.5 flex-wrap">
      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full border border-emerald-200 bg-white text-emerald-700">${escapeHtml(AI_KIND_LABEL[c.kind] || c.kind)}</span>
      <span class="text-[11px] text-gray-700">${escapeHtml(aiKindSummary(c))}</span>
    </div>
    ${c.note ? `<div class="text-[11px] text-gray-600">${escapeHtml(c.note)}</div>` : ""}
    <div class="text-[10px] text-gray-500">กด "รับ" เพื่อบันทึกลงตารางถอดแบบทันที หรือ "ปฏิเสธ" เพื่อข้ามรายการนี้</div>
  </div>`;
  const summary = $("aiSummaryPanel");
  if (summary) {
    summary.classList.remove("hidden");
    summary.textContent = `รับแล้ว ${aiTakeoff.accepted} รายการ · รอตรวจ ${pendingCount} รายการ`;
  }
}

function buildAiKindPrompt(kind, instruction) {
  const base = "อ่านภาพแบบแปลน電気นี้อย่างละเอียด ตอบเป็น JSON เท่านั้น ห้ามมีข้อความอธิบายอื่นนอก JSON".replace("電気", "ไฟฟ้า");
  const extra = instruction ? `\nคำสั่งเพิ่มเติมจากผู้ใช้: ${instruction}` : "";
  if (kind === "count") {
    return base + `\nงาน: นับอุปกรณ์ไฟฟ้า/สัญลักษณ์ในแบบทุกชิ้น แยกตามชนิดอุปกรณ์ เช่น เต้ารับ, สวิตช์, โคมไฟ, ตู้ไฟ\nรูปแบบ: {"items":[{"x":0.12,"y":0.34,"qty":1,"label":"เต้ารับ","confidence":"high","note":""}]}\n- x,y เป็นพิกัดกึ่งกลางของแต่ละชิ้นในภาพ อัตราส่วน 0..1 (ซ้ายบน=0,0)\n- ถ้าไม่พบให้ตอบ {"items":[]}\n- confidence เป็น high, medium หรือ low ตามความชัดเจนของภาพ` + extra;
  }
  if (kind === "wire") {
    return base + `\nงาน: หาเส้นทางเดินสาย/ท่อในแบบ แต่ละเส้นให้ลากจุดตามแนวเส้น\nรูปแบบ: {"runs":[{"points":[[0.10,0.20],[0.35,0.20],[0.50,0.42]],"label":"VVF 2.0-2C","confidence":"medium","note":""}]}\n- points เป็นพิกัด 0..1 ของภาพ เรียงตามเส้นทางอย่างน้อย 2 จุด\n- label ใส่ชนิด/ขนาดสายตามที่เห็นในแบบ\n- ถ้าไม่พบให้ตอบ {"runs":[]}` + extra;
  }
  if (kind === "riser") {
    return base + `\nงาน: หาจุดแนวดิ่ง (RISER) ขึ้น-ลง ของสายหรือท่อในแบบ\nรูปแบบ: {"items":[{"x":0.30,"y":0.40,"qty":1,"meters":3.0,"label":"RISER","confidence":"medium","note":""}]}\n- x,y เป็นพิกัด 0..1 ของจุดบนแบบ\n- meters คือความสูง/ความยาวแนวดิ่ง ถ้าอ่านจากแบบไม่ได้ให้ใส่ 3.0\n- ถ้าไม่พบให้ตอบ {"items":[]}` + extra;
  }
  return base + `\nงาน: หาเส้นทางราง (RACK / CABLE TRAY) ในแบบ แต่ละเส้นให้ลากจุดตามแนวราง\nรูปแบบ: {"runs":[{"points":[[0.15,0.25],[0.55,0.25],[0.55,0.60]],"label":"RACK CR","qty":1,"confidence":"medium","note":""}]}\n- points เป็นพิกัด 0..1 ของภาพ อย่างน้อย 2 จุด\n- label ใส่ชนิดรางตามที่เห็น (เช่น CR, RW)\n- ถ้าไม่พบให้ตอบ {"runs":[]}` + extra;
}

function parseAiCandidates(kind, answer) {
  const parsed = parseJsonBlock(answer);
  if (!parsed) return [];
  const raw = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed.runs) ? parsed.runs : []));
  const out = [];
  const conf = v => (v === "high" || v === "low") ? v : "medium";
  for (const it of raw) {
    if (!it || typeof it !== "object") continue;
    if (kind === "count" || kind === "riser") {
      const x = Number(it.x), y = Number(it.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      out.push({
        kind, x: clamp(x, 0, 1), y: clamp(y, 0, 1), qty: clamp(Math.round(Number(it.qty) || 1), 1, 999),
        meters: kind === "riser" ? clamp(Number(it.meters) || 3, 0.1, 999) : 0,
        label: String(it.label || it.name || (kind === "riser" ? "RISER" : "อุปกรณ์")).slice(0, 80),
        note: String(it.note || "").slice(0, 160), confidence: conf(it.confidence), status: "pending"
      });
    } else {
      const pts = Array.isArray(it.points) ? it.points.map(p => [Number(p[0]), Number(p[1])]).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1])).map(p => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)]) : [];
      if (pts.length < 2) continue;
      out.push({
        kind, points: pts, qty: clamp(Math.round(Number(it.qty) || 1), 1, 99),
        label: String(it.label || (kind === "rack" ? "RACK" : "สายไฟ")).slice(0, 80),
        note: String(it.note || "").slice(0, 160), confidence: conf(it.confidence), status: "pending"
      });
    }
  }
  return out;
}

function addAiCandidateToProject(c) {
  pushUndo();
  let item = null;
  const area = { ...state.project.activeArea };
  const pdfId = state.project.activePdfId;
  const page = pageNumber();
  if (c.kind === "count") {
    const cat = { id: "ai-count", category: "AI ถอดแบบ", name: c.label || "อุปกรณ์", spec1: "", spec2: "", spec3: "" };
    item = newCountItem({ x: c.x, y: c.y }, cat, c.qty || 1);
    item.color = "#7c3aed"; item.source = "ai"; item.aiConfidence = c.confidence;
  } else if (c.kind === "riser") {
    const cfg = wirePreset();
    item = {
      id: uid("riser"), type: "riser", rack: false, pdfId, page,
      x: c.x, y: c.y, dir: state.riserDir === "↓" ? "↓" : "↑",
      shape: normalizeRiserShape(state.riserShape), markerSize: markerSizeForKind("wireRiser"),
      meters: clamp(Number(c.meters) || state.riserMeters || 3, 0.1, 999),
      color: "#059669", side: cfg.side, circuit: cfg.circuit, wireType: cfg.wireType, wireSize: cfg.wireSize,
      conduitCount: cfg.conduitCount, conduitType: cfg.conduitType, sharedConduit: Boolean(cfg.sharedConduit),
      wiringMethod: cfg.wiringMethod, conduitMethod: cfg.conduitMethod,
      area, system: state.project.activeSystem, source: "ai", aiConfidence: c.confidence, updatedAt: Date.now()
    };
  } else if (c.kind === "wire") {
    item = newWireItem(c.points.map(p => ({ x: p[0], y: p[1] })), wirePreset());
    item.color = "#0284c7"; item.source = "ai"; item.aiConfidence = c.confidence;
  } else if (c.kind === "rack") {
    const pts = c.points.map(p => ({ x: p[0], y: p[1] }));
    item = {
      id: uid("rack"), type: "rack", pdfId, page, points: pts, meters: rackMeters(pts, "horizontal"),
      spec: c.label || (state.masterDb.rackSpecs && state.masterDb.rackSpecs[0]) || "CR",
      count: clamp(Number(c.qty) || 1, 1, 99), fitting: "", fittingQty: 0, mode: "horizontal",
      lineWidthPt: wireWidthPt(state.wireWidthMm), color: "#d97706",
      area, system: state.project.activeSystem, source: "ai", aiConfidence: c.confidence, updatedAt: Date.now()
    };
  }
  if (!item) return false;
  state.project.items.push(item);
  afterChange();
  return true;
}

async function runAiTakeoffAnalysis() {
  if (aiTakeoff.busy) return;
  if (!currentPdf()) {
    aiDockSetStatus("ยังไม่มีไฟล์ PDF — อัปโหลดหรือเปิดแบบแปลนก่อน แล้วจึงให้ AI ช่วยอ่าน", "warn");
    showToast("เปิดแบบแปลน PDF ก่อน", "warn");
    return;
  }
  const kinds = [...document.querySelectorAll(".ai-kind:checked")].map(e => e.value);
  if (!kinds.length) {
    aiDockSetStatus("เลือกประเภทงานอย่างน้อย 1 อย่าง (นับจุด / เดินสาย / แนวดิ่ง / ราง)", "warn");
    showToast("เลือกประเภทงานก่อน", "warn");
    return;
  }
  const s = aiSettings();
  if (!anyModelWorksWithoutKey(s) && !s.key) {
    aiDockSetStatus("ยังไม่ได้ตั้งค่า API Key — กดไอคอนเฟืองด้านบนเพื่อตั้งค่าผู้ให้บริการ/โมเดล หรือเลือก OpenCode Go ซึ่งใช้งานได้โดยไม่ต้องใส่คีย์", "error");
    showToast("กรุณาตั้งค่าโมเดล AI ก่อน (ปุ่มเฟืองด้านบน)", "error");
    return;
  }
  aiTakeoff.busy = true;
  const btn = $("btnAiStartAnalysis");
  const oldBtn = btn ? btn.innerHTML : "";
  if (btn) { btn.disabled = true; btn.innerHTML = "กำลังอ่านแบบ…"; }
  aiDockSetStatus("กำลังเตรียมภาพแบบหน้า " + pageNumber() + " …", "info");
  try {
    const img = await aiImageDataUrl(null, 1600);
    if (!img) throw new Error("อ่านภาพแบบหน้าไม่สำเร็จ");
    const instruction = $("aiScopeInstruction")?.value.trim() || "";
    const all = [], failed = [];
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i];
      aiDockSetStatus(`กำลังอ่าน: ${AI_KIND_LABEL[kind] || kind} (${i + 1}/${kinds.length})`, "info");
      try {
        const answer = await aiRequest([
          { role: "system", content: "You are a precise electrical drawing takeoff assistant. Read the blueprint image and return only valid JSON." },
          { role: "user", content: [
            { type: "text", text: buildAiKindPrompt(kind, instruction) },
            { type: "image_url", image_url: { url: img } }
          ] }
        ]);
        const found = parseAiCandidates(kind, answer);
        found.forEach((c, idx) => { c.id = `aic-${Date.now()}-${i}-${idx}`; all.push(c); });
      } catch (e) {
        failed.push(`${AI_KIND_LABEL[kind] || kind}: ${e && e.message ? e.message : e}`);
      }
    }
    aiTakeoff.candidates = all;
    aiTakeoff.index = 0; aiTakeoff.accepted = 0; aiTakeoff.rejected = 0;
    const aSum = all.length;
    if (!aSum) {
      aiDockSetStatus(failed.length ? `อ่านแบบไม่สำเร็จ: ${failed.join(" · ")}` : "AI ไม่พบรายการในขอบเขตนี้ ลองเปลี่ยนประเภทงานหรือเพิ่มคำสั่งเฉพาะ เช่น \"นับเต้ารับในโซนสีเหลือง\"", failed.length ? "error" : "warn");
      showToast(failed.length ? "AI อ่านแบบไม่สำเร็จ" : "AI ไม่พบรายการในหน้านี้", failed.length ? "error" : "info");
      window.selectStepperItem(1);
      return;
    }
    aiDockSetStatus(failed.length ? `อ่านได้ ${aSum} รายการ แต่บางประเภทอ่านไม่สำเร็จ: ${failed.join(" · ")}` : `AI อ่านแบบได้ ${aSum} รายการ — ตรวจรายการแล้วกด "ถัดไป: ตรวจรับ"`, failed.length ? "warn" : "success");
    showToast(`AI ร่างรายการ ${aSum} รายการ`, "success");
    window.selectStepperItem(2);
  } catch (e) {
    aiDockSetStatus("อ่านแบบไม่สำเร็จ: " + (e && e.message ? e.message : e), "error");
    showToast("AI อ่านแบบไม่สำเร็จ", "error");
  } finally {
    aiTakeoff.busy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = oldBtn; }
  }
}

function aiTakeoffReviewDecision(accepted) {
  const c = aiTakeoff.candidates[aiTakeoff.index];
  if (!c) return;
  if (accepted) {
    const ok = addAiCandidateToProject(c);
    c.status = ok ? "accepted" : "rejected";
    if (ok) aiTakeoff.accepted++; else aiTakeoff.rejected++;
  } else {
    c.status = "rejected";
    aiTakeoff.rejected++;
  }
  aiTakeoff.index++;
  renderAiDraftCards();
  renderAiReviewCard();
}
function aiTakeoffReset() {
  aiTakeoff.candidates = []; aiTakeoff.index = 0; aiTakeoff.accepted = 0; aiTakeoff.rejected = 0;
  aiTakeoff.busy = false; aiTakeoff.step = 1;
  aiDockSetStatus("", "info");
  const sum = $("aiSummaryPanel");
  if (sum) { sum.classList.add("hidden"); sum.textContent = ""; }
  renderAiDraftCards();
  window.selectStepperItem(1);
}

function openAiDockSettings() {
  loadAiSettings();
  openModal("modalAiDockSettings");
  if (window.lucide && typeof window.lucide.createIcons === "function") { try { window.lucide.createIcons(); } catch (_) {} }
  setTimeout(() => { try { $("inputOpenRouterApiKey")?.focus({ preventScroll: true }); } catch (_) {} }, 50);
}
function closeAiDockSettings() { closeModal("modalAiDockSettings"); }

function bindAiTakeoffDockUI() {
  $("btnCloseAiDockSettings")?.addEventListener("click", closeAiDockSettings);
  $("btnCancelAiDockSettings")?.addEventListener("click", closeAiDockSettings);
  $("modalAiDockSettings")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closeAiDockSettings(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("modalAiDockSettings")?.classList.contains("hidden")) closeAiDockSettings();
  });
  $("btnCloseAiTakeoffDock")?.addEventListener("click", window.closeAiTakeoffDock);
  $("btnAiCancel")?.addEventListener("click", () => {
    const accepted = aiTakeoff.accepted;
    aiTakeoffReset();
    window.closeAiTakeoffDock();
    if (accepted > 0) showToast(`ปิดแผงแล้ว — รายการที่รับ ${accepted} รายการอยู่ในตารางถอดแบบ`, "success");
  });
  $("btnAiConfirm")?.addEventListener("click", () => {
    const accepted = aiTakeoff.accepted;
    window.closeAiTakeoffDock();
    if (accepted > 0) showToast(`เสร็จสิ้น — บันทึกรับเข้า ${accepted} รายการแล้ว`, "success");
  });
  $("btnAiDockSettings")?.addEventListener("click", openAiDockSettings);
  $("btnAiStartAnalysis")?.addEventListener("click", runAiTakeoffAnalysis);
  $("btnAiNextStep")?.addEventListener("click", () => window.selectStepperItem(3));
  $("btnAiPrevStep")?.addEventListener("click", () => window.selectStepperItem(2));
  $("btnAiAccept")?.addEventListener("click", () => aiTakeoffReviewDecision(true));
  $("btnAiReject")?.addEventListener("click", () => aiTakeoffReviewDecision(false));
  $("btnAiFinish")?.addEventListener("click", () => {
    if (aiTakeoff.candidates.some(c => c.status === "pending")) { showToast("ตรวจรายการที่เหลือให้ครบก่อน", "warn"); return; }
    if (aiTakeoff.accepted <= 0) { showToast("ยังไม่มีรายการที่รับเข้า", "warn"); return; }
    try { exportExcel(); showToast(`สรุปและส่งออก Excel แล้ว · รับเข้า ${aiTakeoff.accepted} รายการ`, "success"); }
    catch (e) { showToast("ส่งออก Excel ไม่สำเร็จ: " + (e && e.message ? e.message : e), "error"); }
    const sum = $("aiSummaryPanel");
    if (sum) { sum.classList.remove("hidden"); sum.textContent = `เสร็จสิ้น: รับเข้า ${aiTakeoff.accepted} รายการ · ปฏิเสธ ${aiTakeoff.rejected} รายการ · ส่งออก Excel แล้ว`; }
    const finish = $("btnAiFinish"); if (finish) finish.disabled = true;
  });
  document.querySelectorAll("#aiTakeoffDock .stepper-item").forEach(el => {
    el.addEventListener("click", () => window.selectStepperItem(Number(el.dataset.step)));
  });
  $("aiSelectPdfPage")?.addEventListener("change", async (e) => {
    const val = String(e.target.value || "");
    const idx = val.lastIndexOf("::");
    if (idx < 0) return;
    const pdfId = val.slice(0, idx), p = Number(val.slice(idx + 2)) || 1;
    if (state.project.activePdfId !== pdfId) {
      state.project.activePdfId = pdfId;
      const sel = $("selectActivePdf"); if (sel) sel.value = pdfId;
    }
    state.project.activePage = p;
    state.selectedId = null;
    try { await renderPdfPage(false); } catch (_) {}
    renderAll();
  });
  const dockEl = $("aiTakeoffDock");
  if (dockEl) dockEl.setAttribute("aria-hidden", "true");
  const btn = $("btnOpenAiAssistant");
  if (btn) { btn.setAttribute("aria-haspopup", "dialog"); btn.setAttribute("aria-expanded", "false"); }
}

window.initAiTakeoffDock = function() {
  const dock = $("aiTakeoffDock");
  if (dock) dock.classList.add("hidden");
  window.updateOverlayLayer();
  window.populateAiTakeoffPages();
  renderAiDraftCards();
  renderAiReviewCard();
  window.selectStepperItem(1);
};
window.cleanupOldAiComponents = function() {};
window.exportAiTakeoffData = function() {
  return {
    id: "takeoff-" + Date.now(), mode: $("aiScopeMode")?.value || "new",
    page: pageNumber(), candidates: aiTakeoff.candidates.map(c => ({ ...c }))
  };
};
// ==================== END AI TO TAKEOFF DOCK ====================
bindAiTakeoffDockUI();
boot().catch(err => {
  window.__hiroishoError = String(err && err.stack || err);
  console.error(err);
  showToast("เริ่มระบบไม่สำเร็จ: " + err.message, "error");
});
window.addEventListener("error", (e) => { window.__hiroishoLastError = e.message + " @ " + e.filename + ":" + e.lineno; });
// Window or zoom-factor changes need a fresh page window at the new size.
let resizeTimer = 0;
window.addEventListener("resize", () => {
  if (resizeTimer) return;
  resizeTimer = setTimeout(() => {
    resizeTimer = 0;
    state.viewRegion = null;
    scheduleViewRender(60);
  }, 120);
});
