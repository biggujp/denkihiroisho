import { initializeApp, getApps, deleteApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField,
  collection, onSnapshot, setLogLevel
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

setLogLevel("error");
pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

// Japanese/Chinese/Korean PDFs that use CID fonts without an embedded font need
// the CMaps and the standard font files. Without them the text on the drawing is blank.
const PDFJS_CMAP_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/";
const PDFJS_STANDARD_FONTS_URL = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/";
function pdfDocParams(data) {
  return {
    data,
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONTS_URL,
    useSystemFonts: true
  };
}

// Sharpness of the PDF image. 2 = the normal value, higher = sharper and heavier.
const PDF_RENDER_SCALE_KEY = "hiroisho_pdf_render_scale";
const PDF_RENDER_SCALES = [1, 1.5, 2, 3, 4];
function getPdfRenderScale() {
  const v = Number(localStorage.getItem(PDF_RENDER_SCALE_KEY));
  return PDF_RENDER_SCALES.includes(v) ? v : 2;
}

// ==================== 1. GLOBAL STATE ====================
const APP_ID = typeof __app_id !== "undefined" ? __app_id : "hiroisho-pro-takeoff";
const DEFAULT_FIREBASE_CONFIG = (typeof __firebase_config !== "undefined" && __firebase_config)
  ? JSON.parse(__firebase_config)
  : {
      apiKey: "AIzaSyC5B4CiCmgdldhGFo53dM40Iryk-04OEHU",
      authDomain: "hiroisho-collab.firebaseapp.com",
      projectId: "hiroisho-collab",
      storageBucket: "hiroisho-collab.firebasestorage.app",
      messagingSenderId: "797549581309",
      appId: "1:797549581309:web:d91807232df6aefe27bf94",
      measurementId: "G-0EEV3K4D97"
    };

const AI_AUTO_PALETTE = [
  "#ef4444", "#0ea5e9", "#10b981", "#f59e0b", "#a855f7",
  "#ec4899", "#14b8a6", "#f97316", "#6366f1", "#84cc16",
  "#06b6d4", "#e11d48", "#8b5cf6", "#eab308", "#22c55e"
];

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

const savedTagVisibility = readLocalJson("hiroisho_tag_visibility", {});

const state = {
  tool: "select",
  rackInitialMode: "horizontal",
  orthoLock: false,
  shiftKeyDown: false,
  inputMode: localStorage.getItem("hiroisho_input_mode") || "auto",
  lastPointerType: "mouse",
  palmRejection: false,
  calibrating2Pt: false,
  calibPoints: [],
  selectedColor: "#ef4444",
  favoriteColors: readLocalJson("hiroisho_fav_colors", ["#ef4444", "#0ea5e9", "#10b981", "#f59e0b", "#a855f7", "#ec4899"]),
  showCountTags: savedTagVisibility.count ?? true,
  showWireTags: savedTagVisibility.wire ?? true,
  showRackTags: savedTagVisibility.rack ?? true,

  user: null,
  clientUid: localStorage.getItem("hiroisho_client_uid") || (() => {
    const id = `user_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem("hiroisho_client_uid", id);
    return id;
  })(),
  userName: localStorage.getItem("hiroisho_username") || `ช่างเทคนิค_${Math.floor(100 + Math.random() * 899)}`,
  roomId: null,
  isHost: false,
  roomUnsubscribe: null,
  roomItemsUnsubscribe: null,
  roomPdfsUnsubscribe: null,
  pendingRoomJoinCode: null,
  loadedPdfIdsInRoom: new Set(),

  zoom: 1,
  panX: 20,
  panY: 20,
  basePdfWidth: 0,
  basePdfHeight: 0,

  selectedItemId: null,
  checkedItemIds: new Set(),
  draggingTagItemId: null,
  draggingCountItemId: null,
  rotatingCountItemId: null,
  countMarkerShape: "circle",
  draggingWireItemId: null,
  draggingWireVertexIdx: -1,
  dragLastNorm: null,
  dragTagOffset: { x: 0, y: 0 },
  tagBoundsMap: new Map(),

  // Confirmed Wire Preset & Bundled Wires
  confirmedWirePreset: null,
  extraWiresBuffer: [],

  // Routing Phase Machine
  routingPhase: "idle",
  activeWirePoints: [],
  lockedHorizontalMeters: 0,
  riserAnchorNorm: null,
  riserCurrentNorm: null,
  riserDir: "↑",
  riserMeters: 3.0,
  isDraggingRiser: false,
  mousePosNorm: null,
  pointerDownNorm: null,
  pointerDownClient: null,
  isDraggingSegment: false,

  // Undo / Redo History Stacks (Per-Project Snapshots of items & areas)
  undoStack: [],
  redoStack: [],
  maxHistorySteps: 50,
  isApplyingHistory: false,

  // AI Region Selection (rect | poly | lasso + adjustable draft box + last zone memory)
  aiRegionMode: null,
  aiZoneShape: "rect",
  aiRegionStartNorm: null,
  aiRegionCurrentNorm: null,
  aiRegionPolygonPoints: [],
  isDrawingFreehandZone: false,
  aiRegionDraftBox: null,         // { xMin, yMin, xMax, yMax, polygon? } awaiting confirmation or handle resize
  aiRegionActiveHandle: null,     // 'nw'|'ne'|'se'|'sw'|'n'|'s'|'e'|'w'|'move'
  aiRegionDragOrigin: null,       // { mouseNorm, box }
  aiLastZoneBox: null,            // Remembered last zone box for repeat execution
  aiLastZoneMode: null,           // Remembered last AI region mode
  aiLastZonePage: null,
  aiLastZonePdfId: null,

  project: {
    id: `proj_${Date.now()}`,
    driveFileId: null,
    name: "โครงการใหม่",
    password: "",
    systems: ["強電", "弱電"],
    activeSystem: "強電",
    areas: { buildings: [], floors: [], zones: [] },
    activeArea: { building: "", floor: "", zone: "" },
    pdfs: [],
    activePdfId: null,
    activePage: 1,
    items: [],
    updatedAt: Date.now()
  },

  masterDb: {
    catalog: [
      { id: "cat_1", category: "照明器具", name: "ﾀﾞｳﾝﾗｲﾄ", spec1: "LED100W", spec2: "昼白色", spec3: "埋込Φ125" },
      { id: "cat_2", category: "配線器具", name: "ｺﾝｾﾝﾄ", spec1: "15A 125V", spec2: "2P接地付", spec3: "埋込" }
    ],
    wireTypes: ["VV-F", "IV", "EM-IE", "CV", "CVT"],
    wireSizes: ["1.6-2C", "2.0-2C", "2.0-3C", "2mm2", "5.5mm2", "14sq", "60sq"],
    conduitTypes: ["E19", "E25", "PF16", "VE16", "GP82"],
    rackSpecs: ["CR-200", "CR-300", "CR-400", "CR-500", "ﾚｰｽｳｪｲ"],
    rackFittings: ["水平ｴﾙﾎﾞ", "立上ｴﾙﾎﾞ", "立下ｴﾙﾎﾞ", "ﾁｰｽﾞ", "ｸﾛｽ", "ｴﾝﾄﾞｷｬｯﾌﾟ"],
    renameLog: [],
    deletions: [],
    adds: [],
    lastSyncedAt: 0,
    updatedAt: 0
  }
};

let fbApp = null, fbAuth = null, fbDb = null, fbConfig = null;
let fbInitPromise = null;
let editingCatalogId = null;
let editingRackSpecOldVal = null;
let editingRackFittingOldVal = null;

function getActiveUserId() {
  return state.user?.uid || fbAuth?.currentUser?.uid || state.clientUid;
}

function withTimeout(promise, ms = 12000, label = "การเชื่อมต่อเซิร์ฟเวอร์") {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${label} ใช้เวลานานเกินกำหนด (${Math.round(ms / 1000)} วินาที) โปรดตรวจสอบอินเทอร์เน็ตหรือสิทธิ์ Firestore Rules`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

function sanitizeFirestorePayload(obj) {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) {
    return obj.map(v => sanitizeFirestorePayload(v)).filter(v => v !== undefined);
  }
  if (typeof obj === "object") {
    const clean = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || typeof v === "function") continue;
      clean[k] = sanitizeFirestorePayload(v);
    }
    return clean;
  }
  return obj;
}

// ==================== 2. HALF-WIDTH KATAKANA & HELPERS ====================
function parseCsvLineSafe(line) {
  const result = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result.map(s => toHalfWidthKatakana(s.trim()));
}

const ZEN_TO_HAN_MAP = {
  "ガ":"ｶﾞ","ギ":"ｷﾞ","グ":"ｸﾞ","ゲ":"ｹﾞ","ゴ":"ｺﾞ",
  "ザ":"ｻﾞ","ジ":"ｼﾞ","ズ":"ｽﾞ","ゼ":"ｾﾞ","ゾ":"ｿﾞ",
  "ダ":"ﾀﾞ","ヂ":"ﾁﾞ","ヅ":"ﾂﾞ","デ":"ﾃﾞ","ド":"ﾄﾞ",
  "バ":"ﾊﾞ","ビ":"ﾋﾞ","ブ":"ﾌﾞ","ベ":"ﾍﾞ","ボ":"ﾎﾞ",
  "パ":"ﾊﾟ","ピ":"ﾋﾟ","プ":"ﾌﾟ","ペ":"ﾍﾟ","ポ":"ﾎﾟ",
  "ヴ":"ｳﾞ","ヷ":"ﾜﾞ","ヺ":"ｦﾞ",
  "ア":"ｱ","イ":"ｲ","ウ":"ｳ","エ":"ｴ","オ":"ｵ",
  "カ":"ｶ","キ":"ｷ","ク":"ｸ","ケ":"ｹ","コ":"ｺ",
  "サ":"ｻ","シ":"ｼ","ス":"ｽ","セ":"ｾ","ソ":"ｿ",
  "タ":"ﾀ","チ":"ﾁ","ツ":"ﾂ","テ":"ﾃ","ト":"ﾄ",
  "ナ":"ﾅ","ニ":"ﾆ","ヌ":"ﾇ","ネ":"ﾈ","ノ":"ﾉ",
  "ハ":"ﾊ","ヒ":"ﾋ","フ":"ﾌ","ヘ":"ﾍ","ホ":"ﾎ",
  "マ":"ﾏ","ミ":"ﾐ","ム":"ﾑ","メ":"ﾒ","モ":"ﾓ",
  "ヤ":"ﾔ","ユ":"ﾕ","ヨ":"ﾖ",
  "ラ":"ﾗ","リ":"ﾘ","ル":"ﾙ","レ":"ﾚ","ロ":"ﾛ",
  "ワ":"ﾜ","ヲ":"ｦ","ン":"ﾝ",
  "ァ":"ｧ","ィ":"ｨ","ゥ":"ｩ","ェ":"ｪ","ォ":"ｫ",
  "ッ":"ｯ","ャ":"ｬ","ュ":"ｭ","ョ":"ｮ",
  "。":"｡","「":"｢","」":"｣","、":"､","・":"･",
  "ー":"ｰ","゛":"ﾞ","゜":"ﾟ","　":" "
};

function toHalfWidthKatakana(str) {
  if (str === null || str === undefined) return "";
  let res = String(str).replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  res = res.replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  let out = "";
  for (const ch of res) out += ZEN_TO_HAN_MAP[ch] || ch;
  return out.trim();
}

function showToast(msg, type = "info") {
  const el = document.getElementById("toastNotification");
  const colors = {
    info: "border-sky-500/60 text-sky-200",
    success: "border-emerald-500/60 text-emerald-200",
    warn: "border-amber-500/60 text-amber-200",
    error: "border-rose-500/60 text-rose-200"
  };
  el.className = `fixed top-14 right-4 z-[80] px-4 py-2.5 rounded-xl bg-slate-900 border text-xs font-semibold text-white shadow-2xl ${colors[type] || colors.info}`;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add("hidden"), 3600);
}

function hexToRgba(hex, alpha = 0.80) {
  const clean = (hex || "#ef4444").replace("#", "");
  const num = parseInt(clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function hexToRgb01(hex) {
  const clean = (hex || "#ef4444").replace("#", "");
  const num = parseInt(clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean, 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255
  };
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const cleanBase64 = String(base64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  const binary = atob(cleanBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Point-in-Polygon (Ray-Casting) for arbitrary zone polygons & freehand lassos
function isPointInPolygonNorm(pt, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return true;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;
    const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
      (pt.x < ((xj - xi) * (pt.y - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function getPolygonBoundingBox(polygon) {
  let xMin = 1, yMin = 1, xMax = 0, yMax = 0;
  for (const p of polygon) {
    if (p.x < xMin) xMin = p.x;
    if (p.y < yMin) yMin = p.y;
    if (p.x > xMax) xMax = p.x;
    if (p.y > yMax) yMax = p.y;
  }
  return {
    xMin: Math.max(0, xMin),
    yMin: Math.max(0, yMin),
    xMax: Math.min(1, xMax),
    yMax: Math.min(1, yMax),
    polygon
  };
}

// ==================== 3. FIREBASE INIT & CLOUD MASTER DB ====================
async function initFirebase(customConfig = null) {
  if (fbInitPromise && !customConfig) return fbInitPromise;

  fbInitPromise = (async () => {
    let cfg = DEFAULT_FIREBASE_CONFIG;
    if (customConfig) {
      cfg = customConfig;
    } else {
      const savedCfgStr = localStorage.getItem("hiroisho_firebase_config");
      if (savedCfgStr) {
        try {
          cfg = JSON.parse(savedCfgStr);
        } catch (_) {
          localStorage.removeItem("hiroisho_firebase_config");
          cfg = DEFAULT_FIREBASE_CONFIG;
        }
      }
    }
    fbConfig = cfg;
    const cfgTextarea = document.getElementById("firebaseConfigTextarea");
    if (cfgTextarea) cfgTextarea.value = JSON.stringify(cfg, null, 2);

    const statusBadge = document.getElementById("firebaseConnStatusBadge");
    if (statusBadge) {
      statusBadge.textContent = "กำลังเชื่อมต่อ...";
      statusBadge.className = "font-bold text-amber-400";
    }

    try {
      if (getApps().length > 0) {
        await Promise.all(getApps().map(app => deleteApp(app)));
      }
      fbApp = initializeApp(cfg);
      fbAuth = getAuth(fbApp);
      try {
        fbDb = initializeFirestore(fbApp, {
          experimentalAutoDetectLongPolling: true
        });
      } catch (_) {
        fbDb = getFirestore(fbApp);
      }

      onAuthStateChanged(fbAuth, (user) => {
        if (user) {
          state.user = user;
          if (statusBadge) {
            statusBadge.textContent = `🟢 เชื่อมต่อออนไลน์แล้ว (${cfg.projectId})`;
            statusBadge.className = "font-bold text-emerald-400";
          }
          subscribeGlobalMasterDb();
          flushPendingRoomJoin();
        }
      });

      if (typeof __initial_auth_token !== "undefined" && __initial_auth_token) {
        const cred = await withTimeout(signInWithCustomToken(fbAuth, __initial_auth_token), 8000, "Firebase Auth");
        state.user = cred.user;
      } else {
        const cred = await withTimeout(signInAnonymously(fbAuth), 8000, "Firebase Anonymous Auth");
        state.user = cred.user;
      }

      if (statusBadge) {
        statusBadge.textContent = `🟢 เชื่อมต่อออนไลน์แล้ว (${cfg.projectId})`;
        statusBadge.className = "font-bold text-emerald-400";
      }
      subscribeGlobalMasterDb();
      if (state.pendingRoomJoinCode && !state.roomId) {
        const codeToJoin = state.pendingRoomJoinCode;
        state.pendingRoomJoinCode = null;
        joinRoomByCode(codeToJoin, state.userName);
      }
      return true;
    } catch (err) {
      console.warn("Firebase auth/init fallback:", err);
      if (fbDb) {
        if (statusBadge) {
          statusBadge.textContent = `🟡 เชื่อมต่อฐานข้อมูลแล้ว (${cfg.projectId})`;
          statusBadge.className = "font-bold text-amber-300";
        }
        subscribeGlobalMasterDb();
        if (state.pendingRoomJoinCode && !state.roomId) {
          const codeToJoin = state.pendingRoomJoinCode;
          state.pendingRoomJoinCode = null;
          joinRoomByCode(codeToJoin, state.userName);
        }
        return true;
      }
      if (statusBadge) {
        statusBadge.textContent = `🔴 เชื่อมต่อไม่สำเร็จ (${err.code || err.message || "Offline"})`;
        statusBadge.className = "font-bold text-rose-400";
      }
      return false;
    } finally {
      fbInitPromise = null;
    }
  })();

  return fbInitPromise;
}

async function ensureFirebaseReady() {
  if (!fbDb) {
    await initFirebase();
  }
  if (fbAuth && !fbAuth.currentUser && !state.user) {
    try {
      if (typeof __initial_auth_token !== "undefined" && __initial_auth_token) {
        const cred = await withTimeout(signInWithCustomToken(fbAuth, __initial_auth_token), 7000, "Firebase Auth");
        state.user = cred.user;
      } else {
        const cred = await withTimeout(signInAnonymously(fbAuth), 7000, "Firebase Auth");
        state.user = cred.user;
      }
    } catch (authErr) {
      console.warn("Anonymous auth fallback to clientUid:", authErr);
    }
  } else if (fbAuth?.currentUser && !state.user) {
    state.user = fbAuth.currentUser;
  }
  return Boolean(fbDb);
}

function loadLocalMasterDb() {
  const saved = localStorage.getItem("hiroisho_master_db");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed.catalog)) state.masterDb.catalog = parsed.catalog;
      if (Array.isArray(parsed.wireTypes)) state.masterDb.wireTypes = parsed.wireTypes;
      if (Array.isArray(parsed.wireSizes)) state.masterDb.wireSizes = parsed.wireSizes;
      if (Array.isArray(parsed.conduitTypes)) state.masterDb.conduitTypes = parsed.conduitTypes;
      if (Array.isArray(parsed.rackSpecs)) state.masterDb.rackSpecs = parsed.rackSpecs;
      if (Array.isArray(parsed.rackFittings)) state.masterDb.rackFittings = parsed.rackFittings;
      if (Array.isArray(parsed.renameLog)) state.masterDb.renameLog = parsed.renameLog;
      if (Array.isArray(parsed.deletions)) state.masterDb.deletions = parsed.deletions;
      if (Array.isArray(parsed.adds)) state.masterDb.adds = parsed.adds;
      if (Number.isFinite(parsed.lastSyncedAt)) state.masterDb.lastSyncedAt = parsed.lastSyncedAt;
      if (Number.isFinite(parsed.updatedAt)) state.masterDb.updatedAt = parsed.updatedAt;
    } catch (e) { /* ignore */ }
  }
  ensureDefaultRackSpecs();
  refreshMasterDbUI();
}

// ชนิดรางมาตรฐาน: ﾚｰｽｳｪｲ (RW) ต้องมีเสมอ แม้ฐานข้อมูลเดิมหรือที่รับมาจาก cloud
function ensureDefaultRackSpecs() {
  if (!state.masterDb.rackSpecs.includes("ﾚｰｽｳｪｲ")) state.masterDb.rackSpecs.push("ﾚｰｽｳｪｲ");
}

const MASTER_DB_VALUE_FIELDS = ["wireTypes", "wireSizes", "conduitTypes", "rackSpecs", "rackFittings"];
let masterDbSyncing = false;
let lastPushedSignature = "";
let masterDbSyncTimer = null;
let lastRemoteSeenAt = 0;
let masterDbRetryAt = 0;
let masterDbRetryDelay = 30000;
let masterDbRetryTimer = null;
let masterDbLastError = "";
let lastMasterDbPushOkAt = Number(localStorage.getItem("hiroisho_master_db_push_ok") || 0);
const MASTER_DB_MAX_RETRY_MS = 10 * 60 * 1000;

// หยุดซิงก์ชั่วคราวเมื่อ Firestore บอก quota เต็ม (กัน SDK ยิงซ้ำถี่)
const FIRESTORE_PAUSE_BASE_MS = 15 * 60 * 1000;
const FIRESTORE_PAUSE_MAX_MS = 60 * 60 * 1000;
let firestorePausedUntil = Number(localStorage.getItem("hiroisho_fs_pause_until") || 0);
let firestorePauseTimer = null;
let firestorePauseDelay = FIRESTORE_PAUSE_BASE_MS;
let masterDbPauseReason = "";

function isFirestoreSyncPaused() {
  return Date.now() < firestorePausedUntil;
}

function firestorePauseTimeText() {
  return new Date(firestorePausedUntil).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
}

function pauseFirestoreSync(reason, delayMs) {
  firestorePausedUntil = Date.now() + (delayMs || firestorePauseDelay);
  localStorage.setItem("hiroisho_fs_pause_until", String(firestorePausedUntil));
  if (!delayMs) firestorePauseDelay = Math.min(firestorePauseDelay * 2, FIRESTORE_PAUSE_MAX_MS);
  masterDbPauseReason = reason;
  masterDbLastError = "";
  masterDbRetryAt = 0;
  if (masterDbRetryTimer) { clearTimeout(masterDbRetryTimer); masterDbRetryTimer = null; }
  // ปิด listener ชั่วคราว เพื่อไม่ให้ SDK ยิงขอใหม่ถี่ ๆ
  if (typeof unsubscribeGlobalMasterDb === "function") {
    unsubscribeGlobalMasterDb();
    unsubscribeGlobalMasterDb = null;
    masterDbListenTarget = null;
  }
  renderMasterDbSyncStatus();
  showToast(`หยุดซิงก์ cloud ชั่วคราว (${reason}) จะลองใหม่ ${firestorePauseTimeText()}`, "warn");
  scheduleFirestoreResume();
}

function scheduleFirestoreResume() {
  if (firestorePauseTimer) clearTimeout(firestorePauseTimer);
  // ไม่ต้องยิงทดสอบเขียนก่อน — ให้ push จริงเป็นตัวตัดสิน (ถ้า quota ยังเต็มจะกลับมาพักเอง)
  firestorePauseTimer = setTimeout(() => {
    firestorePauseTimer = null;
    if (Date.now() < firestorePausedUntil) { scheduleFirestoreResume(); return; }
    firestorePausedUntil = 0;
    masterDbPauseReason = "";
    firestorePauseDelay = FIRESTORE_PAUSE_BASE_MS;
    localStorage.removeItem("hiroisho_fs_pause_until");
    subscribeGlobalMasterDb();
    renderMasterDbSyncStatus();
    scheduleMasterDbSync(1);
  }, Math.max(1000, firestorePausedUntil - Date.now()));
}

function masterDbErrorText(e) {
  const code = String(e?.code || "").replace("firestore/", "");
  if (code.includes("resource-exhausted")) return "quota เต็ม";
  // timeout อาจจะหมายความว่า network ค้าง หรือ quota เต็มที่ไม่รับคำขอ — กันผลลัพธ์ซ้ำกับ quota เต็ม
  if (code.includes("timeout")) {
    return null; // ให้ caller ตัดสินใจว่าเป็นกรณีนาฬิกาเพี้ยนหรือค้างจริง ๆ
  }
  if (code.includes("permission-denied")) return "ไม่มีสิทธิ์เขียน";
  if (code.includes("unavailable") || code.includes("network")) return "เชื่อมต่อไม่ได้";
  return code || e?.message || "ไม่ทราบสาเหตุ";
}

// สถานะซิงก์ในหน้าต่างฐานข้อมูล: เวลาสำเร็จล่าสุด และเตือนเมื่อยังไม่ขึ้น cloud
function renderMasterDbSyncStatus() {
  const el = document.getElementById("masterDbSyncStatus");
  if (!el) return;
  const lastSynced = Number(state.masterDb.lastSyncedAt || 0);
  const dirty = Number(state.masterDb.updatedAt || 0) > lastSynced;
  const timeText = lastMasterDbPushOkAt
    ? new Date(lastMasterDbPushOkAt).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" })
    : "";
  let text = "", tone = "text-slate-400";
  if (isFirestoreSyncPaused()) {
    text = `⏸ หยุดซิงก์ชั่วคราว (${masterDbPauseReason || "quota เต็ม"}) — ข้อมูลยังไม่ขึ้น cloud · จะลองใหม่ ${firestorePauseTimeText()}`;
    tone = "text-amber-300";
  } else if (masterDbSyncing) {
    text = "⏳ กำลังซิงก์ฐานข้อมูลกลาง…";
    tone = "text-sky-300";
  } else if (masterDbLastError) {
    text = `⚠ ซิงก์ไม่สำเร็จ (${masterDbLastError}) — ข้อมูลยังไม่ขึ้น cloud` + (timeText ? ` · สำเร็จล่าสุด ${timeText}` : "");
    tone = "text-rose-300";
  } else if (!lastMasterDbPushOkAt) {
    text = "● ยังไม่เคยซิงก์ขึ้น cloud";
    tone = "text-amber-300";
  } else if (dirty) {
    text = "● มีการแก้ไขที่ยังไม่ขึ้น cloud" + (timeText ? ` · ซิงก์ล่าสุด ${timeText}` : "");
    tone = "text-amber-300";
  } else {
    text = `✔ ซิงก์ล่าสุด ${timeText}`;
    tone = "text-emerald-300";
  }
  el.textContent = text;
  el.className = `text-[11px] mt-1 ${tone}`;
}

// รวมการบันทึกหลายครั้งติดกันเป็นรอบเดียว (ลดจำนวน read/write)
function scheduleMasterDbSync(delay = 600) {
  if (masterDbSyncTimer) return;
  masterDbSyncTimer = setTimeout(() => {
    masterDbSyncTimer = null;
    void pushMasterDbToCloud();
  }, delay);
}

// หลังล้มเหลว ให้ลองใหม่เองเมื่อพ้นเวลาถอยรอ (ไม่ต้องรอผู้ใช้แก้ข้อมูลอีก)
function scheduleMasterDbRetry() {
  if (masterDbRetryTimer) return;
  masterDbRetryTimer = setTimeout(() => {
    masterDbRetryTimer = null;
    void pushMasterDbToCloud();
  }, Math.max(0, masterDbRetryAt - Date.now()));
}

// ฟิลด์ที่ซิงก์ (ใช้ร่วมกันทั้ง payload และลายเซ็น)
function masterDbFields(db) {
  return {
    catalog: db.catalog || [],
    wireTypes: db.wireTypes || [],
    wireSizes: db.wireSizes || [],
    conduitTypes: db.conduitTypes || [],
    rackSpecs: db.rackSpecs || [],
    rackFittings: db.rackFittings || [],
    renameLog: db.renameLog || [],
    deletions: db.deletions || [],
    adds: db.adds || []
  };
}

function masterDbPayload() {
  return sanitizeFirestorePayload({ ...masterDbFields(state.masterDb), updatedAt: state.masterDb.updatedAt });
}

function masterDbCoreSignature(db) {
  return JSON.stringify(masterDbFields(db));
}

// ชื่อที่ถูกเปลี่ยนในอดีต → ชื่อล่าสุด (ใช้รวมข้อมูลจากหลายเครื่อง)
function translateDbValue(field, value, log) {
  if (!value || !Array.isArray(log)) return value;
  let out = value;
  for (const entry of log) {
    if (entry && entry.f === field && entry.from === out) out = entry.to;
  }
  return out;
}

function latestMetaAt(list, field, key) {
  let at = 0;
  for (const entry of list || []) {
    if (entry && entry.f === field && entry.k === key) at = Math.max(at, Number(entry.at) || 0);
  }
  return at;
}

// เก็บประวัติเพิ่ม/ลบล่าสุด 2,000 รายการ — พอลบแล้วไม่กลับมาแม้เครื่องอื่นซิงก์ช้า
const MASTER_DB_META_LIMIT = 2000;

// นาฬิกาของแต่ละเครื่องอาจเพี้ยน ถ้าเจอเวลาลบล้ำหน้ากว่าความจริงเกินช่วงนี้
// ให้ถือว่าเทียบลำดับกับการแก้ชื่อไม่ได้ และไม่ให้การลบชนะ
const MASTER_DB_CLOCK_SKEW_MS = 10 * 60 * 1000;

function trimMetaList(list) {
  return list.length > MASTER_DB_META_LIMIT ? list.slice(-MASTER_DB_META_LIMIT) : list;
}

// ลบชนะเพิ่มเฉพาะเมื่อเวลาใหม่กว่าจริง ๆ — เวลาเท่ากันหรือใกล้กันเกินเชื่อถือ → เก็บไว้ (กันข้อมูลหาย)
function isDeleteNewerThanAdd(deletedAt, addedAt) {
  if (!deletedAt) return false;
  if (!addedAt) return true;
  return deletedAt > addedAt;
}

// tombstone ที่เวลาล้ำหน้าเกินความจริง (นาฬิกาเครื่องนั้นเพี้ยน) → ลดเวลาให้เท่ากับรายการที่มันลบ
// เวลาเท่ากันจึงลบไม่ชนะ และทุกเครื่องที่รวมข้อมูลชุดเดียวกันจะตัดสินผลเหมือนกัน
function neutralizeSkewedDeletions(deletions, adds) {
  const limit = Date.now() + MASTER_DB_CLOCK_SKEW_MS;
  return (deletions || []).map(entry => {
    if (!entry || !entry.f) return entry;
    const at = Number(entry.at) || 0;
    if (at <= limit) return entry;
    const addedAt = latestMetaAt(adds, entry.f, entry.k);
    if (!addedAt || addedAt >= at) return entry;
    return { ...entry, at: addedAt };
  });
}

// รวมรายการเพิ่ม/ลบ (ใช้กติกา: รายการที่ลบหลังเพิ่ม → หาย; เพิ่มหลังลบ → กลับมา)
// translate = false สำหรับรายการลบ: ห้ามให้การลบชื่อเก่าไปลบชื่อใหม่ที่เครื่องอื่นเพิ่งแก้
function mergeMetaList(a, b, log, translate = true) {
  const map = new Map();
  for (const entry of [...(a || []), ...(b || [])]) {
    if (!entry || !entry.f) continue;
    const key = (!translate || entry.f === "catalog") ? entry.k : translateDbValue(entry.f, entry.k, log);
    if (!key) continue;
    const pair = `${entry.f}|${key}`;
    const at = Number(entry.at) || 0;
    const prev = map.get(pair);
    if (!prev || at >= prev.at) map.set(pair, { f: entry.f, k: key, at });
  }
  const out = [...map.values()].sort((x, y) => x.at - y.at);
  return trimMetaList(out);
}

function mergeMasterDbValues(field, localArr, remoteArr, deletions, adds, log) {
  const union = new Set(
    [...(localArr || []), ...(remoteArr || [])]
      .map(v => translateDbValue(field, v, log))
      .filter(Boolean)
  );
  const out = [];
  for (const value of union) {
    const deletedAt = latestMetaAt(deletions, field, value);
    const addedAt = latestMetaAt(adds, field, value);
    if (isDeleteNewerThanAdd(deletedAt, addedAt)) continue;
    out.push(value);
  }
  return out;
}

// เวลาล่าสุดที่อุปกรณ์นี้ถูกแก้ชื่อ (การแก้ชื่อจากเครื่องอื่นจึงไม่ถูกลบเก่า ๆ กลบ)
function latestRenameAt(log, id) {
  let at = 0;
  for (const entry of log || []) {
    if (entry && entry.f === "catalog" && entry.id === id) at = Math.max(at, Number(entry.at) || 0);
  }
  return at;
}

function mergeMasterDbCatalog(localArr, remoteArr, deletions, log) {
  const pick = new Map();
  for (const cat of [...(remoteArr || []), ...(localArr || [])]) {
    if (!cat || !cat.id) continue;
    const prev = pick.get(cat.id);
    if (!prev || (Number(cat.updatedAt) || 0) > (Number(prev.updatedAt) || 0)) pick.set(cat.id, cat);
  }
  return [...pick.values()].filter(cat =>
    !isDeleteNewerThanAdd(latestMetaAt(deletions, "catalog", cat.id), latestRenameAt(log, cat.id)));
}

// บันทึกในเครื่องทันที และส่งขึ้น cloud แบบรวมรอบ (ลด read/write)
function saveAndSyncMasterDb() {
  state.masterDb.updatedAt = Date.now();
  localStorage.setItem("hiroisho_master_db", JSON.stringify(state.masterDb));
  refreshMasterDbUI();
  scheduleMasterDbSync();
}

// Firebase บางครั้งค้างรอเองนานมาก → ตัดจบเพื่อให้สถานะแจ้งได้
function withSyncTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "sync/timeout" })), ms);
  });
  promise.catch(() => {});
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// อ่าน cloud ก่อนเขียน เว้นแต่ snapshot ยืนยันแล้วว่า cloud มีเวอร์ชันที่เราเขียนล่าสุด
function shouldReadRemoteBeforePush() {
  const ownVersion = Number(state.masterDb.lastSyncedAt || 0);
  const listenerActive = typeof unsubscribeGlobalMasterDb === "function";
  return !(listenerActive && ownVersion > 0 && lastRemoteSeenAt >= ownVersion);
}

async function pushMasterDbToCloud() {
  if (!fbDb) return;
  if (isFirestoreSyncPaused()) return;
  // หลังล้มเหลว (เช่น quota เต็ม) ให้ถอยรอ ไม่ยิงซ้ำทุกครั้ง
  if (Date.now() < masterDbRetryAt) return;
  // มีการซิงก์ค้างอยู่ → รอรอบนั้นจบก่อน (finally จะสั่งรอบใหม่ถ้าข้อมูลเปลี่ยน)
  if (masterDbSyncing) return;
  masterDbSyncing = true;
  renderMasterDbSyncStatus();
  try {
    const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "global_master_db", "shared");
    // รวมข้อมูล cloud ก่อนเขียน เพื่อไม่ทับงานของเครื่องอื่น
    // (ข้าม read เฉพาะเมื่อ snapshot ยืนยันเวอร์ชันที่เราเขียนไปแล้ว)
    if (shouldReadRemoteBeforePush()) {
      const snap = await withSyncTimeout(getDoc(ref), 15000);
      if (snap.exists()) {
        lastRemoteSeenAt = Number(snap.data().updatedAt || 0);
        mergeMasterDbFromRemote(snap.data(), lastRemoteSeenAt);
      }
    }
    const writeUpdatedAt = Date.now();
    state.masterDb.updatedAt = writeUpdatedAt;
    // จำลายเซ็นของชุดที่ส่งจริง (ถ้ามีข้อมูลใหม่มาระหว่างรอ write จะได้ส่งอีกรอบ)
    const payload = masterDbPayload();
    const payloadSignature = masterDbCoreSignature(state.masterDb);
    await withSyncTimeout(setDoc(ref, payload, { merge: true }), 15000);
    lastPushedSignature = payloadSignature;
    lastMasterDbPushOkAt = Date.now();
    localStorage.setItem("hiroisho_master_db_push_ok", String(lastMasterDbPushOkAt));
    masterDbLastError = "";
    masterDbRetryAt = 0;
    masterDbRetryDelay = 30000;
    firestorePauseDelay = FIRESTORE_PAUSE_BASE_MS;
    if (masterDbRetryTimer) { clearTimeout(masterDbRetryTimer); masterDbRetryTimer = null; }
    state.masterDb.lastSyncedAt = writeUpdatedAt;
    localStorage.setItem("hiroisho_master_db", JSON.stringify(state.masterDb));
    const changedItems = applyRenameLogToItems(state.project?.items || [], state.masterDb.renameLog || []);
    if (changedItems.length) {
      renderOverlay();
      renderPageItemsSidebar();
      updateSelectedItemInspector();
      syncChangedRoomItems(changedItems);
    }
    void applyRenameLogToSavedProjects();
      } catch (e) {
    const code = String(e?.code || "");
    if (code.includes("resource-exhausted")) {
      pauseFirestoreSync("quota เต็ม");
      masterDbLastError = "quota เต็ม";
      return;
    }
    // SDK ค้างจนหมดเวลา: พักสั้น ๆ แล้วลองเขียนจริงอีกครั้ง
    if (code.includes("timeout")) {
      pauseFirestoreSync("cloud ไม่ตอบ", 5 * 60 * 1000);
      masterDbLastError = "cloud ไม่ตอบ (timeout)";
      return;
    }
    masterDbLastError = masterDbErrorText(e);
    renderMasterDbSyncStatus();
    masterDbRetryAt = Date.now() + masterDbRetryDelay;
    masterDbRetryDelay = Math.min(masterDbRetryDelay * 2, MASTER_DB_MAX_RETRY_MS);
    // ยังมีข้อมูลในเครื่องที่ยังไม่ขึ้น cloud → ลองใหม่เองหลังพ้นช่วงถอยรอ
    scheduleMasterDbRetry();
    console.warn(`Cloud master DB sync skipped (retry in ${Math.round(masterDbRetryDelay / 1000)}s):`, e?.code || e);

    masterDbSyncing = false;
    renderMasterDbSyncStatus();
    // มีการแก้ไขระหว่างซิงก์ → ส่งอีกรอบ แต่ไม่วนถ้าไม่เปลี่ยน
    // (ตอนพักหรือล้มเหลว ปล่อยให้ตัวตั้งเวลา retry เป็นคนลองใหม่ ไม่ต้องตั้ง timer ซ้อน)
    if (!isFirestoreSyncPaused() && !masterDbLastError &&
        masterDbCoreSignature(state.masterDb) !== lastPushedSignature) {
      scheduleMasterDbSync(200);
    }
  }
}

let unsubscribeGlobalMasterDb = null;
let masterDbListenTarget = null;

async function flushPendingRoomJoin() {
  if (state.pendingRoomJoinCode && !state.roomId) {
    const codeToJoin = state.pendingRoomJoinCode;
    state.pendingRoomJoinCode = null;
    await joinRoomByCode(codeToJoin, state.userName);
  }
}

function subscribeGlobalMasterDb() {
  if (!fbDb) return;
  // กันสมัคร listener ซ้ำ (ทำให้อ่านข้อมูลเพิ่มโดยไม่จำเป็น)
  if (typeof unsubscribeGlobalMasterDb === "function" && masterDbListenTarget === fbDb) return;
  if (typeof unsubscribeGlobalMasterDb === "function") {
    unsubscribeGlobalMasterDb();
    unsubscribeGlobalMasterDb = null;
  }
  masterDbListenTarget = fbDb;
  const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "global_master_db", "shared");
  let firstSnapshot = true;
  unsubscribeGlobalMasterDb = onSnapshot(ref, (snap) => {
    // ยังไม่มีเอกสารบน cloud แต่ในเครื่องมีการแก้ไข → สร้างให้
    if (!snap.exists()) {
      if (!masterDbSyncing && masterDbCoreSignature(state.masterDb) !== lastPushedSignature) scheduleMasterDbSync();
      return;
    }
    const data = snap.data();
    const remoteUpdatedAt = Number(data.updatedAt || 0);
    lastRemoteSeenAt = remoteUpdatedAt;
    const seenAt = Number(state.masterDb.lastSyncedAt || 0);
    const localUpdatedAt = Number(state.masterDb.updatedAt || 0);
    const isFirst = firstSnapshot;
    firstSnapshot = false;

    // cloud มีเวอร์ชันที่ยังไม่เคยรวม → รวมเข้าด้วยกัน (ไม่ทับทั้งชุด)
    if (remoteUpdatedAt > seenAt || (isFirst && remoteUpdatedAt === 0 && localUpdatedAt === 0)) {
      mergeMasterDbFromRemote(data, remoteUpdatedAt);
    }
    // เครื่องเรามีสิ่งที่ cloud ยังไม่มี → ส่งชุดที่รวมแล้วขึ้นไป (หน่วงรวมรอบ)
    if (!masterDbSyncing && masterDbCoreSignature(state.masterDb) !== masterDbCoreSignature(data)) {
      scheduleMasterDbSync();
    }
  }, (err) => {
    if (String(err?.code || "").includes("resource-exhausted")) {
      pauseFirestoreSync("quota เต็ม");
      return;
    }
    console.warn("Global master DB offline/retry:", err?.code || err);
  });
}

// รวมฐานข้อมูลสองชุด (ไม่แตะเวลา/สถานะซิงก์)
function combineMasterDb(local, remote) {
  const log = mergeRenameLogs(remote?.renameLog, local.renameLog);
  const adds = mergeMetaList(remote?.adds, local.adds, log);
  // รายการลบไม่แปลงตาม rename log และ Tombstone ที่เวลาล้ำหน้า (นาฬิกาเพี้ยน) ถูกปรับเวลาให้อ่อนลง
  const deletions = neutralizeSkewedDeletions(mergeMetaList(remote?.deletions, local.deletions, log, false), adds);
  const catalog = mergeMasterDbCatalog(local.catalog, remote?.catalog, deletions, log).map(cat => {
    let out = cat;
    for (const entry of log) {
      if (entry?.f === "catalog" && entry.id === cat.id && entry.value) out = { ...out, ...entry.value };
    }
    return out;
  });
  const next = { ...local, catalog, renameLog: log, deletions, adds };
  for (const field of MASTER_DB_VALUE_FIELDS) {
    next[field] = mergeMasterDbValues(field, local[field], remote?.[field], deletions, adds, log);
  }
  return next;
}

// รวมฐานข้อมูลจาก cloud เข้ากับของเครื่อง (เพิ่ม/แก้ชื่อ/ลบ ตามรายการ ไม่ทับทั้งชุด)
function mergeMasterDbFromRemote(data, remoteUpdatedAt = 0) {
  const local = state.masterDb;
  const next = combineMasterDb(local, data);
  next.updatedAt = Math.max(Number(local.updatedAt || 0), Number(remoteUpdatedAt || 0));
  next.lastSyncedAt = Number(remoteUpdatedAt || 0);
  state.masterDb = next;
  ensureDefaultRackSpecs();
  const log = next.renameLog;
  // รายการที่กำลังแก้อยู่ในฟอร์มอาจถูกลบ/เปลี่ยนชื่อจากเครื่องอื่นแล้ว
  if (editingCatalogId && !state.masterDb.catalog.some(c => c.id === editingCatalogId)) editingCatalogId = null;
  localStorage.setItem("hiroisho_master_db", JSON.stringify(state.masterDb));
  refreshMasterDbUI();
  const changedItems = applyRenameLogToItems(state.project?.items || [], log);
  if (changedItems.length) {
    renderOverlay();
    renderPageItemsSidebar();
    updateSelectedItemInspector();
    // ส่งชื่อใหม่ให้ห้องแชร์ เพื่อไม่ให้เครื่องอื่นดึงชื่อเดิมกลับมา
    syncChangedRoomItems(changedItems);
  }
  void applyRenameLogToSavedProjects();
  return state.masterDb;
}

// รวมฐานข้อมูลที่ฝังมากับไฟล์โปรเจกต์ (อาจเก่า) เข้ากับฐานข้อมูลกลางของเครื่อง
function mergeProjectMasterDb(projDb) {
  if (!projDb) return;
  state.masterDb = combineMasterDb(state.masterDb, projDb);
  ensureDefaultRackSpecs();
  refreshMasterDbUI();
}

// บันทึกการเพิ่ม/ลบ (ล้างฝั่งตรงข้ามของค่าเดิมก่อนเสมอ)
function setMasterDbMeta(field, key, kind) {
  if (!key) return;
  const db = state.masterDb;
  const listName = kind === "add" ? "adds" : "deletions";
  const otherName = kind === "add" ? "deletions" : "adds";
  const drop = e => !(e.f === field && e.k === key);
  db[otherName] = (Array.isArray(db[otherName]) ? db[otherName] : []).filter(drop);
  db[listName] = (Array.isArray(db[listName]) ? db[listName] : []).filter(drop);
  db[listName].push({ f: field, k: key, at: Date.now() });
  db[listName] = trimMetaList(db[listName]);
}

function recordMasterDbAdd(field, value) { setMasterDbMeta(field, value, "add"); }
function recordMasterDbDelete(field, key) { setMasterDbMeta(field, key, "del"); }

// ==================== ประวัติการเปลี่ยนชื่อฐานข้อมูลกลาง ====================
// เก็บ old → new ไว้ในฐานข้อมูลกลาง (ซิงก์ขึ้น cloud) แล้วใช้แก้โปรเจกต์ที่บันทึกไว้ทั้งหมด
function recordMasterDbRename(entry) {
  if (!Array.isArray(state.masterDb.renameLog)) state.masterDb.renameLog = [];
  state.masterDb.renameLog.push({ ...entry, at: Date.now() });
  if (state.masterDb.renameLog.length > 300) state.masterDb.renameLog.shift();
  // ชื่อใหม่ถือเป็นรายการที่เพิ่งเพิ่ม — กันการลบเก่ามาลบชื่อใหม่ทิ้ง
  if (entry.f !== "catalog" && entry.to) recordMasterDbAdd(entry.f, entry.to);
}

// รวมประวัติเปลี่ยนชื่อจากหลายแหล่ง (ขจัดซ้ำ คงลำดับเวลา)
function mergeRenameLogs(...logs) {
  const map = new Map();
  for (const log of logs) {
    if (!Array.isArray(log)) continue;
    for (const entry of log) {
      if (!entry) continue;
      const key = `${entry.f}|${entry.id || ""}|${entry.from || ""}|${entry.to || ""}`;
      const prev = map.get(key);
      if (!prev || (entry.at || 0) >= (prev.at || 0)) map.set(key, entry);
    }
  }
  const merged = [...map.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
  return merged.length > 300 ? merged.slice(-300) : merged;
}

// จบขั้นตอนเปลี่ยนชื่อ: เก็บประวัติ → บันทึก → แจ้งเครื่องอื่นในห้อง → แก้โปรเจกต์ที่บันทึกไว้
function finishMasterDbRename(entry, changedItems = []) {
  recordMasterDbRename(entry);
  saveAndSyncMasterDb();
  triggerAutoSave();
  syncChangedRoomItems(changedItems);
  renderOverlay();
  renderPageItemsSidebar();
  void applyRenameLogToSavedProjects();
}

// แก้รายการในโปรเจกต์ตามประวัติการเปลี่ยนชื่อ (เรียกซ้ำได้ ไม่ทับข้อมูลอื่น)
function applyRenameLogToItems(items, log) {
  const changed = [];
  if (!Array.isArray(items) || !Array.isArray(log)) return changed;

  const swapField = (it, pair, from, to) => {
    let touched = false;
    const swap = obj => {
      if (!obj || obj[pair] !== from) return false;
      obj[pair] = to;
      return true;
    };
    touched = swap(it);
    if (Array.isArray(it.extraWires)) it.extraWires.forEach(ew => { touched = swap(ew) || touched; });
    return touched;
  };

  for (const entry of log) {
    if (!entry) continue;
    if (entry.f === "catalog") {
      if (!entry.id || !entry.value) continue;
      for (const it of items) {
        if (it.kind !== "count" || it.equipment?.id !== entry.id) continue;
        const same = Object.keys(entry.value).every(k => (it.equipment[k] || "") === (entry.value[k] || ""));
        if (same) continue;
        it.equipment = { ...it.equipment, ...entry.value };
        changed.push(it);
      }
      continue;
    }
    const pair = { wireTypes: "wireType", wireSizes: "wireSize", conduitTypes: "conduitType" }[entry.f];
    for (const it of items) {
      let touched = false;
      if (pair) {
        if (it.kind !== "wire") continue;
        touched = swapField(it, pair, entry.from, entry.to);
      } else if (entry.f === "rackSpecs" && it.kind === "rack" && it.rackSpec === entry.from) {
        it.rackSpec = entry.to;
        touched = true;
      } else if (entry.f === "rackFittings" && it.kind === "rack" && it.fittingName === entry.from) {
        it.fittingName = entry.to;
        touched = true;
      }
      if (touched) changed.push(it);
    }
  }
  return [...new Set(changed)];
}

let renameMigrationRunning = false;
let renameMigrationPending = false;
async function applyRenameLogToSavedProjects() {
  const log = state.masterDb.renameLog;
  if (!Array.isArray(log) || log.length === 0) return;
  // มีงานค้างอยู่ → ทำงานรอบนี้ให้จบก่อน แล้วคั่นด้วยอีกรอบ
  if (renameMigrationRunning) {
    renameMigrationPending = true;
    return;
  }
  renameMigrationRunning = true;
  try {
    const projects = await getSavedProjectsList();
    let patched = 0;
    for (const proj of projects) {
      if (!Array.isArray(proj?.items)) continue;
      if (!applyRenameLogToItems(proj.items, log).length) continue;
      await putProjectToIDB(proj);
      patched++;
    }
    if (patched) {
      await renderSavedProjectsTable();
      showToast(`อัปเดตชื่อในโปรเจกต์ที่บันทึกไว้ ${patched} โปรเจกต์แล้ว`, "info");
    }
  } catch (e) {
    console.warn("Rename log migration skipped:", e);
  } finally {
    renameMigrationRunning = false;
    if (renameMigrationPending) {
      renameMigrationPending = false;
      void applyRenameLogToSavedProjects();
    }
  }
}

function syncAiEquipmentSelect() {
  const mainSel = document.getElementById("selectCountEquipment");
  const aiSel = document.getElementById("selectAiTargetEquipment");
  if (!mainSel || !aiSel) return;
  const prevVal = aiSel.value;
  aiSel.innerHTML = mainSel.innerHTML;
  if (prevVal && [...aiSel.options].some(o => o.value === prevVal)) {
    aiSel.value = prevVal;
  } else if (mainSel.value) {
    aiSel.value = mainSel.value;
  }
}

function refreshMasterDbUI() {
  const catFilterEl = document.getElementById("selectCatalogCategoryFilter");
  const currentCat = catFilterEl.value;
  const categories = [...new Set(state.masterDb.catalog.map(c => c.category).filter(Boolean))];
  catFilterEl.innerHTML = `<option value="">ทั้งหมด (All)</option>` +
    categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  catFilterEl.value = categories.includes(currentCat) ? currentCat : "";

  const equipSel = document.getElementById("selectCountEquipment");
  const prevEquipId = equipSel.value;
  const filtered = state.masterDb.catalog.filter(c => !catFilterEl.value || c.category === catFilterEl.value);
  equipSel.innerHTML = filtered.map(c => {
    const label = [c.name, c.spec1, c.spec2, c.spec3].filter(Boolean).join(" / ");
    return `<option value="${c.id}">${escapeHtml(label)}</option>`;
  }).join("");
  if (filtered.some(c => c.id === prevEquipId)) equipSel.value = prevEquipId;
  syncAiEquipmentSelect();

  renderMasterDbSyncStatus();

  const tbody = document.getElementById("masterCatalogTableBody");
  tbody.innerHTML = state.masterDb.catalog.map(c => `
    <tr class="hover:bg-slate-800/50 ${editingCatalogId === c.id ? "bg-amber-500/15" : ""}">
      <td class="py-1.5 px-2 text-slate-300">${escapeHtml(c.category)}</td>
      <td class="py-1.5 px-2 font-bold text-white">${escapeHtml(c.name)}</td>
      <td class="py-1.5 px-2 text-slate-300">${escapeHtml(c.spec1)}</td>
      <td class="py-1.5 px-2 text-slate-300">${escapeHtml(c.spec2)}</td>
      <td class="py-1.5 px-2 text-slate-300">${escapeHtml(c.spec3)}</td>
      <td class="py-1.5 px-2 text-right whitespace-nowrap space-x-1">
        <button data-editcat="${c.id}" class="text-amber-400 hover:text-amber-300 px-1.5" title="แก้ไขรายการนี้">✏️</button>
        <button data-delcat="${c.id}" class="text-rose-400 hover:text-rose-300 px-1.5" title="ลบรายการนี้">🗑️</button>
      </td>
    </tr>
  `).join("");

  const bindSelectAndList = (arr, selId, listId, fieldName, allowEmpty = false) => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = (allowEmpty ? `<option value="">-- ไม่มีข้อต่อ --</option>` : "") +
      arr.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
    if (arr.includes(prev)) sel.value = prev;

    const list = document.getElementById(listId);
    if (!list) return;
    list.innerHTML = arr.map(v => `
      <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border border-slate-800">
        <span class="truncate">${escapeHtml(v)}</span>
        <div class="flex items-center gap-1 shrink-0 ml-1">
          <button data-editrackdb="${fieldName}" data-val="${escapeHtml(v)}" class="text-amber-400 hover:text-amber-300" title="แก้ไขรายการนี้">✏️</button>
          <button data-delwiredb="${fieldName}" data-val="${escapeHtml(v)}" class="text-rose-400 hover:text-rose-300" title="ลบรายการนี้">✕</button>
        </div>
      </div>
    `).join("");
  };
  bindSelectAndList(state.masterDb.wireTypes, "selectWireType", "listWireTypesDb", "wireTypes");
  bindSelectAndList(state.masterDb.wireSizes, "selectWireSize", "listWireSizesDb", "wireSizes");
  bindSelectAndList(state.masterDb.conduitTypes, "selectConduitType", "listConduitTypesDb", "conduitTypes");
  bindSelectAndList(state.masterDb.rackSpecs, "selectRackSpec", "listRackSpecsDb", "rackSpecs");
  bindSelectAndList(state.masterDb.rackFittings, "selectRackFitting", "listRackFittingsDb", "rackFittings", true);
}

// ==================== 4. PROJECT & MULTI-SYSTEM MANAGEMENT ====================
const IDB_NAME = "HiroishoProjectsDB";
const IDB_STORE = "projects";

function openProjectsIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getSavedProjectsList() {
  let idbProjects = [];
  try {
    const db = await openProjectsIDB();
    idbProjects = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    console.warn("IndexedDB read fallback:", e);
  }

  try {
    const legacy = JSON.parse(localStorage.getItem("hiroisho_saved_projects") || "[]");
    if (Array.isArray(legacy) && legacy.length > 0) {
      const existingIds = new Set(idbProjects.map(p => p.id));
      for (const lp of legacy) {
        if (!existingIds.has(lp.id)) {
          idbProjects.push(lp);
          await putProjectToIDB(lp);
        }
      }
      localStorage.removeItem("hiroisho_saved_projects");
    }
  } catch (e) { /* ignore */ }

  return idbProjects.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function putProjectToIDB(projObj) {
  const db = await openProjectsIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(projObj);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteProjectFromIDB(projId) {
  const db = await openProjectsIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).delete(projId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function saveProjectToLocalHistory() {
  state.project.updatedAt = Date.now();
  markDriveAutoSaveDirty();
  const serializableProject = {
    ...state.project,
    pdfs: state.project.pdfs.map(p => ({
      id: p.id,
      name: p.name,
      revision: p.revision || 1,
      base64: p.base64,
      numPages: p.numPages,
      scales: p.scales || { 1: 100 },
      pageFloors: p.pageFloors || {}
    }))
  };
  try {
    await putProjectToIDB(serializableProject);
  } catch (e) {
    console.error("Failed to save project to IndexedDB:", e);
    showToast("เกิดข้อผิดพลาดในการบันทึกโปรเจกต์ลงเครื่อง", "error");
  }
  await renderSavedProjectsTable();
}

function cloneItemsSnapshot(items) {
  return JSON.parse(JSON.stringify(items || []));
}

function updateUndoRedoButtonsUI() {
  const btnUndo = document.getElementById("btnUndo");
  const btnRedo = document.getElementById("btnRedo");
  if (btnUndo) {
    btnUndo.disabled = state.undoStack.length === 0;
    btnUndo.title = state.undoStack.length > 0
      ? `ย้อนกลับ (${state.undoStack.length} ขั้นตอน) [Ctrl+Z]`
      : "ย้อนกลับ (Ctrl+Z)";
  }
  if (btnRedo) {
    btnRedo.disabled = state.redoStack.length === 0;
    btnRedo.title = state.redoStack.length > 0
      ? `ทำซ้ำ (${state.redoStack.length} ขั้นตอน) [Ctrl+Y]`
      : "ทำซ้ำ (Ctrl+Y)";
  }
}

function clearHistoryStacks() {
  state.undoStack = [];
  state.redoStack = [];
  updateUndoRedoButtonsUI();
}

function pushUndoSnapshot(label = "") {
  if (state.isApplyingHistory) return;
  const snapshot = {
    label,
    items: cloneItemsSnapshot(state.project.items),
    activePage: state.project.activePage,
    activePdfId: state.project.activePdfId,
    activeSystem: state.project.activeSystem
  };
  // Avoid pushing duplicate identical consecutive snapshots
  if (state.undoStack.length > 0) {
    const prev = state.undoStack[state.undoStack.length - 1];
    if (JSON.stringify(prev.items) === JSON.stringify(snapshot.items)) return;
  }
  state.undoStack.push(snapshot);
  if (state.undoStack.length > state.maxHistorySteps) {
    state.undoStack.shift();
  }
  state.redoStack = [];
  updateUndoRedoButtonsUI();
}

async function applyHistorySnapshot(snapshot) {
  if (!snapshot) return;
  state.isApplyingHistory = true;
  try {
    const prevIds = new Set(state.project.items.map(it => it.id));
    const nextItems = cloneItemsSnapshot(snapshot.items);
    const nextIds = new Set(nextItems.map(it => it.id));

    state.project.items = nextItems;
    if (state.selectedItemId && !nextIds.has(state.selectedItemId)) {
      state.selectedItemId = null;
    }
    for (const id of [...state.checkedItemIds]) {
      if (!nextIds.has(id)) state.checkedItemIds.delete(id);
    }

    updateSelectedItemInspector();
    renderOverlay();
    renderPageItemsSidebar();
    saveProjectToLocalHistory();

    // Sync diff to Firebase room if connected
    if (state.roomId && fbDb) {
      const deletedIds = [...prevIds].filter(id => !nextIds.has(id));
      if (deletedIds.length > 0) {
        deleteItemsFromRoom(deletedIds);
      }
      for (const it of nextItems) {
        if (canModifyItem(it)) {
          syncSingleItemToRoom(it);
        }
      }
    }
  } finally {
    state.isApplyingHistory = false;
    updateUndoRedoButtonsUI();
  }
}

async function performUndo() {
  if (state.undoStack.length === 0) {
    showToast("ไม่มีรายการให้ย้อนกลับ (Undo)", "info");
    return;
  }
  const currentSnapshot = {
    label: "redo",
    items: cloneItemsSnapshot(state.project.items),
    activePage: state.project.activePage,
    activePdfId: state.project.activePdfId,
    activeSystem: state.project.activeSystem
  };
  const targetSnapshot = state.undoStack.pop();
  state.redoStack.push(currentSnapshot);
  await applyHistorySnapshot(targetSnapshot);
  showToast(`↩ ย้อนกลับ (Undo)${targetSnapshot.label ? `: ${targetSnapshot.label}` : ""}`, "info");
}

async function performRedo() {
  if (state.redoStack.length === 0) {
    showToast("ไม่มีรายการให้ทำซ้ำ (Redo)", "info");
    return;
  }
  const currentSnapshot = {
    label: "undo",
    items: cloneItemsSnapshot(state.project.items),
    activePage: state.project.activePage,
    activePdfId: state.project.activePdfId,
    activeSystem: state.project.activeSystem
  };
  const targetSnapshot = state.redoStack.pop();
  state.undoStack.push(currentSnapshot);
  await applyHistorySnapshot(targetSnapshot);
  showToast(`↪ ทำซ้ำ (Redo)${targetSnapshot.label ? `: ${targetSnapshot.label}` : ""}`, "info");
}

function triggerAutoSave(changedItem = null, deletedItemIds = []) {
  saveProjectToLocalHistory();
  if (state.roomId && fbDb) {
    if (changedItem) {
      syncSingleItemToRoom(changedItem);
    } else if (deletedItemIds.length > 0) {
      deleteItemsFromRoom(deletedItemIds);
    } else {
      syncRoomMetadata();
    }
  }
}

async function renderSavedProjectsTable() {
  const list = await getSavedProjectsList();
  const tbody = document.getElementById("savedProjectsTableBody");
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-500">ยังไม่มีโครงการที่บันทึกไว้</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(p => {
    const dt = new Date(p.updatedAt || Date.now()).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });
    const sysBadges = (p.systems || []).map(s => `<span class="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 text-[10px]">${escapeHtml(s)}</span>`).join(" ");
    return `
      <tr class="hover:bg-slate-800/40">
        <td class="py-2.5 px-3 font-bold text-white">${escapeHtml(p.name)}</td>
        <td class="py-2.5 px-3 text-center">${p.password ? "🔒" : "—"}</td>
        <td class="py-2.5 px-3"><div class="flex flex-wrap gap-1">${sysBadges}</div></td>
        <td class="py-2.5 px-3 text-center font-mono text-amber-400">${(p.pdfs || []).length}</td>
        <td class="py-2.5 px-3 text-slate-400">${dt}</td>
        <td class="py-2.5 px-3 text-right space-x-1">
          <button data-openproj="${p.id}" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold">เปิด</button>
          <button data-delproj="${p.id}" class="px-2 py-1 rounded bg-rose-600/80 hover:bg-rose-600 text-white">ลบ</button>
        </td>
      </tr>
    `;
  }).join("");
}

async function loadProjectIntoWorkspace(projData) {
  await prepareDriveAutoSaveForProjectSwitch();
  resetRoutingState();
  clearHistoryStacks();
  state.aiLastZoneBox = null;
  state.aiLastZoneMode = null;
  updateAiRepeatZoneButtonUI();
  state.selectedItemId = null;
  state.checkedItemIds.clear();

  state.project = {
    id: projData.id || `proj_${Date.now()}`,
    driveFileId: projData.driveFileId || null,
    name: projData.name || "โครงการ",
    password: projData.password || "",
    systems: Array.isArray(projData.systems) && projData.systems.length ? projData.systems : ["強電"],
    activeSystem: projData.activeSystem || (projData.systems?.[0] || "強電"),
    areas: projData.areas || { buildings: [], floors: [], zones: [] },
    activeArea: projData.activeArea || { building: "", floor: "", zone: "" },
    pdfs: [],
    activePdfId: projData.activePdfId || null,
    activePage: projData.activePage || 1,
    items: Array.isArray(projData.items) ? projData.items.map(normalizeWireItem) : [],
    updatedAt: Date.now()
  };

  // โปรเจกต์ที่บันทึกไว้ก่อนเปลี่ยนชื่อ → ใช้ชื่อล่าสุดจากประวัติฐานข้อมูลกลาง
  applyRenameLogToItems(state.project.items, state.masterDb.renameLog || []);

  for (const p of (projData.pdfs || [])) {
    let pdfDocObj = null;
    if (p.base64) {
      try {
        pdfDocObj = await pdfjsLib.getDocument(pdfDocParams(base64ToUint8Array(p.base64))).promise;
      } catch (pdfErr) {
        console.warn("Failed to parse stored PDF:", p.name, pdfErr);
      }
    }
    state.project.pdfs.push({
      ...p,
      scales: p.scales || { 1: 100 },
      pdfDocObj
    });
  }
  if (!state.project.activePdfId && state.project.pdfs[0]) {
    state.project.activePdfId = state.project.pdfs[0].id;
  }

  refreshProjectUI();
  await renderCurrentPdfPage();
  document.getElementById("modalProjects").classList.add("hidden");
  updateCadCrosshairMode();
}

function refreshProjectUI() {
  document.getElementById("headerProjectName").textContent = state.project.name;

  const sysSel = document.getElementById("selectActiveSystem");
  sysSel.innerHTML = state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
  if (!state.project.systems.includes(state.project.activeSystem)) {
    state.project.activeSystem = state.project.systems[0] || "強電";
  }
  sysSel.value = state.project.activeSystem;

  const pdfSel = document.getElementById("selectActivePdf");
  if (state.project.pdfs.length === 0) {
    pdfSel.innerHTML = `<option value="">-- ยังไม่มีไฟล์ PDF --</option>`;
  } else {
    pdfSel.innerHTML = state.project.pdfs.map(p => {
      const revTag = (p.revision || 1) > 1 ? ` [Rev.${p.revision}]` : "";
      return `<option value="${p.id}">${escapeHtml(p.name)}${revTag}</option>`;
    }).join("");
    pdfSel.value = state.project.activePdfId || state.project.pdfs[0].id;
  }

  const syncAreaSelect = (arr, selId, emptyLabel, currentVal) => {
    const sel = document.getElementById(selId);
    sel.innerHTML = `<option value="">${emptyLabel}</option>` +
      arr.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
    sel.value = arr.includes(currentVal) ? currentVal : "";
  };
  syncAreaSelect(state.project.areas.buildings, "selectSiteBuilding", "棟 (ว่าง)", state.project.activeArea.building);
  syncAreaSelect(state.project.areas.floors, "selectSiteFloor", "階 (ว่าง)", state.project.activeArea.floor);
  syncAreaSelect(state.project.areas.zones, "selectSiteZone", "区分け (ว่าง)", state.project.activeArea.zone);

  updateSelectedItemInspector();
  renderPageItemsSidebar();
  updateCadCrosshairMode();
}

// ==================== 5. PDF RENDERING & PER-PAGE SCALE MEMORY ====================
function getActivePdf() {
  return state.project.pdfs.find(p => p.id === state.project.activePdfId) || null;
}

function getCurrentPageScale() {
  const pdf = getActivePdf();
  if (!pdf) return 100;
  if (!pdf.scales) pdf.scales = {};
  return pdf.scales[state.project.activePage] || 100;
}

function setCurrentPageScale(scaleDenom) {
  const pdf = getActivePdf();
  if (!pdf) return;
  if (!pdf.scales) pdf.scales = {};
  pdf.scales[state.project.activePage] = scaleDenom;
  syncScaleDropdownUI(scaleDenom);
  renderOverlay();
  triggerAutoSave();
  if (state.roomId && state.isHost) {
    uploadPdfChunksToRoom(state.roomId, pdf);
  }
}

function syncScaleDropdownUI(scaleDenom) {
  const sel = document.getElementById("selectPageScale");
  const std = ["50", "100", "150", "200", "250", "300"];
  const strVal = String(Math.round(scaleDenom));
  if (std.includes(strVal)) {
    sel.value = strVal;
  } else {
    let opt = [...sel.options].find(o => o.value === String(scaleDenom));
    if (!opt) {
      opt = document.createElement("option");
      opt.value = String(scaleDenom);
      sel.insertBefore(opt, sel.querySelector('option[value="custom"]'));
    }
    opt.textContent = `1:${Number(scaleDenom).toFixed(1).replace(/\.0$/, "")}`;
    sel.value = String(scaleDenom);
  }
}

// ---- PDF page ↔ floor memory (จำว่าหน้าไหนคือชั้นไหน) ----
// เดาชั้นจากชื่อแบบ เช่น "2階平面図" / "ﾋﾟｯﾄ階平面図" (ใช้เป็นข้อเสนอเท่านั้น ไม่เปลี่ยนชั้นเอง)
function suggestFloorLabel(rawText) {
  const text = String(rawText || "").replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const title = text.match(/(ﾋﾟｯﾄ|ピット|屋上|RF|PH|地下\d{1,2}階|B\d{1,2}F|\d{1,2}F|\d{1,2}階)\s*階?\s*(?:平面図|配置図)/);
  if (!title) return "";
  const token = title[1];
  if (/ﾋﾟｯﾄ|ピット/.test(token)) return "ﾋﾟｯﾄ";
  if (/屋上|RF/.test(token)) return "RF";
  if (/PH/.test(token)) return "PH";
  const basement = token.match(/地下(\d{1,2})階|B(\d{1,2})F/);
  if (basement) return `B${Number(basement[1] || basement[2])}F`;
  return `${Number(token.match(/(\d{1,2})/)[0])}F`;
}

async function suggestFloorFromPage(pdf, pageNum) {
  if (!pdf?.pdfDocObj) return "";
  if (!pdf.pageTextCache) pdf.pageTextCache = {};
  if (pdf.pageTextCache[pageNum] === undefined) {
    try {
      const page = await pdf.pdfDocObj.getPage(pageNum);
      const content = await page.getTextContent();
      pdf.pageTextCache[pageNum] = content.items.map(item => item.str || "").join(" ");
    } catch (e) {
      return "";
    }
  }
  return suggestFloorLabel(pdf.pageTextCache[pageNum]);
}

function setActiveFloor(floorLabel) {
  const floor = String(floorLabel || "").trim();
  const sel = document.getElementById("selectSiteFloor");
  if (floor && !state.project.areas.floors.includes(floor)) {
    state.project.areas.floors.push(floor);
    if (sel) {
      const opt = document.createElement("option");
      opt.value = floor;
      opt.textContent = floor;
      sel.appendChild(opt);
    }
  }
  state.project.activeArea.floor = floor;
  if (sel) sel.value = floor;
}

function rememberFloorForCurrentPage(floorLabel) {
  const pdf = getActivePdf();
  if (!pdf) return;
  if (!pdf.pageFloors) pdf.pageFloors = {};
  const page = state.project.activePage;
  const floor = String(floorLabel || "").trim();
  if ((pdf.pageFloors[page] || "") === floor) return;
  if (floor) pdf.pageFloors[page] = floor;
  else delete pdf.pageFloors[page];
  triggerAutoSave();
}

function updatePageFloorHint({ suggested = "" } = {}) {
  const textEl = document.getElementById("pageFloorHintText");
  const useBtn = document.getElementById("btnUseSuggestedFloor");
  const forgetBtn = document.getElementById("btnForgetPageFloor");
  if (!textEl) return;

  const pdf = getActivePdf();
  const floor = state.project.activeArea.floor;
  const remembered = pdf?.pageFloors?.[state.project.activePage] || "";

  const showUse = !!suggested && suggested !== floor;
  if (useBtn) {
    useBtn.dataset.floor = showUse ? suggested : "";
    useBtn.textContent = `ใช้ ${suggested}`;
    useBtn.classList.toggle("hidden", !showUse);
  }
  forgetBtn?.classList.toggle("hidden", !remembered);

  if (!pdf) {
    textEl.textContent = "ชั้นของหน้านี้: -";
    textEl.className = "text-[10px] leading-snug text-slate-400";
  } else if (!floor) {
    textEl.textContent = "หน้านี้ยังไม่จำชั้น — เลือกชั้นก่อนนับ/เดินสาย";
    textEl.className = "text-[10px] leading-snug text-amber-400";
  } else if (remembered) {
    textEl.textContent = `ชั้นของหน้านี้: ${floor} · จำไว้แล้ว`;
    textEl.className = "text-[10px] leading-snug text-emerald-300";
  } else {
    textEl.textContent = `ชั้นของหน้านี้: ${floor} · ยังไม่จำ (เลือกชั้นเพื่อจำ)`;
    textEl.className = "text-[10px] leading-snug text-amber-400";
  }
}

// ---- เตือนก่อนบันทึกเมื่อชั้นของหน้านี้ไม่ตรง/ยังไม่กำหนด ----
const floorWarningAck = new Set();
let pendingFloorSaveAction = null;

function getFloorSaveWarning() {
  const pdf = getActivePdf();
  if (!pdf) return null;
  const page = state.project.activePage;
  const used = state.project.activeArea.floor;
  const remembered = pdf.pageFloors?.[page] || "";
  if (remembered && used !== remembered) return { type: "mismatch", pdfId: pdf.id, page, used, remembered };
  if (!remembered) return { type: "unset", pdfId: pdf.id, page, used, remembered: "" };
  return null;
}

// คืนค่า Promise<boolean> — true = บันทึกต่อ, false = ยกเลิก
function guardFloorBeforeSave(doSave) {
  const warn = getFloorSaveWarning();
  const ackKey = warn ? `${warn.pdfId}:${warn.page}` : "";
  if (!warn || floorWarningAck.has(ackKey)) {
    doSave?.();
    return Promise.resolve(true);
  }
  const modal = document.getElementById("modalFloorWarning");
  if (!modal || !modal.classList.contains("hidden")) return Promise.resolve(false);

  const useBtn = document.getElementById("btnFloorWarnUseRemembered");
  const textEl = document.getElementById("floorWarningText");
  const usedText = warn.used ? `«${warn.used}»` : "(ว่าง)";

  textEl.textContent = warn.type === "mismatch"
    ? `หน้านี้ (หน้า ${warn.page}) จำไว้ว่าเป็น ${warn.remembered} แต่ชั้นที่ใช้อยู่คือ ${usedText}\nถ้ายังไม่บันทึก ให้เลือกชั้นให้ตรงก่อน`
    : `หน้านี้ (หน้า ${warn.page}) ยังไม่กำหนดชั้น\nชั้นที่ใช้อยู่: ${usedText}${warn.used ? " (อาจมาจากหน้าก่อน)" : ""}\nเลือกชั้นก่อนนับ/เดินสาย เพื่อกันลงผิดชั้น`;

  useBtn.classList.toggle("hidden", warn.type !== "mismatch");
  useBtn.textContent = `ใช้ ${warn.remembered} ตามที่จำไว้`;
  document.getElementById("btnFloorWarnSave").textContent = warn.used
    ? `บันทึกต่อโดยใช้ ${warn.used}`
    : "บันทึกโดยไม่ระบุชั้น";
  modal.classList.remove("hidden");
  return new Promise(resolve => {
    pendingFloorSaveAction = { doSave, ackKey, resolve };
  });
}

function closeFloorWarning() {
  document.getElementById("modalFloorWarning")?.classList.add("hidden");
  pendingFloorSaveAction = null;
}

// ตรวจชั้นก่อนให้ AI บันทึก — คืน true = บันทึกต่อได้, false = ไม่มีรายการ/ผู้ใช้ยกเลิก/กล่องเตือนค้างอยู่
async function confirmAiFloorSave(hasItems) {
  if (!hasItems) return false;
  const modal = document.getElementById("modalFloorWarning");
  if (modal && !modal.classList.contains("hidden")) {
    appendAiMessage("assistant", "⏳ มีกล่องเตือนตรวจชั้นเปิดอยู่ — ปิดกล่องนั้นก่อน แล้วสั่ง AI ใหม่ (ยังไม่มีรายการถูกบันทึก)");
    return false;
  }
  if (await guardFloorBeforeSave()) return true;
  appendAiMessage("assistant", "⏸ ยกเลิกการบันทึกจาก AI — ยังไม่ได้ยืนยันชั้นของหน้านี้");
  return false;
}

async function applyFloorForCurrentPage() {
  const pdf = getActivePdf();
  if (!pdf) {
    updatePageFloorHint();
    return;
  }
  const page = state.project.activePage;
  const remembered = pdf.pageFloors?.[page] || "";
  if (!remembered) {
    updatePageFloorHint({ suggested: await suggestFloorFromPage(pdf, page) });
    return;
  }
  if (state.project.activeArea.floor !== remembered) {
    setActiveFloor(remembered);
    showToast(`สลับชั้นเป็น ${remembered} ตามที่จำไว้ของหน้า ${page}`, "info");
  }
  updatePageFloorHint();
}

async function handlePdfUpload(fileList) {
  if (!fileList || fileList.length === 0) return;
  const newlyAddedPdfs = [];
  for (const file of fileList) {
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) continue;
    const buf = await file.arrayBuffer();
    const base64 = arrayBufferToBase64(buf);
    const pdfDocObj = await pdfjsLib.getDocument(pdfDocParams(new Uint8Array(buf))).promise;
    const newPdf = {
      id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      revision: 1,
      base64,
      numPages: pdfDocObj.numPages,
      scales: { 1: 100 },
      pageFloors: {},
      pdfDocObj
    };
    state.project.pdfs.push(newPdf);
    state.project.activePdfId = newPdf.id;
    state.project.activePage = 1;
    newlyAddedPdfs.push(newPdf);
  }
  resetRoutingState();
  refreshProjectUI();
  await renderCurrentPdfPage();
  await saveProjectToLocalHistory();
  if (state.roomId && state.isHost) {
    for (const p of newlyAddedPdfs) await uploadPdfChunksToRoom(state.roomId, p);
    await syncRoomMetadata();
  }
  showToast(`โหลดไฟล์ PDF สำเร็จ (${newlyAddedPdfs.length} ไฟล์)`, "success");
}

let currentPdfRenderTask = null;
let pdfRenderSeq = 0;
async function renderCurrentPdfPage() {
  const renderSeq = ++pdfRenderSeq;
  if (currentPdfRenderTask) {
    try { currentPdfRenderTask.cancel(); } catch (_) {}
    currentPdfRenderTask = null;
  }

  const pdf = getActivePdf();
  const emptyPrompt = document.getElementById("emptyPdfPrompt");
  const transformLayer = document.getElementById("canvasTransformLayer");

  if (!pdf || !pdf.pdfDocObj) {
    emptyPrompt.classList.remove("hidden");
    transformLayer.classList.add("hidden");
    syncPageInputUI(0, 0);
    updateCadCrosshairMode();
    return;
  }

  emptyPrompt.classList.add("hidden");
  transformLayer.classList.remove("hidden");

  const pageNum = Math.min(Math.max(1, state.project.activePage), pdf.numPages);
  state.project.activePage = pageNum;
  syncPageInputUI(pageNum, pdf.numPages);

  const pageScale = getCurrentPageScale();
  syncScaleDropdownUI(pageScale);

  const page = await pdf.pdfDocObj.getPage(pageNum);
  if (renderSeq !== pdfRenderSeq) return;

  const renderScale = getPdfRenderScale();
  const viewport = page.getViewport({ scale: renderScale });

  const pdfCanvas = document.getElementById("pdfRenderCanvas");
  const overlayCanvas = document.getElementById("overlayRenderCanvas");
  pdfCanvas.width = viewport.width;
  pdfCanvas.height = viewport.height;
  overlayCanvas.width = viewport.width;
  overlayCanvas.height = viewport.height;

  state.basePdfWidth = viewport.width;
  state.basePdfHeight = viewport.height;
  pdf.pagePtWidth = viewport.width / renderScale;
  pdf.pagePtHeight = viewport.height / renderScale;

  const ctx = pdfCanvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const renderTask = page.render({ canvasContext: ctx, viewport });
  currentPdfRenderTask = renderTask;
  try {
    await renderTask.promise;
  } catch (err) {
    if (err?.name === "RenderingCancelledException") return;
    throw err;
  } finally {
    if (currentPdfRenderTask === renderTask) {
      currentPdfRenderTask = null;
    }
  }

  if (renderSeq !== pdfRenderSeq) return;

  fitCanvasToViewport();
  renderOverlay();
  renderPageItemsSidebar();
  updateCadCrosshairMode();

  if (renderSeq === pdfRenderSeq) await applyFloorForCurrentPage();
}

function fitCanvasToViewport() {
  const ws = document.getElementById("canvasWorkspace");
  if (!state.basePdfWidth || !state.basePdfHeight) return;
  const scaleX = (ws.clientWidth - 32) / state.basePdfWidth;
  const scaleY = (ws.clientHeight - 32) / state.basePdfHeight;
  state.zoom = Math.min(scaleX, scaleY, 1.5);
  state.panX = (ws.clientWidth - state.basePdfWidth * state.zoom) / 2;
  state.panY = (ws.clientHeight - state.basePdfHeight * state.zoom) / 2;
  applyCanvasTransform();
}

function applyCanvasTransform() {
  const layer = document.getElementById("canvasTransformLayer");
  layer.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  document.getElementById("zoomLevelText").textContent = `${Math.round(state.zoom * 100)}%`;
  renderOverlay();
}

// ==================== 6. DISTANCE, CAD LINE TYPE & CONFIRMED WIRE PRESET ====================
function calcRealMetersBetweenNorm(p1, p2) {
  const pdf = getActivePdf();
  if (!pdf) return 0;
  const ptW = pdf.pagePtWidth || 841.89;
  const ptH = pdf.pagePtHeight || 595.28;
  const dxPt = (p2.x - p1.x) * ptW;
  const dyPt = (p2.y - p1.y) * ptH;
  const distPt = Math.hypot(dxPt, dyPt);
  const paperMm = distPt * (25.4 / 72);
  const scaleDenom = getCurrentPageScale();
  return (paperMm * scaleDenom) / 1000;
}

function calcPolylineHorizontalMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += calcRealMetersBetweenNorm(points[i - 1], points[i]);
  }
  return Number(total.toFixed(2));
}

function getPolylineMidpoint(points) {
  if (!Array.isArray(points) || points.length === 0) return { x: 0.5, y: 0.5 };
  if (points.length === 1) return { ...points[0] };
  const pdf = getActivePdf();
  const W = pdf?.pagePtWidth || 595.28;
  const H = pdf?.pagePtHeight || 841.89;
  let total = 0;
  const segLens = [];
  for (let i = 1; i < points.length; i++) {
    const len = Math.hypot((points[i].x - points[i - 1].x) * W, (points[i].y - points[i - 1].y) * H);
    segLens.push(len);
    total += len;
  }
  if (total <= 0) return { ...points[0] };
  let remain = total / 2;
  for (let i = 0; i < segLens.length; i++) {
    if (remain <= segLens[i]) {
      const t = segLens[i] > 0 ? remain / segLens[i] : 0;
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t
      };
    }
    remain -= segLens[i];
  }
  return { ...points[points.length - 1] };
}

function isConduitlessWiringMethod(wm) {
  // RW = ﾚｰｽｳｪｲ内 (เดินสายในราง raceway) ไม่มีท่อ
  return wm === "ｺ" || wm === "ﾗ" || wm === "ｻ" || wm === "ﾄﾞ" || wm === "RW";
}

// ค่าที่ AI/ผู้ใช้อ่านได้ เช่น RW内, ﾚｰｽｳｪｲ内, レースウェイ内 → แปลงเป็นวิธีติดตั้งสาย RW
function normalizeWiringMethod(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const half = toHalfWidthKatakana(text);
  const dense = half.replace(/[\s\u3000･・._\-/]/g, "");
  if (/RW/i.test(dense) || /ﾚｰｽｳｪｲ|ﾚｰｽｳｴｲ/.test(dense)) return "RW";
  return half;
}

// รายการสายที่บันทึกไว้ก่อนมี RW (หรือรับมาจากเครื่องอื่น) ให้แปลงวิธีติดตั้งและเคลียร์ค่าท่อ
function normalizeWireItem(it) {
  if (!it || it.kind !== "wire" || !it.wiringMethod) return it;
  const wm = normalizeWiringMethod(it.wiringMethod);
  if (wm === it.wiringMethod) return it;
  const noConduit = isConduitlessWiringMethod(wm);
  return { ...it, wiringMethod: wm, conduitType: noConduit ? "" : it.conduitType, conduitCount: noConduit ? 0 : it.conduitCount };
}

function getCadLinePattern(wiringMethod, conduitMethod, scaleDenom = 100, invZoom = 1) {
  const wm = wiringMethod || "ｺ";
  const cm = conduitMethod || "ｲ";
  const combo = `${wm}､${cm}`;
  const k = Math.max(0.45, (100 / (scaleDenom || 100)) * Math.min(1.2, invZoom));

  if (wm === "ｺ" || wm === "ﾗ") {
    return { name: "dashdot", dash: [12 * k, 4 * k, 2 * k, 4 * k] };
  }
  if (wm === "RW") {
    return { name: "dashdot.long", dash: [20 * k, 4 * k, 4 * k, 4 * k] };
  }
  if (combo === "ｶ､ﾛ" || combo === "ｶ､ﾛﾄ" || combo === "PF､ﾛ") {
    return { name: "dashed.5x", dash: [7 * k, 4 * k] };
  }
  if (wm === "ﾄﾞ" || combo === "PF､ﾄﾞ") {
    return { name: "PHANTOMx2", dash: [16 * k, 4 * k, 2 * k, 4 * k, 2 * k, 4 * k] };
  }
  return { name: "continuous", dash: [] };
}

function formatWireMethodTag(wiringMethod, conduitMethod) {
  if (isConduitlessWiringMethod(wiringMethod)) {
    return wiringMethod;
  }
  return `${wiringMethod}､${conduitMethod}`;
}

// Default tag offsets (same for draw, hit test, drag and PDF export)
const COUNT_TAG_OFFSET = { x: 0.008, y: -0.006 };
const LINE_TAG_LIFT = 0.008;
const LINE_TAG_SIDE_OFFSET = 0.005;

function calcVerticalStemPx(verticalLength, scaleFactor, maxPx = 48, minPx = 16, factor = 6.5) {
  return Math.min(maxPx, Math.max(minPx, Number(verticalLength || 0) * factor * scaleFactor));
}

function getCountTagAnchor(item) {
  return { x: item.x + COUNT_TAG_OFFSET.x, y: item.y + COUNT_TAG_OFFSET.y };
}

// รูปทรงจุดนับอุปกรณ์ (ค่าเริ่มต้น = วงกลม)
const COUNT_MARKER_SHAPE_STORAGE_KEY = "hiroisho_count_marker_shape";

function getDefaultCountMarkerShape() {
  return state.countMarkerShape || "circle";
}

function countShapeUnitPoints(shape) {
  const regular = (n, startRad) => Array.from({ length: n }, (_, i) => {
    const a = startRad + (i * Math.PI * 2) / n;
    return { x: Math.cos(a), y: Math.sin(a) };
  });
  switch (shape) {
    case "square": return [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];
    case "rect": return [{ x: -1, y: -0.62 }, { x: 1, y: -0.62 }, { x: 1, y: 0.62 }, { x: -1, y: 0.62 }];
    case "triangle": return regular(3, -Math.PI / 2);
    case "hexagon": return regular(6, -Math.PI / 2);
    case "octagon": return regular(8, -Math.PI / 2 + Math.PI / 8);
    case "star": return Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? 0.45 : 1;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r };
    });
    default: return null; // วงกลม
  }
}

function rotateCountPoint(p, radius, rad) {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: (p.x * cos - p.y * sin) * radius,
    y: (p.x * sin + p.y * cos) * radius
  };
}

// วาดเส้นทางรูปทรงจุดนับ (หมุนได้ 360 องศา)
function getCountRotationHandlePx(item, dispW, dispH, radiusPx, gapPx = 14) {
  const rad = ((Number(item.rotation) || 0) * Math.PI) / 180;
  return {
    x: item.x * dispW + Math.cos(rad - Math.PI / 2) * (radiusPx + gapPx),
    y: item.y * dispH + Math.sin(rad - Math.PI / 2) * (radiusPx + gapPx)
  };
}

function traceCountMarkerPath(ctx, cx, cy, radius, shape, rotationDeg = 0) {
  const pts = countShapeUnitPoints(shape);
  ctx.beginPath();
  if (!pts) {
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    return;
  }
  const rad = ((Number(rotationDeg) || 0) * Math.PI) / 180;
  pts.forEach((p, i) => {
    const q = rotateCountPoint(p, radius, rad);
    if (i === 0) ctx.moveTo(cx + q.x, cy + q.y);
    else ctx.lineTo(cx + q.x, cy + q.y);
  });
  ctx.closePath();
}

// path รูปทรงสำหรับ Export PDF (SVG path หน่วยจุด, y ชี้ลงเหมือนบนหน้าจอ)
function buildCountShapeSvgPath(shape, radius, rotationDeg = 0) {
  const pts = countShapeUnitPoints(shape);
  if (!pts) return "";
  const rad = ((Number(rotationDeg) || 0) * Math.PI) / 180;
  return pts.map((p, i) => {
    const q = rotateCountPoint(p, radius, rad);
    return `${i === 0 ? "M" : "L"} ${q.x.toFixed(3)},${q.y.toFixed(3)}`;
  }).join(" ") + " Z";
}

// All meter values shown on screen use 1 decimal place
function fmtMeters(value) {
  return Number(value || 0).toFixed(1);
}

function buildWireTagText(item) {
  const hVal = Number(item.horizontalLength || 0);
  const vVal = Number(item.verticalLength || 0);
  const methodTag = formatWireMethodTag(item.wiringMethod, item.conduitMethod);
  if (hVal > 0 && vVal > 0) {
    return `${fmtMeters(hVal)}m ${methodTag} ${item.verticalDir || "↑"}${fmtMeters(vVal)}m`;
  }
  if (vVal > 0) {
    return `${item.verticalDir || "↑"}${fmtMeters(vVal)}m ${methodTag}`;
  }
  return `${fmtMeters(hVal)}m ${methodTag}`;
}

// Default tag anchor for a wire/rack line. Pure vertical runs put the tag at the middle of the riser stem.
function getWireTagAnchor(item, stemPx = null, canvasH = null) {
  const mid = getPolylineMidpoint(item.points);
  const vVal = Number(item.verticalLength || 0);
  const hVal = Number(item.horizontalLength || 0);
  if (vVal <= 0 || hVal > 0) return { x: mid.x, y: mid.y - LINE_TAG_LIFT };
  const stem = stemPx ?? calcVerticalStemPx(
    vVal,
    getCalibratedDraftingMetrics(getCurrentPageScale(), state.zoom || 1).scaleFactor
  );
  const H = canvasH || document.getElementById("overlayRenderCanvas")?.height || 842;
  const dir = item.verticalDir === "↓" ? 1 : -1;
  return { x: mid.x + LINE_TAG_SIDE_OFFSET, y: mid.y + dir * (stem / (2 * H)) };
}

function buildRackTagText(item) {
  const hVal = Number(item.horizontalLength || 0);
  const vVal = Number(item.verticalLength || 0);
  const rMult = Number(item.rackCount || 1) > 1 ? `x${item.rackCount}` : "";
  const fitNote = (item.fittingName && (item.fittingQty || 0) > 0) ? ` [${item.fittingName}x${item.fittingQty}]` : "";
  const spec = `${item.rackSpec || ""}${rMult}`;
  if (hVal > 0 && vVal > 0) {
    return `水平${fmtMeters(hVal)}m ${spec} ${item.verticalDir || "↑"}垂直${fmtMeters(vVal)}m${fitNote}`;
  }
  if (vVal > 0) {
    return `${item.verticalDir || "↑"}垂直${fmtMeters(vVal)}m ${spec}${fitNote}`;
  }
  return `水平${fmtMeters(hVal)}m ${spec}${fitNote}`;
}

function updateConduitAutoDefaults() {
  const wm = document.getElementById("selectWiringMethod").value;
  const conduitCountEl = document.getElementById("inputConduitCount");
  const conduitRowEl = document.getElementById("conduitConfigRow");
  const conduitTypeEl = document.getElementById("selectConduitType");
  const conduitMethodEl = document.getElementById("selectConduitMethod");

  if (isConduitlessWiringMethod(wm)) {
    conduitCountEl.value = "0";
    conduitCountEl.disabled = true;
    if (conduitTypeEl) conduitTypeEl.disabled = true;
    if (conduitMethodEl) conduitMethodEl.disabled = true;
    if (conduitRowEl) conduitRowEl.classList.add("opacity-45", "pointer-events-none");
  } else {
    if (Number(conduitCountEl.value || 0) <= 0) conduitCountEl.value = "1";
    conduitCountEl.disabled = false;
    if (conduitTypeEl) conduitTypeEl.disabled = false;
    if (conduitMethodEl) conduitMethodEl.disabled = false;
    if (conduitRowEl) conduitRowEl.classList.remove("opacity-45", "pointer-events-none");
  }
  renderConfirmedWirePresetBox();
}

function getFullWireBundleSpecs(item) {
  const primary = {
    wireType: item.wireType || "VV-F",
    wireSize: item.wireSize || "1.6-2C",
    wireCount: Math.max(1, Number(item.wireCount || 1))
  };
  const extras = Array.isArray(item.extraWires)
    ? item.extraWires.map(ew => ({
        wireType: ew.wireType || "IV",
        wireSize: ew.wireSize || "2mm2",
        wireCount: Math.max(1, Number(ew.wireCount || 1))
      }))
    : [];
  return [primary, ...extras];
}

function formatWireBundleLabel(item) {
  return getFullWireBundleSpecs(item)
    .map(w => `${w.wireType}${w.wireSize}${w.wireCount > 1 ? `x${w.wireCount}` : ""}`)
    .join(" + ");
}

function renderConfirmedWirePresetBox() {
  const contentEl = document.getElementById("confirmedWirePresetContent");
  if (!contentEl) return;
  if (!state.confirmedWirePreset) {
    contentEl.className = "text-[10px] font-gothic text-rose-300";
    contentEl.textContent = "⚠️ ยังไม่ได้ยืนยันสายหลัก — กด \"✔ ตั้งเป็นสายหลัก\" ก่อนเริ่มลากเส้น";
    return;
  }
  const p = state.confirmedWirePreset;
  const wm = p.wiringMethod || document.getElementById("selectWiringMethod")?.value || "ｺ";
  const cm = p.conduitMethod || document.getElementById("selectConduitMethod")?.value || "ｲ";
  const ct = p.conduitType || "";
  const cCnt = isConduitlessWiringMethod(wm) ? 0 : Math.max(0, Number(p.conduitCount || 0));
  const mTag = formatWireMethodTag(wm, cm);
  const conduitInfo = cCnt > 0 && ct ? ` | ท่อ: ${ct}${cCnt > 1 ? `x${cCnt}` : ""}` : " | ไม่คิดท่อ";

  contentEl.className = "text-[11px] font-gothic font-bold text-emerald-300";
  contentEl.textContent = `✔ สายหลัก: ${p.wireType} ${p.wireSize}${p.wireCount > 1 ? `x${p.wireCount}` : ""}${conduitInfo} (${mTag})`;
}

function renderExtraWireBundleList() {
  const container = document.getElementById("extraWireBundleList");
  if (!container) return;
  if (!state.extraWiresBuffer || state.extraWiresBuffer.length === 0) {
    container.innerHTML = "";
    return;
  }
  container.innerHTML = state.extraWiresBuffer.map((ew, idx) => `
    <div class="flex items-center justify-between gap-1 bg-slate-950 px-2 py-1 rounded border border-sky-500/40 text-sky-200">
      <span class="truncate font-bold">+ สายร่วมท่อ: ${escapeHtml(ew.wireType)} ${escapeHtml(ew.wireSize)}${ew.wireCount > 1 ? `x${ew.wireCount}` : ""}</span>
      <button type="button" data-rmextrawire="${idx}" class="text-rose-400 hover:text-rose-300 font-bold shrink-0">✕</button>
    </div>
  `).join("");
}

function snapshotConduitFromForm(wiringMethod) {
  const wm = wiringMethod || document.getElementById("selectWiringMethod")?.value || "ｺ";
  const cm = document.getElementById("selectConduitMethod")?.value || "ｲ";
  if (isConduitlessWiringMethod(wm)) {
    return { conduitMethod: cm, conduitType: "", conduitCount: 0 };
  }
  const rawType = document.getElementById("selectConduitType")?.value || state.masterDb.conduitTypes[0] || "E19";
  const parsedConduitCount = parseInt(document.getElementById("inputConduitCount")?.value ?? "1", 10);
  const rawCount = Math.max(1, Number.isNaN(parsedConduitCount) ? 1 : parsedConduitCount);
  return { conduitMethod: cm, conduitType: rawType, conduitCount: rawCount };
}

document.getElementById("btnConfirmPrimaryWire")?.addEventListener("click", () => {
  const wireType = document.getElementById("selectWireType")?.value || state.masterDb.wireTypes[0] || "VV-F";
  const wireSize = document.getElementById("selectWireSize")?.value || state.masterDb.wireSizes[0] || "1.6-2C";
  const wireCount = Math.max(1, parseInt(document.getElementById("inputWireCount")?.value || "1", 10) || 1);
  const wm = document.getElementById("selectWiringMethod")?.value || "ｺ";
  const conduitSnap = snapshotConduitFromForm(wm);
  state.confirmedWirePreset = {
    wireType,
    wireSize,
    wireCount,
    wiringMethod: wm,
    conduitMethod: conduitSnap.conduitMethod,
    conduitType: conduitSnap.conduitType,
    conduitCount: conduitSnap.conduitCount
  };
  renderConfirmedWirePresetBox();
  showToast(`ยืนยันสายหลัก: ${wireType} ${wireSize}${wireCount > 1 ? `x${wireCount}` : ""} แล้ว`, "success");
});

document.getElementById("btnAddExtraWireToBundle")?.addEventListener("click", () => {
  const wireType = document.getElementById("selectWireType")?.value || state.masterDb.wireTypes[0] || "IV";
  const wireSize = document.getElementById("selectWireSize")?.value || state.masterDb.wireSizes[0] || "2mm2";
  const wireCount = Math.max(1, parseInt(document.getElementById("inputWireCount")?.value || "1", 10) || 1);
  if (!state.confirmedWirePreset) {
    showToast("กรุณากด \"✔ ตั้งเป็นสายหลัก\" ก่อนเพิ่มสายร่วมท่อ", "warn");
    return;
  }
  state.extraWiresBuffer.push({ wireType, wireSize, wireCount });
  renderExtraWireBundleList();
  showToast(`เพิ่มสายร่วมท่อ: ${wireType} ${wireSize}${wireCount > 1 ? `x${wireCount}` : ""} แล้ว`, "success");
});

document.getElementById("btnClearConfirmedWirePreset")?.addEventListener("click", () => {
  state.confirmedWirePreset = null;
  state.extraWiresBuffer = [];
  renderConfirmedWirePresetBox();
  renderExtraWireBundleList();
  showToast("ล้างชุดสาย/ท่อที่ยืนยันใช้งานแล้ว", "info");
});

document.getElementById("extraWireBundleList")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-rmextrawire]");
  if (!btn) return;
  state.extraWiresBuffer.splice(Number(btn.dataset.rmextrawire), 1);
  renderExtraWireBundleList();
});

// ==================== 7. CANVAS OVERLAY RENDERING (80% TRANSLUCENCY) ====================
function getCalibratedDraftingMetrics(scaleDenom = 100, zoom = 1) {
  const safeScale = Math.max(20, Number(scaleDenom) || 100);
  const safeZoom = Math.max(0.2, Number(zoom) || 1);
  const scaleFactor = Math.min(1.15, Math.max(0.75, Math.pow(100 / safeScale, 0.25)));
  const screenPenPx = Math.min(2.2, Math.max(1.0, (1.42 / Math.sqrt(safeZoom)) * scaleFactor));
  const canvasPenPx = screenPenPx * 2.0;
  return {
    invZoom: 1 / safeZoom,
    scaleFactor,
    countRadius: Math.min(6.2, Math.max(3.4, (4.2 / Math.sqrt(safeZoom)) * scaleFactor * 2.0)),
    wireWidth: canvasPenPx,
    verticalRadius: Math.min(5.2, Math.max(3.0, (3.6 / Math.sqrt(safeZoom)) * scaleFactor * 2.0)),
    tagFontPx: Math.min(16, Math.max(9.5, (11.5 / Math.sqrt(safeZoom)) * scaleFactor * 2.0)),
    pdfPenPt: Math.min(0.65, Math.max(0.32, 1.077 * scaleFactor)),
    pdfCountRadiusPt: Math.min(3.4, Math.max(2.0, 2.55 * scaleFactor)),
    pdfVerticalRadiusPt: Math.min(2.9, Math.max(1.7, 2.1 * scaleFactor)),
    pdfTagFontPt: Math.min(8.5, Math.max(6.0, 7.2 * scaleFactor))
  };
}

function renderOverlay() {
  const canvas = document.getElementById("overlayRenderCanvas");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  state.tagBoundsMap.clear();

  const pdf = getActivePdf();
  if (!pdf) return;
  const W = canvas.width;
  const H = canvas.height;
  const scaleDenom = getCurrentPageScale();

  const metrics = getCalibratedDraftingMetrics(scaleDenom, state.zoom || 1);
  const { invZoom, countRadius, wireWidth, verticalRadius, tagFontPx } = metrics;

  const pageItems = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage
  );

  for (const item of pageItems) {
    const isSelected = item.id === state.selectedItemId;
    const translucentColor = hexToRgba(item.color, 0.80);

    if (item.kind === "count") {
      const cx = item.x * W;
      const cy = item.y * H;

      ctx.save();
      traceCountMarkerPath(ctx, cx, cy, countRadius, item.shape, item.rotation);
      ctx.fillStyle = translucentColor;
      ctx.fill();
      ctx.lineWidth = isSelected ? wireWidth * 1.4 : wireWidth * 0.75;
      ctx.strokeStyle = isSelected ? "#facc15" : translucentColor;
      ctx.stroke();

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(cx, cy, countRadius + 4.5, 0, Math.PI * 2);
        ctx.setLineDash([3, 2]);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = "#facc15";
        ctx.stroke();
        ctx.setLineDash([]);

        // ที่จับหมุน: ลากเพื่อหมุนจุดนับ 360 องศา
        const handle = getCountRotationHandlePx(item, W, H, countRadius);
        const stem = getCountRotationHandlePx(item, W, H, countRadius, 0);
        ctx.beginPath();
        ctx.moveTo(stem.x, stem.y);
        ctx.lineTo(handle.x, handle.y);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = "#facc15";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, isCoarsePointerActive() ? 5.5 : 4, 0, Math.PI * 2);
        ctx.fillStyle = "#facc15";
        ctx.fill();
      }
      ctx.restore();

      if (state.showCountTags && (item.qty || 1) >= 2) {
        const anchor = getCountTagAnchor(item);
        const tx = (item.tagX ?? anchor.x) * W;
        const ty = (item.tagY ?? anchor.y) * H;
        drawCleanTagText(ctx, `x${item.qty}`, tx, ty, translucentColor, isSelected, tagFontPx, invZoom, item.id);
      }
    } else if ((item.kind === "wire" || item.kind === "rack") && Array.isArray(item.points) && item.points.length >= 2) {
      const isRack = item.kind === "rack";
      const cad = isRack
        ? { name: "continuous", dash: [] }
        : getCadLinePattern(item.wiringMethod, item.conduitMethod, scaleDenom, invZoom);
      const routeColor = hexToRgba(item.color, 0.80);
      const startPt = item.points[0];
      const endPt = item.points[item.points.length - 1];
      const hasDistinctEnds = item.points.length > 2 || Math.hypot((endPt.x - startPt.x) * W, (endPt.y - startPt.y) * H) > 2;

      ctx.save();
      if (hasDistinctEnds) {
        ctx.beginPath();
        ctx.setLineDash(cad.dash);
        ctx.lineWidth = isRack ? (isSelected ? wireWidth * 2.1 : wireWidth * 1.55) : (isSelected ? wireWidth * 1.45 : wireWidth);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = routeColor;
        item.points.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x * W, pt.y * H);
          else ctx.lineTo(pt.x * W, pt.y * H);
        });
        ctx.stroke();

        if (isSelected) {
          ctx.setLineDash([]);
          ctx.lineWidth = Math.max(1.2, wireWidth * 0.65);
          ctx.strokeStyle = "#facc15";
          ctx.stroke();
        }
      }
      if (hasDistinctEnds) {
        const epRadius = Math.max(3.0, wireWidth * 1.3);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(startPt.x * W, startPt.y * H, epRadius, 0, Math.PI * 2);
        ctx.fillStyle = routeColor;
        ctx.fill();
        if ((item.verticalLength || 0) <= 0) {
          ctx.beginPath();
          ctx.arc(endPt.x * W, endPt.y * H, epRadius, 0, Math.PI * 2);
          ctx.fillStyle = routeColor;
          ctx.fill();
          ctx.lineWidth = Math.max(1, wireWidth * 0.55);
          ctx.strokeStyle = isSelected ? "#facc15" : routeColor;
          ctx.stroke();
        }
      }

      // Draw draggable vertex handles when selected in Select/Move mode
      if (isSelected) {
        ctx.setLineDash([]);
        const vHandleR = Math.max(5.0, wireWidth * 1.8);
        item.points.forEach((pt) => {
          ctx.beginPath();
          ctx.arc(pt.x * W, pt.y * H, vHandleR, 0, Math.PI * 2);
          ctx.fillStyle = "#facc15";
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = "#0f172a";
          ctx.stroke();
        });
      }
      ctx.restore();

      if ((item.verticalLength || 0) > 0) {
        const vDir = item.verticalDir || "↑";
        const endPxX = endPt.x * W;
        const endPxY = endPt.y * H;
        const stemPxLen = calcVerticalStemPx(item.verticalLength, metrics.scaleFactor);
        const stemEndY = vDir === "↑" ? endPxY - stemPxLen : endPxY + stemPxLen;

        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([]);
        ctx.lineWidth = isSelected ? wireWidth * 1.35 : wireWidth;
        ctx.strokeStyle = routeColor;
        ctx.moveTo(endPxX, endPxY);
        ctx.lineTo(endPxX, stemEndY);
        ctx.stroke();

        if (isRack) {
          const sq = verticalRadius * 1.6;
          ctx.strokeRect(endPxX - sq / 2, endPxY - sq / 2, sq, sq);
          if (isSelected) {
            ctx.strokeStyle = "#facc15";
            ctx.lineWidth = Math.max(1.2, wireWidth * 0.7);
            ctx.strokeRect(endPxX - sq / 2 - 2, endPxY - sq / 2 - 2, sq + 4, sq + 4);
          }
        } else {
          ctx.beginPath();
          ctx.arc(endPxX, endPxY, verticalRadius, 0, Math.PI * 2);
          ctx.lineWidth = wireWidth;
          ctx.strokeStyle = routeColor;
          ctx.stroke();
          if (isSelected) {
            ctx.beginPath();
            ctx.arc(endPxX, endPxY, verticalRadius + 2, 0, Math.PI * 2);
            ctx.strokeStyle = "#facc15";
            ctx.lineWidth = Math.max(1.2, wireWidth * 0.7);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      const tagStr = isRack ? buildRackTagText(item) : buildWireTagText(item);
      const showThisTag = isRack ? state.showRackTags : state.showWireTags;
      if (showThisTag) {
        const anchor = getWireTagAnchor(item);
        const tx = (item.tagX ?? anchor.x) * W;
        const ty = (item.tagY ?? anchor.y) * H;
        drawCleanTagText(ctx, tagStr, tx, ty, routeColor, isSelected, tagFontPx, invZoom, item.id);
      }
    }
  }

  // Phase 1 Preview: Horizontal Wire/Rack Polyline
  if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) {
    const isRackTool = state.tool === "rack";
    const wm = document.getElementById("selectWiringMethod").value;
    const cm = document.getElementById("selectConduitMethod").value;
    const cad = isRackTool ? { dash: [] } : getCadLinePattern(wm, cm, scaleDenom, invZoom);
    const previewColor = hexToRgba(state.selectedColor, 0.80);

    ctx.save();
    ctx.beginPath();
    ctx.setLineDash(cad.dash);
    ctx.lineWidth = isRackTool ? wireWidth * 1.55 : wireWidth;
    ctx.strokeStyle = previewColor;
    state.activeWirePoints.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x * W, pt.y * H);
      else ctx.lineTo(pt.x * W, pt.y * H);
    });
    if (state.mousePosNorm) {
      const snappedEnd = getOrthoSnappedPoint(state.activeWirePoints[state.activeWirePoints.length - 1], state.mousePosNorm);
      ctx.lineTo(snappedEnd.x * W, snappedEnd.y * H);
    }
    ctx.stroke();

    const pStart = state.activeWirePoints[0];
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(pStart.x * W, pStart.y * H, Math.max(3.0, wireWidth * 1.3), 0, Math.PI * 2);
    ctx.fillStyle = previewColor;
    ctx.fill();
    ctx.restore();

    const previewPts = state.mousePosNorm
      ? [...state.activeWirePoints, getOrthoSnappedPoint(state.activeWirePoints[state.activeWirePoints.length - 1], state.mousePosNorm)]
      : state.activeWirePoints;
    const liveM = calcPolylineHorizontalMeters(previewPts);
    document.getElementById("liveWireLengthBadge").textContent = `${isRackTool ? "水平CR" : "ราบ"} ${fmtMeters(liveM)}m`;
  }

  // Phase 2 Preview: Vertical Riser / Drop Stretch
  if (state.routingPhase === "vertical" && state.riserAnchorNorm) {
    const isRackTool = state.tool === "rack";
    const previewColor = hexToRgba(state.selectedColor, 0.80);
    const ax = state.riserAnchorNorm.x * W;
    const ay = state.riserAnchorNorm.y * H;

    if (state.activeWirePoints.length >= 2) {
      const wm = document.getElementById("selectWiringMethod").value;
      const cm = document.getElementById("selectConduitMethod").value;
      const cad = isRackTool ? { dash: [] } : getCadLinePattern(wm, cm, scaleDenom, invZoom);
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash(cad.dash);
      ctx.lineWidth = isRackTool ? wireWidth * 1.55 : wireWidth;
      ctx.strokeStyle = hexToRgba(state.selectedColor, 0.80);
      state.activeWirePoints.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x * W, pt.y * H);
        else ctx.lineTo(pt.x * W, pt.y * H);
      });
      ctx.stroke();
      ctx.restore();
    }

    const visualStemPx = Math.min(80, Math.max(24, state.riserMeters * 9 * metrics.scaleFactor));
    const targetY = state.riserDir === "↑" ? ay - visualStemPx : ay + visualStemPx;

    ctx.save();
    ctx.beginPath();
    ctx.arc(ax, ay, verticalRadius, 0, Math.PI * 2);
    ctx.lineWidth = wireWidth;
    ctx.strokeStyle = previewColor;
    ctx.stroke();

    ctx.beginPath();
    ctx.setLineDash([5 * invZoom, 3 * invZoom]);
    ctx.lineWidth = wireWidth * 1.25;
    ctx.strokeStyle = previewColor;
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax, targetY);
    ctx.stroke();
    ctx.setLineDash([]);

    const hPrefix = state.lockedHorizontalMeters > 0 ? `${isRackTool ? "水平" : "ราบ"} ${fmtMeters(state.lockedHorizontalMeters)}m + ` : "";
    drawCleanTagText(ctx, `${state.riserDir}${isRackTool ? "垂直" : ""}${fmtMeters(state.riserMeters)}m`, ax + 8 * invZoom, targetY, previewColor, true, tagFontPx, invZoom);
    ctx.restore();
    document.getElementById("liveWireLengthBadge").textContent = `${hPrefix}${isRackTool ? "垂直CR" : "ดิ่ง"} ${state.riserDir}${fmtMeters(state.riserMeters)}m`;
  }

  if (state.calibrating2Pt && state.calibPoints.length > 0) {
    ctx.save();
    ctx.fillStyle = "#f59e0b";
    state.calibPoints.forEach(p => {
      ctx.beginPath();
      ctx.arc(p.x * W, p.y * H, Math.max(4, countRadius * 0.85), 0, Math.PI * 2);
      ctx.fill();
    });
    if (state.calibPoints.length === 1 && state.mousePosNorm) {
      ctx.beginPath();
      ctx.setLineDash([6 * invZoom, 4 * invZoom]);
      ctx.lineWidth = wireWidth;
      ctx.strokeStyle = "#f59e0b";
      ctx.moveTo(state.calibPoints[0].x * W, state.calibPoints[0].y * H);
      ctx.lineTo(state.mousePosNorm.x * W, state.mousePosNorm.y * H);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Subtle Ghost Outline of Last Used AI Zone on Current Page
  if (!state.aiRegionMode && state.aiLastZoneBox && pdf && state.aiLastZonePdfId === pdf.id && state.aiLastZonePage === state.project.activePage) {
    const lb = state.aiLastZoneBox;
    ctx.save();
    ctx.setLineDash([5 * invZoom, 5 * invZoom]);
    ctx.lineWidth = 1.4 * invZoom;
    ctx.strokeStyle = "rgba(192, 132, 252, 0.55)";
    if (Array.isArray(lb.polygon) && lb.polygon.length >= 3) {
      ctx.beginPath();
      lb.polygon.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x * W, p.y * H);
        else ctx.lineTo(p.x * W, p.y * H);
      });
      ctx.closePath();
      ctx.stroke();
    } else {
      ctx.strokeRect(lb.xMin * W, lb.yMin * H, (lb.xMax - lb.xMin) * W, (lb.yMax - lb.yMin) * H);
    }
    ctx.restore();
  }

  // AI Region Selection Overlay (Spotlight Mask + Live Meters + Adjustable Handles)
  if (state.aiRegionMode) {
    const drawDimensionLabel = (box) => {
      const dims = getAiRegionRealMeters(box);
      const labelTxt = `${dims.wMeters.toFixed(1)}m × ${dims.hMeters.toFixed(1)}m (${dims.areaSqm.toFixed(1)}㎡)`;
      const cx = ((box.xMin + box.xMax) * 0.5) * W;
      const topY = Math.max(18 * invZoom, box.yMin * H - 10 * invZoom);
      ctx.save();
      const fontPx = Math.max(11, Math.round(12 * invZoom));
      ctx.font = `700 ${fontPx}px "Inter", "Noto Sans Thai", sans-serif`;
      const tw = ctx.measureText(labelTxt).width;
      const padX = 8 * invZoom;
      const boxH = fontPx + 8 * invZoom;
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 1.2 * invZoom;
      ctx.beginPath();
      ctx.roundRect(cx - tw / 2 - padX, topY - boxH / 2, tw + padX * 2, boxH, 6 * invZoom);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fde047";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labelTxt, cx, topY);
      ctx.restore();
    };

    if (state.aiRegionDraftBox) {
      const db = state.aiRegionDraftBox;
      const rx = db.xMin * W;
      const ry = db.yMin * H;
      const rw = (db.xMax - db.xMin) * W;
      const rh = (db.yMax - db.yMin) * H;
      ctx.save();
      // Spotlight mask dimming outside region
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      if (Array.isArray(db.polygon) && db.polygon.length >= 3) {
        db.polygon.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x * W, p.y * H);
          else ctx.lineTo(p.x * W, p.y * H);
        });
        ctx.closePath();
      } else {
        ctx.rect(rx, ry, rw, rh);
      }
      ctx.fillStyle = "rgba(15, 23, 42, 0.42)";
      ctx.fill("evenodd");

      // Highlight active boundary
      ctx.lineWidth = 2.4 * invZoom;
      ctx.strokeStyle = "#a855f7";
      if (Array.isArray(db.polygon) && db.polygon.length >= 3) {
        ctx.beginPath();
        db.polygon.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x * W, p.y * H);
          else ctx.lineTo(p.x * W, p.y * H);
        });
        ctx.closePath();
        ctx.fillStyle = "rgba(168, 85, 247, 0.14)";
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(168, 85, 247, 0.12)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);

        // Draw 8 resize handles on rectangle draft box
        const handles = getAiRectHandles(db);
        const hSize = 8 * invZoom;
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#9333ea";
        ctx.lineWidth = 1.8 * invZoom;
        for (const h of handles) {
          ctx.fillRect(h.x * W - hSize / 2, h.y * H - hSize / 2, hSize, hSize);
          ctx.strokeRect(h.x * W - hSize / 2, h.y * H - hSize / 2, hSize, hSize);
        }
      }
      ctx.restore();
      drawDimensionLabel(db);
    } else if (state.aiZoneShape === "rect" && state.aiRegionStartNorm && state.aiRegionCurrentNorm) {
      const box = {
        xMin: Math.min(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
        yMin: Math.min(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y),
        xMax: Math.max(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
        yMax: Math.max(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y)
      };
      const rx = box.xMin * W;
      const ry = box.yMin * H;
      const rw = (box.xMax - box.xMin) * W;
      const rh = (box.yMax - box.yMin) * H;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.rect(rx, ry, rw, rh);
      ctx.fillStyle = "rgba(15, 23, 42, 0.36)";
      ctx.fill("evenodd");

      ctx.fillStyle = "rgba(168, 85, 247, 0.15)";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.setLineDash([6 * invZoom, 4 * invZoom]);
      ctx.lineWidth = 2 * invZoom;
      ctx.strokeStyle = "#c084fc";
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      if ((box.xMax - box.xMin) > 0.01 && (box.yMax - box.yMin) > 0.01) {
        drawDimensionLabel(box);
      }
    } else if ((state.aiZoneShape === "poly" || state.aiZoneShape === "lasso") && state.aiRegionPolygonPoints.length > 0) {
      const pts = state.aiRegionPolygonPoints;
      ctx.save();
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x * W, p.y * H);
        else ctx.lineTo(p.x * W, p.y * H);
      });
      if (state.aiZoneShape === "poly" && state.mousePosNorm) {
        ctx.lineTo(state.mousePosNorm.x * W, state.mousePosNorm.y * H);
      }
      if (pts.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = "rgba(168, 85, 247, 0.18)";
        ctx.fill();
      }
      ctx.setLineDash(state.aiZoneShape === "poly" ? [6 * invZoom, 4 * invZoom] : []);
      ctx.lineWidth = 2.2 * invZoom;
      ctx.strokeStyle = "#c084fc";
      ctx.stroke();

      if (state.aiZoneShape === "poly") {
        ctx.setLineDash([]);
        pts.forEach((p, idx) => {
          ctx.beginPath();
          ctx.arc(p.x * W, p.y * H, (idx === 0 ? 6 : 4) * invZoom, 0, Math.PI * 2);
          ctx.fillStyle = idx === 0 ? "#10b981" : "#facc15";
          ctx.fill();
        });
      }
      ctx.restore();
      if (pts.length >= 3) {
        drawDimensionLabel(getPolygonBoundingBox(pts));
      }
    }
  }
}

function drawCleanTagText(ctx, text, x, y, rgbaColor, isSelected, fontSize = 11.5, invZoom = 1, itemId = null) {
  const safeFontPx = Math.max(9.5, Math.round(fontSize * 10) / 10);
  ctx.save();
  ctx.font = `500 ${safeFontPx}px "ＭＳ ゴシック", "MS Gothic", monospace`;
  ctx.textBaseline = "middle";
  const textW = ctx.measureText(text).width;
  const padX = 5 * Math.min(1.25, Math.max(0.8, invZoom));
  const halfH = safeFontPx * 0.72;

  if (itemId) {
    state.tagBoundsMap.set(itemId, {
      x: x - padX,
      y: y - halfH,
      w: textW + padX * 2,
      h: halfH * 2
    });
  }

  if (isSelected) {
    ctx.fillStyle = "rgba(250, 204, 21, 0.14)";
    ctx.fillRect(x - padX, y - halfH, textW + padX * 2, halfH * 2);
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 2]);
    ctx.strokeRect(x - padX, y - halfH, textW + padX * 2, halfH * 2);
    ctx.setLineDash([]);
    const handleW = Math.max(8, safeFontPx * 0.65);
    ctx.fillStyle = "#facc15";
    ctx.fillRect(x - padX - handleW, y - halfH, handleW, halfH * 2);
    ctx.fillStyle = "#0f172a";
    ctx.font = `bold ${Math.max(8, safeFontPx * 0.7)}px sans-serif`;
    ctx.fillText("✥", x - padX - handleW + 1, y);
    ctx.font = `500 ${safeFontPx}px "ＭＳ ゴシック", "MS Gothic", monospace`;
  }
  ctx.fillStyle = rgbaColor;
  ctx.fillText(text, x, y);
  ctx.restore();
}

// ==================== 8. HIT DETECTION & ROLE PERMISSIONS ====================
function canModifyItem(item) {
  if (!item) return false;
  if (!state.roomId) return true;
  if (state.isHost) return true;
  const myUid = getActiveUserId();
  return item.createdByUid === myUid || (state.user && item.createdByUid === state.user.uid);
}

function populateAreaEditorSelects(bId, fId, zId, areaObj = {}) {
  const fill = (selId, arr, emptyLabel, curVal) => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const opts = [...arr];
    if (curVal && !opts.includes(curVal)) opts.unshift(curVal);
    sel.innerHTML = `<option value="">${emptyLabel}</option>` +
      opts.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
    sel.value = curVal || "";
  };
  fill(bId, state.project.areas.buildings || [], "棟 (ว่าง)", areaObj.building || "");
  fill(fId, state.project.areas.floors || [], "階 (ว่าง)", areaObj.floor || "");
  fill(zId, state.project.areas.zones || [], "区分け (ว่าง)", areaObj.zone || "");
}

function updateSelectedItemInspector() {
  const inspector = document.getElementById("selectedItemInspector");
  const detailsEl = document.getElementById("selectedItemDetails");
  const areaEditorEl = document.getElementById("selectedItemAreaEditor");
  if (!inspector || !detailsEl) return;

  const item = getSelectedItem();

  if (!item) {
    inspector.classList.add("hidden");
    syncCountShapeSelect(null);
    return;
  }

  inspector.classList.remove("hidden");
  syncCountShapeSelect(item);
  let summaryHtml = "";
  if (item.kind === "count") {
    const eq = item.equipment || {};
    summaryHtml = `
      <div class="font-bold text-white font-gothic">${escapeHtml(eq.name || "อุปกรณ์")} (x${item.qty || 1})</div>
      <div class="text-[10px] text-slate-400 font-gothic">${escapeHtml([eq.category, eq.spec1, eq.spec2, eq.spec3].filter(Boolean).join(" / ") || "-")}</div>
    `;
  } else if (item.kind === "rack") {
    const rCnt = Math.max(1, Number(item.rackCount || 1));
    summaryHtml = `
      <div class="font-bold text-orange-300 font-gothic">🪜 ${escapeHtml(item.rackSpec || "CR")}${rCnt > 1 ? `x${rCnt}` : ""}</div>
      <div class="text-[10px] text-slate-300 font-gothic">水平: ${fmtMeters(item.horizontalLength)}m • 垂直: ${fmtMeters(item.verticalLength)}m</div>
    `;
  } else {
    const mTag = formatWireMethodTag(item.wiringMethod, item.conduitMethod);
    const bundleText = formatWireBundleLabel(item);
    const cCnt = Math.max(0, Number(item.conduitCount || 0));
    const cLabel = (cCnt > 0 && item.conduitType) ? ` • ท่อ: ${item.conduitType}${cCnt > 1 ? `x${cCnt}` : ""}` : "";
    summaryHtml = `
      <div class="font-bold text-sky-300 font-gothic">${escapeHtml(bundleText)}${escapeHtml(cLabel)}</div>
      <div class="text-[10px] text-slate-300 font-gothic">วิธีเดิน: ${escapeHtml(mTag)} • ราบ: ${fmtMeters(item.horizontalLength)}m${item.verticalLength ? ` • ดิ่ง: ${item.verticalDir || "↑"}${fmtMeters(item.verticalLength)}m` : ""}</div>
    `;
  }
  detailsEl.innerHTML = summaryHtml;

  const markerEditorEl = document.getElementById("countMarkerEditor");
  if (markerEditorEl) {
    markerEditorEl.classList.toggle("hidden", item.kind !== "count");
    if (item.kind === "count") {
      const rot = Math.round(Number(item.rotation) || 0);
      const rangeEl = document.getElementById("inputCountMarkerRotation");
      if (rangeEl) {
        rangeEl.value = String(rot);
        rangeEl.disabled = !canModifyItem(item);
      }
      const valueEl = document.getElementById("countMarkerRotationValue");
      if (valueEl) valueEl.textContent = `${rot}°`;
      updateCountMarkerReadout(item);
    }
  }

  const editable = canModifyItem(item);
  areaEditorEl.classList.toggle("hidden", !editable);
  if (editable) {
    populateAreaEditorSelects("editSelBuilding", "editSelFloor", "editSelZone", item.area || {});
  }
}

["editSelBuilding", "editSelFloor", "editSelZone"].forEach(selId => {
  document.getElementById(selId)?.addEventListener("change", () => {
    if (!state.selectedItemId) return;
    const item = state.project.items.find(i => i.id === state.selectedItemId);
    if (!item || !canModifyItem(item)) return;
    pushUndoSnapshot("แก้ไขพื้นที่รายการ");
    item.area = {
      building: document.getElementById("editSelBuilding").value,
      floor: document.getElementById("editSelFloor").value,
      zone: document.getElementById("editSelZone").value
    };
    renderPageItemsSidebar();
    triggerAutoSave(item);
    showToast("อัปเดตพื้นที่ของรายการเรียบร้อยแล้ว", "success");
  });
});

function getNormalizedCoords(clientX, clientY) {
  const overlay = document.getElementById("overlayRenderCanvas");
  const rect = overlay.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  return {
    x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
  };
}

function distPointToSegmentPx(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function findItemHit(normPt, checkTagFirst = false, customCountHitPx = null) {
  const pdf = getActivePdf();
  const overlay = document.getElementById("overlayRenderCanvas");
  if (!pdf || !overlay) return null;
  const rect = overlay.getBoundingClientRect();
  const dispW = rect.width || 1;
  const dispH = rect.height || 1;
  const clickPxX = normPt.x * dispW;
  const clickPxY = normPt.y * dispH;
  const coarse = isCoarsePointerActive();

  const pageItems = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage
  );

  if (checkTagFirst) {
    const scaleToDispX = dispW / (overlay.width || 1);
    const scaleToDispY = dispH / (overlay.height || 1);
    const touchSlopPx = coarse ? 16 : 10;
    for (let i = pageItems.length - 1; i >= 0; i--) {
      const it = pageItems[i];
      if (it.kind === "count" && (it.qty || 1) < 2) continue;
      const b = state.tagBoundsMap.get(it.id);
      if (b) {
        const bx = b.x * scaleToDispX - 14;
        const by = b.y * scaleToDispY - touchSlopPx;
        const bw = b.w * scaleToDispX + 14 + touchSlopPx;
        const bh = b.h * scaleToDispY + touchSlopPx * 2;
        if (clickPxX >= bx && clickPxX <= bx + bw && clickPxY >= by && clickPxY <= by + bh) {
          return { item: it, hitType: "tag" };
        }
      } else {
        const basePt = it.kind === "count" ? getCountTagAnchor(it) : getWireTagAnchor(it);
        const txPx = (it.tagX ?? basePt.x) * dispW;
        const tyPx = (it.tagY ?? basePt.y) * dispH;
        if (clickPxX >= txPx - 12 && clickPxX <= txPx + 96 && Math.abs(clickPxY - tyPx) <= 14) {
          return { item: it, hitType: "tag" };
        }
      }
    }
  }

  const scaleDenom = getCurrentPageScale();
  const metrics = getCalibratedDraftingMetrics(scaleDenom, state.zoom || 1);
  const renderedRadiusScreenPx = metrics.countRadius * (dispW / (overlay.width || 1));
  const COUNT_HIT_PX = customCountHitPx !== null
    ? customCountHitPx
    : Math.max(coarse ? 12.5 : 8.5, renderedRadiusScreenPx + (coarse ? 7.0 : 4.0));
  const ROTATE_HIT_PX = coarse ? 16 : 10;
  const WIRE_HIT_PX = 9;
  const VERTEX_HIT_PX = 10;

  if (state.selectedItemId) {
    const selItem = pageItems.find(i => i.id === state.selectedItemId && i.kind === "count");
    if (selItem) {
      const pxRatio = dispW / (overlay.width || dispW);
      const hp = getCountRotationHandlePx(selItem, dispW, dispH, renderedRadiusScreenPx, 14 * pxRatio);
      if (Math.hypot(clickPxX - hp.x, clickPxY - hp.y) <= ROTATE_HIT_PX) {
        return { item: selItem, hitType: "rotate" };
      }
    }
  }

  let bestHit = null;
  let bestDist = Infinity;

  for (let i = pageItems.length - 1; i >= 0; i--) {
    const it = pageItems[i];
    if (it.kind === "count") {
      const dPx = Math.hypot(clickPxX - it.x * dispW, clickPxY - it.y * dispH);
      if (dPx <= COUNT_HIT_PX && dPx < bestDist) {
        bestDist = dPx;
        bestHit = { item: it, hitType: "marker" };
      }
    } else if ((it.kind === "wire" || it.kind === "rack") && Array.isArray(it.points)) {
      // Check vertex handles first so user can drag individual vertices of a wire/rack line
      for (let vIdx = 0; vIdx < it.points.length; vIdx++) {
        const vDist = Math.hypot(clickPxX - it.points[vIdx].x * dispW, clickPxY - it.points[vIdx].y * dispH);
        if (vDist <= VERTEX_HIT_PX && vDist <= bestDist) {
          bestDist = vDist;
          bestHit = { item: it, hitType: "vertex", vertexIdx: vIdx };
        }
      }
      for (let j = 1; j < it.points.length; j++) {
        const dPx = distPointToSegmentPx(
          clickPxX, clickPxY,
          it.points[j - 1].x * dispW, it.points[j - 1].y * dispH,
          it.points[j].x * dispW, it.points[j].y * dispH
        );
        if (dPx <= WIRE_HIT_PX && dPx < bestDist) {
          bestDist = dPx;
          bestHit = { item: it, hitType: "marker" };
        }
      }
      if ((it.verticalLength || 0) > 0 && it.points.length >= 1) {
        const endPt = it.points[it.points.length - 1];
        const dVertPx = Math.hypot(clickPxX - endPt.x * dispW, clickPxY - endPt.y * dispH);
        if (dVertPx <= WIRE_HIT_PX + 2 && dVertPx < bestDist) {
          bestDist = dVertPx;
          bestHit = { item: it, hitType: "marker" };
        }
      }
    }
  }
  return bestHit;
}

// ==================== 9. POINTER, TOUCH, STYLUS & GESTURE HANDLERS ====================
const workspaceEl = document.getElementById("canvasWorkspace");
const wireFloatingBarEl = document.getElementById("wireTouchFloatingBar");
const zoomHudBarEl = document.getElementById("zoomHudBar");
const cadCrosshairOverlayEl = document.getElementById("cadCrosshairOverlay");
const cadCrosshairHEl = document.getElementById("cadCrosshairH");
const cadCrosshairVEl = document.getElementById("cadCrosshairV");
const cadCrosshairCenterBoxEl = document.getElementById("cadCrosshairCenterBox");

let lastKnownPointerClient = { x: null, y: null };

function isAnyModalOpen() {
  return Boolean(document.querySelector('[id^="modal"]:not(.hidden)'));
}

function isPointInsideWorkspace(clientX, clientY) {
  if (typeof clientX !== "number" || typeof clientY !== "number") return false;
  const r = workspaceEl.getBoundingClientRect();
  return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
}

function isPointOverFloatingHudBounds(clientX, clientY) {
  if (typeof clientX !== "number" || typeof clientY !== "number") return false;
  const hudEls = [wireFloatingBarEl, zoomHudBarEl, document.getElementById("aiRegionBanner")];
  for (const el of hudEls) {
    if (!el || el.classList.contains("hidden")) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
      return true;
    }
  }
  return false;
}

function setHudHoverState(isOverHud) {
  workspaceEl.classList.toggle("hud-hover-active", Boolean(isOverHud));
  if (isOverHud && cadCrosshairOverlayEl) {
    cadCrosshairOverlayEl.classList.add("hidden");
  }
}

function forceRestoreCursorForModals() {
  if (!isAnyModalOpen()) return false;
  workspaceEl.classList.remove("cad-crosshair-active", "hud-hover-active");
  if (cadCrosshairOverlayEl) {
    cadCrosshairOverlayEl.classList.add("hidden");
  }
  document.body.style.cursor = "";
  workspaceEl.style.cursor = "";
  return true;
}

const activePointers = new Map();
let initialPinchDist = 0;
let initialPinchZoom = 1;
let lastPanCenter = null;
let lastTapTime = 0;
let lastTapPos = null;
let lastStylusActivityTime = 0;

function isStylusModeActive() {
  if (state.inputMode === "pen") return true;
  if (state.inputMode === "mouse") return false;
  return state.lastPointerType === "pen" || (Date.now() - lastStylusActivityTime < 2500);
}

// ปากกา/นิ้ว → ใช้พื้นที่กดใหญ่ขึ้น เพื่อกดจุดหมุนและจุดนับได้ง่าย
function isCoarsePointerActive() {
  return state.lastPointerType === "pen" || state.lastPointerType === "touch" || isStylusModeActive();
}

function syncInputModeUI() {
  document.querySelectorAll(".input-mode-btn").forEach(btn => {
    const isSelected = btn.dataset.inputmode === state.inputMode;
    btn.className = isSelected
      ? "input-mode-btn px-1.5 py-0.5 rounded text-[11px] font-semibold bg-sky-500 text-slate-950"
      : "input-mode-btn px-1.5 py-0.5 rounded text-[11px] font-semibold text-slate-300 hover:bg-slate-700";
  });
  const palmBtn = document.getElementById("btnPalmRejection");
  if (palmBtn) {
    const effectivePalm = state.palmRejection || state.inputMode === "pen";
    palmBtn.className = effectivePalm
      ? "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-emerald-500 text-slate-950 border border-emerald-400"
      : "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-slate-800 text-slate-300 border border-slate-700";
    const span = palmBtn.querySelector("span.hidden");
    if (span) {
      span.textContent = state.inputMode === "pen"
        ? "กันฝ่ามือ: อัตโนมัติ (ปากกา)"
        : (state.palmRejection ? "กันฝ่ามือ: เปิด" : "กันฝ่ามือ: ปิด");
    }
  }
}

function isCadCrosshairToolActive() {
  if (isAnyModalOpen()) return false;
  if (isStylusModeActive()) return false;
  const hasPdf = Boolean(getActivePdf());
  if (!hasPdf) return false;
  return state.tool === "count" || state.tool === "wire" || state.tool === "riser" || state.tool === "rack" || state.calibrating2Pt || Boolean(state.aiRegionMode);
}

function isPointerOverFloatingHud(targetEl) {
  if (!targetEl || !(targetEl instanceof Element)) return false;
  return Boolean(
    targetEl.closest("#wireTouchFloatingBar") ||
    targetEl.closest("#zoomHudBar") ||
    targetEl.closest("#aiRegionBanner")
  );
}

function updateCadCrosshairPosition(clientX, clientY, targetEl = null) {
  if (typeof clientX === "number" && typeof clientY === "number") {
    lastKnownPointerClient = { x: clientX, y: clientY };
  }
  if (isAnyModalOpen()) {
    forceRestoreCursorForModals();
    return;
  }
  if (!cadCrosshairOverlayEl || !isCadCrosshairToolActive()) {
    workspaceEl.classList.remove("cad-crosshair-active");
    setHudHoverState(false);
    if (cadCrosshairOverlayEl) cadCrosshairOverlayEl.classList.add("hidden");
    return;
  }
  const px = typeof clientX === "number" ? clientX : lastKnownPointerClient.x;
  const py = typeof clientY === "number" ? clientY : lastKnownPointerClient.y;
  const overHud = (targetEl && isPointerOverFloatingHud(targetEl)) || isPointOverFloatingHudBounds(px, py);
  if (overHud) {
    setHudHoverState(true);
    return;
  }
  setHudHoverState(false);
  if (typeof px !== "number" || typeof py !== "number") return;
  const x = Math.round(px);
  const y = Math.round(py);
  cadCrosshairHEl.style.transform = `translate3d(0px, ${y}px, 0px)`;
  cadCrosshairVEl.style.transform = `translate3d(${x}px, 0px, 0px)`;
  cadCrosshairCenterBoxEl.style.transform = `translate3d(${x}px, ${y}px, 0px) translate(-50%, -50%)`;
  if (isPointInsideWorkspace(px, py)) {
    cadCrosshairOverlayEl.classList.remove("hidden");
  } else {
    cadCrosshairOverlayEl.classList.add("hidden");
  }
}

function updateCadCrosshairMode() {
  if (isAnyModalOpen()) {
    forceRestoreCursorForModals();
    return;
  }
  document.body.style.cursor = "";
  workspaceEl.style.cursor = "";
  const active = isCadCrosshairToolActive();
  workspaceEl.classList.toggle("cad-crosshair-active", active);
  if (!active) {
    setHudHoverState(false);
    if (cadCrosshairOverlayEl) cadCrosshairOverlayEl.classList.add("hidden");
    return;
  }
  if (lastKnownPointerClient.x !== null && lastKnownPointerClient.y !== null) {
    const hoveredEl = document.elementFromPoint(lastKnownPointerClient.x, lastKnownPointerClient.y);
    if ((hoveredEl && isPointerOverFloatingHud(hoveredEl)) || isPointOverFloatingHudBounds(lastKnownPointerClient.x, lastKnownPointerClient.y)) {
      setHudHoverState(true);
      return;
    }
    setHudHoverState(false);
    if (isPointInsideWorkspace(lastKnownPointerClient.x, lastKnownPointerClient.y)) {
      updateCadCrosshairPosition(lastKnownPointerClient.x, lastKnownPointerClient.y, hoveredEl);
    } else if (cadCrosshairOverlayEl) {
      cadCrosshairOverlayEl.classList.add("hidden");
    }
  }
}

document.addEventListener("pointermove", (e) => {
  if (e.pointerType === "pen") {
    lastStylusActivityTime = Date.now();
    if (state.lastPointerType !== "pen") {
      state.lastPointerType = "pen";
      updateCadCrosshairMode();
    }
    return;
  }
  if (e.pointerType === "mouse") {
    if (state.lastPointerType !== "mouse") {
      state.lastPointerType = "mouse";
      updateCadCrosshairMode();
    }
    lastKnownPointerClient = { x: e.clientX, y: e.clientY };
    if (isAnyModalOpen()) {
      forceRestoreCursorForModals();
      return;
    }
    if (isPointerOverFloatingHud(e.target) || isPointOverFloatingHudBounds(e.clientX, e.clientY)) {
      setHudHoverState(true);
      return;
    }
    setHudHoverState(false);
    if (isCadCrosshairToolActive() && isPointInsideWorkspace(e.clientX, e.clientY)) {
      updateCadCrosshairPosition(e.clientX, e.clientY, e.target);
    } else if (cadCrosshairOverlayEl && !isPointInsideWorkspace(e.clientX, e.clientY)) {
      cadCrosshairOverlayEl.classList.add("hidden");
    }
  }
}, true);

[wireFloatingBarEl, zoomHudBarEl, document.getElementById("aiRegionBanner")].forEach(el => {
  if (!el) return;
  ["pointerenter", "pointerover", "pointerdown", "pointermove", "pointerup", "click", "touchstart"].forEach(evtName => {
    el.addEventListener(evtName, (ev) => {
      ev.stopPropagation();
      if (typeof ev.clientX === "number" && typeof ev.clientY === "number") {
        lastKnownPointerClient = { x: ev.clientX, y: ev.clientY };
      }
      if (evtName === "pointerenter" || evtName === "pointerover" || evtName === "pointermove" || evtName === "pointerdown") {
        setHudHoverState(true);
      } else if (evtName === "pointerup" || evtName === "click") {
        requestAnimationFrame(() => updateCadCrosshairMode());
      }
    });
  });
  el.addEventListener("pointerleave", (ev) => {
    ev.stopPropagation();
    if (typeof ev.clientX === "number" && typeof ev.clientY === "number") {
      lastKnownPointerClient = { x: ev.clientX, y: ev.clientY };
    }
    setHudHoverState(false);
    requestAnimationFrame(() => updateCadCrosshairMode());
  });
});

function isTouchBlockedByPalmGuard(e) {
  if (e.pointerType !== "touch") return false;
  if (state.inputMode === "pen" || state.palmRejection) {
    return activePointers.size < 2;
  }
  if (Date.now() - lastStylusActivityTime < 2500 && activePointers.size < 2) {
    return true;
  }
  return false;
}

function positionWireFloatingBarNearPoint(normPt) {
  if (!wireFloatingBarEl) return;
  const wsRect = workspaceEl.getBoundingClientRect();
  if (!wsRect.width || !wsRect.height) return;

  const barW = wireFloatingBarEl.offsetWidth || 275;
  const barH = wireFloatingBarEl.offsetHeight || 175;
  let left = 16;
  let top = 16;

  if (normPt) {
    const overlay = document.getElementById("overlayRenderCanvas");
    const rect = overlay ? overlay.getBoundingClientRect() : null;
    if (rect && rect.width && rect.height) {
      const clickWsX = (rect.left - wsRect.left) + normPt.x * rect.width;
      const clickWsY = (rect.top - wsRect.top) + normPt.y * rect.height;
      const offset = 32;

      left = clickWsX + offset;
      top = clickWsY + offset;

      if (left + barW > wsRect.width - 16) {
        left = clickWsX - barW - offset;
      }
      if (top + barH > wsRect.height - 16) {
        top = clickWsY - barH - offset;
      }
    }
  }

  left = Math.max(16, Math.min(wsRect.width - barW - 16, left));
  top = Math.max(52, Math.min(wsRect.height - barH - 16, top));

  wireFloatingBarEl.style.left = `${Math.round(left)}px`;
  wireFloatingBarEl.style.top = `${Math.round(top)}px`;
}

function hideWireFloatingBar() {
  wireFloatingBarEl.classList.add("hidden");
  setHudHoverState(false);
  document.getElementById("wireHorizontalControls").classList.remove("hidden");
  document.getElementById("verticalRiserControls").classList.add("hidden");
  document.getElementById("wireFloatingModeTitle").innerHTML = `<span>〰️</span> เดินสายแนวราบ`;
}

function resetRoutingState() {
  state.routingPhase = "idle";
  state.activeWirePoints = [];
  state.lockedHorizontalMeters = 0;
  state.riserAnchorNorm = null;
  state.riserCurrentNorm = null;
  state.isDraggingRiser = false;
  state.pointerDownNorm = null;
  state.pointerDownClient = null;
  state.isDraggingSegment = false;
  state.aiRegionMode = null;
  state.aiRegionStartNorm = null;
  state.aiRegionCurrentNorm = null;
  state.aiRegionPolygonPoints = [];
  state.isDrawingFreehandZone = false;
  hideWireFloatingBar();
  updateCadCrosshairMode();
  renderOverlay();
}

function syncRiserDirectionButtons() {
  const isUp = state.riserDir === "↑";
  document.getElementById("btnRiserDirUp").className = isUp
    ? "px-2 py-1.5 rounded-lg bg-sky-600 text-white text-[11px] font-bold flex items-center justify-center gap-1"
    : "px-2 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold flex items-center justify-center gap-1";
  document.getElementById("btnRiserDirDown").className = !isUp
    ? "px-2 py-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center gap-1"
    : "px-2 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold flex items-center justify-center gap-1";
  document.getElementById("wireFloatingModeTitle").innerHTML =
    `<span>↕️</span> เดินสายแนวดิ่ง (${isUp ? "↑ 立上" : "↓ 立下"})`;
}

function enterVerticalRiserPhase(anchorNorm, dir = "↑", attachedWirePoints = []) {
  const presetInput = document.getElementById("quickVerticalPresetInput");
  const rawVal = parseFloat(presetInput?.value);
  const currentVal = (!Number.isNaN(rawVal) && rawVal > 0) ? rawVal : 3.0;

  state.routingPhase = "vertical";
  state.activeWirePoints = attachedWirePoints.length >= 2 ? [...attachedWirePoints] : [];
  state.lockedHorizontalMeters = state.activeWirePoints.length >= 2
    ? calcPolylineHorizontalMeters(state.activeWirePoints)
    : 0;
  state.riserAnchorNorm = { ...anchorNorm };
  state.riserCurrentNorm = { ...anchorNorm };
  state.riserDir = dir;
  state.riserMeters = currentVal;
  state.isDraggingRiser = false;

  if (presetInput) presetInput.value = currentVal.toFixed(1);
  document.getElementById("wireHorizontalControls").classList.add("hidden");
  document.getElementById("verticalRiserControls").classList.remove("hidden");
  syncRiserDirectionButtons();
  wireFloatingBarEl.classList.remove("hidden");
  positionWireFloatingBarNearPoint(anchorNorm);
  updateCadCrosshairMode();
  renderOverlay();
}

function commitWireItem(args) {
  guardFloorBeforeSave(() => commitWireItemNow(args));
}

function commitWireItemNow({ points, horizontalLength = 0, verticalLength = 0, verticalDir = "↑" }) {
  const pdf = getActivePdf();
  if (!pdf || !Array.isArray(points) || points.length < 2) return;

  const isRack = state.tool === "rack";
  let newItem;

  if (isRack) {
    const rackSpec = document.getElementById("selectRackSpec")?.value || "CR-200";
    const rackCount = Math.max(1, parseInt(document.getElementById("inputRackCount")?.value || "1", 10));
    const fittingName = document.getElementById("selectRackFitting")?.value || "";
    const fittingQty = fittingName
      ? Math.max(0, parseInt(document.getElementById("inputRackFittingQty")?.value || "0", 10))
      : 0;

    newItem = {
      id: `rack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "rack",
      system: state.project.activeSystem,
      pdfId: pdf.id,
      page: state.project.activePage,
      points: points.map(p => ({ x: p.x, y: p.y })),
      rackSpec,
      rackCount,
      fittingName,
      fittingQty,
      horizontalLength: Number(Number(horizontalLength || 0).toFixed(2)),
      verticalLength: Number(Number(verticalLength || 0).toFixed(2)),
      verticalDir: verticalDir || "↑",
      color: state.selectedColor,
      area: { ...state.project.activeArea },
      createdByUid: getActiveUserId(),
      createdByName: state.userName
    };
  } else {
    if (!state.confirmedWirePreset) {
      showToast("กรุณากด \"✔ ตั้งเป็นสายหลัก\" ก่อนบันทึกเส้นเดินสาย", "warn");
      return;
    }
    const wireSideType = document.getElementById("selectWireSideType")?.value || "一般";
    const circuitName = toHalfWidthKatakana(document.getElementById("inputWireCircuitName")?.value || "");
    const wireType = state.confirmedWirePreset.wireType;
    const wireSize = state.confirmedWirePreset.wireSize;
    const wireCount = state.confirmedWirePreset.wireCount;
    const extraWires = (state.extraWiresBuffer || []).map(ew => ({ ...ew }));
    const wiringMethod = state.confirmedWirePreset.wiringMethod || document.getElementById("selectWiringMethod")?.value || "ｺ";
    const conduitMethod = state.confirmedWirePreset.conduitMethod || document.getElementById("selectConduitMethod")?.value || "ｲ";
    const noConduit = isConduitlessWiringMethod(wiringMethod);
    const conduitType = noConduit ? "" : (state.confirmedWirePreset.conduitType || document.getElementById("selectConduitType")?.value || "E19");
    const conduitCount = noConduit ? 0 : Math.max(1, Number(state.confirmedWirePreset.conduitCount || parseInt(document.getElementById("inputConduitCount")?.value || "1", 10) || 1));

    newItem = {
      id: `wire_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "wire",
      system: state.project.activeSystem,
      pdfId: pdf.id,
      page: state.project.activePage,
      points: points.map(p => ({ x: p.x, y: p.y })),
      wireSideType,
      circuitName,
      wireType,
      wireSize,
      wireCount,
      extraWires,
      wiringMethod,
      conduitMethod,
      conduitType,
      conduitCount,
      horizontalLength: Number(Number(horizontalLength || 0).toFixed(2)),
      verticalLength: Number(Number(verticalLength || 0).toFixed(2)),
      verticalDir: verticalDir || "↑",
      color: state.selectedColor,
      area: { ...state.project.activeArea },
      createdByUid: getActiveUserId(),
      createdByName: state.userName
    };
  }

  pushUndoSnapshot(isRack ? "เพิ่มราง CR/RW" : "เพิ่มเส้นสายไฟ");
  state.project.items.push(newItem);
  state.selectedItemId = newItem.id;
  updateSelectedItemInspector();
  renderOverlay();
  renderPageItemsSidebar();
  triggerAutoSave(newItem);
  showToast(isRack ? "บันทึกรายการ ราง CR/RW (ｹｰﾌﾞﾙﾗｯｸ/ﾚｰｽｳｪｲ) เรียบร้อย" : "บันทึกรายการเดินสาย/ท่อเรียบร้อย (พร้อมลากเส้นถัดไปได้ทันที)", "success");
}

function finishHorizontalWireOnly() {
  if (state.routingPhase !== "horizontal") return;
  if (state.activeWirePoints.length < 2) {
    showToast("กรุณาคลิกจุดเดินสายอย่างน้อย 2 จุดก่อนกดจบแนวราบ", "warn");
    return;
  }
  const pts = [...state.activeWirePoints];
  const hMeters = calcPolylineHorizontalMeters(pts);
  commitWireItem({
    points: pts,
    horizontalLength: hMeters,
    verticalLength: 0,
    verticalDir: "↑"
  });
  resetRoutingState();
}

function commitCurrentVerticalRiser() {
  if (state.routingPhase !== "vertical" || !state.riserAnchorNorm) return;
  const presetInput = document.getElementById("quickVerticalPresetInput");
  const finalMeters = Math.max(0.1, parseFloat(presetInput?.value || String(state.riserMeters)) || 3.0);
  const anchor = { ...state.riserAnchorNorm };
  const points = state.activeWirePoints.length >= 2
    ? [...state.activeWirePoints]
    : [anchor, { x: anchor.x, y: anchor.y }];

  commitWireItem({
    points,
    horizontalLength: state.lockedHorizontalMeters,
    verticalLength: Number(finalMeters.toFixed(2)),
    verticalDir: state.riserDir
  });
  resetRoutingState();
}

function getOrthoSnappedPoint(anchorPt, targetPt) {
  if (!anchorPt || !targetPt) return targetPt;
  if (!state.orthoLock && !state.shiftKeyDown) return targetPt;
  const pdf = getActivePdf();
  const aspect = pdf && pdf.pagePtHeight ? (pdf.pagePtWidth / pdf.pagePtHeight) : 1.414;
  const dx = (targetPt.x - anchorPt.x) * aspect;
  const dy = (targetPt.y - anchorPt.y);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return { x: targetPt.x, y: anchorPt.y };
  } else {
    return { x: anchorPt.x, y: targetPt.y };
  }
}

workspaceEl.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (state.aiRegionMode && state.aiZoneShape === "poly" && state.aiRegionPolygonPoints.length >= 3) {
    finalizePolygonZoneSelection();
    return;
  }
  if (state.routingPhase === "vertical") {
    commitCurrentVerticalRiser();
    return;
  }
  if (state.routingPhase === "horizontal") {
    if (state.activeWirePoints.length >= 2) {
      finishHorizontalWireOnly();
    } else {
      resetRoutingState();
    }
  }
});

workspaceEl.addEventListener("pointerdown", (e) => {
  if (isAnyModalOpen() || (e.target && e.target.closest('[id^="modal"]'))) {
    activePointers.clear();
    initialPinchDist = 0;
    lastPanCenter = null;
    forceRestoreCursorForModals();
    return;
  }
  if (isPointerOverFloatingHud(e.target) || isPointOverFloatingHudBounds(e.clientX, e.clientY)) {
    setHudHoverState(true);
    return;
  }
  if (e.pointerType === "pen") {
    lastStylusActivityTime = Date.now();
    state.lastPointerType = "pen";
    updateCadCrosshairMode();
  } else if (e.pointerType === "mouse") {
    state.lastPointerType = "mouse";
    updateCadCrosshairMode();
  }
  if (isCadCrosshairToolActive()) {
    updateCadCrosshairPosition(e.clientX, e.clientY);
  }
  if (e.pointerType === "touch") {
    if (state.lastPointerType !== "touch") {
      state.lastPointerType = "touch";
      updateCadCrosshairMode();
    }
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (activePointers.size === 2) {
      const pts = [...activePointers.values()];
      initialPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      initialPinchZoom = state.zoom;
      lastPanCenter = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      state.pointerDownNorm = null;
      state.isDraggingSegment = false;
      state.isDraggingRiser = false;
      return;
    }
    if (isTouchBlockedByPalmGuard(e)) {
      return;
    }
  } else {
    if (e.button === 2) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  }

  if (e.pointerType !== "touch") {
    try { workspaceEl.setPointerCapture(e.pointerId); } catch (_) {}
  }

  // Middle mouse button always pans
  if (e.button === 1) {
    lastPanCenter = { x: e.clientX, y: e.clientY };
    return;
  }

  const pdf = getActivePdf();
  if (!pdf) return;
  const norm = getNormalizedCoords(e.clientX, e.clientY);

  // AI Region Selection (Rectangle with Resize/Move Handles / Polygon / Freehand Lasso)
  if (state.aiRegionMode) {
    if (state.aiRegionDraftBox) {
      const hitHandle = hitTestAiDraftBox(norm, state.aiRegionDraftBox);
      if (hitHandle) {
        state.aiRegionActiveHandle = hitHandle;
        state.aiRegionDragOrigin = {
          mouseNorm: { ...norm },
          box: JSON.parse(JSON.stringify(state.aiRegionDraftBox))
        };
        return;
      }
      // Clicked outside existing draft box -> start fresh selection
      state.aiRegionDraftBox = null;
      updateAiRegionBannerControls();
    }

    if (state.aiZoneShape === "rect") {
      state.aiRegionStartNorm = norm;
      state.aiRegionCurrentNorm = norm;
      updateAiRegionDimBadge(null);
      renderOverlay();
    } else if (state.aiZoneShape === "lasso") {
      state.isDrawingFreehandZone = true;
      state.aiRegionPolygonPoints = [norm];
      updateAiRegionDimBadge(null);
      renderOverlay();
    } else if (state.aiZoneShape === "poly") {
      const pts = state.aiRegionPolygonPoints;
      if (pts.length >= 3) {
        const overlay = document.getElementById("overlayRenderCanvas");
        const rect = overlay ? overlay.getBoundingClientRect() : { width: 1000, height: 1000 };
        const distStartPx = Math.hypot((norm.x - pts[0].x) * rect.width, (norm.y - pts[0].y) * rect.height);
        if (distStartPx <= 16) {
          finalizePolygonZoneSelection();
          return;
        }
      }
      pts.push(norm);
      updatePolyZoneButtons();
      if (pts.length >= 3) updateAiRegionDimBadge(getPolygonBoundingBox(pts));
      renderOverlay();
    }
    return;
  }

  if (state.calibrating2Pt) {
    state.calibPoints.push(norm);
    renderOverlay();
    if (state.calibPoints.length === 2) {
      const [p1, p2] = state.calibPoints;
      state.calibrating2Pt = false;
      state.calibPoints = [];
      document.getElementById("btnCalibrate2Pt").classList.remove("bg-amber-500", "text-slate-950");
      updateCadCrosshairMode();

      const ptW = pdf.pagePtWidth || 841.89;
      const ptH = pdf.pagePtHeight || 595.28;
      const paperMm = Math.hypot((p2.x - p1.x) * ptW, (p2.y - p1.y) * ptH) * (25.4 / 72);
      openScaleModal({
        title: "กำหนดระยะอ้างอิงจริง (2 จุด)",
        desc: "ระบุระยะทางจริงระหว่าง 2 จุดที่เลือกบนแบบแปลน (หน่วย: เมตร)",
        label: "ระยะจริง (เมตร) เช่น 5.0",
        defaultVal: "5.0",
        onConfirm: (realMeters) => {
          if (paperMm > 0 && realMeters > 0) {
            const denom = Number(((realMeters * 1000) / paperMm).toFixed(2));
            setCurrentPageScale(denom);
            showToast(`ตั้งค่าสเกลหน้านี้เป็น 1:${denom} สำเร็จ`, "success");
          }
        }
      });
    }
    return;
  }

  // ==================== SELECT / MOVE TOOL (STRICTLY ITEM SELECTION & MOVEMENT ONLY) ====================
  if (state.tool === "select") {
    const hit = findItemHit(norm, true);
    if (hit) {
      state.selectedItemId = hit.item.id;
      updateSelectedItemInspector();
      renderOverlay();
      renderPageItemsSidebar();

      if (!canModifyItem(hit.item)) {
        showToast("คุณไม่มีสิทธิ์ย้ายรายการที่สร้างโดยสมาชิกอื่น", "warn");
        return;
      }

      if (hit.hitType === "rotate" && hit.item.kind === "count") {
        pushUndoSnapshot("หมุนจุดนับอุปกรณ์");
        state.rotatingCountItemId = hit.item.id;
        workspaceEl.style.cursor = "grabbing";
      } else if (hit.hitType === "tag") {
        pushUndoSnapshot("ย้ายป้าย Tag");
        const basePt = hit.item.kind === "count"
          ? getCountTagAnchor(hit.item)
          : getWireTagAnchor(hit.item);
        state.draggingTagItemId = hit.item.id;
        state.dragTagOffset = {
          x: norm.x - (hit.item.tagX ?? basePt.x),
          y: norm.y - (hit.item.tagY ?? basePt.y)
        };
        workspaceEl.style.cursor = "grabbing";
      } else if (hit.hitType === "marker" && hit.item.kind === "count") {
        pushUndoSnapshot("ย้ายจุดนับอุปกรณ์");
        state.draggingCountItemId = hit.item.id;
        state.dragTagOffset = {
          x: norm.x - hit.item.x,
          y: norm.y - hit.item.y
        };
        workspaceEl.style.cursor = "grabbing";
      } else if ((hit.hitType === "marker" || hit.hitType === "vertex") && (hit.item.kind === "wire" || hit.item.kind === "rack")) {
        pushUndoSnapshot("ปรับตำแหน่งเส้นสาย/ราง");
        state.draggingWireItemId = hit.item.id;
        state.draggingWireVertexIdx = hit.hitType === "vertex" ? hit.vertexIdx : -1;
        state.dragLastNorm = { ...norm };
        workspaceEl.style.cursor = "grabbing";
      }
    } else {
      // Strictly deselect only — do NOT pan the background drawing in Select/Move tool
      state.selectedItemId = null;
      updateSelectedItemInspector();
      renderOverlay();
      renderPageItemsSidebar();
    }
    return;
  }

  if (state.tool === "count") {
    const overlay = document.getElementById("overlayRenderCanvas");
    const dispW = overlay?.getBoundingClientRect().width || 1;
    const metrics = getCalibratedDraftingMetrics(getCurrentPageScale(), state.zoom || 1);
    const exactDotRadiusPx = Math.max(2.5, metrics.countRadius * (dispW / (overlay?.width || 1)));
    const hit = findItemHit(norm, false, exactDotRadiusPx);
    const perClick = Math.max(1, parseInt(document.getElementById("inputCountPerClick")?.value || "1", 10) || 1);
    const eqId = document.getElementById("selectCountEquipment")?.value || "";
    const eq = state.masterDb.catalog.find(c => c.id === eqId) || {
      id: "custom", category: "一般", name: "ｳｫｰﾙｺﾝｾﾝﾄ", spec1: "", spec2: "", spec3: ""
    };

    guardFloorBeforeSave(() => {
    if (hit && hit.item.kind === "count" && hit.item.equipment?.id === eq.id) {
      if (!canModifyItem(hit.item)) {
        showToast("ไม่สามารถเพิ่มจำนวนบนจุดนับของสมาชิกอื่นได้ (คลิกข้างๆ เพื่อสร้างจุดใหม่)", "warn");
        return;
      }
      pushUndoSnapshot(`เพิ่มจำนวน ${eq.name}`);
      hit.item.qty += perClick;
      renderOverlay();
      renderPageItemsSidebar();
      triggerAutoSave(hit.item);
      return;
    }

    pushUndoSnapshot(`นับจุด ${eq.name}`);
    const newItem = {
      id: `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: "count",
      shape: getDefaultCountMarkerShape(),
      rotation: 0,
      system: state.project.activeSystem,
      pdfId: pdf.id,
      page: state.project.activePage,
      x: norm.x,
      y: norm.y,
      qty: perClick,
      color: state.selectedColor,
      equipment: { ...eq },
      area: { ...state.project.activeArea },
      createdByUid: getActiveUserId(),
      createdByName: state.userName
    };
    state.project.items.push(newItem);
    state.selectedItemId = newItem.id;
    updateSelectedItemInspector();
    renderOverlay();
    renderPageItemsSidebar();
    triggerAutoSave(newItem);
    });
    return;
  }

  if ((state.tool === "wire" || state.tool === "riser") && !state.confirmedWirePreset) {
    const autoWt = document.getElementById("selectWireType")?.value || state.masterDb.wireTypes[0] || "VV-F";
    const autoWs = document.getElementById("selectWireSize")?.value || state.masterDb.wireSizes[0] || "1.6-2C";
    const autoWc = Math.max(1, parseInt(document.getElementById("inputWireCount")?.value || "1", 10) || 1);
    const autoWm = document.getElementById("selectWiringMethod")?.value || "ｺ";
    const autoCond = snapshotConduitFromForm(autoWm);
    state.confirmedWirePreset = {
      wireType: autoWt,
      wireSize: autoWs,
      wireCount: autoWc,
      wiringMethod: autoWm,
      conduitMethod: autoCond.conduitMethod,
      conduitType: autoCond.conduitType,
      conduitCount: autoCond.conduitCount
    };
    renderConfirmedWirePresetBox();
  }

  if (state.routingPhase === "vertical") {
    state.pointerDownNorm = norm;
    state.isDraggingRiser = true;
    state.riserCurrentNorm = norm;
    const dyMeters = calcRealMetersBetweenNorm(state.riserAnchorNorm, {
      x: state.riserAnchorNorm.x,
      y: norm.y
    });
    if (Math.abs(dyMeters) >= 0.05) {
      state.riserMeters = Number(Math.abs(dyMeters).toFixed(2));
      document.getElementById("quickVerticalPresetInput").value = state.riserMeters.toFixed(1);
    }
    renderOverlay();
    return;
  }

  if (state.tool === "riser" || (state.tool === "rack" && state.rackInitialMode === "vertical")) {
    state.pointerDownNorm = norm;
    enterVerticalRiserPhase(norm, state.riserDir, []);
    state.isDraggingRiser = true;
    return;
  }

  if (state.tool === "wire" || (state.tool === "rack" && state.rackInitialMode === "horizontal")) {
    const now = Date.now();
    const tapSlopPx = e.pointerType === "pen" || e.pointerType === "touch" ? 32 : 22;
    const isDoubleTap = lastTapPos && (now - lastTapTime < 380) && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < tapSlopPx;
    lastTapTime = now;
    lastTapPos = { x: e.clientX, y: e.clientY };

    if (isDoubleTap && state.routingPhase === "horizontal" && state.activeWirePoints.length >= 2) {
      const lastPt = state.activeWirePoints[state.activeWirePoints.length - 1];
      const prevPt = state.activeWirePoints[state.activeWirePoints.length - 2];
      const overlay = document.getElementById("overlayRenderCanvas");
      const rect = overlay ? overlay.getBoundingClientRect() : { width: 1000, height: 1000 };
      if (Math.hypot((lastPt.x - prevPt.x) * rect.width, (lastPt.y - prevPt.y) * rect.height) < 12) {
        state.activeWirePoints.pop();
      }
      if (state.activeWirePoints.length >= 2) {
        finishHorizontalWireOnly();
      }
      return;
    }

    state.pointerDownNorm = norm;
    state.pointerDownClient = { x: e.clientX, y: e.clientY };
    state.isDraggingSegment = false;

    if (state.routingPhase !== "horizontal" || state.activeWirePoints.length === 0) {
      state.routingPhase = "horizontal";
      state.activeWirePoints = [norm];
      state.lockedHorizontalMeters = 0;
      document.getElementById("wireHorizontalControls").classList.remove("hidden");
      document.getElementById("verticalRiserControls").classList.add("hidden");
      document.getElementById("wireFloatingModeTitle").innerHTML = state.tool === "rack"
        ? `<span>🪜</span> เดินราง CR/RW (水平 แนวราบ)`
        : `<span>〰️</span> เดินสายแนวราบ`;
      wireFloatingBarEl.classList.remove("hidden");
      positionWireFloatingBarNearPoint(norm);
      updateCadCrosshairMode();
      renderOverlay();
    } else {
      const anchor = state.activeWirePoints[state.activeWirePoints.length - 1];
      const snapped = getOrthoSnappedPoint(anchor, norm);
      const overlay = document.getElementById("overlayRenderCanvas");
      const rect = overlay ? overlay.getBoundingClientRect() : { width: 1000, height: 1000 };
      const distScreenPx = Math.hypot((snapped.x - anchor.x) * rect.width, (snapped.y - anchor.y) * rect.height);
      if (distScreenPx >= 4) {
        state.activeWirePoints.push(snapped);
        positionWireFloatingBarNearPoint(snapped);
        renderOverlay();
      }
    }
  }
});

workspaceEl.addEventListener("pointermove", (e) => {
  if (isAnyModalOpen() || (e.target && e.target.closest('[id^="modal"]'))) {
    forceRestoreCursorForModals();
    return;
  }
  if (isCadCrosshairToolActive()) {
    updateCadCrosshairPosition(e.clientX, e.clientY);
  }
  if (e.pointerType === "pen") {
    lastStylusActivityTime = Date.now();
  }
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  }

  // 2-Finger Pinch-to-Zoom & Two-Finger Pan
  if (activePointers.size === 2) {
    const pts = [...activePointers.values()];
    const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    if (initialPinchDist > 0) {
      const newZoom = Math.min(6, Math.max(0.2, initialPinchZoom * (dist / initialPinchDist)));
      const rect = workspaceEl.getBoundingClientRect();
      const cx = center.x - rect.left;
      const cy = center.y - rect.top;
      state.panX = cx - ((cx - state.panX) / state.zoom) * newZoom;
      state.panY = cy - ((cy - state.panY) / state.zoom) * newZoom;
      state.zoom = newZoom;
    }
    if (lastPanCenter) {
      state.panX += center.x - lastPanCenter.x;
      state.panY += center.y - lastPanCenter.y;
    }
    lastPanCenter = center;
    applyCanvasTransform();
    return;
  }

  if (isTouchBlockedByPalmGuard(e)) return;

  const norm = getNormalizedCoords(e.clientX, e.clientY);
  state.mousePosNorm = norm;

  // AI Region Selection Move & Draft Resize/Reposition
  if (state.aiRegionMode) {
    if (state.aiRegionActiveHandle && state.aiRegionDragOrigin && state.aiRegionDraftBox) {
      applyAiDraftBoxTransform(norm);
      updateAiRegionDimBadge(state.aiRegionDraftBox);
      renderOverlay();
      return;
    }
    if (state.aiZoneShape === "rect" && state.aiRegionStartNorm) {
      state.aiRegionCurrentNorm = norm;
      updateAiRegionDimBadge({
        xMin: Math.min(state.aiRegionStartNorm.x, norm.x),
        yMin: Math.min(state.aiRegionStartNorm.y, norm.y),
        xMax: Math.max(state.aiRegionStartNorm.x, norm.x),
        yMax: Math.max(state.aiRegionStartNorm.y, norm.y)
      });
      renderOverlay();
    } else if (state.aiZoneShape === "lasso" && state.isDrawingFreehandZone) {
      const last = state.aiRegionPolygonPoints[state.aiRegionPolygonPoints.length - 1];
      if (!last || Math.hypot(norm.x - last.x, norm.y - last.y) > 0.004) {
        state.aiRegionPolygonPoints.push(norm);
        if (state.aiRegionPolygonPoints.length >= 3) {
          updateAiRegionDimBadge(getPolygonBoundingBox(state.aiRegionPolygonPoints));
        }
        renderOverlay();
      }
    } else if (state.aiZoneShape === "poly" && state.aiRegionPolygonPoints.length > 0) {
      renderOverlay();
    }
    return;
  }

  if (state.routingPhase === "vertical" && state.riserAnchorNorm) {
    if (state.isDraggingRiser && (e.buttons > 0 || e.pointerType === "touch")) {
      state.riserCurrentNorm = norm;
      const dy = norm.y - state.riserAnchorNorm.y;
      if (Math.abs(dy) > 0.004) {
        state.riserDir = dy < 0 ? "↑" : "↓";
        syncRiserDirectionButtons();
      }
      const stretchedMeters = Math.abs(calcRealMetersBetweenNorm(state.riserAnchorNorm, {
        x: state.riserAnchorNorm.x,
        y: norm.y
      }));
      if (stretchedMeters >= 0.05) {
        state.riserMeters = Number(stretchedMeters.toFixed(2));
        document.getElementById("quickVerticalPresetInput").value = state.riserMeters.toFixed(1);
      }
      renderOverlay();
    }
    return;
  }

  if (state.routingPhase === "horizontal" && state.pointerDownClient && activePointers.size === 1 && (e.buttons > 0 || e.pointerType === "touch")) {
    const dragThresholdPx = (e.pointerType === "pen" || e.pointerType === "touch") ? 14 : 6;
    if (Math.hypot(e.clientX - state.pointerDownClient.x, e.clientY - state.pointerDownClient.y) > dragThresholdPx) {
      state.isDraggingSegment = true;
    }
  }

  // Select/Move Tool: Rotate Count Marker
  if (state.tool === "select" && state.rotatingCountItemId) {
    const it = state.project.items.find(i => i.id === state.rotatingCountItemId);
    if (it && it.kind === "count" && canModifyItem(it)) {
      const overlay = document.getElementById("overlayRenderCanvas");
      const rect = overlay ? overlay.getBoundingClientRect() : { width: 1, height: 1 };
      const dx = (norm.x - it.x) * (rect.width || 1);
      const dy = (norm.y - it.y) * (rect.height || 1);
      if (Math.hypot(dx, dy) > 1) {
        const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
        it.rotation = Math.round(deg);
        updateSelectedItemInspector();
        renderOverlay();
      }
    }
    return;
  }

  // Select/Move Tool: Move Tag
  if (state.tool === "select" && state.draggingTagItemId) {
    const it = state.project.items.find(i => i.id === state.draggingTagItemId);
    if (it && canModifyItem(it)) {
      it.tagX = Math.min(1, Math.max(0, norm.x - state.dragTagOffset.x));
      it.tagY = Math.min(1, Math.max(0, norm.y - state.dragTagOffset.y));
      renderOverlay();
    }
    return;
  }

  // Select/Move Tool: Move Count Dot
  if (state.tool === "select" && state.draggingCountItemId) {
    const it = state.project.items.find(i => i.id === state.draggingCountItemId);
    if (it && it.kind === "count" && canModifyItem(it)) {
      const newX = Math.min(1, Math.max(0, norm.x - state.dragTagOffset.x));
      const newY = Math.min(1, Math.max(0, norm.y - state.dragTagOffset.y));
      const dx = newX - it.x;
      const dy = newY - it.y;
      it.x = newX;
      it.y = newY;
      if (typeof it.tagX === "number") it.tagX = Math.min(1, Math.max(0, it.tagX + dx));
      if (typeof it.tagY === "number") it.tagY = Math.min(1, Math.max(0, it.tagY + dy));
      renderOverlay();
    }
    return;
  }

  // Select/Move Tool: Move Wire/Rack Line (Whole Route or Single Vertex)
  if (state.tool === "select" && state.draggingWireItemId && state.dragLastNorm) {
    const it = state.project.items.find(i => i.id === state.draggingWireItemId);
    if (it && (it.kind === "wire" || it.kind === "rack") && Array.isArray(it.points) && canModifyItem(it)) {
      const dx = norm.x - state.dragLastNorm.x;
      const dy = norm.y - state.dragLastNorm.y;
      if (state.draggingWireVertexIdx >= 0 && it.points[state.draggingWireVertexIdx]) {
        it.points[state.draggingWireVertexIdx].x = Math.min(1, Math.max(0, it.points[state.draggingWireVertexIdx].x + dx));
        it.points[state.draggingWireVertexIdx].y = Math.min(1, Math.max(0, it.points[state.draggingWireVertexIdx].y + dy));
        if (it.points.length >= 2) {
          const isPureVertical = it.points.length === 2 &&
            Math.hypot(it.points[1].x - it.points[0].x, it.points[1].y - it.points[0].y) < 0.002 &&
            (it.verticalLength || 0) > 0;
          if (!isPureVertical) {
            it.horizontalLength = calcPolylineHorizontalMeters(it.points);
          }
        }
      } else {
        it.points = it.points.map(p => ({
          x: Math.min(1, Math.max(0, p.x + dx)),
          y: Math.min(1, Math.max(0, p.y + dy))
        }));
        if (typeof it.tagX === "number") it.tagX = Math.min(1, Math.max(0, it.tagX + dx));
        if (typeof it.tagY === "number") it.tagY = Math.min(1, Math.max(0, it.tagY + dy));
      }
      state.dragLastNorm = { ...norm };
      updateSelectedItemInspector();
      renderOverlay();
    }
    return;
  }

  // Select/Move Tool Hover Cursor Feedback (Only movable items show grab/pointer)
  if (state.tool === "select" && !lastPanCenter && activePointers.size === 0) {
    const hoverHit = findItemHit(norm, true);
    if (hoverHit && canModifyItem(hoverHit.item)) {
      workspaceEl.style.cursor = "grab";
    } else if (hoverHit) {
      workspaceEl.style.cursor = "pointer";
    } else {
      workspaceEl.style.cursor = "default";
    }
  }

  // Middle-button pan only
  if (lastPanCenter && activePointers.size === 1) {
    state.panX += e.clientX - lastPanCenter.x;
    state.panY += e.clientY - lastPanCenter.y;
    lastPanCenter = { x: e.clientX, y: e.clientY };
    applyCanvasTransform();
    return;
  }

  if ((state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) || (state.calibrating2Pt && state.calibPoints.length === 1)) {
    renderOverlay();
  }
});

workspaceEl.addEventListener("pointerup", (e) => {
  activePointers.delete(e.pointerId);
  try { workspaceEl.releasePointerCapture(e.pointerId); } catch (_) {}

  if (state.draggingTagItemId) {
    const movedItem = state.project.items.find(i => i.id === state.draggingTagItemId);
    state.draggingTagItemId = null;
    workspaceEl.style.cursor = "default";
    if (movedItem) triggerAutoSave(movedItem);
  }

  if (state.draggingCountItemId) {
    const movedCountItem = state.project.items.find(i => i.id === state.draggingCountItemId);
    state.draggingCountItemId = null;
    workspaceEl.style.cursor = "default";
    if (movedCountItem) triggerAutoSave(movedCountItem);
  }

  if (state.rotatingCountItemId) {
    const rotatedItem = state.project.items.find(i => i.id === state.rotatingCountItemId);
    state.rotatingCountItemId = null;
    workspaceEl.style.cursor = "default";
    renderOverlay();
    if (rotatedItem) triggerAutoSave(rotatedItem);
  }

  if (state.draggingWireItemId) {
    const movedWireItem = state.project.items.find(i => i.id === state.draggingWireItemId);
    state.draggingWireItemId = null;
    state.draggingWireVertexIdx = -1;
    state.dragLastNorm = null;
    workspaceEl.style.cursor = "default";
    renderPageItemsSidebar();
    if (movedWireItem) triggerAutoSave(movedWireItem);
  }

  if (state.isDraggingRiser) {
    state.isDraggingRiser = false;
  }

  if (state.routingPhase === "horizontal" && state.isDraggingSegment && state.activeWirePoints.length > 0) {
    const norm = getNormalizedCoords(e.clientX, e.clientY);
    const anchor = state.activeWirePoints[state.activeWirePoints.length - 1];
    const snapped = getOrthoSnappedPoint(anchor, norm);
    const overlay = document.getElementById("overlayRenderCanvas");
    const rect = overlay ? overlay.getBoundingClientRect() : { width: 1000, height: 1000 };
    const distScreenPx = Math.hypot((snapped.x - anchor.x) * rect.width, (snapped.y - anchor.y) * rect.height);
    if (distScreenPx >= 8) {
      state.activeWirePoints.push(snapped);
      positionWireFloatingBarNearPoint(snapped);
      renderOverlay();
    }
  }
  state.isDraggingSegment = false;
  state.pointerDownClient = null;

  // Complete AI Region Selection or Draft Handle Drag
  if (state.aiRegionMode) {
    if (state.aiRegionActiveHandle) {
      state.aiRegionActiveHandle = null;
      state.aiRegionDragOrigin = null;
      renderOverlay();
      return;
    }
    if (state.aiZoneShape === "rect" && state.aiRegionStartNorm && state.aiRegionCurrentNorm) {
      const box = {
        xMin: Math.min(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
        yMin: Math.min(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y),
        xMax: Math.max(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
        yMax: Math.max(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y)
      };
      state.aiRegionStartNorm = null;
      state.aiRegionCurrentNorm = null;
      if ((box.xMax - box.xMin) < 0.008 || (box.yMax - box.yMin) < 0.008) {
        renderOverlay();
        showToast("กรอบที่ลากเล็กเกินไป กรุณาลากคลุมพื้นที่ให้กว้างขึ้น", "warn");
        return;
      }
      // Enter adjustable draft mode so user can fine-tune handles or confirm immediately
      state.aiRegionDraftBox = box;
      updateAiRegionDimBadge(box);
      updateAiRegionBannerControls();
      renderOverlay();
      return;
    } else if (state.aiZoneShape === "lasso" && state.isDrawingFreehandZone) {
      state.isDrawingFreehandZone = false;
      const pts = [...state.aiRegionPolygonPoints];
      if (pts.length < 3) {
        state.aiRegionPolygonPoints = [];
        renderOverlay();
        showToast("กรุณาวาดเส้นล้อมพื้นที่ให้ครบเป็นวงปิด", "warn");
        return;
      }
      const box = getPolygonBoundingBox(pts);
      if ((box.xMax - box.xMin) < 0.008 || (box.yMax - box.yMin) < 0.008) {
        state.aiRegionPolygonPoints = [];
        renderOverlay();
        showToast("พื้นที่ที่วาดเล็กเกินไป กรุณาวาดให้กว้างขึ้น", "warn");
        return;
      }
      state.aiRegionDraftBox = box;
      updateAiRegionDimBadge(box);
      updateAiRegionBannerControls();
      renderOverlay();
      return;
    }
  }

  if (activePointers.size < 2) {
    initialPinchDist = 0;
  }
  if (activePointers.size === 0) {
    lastPanCenter = null;
  }
  updateCadCrosshairMode();
});

workspaceEl.addEventListener("pointercancel", (e) => {
  activePointers.delete(e.pointerId);
  state.draggingTagItemId = null;
  state.draggingCountItemId = null;
  state.rotatingCountItemId = null;
  state.draggingWireItemId = null;
  state.draggingWireVertexIdx = -1;
  state.dragLastNorm = null;
  state.isDraggingRiser = false;
  state.isDraggingSegment = false;
  state.pointerDownClient = null;
  state.isDrawingFreehandZone = false;
  if (state.aiRegionMode && state.aiRegionStartNorm) {
    state.aiRegionStartNorm = null;
    state.aiRegionCurrentNorm = null;
    renderOverlay();
  }
  if (activePointers.size < 2) {
    initialPinchDist = 0;
    lastPanCenter = null;
  }
  updateCadCrosshairMode();
});

workspaceEl.addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = workspaceEl.getBoundingClientRect();
  const cx = e.clientX - rect.left;
  const cy = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.12 : 0.89;
  const newZoom = Math.min(6, Math.max(0.2, state.zoom * factor));
  state.panX = cx - ((cx - state.panX) / state.zoom) * newZoom;
  state.panY = cy - ((cy - state.panY) / state.zoom) * newZoom;
  state.zoom = newZoom;
  applyCanvasTransform();
}, { passive: false });

window.addEventListener("keydown", (e) => {
  const tag = (e.target?.tagName || "").toUpperCase();
  const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

  if (e.key === "Shift") {
    state.shiftKeyDown = true;
    if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) renderOverlay();
  }

  if (isTyping) return;

  if (state.aiRegionMode) {
    if (e.key === "Escape") {
      e.preventDefault();
      exitAiRegionSelectionMode();
      return;
    }
    if (e.key === "Enter" && state.aiRegionDraftBox) {
      e.preventDefault();
      dispatchCompletedAiZone(state.aiRegionDraftBox);
      return;
    }
    if (state.aiZoneShape === "poly") {
      if (e.key === "Enter" && state.aiRegionPolygonPoints.length >= 3) {
        e.preventDefault();
        finalizePolygonZoneSelection();
        return;
      }
      if (e.key === "Backspace" && state.aiRegionPolygonPoints.length > 0) {
        e.preventDefault();
        state.aiRegionPolygonPoints.pop();
        updatePolyZoneButtons();
        renderOverlay();
        return;
      }
    }
  }

  if (state.routingPhase === "vertical") {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCurrentVerticalRiser();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      resetRoutingState();
      return;
    }
  }

  if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) {
    if (e.key === "Enter") {
      e.preventDefault();
      finishHorizontalWireOnly();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      resetRoutingState();
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      document.getElementById("btnWireUndoPoint")?.click();
      return;
    }
  }

  // PDF page navigation (no clash with tool shortcuts)
  if (e.key === "PageUp" || (e.altKey && e.key === "ArrowLeft")) {
    e.preventDefault();
    document.getElementById("btnPrevPage")?.click();
    return;
  }
  if (e.key === "PageDown" || (e.altKey && e.key === "ArrowRight")) {
    e.preventDefault();
    document.getElementById("btnNextPage")?.click();
    return;
  }

  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) {
      e.preventDefault();
      performUndo();
      return;
    }
    if (k === "y" || (k === "z" && e.shiftKey)) {
      e.preventDefault();
      performRedo();
      return;
    }
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "1") document.querySelector('.tool-btn[data-tool="select"]')?.click();
    else if (e.key === "2") document.querySelector('.tool-btn[data-tool="count"]')?.click();
    else if (e.key === "3") document.querySelector('.tool-btn[data-tool="wire"]')?.click();
    else if (e.key === "4") document.querySelector('.tool-btn[data-tool="riser"]')?.click();
    else if (e.key === "5") document.querySelector('.tool-btn[data-tool="rack"]')?.click();
    else if (e.key === "o" || e.key === "O") document.getElementById("btnOrthoLock")?.click();
    else if (e.key === "t" || e.key === "T") toggleAllTags();
    else if (e.key === "e" || e.key === "E") document.getElementById("btnToggleTagCount")?.click();
    else if (e.key === "w" || e.key === "W") document.getElementById("btnToggleTagWire")?.click();
    else if (e.key === "r" || e.key === "R") document.getElementById("btnToggleTagRack")?.click();
  }
  else if (e.key === "Delete" || (e.key === "Backspace" && state.routingPhase === "idle")) {
    if (state.checkedItemIds.size > 0) {
      e.preventDefault();
      deleteCheckedItems();
    } else if (state.selectedItemId) {
      e.preventDefault();
      deleteSingleSelectedItem();
    }
  }
});

window.addEventListener("keyup", (e) => {
  if (e.key === "Shift") {
    state.shiftKeyDown = false;
    if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) renderOverlay();
  }
});

function renderPageItemsSidebar() {
  const pdf = getActivePdf();
  const container = document.getElementById("pageItemsList");
  const badge = document.getElementById("rightSidebarCountBadge");
  if (!pdf) {
    badge.textContent = "0";
    container.innerHTML = `<div class="text-center text-slate-500 py-6 text-[11px]">ยังไม่มีรายการถอดแบบในหน้านี้</div>`;
    return;
  }
  const pageItems = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage
  );
  badge.textContent = String(pageItems.length);

  const checkedInPage = pageItems.filter(it => state.checkedItemIds.has(it.id)).length;
  document.getElementById("checkedItemsCount").textContent = String(checkedInPage);
  document.getElementById("chkSelectAllPageItems").checked = pageItems.length > 0 && checkedInPage === pageItems.length;

  const bulkBar = document.getElementById("bulkAreaUpdateBar");
  if (checkedInPage > 0) {
    if (bulkBar.classList.contains("hidden")) {
      populateAreaEditorSelects("bulkEditBuilding", "bulkEditFloor", "bulkEditZone", state.project.activeArea || {});
    }
    bulkBar.classList.remove("hidden");
  } else {
    bulkBar.classList.add("hidden");
  }

  if (pageItems.length === 0) {
    container.innerHTML = `<div class="text-center text-slate-500 py-6 text-[11px]">ยังไม่มีรายการถอดแบบในหน้านี้</div>`;
    return;
  }

  container.innerHTML = pageItems.map(it => {
    const isChecked = state.checkedItemIds.has(it.id);
    const isSel = state.selectedItemId === it.id;
    const canDel = canModifyItem(it);
    const areaTag = [it.area?.building, it.area?.floor, it.area?.zone].filter(Boolean).join("/");
    let title = "";
    if (it.kind === "count") {
      title = `${it.equipment?.name || "อุปกรณ์"} (x${it.qty})`;
    } else if (it.kind === "rack") {
      const rCnt = Math.max(1, Number(it.rackCount || 1));
      const rMult = rCnt > 1 ? `x${rCnt}` : "";
      const fitTxt = it.fittingName && it.fittingQty > 0 ? ` + ${it.fittingName}x${it.fittingQty}` : "";
      title = `🪜 ${it.rackSpec}${rMult} (水平${fmtMeters(it.horizontalLength)}m${it.verticalLength ? ` / 垂直${fmtMeters(it.verticalLength)}m` : ""}${fitTxt})`;
    } else {
      const cPrefix = it.wireSideType === "1次側" ? `[1次側${it.circuitName ? `:${it.circuitName}` : ""}] ` : (it.circuitName ? `[${it.circuitName}] ` : "");
      const cCnt = Math.max(0, Number(it.conduitCount || 0));
      const cSuffix = (cCnt > 0 && it.conduitType) ? ` [${it.conduitType}${cCnt > 1 ? `x${cCnt}` : ""}]` : "";
      title = `${cPrefix}${formatWireBundleLabel(it)}${cSuffix} (${fmtMeters(it.horizontalLength)}m${it.verticalLength ? ` + ${it.verticalDir}${fmtMeters(it.verticalLength)}m` : ""})`;
    }
    return `
      <div class="flex items-center justify-between gap-1.5 p-2 rounded-lg border ${isSel ? "bg-amber-500/15 border-amber-500/50" : "bg-slate-900 border-slate-800"}">
        <input type="checkbox" data-chkitem="${it.id}" ${isChecked ? "checked" : ""} class="rounded bg-slate-800 border-slate-600 text-amber-500 cursor-pointer shrink-0" />
        <div data-focusitem="${it.id}" class="min-w-0 flex-1 cursor-pointer">
          <div class="flex items-center gap-1.5">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${hexToRgba(it.color, 0.80)}"></span>
            <span class="font-bold text-slate-200 truncate font-gothic">${escapeHtml(title)}</span>
          </div>
          <div class="text-[10px] text-slate-400 truncate">${escapeHtml(it.system)}${areaTag ? ` • <span class="text-sky-300">${escapeHtml(areaTag)}</span>` : ""} • ${escapeHtml(it.createdByName || "คุณ")}</div>
        </div>
        ${canDel ? `<button data-delrowitem="${it.id}" class="p-1 rounded hover:bg-rose-900/60 text-rose-400 shrink-0" title="ลบรายการนี้">🗑️</button>` : ""}
      </div>
    `;
  }).join("");
}

document.getElementById("btnApplyBulkAreaUpdate").addEventListener("click", () => {
  if (state.checkedItemIds.size === 0) return;
  const newArea = {
    building: document.getElementById("bulkEditBuilding").value,
    floor: document.getElementById("bulkEditFloor").value,
    zone: document.getElementById("bulkEditZone").value
  };
  pushUndoSnapshot("ย้ายพื้นที่รายการที่เลือก");
  let updatedCount = 0;
  for (const it of state.project.items) {
    if (state.checkedItemIds.has(it.id) && canModifyItem(it)) {
      it.area = { ...newArea };
      updatedCount++;
      if (state.roomId && fbDb) syncSingleItemToRoom(it);
    }
  }
  updateSelectedItemInspector();
  renderPageItemsSidebar();
  saveProjectToLocalHistory();
  showToast(`อัปเดตพื้นที่ใหม่ให้ ${updatedCount} รายการเรียบร้อยแล้ว`, "success");
});

function deleteCheckedItems() {
  const pdf = getActivePdf();
  if (!pdf) return;
  const toDelete = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage && state.checkedItemIds.has(it.id) && canModifyItem(it)
  );
  if (toDelete.length === 0) {
    showToast("กรุณาติ๊กเลือกรายการที่ต้องการลบก่อน", "warn");
    return;
  }
  openConfirmOrPasswordModal({
    title: "ยืนยันการลบรายการที่เลือก",
    desc: `ต้องการลบรายการที่เลือกจำนวน ${toDelete.length} รายการ ออกจากหน้านี้ใช่หรือไม่?`,
    requirePassword: false,
    onConfirm: () => {
      pushUndoSnapshot(`ลบรายการที่เลือก (${toDelete.length})`);
      const delIds = toDelete.map(it => it.id);
      const delSet = new Set(delIds);
      state.project.items = state.project.items.filter(it => !delSet.has(it.id));
      delIds.forEach(id => state.checkedItemIds.delete(id));
      if (state.selectedItemId && delSet.has(state.selectedItemId)) {
        state.selectedItemId = null;
        updateSelectedItemInspector();
      }
      renderOverlay();
      renderPageItemsSidebar();
      triggerAutoSave(null, delIds);
      showToast(`ลบรายการที่เลือก ${delIds.length} รายการเรียบร้อย`, "info");
    }
  });
}

function deleteSingleSelectedItem() {
  if (!state.selectedItemId) return;
  const item = state.project.items.find(i => i.id === state.selectedItemId);
  if (!item) return;
  if (!canModifyItem(item)) {
    showToast("คุณไม่มีสิทธิ์ลบรายการที่สร้างโดยสมาชิกอื่นในห้องแชร์", "warn");
    return;
  }
  pushUndoSnapshot("ลบรายการที่เลือก");
  const id = item.id;
  state.project.items = state.project.items.filter(i => i.id !== id);
  state.checkedItemIds.delete(id);
  state.selectedItemId = null;
  updateSelectedItemInspector();
  renderOverlay();
  renderPageItemsSidebar();
  triggerAutoSave(null, [id]);
  showToast("ลบรายการที่เลือกเรียบร้อย", "info");
}

document.getElementById("btnDeleteSelectedItem").addEventListener("click", deleteSingleSelectedItem);

document.getElementById("chkSelectAllPageItems").addEventListener("change", (e) => {
  const pdf = getActivePdf();
  if (!pdf) return;
  const pageItems = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage
  );
  if (e.target.checked) {
    pageItems.forEach(it => state.checkedItemIds.add(it.id));
  } else {
    pageItems.forEach(it => state.checkedItemIds.delete(it.id));
  }
  renderPageItemsSidebar();
});

document.getElementById("btnDeleteCheckedItems").addEventListener("click", deleteCheckedItems);

document.getElementById("btnDeleteAllPageItems").addEventListener("click", () => {
  const pdf = getActivePdf();
  if (!pdf) return;
  const deletableItems = state.project.items.filter(
    it => it.pdfId === pdf.id && it.page === state.project.activePage && canModifyItem(it)
  );
  if (deletableItems.length === 0) {
    showToast("ไม่มีรายการที่สามารถลบได้ในหน้านี้", "warn");
    return;
  }
  openConfirmOrPasswordModal({
    title: "ยืนยันการลบรายการทั้งหมดในหน้านี้",
    desc: `ต้องการลบรายการทั้งหมดจำนวน ${deletableItems.length} รายการ ในหน้า ${state.project.activePage} ใช่หรือไม่?`,
    requirePassword: false,
    onConfirm: () => {
      pushUndoSnapshot(`ลบทั้งหมดในหน้า (${deletableItems.length})`);
      const delIds = deletableItems.map(it => it.id);
      const delSet = new Set(delIds);
      state.project.items = state.project.items.filter(it => !delSet.has(it.id));
      delIds.forEach(id => state.checkedItemIds.delete(id));
      if (state.selectedItemId && delSet.has(state.selectedItemId)) {
        state.selectedItemId = null;
        updateSelectedItemInspector();
      }
      renderOverlay();
      renderPageItemsSidebar();
      triggerAutoSave(null, delIds);
      showToast(`ลบรายการทั้งหมดในหน้านี้ (${delIds.length} รายการ) เรียบร้อย`, "info");
    }
  });
});

document.getElementById("pageItemsList").addEventListener("change", (e) => {
  const chk = e.target.closest("[data-chkitem]");
  if (!chk) return;
  const id = chk.dataset.chkitem;
  if (chk.checked) state.checkedItemIds.add(id);
  else state.checkedItemIds.delete(id);
  renderPageItemsSidebar();
});

document.getElementById("pageItemsList").addEventListener("click", (e) => {
  const delBtn = e.target.closest("[data-delrowitem]");
  if (delBtn) {
    const id = delBtn.dataset.delrowitem;
    const item = state.project.items.find(i => i.id === id);
    if (!item || !canModifyItem(item)) return;
    pushUndoSnapshot("ลบรายการ");
    state.project.items = state.project.items.filter(i => i.id !== id);
    state.checkedItemIds.delete(id);
    if (state.selectedItemId === id) {
      state.selectedItemId = null;
      updateSelectedItemInspector();
    }
    renderOverlay();
    renderPageItemsSidebar();
    triggerAutoSave(null, [id]);
    return;
  }

  const focusEl = e.target.closest("[data-focusitem]");
  if (focusEl) {
    state.selectedItemId = focusEl.dataset.focusitem;
    updateSelectedItemInspector();
    renderOverlay();
    renderPageItemsSidebar();
  }
});

// ==================== 11. HIROISHO SUMMARY, EXCEL (.xlsx) & NON-FLATTEN PDF ====================
// ลำดับชั้น: ﾋﾟｯﾄ → 地下 → 1F, 2F, ... → PH/PS/RF → ชั้นที่อ่านไม่ชัด
function floorOrderKey(floorRaw) {
  const s = String(floorRaw || "")
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, "")
    .toLowerCase();
  if (!s) return [5, 0];
  if (/^(ﾋﾟｯﾄ|ピット|pit|基礎|地下|地階)/.test(s)) return [0, 0];
  const basement = s.match(/^b(\d+)/);
  if (basement) return [1, -Number(basement[1])];
  const numbered = s.match(/(\d+)/);
  if (numbered) return [2, Number(numbered[1])];
  if (/^(rf|屋上|ph|pf|ps|塔屋)/.test(s)) return [3, 0];
  return [4, 0];
}

function compareTakeoffRows(a, b) {
  const cmpText = (x, y) => String(x || "").localeCompare(String(y || ""), "ja");
  const [rankA, numA] = floorOrderKey(a.floor);
  const [rankB, numB] = floorOrderKey(b.floor);
  return cmpText(a.building, b.building)
    || rankA - rankB
    || numA - numB
    || cmpText(a.floor, b.floor)
    || cmpText(a.zone, b.zone)
    || String(a.pageLabel || "").localeCompare(String(b.pageLabel || ""), "ja", { numeric: true });
}

const HIROISHO_ALL_PAGES = "__ALL_PAGES__";

// หน้า PDF ของรายการ: ใช้แยกยอดในตาราง 拾い書 ตามหน้า
function hiroishoPageMeta(pdfId, page) {
  const pdf = state.project.pdfs.find(p => p.id === pdfId);
  const num = Number(page || 0);
  const pdfName = pdf ? String(pdf.name || "").replace(/\.pdf$/i, "") : "";
  return {
    key: `${pdfId || ""}::${num}`,
    label: pdfName ? `${pdfName} · หน้า ${num || "-"}` : `หน้า ${num || "-"}`
  };
}

function collectHiroishoPages() {
  const map = new Map();
  for (const it of state.project.items) {
    const meta = hiroishoPageMeta(it.pdfId, it.page);
    if (!map.has(meta.key)) map.set(meta.key, meta);
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, "ja", { numeric: true }));
}

function getHiroishoPageFilter() {
  const sel = document.getElementById("selectHiroishoPageFilter");
  return sel && sel.value ? sel.value : HIROISHO_ALL_PAGES;
}

function getHiroishoPageFilterLabel() {
  const sel = document.getElementById("selectHiroishoPageFilter");
  if (!sel || !sel.value || sel.value === HIROISHO_ALL_PAGES) return "ทุกหน้า PDF";
  const opt = [...sel.options].find(o => o.value === sel.value);
  return opt ? opt.textContent.trim() : sel.value;
}

function refreshHiroishoPageFilter() {
  const sel = document.getElementById("selectHiroishoPageFilter");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = `<option value="${HIROISHO_ALL_PAGES}">ทุกหน้า PDF</option>` +
    collectHiroishoPages().map(p => `<option value="${escapeHtml(p.key)}">${escapeHtml(p.label)}</option>`).join("");
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
}

// เก็บความยาวของแต่ละรายการไว้ เพื่อทำช่องยอดรวมเป็นสูตรบวกใน Excel
function addLengthParts(rec, it) {
  const hLen = Number(it.horizontalLength || 0);
  const vLen = Number(it.verticalLength || 0);
  rec.horizParts.push(hLen);
  rec.vertParts.push(vLen);
  if (vLen > 0) rec.riserParts.push(1);
}

function buildHiroishoSummaries(systemFilter = "__ALL__", pageFilter = HIROISHO_ALL_PAGES) {
  const countMap = new Map();
  const wireMap = new Map();
  const rackMap = new Map();

  for (const it of state.project.items) {
    if (systemFilter !== "__ALL__" && it.system !== systemFilter) continue;
    const area = it.area || {};
    const areaStr = [area.building, area.floor, area.zone].filter(Boolean).join("/") || "-";
    const loc = { building: area.building || "", floor: area.floor || "", zone: area.zone || "" };
    const pageMeta = hiroishoPageMeta(it.pdfId, it.page);
    if (pageFilter !== HIROISHO_ALL_PAGES && pageMeta.key !== pageFilter) continue;

    if (it.kind === "count") {
      const eq = it.equipment || {};
      const key = `${it.system}||${areaStr}||${pageMeta.key}||${eq.category || ""}||${eq.name || ""}||${eq.spec1 || ""}||${eq.spec2 || ""}||${eq.spec3 || ""}`;
      if (!countMap.has(key)) {
        countMap.set(key, {
          system: it.system,
          areaStr,
          ...loc,
          pageKey: pageMeta.key,
          pageLabel: pageMeta.label,
          category: eq.category || "-",
          name: eq.name || "-",
          spec1: eq.spec1 || "",
          spec2: eq.spec2 || "",
          spec3: eq.spec3 || "",
          parts: [],
          total: 0
        });
      }
      const rec = countMap.get(key);
      const q = Number(it.qty || 1);
      rec.parts.push(q);
      rec.total += q;
    } else if (it.kind === "wire") {
      const wm = it.wiringMethod || "ｺ";
      const cm = it.conduitMethod || "ｲ";
      const noConduit = isConduitlessWiringMethod(wm);
      const cCnt = noConduit ? 0 : Math.max(0, Number(it.conduitCount || 0));
      const conduitLabel = (!noConduit && it.conduitType && cCnt > 0)
        ? `${it.conduitType}${cCnt > 1 ? `x${cCnt}` : ""}`
        : "-";
      const methodLabel = formatWireMethodTag(wm, cm);
      const sideLabel = it.wireSideType === "1次側"
        ? `1次側${it.circuitName ? `(${it.circuitName})` : ""}`
        : (it.circuitName ? `一般(${it.circuitName})` : "一般");

      const bundle = getFullWireBundleSpecs(it);
      const w1 = bundle[0] || { wireType: "VV-F", wireSize: "1.6-2C", wireCount: 1 };
      const w2 = bundle[1] || null;
      const wire1TypeLabel = w1.wireType;
      const wire1SizeLabel = `${w1.wireSize}${w1.wireCount > 1 ? `x${w1.wireCount}` : ""}`;
      const wire2TypeLabel = w2 ? w2.wireType : "-";
      const wire2SizeLabel = w2 ? `${w2.wireSize}${w2.wireCount > 1 ? `x${w2.wireCount}` : ""}` : "-";

      const key = `${it.system}||${sideLabel}||${areaStr}||${pageMeta.key}||${wire1TypeLabel}||${wire1SizeLabel}||${wire2TypeLabel}||${wire2SizeLabel}||${conduitLabel}||${methodLabel}`;
      if (!wireMap.has(key)) {
        wireMap.set(key, {
          system: it.system,
          sideLabel,
          areaStr,
          ...loc,
          pageKey: pageMeta.key,
          pageLabel: pageMeta.label,
          wire1TypeLabel,
          wire1SizeLabel,
          wire2TypeLabel,
          wire2SizeLabel,
          conduitLabel,
          methodLabel,
          horizParts: [],
          vertParts: [],
          riserParts: []
        });
      }
      addLengthParts(wireMap.get(key), it);
    } else if (it.kind === "rack") {
      const rSpec = it.rackSpec || "CR-200";
      const rCnt = Math.max(1, Number(it.rackCount || 1));
      const rackSpecLabel = rCnt > 1 ? `${rSpec}x${rCnt}` : rSpec;
      const fitName = it.fittingName || "";
      const fitQty = fitName ? Math.max(0, Number(it.fittingQty || 0)) : 0;

      const key = `${it.system}||${areaStr}||${pageMeta.key}||${rackSpecLabel}`;
      if (!rackMap.has(key)) {
        rackMap.set(key, {
          system: it.system,
          areaStr,
          ...loc,
          pageKey: pageMeta.key,
          pageLabel: pageMeta.label,
          rackSpecLabel,
          horizParts: [],
          vertParts: [],
          riserParts: [],
          fittings: new Map()
        });
      }
      const rRec = rackMap.get(key);
      addLengthParts(rRec, it);
      if (fitName && fitQty > 0) {
        rRec.fittings.set(fitName, (rRec.fittings.get(fitName) || 0) + fitQty);
      }
    }
  }

  const rackRows = [...rackMap.values()].map(r => ({
    ...r,
    fittingsText: [...r.fittings.entries()].map(([k, q]) => `${k}x${q}`).join(", ") || "-"
  }));

  return {
    countRows: [...countMap.values()].sort(compareTakeoffRows),
    wireRows: [...wireMap.values()].sort(compareTakeoffRows),
    rackRows: rackRows.sort(compareTakeoffRows)
  };
}

function openHiroishoModal() {
  const filterSel = document.getElementById("selectHiroishoSystemFilter");
  const prev = filterSel.value;
  filterSel.innerHTML = `<option value="__ALL__">ทุกระบบงานรวมกัน</option>` +
    state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
  if ([...filterSel.options].some(o => o.value === prev)) filterSel.value = prev;
  refreshHiroishoPageFilter();

  renderHiroishoTables(filterSel.value);
  document.getElementById("modalHiroisho").classList.remove("hidden");
}

// จัดกลุ่มแถวตามหน้า (pdfId+หน้า) เพื่อทำแถวรวม — ไฟล์ต่างกันหรือหน้าต่างกันต้องแยก
function groupHiroishoRowsByPage(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = r.pageKey || r.pageLabel;
    if (!map.has(key)) map.set(key, { label: r.pageLabel, rows: [] });
    map.get(key).rows.push(r);
  }
  return [...map.values()];
}

function hiroishoTotalRow(colspan, label, cellsHtml, isProject = false) {
  const labelClass = isProject ? "text-amber-300 font-bold" : "text-slate-300 font-semibold";
  return `
    <tr class="bg-slate-950/90 border-t border-slate-700">
      <td colspan="${colspan}" class="py-1.5 px-2 text-[11px] ${labelClass}">${escapeHtml(label)}</td>
      ${cellsHtml}
    </tr>`;
}

function sumLengthTotals(rows) {
  return (rows || []).reduce((acc, r) => ({
    h: Number((acc.h + partsTotal(r.horizParts)).toFixed(2)),
    v: Number((acc.v + partsTotal(r.vertParts)).toFixed(2)),
    riser: acc.riser + r.riserParts.length
  }), { h: 0, v: 0, riser: 0 });
}

function hiroishoLengthTotalRows(rows, colspan, trailingHtml = "") {
  const cell = (v, cls) => `<td class="py-1.5 px-2 text-right font-mono font-bold ${cls}">${v}</td>`;
  const rowCells = r => cell(fmtMeters(r.h), "text-emerald-400") + cell(fmtMeters(r.v), "text-sky-400") + cell(r.riser, "text-slate-300") + trailingHtml;
  return groupHiroishoRowsByPage(rows)
    .map(g => hiroishoTotalRow(colspan, `รวม ${g.label}`, rowCells(sumLengthTotals(g.rows))))
    .join("") +
    hiroishoTotalRow(colspan, "รวมทั้งโปรเจกต์ (ทุกหน้า PDF)", rowCells(sumLengthTotals(rows)), true);
}

function renderHiroishoTables(systemFilter) {
  const pageFilter = getHiroishoPageFilter();
  const { countRows, wireRows, rackRows } = buildHiroishoSummaries(systemFilter, pageFilter);
  const allRows = buildHiroishoSummaries(systemFilter, HIROISHO_ALL_PAGES);

  const cBody = document.getElementById("hiroishoCountTableBody");
  cBody.innerHTML = countRows.length === 0
    ? `<tr><td colspan="7" class="py-4 text-center text-slate-500">ไม่มีข้อมูลนับอุปกรณ์</td></tr>`
    : countRows.map(r => {
        const specs = [r.spec1, r.spec2, r.spec3].filter(Boolean).join(" / ") || "-";
        return `
          <tr class="hover:bg-slate-800/40">
            <td class="py-1.5 px-2.5 text-emerald-300">${escapeHtml(r.system)}</td>
            <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.areaStr)}</td>
            <td class="py-1.5 px-2.5 text-sky-300">${escapeHtml(r.pageLabel)}</td>
            <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.category)}</td>
            <td class="py-1.5 px-2.5 font-bold text-white">${escapeHtml(r.name)}</td>
            <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(specs)}</td>
            <td class="py-1.5 px-2.5 text-right font-bold text-amber-400 font-mono">${r.total}</td>
          </tr>
        `;
      }).join("") + (() => {
        const cell = v => `<td class="py-1.5 px-2.5 text-right font-bold font-mono text-amber-400">${v}</td>`;
        const sumQty = rows => rows.reduce((sum, r) => sum + r.total, 0);
        return groupHiroishoRowsByPage(allRows.countRows)
          .map(g => hiroishoTotalRow(6, `รวม ${g.label}`, cell(sumQty(g.rows))))
          .join("") + hiroishoTotalRow(6, "รวมทั้งโปรเจกต์ (ทุกหน้า PDF)", cell(sumQty(allRows.countRows)), true);
      })();

  const wBody = document.getElementById("hiroishoWireTableBody");
  wBody.innerHTML = wireRows.length === 0
    ? `<tr><td colspan="13" class="py-4 text-center text-slate-500">ไม่มีข้อมูลเดินสายไฟและท่อ</td></tr>`
    : wireRows.map(w => `
        <tr class="hover:bg-slate-800/40">
          <td class="py-1.5 px-2 text-emerald-300">${escapeHtml(w.system)}</td>
          <td class="py-1.5 px-2 text-amber-300 font-bold">${escapeHtml(w.sideLabel)}</td>
          <td class="py-1.5 px-2 text-slate-300">${escapeHtml(w.areaStr)}</td>
          <td class="py-1.5 px-2 text-sky-300">${escapeHtml(w.pageLabel)}</td>
          <td class="py-1.5 px-2 font-bold text-white">${escapeHtml(w.wire1TypeLabel)}</td>
          <td class="py-1.5 px-2 text-sky-300">${escapeHtml(w.wire1SizeLabel)}</td>
          <td class="py-1.5 px-2 font-bold text-sky-200">${escapeHtml(w.wire2TypeLabel)}</td>
          <td class="py-1.5 px-2 text-sky-300">${escapeHtml(w.wire2SizeLabel)}</td>
          <td class="py-1.5 px-2 text-amber-300">${escapeHtml(w.conduitLabel)}</td>
          <td class="py-1.5 px-2 text-slate-300">${escapeHtml(w.methodLabel)}</td>
          <td class="py-1.5 px-2 text-right font-mono font-bold text-emerald-400">${fmtMeters(partsTotal(w.horizParts))}</td>
          <td class="py-1.5 px-2 text-right font-mono font-bold text-sky-400">${fmtMeters(partsTotal(w.vertParts))}</td>
          <td class="py-1.5 px-2 text-right font-mono text-slate-300">${w.riserParts.length}</td>
        </tr>
      `).join("") + hiroishoLengthTotalRows(allRows.wireRows, 10);

  const rBody = document.getElementById("hiroishoRackTableBody");
  rBody.innerHTML = rackRows.length === 0
    ? `<tr><td colspan="8" class="py-4 text-center text-slate-500">ไม่มีข้อมูลรางเดินสายไฟ (ｹｰﾌﾞﾙﾗｯｸ/ﾚｰｽｳｪｲ = CR/RW)</td></tr>`
    : rackRows.map(r => `
        <tr class="hover:bg-slate-800/40">
          <td class="py-1.5 px-2.5 text-emerald-300">${escapeHtml(r.system)}</td>
          <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.areaStr)}</td>
          <td class="py-1.5 px-2.5 text-sky-300">${escapeHtml(r.pageLabel)}</td>
          <td class="py-1.5 px-2.5 font-bold text-orange-300">${escapeHtml(r.rackSpecLabel)}</td>
          <td class="py-1.5 px-2.5 font-mono font-bold text-emerald-400">${fmtMeters(partsTotal(r.horizParts))}</td>
          <td class="py-1.5 px-2.5 font-mono font-bold text-sky-400">${fmtMeters(partsTotal(r.vertParts))}</td>
          <td class="py-1.5 px-2.5 text-right font-mono text-slate-300">${r.riserParts.length}</td>
          <td class="py-1.5 px-2.5 text-amber-300">${escapeHtml(r.fittingsText)}</td>
        </tr>
      `).join("") + hiroishoLengthTotalRows(allRows.rackRows, 4, `<td class="py-1.5 px-2.5 text-slate-500">-</td>`);
}

function partsTotal(parts) {
  return Number((parts || []).reduce((sum, v) => sum + (Number(v) || 0), 0).toFixed(2));
}

// Excel แสดงตัวเลขทศนิยม 1 ต่ำแหน่ง
function roundTo1(value) {
  return Number((Number(value) || 0).toFixed(1));
}

// ช่องยอดรวมใน Excel เป็นสูตรบวกของทุกรายการที่บันทึก เช่น =1+2+5+1 (รายการเดียวเป็นตัวเลขธรรมดา)
function sumFormulaCell(parts) {
  const nums = (parts || []).map(v => roundTo1(v)).filter(Number.isFinite);
  const total = roundTo1(nums.reduce((sum, v) => sum + v, 0));
  const shown = nums.filter(v => v !== 0); // ตัดรายการ 0 ออกจากสูตร เช่น ระยะตั้ง 0
  if (shown.length < 2 || total === 0) return total;
  return { t: "n", f: shown.join("+"), v: total };
}

// ยอดรวมทุกหน้า PDF แยกตามระบบงาน (ใช้ทำแถวรวมท้ายชีตและชีตสรุป)
function buildHiroishoGrandTotals({ countRows, wireRows, rackRows }) {
  const map = new Map();
  const get = sys => {
    if (!map.has(sys)) {
      map.set(sys, { system: sys, count: 0, wireH: [], wireV: [], riser: [], rackH: [], rackV: [], rackRiser: [] });
    }
    return map.get(sys);
  };
  for (const r of countRows) get(r.system).count += r.total;
  for (const w of wireRows) {
    const g = get(w.system);
    g.wireH.push(...w.horizParts);
    g.wireV.push(...w.vertParts);
    g.riser.push(...w.riserParts);
  }
  for (const r of rackRows) {
    const g = get(r.system);
    g.rackH.push(...r.horizParts);
    g.rackV.push(...r.vertParts);
    g.rackRiser.push(...r.riserParts);
  }
  const groups = [...map.values()]
    .sort((a, b) => String(a.system).localeCompare(String(b.system), "ja"))
    .map(g => ({
      system: g.system,
      count: g.count,
      wireH: partsTotal(g.wireH),
      wireV: partsTotal(g.wireV),
      riser: g.riser.length,
      rackH: partsTotal(g.rackH),
      rackV: partsTotal(g.rackV),
      rackRiser: g.rackRiser.length
    }));
  const total = groups.reduce((acc, g) => ({
    count: acc.count + g.count,
    wireH: Number((acc.wireH + g.wireH).toFixed(2)),
    wireV: Number((acc.wireV + g.wireV).toFixed(2)),
    riser: acc.riser + g.riser,
    rackH: Number((acc.rackH + g.rackH).toFixed(2)),
    rackV: Number((acc.rackV + g.rackV).toFixed(2)),
    rackRiser: acc.rackRiser + g.rackRiser
  }), { count: 0, wireH: 0, wireV: 0, riser: 0, rackH: 0, rackV: 0, rackRiser: 0 });
  return { groups, total };
}

function exportHiroishoExcel() {
  const sysFilter = document.getElementById("selectHiroishoSystemFilter").value;
  const pageFilter = getHiroishoPageFilter();
  const allPagesShown = pageFilter === HIROISHO_ALL_PAGES;
  const pageFilterLabel = getHiroishoPageFilterLabel();
  const { countRows, wireRows, rackRows } = buildHiroishoSummaries(sysFilter, pageFilter);
  const grand = buildHiroishoGrandTotals(buildHiroishoSummaries(sysFilter, HIROISHO_ALL_PAGES));
  const wb = XLSX.utils.book_new();
  // แถวรวมของหน้านี้ = สูตร SUM ของแถวที่แสดง, แถวรวมทุกหน้า = ตัวเลขเมื่อกรองหน้าเดียว
  const pageSumCell = (col, lastRow, value) => ({ t: "n", f: `SUM(${col}2:${col}${lastRow})`, v: value });
  const totalCell = (col, lastRow, value) => allPagesShown
    ? pageSumCell(col, lastRow, value)
    : value;
  const pageTotalLabel = `合計(หน้านี้) — ${pageFilterLabel}`;
  // เติมแถวรวมท้ายชีต: แถวรวมหน้านี้ (ถ้ากรองหน้าเดียว) แล้วคั่นด้วยบรรทัดว่าง ก่อนแถวรวมทุกหน้า
  const appendTotalBlock = (data, blanks, pageCells, projectCells) => {
    if (pageCells) {
      data.push([]);
      data.push([pageTotalLabel, ...blanks, ...pageCells]);
    }
    data.push([]);
    data.push(["合計(ทุกหน้า PDF)", ...blanks, ...projectCells]);
  };

  const ws1Data = [
    ["システム", "棟/階/区分け", "PDFページ", "工種", "名称", "仕様1", "仕様2", "仕様3", "合計"],
    ...countRows.map(r => [
      r.system, r.areaStr, r.pageLabel, r.category, r.name, r.spec1, r.spec2, r.spec3,
      sumFormulaCell(r.parts)
    ])
  ];
  if (countRows.length > 0) {
    const lastRow = countRows.length + 1;
    const pageCount = countRows.reduce((sum, r) => sum + r.total, 0);
    appendTotalBlock(ws1Data, Array(7).fill(""),
      allPagesShown ? null : [pageSumCell("I", lastRow, pageCount)],
      [totalCell("I", lastRow, grand.total.count)]);
  }
  const ws1 = XLSX.utils.aoa_to_sheet(ws1Data);
  XLSX.utils.book_append_sheet(wb, ws1, "個数もの集計");

  const ws2Data = [
    ["システム", "区分/回路", "棟/階/区分け", "PDFページ", "電線種別", "サイズ1", "電線種別", "サイズ2", "管種", "配線・配管方法", "実測長(m)", "立上り(m)", "箇所"],
    ...wireRows.map(w => [
      w.system, w.sideLabel, w.areaStr, w.pageLabel, w.wire1TypeLabel, w.wire1SizeLabel,
      w.wire2TypeLabel, w.wire2SizeLabel, w.conduitLabel, w.methodLabel,
      sumFormulaCell(w.horizParts), sumFormulaCell(w.vertParts), sumFormulaCell(w.riserParts)
    ])
  ];
  if (wireRows.length > 0) {
    const lastRow = wireRows.length + 1;
    const pageTotals = sumLengthTotals(wireRows);
    appendTotalBlock(ws2Data, Array(9).fill(""),
      allPagesShown ? null : [
        pageSumCell("K", lastRow, roundTo1(pageTotals.h)),
        pageSumCell("L", lastRow, roundTo1(pageTotals.v)),
        pageSumCell("M", lastRow, pageTotals.riser)
      ],
      [
        totalCell("K", lastRow, roundTo1(grand.total.wireH)),
        totalCell("L", lastRow, roundTo1(grand.total.wireV)),
        totalCell("M", lastRow, grand.total.riser)
      ]);
  }
  const ws2 = XLSX.utils.aoa_to_sheet(ws2Data);
  XLSX.utils.book_append_sheet(wb, ws2, "ケーブル拾い");

  const ws3Data = [
    ["システム", "棟/階/区分け", "PDFページ", "ラック・レースウェイ種別・サイズ", "水平長(m)", "垂直長(m)", "立上り箇所", "継手・数量"],
    ...rackRows.map(r => [
      r.system, r.areaStr, r.pageLabel, r.rackSpecLabel,
      sumFormulaCell(r.horizParts), sumFormulaCell(r.vertParts), sumFormulaCell(r.riserParts), r.fittingsText
    ])
  ];
  if (rackRows.length > 0) {
    const lastRow = rackRows.length + 1;
    const pageTotals = sumLengthTotals(rackRows);
    appendTotalBlock(ws3Data, Array(3).fill(""),
      allPagesShown ? null : [
        pageSumCell("E", lastRow, roundTo1(pageTotals.h)),
        pageSumCell("F", lastRow, roundTo1(pageTotals.v)),
        pageSumCell("G", lastRow, pageTotals.riser),
        ""
      ],
      [
        totalCell("E", lastRow, roundTo1(grand.total.rackH)),
        totalCell("F", lastRow, roundTo1(grand.total.rackV)),
        totalCell("G", lastRow, grand.total.rackRiser),
        ""
      ]);
  }
  const ws3 = XLSX.utils.aoa_to_sheet(ws3Data);
  XLSX.utils.book_append_sheet(wb, ws3, "ケーブルラック・レースウェイ拾い");

  const ws4Data = [
    ["システム", "個数合計(個)", "ｹｰﾌﾞﾙ水平(m)", "ｹｰﾌﾞﾙ立上り(m)", "ｹｰﾌﾞﾙ立上り箇所", "ﾗｯｸ水平(m)", "ﾗｯｸ垂直(m)"],
    ...grand.groups.map(g => [g.system, g.count, roundTo1(g.wireH), roundTo1(g.wireV), g.riser, roundTo1(g.rackH), roundTo1(g.rackV)])
  ];
  if (grand.groups.length > 0) {
    const lastRow = grand.groups.length + 1;
    ws4Data.push(["合計(ทุกหน้า PDF)",
      totalCell("B", lastRow, grand.total.count),
      totalCell("C", lastRow, roundTo1(grand.total.wireH)),
      totalCell("D", lastRow, roundTo1(grand.total.wireV)),
      totalCell("E", lastRow, grand.total.riser),
      totalCell("F", lastRow, roundTo1(grand.total.rackH)),
      totalCell("G", lastRow, roundTo1(grand.total.rackV))
    ]);
  }
  const ws4 = XLSX.utils.aoa_to_sheet(ws4Data);
  XLSX.utils.book_append_sheet(wb, ws4, "合計(全PDFページ)");

  XLSX.writeFile(wb, `${state.project.name}_拾い書.xlsx`);
  showToast("ส่งออกไฟล์ Excel (.xlsx) เรียบร้อยแล้ว", "success");
}

function buildCanvasEquivalentTagText(it) {
  if (it.kind === "count") {
    return (it.qty || 1) >= 2 ? `x${it.qty}` : "";
  }
  return it.kind === "rack" ? buildRackTagText(it) : buildWireTagText(it);
}

function drawDashedPdfLine(page, x1, y1, x2, y2, thickness, pdfColor, opacity, dashPatternPt = []) {
  if (!Array.isArray(dashPatternPt) || dashPatternPt.length === 0) {
    page.drawLine({
      start: { x: x1, y: y1 },
      end: { x: x2, y: y2 },
      thickness,
      color: pdfColor,
      opacity
    });
    return;
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const totalLen = Math.hypot(dx, dy);
  if (totalLen <= 0.001) return;
  const ux = dx / totalLen;
  const uy = dy / totalLen;
  let dist = 0;
  let patIdx = 0;
  let isDraw = true;
  while (dist < totalLen) {
    const segLen = Math.max(0.25, dashPatternPt[patIdx % dashPatternPt.length]);
    const nextDist = Math.min(totalLen, dist + segLen);
    if (isDraw) {
      page.drawLine({
        start: { x: x1 + ux * dist, y: y1 + uy * dist },
        end: { x: x1 + ux * nextDist, y: y1 + uy * nextDist },
        thickness,
        color: pdfColor,
        opacity
      });
    }
    dist = nextDist;
    isDraw = !isDraw;
    patIdx++;
  }
}

function renderUnicodeTagToPngDataUrl(text, cssHexColor, fontPx = 28) {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  const fontSpec = `500 ${fontPx}px "Noto Sans JP", "Noto Sans Thai", "ＭＳ ゴシック", "MS Gothic", sans-serif`;
  ctx.font = fontSpec;
  const metrics = ctx.measureText(text);
  const padX = Math.ceil(fontPx * 0.25);
  const padY = Math.ceil(fontPx * 0.35);
  c.width = Math.max(12, Math.ceil(metrics.width) + padX * 2);
  c.height = Math.max(14, Math.ceil(fontPx * 1.45) + padY * 2);
  ctx.font = fontSpec;
  ctx.textBaseline = "middle";
  ctx.fillStyle = hexToRgba(cssHexColor, 0.80);
  ctx.fillText(text, padX, c.height / 2);
  return {
    dataUrl: c.toDataURL("image/png"),
    widthPx: c.width,
    heightPx: c.height
  };
}

async function exportNonFlattenPdf() {
  const pdf = getActivePdf();
  if (!pdf || !pdf.base64) {
    showToast("ไม่พบไฟล์ PDF ต้นฉบับสำหรับส่งออก", "warn");
    return;
  }
  try {
    const { PDFDocument, rgb, StandardFonts } = PDFLib;
    const pdfDoc = await PDFDocument.load(base64ToUint8Array(pdf.base64));
    const fallbackFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const pages = pdfDoc.getPages();

    for (let pIdx = 0; pIdx < pages.length; pIdx++) {
      const pageNumber = pIdx + 1;
      const page = pages[pIdx];
      const { width: pw, height: ph } = page.getSize();
      const pageScaleDenom = (pdf.scales && pdf.scales[pageNumber]) ? pdf.scales[pageNumber] : 100;
      const pMetrics = getCalibratedDraftingMetrics(pageScaleDenom, 1);

      const itemsOnPage = state.project.items.filter(
        it => it.pdfId === pdf.id && it.page === pageNumber
      );

      for (const it of itemsOnPage) {
        const c = hexToRgb01(it.color);
        const pdfColor = rgb(c.r, c.g, c.b);
        const tagStr = buildCanvasEquivalentTagText(it);

        if (it.kind === "count") {
          const cx = it.x * pw;
          const cy = ph - it.y * ph;
          const shapePath = buildCountShapeSvgPath(it.shape, pMetrics.pdfCountRadiusPt, it.rotation);
          if (shapePath) {
            page.drawSvgPath(shapePath, {
              x: cx,
              y: cy,
              color: pdfColor,
              opacity: 0.80,
              borderColor: pdfColor,
              borderWidth: pMetrics.pdfPenPt * 0.75,
              borderOpacity: 0.80
            });
          } else {
            page.drawCircle({
              x: cx,
              y: cy,
              size: pMetrics.pdfCountRadiusPt,
              color: pdfColor,
              opacity: 0.80,
              borderColor: pdfColor,
              borderWidth: pMetrics.pdfPenPt * 0.75
            });
          }
          if (tagStr) {
            const anchor = getCountTagAnchor(it);
            const tx = (it.tagX ?? anchor.x) * pw;
            const ty = ph - (it.tagY ?? anchor.y) * ph;
            const asciiOnly = tagStr.replace(/[^\x20-\x7E]/g, "");
            if (asciiOnly === tagStr) {
              page.drawText(tagStr, {
                x: tx,
                y: ty - pMetrics.pdfTagFontPt * 0.35,
                size: pMetrics.pdfTagFontPt,
                font: fallbackFont,
                color: pdfColor,
                opacity: 0.80
              });
            } else {
              const tagImg = renderUnicodeTagToPngDataUrl(tagStr, it.color, 36);
              const pngEmbed = await pdfDoc.embedPng(tagImg.dataUrl);
              const drawH = pMetrics.pdfTagFontPt * 1.35;
              const drawW = drawH * (tagImg.widthPx / tagImg.heightPx);
              page.drawImage(pngEmbed, {
                x: tx,
                y: ty - drawH / 2,
                width: drawW,
                height: drawH,
                opacity: 0.80
              });
            }
          }
        } else if ((it.kind === "wire" || it.kind === "rack") && Array.isArray(it.points) && it.points.length >= 2) {
          const isRack = it.kind === "rack";
          const lineThickness = isRack ? pMetrics.pdfPenPt * 1.45 : pMetrics.pdfPenPt;
          const cadPat = isRack
            ? { dash: [] }
            : getCadLinePattern(it.wiringMethod, it.conduitMethod, pageScaleDenom, 1);
          const dashPt = (cadPat.dash || []).map(d => Math.max(0.4, d * 0.45));

          const startPt = it.points[0];
          const endPt = it.points[it.points.length - 1];
          const hasDistinctEnds = it.points.length > 2 || Math.hypot((endPt.x - startPt.x) * pw, (endPt.y - startPt.y) * ph) > 1.2;

          if (hasDistinctEnds) {
            for (let i = 1; i < it.points.length; i++) {
              const x1 = it.points[i - 1].x * pw;
              const y1 = ph - it.points[i - 1].y * ph;
              const x2 = it.points[i].x * pw;
              const y2 = ph - it.points[i].y * ph;
              drawDashedPdfLine(page, x1, y1, x2, y2, lineThickness, pdfColor, 0.80, dashPt);
            }
          }
          if (hasDistinctEnds) {
            const epRadiusPt = Math.max(1.4, lineThickness * 1.25);
            page.drawCircle({
              x: startPt.x * pw,
              y: ph - startPt.y * ph,
              size: epRadiusPt,
              color: pdfColor,
              opacity: 0.80
            });
            if ((it.verticalLength || 0) <= 0) {
              page.drawCircle({
                x: endPt.x * pw,
                y: ph - endPt.y * ph,
                size: epRadiusPt,
                color: pdfColor,
                opacity: 0.80,
                borderColor: pdfColor,
                borderWidth: lineThickness * 0.55
              });
            }
          }

          const ex = endPt.x * pw;
          const ey = ph - endPt.y * ph;
          if ((it.verticalLength || 0) > 0) {
            const stemLenPt = Math.min(28, Math.max(10, Number(it.verticalLength) * 4.0 * pMetrics.scaleFactor));
            const sy = (it.verticalDir || "↑") === "↑" ? ey + stemLenPt : ey - stemLenPt;
            page.drawLine({
              start: { x: ex, y: ey },
              end: { x: ex, y: sy },
              thickness: lineThickness,
              color: pdfColor,
              opacity: 0.80
            });
            if (isRack) {
              const sq = pMetrics.pdfVerticalRadiusPt * 1.5;
              page.drawRectangle({
                x: ex - sq / 2,
                y: ey - sq / 2,
                width: sq,
                height: sq,
                borderColor: pdfColor,
                borderWidth: lineThickness,
                opacity: 0.80
              });
            } else {
              page.drawCircle({
                x: ex,
                y: ey,
                size: pMetrics.pdfVerticalRadiusPt,
                borderColor: pdfColor,
                borderWidth: lineThickness,
                opacity: 0.80
              });
            }
          }

          if (tagStr) {
            const pdfStemPt = calcVerticalStemPx(it.verticalLength, pMetrics.scaleFactor, 28, 10, 4.0);
            const anchor = getWireTagAnchor(it, pdfStemPt, ph);
            const tx = (it.tagX ?? anchor.x) * pw;
            const ty = ph - (it.tagY ?? anchor.y) * ph;
            const asciiOnly = tagStr.replace(/[^\x20-\x7E]/g, "");
            if (asciiOnly === tagStr) {
              page.drawText(tagStr, {
                x: tx,
                y: ty - pMetrics.pdfTagFontPt * 0.35,
                size: pMetrics.pdfTagFontPt,
                font: fallbackFont,
                color: pdfColor,
                opacity: 0.80
              });
            } else {
              const tagImg = renderUnicodeTagToPngDataUrl(tagStr, it.color, 36);
              const pngEmbed = await pdfDoc.embedPng(tagImg.dataUrl);
              const drawH = pMetrics.pdfTagFontPt * 1.35;
              const drawW = drawH * (tagImg.widthPx / tagImg.heightPx);
              page.drawImage(pngEmbed, {
                x: tx,
                y: ty - drawH / 2,
                width: drawW,
                height: drawH,
                opacity: 0.80
              });
            }
          }
        }
      }
    }

    const outBytes = await pdfDoc.save();
    const blob = new Blob([outBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${pdf.name.replace(/\.pdf$/i, "")}_Markup.pdf`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("ส่งออก Non-Flatten PDF เรียบร้อย (เส้น CAD และ Tag ตรงกับบน Canvas)", "success");
  } catch (err) {
    console.error(err);
    showToast("ไม่สามารถสร้าง Non-Flatten PDF ได้: " + err.message, "error");
  }
}

// ==================== 12. REALTIME COLLABORATION (FIRESTORE) ====================
state.roomMembersData = {};
state.roomPresenceMembers = {};
state.roomMembersUnsubscribe = null;
state.roomHeartbeatTimer = null;

function buildRoomShareUrl(roomCode) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    return url.toString();
  } catch (_) {
    const base = window.location.href.split("?")[0].split("#")[0];
    return `${base}?room=${encodeURIComponent(roomCode)}`;
  }
}

async function copyTextToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

function getMergedRoomMembers() {
  const merged = {};
  if (state.roomMembersData && typeof state.roomMembersData === "object") {
    for (const [uid, info] of Object.entries(state.roomMembersData)) {
      if (info && typeof info === "object") {
        merged[uid] = { ...info };
      }
    }
  }
  if (state.roomPresenceMembers && typeof state.roomPresenceMembers === "object") {
    for (const [uid, info] of Object.entries(state.roomPresenceMembers)) {
      if (info && typeof info === "object") {
        merged[uid] = { ...(merged[uid] || {}), ...info };
      }
    }
  }
  const myUid = getActiveUserId();
  if (state.roomId && myUid && !merged[myUid]) {
    merged[myUid] = {
      name: state.userName,
      role: state.isHost ? "host" : "member",
      joinedAt: Date.now(),
      lastSeen: Date.now()
    };
  }
  return merged;
}

function updateCollabHeaderBadge() {
  const badgeText = document.getElementById("collabBadgeText");
  if (!badgeText) return;
  if (state.roomId) {
    const count = Object.keys(getMergedRoomMembers()).length;
    badgeText.textContent = `ห้อง ${state.roomId} (${count})`;
  } else {
    badgeText.textContent = "แชร์ห้อง";
  }
}

function renderCollabRoomUI(roomData = null) {
  const joinPanel = document.getElementById("collabJoinOrCreatePanel");
  const activePanel = document.getElementById("collabActiveRoomPanel");
  const leaveBtn = document.getElementById("btnCloseOrLeaveRoom");

  const collabNameInp = document.getElementById("collabUserNameInput");
  const startupNameInp = document.getElementById("startupJoinUserNameInput");
  if (collabNameInp && document.activeElement !== collabNameInp) collabNameInp.value = state.userName;
  if (startupNameInp && document.activeElement !== startupNameInp) startupNameInp.value = state.userName;

  if (roomData && roomData.members && typeof roomData.members === "object") {
    state.roomMembersData = roomData.members;
  }

  if (!state.roomId) {
    joinPanel.classList.remove("hidden");
    activePanel.classList.add("hidden");
    updateCollabHeaderBadge();
    return;
  }

  joinPanel.classList.add("hidden");
  activePanel.classList.remove("hidden");
  document.getElementById("activeRoomCodeDisplay").textContent = state.roomId;
  const linkInp = document.getElementById("activeRoomLinkInput");
  if (linkInp) linkInp.value = buildRoomShareUrl(state.roomId);
  leaveBtn.textContent = state.isHost ? "ปิดห้องแชร์" : "ออกจากห้อง";

  const members = getMergedRoomMembers();
  const list = Object.entries(members).sort((a, b) => {
    if (a[1]?.role === "host" && b[1]?.role !== "host") return -1;
    if (b[1]?.role === "host" && a[1]?.role !== "host") return 1;
    return (a[1]?.joinedAt || 0) - (b[1]?.joinedAt || 0);
  });

  const countBadge = document.getElementById("collabMemberCountBadge");
  if (countBadge) countBadge.textContent = `${list.length} คน`;
  updateCollabHeaderBadge();

  const membersContainer = document.getElementById("collabMembersList");
  const myUid = getActiveUserId();
  if (list.length === 0) {
    membersContainer.innerHTML = `<div class="text-slate-500 text-[11px]">รอสมาชิกเข้าร่วม...</div>`;
  } else {
    membersContainer.innerHTML = list.map(([uid, m]) => {
      const isMe = uid === myUid;
      const isHostRole = m.role === "host";
      const displayName = m.name || `สมาชิก_${String(uid).slice(-4)}`;
      return `
        <div class="flex items-center justify-between bg-slate-900 px-2.5 py-1.5 rounded-lg border ${isMe ? "border-indigo-500/50" : "border-slate-800"}">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2 h-2 rounded-full bg-emerald-400 shrink-0"></span>
            <span class="font-semibold text-white truncate">${escapeHtml(displayName)}${isMe ? " (คุณ)" : ""}</span>
          </div>
          <span class="shrink-0 text-[10px] px-1.5 py-0.5 rounded ${isHostRole ? "bg-amber-500/20 text-amber-300 font-bold" : "bg-sky-500/20 text-sky-300"}">${isHostRole ? "Host" : "Member"}</span>
        </div>
      `;
    }).join("");
  }
}

function getRoomDocRef(roomId) {
  return doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomId);
}

function getRoomMembersColRef(roomId) {
  return collection(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomId, "members");
}

function getRoomMemberDocRef(roomId, uid) {
  return doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomId, "members", uid);
}

function getRoomItemsColRef(roomId) {
  return collection(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomId, "items");
}

function getRoomPdfsColRef(roomId) {
  return collection(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomId, "pdfs");
}

async function registerMemberPresence(roomCode, role) {
  if (!roomCode || !fbDb) return;
  const uid = getActiveUserId();
  const memberPayload = sanitizeFirestorePayload({
    uid,
    name: state.userName,
    role,
    joinedAt: Date.now(),
    lastSeen: Date.now()
  });
  state.roomPresenceMembers[uid] = memberPayload;
  state.roomMembersData[uid] = memberPayload;
  renderCollabRoomUI();

  try {
    await setDoc(getRoomMemberDocRef(roomCode, uid), memberPayload, { merge: true });
  } catch (e) {
    console.warn("Subcollection member presence write fallback:", e);
  }
  try {
    await setDoc(getRoomDocRef(roomCode), sanitizeFirestorePayload({
      members: {
        [uid]: memberPayload
      },
      updatedAt: Date.now()
    }), { merge: true });
  } catch (e) {
    console.warn("Room doc member map write fallback:", e);
  }
}

// heartbeat ส่งเฉพาะตอนผู้ใช้กำลังใช้งานหน้าอยู่ (ไม่ปิดแท็บ/ไม่ปล่อยทิ้งไว้นาน)
const ROOM_HEARTBEAT_MS = 60000;
const ROOM_ACTIVE_WINDOW_MS = 2 * 60 * 1000;
let lastUserActivityAt = Date.now();

function markUserActivity() {
  lastUserActivityAt = Date.now();
}

function isRoomHeartbeatNeeded(roomCode) {
  if (!state.roomId || state.roomId !== roomCode || !fbDb) return false;
  if (typeof document !== "undefined" && document.hidden) return false;
  return Date.now() - lastUserActivityAt <= ROOM_ACTIVE_WINDOW_MS;
}

async function sendRoomHeartbeat(roomCode) {
  if (!isRoomHeartbeatNeeded(roomCode)) return false;
  const uid = getActiveUserId();
  try {
    await setDoc(getRoomMemberDocRef(roomCode, uid), sanitizeFirestorePayload({
      uid,
      name: state.userName,
      role: state.isHost ? "host" : "member",
      lastSeen: Date.now()
    }), { merge: true });
    return true;
  } catch (_) {
    return false;
  }
}

function startRoomPresenceHeartbeat(roomCode) {
  if (state.roomHeartbeatTimer) clearInterval(state.roomHeartbeatTimer);
  state.roomHeartbeatTimer = setInterval(() => { void sendRoomHeartbeat(roomCode); }, ROOM_HEARTBEAT_MS);
}

["pointerdown", "keydown", "touchstart", "wheel"].forEach(ev => {
  window.addEventListener(ev, markUserActivity, { passive: true, capture: true });
});

// กลับมาใช้งานแท็บอีกครั้ง → แจ้งสถานะทันที ไม่ต้องรอรอบถัดไป
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  markUserActivity();
  if (state.roomId) void sendRoomHeartbeat(state.roomId);
});

async function createHostRoom() {
  const btnCreate = document.getElementById("btnCreateHostRoom");
  if (btnCreate) {
    btnCreate.disabled = true;
    btnCreate.classList.add("opacity-60", "pointer-events-none");
  }

  try {
    const nameInput = document.getElementById("collabUserNameInput").value.trim();
    if (nameInput) {
      state.userName = nameInput;
      localStorage.setItem("hiroisho_username", state.userName);
    }

    const roomCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    const uid = getActiveUserId();
    const initialMember = {
      uid,
      name: state.userName,
      role: "host",
      joinedAt: Date.now(),
      lastSeen: Date.now()
    };

    state.roomId = roomCode;
    state.isHost = true;
    state.roomMembersData = { [uid]: initialMember };
    state.roomPresenceMembers = { [uid]: initialMember };
    renderCollabRoomUI();
    renderDriveAutoSaveStatus();

    const shareUrl = buildRoomShareUrl(roomCode);
    copyTextToClipboard(shareUrl);
    showToast(`เปิดห้อง ${roomCode} และคัดลอกลิงก์แชร์แล้ว!`, "success");

    await ensureFirebaseReady();
    if (!fbDb) {
      showToast("ไม่สามารถเชื่อมต่อฐานข้อมูลออนไลน์ได้ โปรดตรวจสอบการตั้งค่า Firebase", "error");
      return;
    }

    await withTimeout(setDoc(getRoomDocRef(roomCode), sanitizeFirestorePayload({
      roomId: roomCode,
      hostUid: uid,
      projectName: state.project.name,
      systems: state.project.systems,
      activeSystem: state.project.activeSystem,
      areas: state.project.areas,
      activeArea: state.project.activeArea,
      activePdfId: state.project.activePdfId,
      activePage: state.project.activePage,
      pdfManifest: state.project.pdfs.map(p => ({
        id: p.id,
        name: p.name,
        revision: p.revision || 1,
        numPages: p.numPages,
        scales: p.scales || { 1: 100 },
        pageFloors: p.pageFloors || {}
      })),
      members: {
        [uid]: initialMember
      },
      updatedAt: Date.now()
    })), 10000, "การบันทึกห้องแชร์");

    await registerMemberPresence(roomCode, "host");
    subscribeToRoom(roomCode);
    startRoomPresenceHeartbeat(roomCode);

    Promise.all(state.project.items.map(it => syncSingleItemToRoom(it, roomCode))).catch(console.warn);
    if (state.project.pdfs.length > 0) {
      (async () => {
        for (const pdf of state.project.pdfs) {
          try {
            await uploadPdfChunksToRoom(roomCode, pdf);
          } catch (pdfErr) {
            console.warn("Background PDF chunk sync error:", pdfErr);
          }
        }
      })();
    }
  } catch (err) {
    console.error(err);
    showToast("เกิดข้อผิดพลาดในการซิงค์ห้อง: " + err.message, "error");
  } finally {
    if (btnCreate) {
      btnCreate.disabled = false;
      btnCreate.classList.remove("opacity-60", "pointer-events-none");
    }
  }
}

async function joinRoomByCode(codeRaw, customName = "") {
  const code = (codeRaw || "").trim().toUpperCase();
  if (!code) {
    showToast("กรุณากรอกรหัสห้อง (Room ID)", "warn");
    return;
  }
  if (customName && customName.trim()) {
    state.userName = customName.trim();
    localStorage.setItem("hiroisho_username", state.userName);
  }

  showToast(`กำลังเข้าร่วมห้อง ${code}...`, "info");
  await ensureFirebaseReady();
  if (!fbDb) {
    showToast("เชื่อมต่อฐานข้อมูลออนไลน์ไม่สำเร็จ โปรดตรวจสอบอินเทอร์เน็ต", "error");
    return;
  }

  const uid = getActiveUserId();
  try {
    const snap = await withTimeout(getDoc(getRoomDocRef(code)), 10000, "การตรวจสอบห้องแชร์");
    if (!snap.exists()) {
      showToast(`ไม่พบรหัสห้อง "${code}" หรือห้องถูกปิดไปแล้ว`, "error");
      return;
    }
    const roomData = snap.data();
    const role = roomData.hostUid === uid ? "host" : "member";

    state.roomId = code;
    state.isHost = role === "host";
    state.loadedPdfIdsInRoom.clear();
    state.roomMembersData = roomData.members || {};
    state.roomPresenceMembers = {};

    await registerMemberPresence(code, role);

    state.project.name = roomData.projectName || state.project.name;
    if (Array.isArray(roomData.systems) && roomData.systems.length) {
      state.project.systems = roomData.systems;
      state.project.activeSystem = roomData.activeSystem || roomData.systems[0];
    }
    if (roomData.areas) state.project.areas = roomData.areas;
    if (roomData.activeArea) state.project.activeArea = roomData.activeArea;
    if (roomData.activePdfId) state.project.activePdfId = roomData.activePdfId;
    if (roomData.activePage) state.project.activePage = roomData.activePage;

    refreshProjectUI();
    subscribeToRoom(code);
    startRoomPresenceHeartbeat(code);
    renderCollabRoomUI(roomData);
    // เข้าห้องแล้ว งานค้างของเครื่องนี้ไม่ต้องขึ้น Drive (Host เป็นผู้เซฟ)
    resetDriveAutoSaveTracking();
    renderDriveAutoSaveStatus();
    document.getElementById("modalProjects").classList.add("hidden");
    showToast(`เข้าร่วมห้อง ${code} สำเร็จ (${state.userName})`, "success");
  } catch (err) {
    console.error(err);
    showToast("เข้าร่วมห้องไม่สำเร็จ: " + err.message, "error");
  }
}

function subscribeToRoom(roomCode) {
  cleanupRoomListeners();

  state.roomUnsubscribe = onSnapshot(getRoomDocRef(roomCode), (snap) => {
    if (!snap.exists()) {
      showToast("Host ได้ปิดห้องแชร์นี้แล้ว", "warn");
      cleanupRoomListeners();
      state.roomId = null;
      state.isHost = false;
      state.roomMembersData = {};
      state.roomPresenceMembers = {};
      renderCollabRoomUI();
      renderDriveAutoSaveStatus();
      return;
    }
    const rData = snap.data();
    renderCollabRoomUI(rData);

    if (!state.isHost) {
      if (rData.projectName) state.project.name = rData.projectName;
      if (Array.isArray(rData.systems) && rData.systems.length) {
        state.project.systems = rData.systems;
        if (!state.project.systems.includes(state.project.activeSystem)) {
          state.project.activeSystem = rData.activeSystem || rData.systems[0];
        }
      }
      if (rData.areas) state.project.areas = rData.areas;
      if (Array.isArray(rData.pdfManifest)) {
        for (const m of rData.pdfManifest) {
          const existing = state.project.pdfs.find(p => p.id === m.id);
          if (existing) {
            existing.scales = m.scales || existing.scales;
            existing.revision = m.revision || existing.revision;
          }
        }
      }
      refreshProjectUI();
      renderOverlay();
    }
  }, (err) => {
    console.warn("Room listener retry/error:", err?.code || err);
  });

  state.roomMembersUnsubscribe = onSnapshot(getRoomMembersColRef(roomCode), (querySnap) => {
    const subMembers = {};
    querySnap.forEach(d => {
      const m = d.data();
      if (m && (m.uid || d.id)) {
        subMembers[m.uid || d.id] = m;
      }
    });
    state.roomPresenceMembers = subMembers;
    renderCollabRoomUI();
  }, (err) => {
    console.warn("Room members listener retry/error:", err?.code || err);
  });

  state.roomItemsUnsubscribe = onSnapshot(getRoomItemsColRef(roomCode), (querySnap) => {
    const remoteItems = [];
    querySnap.forEach(d => remoteItems.push(normalizeWireItem(d.data())));
    state.project.items = remoteItems;
    renderOverlay();
    renderPageItemsSidebar();
    saveProjectToLocalHistory();
  }, (err) => {
    console.warn("Room items listener retry/error:", err?.code || err);
  });

  state.roomPdfsUnsubscribe = onSnapshot(getRoomPdfsColRef(roomCode), async (querySnap) => {
    const chunkGroups = new Map();
    querySnap.forEach(d => {
      const c = d.data();
      if (!c.pdfId) return;
      if (!chunkGroups.has(c.pdfId)) chunkGroups.set(c.pdfId, []);
      chunkGroups.get(c.pdfId).push(c);
    });

    for (const [pdfId, chunks] of chunkGroups.entries()) {
      chunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
      const totalChunks = chunks[0]?.totalChunks || 0;
      if (totalChunks > 0 && chunks.length === totalChunks) {
        const sig = `${pdfId}_${totalChunks}`;
        if (state.loadedPdfIdsInRoom.has(sig)) continue;
        state.loadedPdfIdsInRoom.add(sig);

        const fullBase64 = chunks.map(ch => ch.data).join("");
        const meta = chunks[0];
        try {
          const pdfDocObj = await pdfjsLib.getDocument(pdfDocParams(base64ToUint8Array(fullBase64))).promise;
          const existingIdx = state.project.pdfs.findIndex(p => p.id === pdfId);
          const pdfObj = {
            id: pdfId,
            name: meta.name || "Shared_Plan.pdf",
            revision: meta.revision || 1,
            base64: fullBase64,
            numPages: pdfDocObj.numPages,
            scales: meta.scales || { 1: 100 },
            pdfDocObj
          };
          if (existingIdx >= 0) state.project.pdfs[existingIdx] = pdfObj;
          else state.project.pdfs.push(pdfObj);

          if (!state.project.activePdfId) {
            state.project.activePdfId = pdfId;
            state.project.activePage = 1;
          }
          refreshProjectUI();
          await renderCurrentPdfPage();
          await saveProjectToLocalHistory();
        } catch (e) {
          console.error("Failed to reconstruct PDF from room chunks:", e);
        }
      }
    }
  }, (err) => {
    console.warn("Room PDFs listener retry/error:", err?.code || err);
  });
}

async function syncRoomMetadata() {
  if (!state.roomId || !fbDb) return;
  try {
    await updateDoc(getRoomDocRef(state.roomId), sanitizeFirestorePayload({
      projectName: state.project.name,
      systems: state.project.systems,
      activeSystem: state.project.activeSystem,
      areas: state.project.areas,
      activeArea: state.project.activeArea,
      activePdfId: state.project.activePdfId,
      activePage: state.project.activePage,
      pdfManifest: state.project.pdfs.map(p => ({
        id: p.id,
        name: p.name,
        revision: p.revision || 1,
        numPages: p.numPages,
        scales: p.scales || { 1: 100 },
        pageFloors: p.pageFloors || {}
      })),
      updatedAt: Date.now()
    }));
  } catch (e) { console.warn(e); }
}

async function syncSingleItemToRoom(item, targetRoomId = null) {
  const rId = targetRoomId || state.roomId;
  if (!rId || !fbDb || !item) return;
  try {
    const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", rId, "items", item.id);
    await setDoc(ref, sanitizeFirestorePayload(item));
  } catch (e) { console.warn(e); }
}

async function deleteItemsFromRoom(itemIds) {
  if (!state.roomId || !fbDb || !Array.isArray(itemIds)) return;
  for (const id of itemIds) {
    try {
      await deleteDoc(doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", state.roomId, "items", id));
    } catch (e) { console.warn(e); }
  }
}

async function uploadPdfChunksToRoom(roomCode, pdfObj) {
  if (!roomCode || !fbDb || !pdfObj?.base64) return;
  const CHUNK_SIZE = 650000;
  const b64 = pdfObj.base64;
  const totalChunks = Math.ceil(b64.length / CHUNK_SIZE);
  for (let i = 0; i < totalChunks; i++) {
    const chunkData = b64.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    const chunkDocId = `${pdfObj.id}_part_${i}`;
    const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomCode, "pdfs", chunkDocId);
    await setDoc(ref, sanitizeFirestorePayload({
      pdfId: pdfObj.id,
      name: pdfObj.name,
      revision: pdfObj.revision || 1,
      scales: pdfObj.scales || { 1: 100 },
      chunkIndex: i,
      totalChunks,
      data: chunkData
    }));
  }
}

function cleanupRoomListeners() {
  if (state.roomUnsubscribe) { state.roomUnsubscribe(); state.roomUnsubscribe = null; }
  if (state.roomMembersUnsubscribe) { state.roomMembersUnsubscribe(); state.roomMembersUnsubscribe = null; }
  if (state.roomItemsUnsubscribe) { state.roomItemsUnsubscribe(); state.roomItemsUnsubscribe = null; }
  if (state.roomPdfsUnsubscribe) { state.roomPdfsUnsubscribe(); state.roomPdfsUnsubscribe = null; }
  if (state.roomHeartbeatTimer) { clearInterval(state.roomHeartbeatTimer); state.roomHeartbeatTimer = null; }
}

async function closeOrLeaveRoom() {
  if (!state.roomId) return;
  const code = state.roomId;
  const uid = getActiveUserId();
  if (fbDb) {
    try {
      if (state.isHost) {
        await deleteDoc(getRoomDocRef(code));
        showToast(`ปิดห้องแชร์ ${code} เรียบร้อยแล้ว`, "info");
      } else {
        await deleteDoc(getRoomMemberDocRef(code, uid)).catch(() => {});
        await updateDoc(getRoomDocRef(code), {
          [`members.${uid}`]: deleteField()
        }).catch(() => {});
        showToast(`ออกจากห้อง ${code} แล้ว`, "info");
      }
    } catch (e) { console.warn(e); }
  }
  cleanupRoomListeners();
  state.roomId = null;
  state.isHost = false;
  state.roomMembersData = {};
  state.roomPresenceMembers = {};
  renderCollabRoomUI();
  renderDriveAutoSaveStatus();
}

// ==================== 12B. GOOGLE DRIVE CLOUD PROJECT STORAGE ====================
const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
let gdriveTokenClient = null;
let gdriveAccessToken = null;
let gdriveTokenExpiry = 0;

function getGDriveConfig() {
  try {
    return JSON.parse(localStorage.getItem("hiroisho_gdrive_config") || "{}");
  } catch (_) {
    return {};
  }
}

function saveGDriveConfig(clientId, folderId) {
  const cfg = {
    clientId: (clientId || "").trim(),
    folderId: (folderId || "").trim()
  };
  localStorage.setItem("hiroisho_gdrive_config", JSON.stringify(cfg));
  return cfg;
}

function updateGDriveUIState() {
  const cfg = getGDriveConfig();
  const originEl = document.getElementById("currentOriginHint");
  if (originEl) {
    originEl.textContent = window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "(เปิดผ่าน Web Server / http://localhost)";
  }
  const clientInput = document.getElementById("inputGDriveClientId");
  const folderInput = document.getElementById("inputGDriveFolderId");
  if (clientInput && !clientInput.value && cfg.clientId) clientInput.value = cfg.clientId;
  if (folderInput && !folderInput.value && cfg.folderId) folderInput.value = cfg.folderId;

  const isConnected = Boolean(gdriveAccessToken && Date.now() < gdriveTokenExpiry);
  const connectedArea = document.getElementById("gdriveConnectedArea");
  const connectBtnText = document.getElementById("gdriveConnectBtnText");
  const headerSaveBtn = document.getElementById("btnSaveGoogleDriveHeader");

  if (connectedArea) connectedArea.classList.toggle("hidden", !isConnected);
  if (connectBtnText) connectBtnText.textContent = isConnected ? "🟢 เชื่อมต่อ Drive แล้ว" : "เชื่อมต่อ Google Drive";
  if (headerSaveBtn) headerSaveBtn.classList.toggle("hidden", !isConnected);
  renderDriveAutoSaveStatus();
}

function connectGoogleDrive(forcePrompt = false) {
  const cfg = getGDriveConfig();
  if (!cfg.clientId) {
    document.getElementById("gdriveConfigPanel").classList.remove("hidden");
    showToast("กรุณากรอก Google OAuth Client ID และกดบันทึกก่อนเชื่อมต่อ Drive", "warn");
    return;
  }
  if (!window.google?.accounts?.oauth2) {
    showToast("กำลังโหลด Google Identity Services กรุณารอสักครู่แล้วลองใหม่", "warn");
    return;
  }

  gdriveTokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: cfg.clientId,
    scope: GDRIVE_SCOPE,
    callback: async (tokenResponse) => {
      if (tokenResponse.error) {
        showToast("เชื่อมต่อ Google Drive ไม่สำเร็จ: " + tokenResponse.error, "error");
        return;
      }
      gdriveAccessToken = tokenResponse.access_token;
      gdriveTokenExpiry = Date.now() + ((tokenResponse.expires_in || 3500) - 60) * 1000;
      updateGDriveUIState();
      showToast("เชื่อมต่อ Google Drive สำเร็จแล้ว", "success");
      if (driveAutoSave.dirty) flushDriveAutoSave();
      await listGoogleDriveProjects();
    }
  });

  gdriveTokenClient.requestAccessToken({ prompt: forcePrompt ? "consent" : "" });
}

async function ensureGoogleDriveToken() {
  if (gdriveAccessToken && Date.now() < gdriveTokenExpiry) return gdriveAccessToken;
  connectGoogleDrive(false);
  return null;
}

function buildProjectExportPayload() {
  return {
    app: "HiroishoPro",
    version: 2,
    exportedAt: new Date().toISOString(),
    project: {
      ...state.project,
      pdfs: state.project.pdfs.map(p => ({
        id: p.id,
        name: p.name,
        revision: p.revision || 1,
        base64: p.base64,
        numPages: p.numPages,
        scales: p.scales || { 1: 100 },
        pageFloors: p.pageFloors || {}
      }))
    },
    masterDb: state.masterDb
  };
}

async function listGoogleDriveProjects() {
  const token = await ensureGoogleDriveToken();
  if (!token) return;
  const cfg = getGDriveConfig();
  const tbody = document.getElementById("gdriveProjectsTableBody");
  tbody.innerHTML = `<tr><td colspan="4" class="py-4 text-center text-sky-300">กำลังโหลดรายการโครงการจาก Google Drive...</td></tr>`;

  try {
    const qParts = [
      "trashed = false",
      "mimeType = 'application/json'",
      "name contains '.hiroisho.json'"
    ];
    if (cfg.folderId) {
      qParts.push(`'${cfg.folderId.replace(/'/g, "\\'")}' in parents`);
    }
    const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qParts.join(" and "))}&fields=files(id,name,size,modifiedTime)&orderBy=modifiedTime desc&pageSize=30`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      if (res.status === 401) {
        gdriveAccessToken = null;
        gdriveTokenExpiry = 0;
        updateGDriveUIState();
      }
      const errText = await res.text();
      throw new Error(errText || `HTTP ${res.status}`);
    }
    const data = await res.json();
    const files = data.files || [];

    if (files.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="py-4 text-center text-slate-500">ยังไม่พบไฟล์โครงการ (.hiroisho.json) บน Google Drive</td></tr>`;
      return;
    }

    tbody.innerHTML = files.map(f => {
      const kb = f.size ? `${(Number(f.size) / 1024).toFixed(1)} KB` : "-";
      const dt = f.modifiedTime ? new Date(f.modifiedTime).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" }) : "-";
      return `
        <tr class="hover:bg-slate-800/40">
          <td class="py-2 px-3 font-bold text-white">${escapeHtml(f.name)}</td>
          <td class="py-2 px-3 text-center font-mono text-slate-400">${kb}</td>
          <td class="py-2 px-3 text-slate-400">${dt}</td>
          <td class="py-2 px-3 text-right space-x-1 whitespace-nowrap">
            <button data-opendrive="${f.id}" data-drivename="${escapeHtml(f.name)}" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold">เปิดทำต่อ</button>
            <button data-deldrive="${f.id}" data-drivename="${escapeHtml(f.name)}" class="px-2 py-1 rounded bg-rose-600/80 hover:bg-rose-600 text-white">ลบ</button>
          </td>
        </tr>
      `;
    }).join("");
  } catch (err) {
    console.error(err);
    tbody.innerHTML = `<tr><td colspan="4" class="py-4 text-center text-rose-400">โหลดรายการ Drive ไม่สำเร็จ: ${escapeHtml(err.message)}</td></tr>`;
  }
}

let driveUploadPromise = null;
const DRIVE_ROOM_BLOCK_MSG = "ในห้องแชร์ เฉพาะ Host เท่านั้นที่เซฟขึ้น Drive ได้";

// อัปโหลดไฟล์โครงการขึ้น Drive — ใช้ token ที่มีอยู่เท่านั้น (ไม่เปิดหน้าต่างขออนุญาต)
// ถ้ามีการอัปโหลดค้างอยู่ จะใช้คำขอเดิมต่อ (กันสร้างไฟล์ซ้ำเมื่อกดซ้ำ)
function uploadProjectToDrive(options = {}) {
  if (driveUploadPromise) return driveUploadPromise;
  driveUploadPromise = doUploadProjectToDrive(options).finally(() => {
    driveUploadPromise = null;
  });
  return driveUploadPromise;
}

async function doUploadProjectToDrive({ silent = false } = {}) {
  if (isDriveSaveBlockedByRoom()) throw new Error(DRIVE_ROOM_BLOCK_MSG);
  const token = gdriveAccessToken && Date.now() < gdriveTokenExpiry ? gdriveAccessToken : null;
  if (!token) throw new Error("ต้องเชื่อมต่อ Google Drive ก่อน");
  const cfg = getGDriveConfig();
  const payload = buildProjectExportPayload();
  const jsonStr = JSON.stringify(payload);
  const fileName = `${state.project.name || "โครงการ"}.hiroisho.json`;

  if (!silent) showToast("กำลังอัปโหลดโครงการขึ้น Google Drive...", "info");
  const targetFileId = state.project.driveFileId || null;

  if (!targetFileId) {
    const metadata = {
      name: fileName,
      mimeType: "application/json"
    };
    if (cfg.folderId) metadata.parents = [cfg.folderId];

    const boundary = "-------hiroisho_boundary_" + Date.now();
    const multipartBody =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json\r\n\r\n` +
      `${jsonStr}\r\n` +
      `--${boundary}--`;

    const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`
      },
      body: multipartBody
    });
    if (!res.ok) throw new Error(await res.text());
    const created = await res.json();
    state.project.driveFileId = created.id;
    await saveProjectToLocalHistory();
  } else {
    const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(targetFileId)}?uploadType=media`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: jsonStr
    });
    if (!res.ok) throw new Error(await res.text());
  }
  return fileName;
}

async function saveCurrentProjectToGoogleDrive() {
  if (isDriveSaveBlockedByRoom()) {
    showToast(DRIVE_ROOM_BLOCK_MSG, "warn");
    return;
  }
  const token = await ensureGoogleDriveToken();
  if (!token) return;
  try {
    const fileName = await uploadProjectToDrive();
    markDriveAutoSaveClean();
    showToast(`บันทึก "${fileName}" บน Google Drive เรียบร้อยแล้ว`, "success");
    await listGoogleDriveProjects();
  } catch (err) {
    console.error(err);
    showToast("อัปโหลดขึ้น Google Drive ไม่สำเร็จ: " + err.message, "error");
  }
}

// ==================== 12C. AUTO-SAVE ขึ้น GOOGLE DRIVE ====================
// จังหวะเซฟ: หลังรายการเปลี่ยน 25 วินาที (รอให้หยุดแก้ก่อน) แต่ไม่ช้ากว่า 3 นาที,
// และเซฟอีกครั้งเมื่อสลับแท็บ/ซ่อนหน้าต่าง
const DRIVE_AUTOSAVE_KEY = "hiroisho_gdrive_autosave";
const DRIVE_AUTOSAVE_DEBOUNCE_MS = 25000;
const DRIVE_AUTOSAVE_MAX_WAIT_MS = 180000;
const driveAutoSave = {
  enabled: localStorage.getItem(DRIVE_AUTOSAVE_KEY) !== "0",
  dirty: false,
  timer: null,
  firstDirtyAt: 0,
  inFlight: false,
  againAfter: false,
  lastSavedAt: 0,
  lastError: ""
};

function hasFreshDriveToken() {
  return Boolean(gdriveAccessToken && Date.now() < gdriveTokenExpiry);
}

// ในห้องแชร์ ให้เฉพาะ Host เซฟขึ้น Drive (คนอื่นเซฟพร้อมกันจะเกิดไฟล์/ข้อมูลซ้ำ)
// นอกห้องแชร์ (ทำคนเดียว / ออฟไลน์) เซฟได้ตามปกติ
function isDriveSaveBlockedByRoom() {
  return Boolean(state.roomId) && !state.isHost;
}

function renderDriveAutoSaveStatus() {
  const el = document.getElementById("gdriveAutoSaveStatus");
  const chk = document.getElementById("chkGDriveAutoSave");
  const blocked = isDriveSaveBlockedByRoom();
  if (chk) {
    chk.checked = driveAutoSave.enabled && !blocked;
    chk.disabled = blocked;
    chk.parentElement?.classList.toggle("opacity-60", blocked);
  }
  if (!el) return;
  if (blocked) {
    el.textContent = `🔒 ${DRIVE_ROOM_BLOCK_MSG}`;
  } else if (!driveAutoSave.enabled) {
    el.textContent = "ปิดอยู่";
  } else if (!state.project?.driveFileId) {
    el.textContent = "ยังไม่มีไฟล์บน Drive — กดอัปโหลดครั้งแรกก่อน";
  } else if (!hasFreshDriveToken()) {
    el.textContent = "⏸ หยุดชั่วคราว: ต้องเชื่อมต่อ Drive ใหม่";
  } else if (driveAutoSave.inFlight) {
    el.textContent = "☁️ กำลังเซฟ...";
  } else if (driveAutoSave.lastError) {
    el.textContent = `เซฟไม่สำเร็จ: ${driveAutoSave.lastError} (จะลองใหม่เมื่อแก้ข้อมูลหรือสลับแท็บ)`;
  } else if (driveAutoSave.dirty) {
    el.textContent = "รอเซฟ...";
  } else if (driveAutoSave.lastSavedAt) {
    el.textContent = `เซฟล่าสุด ${new Date(driveAutoSave.lastSavedAt).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}`;
  } else {
    el.textContent = "พร้อมเซฟอัตโนมัติ";
  }
}

function markDriveAutoSaveDirty() {
  if (isDriveSaveBlockedByRoom() || !driveAutoSave.enabled || !state.project?.driveFileId) {
    renderDriveAutoSaveStatus();
    return;
  }
  driveAutoSave.dirty = true;
  driveAutoSave.lastError = "";
  const now = Date.now();
  if (!driveAutoSave.firstDirtyAt) driveAutoSave.firstDirtyAt = now;
  clearTimeout(driveAutoSave.timer);
  const wait = Math.max(1000, Math.min(DRIVE_AUTOSAVE_DEBOUNCE_MS, driveAutoSave.firstDirtyAt + DRIVE_AUTOSAVE_MAX_WAIT_MS - now));
  driveAutoSave.timer = setTimeout(() => {
    driveAutoSave.timer = null;
    flushDriveAutoSave();
  }, wait);
  renderDriveAutoSaveStatus();
}

// ล้างงานค้าง/ตัวจับเวลา/ข้อความ error ของโครงการเดิม โดยไม่แตะเวลาที่เซฟล่าสุด
function resetDriveAutoSaveTracking() {
  clearTimeout(driveAutoSave.timer);
  driveAutoSave.timer = null;
  driveAutoSave.dirty = false;
  driveAutoSave.firstDirtyAt = 0;
  driveAutoSave.againAfter = false;
  driveAutoSave.lastError = "";
}

function markDriveAutoSaveClean() {
  resetDriveAutoSaveTracking();
  driveAutoSave.lastSavedAt = Date.now();
  renderDriveAutoSaveStatus();
}

// ก่อนสลับโครงการ: เก็บงานค้างของโครงการเดิมก่อน แล้วล้างสถานะ
// กันไม่ให้ข้อมูลของโครงการใหม่ถูกอัปโหลดทับไฟล์ของโครงการเดิม
async function prepareDriveAutoSaveForProjectSwitch() {
  try {
    await flushDriveAutoSave();
    if (driveUploadPromise) await driveUploadPromise;
  } catch (err) {
    console.error(err);
  }
  resetDriveAutoSaveTracking();
}

async function flushDriveAutoSave() {
  if (!driveAutoSave.dirty) return;
  if (isDriveSaveBlockedByRoom() || !driveAutoSave.enabled || !state.project?.driveFileId || !hasFreshDriveToken()) {
    renderDriveAutoSaveStatus();
    return;
  }
  if (driveAutoSave.inFlight) {
    driveAutoSave.againAfter = true;
    return;
  }
  driveAutoSave.inFlight = true;
  driveAutoSave.dirty = false;
  driveAutoSave.firstDirtyAt = 0;
  renderDriveAutoSaveStatus();
  try {
    await uploadProjectToDrive({ silent: true });
    driveAutoSave.inFlight = false;
    markDriveAutoSaveClean();
  } catch (err) {
    console.error(err);
    driveAutoSave.inFlight = false;
    driveAutoSave.lastError = err.message;
    driveAutoSave.dirty = true;
    renderDriveAutoSaveStatus();
  }
  if (driveAutoSave.againAfter) {
    driveAutoSave.againAfter = false;
    markDriveAutoSaveDirty();
  }
}

function setDriveAutoSaveEnabled(enabled) {
  if (enabled && isDriveSaveBlockedByRoom()) {
    showToast(DRIVE_ROOM_BLOCK_MSG, "warn");
    renderDriveAutoSaveStatus();
    return;
  }
  driveAutoSave.enabled = enabled;
  localStorage.setItem(DRIVE_AUTOSAVE_KEY, enabled ? "1" : "0");
  if (!enabled) {
    clearTimeout(driveAutoSave.timer);
    driveAutoSave.timer = null;
    driveAutoSave.dirty = false;
    driveAutoSave.firstDirtyAt = 0;
  }
  renderDriveAutoSaveStatus();
}

async function loadProjectFromGoogleDrive(fileId, fileName = "") {
  const token = await ensureGoogleDriveToken();
  if (!token) return;
  showToast(`กำลังดาวน์โหลด "${fileName || "โครงการ"}" จาก Google Drive...`, "info");
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) throw new Error(await res.text());
    const parsed = await res.json();
    const projData = parsed.project || parsed;
    projData.driveFileId = fileId;

    if (parsed.masterDb) {
      mergeProjectMasterDb(parsed.masterDb);
      await saveAndSyncMasterDb();
    }

    await loadProjectIntoWorkspace(projData);
    await saveProjectToLocalHistory();
    resetDriveAutoSaveTracking(); // ข้อมูลที่เพิ่งโหลดมาไม่ต้องอัปโหลดกลับ
    showToast(`เปิดโครงการ "${projData.name}" จาก Google Drive สำเร็จ`, "success");
  } catch (err) {
    console.error(err);
    showToast("เปิดโครงการจาก Google Drive ไม่สำเร็จ: " + err.message, "error");
  }
}

async function deleteProjectFromGoogleDrive(fileId, fileName = "") {
  const token = await ensureGoogleDriveToken();
  if (!token) return;
  openConfirmOrPasswordModal({
    title: "ยืนยันการลบไฟล์บน Google Drive",
    desc: `ต้องการลบไฟล์ "${fileName}" ออกจาก Google Drive ใช่หรือไม่?`,
    requirePassword: false,
    onConfirm: async () => {
      try {
        const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok && res.status !== 204) throw new Error(await res.text());
        if (state.project.driveFileId === fileId) state.project.driveFileId = null;
        showToast(`ลบ "${fileName}" บน Google Drive เรียบร้อย`, "info");
        await listGoogleDriveProjects();
      } catch (err) {
        showToast("ลบไฟล์บน Drive ไม่สำเร็จ: " + err.message, "error");
      }
    }
  });
}

// ==================== 13. AI ASSISTANT (FREE-FORM ZONE + MULTI-LEGEND AUTO COLOR COUNT + WIRE TAKEOFF) ====================
const aiAssistantState = {
  provider: localStorage.getItem("hiroisho_ai_provider") || "openrouter",
  customEndpoint: localStorage.getItem("hiroisho_ai_custom_endpoint") || "",
  apiKey: localStorage.getItem("hiroisho_ai_api_key") || localStorage.getItem("hiroisho_openrouter_api_key") || "",
  model: localStorage.getItem("hiroisho_ai_model") || localStorage.getItem("hiroisho_openrouter_model") || "google/gemini-3.5-flash",
  messages: [],
  pendingAttachments: [],
  legendRefDataUrl: null,
  scannedLegendItems: [],
  lastAiBatchItemIds: [],
  isBusy: false
};

function syncZoneShapeButtonsUI() {
  document.querySelectorAll(".zone-shape-btn").forEach(btn => {
    const isActive = btn.dataset.zoneshape === state.aiZoneShape;
    btn.className = isActive
      ? "zone-shape-btn px-2 py-0.5 rounded bg-purple-600 text-white font-bold text-[10px]"
      : "zone-shape-btn px-2 py-0.5 rounded text-slate-300 hover:bg-slate-800 font-semibold text-[10px]";
  });
  updatePolyZoneButtons();
}

function getAiRegionRealMeters(box) {
  const pdf = getActivePdf();
  const ptW = pdf?.pagePtWidth || 841.89;
  const ptH = pdf?.pagePtHeight || 595.28;
  const scaleDenom = getCurrentPageScale() || 100;
  const mmPerPt = 25.4 / 72;
  const wMeters = Math.abs(box.xMax - box.xMin) * ptW * mmPerPt * scaleDenom / 1000;
  const hMeters = Math.abs(box.yMax - box.yMin) * ptH * mmPerPt * scaleDenom / 1000;
  return { wMeters, hMeters, areaSqm: wMeters * hMeters };
}

function updateAiRegionDimBadge(box) {
  const badge = document.getElementById("aiRegionDimBadge");
  if (!badge) return;
  if (!box) {
    badge.classList.add("hidden");
    return;
  }
  const d = getAiRegionRealMeters(box);
  badge.textContent = `${d.wMeters.toFixed(1)}m × ${d.hMeters.toFixed(1)}m`;
  badge.classList.remove("hidden");
}

function getAiRectHandles(box) {
  const xm = (box.xMin + box.xMax) * 0.5;
  const ym = (box.yMin + box.yMax) * 0.5;
  return [
    { id: "nw", x: box.xMin, y: box.yMin },
    { id: "n",  x: xm,       y: box.yMin },
    { id: "ne", x: box.xMax, y: box.yMin },
    { id: "e",  x: box.xMax, y: ym },
    { id: "se", x: box.xMax, y: box.yMax },
    { id: "s",  x: xm,       y: box.yMax },
    { id: "sw", x: box.xMin, y: box.yMax },
    { id: "w",  x: box.xMin, y: ym }
  ];
}

function hitTestAiDraftBox(norm, box) {
  const overlay = document.getElementById("overlayRenderCanvas");
  const rect = overlay ? overlay.getBoundingClientRect() : { width: 1000, height: 1000 };
  if (!Array.isArray(box.polygon)) {
    const handles = getAiRectHandles(box);
    for (const h of handles) {
      const distPx = Math.hypot((norm.x - h.x) * rect.width, (norm.y - h.y) * rect.height);
      if (distPx <= 14) return h.id;
    }
    if (norm.x >= box.xMin && norm.x <= box.xMax && norm.y >= box.yMin && norm.y <= box.yMax) {
      return "move";
    }
  } else if (isPointInPolygonNorm(norm, box.polygon)) {
    return "move";
  }
  return null;
}

function applyAiDraftBoxTransform(norm) {
  const handle = state.aiRegionActiveHandle;
  const orig = state.aiRegionDragOrigin;
  if (!handle || !orig) return;
  const dx = norm.x - orig.mouseNorm.x;
  const dy = norm.y - orig.mouseNorm.y;
  const ob = orig.box;
  const minSpan = 0.01;

  if (handle === "move") {
    const w = ob.xMax - ob.xMin;
    const h = ob.yMax - ob.yMin;
    const nxMin = Math.min(1 - w, Math.max(0, ob.xMin + dx));
    const nyMin = Math.min(1 - h, Math.max(0, ob.yMin + dy));
    const actualDx = nxMin - ob.xMin;
    const actualDy = nyMin - ob.yMin;
    const updated = {
      ...ob,
      xMin: nxMin,
      yMin: nyMin,
      xMax: nxMin + w,
      yMax: nyMin + h
    };
    if (Array.isArray(ob.polygon)) {
      updated.polygon = ob.polygon.map(p => ({ x: p.x + actualDx, y: p.y + actualDy }));
    }
    state.aiRegionDraftBox = updated;
    return;
  }

  let { xMin, yMin, xMax, yMax } = ob;
  if (handle.includes("w")) xMin = Math.min(xMax - minSpan, Math.max(0, ob.xMin + dx));
  if (handle.includes("e")) xMax = Math.max(xMin + minSpan, Math.min(1, ob.xMax + dx));
  if (handle.includes("n")) yMin = Math.min(yMax - minSpan, Math.max(0, ob.yMin + dy));
  if (handle.includes("s")) yMax = Math.max(yMin + minSpan, Math.min(1, ob.yMax + dy));
  state.aiRegionDraftBox = { xMin, yMin, xMax, yMax };
}

function updateAiRepeatZoneButtonUI() {
  const btn = document.getElementById("btnAiRepeatLastZone");
  if (!btn) return;
  const pdf = getActivePdf();
  const hasValidLast = Boolean(
    state.aiLastZoneBox &&
    state.aiLastZoneMode &&
    pdf &&
    state.aiLastZonePdfId === pdf.id &&
    state.aiLastZonePage === state.project.activePage
  );
  btn.classList.toggle("hidden", !hasValidLast);
}

function updateAiRegionBannerControls() {
  const btnConfirm = document.getElementById("btnConfirmPolyZone");
  const btnUndo = document.getElementById("btnUndoPolyPoint");
  const btnRedraw = document.getElementById("btnRedrawAiRegion");
  const shapeSel = document.getElementById("aiBannerShapeSelector");
  const textEl = document.getElementById("aiRegionBannerText");

  const hasDraft = Boolean(state.aiRegionMode && state.aiRegionDraftBox);
  const isPolyActive = Boolean(state.aiRegionMode && !hasDraft && state.aiZoneShape === "poly");

  if (btnConfirm) {
    btnConfirm.classList.toggle("hidden", !(hasDraft || (isPolyActive && state.aiRegionPolygonPoints.length >= 3)));
    btnConfirm.textContent = hasDraft ? "✔ ยืนยันพื้นที่โซน (Enter)" : "✔ ยืนยันพื้นที่หลายเหลี่ยม";
  }
  if (btnUndo) {
    btnUndo.classList.toggle("hidden", !(isPolyActive && state.aiRegionPolygonPoints.length > 0));
  }
  if (btnRedraw) {
    btnRedraw.classList.toggle("hidden", !hasDraft);
  }
  if (shapeSel) {
    const fixedRectMode = state.aiRegionMode === "legend" || state.aiRegionMode === "legendref" || state.aiRegionMode === "snapchat";
    shapeSel.classList.toggle("hidden", fixedRectMode);
  }
  if (hasDraft && textEl) {
    textEl.textContent = "✨ ปรับขนาดมุมกรอบ/เลื่อนตำแหน่งได้ หรือกด ✔ ยืนยันเพื่อส่งให้ AI";
  }
}

function updatePolyZoneButtons() {
  updateAiRegionBannerControls();
}

function enterAiRegionSelectionMode(mode, forceShape = null) {
  if (!getActivePdf()) {
    showToast("กรุณาเปิดไฟล์ PDF แบบแปลนก่อน", "warn");
    return;
  }
  resetRoutingState();
  if (forceShape) {
    state.aiZoneShape = forceShape;
    syncZoneShapeButtonsUI();
  }
  state.aiRegionMode = mode;
  state.aiRegionStartNorm = null;
  state.aiRegionCurrentNorm = null;
  state.aiRegionPolygonPoints = [];
  state.isDrawingFreehandZone = false;
  state.aiRegionDraftBox = null;
  state.aiRegionActiveHandle = null;
  state.aiRegionDragOrigin = null;

  const shapeHint = state.aiZoneShape === "poly"
    ? "คลิกปักจุดรอบพื้นที่หลายเหลี่ยม (คลิกจุดแรกหรือกดปุ่มยืนยันเมื่อครบ)"
    : state.aiZoneShape === "lasso"
      ? "กดค้างแล้ววาดเส้นล้อมรอบพื้นที่รูปทรงอิสระ"
      : "ลากกรอบสี่เหลี่ยมคลุมพื้นที่ (ปรับขนาดได้ก่อนยืนยัน)";

  const banner = document.getElementById("aiRegionBanner");
  const textEl = document.getElementById("aiRegionBannerText");
  const labels = {
    autocount: `🤖 นับอุปกรณ์ในโซน: ${shapeHint}`,
    autocount_legend_all: `🎨 นับทุกชนิดตาม Legend ในโซน: ${shapeHint}`,
    autowire: `〰️ ถอดสาย/ท่อในโซน: ${shapeHint}`,
    legend: "📥 ลากกรอบสี่เหลี่ยมคลุมตาราง Legend / 凡例 ที่ต้องการสแกน",
    legendref: "🎯 ลากกรอบสี่เหลี่ยมคลุมสัญลักษณ์ในตาราง Legend เพื่อจับภาพอ้างอิง",
    snapchat: "✂️ ลากกรอบแคปโซนส่งเข้าช่องแชต AI"
  };
  if (textEl) textEl.textContent = labels[mode] || `🤖 เลือกพื้นที่โซน: ${shapeHint}`;
  if (banner) banner.classList.remove("hidden");
  updateAiRegionDimBadge(null);
  updateAiRegionBannerControls();
  updateCadCrosshairMode();
  renderOverlay();
}

function exitAiRegionSelectionMode() {
  state.aiRegionMode = null;
  state.aiRegionStartNorm = null;
  state.aiRegionCurrentNorm = null;
  state.aiRegionPolygonPoints = [];
  state.isDrawingFreehandZone = false;
  state.aiRegionDraftBox = null;
  state.aiRegionActiveHandle = null;
  state.aiRegionDragOrigin = null;
  const banner = document.getElementById("aiRegionBanner");
  if (banner) banner.classList.add("hidden");
  updateAiRegionDimBadge(null);
  updateAiRegionBannerControls();
  updateCadCrosshairMode();
  renderOverlay();
}

function finalizePolygonZoneSelection() {
  if (state.aiRegionDraftBox) {
    dispatchCompletedAiZone(state.aiRegionDraftBox);
    return;
  }
  const pts = [...state.aiRegionPolygonPoints];
  if (pts.length < 3) {
    showToast("กรุณาคลิกปักจุดอย่างน้อย 3 จุดเพื่อสร้างพื้นที่โซน", "warn");
    return;
  }
  const box = getPolygonBoundingBox(pts);
  dispatchCompletedAiZone(box);
}

function dispatchCompletedAiZone(box) {
  const completedMode = state.aiRegionMode;
  const pdf = getActivePdf();
  if (pdf && completedMode) {
    state.aiLastZoneBox = JSON.parse(JSON.stringify(box));
    state.aiLastZoneMode = completedMode;
    state.aiLastZonePdfId = pdf.id;
    state.aiLastZonePage = state.project.activePage;
  }
  exitAiRegionSelectionMode();
  updateAiRepeatZoneButtonUI();
  openAiChatDrawer();
  if (completedMode === "autocount") {
    runAiAutoCount(box);
  } else if (completedMode === "autocount_legend_all") {
    runAiAutoCountAllFromLegend(box);
  } else if (completedMode === "autowire") {
    runAiAutoWire(box);
  } else if (completedMode === "legend") {
    runAiLegendScan(box);
  } else if (completedMode === "legendref") {
    const refUrl = captureBlueprintCropDataUrl(box, 2200);
    if (refUrl) {
      aiAssistantState.legendRefDataUrl = refUrl;
      document.getElementById("aiLegendRefStatus").textContent = `📌 ภาพ Legend อ้างอิง: บันทึกแล้ว (หน้า ${state.project.activePage})`;
      document.getElementById("aiLegendRefStatus").className = "text-[10px] text-emerald-300 font-semibold truncate";
      document.getElementById("btnAiClearLegendRef").classList.remove("hidden");
      showToast("บันทึกภาพ Legend อ้างอิงสำเร็จ (พร้อมใช้นับทุกชนิดและแยกสีอัตโนมัติ)", "success");
    }
  } else if (completedMode === "snapchat") {
    const snapUrl = captureBlueprintCropDataUrl(box, 2200);
    if (snapUrl) {
      addAiChatAttachment({
        id: `snap_${Date.now()}`,
        name: `Snap_P${state.project.activePage}.jpg`,
        type: "image",
        dataUrl: snapUrl
      });
      document.getElementById("inputAiQaPrompt").focus();
      showToast("แคปโซนใส่ช่องแชต AI เรียบร้อย", "success");
    }
  }
}

function syncAiSettingsUI() {
  const provSel = document.getElementById("selectAiProvider");
  const customGrp = document.getElementById("aiCustomEndpointGroup");
  const customInp = document.getElementById("inputAiCustomEndpoint");
  const keyInp = document.getElementById("inputOpenRouterApiKey");
  const modelInp = document.getElementById("inputAiModelName");

  if (provSel) provSel.value = aiAssistantState.provider;
  if (customGrp) customGrp.classList.toggle("hidden", aiAssistantState.provider !== "custom");
  if (customInp) customInp.value = aiAssistantState.customEndpoint;
  if (keyInp) keyInp.value = aiAssistantState.apiKey;
  if (modelInp) {
    let m = aiAssistantState.model || "";
    if (aiAssistantState.provider === "gemini" && m.startsWith("google/")) m = m.replace(/^google\//, "");
    if (aiAssistantState.provider === "openai" && m.startsWith("openai/")) m = m.replace(/^openai\//, "");
    modelInp.value = m;
  }
}

function openAiChatDrawer() {
  document.getElementById("rightSidebar").classList.add("hidden");
  document.getElementById("aiChatDrawer").classList.remove("hidden");
  document.getElementById("aiChatDrawer").classList.add("flex");
  syncAiEquipmentSelect();
  syncAiSettingsUI();
  syncZoneShapeButtonsUI();
  updateUndoRedoButtonsUI();
  updateAiRepeatZoneButtonUI();
  updateCadCrosshairMode();
}

function closeAiChatDrawer() {
  document.getElementById("aiChatDrawer").classList.add("hidden");
  document.getElementById("aiChatDrawer").classList.remove("flex");
  updateCadCrosshairMode();
}

function renderAiChatMessages() {
  const listEl = document.getElementById("aiChatMessagesList");
  if (!listEl) return;
  if (aiAssistantState.messages.length === 0) {
    listEl.innerHTML = `
      <div class="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-[11px] leading-relaxed">
        สวัสดีครับ! สามารถเลือก <b>รูปทรงโซน (สี่เหลี่ยม / หลายเหลี่ยม / วาดอิสระ)</b> เพื่อ <b>นับอุปกรณ์ทั้งหมดตาม Legend พร้อมแยกสีอัตโนมัติ</b>, <b>แยกชนิดสายและถอดปริมาณ</b> หรือพิมพ์ถามเกี่ยวกับแบบแปลนหน้านี้ได้เลยครับ
      </div>
    `;
    return;
  }
  listEl.innerHTML = aiAssistantState.messages.map(m => {
    const isUser = m.role === "user";
    const thumbsHtml = Array.isArray(m.images) && m.images.length > 0
      ? `<div class="flex flex-wrap gap-1 mt-1.5">${m.images.map(src => `<img src="${src}" class="h-14 w-auto rounded border border-slate-700 object-cover" />`).join("")}</div>`
      : "";
    return `
      <div class="p-2.5 rounded-xl ${isUser ? "bg-purple-950/60 border border-purple-500/40 ml-4 text-purple-100" : "bg-slate-900 border border-slate-800 mr-2 text-slate-200"} text-[11px] leading-relaxed whitespace-pre-wrap break-words">
        <div class="text-[10px] font-bold mb-0.5 ${isUser ? "text-purple-300" : "text-emerald-400"}">${isUser ? "คุณ" : "ผู้ช่วย AI"}</div>
        <div>${escapeHtml(m.text)}</div>
        ${thumbsHtml}
      </div>
    `;
  }).join("");
  listEl.scrollTop = listEl.scrollHeight;
}

function renderAiChatAttachmentsBar() {
  const bar = document.getElementById("aiChatAttachmentsBar");
  if (!bar) return;
  if (aiAssistantState.pendingAttachments.length === 0) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = aiAssistantState.pendingAttachments.map((att, idx) => `
    <div class="relative flex items-center gap-1 bg-slate-950 border border-slate-700 rounded-lg px-1.5 py-1 text-[10px] text-slate-200">
      <img src="${att.dataUrl}" class="w-8 h-8 object-cover rounded" />
      <span class="max-w-[80px] truncate">${escapeHtml(att.name)}</span>
      <button type="button" data-rmaiatt="${idx}" class="text-rose-400 hover:text-rose-300 font-bold px-1">✕</button>
    </div>
  `).join("");
}

function addAiChatAttachment(att) {
  aiAssistantState.pendingAttachments.push(att);
  renderAiChatAttachmentsBar();
}

function appendAiMessage(role, text, images = []) {
  aiAssistantState.messages.push({ role, text, images });
  renderAiChatMessages();
}

// Capture cropped image; if box.polygon exists, dim outside polygon so AI focuses strictly inside the free-form zone
function drawCoordinateGridForAi(ctx, outW, outH) {
  ctx.save();
  const step = 0.1;
  ctx.font = "bold 11px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (let i = 1; i <= 9; i++) {
    const t = +(i * step).toFixed(1);
    const gx = Math.round(t * outW);
    const gy = Math.round(t * outH);

    // Subtle dashed grid lines
    ctx.strokeStyle = "rgba(14, 116, 144, 0.18)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, outH);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(outW, gy);
    ctx.stroke();

    ctx.setLineDash([]);

    // Top & bottom X coordinate labels
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fillRect(gx - 15, 2, 30, 14);
    ctx.fillRect(gx - 15, outH - 16, 30, 14);
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(t.toFixed(1), gx, 9);
    ctx.fillText(t.toFixed(1), gx, outH - 9);

    // Left & right Y coordinate labels
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.fillRect(2, gy - 7, 28, 14);
    ctx.fillRect(outW - 30, gy - 7, 28, 14);
    ctx.fillStyle = "#f472b6";
    ctx.fillText(t.toFixed(1), 16, gy);
    ctx.fillText(t.toFixed(1), outW - 16, gy);
  }
  ctx.restore();
}

function resolveNormalizedPointFromAi(pt, box) {
  let rx = Number(pt?.x);
  let ry = Number(pt?.y);
  if (Array.isArray(pt?.bbox) && pt.bbox.length === 4) {
    const ymin = Number(pt.bbox[0]);
    const xmin = Number(pt.bbox[1]);
    const ymax = Number(pt.bbox[2]);
    const xmax = Number(pt.bbox[3]);
    if (![ymin, xmin, ymax, xmax].some(Number.isNaN)) {
      rx = (xmin + xmax) * 0.5;
      ry = (ymin + ymax) * 0.5;
    }
  }
  if (Number.isNaN(rx) || Number.isNaN(ry) || rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;

  const globalX = box ? (box.xMin + rx * (box.xMax - box.xMin)) : rx;
  const globalY = box ? (box.yMin + ry * (box.yMax - box.yMin)) : ry;
  return {
    x: Math.min(0.999, Math.max(0.001, globalX)),
    y: Math.min(0.999, Math.max(0.001, globalY))
  };
}

function dedupeNearbyPoints(points, minDist = 0.006) {
  const accepted = [];
  for (const p of points) {
    const tooClose = accepted.some(q => Math.hypot(p.x - q.x, p.y - q.y) < minDist);
    if (!tooClose) accepted.push(p);
  }
  return accepted;
}

// ==================== 13.0 LOCAL VISION HELPERS (snap dots to symbols, trace wires on drawn lines) ====================
async function loadVisionImageData(dataUrl, maxSide = 1800) {
  if (!dataUrl) return null;
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("โหลดภาพสำหรับวิเคราะห์ไม่สำเร็จ"));
    im.src = dataUrl;
  });
  const sw = img.naturalWidth || 1;
  const sh = img.naturalHeight || 1;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(8, Math.round(sw * scale));
  const h = Math.max(8, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// mask = pixels that look like drawing content (dark ink, colored symbols); excludes white paper
function buildVisionMask(imgData, inkOnly = false) {
  const { data, width, height } = imgData;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    mask[p] = (lum < 205 && (!inkOnly || sat < 105)) ? 1 : 0;
  }
  return mask;
}

async function captureVisionMasks(box) {
  try {
    const url = captureBlueprintCropDataUrl(box, 2200, false, false);
    const imgData = await loadVisionImageData(url, 1400);
    if (!imgData) return null;
    return {
      W: imgData.width,
      H: imgData.height,
      mask: buildVisionMask(imgData, false),
      inkMask: buildVisionMask(imgData, true)
    };
  } catch (err) {
    console.warn("Local vision analysis unavailable:", err);
    return null;
  }
}

// Pull each AI point onto the nearest symbol mark, then to that mark's local centroid.
// Points with no ink/colored mark nearby are dropped so stray dots do not land on empty paper.
function refineVisionPoints(points, vision) {
  if (!vision) return points;
  const { mask, W, H } = vision;
  const searchR = Math.max(8, Math.round(Math.min(W, H) * 0.025));
  const centerR = 18;
  const out = [];

  for (const pt of points) {
    const px = Math.round(pt.x * W);
    const py = Math.round(pt.y * H);
    let bestX = -1, bestY = -1, bestD = Infinity;
    for (let y = Math.max(0, py - searchR); y <= Math.min(H - 1, py + searchR); y++) {
      for (let x = Math.max(0, px - searchR); x <= Math.min(W - 1, px + searchR); x++) {
        if (!mask[y * W + x]) continue;
        const d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < bestD) { bestD = d; bestX = x; bestY = y; }
      }
    }
    if (bestX < 0) continue;

    let minX = W, minY = H, maxX = -1, maxY = -1, hits = 0;
    for (let y = Math.max(0, bestY - centerR); y <= Math.min(H - 1, bestY + centerR); y++) {
      for (let x = Math.max(0, bestX - centerR); x <= Math.min(W - 1, bestX + centerR); x++) {
        if (!mask[y * W + x]) continue;
        const dx = x - bestX, dy = y - bestY;
        if (dx * dx + dy * dy > centerR * centerR) continue;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        hits++;
      }
    }
    if (hits >= 4) out.push({ x: (minX + maxX) / (2 * W), y: (minY + maxY) / (2 * H) });
  }
  return out;
}

function snapPointToMask(px, py, mask, W, H, maxR) {
  const cx = Math.round(px), cy = Math.round(py);
  if (cx >= 0 && cy >= 0 && cx < W && cy < H && mask[cy * W + cx]) return { x: cx, y: cy };
  for (let r = 1; r <= maxR; r++) {
    let best = null;
    let bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        if (!mask[y * W + x]) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
    }
    if (best) return best;
  }
  return null;
}

// Keep thin CAD lines when scaling down: a target pixel is ink if any source pixel in its block is ink
function downscaleVisionMask(mask, W, H, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const w = Math.max(8, Math.round(W * scale));
  const h = Math.max(8, Math.round(H * scale));
  if (scale >= 0.999) return { mask, W, H, scale: 1 };
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy0 = Math.floor((y * H) / h);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * H) / h));
    for (let x = 0; x < w; x++) {
      const sx0 = Math.floor((x * W) / w);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * W) / w));
      let hit = 0;
      for (let sy = sy0; sy < sy1 && !hit; sy++) {
        const row = sy * W;
        for (let sx = sx0; sx < sx1; sx++) {
          if (mask[row + sx]) { hit = 1; break; }
        }
      }
      out[y * w + x] = hit;
    }
  }
  return { mask: out, W: w, H: h, scale };
}

function simplifyPathPx(points, tolerance) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const tol2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    const p0 = points[a], p1 = points[b];
    const vx = p1.x - p0.x, vy = p1.y - p0.y;
    const len2 = vx * vx + vy * vy;
    let maxD2 = -1, maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      const p = points[i];
      let t = len2 > 0 ? ((p.x - p0.x) * vx + (p.y - p0.y) * vy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const dx = p.x - (p0.x + t * vx), dy = p.y - (p0.y + t * vy);
      const d2 = dx * dx + dy * dy;
      if (d2 > maxD2) { maxD2 = d2; maxIdx = i; }
    }
    if (maxD2 > tol2 && maxIdx > 0) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function findInkPath(mask, W, H, sx, sy, ex, ey) {
  const N = W * H;
  const start = sy * W + sx;
  const goal = ey * W + ex;
  if (start === goal) return [{ x: sx, y: sy }];

  const gScore = new Float32Array(N).fill(Infinity);
  const cameFrom = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const heapIdx = [];
  const heapF = [];
  const heapPush = (idx, f) => {
    let i = heapIdx.length;
    heapIdx.push(idx);
    heapF.push(f);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heapF[parent] <= heapF[i]) break;
      [heapIdx[parent], heapIdx[i]] = [heapIdx[i], heapIdx[parent]];
      [heapF[parent], heapF[i]] = [heapF[i], heapF[parent]];
      i = parent;
    }
  };
  const heapPop = () => {
    const top = heapIdx[0];
    const lastIdx = heapIdx.pop();
    const lastF = heapF.pop();
    if (heapIdx.length > 0) {
      heapIdx[0] = lastIdx;
      heapF[0] = lastF;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heapF.length && heapF[l] < heapF[m]) m = l;
        if (r < heapF.length && heapF[r] < heapF[m]) m = r;
        if (m === i) break;
        [heapIdx[m], heapIdx[i]] = [heapIdx[i], heapIdx[m]];
        [heapF[m], heapF[i]] = [heapF[i], heapF[m]];
        i = m;
      }
    }
    return top;
  };
  const octile = (x, y) => {
    const dx = Math.abs(x - ex), dy = Math.abs(y - ey);
    return Math.max(dx, dy) + 0.41421356 * Math.min(dx, dy);
  };

  gScore[start] = 0;
  heapPush(start, octile(sx, sy));
  while (heapIdx.length > 0) {
    const cur = heapPop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % W;
    const cy = (cur - cx) / W;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const ni = ny * W + nx;
        if (closed[ni]) continue;
        // Heavily prefer drawing ink; jumping across a gap is allowed but expensive
        const step = dx !== 0 && dy !== 0 ? 1.41421356 : 1;
        const cost = step * (mask[ni] ? 1 : 12);
        const ng = gScore[cur] + cost;
        if (ng < gScore[ni]) {
          gScore[ni] = ng;
          cameFrom[ni] = cur;
          heapPush(ni, ng + octile(nx, ny));
        }
      }
    }
  }

  if (goal !== start && cameFrom[goal] === -1) return null;
  const path = [];
  let node = goal;
  while (node !== -1) {
    path.push({ x: node % W, y: Math.floor(node / W) });
    if (node === start) break;
    node = cameFrom[node];
  }
  return path.reverse();
}

function traceInkSegment(a, b, mask, W, H) {
  const pad = Math.round(Math.max(W, H) * 0.06);
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - pad));
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - pad));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a.x, b.x) + pad));
  const y1 = Math.min(H - 1, Math.ceil(Math.max(a.y, b.y) + pad));
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw * bh > 640000) return null;

  const sub = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    const src = (y + y0) * W + x0;
    sub.set(mask.subarray(src, src + bw), y * bw);
  }

  const snapR = Math.max(8, Math.round(Math.max(W, H) * 0.035));
  const s = snapPointToMask(a.x - x0, a.y - y0, sub, bw, bh, snapR);
  const e = snapPointToMask(b.x - x0, b.y - y0, sub, bw, bh, snapR);
  if (!s || !e) return null;

  const path = findInkPath(sub, bw, bh, s.x, s.y, e.x, e.y);
  if (!path || path.length < 2) return null;

  let pathLen = 0;
  for (let i = 1; i < path.length; i++) {
    pathLen += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  }
  const straight = Math.hypot(e.x - s.x, e.y - s.y);
  if (pathLen > straight * 3 + 24) return null;

  return simplifyPathPx(path, 1.4).map(p => ({ x: (p.x + x0) / W, y: (p.y + y0) / H }));
}

function tracePolylineOnVision(points, vision) {
  if (!vision || !Array.isArray(points) || points.length < 2) return points;
  const scaled = downscaleVisionMask(vision.inkMask, vision.W, vision.H, 720);
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = { x: points[i - 1].x * scaled.W, y: points[i - 1].y * scaled.H };
    const b = { x: points[i].x * scaled.W, y: points[i].y * scaled.H };
    const traced = traceInkSegment(a, b, scaled.mask, scaled.W, scaled.H);
    const seg = traced || [{ x: a.x / scaled.W, y: a.y / scaled.H }, { x: b.x / scaled.W, y: b.y / scaled.H }];
    if (out.length > 0 && seg.length > 0) seg.shift();
    out.push(...seg);
  }
  return out.length >= 2 ? out : points;
}

function captureBlueprintCropDataUrl(box = null, maxSidePx = 3600, withGrid = false, withZoneDim = true) {
  const pdfCanvas = document.getElementById("pdfRenderCanvas");
  if (!pdfCanvas || !pdfCanvas.width || !pdfCanvas.height) return null;

  const W = pdfCanvas.width;
  const H = pdfCanvas.height;
  const sx = box ? Math.floor(box.xMin * W) : 0;
  const sy = box ? Math.floor(box.yMin * H) : 0;
  const sw = box ? Math.max(16, Math.floor((box.xMax - box.xMin) * W)) : W;
  const sh = box ? Math.max(16, Math.floor((box.yMax - box.yMin) * H)) : H;

  const scale = Math.min(1, maxSidePx / Math.max(sw, sh));
  const outW = Math.max(16, Math.round(sw * scale));
  const outH = Math.max(16, Math.round(sh * scale));

  const tmp = document.createElement("canvas");
  tmp.width = outW;
  tmp.height = outH;
  const ctx = tmp.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(pdfCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  // If a custom polygon/freehand zone was drawn, visually highlight the boundary & dim exterior
  if (withZoneDim && box && Array.isArray(box.polygon) && box.polygon.length >= 3) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, outW, outH);
    box.polygon.forEach((p, idx) => {
      const px = ((p.x - box.xMin) / Math.max(1e-6, box.xMax - box.xMin)) * outW;
      const py = ((p.y - box.yMin) / Math.max(1e-6, box.yMax - box.yMin)) * outH;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(15, 23, 42, 0.62)";
    ctx.fill("evenodd");

    ctx.beginPath();
    box.polygon.forEach((p, idx) => {
      const px = ((p.x - box.xMin) / Math.max(1e-6, box.xMax - box.xMin)) * outW;
      const py = ((p.y - box.yMin) / Math.max(1e-6, box.yMax - box.yMin)) * outH;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#a855f7";
    ctx.stroke();
    ctx.restore();
  }

  if (withGrid) {
    drawCoordinateGridForAi(ctx, outW, outH);
  }

  return tmp.toDataURL("image/jpeg", 0.95);
}

async function callMultiProviderVisionApi(contentParts, maxTokens = 8192, expectJson = false) {
  const apiKey = (aiAssistantState.apiKey || "").trim();
  if (!apiKey) {
    document.getElementById("aiApiSettingsPanel").classList.remove("hidden");
    throw new Error("กรุณากรอก API Key ในเมนู ⚙️ API ก่อนใช้งาน");
  }

  const provider = aiAssistantState.provider || "openrouter";
  let model = (aiAssistantState.model || "").trim();

  if (provider === "gemini") {
    model = (model || "gemini-3.5-flash").replace(/^google\//, "");
    const geminiParts = [];
    for (const part of contentParts) {
      if (part.type === "text") {
        geminiParts.push({ text: part.text });
      } else if (part.type === "image_url" && part.image_url?.url) {
        const match = part.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          geminiParts.push({
            inlineData: {
              mimeType: match[1],
              data: match[2]
            }
          });
        }
      }
    }
    const generationConfig = {
      temperature: 0.1,
      maxOutputTokens: Math.max(maxTokens, 8192)
    };
    if (expectJson) {
      generationConfig.responseMimeType = "application/json";
    }
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: geminiParts }],
        generationConfig
      })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
    }
    return data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
  }

  let endpointUrl = "https://openrouter.ai/api/v1/chat/completions";
  const headers = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${apiKey}`
  };

  if (provider === "openai") {
    endpointUrl = "https://api.openai.com/v1/chat/completions";
    model = (model || "gpt-4o").replace(/^openai\//, "");
  } else if (provider === "custom") {
    endpointUrl = (aiAssistantState.customEndpoint || "").trim();
    if (!endpointUrl) {
      document.getElementById("aiApiSettingsPanel").classList.remove("hidden");
      throw new Error("กรุณากรอก Custom Endpoint URL ในเมนู ⚙️ API");
    }
    if (!endpointUrl.endsWith("/chat/completions") && !endpointUrl.includes("generateContent")) {
      endpointUrl = endpointUrl.replace(/\/+$/, "") + "/chat/completions";
    }
    model = model || "gpt-4o";
  } else {
    model = model || "google/gemini-3.5-flash";
    headers["HTTP-Referer"] = window.location.origin || "https://hiroisho.app";
    headers["X-Title"] = "Hiroisho Pro";
  }

  const payload = {
    model,
    temperature: 0.1,
    max_tokens: Math.max(maxTokens, 8192),
    messages: [{ role: "user", content: contentParts }]
  };
  if (expectJson && (provider === "openai" || provider === "openrouter")) {
    payload.response_format = { type: "json_object" };
  }

  const res = await fetch(endpointUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  return data?.choices?.[0]?.message?.content || "";
}

function repairTruncatedOrMalformedJson(jsonStr) {
  // 1. Remove JS-style comments outside strings & trailing commas before } or ]
  let s = jsonStr
    .replace(/,\s*([}\]])/g, "$1")
    .trim();

  // Try direct parse first
  try {
    return JSON.parse(s);
  } catch (_) {}

  // 2. Fix missing commas between adjacent objects/arrays/primitives (e.g. `}{` or `][` or `"a""b"` or `0.5"y"`)
  const fixedCommas = s
    .replace(/}\s*{/g, "},{")
    .replace(/]\s*\[/g, "],[")
    .replace(/(\d)\s*"/g, '$1,"')
    .replace(/"\s*"(?!(?:\s*:))/g, '","')
    .replace(/,\s*([}\]])/g, "$1");

  try {
    return JSON.parse(fixedCommas);
  } catch (_) {}

  // 3. Salvage truncated JSON response by walking character-by-character, tracking open brackets/braces,
  // stripping any incomplete trailing key/value/coordinate pair, and closing open containers.
  let inString = false;
  let escape = false;
  const stack = [];
  let lastValidCut = 0;

  for (let i = 0; i < fixedCommas.length; i++) {
    const ch = fixedCommas[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
    } else if (ch === "}" || ch === "]") {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        lastValidCut = i + 1;
      }
    } else if (ch === ",") {
      lastValidCut = i;
    }
  }

  // Try cutting at last complete element/object boundary and closing remaining open brackets
  const cutPoints = [lastValidCut, fixedCommas.length];
  for (const cut of cutPoints) {
    let candidate = fixedCommas.slice(0, cut).replace(/,\s*$/, "").trim();
    // Recalculate open stack on candidate
    let strFlag = false;
    let escFlag = false;
    const remStack = [];
    for (let i = 0; i < candidate.length; i++) {
      const c = candidate[i];
      if (escFlag) { escFlag = false; continue; }
      if (c === "\\" && strFlag) { escFlag = true; continue; }
      if (c === '"') { strFlag = !strFlag; continue; }
      if (strFlag) continue;
      if (c === "{") remStack.push("}");
      else if (c === "[") remStack.push("]");
      else if ((c === "}" || c === "]") && remStack.length && remStack[remStack.length - 1] === c) {
        remStack.pop();
      }
    }
    if (strFlag) candidate += '"';
    candidate = candidate.replace(/,\s*$/, "");
    while (remStack.length > 0) {
      candidate += remStack.pop();
    }
    candidate = candidate.replace(/,\s*([}\]])/g, "$1");
    try {
      const salvaged = JSON.parse(candidate);
      console.warn("Salvaged malformed/truncated AI JSON successfully.");
      return salvaged;
    } catch (_) {}
  }

  // Last resort: throw clean error with snippet
  throw new Error("รูปแบบ JSON ที่ AI ส่งกลับมาไม่สมบูรณ์ (อาจมีสัญลักษณ์จำนวนมากเกินไป แนะนำให้ตีกรอบโซนย่อยเพื่อนับทีละส่วน)");
}

function extractJsonFromAiResponse(rawText) {
  if (!rawText) throw new Error("AI ไม่ได้ส่งข้อความตอบกลับ");
  const cleaned = rawText.replace(/```json/gi, "").replace(/```/g, "").trim();
  const firstBrace = cleaned.indexOf("{");
  const firstBracket = cleaned.indexOf("[");
  let start = -1;
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) start = firstBrace;
  else if (firstBracket !== -1) start = firstBracket;
  if (start === -1) throw new Error("ไม่พบโครงสร้าง JSON ในคำตอบของ AI");

  const lastBrace = cleaned.lastIndexOf("}");
  const lastBracket = cleaned.lastIndexOf("]");
  const end = Math.max(lastBrace, lastBracket);
  const candidate = end > start ? cleaned.slice(start, end + 1) : cleaned.slice(start);
  return repairTruncatedOrMalformedJson(candidate);
}

function updateAiUndoBatchUI() {
  const btn = document.getElementById("btnAiUndoLastBatch");
  const cntEl = document.getElementById("aiLastBatchCount");
  if (!btn || !cntEl) return;
  const count = aiAssistantState.lastAiBatchItemIds.length;
  cntEl.textContent = String(count);
  btn.classList.toggle("hidden", count === 0);
}

// 13A. AI Auto-Count Single Selected Equipment (Supports Rect / Polygon / Freehand Lasso Zone)
async function runAiAutoCount(box = null) {
  const pdf = getActivePdf();
  if (!pdf) {
    showToast("กรุณาเปิดไฟล์ PDF แบบแปลนก่อน", "warn");
    return;
  }
  if (aiAssistantState.isBusy) return;

  const eqId = document.getElementById("selectAiTargetEquipment")?.value || document.getElementById("selectCountEquipment")?.value;
  const eq = state.masterDb.catalog.find(c => c.id === eqId) || {
    id: "custom", category: "照明器具", name: "อุปกรณ์ไฟฟ้า", spec1: "", spec2: "", spec3: ""
  };
  const eqDesc = [eq.category, eq.name, eq.spec1, eq.spec2, eq.spec3].filter(Boolean).join(" / ");
  const perClick = Math.max(1, parseInt(document.getElementById("inputCountPerClick")?.value || "1", 10) || 1);

  const imgDataUrl = captureBlueprintCropDataUrl(box, 3600, true);
  if (!imgDataUrl) return;
  const vision = await captureVisionMasks(box);

  aiAssistantState.isBusy = true;
  const scopeLabel = box
    ? (box.polygon ? `โซนหลายเหลี่ยม/อิสระ (${box.polygon.length} จุด)` : "โซนกรอบสี่เหลี่ยมที่เลือก")
    : "ทั้งหน้า";
  appendAiMessage("user", `🔍 นับจำนวนอุปกรณ์: ${eqDesc} (${scopeLabel})`, [imgDataUrl]);

  try {
    const contentParts = [];
    const zoneRule = box?.polygon
      ? "CRITICAL ZONE RULE: The image has a purple boundary outline with darkened exterior. ONLY detect symbols located INSIDE the bright unmasked polygon boundary. Ignore anything in the darkened outer area."
      : "Detect every matching symbol inside the provided blueprint image.";

    if (aiAssistantState.legendRefDataUrl) {
      contentParts.push({
        type: "text",
        text: `Reference Legend Symbol Image (match the EXACT visual symbol shape & markings for "${eqDesc}" on the blueprint):`
      });
      contentParts.push({
        type: "image_url",
        image_url: { url: aiAssistantState.legendRefDataUrl }
      });
    }
    contentParts.push({
      type: "text",
      text: `You are an expert Japanese electrical CAD blueprint takeoff engineer.
Locate ALL occurrences of the electrical equipment "${eqDesc}" in the following blueprint image (which includes a 0.1-to-0.9 coordinate grid for exact positioning).
${zoneRule}
Return ONLY a strict JSON object with normalized center coordinates (0.000 to 1.000 relative to the provided blueprint image, where top-left is 0,0 and bottom-right is 1,1):
{"points":[{"x":0.123,"y":0.567}],"note":"brief explanation"}
Rules:
- Match ONLY symbols whose visual geometry (shape, inner marks, lines) matches "${eqDesc}". Do NOT confuse similar-looking but different symbols.
- Use the 0.1..0.9 grid lines to place (x, y) right at the CENTER of the symbol graphic itself—NOT on floating text labels or wire numbers.
- Place every point on a real symbol mark. Do not return points on empty white paper.
- Count each physical symbol ONCE.
- If none are found, return {"points":[],"note":"not found"}.`
    });
    contentParts.push({
      type: "image_url",
      image_url: { url: imgDataUrl }
    });

    const rawReply = await callMultiProviderVisionApi(contentParts, 8192, true);
    const parsed = extractJsonFromAiResponse(rawReply);
    const rawPoints = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.points) ? parsed.points : []);

    // Snap in crop space first (the vision mask is the cropped image), then map to page coordinates
    const cropPts = rawPoints.map(pt => resolveNormalizedPointFromAi(pt, null)).filter(Boolean);
    const resolvedPts = refineVisionPoints(cropPts, vision)
      .map(p => resolveNormalizedPointFromAi(p, box))
      .filter(p => p && (!box?.polygon || isPointInPolygonNorm(p, box.polygon)));
    const cleanPts = dedupeNearbyPoints(resolvedPts, 0.008);

    const addedIds = [];
    if (cleanPts.length > 0) {
      if (!(await confirmAiFloorSave(true))) return;
      pushUndoSnapshot(`AI นับ ${eq.name}`);
    }
    for (const normPt of cleanPts) {

      const newItem = {
        id: `aicnt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: "count",
        shape: getDefaultCountMarkerShape(),
        rotation: 0,
        system: state.project.activeSystem,
        pdfId: pdf.id,
        page: state.project.activePage,
        x: normPt.x,
        y: normPt.y,
        qty: perClick,
        color: state.selectedColor,
        equipment: { ...eq },
        area: { ...state.project.activeArea },
        createdByUid: getActiveUserId(),
        createdByName: `${state.userName} (AI)`
      };
      state.project.items.push(newItem);
      addedIds.push(newItem.id);
      if (state.roomId && fbDb) syncSingleItemToRoom(newItem);
    }

    aiAssistantState.lastAiBatchItemIds = addedIds;
    updateAiUndoBatchUI();
    renderOverlay();
    renderPageItemsSidebar();
    saveProjectToLocalHistory();

    appendAiMessage(
      "assistant",
      `✅ นับ "${eqDesc}" พบทั้งหมด ${addedIds.length} จุด (${addedIds.length * perClick} 個) และปักจุดลงบนแบบแปลนเรียบร้อยแล้ว${parsed.note ? `\nหมายเหตุ AI: ${parsed.note}` : ""}`
    );
    showToast(`AI ปักจุดนับสำเร็จ ${addedIds.length} จุด`, "success");
  } catch (err) {
    console.error(err);
    appendAiMessage("assistant", `❌ เกิดข้อผิดพลาดในการนับอุปกรณ์: ${err.message}`);
    showToast("AI นับอุปกรณ์ไม่สำเร็จ: " + err.message, "error");
  } finally {
    aiAssistantState.isBusy = false;
  }
}

// 13A-2. AI Auto-Count ALL Equipment from Captured Legend Reference & Auto-Assign Distinct Colors per Type
async function runAiAutoCountAllFromLegend(box = null) {
  const pdf = getActivePdf();
  if (!pdf) {
    showToast("กรุณาเปิดไฟล์ PDF แบบแปลนก่อน", "warn");
    return;
  }
  if (!aiAssistantState.legendRefDataUrl) {
    showToast("กรุณากดปุ่ม \"🎯 จับภาพ Legend\" เพื่อจับภาพตารางสัญลักษณ์อ้างอิงก่อน", "warn");
    return;
  }
  if (aiAssistantState.isBusy) return;

  const imgDataUrl = captureBlueprintCropDataUrl(box, 3600, true);
  if (!imgDataUrl) return;
  const vision = await captureVisionMasks(box);

  const perClick = Math.max(1, parseInt(document.getElementById("inputCountPerClick")?.value || "1", 10) || 1);
  aiAssistantState.isBusy = true;

  const scopeLabel = box
    ? (box.polygon ? `โซนหลายเหลี่ยม/อิสระ (${box.polygon.length} จุด)` : "โซนกรอบสี่เหลี่ยมที่เลือก")
    : "ทั้งหน้า";
  appendAiMessage("user", `🎨 นับอุปกรณ์ทั้งหมดตามภาพ Legend อ้างอิง และแยกสีอัตโนมัติ (${scopeLabel})`, [aiAssistantState.legendRefDataUrl, imgDataUrl]);

  try {
    const zoneRule = box?.polygon
      ? "CRITICAL ZONE RULE: The target blueprint image has a purple boundary outline with darkened exterior. ONLY detect symbols located INSIDE the bright unmasked polygon boundary. Ignore anything in the darkened outer area."
      : "Detect all matching equipment symbols inside the target blueprint image.";

    const scannedEquipList = Array.isArray(aiAssistantState.scannedLegendItems?.equipment)
      ? aiAssistantState.scannedLegendItems.equipment
      : [];
    const scannedHint = scannedEquipList.length > 0
      ? `Previously scanned legend items (use these exact names/specs when matching):
${scannedEquipList.map((e, i) => `${i + 1}. [${e.category || "照明器具"}] ${e.name} ${[e.spec1, e.spec2, e.spec3].filter(Boolean).join(" / ")}`).join("\n")}`
      : "";

    const contentParts = [
      {
        type: "text",
        text: `You are an expert Japanese electrical CAD blueprint takeoff engineer.
IMAGE 1 below is the LEGEND REFERENCE IMAGE showing equipment symbols paired with their names/specifications.
IMAGE 2 below is the TARGET BLUEPRINT AREA (with a 0.1-to-0.9 coordinate grid) where you must find and count ALL equipment types shown in Image 1.
${scannedHint}${zoneRule}

Carefully inspect each symbol in Image 1 (exact outer shape, inner cross/dot/slash/hatch/letters), then scan Image 2 systematically across the 0.1..0.9 grid to find EVERY matching symbol.
Return ONLY a strict JSON object in this format:
{
  "groups": [
    {
      "category": "照明器具",
      "name": "ﾀﾞｳﾝﾗｲﾄ",
      "spec1": "LED100W",
      "spec2": "",
      "spec3": "",
      "points": [{"x": 0.123, "y": 0.567}]
    }
  ],
  "note": "brief summary of symbol shapes & counts per grid area"
}
Rules:
- Convert Japanese katakana to half-width katakana (半角カタカナ) where appropriate.
- Coordinates (x, y) must be normalized numbers (0.000 to 1.000) relative to Image 2, aligned using the 0.1..0.9 grid lines and placed directly on the CENTER of the symbol mark (NOT on text labels or wire callouts).
- Strictly separate visually distinct symbols into separate groups; do NOT group different symbol shapes together.
- Do not double-count the same symbol twice.
- Output strictly valid RFC-8259 JSON with no trailing commas, no comments, and no markdown fences.`
      },
      {
        type: "image_url",
        image_url: { url: aiAssistantState.legendRefDataUrl }
      },
      {
        type: "image_url",
        image_url: { url: imgDataUrl }
      }
    ];

    const rawReply = await callMultiProviderVisionApi(contentParts, 16384, true);
    const parsed = extractJsonFromAiResponse(rawReply);
    const groups = Array.isArray(parsed.groups) ? parsed.groups : [];

    if (groups.length === 0) {
      appendAiMessage("assistant", `⚠️ ไม่พบสัญลักษณ์ที่ตรงกับภาพ Legend ในพื้นที่ที่เลือก${parsed.note ? `\nหมายเหตุ: ${parsed.note}` : ""}`);
      showToast("ไม่พบอุปกรณ์ที่ตรงกับ Legend ในโซนนี้", "warn");
      return;
    }

    const addedIds = [];
    const summaryLines = [];
    let catalogChanged = false;
    if (!(await confirmAiFloorSave(true))) return;
    pushUndoSnapshot("AI นับอุปกรณ์ตาม Legend");

    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const grp = groups[gIdx];
      const cat = toHalfWidthKatakana(grp.category || "照明器具") || "一般";
      const name = toHalfWidthKatakana(grp.name || `อุปกรณ์_${gIdx + 1}`) || `อุปกรณ์_${gIdx + 1}`;
      const spec1 = toHalfWidthKatakana(grp.spec1 || "");
      const spec2 = toHalfWidthKatakana(grp.spec2 || "");
      const spec3 = toHalfWidthKatakana(grp.spec3 || "");

      // Match or auto-add equipment into masterDb.catalog so Hiroisho summary groups properly
      let eqObj = state.masterDb.catalog.find(
        c => c.name === name && c.spec1 === spec1 && c.spec2 === spec2 && c.spec3 === spec3
      );
      if (!eqObj) {
        eqObj = {
          id: `cat_ai_${Date.now()}_${gIdx}_${Math.random().toString(36).slice(2, 5)}`,
          category: cat,
          name,
          spec1,
          spec2,
          spec3
        };
        state.masterDb.catalog.push(eqObj);
        catalogChanged = true;
      }

      // Assign distinct color automatically per equipment type
      const autoColor = AI_AUTO_PALETTE[gIdx % AI_AUTO_PALETTE.length];
      let grpPlaced = 0;

      const groupCropPts = (Array.isArray(grp.points) ? grp.points : [])
        .map(pt => resolveNormalizedPointFromAi(pt, null))
        .filter(Boolean);
      const cleanGroupPts = dedupeNearbyPoints(
        refineVisionPoints(groupCropPts, vision)
          .map(p => resolveNormalizedPointFromAi(p, box))
          .filter(p => p && (!box?.polygon || isPointInPolygonNorm(p, box.polygon))),
        0.008
      );

      for (const normPt of cleanGroupPts) {

        const newItem = {
          id: `aicnt_${Date.now()}_${gIdx}_${Math.random().toString(36).slice(2, 7)}`,
          kind: "count",
          shape: getDefaultCountMarkerShape(),
          rotation: 0,
          system: state.project.activeSystem,
          pdfId: pdf.id,
          page: state.project.activePage,
          x: normPt.x,
          y: normPt.y,
          qty: perClick,
          color: autoColor,
          equipment: { ...eqObj },
          area: { ...state.project.activeArea },
          createdByUid: getActiveUserId(),
          createdByName: `${state.userName} (AI Legend)`
        };
        state.project.items.push(newItem);
        addedIds.push(newItem.id);
        grpPlaced++;
        if (state.roomId && fbDb) syncSingleItemToRoom(newItem);
      }

      if (grpPlaced > 0) {
        const label = [name, spec1, spec2].filter(Boolean).join(" / ");
        summaryLines.push(`• ${label}: ${grpPlaced} จุด (${grpPlaced * perClick} 個) [สี ${autoColor}]`);
      }
    }

    if (catalogChanged) {
      await saveAndSyncMasterDb();
    }

    aiAssistantState.lastAiBatchItemIds = addedIds;
    updateAiUndoBatchUI();
    renderOverlay();
    renderPageItemsSidebar();
    saveProjectToLocalHistory();

    appendAiMessage(
      "assistant",
      `✅ นับอุปกรณ์ตาม Legend และแยกสีอัตโนมัติสำเร็จ (รวม ${addedIds.length} จุด / ${summaryLines.length} ชนิด):\n${summaryLines.join("\n")}${parsed.note ? `\nหมายเหตุ: ${parsed.note}` : ""}`
    );
    showToast(`AI นับครบ ${summaryLines.length} ชนิด (${addedIds.length} จุด) พร้อมแยกสีแล้ว`, "success");
  } catch (err) {
    console.error(err);
    appendAiMessage("assistant", `❌ เกิดข้อผิดพลาดในการนับตาม Legend: ${err.message}`);
    showToast("AI นับตาม Legend ไม่สำเร็จ: " + err.message, "error");
  } finally {
    aiAssistantState.isBusy = false;
  }
}

// 13B. AI Auto Wire & Conduit Takeoff (Supports Rect / Polygon / Freehand Lasso Zone)
async function runAiAutoWire(box = null) {
  const pdf = getActivePdf();
  if (!pdf) {
    showToast("กรุณาเปิดไฟล์ PDF แบบแปลนก่อน", "warn");
    return;
  }
  if (aiAssistantState.isBusy) return;

  const imgDataUrl = captureBlueprintCropDataUrl(box, 2200);
  if (!imgDataUrl) return;
  const vision = await captureVisionMasks(box);

  const fallbackWireType = state.confirmedWirePreset?.wireType || document.getElementById("selectWireType")?.value || "VV-F";
  const fallbackWireSize = state.confirmedWirePreset?.wireSize || document.getElementById("selectWireSize")?.value || "1.6-2C";
  const fallbackWireCount = state.confirmedWirePreset?.wireCount || Math.max(1, parseInt(document.getElementById("inputWireCount")?.value || "1", 10) || 1);
  const fallbackWm = state.confirmedWirePreset?.wiringMethod || document.getElementById("selectWiringMethod")?.value || "ｺ";
  const fallbackCm = state.confirmedWirePreset?.conduitMethod || document.getElementById("selectConduitMethod")?.value || "ｲ";
  const fallbackCt = isConduitlessWiringMethod(fallbackWm) ? "" : (state.confirmedWirePreset?.conduitType || document.getElementById("selectConduitType")?.value || "E19");
  const fallbackCc = isConduitlessWiringMethod(fallbackWm) ? 0 : Math.max(1, Number(state.confirmedWirePreset?.conduitCount || 1));

  aiAssistantState.isBusy = true;
  const scopeLabel = box
    ? (box.polygon ? `โซนหลายเหลี่ยม/อิสระ (${box.polygon.length} จุด)` : "โซนกรอบสี่เหลี่ยมที่เลือก")
    : "ทั้งหน้า";
  appendAiMessage("user", `〰️ ให้ AI อ่านชนิดสาย/ท่อในแบบและถอดเส้นแยกตามชนิดสายอัตโนมัติ (${scopeLabel})`, [imgDataUrl]);

  try {
    const zoneRule = box?.polygon
      ? "CRITICAL ZONE RULE: The blueprint image has a purple polygon boundary with darkened exterior. ONLY trace and extract wire/conduit routes located INSIDE the bright unmasked polygon boundary. Clip or ignore routes outside the polygon."
      : "Trace all visible electrical wiring/conduit routes in the blueprint image.";

    const contentParts = [];
    if (aiAssistantState.legendRefDataUrl) {
      contentParts.push({
        type: "text",
        text: "Reference Legend Image (use this legend to interpret wire/conduit symbols and notations):"
      });
      contentParts.push({
        type: "image_url",
        image_url: { url: aiAssistantState.legendRefDataUrl }
      });
    }
    contentParts.push({
      type: "text",
      text: `You are an expert Japanese electrical CAD blueprint takeoff engineer.
Analyze the wiring/conduit routes visible in this blueprint image and separate each route by its exact wire type, wire size, wire count, conduit type, and installation method read from the callouts/labels on the drawing.
${zoneRule}

Return ONLY a strict JSON object with this exact structure:
{
  "routes": [
    {
      "circuitName": "1T-1",
      "wireSideType": "一般",
      "wireType": "VV-F",
      "wireSize": "2.0-3C",
      "wireCount": 1,
      "wiringMethod": "ｺ",
      "conduitMethod": "ｲ",
      "conduitType": "",
      "conduitCount": 0,
      "points": [{"x": 0.1200, "y": 0.2500}, {"x": 0.4500, "y": 0.2500}]
    }
  ],
  "note": "brief summary of wire types detected"
}

Rules:
- Read wire/conduit callouts directly from the drawing (e.g. VV-F 1.6-2C, VV-F 2.0-3C, IV 2mm2, EM-IE, CV 14sq, E19, PF16, VE16, ｺ, ｶ, PF, ﾗ, RW).
- If a route has no visible text label on the drawing, use fallback: wireType="${fallbackWireType}", wireSize="${fallbackWireSize}", wireCount=${fallbackWireCount}, wiringMethod="${fallbackWm}", conduitMethod="${fallbackCm}", conduitType="${fallbackCt}", conduitCount=${fallbackCc}.
- For conduitless methods ("ｺ", "ﾗ", "ｻ", "ﾄﾞ", "RW"), set conduitType="" and conduitCount=0.
- "RW内", "ﾚｰｽｳｪｲ内" (raceway) → wiringMethod="RW".
- Each route must have at least 2 normalized points (0.0000 to 1.0000 relative to the provided image) following the drawn line path accurately.
- Add a point at EVERY bend of the route. Every point must sit exactly on the drawn line (on its centerline), not beside it or on nearby text/labels.
- Follow each line continuously along its full visible run. Do not shortcut across empty space between separate lines.
- Group and separate routes cleanly by wireType + wireSize + conduitType.`
    });
    contentParts.push({
      type: "image_url",
      image_url: { url: imgDataUrl }
    });

    const rawReply = await callMultiProviderVisionApi(contentParts, 16384, true);
    const parsed = extractJsonFromAiResponse(rawReply);
    const rawRoutes = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.routes) ? parsed.routes : []);

    const addedIds = [];
    const specColorMap = new Map();
    const specSummaryMap = new Map();
    if (rawRoutes.length > 0) {
      if (!(await confirmAiFloorSave(true))) return;
      pushUndoSnapshot("AI ถอดสายไฟ/ท่อ");
    }

    for (const rt of rawRoutes) {
      if (!Array.isArray(rt.points) || rt.points.length < 2) continue;
      let cropPts = rt.points
        .map(p => {
          const rx = Number(p.x);
          const ry = Number(p.y);
          if (Number.isNaN(rx) || Number.isNaN(ry) || rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
          return { x: rx, y: ry };
        })
        .filter(Boolean);
      if (cropPts.length < 2) continue;

      // Re-trace each AI segment along the actual ink line in the blueprint
      cropPts = tracePolylineOnVision(cropPts, vision);
      const normPoints = cropPts.map(p => {
        const gx = box ? (box.xMin + p.x * (box.xMax - box.xMin)) : p.x;
        const gy = box ? (box.yMin + p.y * (box.yMax - box.yMin)) : p.y;
        return {
          x: Math.min(0.999, Math.max(0.001, gx)),
          y: Math.min(0.999, Math.max(0.001, gy))
        };
      });

      if (normPoints.length < 2) continue;

      // If user drew a free-form polygon / lasso, ensure route midpoint or endpoints lie inside the polygon
      if (box?.polygon) {
        const midPt = normPoints[Math.floor(normPoints.length / 2)];
        const anyInside = normPoints.some(p => isPointInPolygonNorm(p, box.polygon)) || isPointInPolygonNorm(midPt, box.polygon);
        if (!anyInside) continue;
      }

      const hMeters = calcPolylineHorizontalMeters(normPoints);
      if (hMeters <= 0.01) continue;

      const wType = toHalfWidthKatakana(rt.wireType || fallbackWireType) || fallbackWireType;
      const wSize = toHalfWidthKatakana(rt.wireSize || fallbackWireSize) || fallbackWireSize;
      const wCount = Math.max(1, parseInt(rt.wireCount || fallbackWireCount, 10) || 1);
      const wm = normalizeWiringMethod(rt.wiringMethod) || fallbackWm;
      const cm = toHalfWidthKatakana(rt.conduitMethod || fallbackCm) || fallbackCm;
      const noConduit = isConduitlessWiringMethod(wm);
      const cType = noConduit ? "" : (toHalfWidthKatakana(rt.conduitType || fallbackCt) || "");
      const cCount = cType ? Math.max(1, parseInt(rt.conduitCount ?? fallbackCc, 10) || 1) : 0;
      const sideType = rt.wireSideType === "1次側" ? "1次側" : "一般";
      const circuitName = toHalfWidthKatakana(rt.circuitName || "");

      const specKey = `${wType} ${wSize}${wCount > 1 ? `x${wCount}` : ""}${cType ? ` [${cType}${cCount > 1 ? `x${cCount}` : ""}]` : ""}`;
      if (!specColorMap.has(specKey)) {
        const colorIdx = specColorMap.size;
        specColorMap.set(specKey, colorIdx === 0 ? state.selectedColor : AI_AUTO_PALETTE[colorIdx % AI_AUTO_PALETTE.length]);
      }
      const assignedColor = specColorMap.get(specKey);

      const newItem = {
        id: `aiwire_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        kind: "wire",
        system: state.project.activeSystem,
        pdfId: pdf.id,
        page: state.project.activePage,
        points: normPoints,
        wireSideType: sideType,
        circuitName,
        wireType: wType,
        wireSize: wSize,
        wireCount: wCount,
        extraWires: [],
        wiringMethod: wm,
        conduitMethod: cm,
        conduitType: cType,
        conduitCount: cCount,
        horizontalLength: hMeters,
        verticalLength: 0,
        verticalDir: "↑",
        color: assignedColor,
        area: { ...state.project.activeArea },
        createdByUid: getActiveUserId(),
        createdByName: `${state.userName} (AI)`
      };

      state.project.items.push(newItem);
      addedIds.push(newItem.id);
      specSummaryMap.set(specKey, (specSummaryMap.get(specKey) || 0) + hMeters);
      if (state.roomId && fbDb) syncSingleItemToRoom(newItem);
    }

    aiAssistantState.lastAiBatchItemIds = addedIds;
    updateAiUndoBatchUI();
    renderOverlay();
    renderPageItemsSidebar();
    saveProjectToLocalHistory();

    const breakdownLines = [...specSummaryMap.entries()]
      .map(([k, m]) => `• ${k}: ${fmtMeters(m)} m`)
      .join("\n");

    appendAiMessage(
      "assistant",
      addedIds.length > 0
        ? `✅ ถอดปริมาณสายไฟ/ท่อแยกตามชนิดสายสำเร็จ (${addedIds.length} เส้น แยกสีอัตโนมัติ):\n${breakdownLines}${parsed.note ? `\nหมายเหตุ: ${parsed.note}` : ""}`
        : `⚠️ ไม่พบเส้นสายไฟที่ชัดเจนในพื้นที่ที่เลือก${parsed.note ? `\nหมายเหตุ: ${parsed.note}` : ""}`
    );
    showToast(addedIds.length > 0 ? `AI ถอดสายแยกชนิดสำเร็จ ${addedIds.length} เส้น` : "ไม่พบเส้นสายไฟในพื้นที่นี้", addedIds.length > 0 ? "success" : "warn");
  } catch (err) {
    console.error(err);
    appendAiMessage("assistant", `❌ เกิดข้อผิดพลาดในการถอดสาย/ท่อ: ${err.message}`);
    showToast("AI ถอดสาย/ท่อไม่สำเร็จ: " + err.message, "error");
  } finally {
    aiAssistantState.isBusy = false;
  }
}

// 13C. AI Scan Legend Table -> Save to Shared Master DB
async function runAiLegendScan(box = null) {
  const pdf = getActivePdf();
  if (!pdf) {
    showToast("กรุณาเปิดไฟล์ PDF แบบแปลนก่อน", "warn");
    return;
  }
  if (aiAssistantState.isBusy) return;

  const imgDataUrl = captureBlueprintCropDataUrl(box, 2200);
  if (!imgDataUrl) return;

  aiAssistantState.isBusy = true;
  appendAiMessage("user", "📥 สแกนตาราง Legend / 凡例 (อุปกรณ์ + สายไฟ + ท่อ) เพื่อลงฐานข้อมูล", [imgDataUrl]);

  try {
    const contentParts = [
      {
        type: "text",
        text: `You are a Japanese electrical CAD engineer. Extract ALL items from this Legend / 凡例 / シンボル表 image, including:
1. Equipment items (照明器具, 配線器具, 弱電, 火災報知, 分電盤, etc.)
2. Wire types & sizes (電線種別, サイズ e.g. VV-F, IV, EM-IE, CV, CVT, 1.6-2C, 2.0-3C, 2mm2, 5.5mm2)
3. Conduit types (管種 e.g. E19, E25, PF16, VE16, CD16, GP)

Return ONLY a strict JSON object with this structure:
{
  "equipment": [
    {"category": "照明器具", "name": "ﾀﾞｳﾝﾗｲﾄ", "spec1": "LED100W", "spec2": "昼白色", "spec3": "埋込Φ125"}
  ],
  "wireTypes": ["VV-F", "EM-IE"],
  "wireSizes": ["1.6-2C", "2.0-3C"],
  "conduitTypes": ["E19", "PF16"],
  "note": "brief summary"
}`
      },
      {
        type: "image_url",
        image_url: { url: imgDataUrl }
      }
    ];

    const rawReply = await callMultiProviderVisionApi(contentParts, 8192, true);
    const parsed = extractJsonFromAiResponse(rawReply);

    const eqItems = Array.isArray(parsed.equipment) ? parsed.equipment : (Array.isArray(parsed.items) ? parsed.items : []);
    const wireTypes = Array.isArray(parsed.wireTypes) ? parsed.wireTypes.map(v => toHalfWidthKatakana(v)).filter(Boolean) : [];
    const wireSizes = Array.isArray(parsed.wireSizes) ? parsed.wireSizes.map(v => toHalfWidthKatakana(v)).filter(Boolean) : [];
    const conduitTypes = Array.isArray(parsed.conduitTypes) ? parsed.conduitTypes.map(v => toHalfWidthKatakana(v)).filter(Boolean) : [];

    const normalizedEquip = eqItems
      .map(it => ({
        category: toHalfWidthKatakana(it.category || "照明器具") || "一般",
        name: toHalfWidthKatakana(it.name || ""),
        spec1: toHalfWidthKatakana(it.spec1 || ""),
        spec2: toHalfWidthKatakana(it.spec2 || ""),
        spec3: toHalfWidthKatakana(it.spec3 || "")
      }))
      .filter(it => it.name);

    aiAssistantState.scannedLegendItems = {
      equipment: normalizedEquip,
      wireTypes,
      wireSizes,
      conduitTypes
    };

    const totalFound = normalizedEquip.length + wireTypes.length + wireSizes.length + conduitTypes.length;
    const previewBox = document.getElementById("aiLegendPreviewBox");
    const previewSummary = document.getElementById("aiLegendPreviewSummary");

    if (totalFound > 0) {
      previewBox.classList.remove("hidden");
      previewSummary.textContent = `พบ อุปกรณ์ ${normalizedEquip.length} | สาย ${wireTypes.length} | ขนาด ${wireSizes.length} | ท่อ ${conduitTypes.length}`;
      const lines = [
        ...normalizedEquip.map(it => `• [อุปกรณ์] [${it.category}] ${it.name} ${[it.spec1, it.spec2, it.spec3].filter(Boolean).join(" / ")}`),
        ...(wireTypes.length ? [`• [ชนิดสาย] ${wireTypes.join(", ")}`] : []),
        ...(wireSizes.length ? [`• [ขนาดสาย] ${wireSizes.join(", ")}`] : []),
        ...(conduitTypes.length ? [`• [ชนิดท่อ] ${conduitTypes.join(", ")}`] : [])
      ].join("\n");
      appendAiMessage("assistant", `📋 สแกนพบรายการใน Legend ดังนี้:\n${lines}\n\nกดปุ่ม "💾 บันทึกลงฐานข้อมูล" ด้านบนเพื่อเพิ่มเข้าระบบกลางทั้งหมด`);
    } else {
      previewBox.classList.add("hidden");
      appendAiMessage("assistant", "⚠️ ไม่พบรายการอุปกรณ์หรือสาย/ท่อในกรอบ Legend ที่เลือก กรุณาลากกรอบให้ชัดเจนขึ้น");
    }
  } catch (err) {
    console.error(err);
    appendAiMessage("assistant", `❌ สแกน Legend ไม่สำเร็จ: ${err.message}`);
    showToast("สแกน Legend ไม่สำเร็จ: " + err.message, "error");
  } finally {
    aiAssistantState.isBusy = false;
  }
}

// 13D. General Blueprint Q&A Chat
async function sendAiChatQuestion(customPromptText = null) {
  if (aiAssistantState.isBusy) return;
  const inputEl = document.getElementById("inputAiQaPrompt");
  const question = (customPromptText !== null ? customPromptText : inputEl.value).trim();
  const attachmentsSnapshot = [...aiAssistantState.pendingAttachments];

  if (!question && attachmentsSnapshot.length === 0) {
    showToast("กรุณาพิมพ์คำถามหรือแนบภาพก่อนส่ง", "warn");
    return;
  }

  if (customPromptText === null) inputEl.value = "";
  aiAssistantState.pendingAttachments = [];
  renderAiChatAttachmentsBar();

  const attachBlueprint = document.getElementById("chkAiAttachBlueprint")?.checked && Boolean(getActivePdf());
  const blueprintUrl = attachBlueprint ? captureBlueprintCropDataUrl(null, 1800) : null;

  const userThumbnails = [
    ...attachmentsSnapshot.map(a => a.dataUrl),
    ...(blueprintUrl ? [blueprintUrl] : [])
  ];
  appendAiMessage("user", question || "(ส่งรูปภาพให้ AI วิเคราะห์)", userThumbnails);
  aiAssistantState.isBusy = true;

  try {
    const contentParts = [
      {
        type: "text",
        text: `You are an expert Japanese electrical engineering assistant helping analyze electrical CAD blueprints (電気設備図面) and Hiroisho quantity takeoff (拾い書). Answer clearly and concisely in Thai (preserving original Japanese technical terms/codes from the drawing).\n\nUser Question: ${question || "ช่วยวิเคราะห์รูปภาพแบบแปลนที่แนบมานี้ให้หน่อย"}`
      }
    ];
    for (const att of attachmentsSnapshot) {
      contentParts.push({
        type: "image_url",
        image_url: { url: att.dataUrl }
      });
    }
    if (blueprintUrl) {
      contentParts.push({
        type: "image_url",
        image_url: { url: blueprintUrl }
      });
    }

    const answer = await callMultiProviderVisionApi(contentParts, 4096);
    appendAiMessage("assistant", answer || "ไม่มีข้อความตอบกลับจาก AI");
  } catch (err) {
    console.error(err);
    appendAiMessage("assistant", `❌ เกิดข้อผิดพลาด: ${err.message}`);
  } finally {
    aiAssistantState.isBusy = false;
  }
}

async function handleAiAttachedFiles(fileList) {
  if (!fileList || fileList.length === 0) return;
  for (const file of fileList) {
    if (file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = () => {
        addAiChatAttachment({
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: file.name,
          type: "image",
          dataUrl: reader.result
        });
      };
      reader.readAsDataURL(file);
    } else if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
      try {
        const buf = await file.arrayBuffer();
        const pdfDoc = await pdfjsLib.getDocument(pdfDocParams(new Uint8Array(buf))).promise;
        const page = await pdfDoc.getPage(1);
        const viewport = page.getViewport({ scale: 1.5 });
        const c = document.createElement("canvas");
        c.width = viewport.width;
        c.height = viewport.height;
        await page.render({ canvasContext: c.getContext("2d"), viewport }).promise;
        addAiChatAttachment({
          id: `attpdf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: `${file.name} (P1)`,
          type: "image",
          dataUrl: c.toDataURL("image/jpeg", 0.88)
        });
        showToast(`แปลงหน้าแรกของ ${file.name} แนบเข้าแชต AI แล้ว`, "success");
      } catch (err) {
        showToast("อ่านไฟล์ PDF ที่แนบไม่สำเร็จ: " + err.message, "error");
      }
    }
  }
}

// ==================== 14. EVENT LISTENERS & UI BINDINGS ====================
// Zone Shape Selector buttons (in both AI Drawer and Floating Banner)
document.querySelectorAll(".zone-shape-btn").forEach(btn => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const shape = btn.dataset.zoneshape;
    if (!shape) return;
    state.aiZoneShape = shape;
    state.aiRegionStartNorm = null;
    state.aiRegionCurrentNorm = null;
    state.aiRegionPolygonPoints = [];
    state.isDrawingFreehandZone = false;
    state.aiRegionDraftBox = null;
    state.aiRegionActiveHandle = null;
    syncZoneShapeButtonsUI();
    if (state.aiRegionMode) {
      enterAiRegionSelectionMode(state.aiRegionMode, shape);
    }
  });
});

document.getElementById("btnUndo")?.addEventListener("click", () => performUndo());
document.getElementById("btnRedo")?.addEventListener("click", () => performRedo());

document.getElementById("btnConfirmPolyZone")?.addEventListener("click", (e) => {
  e.stopPropagation();
  finalizePolygonZoneSelection();
});

document.getElementById("btnRedrawAiRegion")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!state.aiRegionMode) return;
  enterAiRegionSelectionMode(state.aiRegionMode, state.aiZoneShape);
});

document.getElementById("btnAiRepeatLastZone")?.addEventListener("click", () => {
  const pdf = getActivePdf();
  if (!pdf || !state.aiLastZoneBox || !state.aiLastZoneMode) return;
  if (state.aiLastZonePdfId !== pdf.id || state.aiLastZonePage !== state.project.activePage) {
    showToast("โซนล่าสุดอยู่คนละหน้ากับหน้าปัจจุบัน", "warn");
    return;
  }
  state.aiRegionMode = state.aiLastZoneMode;
  dispatchCompletedAiZone(JSON.parse(JSON.stringify(state.aiLastZoneBox)));
});

document.getElementById("btnUndoPolyPoint")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (state.aiRegionPolygonPoints.length > 0) {
    state.aiRegionPolygonPoints.pop();
    updatePolyZoneButtons();
    renderOverlay();
  }
});

// AI Drawer & Buttons
document.getElementById("btnOpenAiAssistant")?.addEventListener("click", () => {
  const drawer = document.getElementById("aiChatDrawer");
  if (drawer.classList.contains("hidden")) openAiChatDrawer();
  else closeAiChatDrawer();
});
document.getElementById("btnCloseAiChatDrawer")?.addEventListener("click", closeAiChatDrawer);
document.getElementById("btnToggleAiApiSettings")?.addEventListener("click", () => {
  document.getElementById("aiApiSettingsPanel").classList.toggle("hidden");
  syncAiSettingsUI();
});
document.getElementById("selectAiProvider")?.addEventListener("change", (e) => {
  aiAssistantState.provider = e.target.value;
  document.getElementById("aiCustomEndpointGroup").classList.toggle("hidden", aiAssistantState.provider !== "custom");
});
document.getElementById("btnSaveOpenRouterConfig")?.addEventListener("click", () => {
  aiAssistantState.provider = document.getElementById("selectAiProvider").value;
  aiAssistantState.customEndpoint = document.getElementById("inputAiCustomEndpoint").value.trim();
  aiAssistantState.apiKey = document.getElementById("inputOpenRouterApiKey").value.trim();
  aiAssistantState.model = document.getElementById("inputAiModelName").value.trim() || "google/gemini-3.5-flash";

  localStorage.setItem("hiroisho_ai_provider", aiAssistantState.provider);
  localStorage.setItem("hiroisho_ai_custom_endpoint", aiAssistantState.customEndpoint);
  localStorage.setItem("hiroisho_ai_api_key", aiAssistantState.apiKey);
  localStorage.setItem("hiroisho_ai_model", aiAssistantState.model);
  document.getElementById("aiApiSettingsPanel").classList.add("hidden");
  showToast("บันทึกการตั้งค่า AI API เรียบร้อยแล้ว", "success");
});
document.getElementById("btnClearAiChat")?.addEventListener("click", () => {
  aiAssistantState.messages = [];
  renderAiChatMessages();
});

document.getElementById("btnAiStartRegionCount")?.addEventListener("click", () => enterAiRegionSelectionMode("autocount"));
document.getElementById("btnAiFullPageCount")?.addEventListener("click", () => runAiAutoCount(null));
document.getElementById("btnAiCountAllLegendZone")?.addEventListener("click", () => enterAiRegionSelectionMode("autocount_legend_all"));
document.getElementById("btnAiCountAllLegendFull")?.addEventListener("click", () => runAiAutoCountAllFromLegend(null));
document.getElementById("btnAiStartRegionWire")?.addEventListener("click", () => enterAiRegionSelectionMode("autowire"));
document.getElementById("btnAiFullPageWire")?.addEventListener("click", () => runAiAutoWire(null));
document.getElementById("btnAiStartRegionLegend")?.addEventListener("click", () => enterAiRegionSelectionMode("legend", "rect"));
document.getElementById("btnAiSetLegendRef")?.addEventListener("click", () => enterAiRegionSelectionMode("legendref", "rect"));
document.getElementById("btnAiClearLegendRef")?.addEventListener("click", () => {
  aiAssistantState.legendRefDataUrl = null;
  document.getElementById("aiLegendRefStatus").textContent = "📌 ภาพ Legend อ้างอิง: ยังไม่ได้เลือก";
  document.getElementById("aiLegendRefStatus").className = "text-[10px] text-slate-400 truncate";
  document.getElementById("btnAiClearLegendRef").classList.add("hidden");
});
document.getElementById("btnCancelAiRegion")?.addEventListener("click", exitAiRegionSelectionMode);
document.getElementById("btnAiSnapToChat")?.addEventListener("click", () => enterAiRegionSelectionMode("snapchat", "rect"));

document.getElementById("btnAiSaveScannedLegend")?.addEventListener("click", async () => {
  const scanned = aiAssistantState.scannedLegendItems;
  if (!scanned) return;
  const existingKeys = new Set(state.masterDb.catalog.map(c => `${c.category}|${c.name}|${c.spec1}|${c.spec2}|${c.spec3}`));
  let addedCount = 0;

  for (const eq of (scanned.equipment || [])) {
    const key = `${eq.category}|${eq.name}|${eq.spec1}|${eq.spec2}|${eq.spec3}`;
    if (!existingKeys.has(key)) {
      state.masterDb.catalog.push({
        id: `cat_leg_${Date.now()}_${addedCount}_${Math.random().toString(36).slice(2, 5)}`,
        ...eq
      });
      existingKeys.add(key);
      addedCount++;
    }
  }
  const mergeUniqueArr = (targetArr, newArr) => {
    const s = new Set(targetArr);
    for (const val of (newArr || [])) {
      if (val && !s.has(val)) {
        targetArr.push(val);
        s.add(val);
        addedCount++;
      }
    }
  };
  mergeUniqueArr(state.masterDb.wireTypes, scanned.wireTypes);
  mergeUniqueArr(state.masterDb.wireSizes, scanned.wireSizes);
  mergeUniqueArr(state.masterDb.conduitTypes, scanned.conduitTypes);

  await saveAndSyncMasterDb();
  document.getElementById("aiLegendPreviewBox").classList.add("hidden");
  showToast(`บันทึกรายการจาก Legend ลงฐานข้อมูลกลางเรียบร้อย (${addedCount} รายการใหม่)`, "success");
});

document.getElementById("btnAiUndoLastBatch")?.addEventListener("click", () => {
  const ids = aiAssistantState.lastAiBatchItemIds;
  if (!ids || ids.length === 0) return;
  pushUndoSnapshot(`ยกเลิกรายการ AI (${ids.length})`);
  const delSet = new Set(ids);
  state.project.items = state.project.items.filter(it => !delSet.has(it.id));
  aiAssistantState.lastAiBatchItemIds = [];
  updateAiUndoBatchUI();
  renderOverlay();
  renderPageItemsSidebar();
  triggerAutoSave(null, ids);
  showToast(`ยกเลิกและลบรายการ AI ล่าสุด (${ids.length} รายการ) แล้ว`, "info");
});

document.querySelectorAll(".ai-quick-prompt").forEach(btn => {
  btn.addEventListener("click", () => {
    const p = btn.dataset.aiprompt;
    if (p) sendAiChatQuestion(p);
  });
});

document.getElementById("btnAiSendQa")?.addEventListener("click", () => sendAiChatQuestion(null));
document.getElementById("inputAiQaPrompt")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendAiChatQuestion(null);
  }
});
document.getElementById("inputAiAttachFiles")?.addEventListener("change", (e) => {
  handleAiAttachedFiles(e.target.files);
  e.target.value = "";
});
document.getElementById("aiChatAttachmentsBar")?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-rmaiatt]");
  if (!btn) return;
  aiAssistantState.pendingAttachments.splice(Number(btn.dataset.rmaiatt), 1);
  renderAiChatAttachmentsBar();
});

// Tool Switcher
document.querySelectorAll(".tool-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    state.tool = btn.dataset.tool;
    resetRoutingState();
    document.querySelectorAll(".tool-btn").forEach(b => {
      b.className = "tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 text-slate-300 hover:bg-slate-800";
    });
    btn.className = "tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-amber-500 text-slate-950";

    document.getElementById("panelCountSettings").classList.toggle("hidden", state.tool !== "count");
    document.getElementById("panelWireSettings").classList.toggle("hidden", state.tool !== "wire" && state.tool !== "riser");
    document.getElementById("panelRackSettings").classList.toggle("hidden", state.tool !== "rack");
    updateCadCrosshairMode();
  });
});

// Input Mode Switcher
document.querySelectorAll(".input-mode-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    state.inputMode = btn.dataset.inputmode || "auto";
    localStorage.setItem("hiroisho_input_mode", state.inputMode);
    syncInputModeUI();
    updateCadCrosshairMode();
    const labelMap = {
      auto: "โหมดอินพุต: อัตโนมัติ (เมาส์ / ปากกา)",
      mouse: "โหมดเมาส์: เปิดเส้นเล็ง CAD Crosshair เต็มหน้าจอ",
      pen: "โหมดปากกา: ปิดเส้นเล็ง Crosshair & เปิดกันฝ่ามืออัตโนมัติ"
    };
    showToast(labelMap[state.inputMode] || "เปลี่ยนโหมดอินพุตแล้ว", "info");
  });
});

// Cable Rack Mode Switcher
document.getElementById("btnRackModeHoriz")?.addEventListener("click", () => {
  state.rackInitialMode = "horizontal";
  document.getElementById("btnRackModeHoriz").className = "py-1 px-2 rounded-lg bg-orange-600 text-white text-[11px] font-bold";
  document.getElementById("btnRackModeVert").className = "py-1 px-2 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold";
});
document.getElementById("btnRackModeVert")?.addEventListener("click", () => {
  state.rackInitialMode = "vertical";
  document.getElementById("btnRackModeVert").className = "py-1 px-2 rounded-lg bg-orange-600 text-white text-[11px] font-bold";
  document.getElementById("btnRackModeHoriz").className = "py-1 px-2 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold";
});

// Ortho Lock & Palm Rejection
document.getElementById("btnOrthoLock").addEventListener("click", (e) => {
  state.orthoLock = !state.orthoLock;
  const btn = e.currentTarget;
  btn.className = state.orthoLock
    ? "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-sky-500 text-slate-950 border border-sky-400"
    : "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-slate-800 text-slate-300 border border-slate-700";
  const span = btn.querySelector("span.hidden");
  if (span) span.textContent = state.orthoLock ? "Ortho: เปิด" : "Ortho: ปิด";
  if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) renderOverlay();
});

document.getElementById("btnPalmRejection").addEventListener("click", () => {
  state.palmRejection = !state.palmRejection;
  syncInputModeUI();
});

// Floating Wire & Vertical Riser Bar Controls
document.getElementById("btnWireUndoPoint").addEventListener("click", () => {
  if (state.activeWirePoints.length > 1) {
    state.activeWirePoints.pop();
    positionWireFloatingBarNearPoint(state.activeWirePoints[state.activeWirePoints.length - 1]);
    renderOverlay();
  } else {
    resetRoutingState();
  }
});

document.getElementById("btnWireCancelAll").addEventListener("click", resetRoutingState);
document.getElementById("btnWireFinishHorizontal").addEventListener("click", finishHorizontalWireOnly);

document.getElementById("btnWireSwitchToRiserUp").addEventListener("click", () => {
  if (state.activeWirePoints.length < 2) {
    showToast("กรุณาคลิกจุดเดินสายแนวราบอย่างน้อย 2 จุดก่อน", "warn");
    return;
  }
  const endPt = state.activeWirePoints[state.activeWirePoints.length - 1];
  enterVerticalRiserPhase(endPt, "↑", [...state.activeWirePoints]);
});

document.getElementById("btnWireSwitchToRiserDown").addEventListener("click", () => {
  if (state.activeWirePoints.length < 2) {
    showToast("กรุณาคลิกจุดเดินสายแนวราบอย่างน้อย 2 จุดก่อน", "warn");
    return;
  }
  const endPt = state.activeWirePoints[state.activeWirePoints.length - 1];
  enterVerticalRiserPhase(endPt, "↓", [...state.activeWirePoints]);
});

document.getElementById("btnRiserDirUp").addEventListener("click", () => {
  state.riserDir = "↑";
  syncRiserDirectionButtons();
  renderOverlay();
});

document.getElementById("btnRiserDirDown").addEventListener("click", () => {
  state.riserDir = "↓";
  syncRiserDirectionButtons();
  renderOverlay();
});

document.getElementById("quickVerticalPresetInput").addEventListener("input", (e) => {
  const val = parseFloat(e.target.value);
  if (!Number.isNaN(val) && val > 0) {
    state.riserMeters = Number(val.toFixed(2));
    renderOverlay();
  }
});

document.getElementById("btnRiserCancel").addEventListener("click", resetRoutingState);
document.getElementById("btnRiserCommit").addEventListener("click", commitCurrentVerticalRiser);

// Sidebar Toggles
document.getElementById("btnToggleLeftSidebar").addEventListener("click", () => {
  document.getElementById("leftSidebar").classList.toggle("hidden");
});
// On a small screen the left panel covers the drawing, so start with it closed.
if (window.innerWidth < 640) {
  document.getElementById("leftSidebar").classList.add("hidden");
}

// ==================== SMALL SCREEN HEADER MENU ====================
// Below 768 px the rarely used header buttons go into one "more" menu,
// so the header keeps 2 rows and the drawing keeps its space.
const HEADER_MORE_ITEMS = [
  "systemSwitcherGroup",
  "inputModeGroup",
  "btnOrthoLock",
  "btnPalmRejection",
  "btnOpenCollab",
  "btnOpenHiroisho",
  "btnSaveProjectJson",
  "btnSaveGoogleDriveHeader"
];
const headerMoreMenuEl = document.getElementById("headerMoreMenu");
const headerMoreSlotEl = document.getElementById("headerMoreSlot");
const headerMoreBtn = document.getElementById("btnHeaderMore");
const headerMoreHomes = new Map();

function closeHeaderMoreMenu() {
  headerMoreMenuEl?.classList.add("hidden");
  headerMoreBtn?.setAttribute("aria-expanded", "false");
}

function layoutHeaderMoreMenu() {
  if (!headerMoreSlotEl) return;
  const small = window.innerWidth < 768;
  for (const id of HEADER_MORE_ITEMS) {
    const el = document.getElementById(id);
    if (!el) continue;
    const inMenu = el.parentElement === headerMoreSlotEl;
    if (small && !inMenu) {
      headerMoreHomes.set(id, { parent: el.parentElement, next: el.nextSibling });
      headerMoreSlotEl.appendChild(el);
    } else if (!small && inMenu) {
      const home = headerMoreHomes.get(id);
      if (home) home.parent.insertBefore(el, home.next);
    }
  }
  if (!small) closeHeaderMoreMenu();
}

headerMoreBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const isHidden = headerMoreMenuEl.classList.toggle("hidden");
  headerMoreBtn.setAttribute("aria-expanded", String(!isHidden));
});
document.addEventListener("click", (e) => {
  if (!headerMoreMenuEl || headerMoreMenuEl.classList.contains("hidden")) return;
  if (headerMoreMenuEl.contains(e.target) || headerMoreBtn?.contains(e.target)) return;
  closeHeaderMoreMenu();
});
headerMoreSlotEl?.addEventListener("click", (e) => {
  if (e.target.closest("select")) return;
  if (e.target.closest("button")) setTimeout(closeHeaderMoreMenu, 0);
});
let headerMoreResizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(headerMoreResizeTimer);
  headerMoreResizeTimer = setTimeout(layoutHeaderMoreMenu, 150);
});
layoutHeaderMoreMenu();
document.getElementById("btnToggleRightSidebar").addEventListener("click", () => {
  const rs = document.getElementById("rightSidebar");
  const opening = rs.classList.contains("hidden");
  if (opening) closeAiChatDrawer();
  rs.classList.toggle("hidden");
  rs.classList.toggle("flex");
});

// Favorite Colors
function renderFavoriteColors() {
  const container = document.getElementById("favoriteColorsContainer");
  container.innerHTML = state.favoriteColors.map(hex => {
    const active = hex.toLowerCase() === state.selectedColor.toLowerCase();
    return `
      <div class="relative group">
        <button type="button" data-pickcolor="${hex}" class="w-6 h-6 rounded-full border-2 transition ${active ? "border-white scale-110 shadow-lg" : "border-slate-700 opacity-85 hover:opacity-100"}" style="background:${hexToRgba(hex, 0.80)}"></button>
        ${state.favoriteColors.length > 1 ? `<button type="button" data-delcolor="${hex}" class="hidden group-hover:flex absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-rose-600 text-white text-[9px] items-center justify-center">×</button>` : ""}
      </div>
    `;
  }).join("");
}

// Tag Visibility Toggles: [button id, state key, saved key]
const TAG_TOGGLES = [
  ["btnToggleTagCount", "showCountTags", "count"],
  ["btnToggleTagWire", "showWireTags", "wire"],
  ["btnToggleTagRack", "showRackTags", "rack"]
];

function syncTagVisibilityUI() {
  for (const [id, key] of TAG_TOGGLES) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    const on = Boolean(state[key]);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.className = on
      ? "tag-toggle-btn px-1.5 py-1 rounded-lg text-[10px] font-bold border bg-amber-500 text-slate-950 border-amber-400"
      : "tag-toggle-btn px-1.5 py-1 rounded-lg text-[10px] font-bold border bg-slate-900 text-slate-500 border-slate-700 line-through";
  }
}

function applyTagVisibility() {
  const saved = {};
  for (const [, key, savedKey] of TAG_TOGGLES) saved[savedKey] = state[key];
  localStorage.setItem("hiroisho_tag_visibility", JSON.stringify(saved));
  syncTagVisibilityUI();
  renderOverlay();
}

function toggleAllTags() {
  const showAll = !TAG_TOGGLES.every(([, key]) => state[key]);
  for (const [, key] of TAG_TOGGLES) state[key] = showAll;
  applyTagVisibility();
}

for (const [id, key] of TAG_TOGGLES) {
  document.getElementById(id)?.addEventListener("click", () => {
    state[key] = !state[key];
    applyTagVisibility();
  });
}

document.getElementById("favoriteColorsContainer").addEventListener("click", (e) => {
  const delBtn = e.target.closest("[data-delcolor]");
  if (delBtn) {
    e.stopPropagation();
    const hex = delBtn.dataset.delcolor;
    state.favoriteColors = state.favoriteColors.filter(c => c !== hex);
    if (state.selectedColor === hex) state.selectedColor = state.favoriteColors[0] || "#ef4444";
    localStorage.setItem("hiroisho_fav_colors", JSON.stringify(state.favoriteColors));
    renderFavoriteColors();
    return;
  }
  const pickBtn = e.target.closest("[data-pickcolor]");
  if (pickBtn) {
    state.selectedColor = pickBtn.dataset.pickcolor;
    renderFavoriteColors();
    if (state.selectedItemId) {
      const it = state.project.items.find(i => i.id === state.selectedItemId);
      if (it && canModifyItem(it)) {
        pushUndoSnapshot("เปลี่ยนสีรายการ");
        it.color = state.selectedColor;
        renderOverlay();
        renderPageItemsSidebar();
        triggerAutoSave(it);
      }
    }
  }
});

document.getElementById("inputAddFavoriteColor").addEventListener("change", (e) => {
  const hex = e.target.value;
  if (hex && !state.favoriteColors.includes(hex)) {
    state.favoriteColors.push(hex);
    localStorage.setItem("hiroisho_fav_colors", JSON.stringify(state.favoriteColors));
  }
  state.selectedColor = hex;
  renderFavoriteColors();
});

// PDF Upload, Revision, Page Nav & Zoom
document.getElementById("inputPdfFiles").addEventListener("change", e => handlePdfUpload(e.target.files));
document.getElementById("inputPdfFilesCenter").addEventListener("change", e => handlePdfUpload(e.target.files));
workspaceEl.addEventListener("dragover", e => e.preventDefault());
workspaceEl.addEventListener("drop", e => {
  e.preventDefault();
  if (e.dataTransfer?.files?.length) handlePdfUpload(e.dataTransfer.files);
});

document.getElementById("inputRevisionPdf").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  const activePdf = getActivePdf();
  if (!file || !activePdf) {
    showToast("กรุณาเปิดไฟล์ PDF หลักก่อนอัปเดต Revision", "warn");
    return;
  }
  const buf = await file.arrayBuffer();
  const base64 = arrayBufferToBase64(buf);
  const pdfDocObj = await pdfjsLib.getDocument(pdfDocParams(new Uint8Array(buf))).promise;
  activePdf.name = file.name;
  activePdf.base64 = base64;
  activePdf.numPages = pdfDocObj.numPages;
  activePdf.pdfDocObj = pdfDocObj;
  activePdf.pageTextCache = {};
  activePdf.revision = (activePdf.revision || 1) + 1;
  refreshProjectUI();
  await renderCurrentPdfPage();
  triggerAutoSave();
  if (state.roomId && state.isHost) await uploadPdfChunksToRoom(state.roomId, activePdf);
  showToast(`อัปเดตแบบ Revision ${activePdf.revision} สำเร็จ (รายการถอดแบบเดิมอยู่ครบ)`, "success");
});

document.getElementById("selectActivePdf").addEventListener("change", async (e) => {
  state.project.activePdfId = e.target.value;
  state.project.activePage = 1;
  resetRoutingState();
  await renderCurrentPdfPage();
});

document.getElementById("btnPrevPage").addEventListener("click", async () => {
  if (state.project.activePage > 1) {
    state.project.activePage--;
    resetRoutingState();
    await renderCurrentPdfPage();
  }
});

document.getElementById("btnNextPage").addEventListener("click", async () => {
  const pdf = getActivePdf();
  if (pdf && state.project.activePage < pdf.numPages) {
    state.project.activePage++;
    resetRoutingState();
    await renderCurrentPdfPage();
  }
});

function syncPageInputUI(pageNum, totalPages) {
  const input = document.getElementById("pageInput");
  const totalEl = document.getElementById("pageTotalText");
  if (!input || !totalEl) return;
  input.disabled = !totalPages;
  input.max = totalPages || "";
  input.value = totalPages ? pageNum : "";
  totalEl.textContent = `/${totalPages}`;
}

async function jumpToPageFromInput() {
  const pdf = getActivePdf();
  const total = pdf ? pdf.numPages : 0;
  const typed = parseInt(document.getElementById("pageInput").value, 10);
  if (!pdf || !Number.isFinite(typed)) {
    syncPageInputUI(state.project.activePage, total);
    return;
  }
  const target = Math.min(Math.max(1, typed), total);
  if (target !== typed) showToast(`หน้ามีตั้งแต่ 1 ถึง ${total}`, "warn");
  if (target !== state.project.activePage) {
    state.project.activePage = target;
    resetRoutingState();
    await renderCurrentPdfPage();
    return;
  }
  syncPageInputUI(target, total);
}

const pageInputEl = document.getElementById("pageInput");
pageInputEl?.addEventListener("change", jumpToPageFromInput);
pageInputEl?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    jumpToPageFromInput();
    e.target.blur();
  } else if (e.key === "Escape") {
    e.preventDefault();
    syncPageInputUI(state.project.activePage, getActivePdf()?.numPages || 0);
    e.target.blur();
  }
});

document.getElementById("btnZoomIn").addEventListener("click", () => {
  state.zoom = Math.min(6, state.zoom * 1.2);
  applyCanvasTransform();
});
document.getElementById("btnZoomOut").addEventListener("click", () => {
  state.zoom = Math.max(0.2, state.zoom / 1.2);
  applyCanvasTransform();
});
document.getElementById("btnZoomFit").addEventListener("click", fitCanvasToViewport);

// PDF sharpness setting (keeps the original look by default, can be raised)
const selectPdfRenderScaleEl = document.getElementById("selectPdfRenderScale");
if (selectPdfRenderScaleEl) {
  selectPdfRenderScaleEl.value = String(getPdfRenderScale());
  selectPdfRenderScaleEl.addEventListener("change", async (e) => {
    localStorage.setItem(PDF_RENDER_SCALE_KEY, e.target.value);
    await renderCurrentPdfPage();
    showToast(`ปรับความคมชัดแบบเป็น ${e.target.value}x แล้ว`, "success");
  });
}

// Scale Dropdown & 2-Point Calibration Modal
let scaleModalCallback = null;
function openScaleModal({ title, desc, label, defaultVal, onConfirm }) {
  document.getElementById("scaleModalTitle").textContent = title;
  document.getElementById("scaleModalDesc").textContent = desc;
  document.getElementById("scaleModalLabel").textContent = label;
  document.getElementById("scaleModalNumberInput").value = defaultVal;
  scaleModalCallback = onConfirm;
  document.getElementById("modalScaleInput").classList.remove("hidden");
  document.getElementById("scaleModalNumberInput").focus();
  updateCadCrosshairMode();
}

document.getElementById("selectPageScale").addEventListener("change", (e) => {
  if (e.target.value === "custom") {
    openScaleModal({
      title: "กำหนดมาตราส่วนหน้านี้เอง (1:X)",
      desc: "ระบุตัวเลขมาตราส่วนสำหรับหน้านี้ (เช่น 125 สำหรับ 1:125)",
      label: "ค่าตัวหารมาตราส่วน (1:X)",
      defaultVal: String(getCurrentPageScale()),
      onConfirm: (val) => {
        if (val > 0) setCurrentPageScale(val);
      }
    });
  } else {
    setCurrentPageScale(Number(e.target.value));
  }
});

document.getElementById("btnCalibrate2Pt").addEventListener("click", (e) => {
  if (!getActivePdf()) {
    showToast("กรุณาเปิดไฟล์ PDF ก่อน", "warn");
    return;
  }
  resetRoutingState();
  state.calibrating2Pt = !state.calibrating2Pt;
  state.calibPoints = [];
  e.currentTarget.classList.toggle("bg-amber-500", state.calibrating2Pt);
  e.currentTarget.classList.toggle("text-slate-950", state.calibrating2Pt);
  updateCadCrosshairMode();
  if (state.calibrating2Pt) showToast("คลิกจุดเริ่มต้น และจุดสิ้นสุดของระยะอ้างอิงบนแบบ", "info");
});

document.getElementById("btnCancelScaleModal").addEventListener("click", () => {
  document.getElementById("modalScaleInput").classList.add("hidden");
  syncScaleDropdownUI(getCurrentPageScale());
  updateCadCrosshairMode();
});
document.getElementById("btnConfirmScaleModal").addEventListener("click", () => {
  const val = parseFloat(document.getElementById("scaleModalNumberInput").value);
  document.getElementById("modalScaleInput").classList.add("hidden");
  updateCadCrosshairMode();
  if (scaleModalCallback && val > 0) scaleModalCallback(val);
});

// Project Creation, Password Deletion, Export/Import JSON
let pendingNewSystems = ["強電", "弱電"];
function renderPendingNewSystemsChips() {
  const container = document.getElementById("newProjectSystemsChips");
  if (pendingNewSystems.length === 0) {
    container.innerHTML = `<span class="text-[11px] text-slate-500 italic">พิมพ์ชื่อระบบงานด้านบนแล้วกด "+ เพิ่ม"</span>`;
    return;
  }
  container.innerHTML = pendingNewSystems.map(s => `
    <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold">
      ${escapeHtml(s)}
      <button type="button" data-rmnewsys="${escapeHtml(s)}" class="text-rose-400 hover:text-rose-300 font-bold ml-1">×</button>
    </span>
  `).join("");
}

document.getElementById("btnAddNewSystemTag").addEventListener("click", () => {
  const inp = document.getElementById("newSystemNameInput");
  const val = inp.value.trim();
  if (!val) return;
  if (!pendingNewSystems.includes(val)) pendingNewSystems.push(val);
  inp.value = "";
  renderPendingNewSystemsChips();
});

document.getElementById("newProjectSystemsChips").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-rmnewsys]");
  if (!btn) return;
  pendingNewSystems = pendingNewSystems.filter(s => s !== btn.dataset.rmnewsys);
  renderPendingNewSystemsChips();
});

document.getElementById("btnCreateProjectSubmit").addEventListener("click", async () => {
  const name = document.getElementById("newProjectNameInput").value.trim() || "โครงการใหม่";
  const password = document.getElementById("newProjectPasswordInput").value;
  const systems = pendingNewSystems.length > 0 ? [...pendingNewSystems] : ["強電"];

  await loadProjectIntoWorkspace({
    id: `proj_${Date.now()}`,
    name,
    password,
    systems,
    activeSystem: systems[0],
    areas: { buildings: [], floors: [], zones: [] },
    activeArea: { building: "", floor: "", zone: "" },
    pdfs: [],
    items: []
  });
  await saveProjectToLocalHistory();
  showToast(`สร้างโครงการ "${name}" สำเร็จ`, "success");
});

document.getElementById("btnOpenProjects").addEventListener("click", async () => {
  await renderSavedProjectsTable();
  updateGDriveUIState();
  document.getElementById("modalProjects").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseProjectModal").addEventListener("click", () => {
  document.getElementById("modalProjects").classList.add("hidden");
  updateCadCrosshairMode();
});

// Google Drive Event Bindings
document.getElementById("btnToggleGDriveConfig")?.addEventListener("click", () => {
  updateGDriveUIState();
  document.getElementById("gdriveConfigPanel").classList.toggle("hidden");
});
document.getElementById("btnSaveGDriveConfig")?.addEventListener("click", () => {
  const cid = document.getElementById("inputGDriveClientId").value;
  const fid = document.getElementById("inputGDriveFolderId").value;
  if (!cid.trim()) {
    showToast("กรุณากรอก Google OAuth Client ID", "warn");
    return;
  }
  saveGDriveConfig(cid, fid);
  document.getElementById("gdriveConfigPanel").classList.add("hidden");
  showToast("บันทึกการตั้งค่า Google Drive แล้ว", "success");
});
document.getElementById("btnConnectGoogleDrive")?.addEventListener("click", () => {
  connectGoogleDrive(true);
});
document.getElementById("btnRefreshGDriveProjects")?.addEventListener("click", () => {
  listGoogleDriveProjects();
});
document.getElementById("btnSaveCurrentToGDrive")?.addEventListener("click", () => {
  saveCurrentProjectToGoogleDrive();
});
document.getElementById("chkGDriveAutoSave")?.addEventListener("change", (e) => {
  setDriveAutoSaveEnabled(e.target.checked);
  showToast(e.target.checked ? "เปิดเซฟขึ้น Drive อัตโนมัติแล้ว" : "ปิดเซฟขึ้น Drive อัตโนมัติแล้ว", "info");
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushDriveAutoSave();
});
document.getElementById("btnSaveGoogleDriveHeader")?.addEventListener("click", () => {
  saveCurrentProjectToGoogleDrive();
});
document.getElementById("gdriveProjectsTableBody")?.addEventListener("click", (e) => {
  const openBtn = e.target.closest("[data-opendrive]");
  if (openBtn) {
    loadProjectFromGoogleDrive(openBtn.dataset.opendrive, openBtn.dataset.drivename || "");
    return;
  }
  const delBtn = e.target.closest("[data-deldrive]");
  if (delBtn) {
    deleteProjectFromGoogleDrive(delBtn.dataset.deldrive, delBtn.dataset.drivename || "");
  }
});

// Password & Confirm Modal Controller
let pwdConfirmCallback = null;
let pwdExpectedValue = "";
function openConfirmOrPasswordModal({ title, desc, requirePassword = false, expectedPassword = "", onConfirm }) {
  document.getElementById("pwdConfirmTitle").textContent = title;
  document.getElementById("pwdConfirmDesc").textContent = desc;
  const inputGroup = document.getElementById("pwdConfirmInputGroup");
  const pwdInput = document.getElementById("pwdConfirmInput");
  pwdInput.value = "";
  if (requirePassword && expectedPassword) {
    inputGroup.classList.remove("hidden");
    pwdExpectedValue = expectedPassword;
  } else {
    inputGroup.classList.add("hidden");
    pwdExpectedValue = "";
  }
  pwdConfirmCallback = onConfirm;
  document.getElementById("modalPasswordConfirm").classList.remove("hidden");
  updateCadCrosshairMode();
  if (requirePassword && expectedPassword) pwdInput.focus();
}

function closePwdConfirmModal() {
  document.getElementById("modalPasswordConfirm").classList.add("hidden");
  pwdConfirmCallback = null;
  pwdExpectedValue = "";
  updateCadCrosshairMode();
}

document.getElementById("btnClosePwdConfirm").addEventListener("click", closePwdConfirmModal);
document.getElementById("btnCancelPwdConfirm").addEventListener("click", closePwdConfirmModal);
document.getElementById("btnSubmitPwdConfirm").addEventListener("click", () => {
  if (pwdExpectedValue) {
    const typed = document.getElementById("pwdConfirmInput").value;
    if (typed !== pwdExpectedValue) {
      showToast("รหัสผ่านไม่ถูกต้อง ไม่สามารถลบโครงการได้", "error");
      return;
    }
  }
  const cb = pwdConfirmCallback;
  closePwdConfirmModal();
  if (cb) cb();
});

document.getElementById("savedProjectsTableBody").addEventListener("click", async (e) => {
  const openBtn = e.target.closest("[data-openproj]");
  if (openBtn) {
    const list = await getSavedProjectsList();
    const found = list.find(p => p.id === openBtn.dataset.openproj);
    if (found) await loadProjectIntoWorkspace(found);
    return;
  }
  const delBtn = e.target.closest("[data-delproj]");
  if (delBtn) {
    const list = await getSavedProjectsList();
    const found = list.find(p => p.id === delBtn.dataset.delproj);
    if (!found) return;
    openConfirmOrPasswordModal({
      title: found.password ? "🔒 โครงการนี้ถูกล็อกรหัสผ่าน" : "ยืนยันการลบโครงการ",
      desc: found.password
        ? `โครงการ "${found.name}" มีการตั้งรหัสผ่านป้องกันการลบ กรุณากรอกรหัสผ่านเพื่อยืนยันการลบ`
        : `ต้องการลบโครงการ "${found.name}" ออกจากรายการที่บันทึกไว้ใช่หรือไม่?`,
      requirePassword: Boolean(found.password),
      expectedPassword: found.password || "",
      onConfirm: async () => {
        await deleteProjectFromIDB(found.id);
        await renderSavedProjectsTable();
        showToast(`ลบโครงการ "${found.name}" เรียบร้อยแล้ว`, "info");
      }
    });
  }
});

// Save & Import .hiroisho.json
document.getElementById("btnSaveProjectJson").addEventListener("click", async () => {
  await saveProjectToLocalHistory();
  const payload = buildProjectExportPayload();
  const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${state.project.name}.hiroisho.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("บันทึกไฟล์โปรเจกต์ (.hiroisho.json) เรียบร้อยแล้ว", "success");
});

document.getElementById("inputImportProjectJson").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const projData = parsed.project || parsed;
    if (parsed.masterDb) {
      mergeProjectMasterDb(parsed.masterDb);
      await saveAndSyncMasterDb();
    }
    await loadProjectIntoWorkspace(projData);
    await saveProjectToLocalHistory();
    showToast("นำเข้าโปรเจกต์สำเร็จ", "success");
  } catch (err) {
    showToast("ไฟล์โปรเจกต์ไม่ถูกต้อง: " + err.message, "error");
  }
});

// Manage Project Systems Modal
document.getElementById("selectActiveSystem").addEventListener("change", (e) => {
  state.project.activeSystem = e.target.value;
  triggerAutoSave();
});

function renderManageSystemsModal() {
  const list = document.getElementById("manageSystemsList");
  list.innerHTML = state.project.systems.map(s => `
    <div class="flex items-center justify-between bg-slate-950 px-3 py-2 rounded-xl border border-slate-800 text-xs">
      <span class="font-bold text-emerald-300">${escapeHtml(s)}</span>
      ${state.project.systems.length > 1 ? `<button data-delsys="${escapeHtml(s)}" class="text-rose-400 hover:text-rose-300">ลบ</button>` : `<span class="text-[10px] text-slate-500">ระบบหลัก</span>`}
    </div>
  `).join("");
}

document.getElementById("btnManageSystems").addEventListener("click", () => {
  renderManageSystemsModal();
  document.getElementById("modalManageSystems").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseManageSystems").addEventListener("click", () => {
  document.getElementById("modalManageSystems").classList.add("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnAddSystemLater").addEventListener("click", () => {
  const inp = document.getElementById("inputAddSystemLater");
  const val = inp.value.trim();
  if (!val) return;
  if (!state.project.systems.includes(val)) {
    state.project.systems.push(val);
    state.project.activeSystem = val;
  }
  inp.value = "";
  renderManageSystemsModal();
  refreshProjectUI();
  triggerAutoSave();
});
document.getElementById("manageSystemsList").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-delsys]");
  if (!btn) return;
  const sys = btn.dataset.delsys;
  state.project.systems = state.project.systems.filter(s => s !== sys);
  if (state.project.activeSystem === sys) state.project.activeSystem = state.project.systems[0];
  renderManageSystemsModal();
  refreshProjectUI();
  triggerAutoSave();
});

// Site Area Setup Modal
function renderAreaSetupLists() {
  const renderList = (arr, containerId, typeKey) => {
    document.getElementById(containerId).innerHTML = arr.map(v => `
      <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border border-slate-800">
        <span>${escapeHtml(v)}</span>
        <button data-delarea="${typeKey}" data-val="${escapeHtml(v)}" class="text-rose-400">✕</button>
      </div>
    `).join("");
  };
  renderList(state.project.areas.buildings, "listBuildings", "buildings");
  renderList(state.project.areas.floors, "listFloors", "floors");
  renderList(state.project.areas.zones, "listZones", "zones");
}

document.getElementById("btnOpenAreaSetup").addEventListener("click", () => {
  renderAreaSetupLists();
  document.getElementById("modalAreaSetup").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseAreaSetup").addEventListener("click", () => {
  document.getElementById("modalAreaSetup").classList.add("hidden");
  updateCadCrosshairMode();
});

const bindAddAreaBtn = (btnId, inpId, key, activeKey) => {
  document.getElementById(btnId).addEventListener("click", () => {
    const inp = document.getElementById(inpId);
    const val = toHalfWidthKatakana(inp.value);
    if (!val) return;
    if (!state.project.areas[key].includes(val)) state.project.areas[key].push(val);
    state.project.activeArea[activeKey] = val;
    inp.value = "";
    renderAreaSetupLists();
    refreshProjectUI();
    triggerAutoSave();
  });
};
bindAddAreaBtn("btnAddBuilding", "inputNewBuilding", "buildings", "building");
bindAddAreaBtn("btnAddFloor", "inputNewFloor", "floors", "floor");
bindAddAreaBtn("btnAddZone", "inputNewZone", "zones", "zone");

document.getElementById("modalAreaSetup").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-delarea]");
  if (!btn) return;
  const key = btn.dataset.delarea;
  const val = btn.dataset.val;
  state.project.areas[key] = state.project.areas[key].filter(x => x !== val);
  renderAreaSetupLists();
  refreshProjectUI();
  triggerAutoSave();
});

["selectSiteBuilding", "selectSiteFloor", "selectSiteZone"].forEach((id, idx) => {
  const mapKey = ["building", "floor", "zone"][idx];
  document.getElementById(id).addEventListener("change", (e) => {
    state.project.activeArea[mapKey] = e.target.value;
    if (mapKey === "floor") {
      rememberFloorForCurrentPage(e.target.value);
      updatePageFloorHint();
    }
  });
});

document.getElementById("btnUseSuggestedFloor")?.addEventListener("click", (e) => {
  const floor = e.currentTarget.dataset.floor;
  if (!floor) return;
  setActiveFloor(floor);
  rememberFloorForCurrentPage(floor);
  updatePageFloorHint();
});

document.getElementById("btnForgetPageFloor")?.addEventListener("click", async () => {
  rememberFloorForCurrentPage("");
  await applyFloorForCurrentPage();
});

document.getElementById("btnFloorWarnSave")?.addEventListener("click", () => {
  const pending = pendingFloorSaveAction;
  closeFloorWarning();
  if (!pending) return;
  if (pending.ackKey) floorWarningAck.add(pending.ackKey);
  pending.doSave?.();
  pending.resolve?.(true);
});

document.getElementById("btnFloorWarnUseRemembered")?.addEventListener("click", () => {
  const pending = pendingFloorSaveAction;
  const warn = getFloorSaveWarning();
  closeFloorWarning();
  if (!pending) return;
  if (warn?.remembered) setActiveFloor(warn.remembered);
  updatePageFloorHint();
  if (pending.ackKey) floorWarningAck.add(pending.ackKey);
  pending.doSave?.();
  pending.resolve?.(true);
});

function cancelFloorWarning() {
  const pending = pendingFloorSaveAction;
  closeFloorWarning();
  pending?.resolve?.(false);
}

document.getElementById("btnFloorWarnPick")?.addEventListener("click", () => {
  cancelFloorWarning();
  const sel = document.getElementById("selectSiteFloor");
  if (sel) {
    sel.focus();
    sel.scrollIntoView({ block: "nearest" });
  }
  showToast("เลือกชั้นให้ตรงก่อน แล้วกดบันทึกใหม่", "info");
});

document.getElementById("btnFloorWarnCancel")?.addEventListener("click", cancelFloorWarning);

// Master Count Catalog Modal
document.getElementById("selectCatalogCategoryFilter").addEventListener("change", refreshMasterDbUI);
document.getElementById("btnOpenMasterCatalog").addEventListener("click", () => {
  resetCatalogEditForm();
  document.getElementById("modalMasterCatalog").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseMasterCatalog").addEventListener("click", () => {
  resetCatalogEditForm();
  document.getElementById("modalMasterCatalog").classList.add("hidden");
  updateCadCrosshairMode();
});

function resetCatalogEditForm() {
  editingCatalogId = null;
  document.getElementById("catInputCategory").value = "";
  document.getElementById("catInputName").value = "";
  document.getElementById("catInputSpec1").value = "";
  document.getElementById("catInputSpec2").value = "";
  document.getElementById("catInputSpec3").value = "";
  const addBtn = document.getElementById("btnAddCatalogRow");
  const cancelBtn = document.getElementById("btnCancelEditCatalogRow");
  if (addBtn) {
    addBtn.textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
    addBtn.className = "px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs";
  }
  if (cancelBtn) cancelBtn.classList.add("hidden");
  refreshMasterDbUI();
}

document.getElementById("btnCancelEditCatalogRow")?.addEventListener("click", resetCatalogEditForm);

document.getElementById("btnAddCatalogRow").addEventListener("click", () => {
  const category = toHalfWidthKatakana(document.getElementById("catInputCategory").value) || "一般";
  const name = toHalfWidthKatakana(document.getElementById("catInputName").value);
  const spec1 = toHalfWidthKatakana(document.getElementById("catInputSpec1").value);
  const spec2 = toHalfWidthKatakana(document.getElementById("catInputSpec2").value);
  const spec3 = toHalfWidthKatakana(document.getElementById("catInputSpec3").value);
  if (!name) {
    showToast("กรุณาระบุชื่ออุปกรณ์ (名称)", "warn");
    return;
  }

  if (editingCatalogId) {
    const dupOther = state.masterDb.catalog.some(
      c => c.id !== editingCatalogId && c.category === category && c.name === name && c.spec1 === spec1 && c.spec2 === spec2 && c.spec3 === spec3
    );
    if (dupOther) {
      showToast("มีรายการซ้ำกับรายการอื่นในฐานข้อมูลแล้ว", "warn");
      return;
    }
    const target = state.masterDb.catalog.find(c => c.id === editingCatalogId);
    const changedItems = [];
    if (target) {
      target.category = category;
      target.name = name;
      target.spec1 = spec1;
      target.spec2 = spec2;
      target.spec3 = spec3;
      target.updatedAt = Date.now();
      for (const it of state.project.items) {
        if (it.kind === "count" && it.equipment?.id === editingCatalogId) {
          it.equipment = { ...target };
          changedItems.push(it);
        }
      }
    }
    const catalogEntry = target ? { f: "catalog", id: target.id, value: { category, name, spec1, spec2, spec3 } } : null;
    resetCatalogEditForm();
    if (catalogEntry) finishMasterDbRename(catalogEntry, changedItems);
    showToast("บันทึกการแก้ไขรายการอุปกรณ์เรียบร้อย", "success");
    return;
  }

  const dup = state.masterDb.catalog.some(
    c => c.category === category && c.name === name && c.spec1 === spec1 && c.spec2 === spec2 && c.spec3 === spec3
  );
  if (dup) {
    showToast("รายการนี้มีอยู่ในฐานข้อมูลแล้ว (ป้องกันซ้ำอัตโนมัติ)", "warn");
    return;
  }
  state.masterDb.catalog.push({
    id: `cat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    category, name, spec1, spec2, spec3
  });
  ["catInputName", "catInputSpec1", "catInputSpec2", "catInputSpec3"].forEach(id => document.getElementById(id).value = "");
  saveAndSyncMasterDb();
  showToast("เพิ่มรายการลงฐานข้อมูลกลางสำเร็จ", "success");
});

document.getElementById("masterCatalogTableBody").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-editcat]");
  if (editBtn) {
    const item = state.masterDb.catalog.find(c => c.id === editBtn.dataset.editcat);
    if (!item) return;
    editingCatalogId = item.id;
    document.getElementById("catInputCategory").value = item.category || "";
    document.getElementById("catInputName").value = item.name || "";
    document.getElementById("catInputSpec1").value = item.spec1 || "";
    document.getElementById("catInputSpec2").value = item.spec2 || "";
    document.getElementById("catInputSpec3").value = item.spec3 || "";
    const addBtn = document.getElementById("btnAddCatalogRow");
    const cancelBtn = document.getElementById("btnCancelEditCatalogRow");
    if (addBtn) {
      addBtn.textContent = "✔ บันทึกการแก้ไข";
      addBtn.className = "px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs";
    }
    if (cancelBtn) cancelBtn.classList.remove("hidden");
    refreshMasterDbUI();
    return;
  }

  const delBtn = e.target.closest("[data-delcat]");
  if (!delBtn) return;
  if (editingCatalogId === delBtn.dataset.delcat) resetCatalogEditForm();
  state.masterDb.catalog = state.masterDb.catalog.filter(c => c.id !== delBtn.dataset.delcat);
  recordMasterDbDelete("catalog", delBtn.dataset.delcat);
  saveAndSyncMasterDb();
});

document.getElementById("btnExportCatalogCsv").addEventListener("click", () => {
  const rows = [
    ["工種", "名称", "仕様1", "仕様2", "仕様3"],
    ...state.masterDb.catalog.map(c => [c.category, c.name, c.spec1, c.spec2, c.spec3])
  ];
  const csv = "\uFEFF" + rows.map(r => r.map(v => `"${(v || "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Master_Count_Catalog.csv";
  a.click();
});

document.getElementById("inputImportCatalogCsv").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  let added = 0;
  lines.forEach((line, idx) => {
    const cols = parseCsvLineSafe(line);
    if (idx === 0 && (cols[0].includes("工種") || cols[1].includes("名称"))) return;
    const [category, name, spec1, spec2, spec3] = cols;
    if (!name) return;
    const dup = state.masterDb.catalog.some(
      c => c.category === (category || "一般") && c.name === name && c.spec1 === (spec1 || "") && c.spec2 === (spec2 || "") && c.spec3 === (spec3 || "")
    );
    if (!dup) {
      state.masterDb.catalog.push({
        id: `cat_${Date.now()}_${added}_${Math.random().toString(36).slice(2, 5)}`,
        category: category || "一般",
        name,
        spec1: spec1 || "",
        spec2: spec2 || "",
        spec3: spec3 || ""
      });
      added++;
    }
  });
  saveAndSyncMasterDb();
  showToast(`นำเข้า CSV อุปกรณ์สำเร็จ (${added} รายการใหม่)`, "success");
});

// Wire & Conduit Master DB Modal & Quick Add Modal
document.getElementById("selectWiringMethod")?.addEventListener("change", updateConduitAutoDefaults);

function getSelectedItem() {
  return state.selectedItemId ? (state.project.items.find(i => i.id === state.selectedItemId) || null) : null;
}

// จุดนับที่เลือกอยู่และแก้ได้ (ใช้ทั้งช่องรูปทรงและแถบหมุน)
function getSelectedCountItem() {
  const item = getSelectedItem();
  return (item && item.kind === "count" && canModifyItem(item)) ? item : null;
}

// ช่องรูปทรงแสดงตามจุดนับที่เลือก แต่ไม่ทับค่าเริ่มต้นของจุดใหม่
// สรุปชื่อรูปทรง + องศาที่ใช้อยู่ แสดงในแผงรายการที่เลือก
function updateCountMarkerReadout(item) {
  const el = document.getElementById("countMarkerSummary");
  if (!el) return;
  const shape = (item && item.shape) || "circle";
  const sel = document.getElementById("selectCountMarkerShape");
  const opt = sel ? [...sel.options].find(o => o.value === shape) : null;
  const label = !opt ? shape
    : (opt.dataset?.unsupported === "1" ? `⚠ ${shape} (ไม่รองรับ)` : opt.textContent.trim());
  el.textContent = `${label} • ${Math.round(Number(item?.rotation) || 0)}°`;
}

function syncCountShapeSelect(item) {
  const sel = document.getElementById("selectCountMarkerShape");
  if (!sel) return;
  const shape = (item && item.kind === "count")
    ? (item.shape || "circle")
    : getDefaultCountMarkerShape();
  // ลบตัวเลือกชั่วคราวของรอบก่อน (กรณีรูปทรงไม่รู้จัก)
  [...sel.options].filter(o => o.dataset?.unsupported === "1").forEach(o => o.remove());
  if ([...sel.options].some(o => o.value === shape)) {
    sel.value = shape;
    return;
  }
  // รูปทรงจากเวอร์ชันอื่น → แสดงค่าจริงพร้อมเตือน ไม่ค้างค่าเดิม
  const opt = document.createElement("option");
  opt.value = shape;
  opt.dataset.unsupported = "1";
  opt.textContent = `⚠ ${shape} (ไม่รองรับ — วาดเป็นวงกลม)`;
  sel.appendChild(opt);
  sel.value = shape;
}

function loadSavedCountMarkerShape() {
  const sel = document.getElementById("selectCountMarkerShape");
  const valid = sel ? [...sel.options].map(o => o.value) : [];
  const saved = localStorage.getItem(COUNT_MARKER_SHAPE_STORAGE_KEY);
  if (saved && (!valid.length || valid.includes(saved))) state.countMarkerShape = saved;
  if (sel) sel.value = getDefaultCountMarkerShape();
}

function saveCountMarkerShape(shape) {
  state.countMarkerShape = shape;
  localStorage.setItem(COUNT_MARKER_SHAPE_STORAGE_KEY, shape);
}

// รูปทรงจุดนับ + หมุนจุดนับ (ใช้กับรายการนับที่เลือกอยู่ด้วย)
document.getElementById("selectCountMarkerShape")?.addEventListener("change", e => {
  const item = getSelectedCountItem();
  if (item) {
    pushUndoSnapshot("เปลี่ยนรูปทรงจุดนับ");
    item.shape = e.target.value;
    syncCountShapeSelect(item);
    updateCountMarkerReadout(item);
    renderOverlay();
    triggerAutoSave(item);
    return;
  }
  const selected = getSelectedItem();
  if (selected && selected.kind === "count") {
    showToast("ไม่สามารถเปลี่ยนรูปทรงรายการของสมาชิกอื่นได้", "warn");
    syncCountShapeSelect(selected);
    return;
  }
  // ไม่มีจุดนับเลือกอยู่ = ตั้งรูปทรงเริ่มต้นสำหรับจุดใหม่และจำไว้ใช้ครั้งต่อไป
  saveCountMarkerShape(e.target.value);
});
loadSavedCountMarkerShape();
(() => {
  const rangeEl = document.getElementById("inputCountMarkerRotation");
  if (!rangeEl) return;
  let undoPushed = false;
  rangeEl.addEventListener("input", e => {
    const item = getSelectedCountItem();
    if (!item) return;
    if (!undoPushed) {
      pushUndoSnapshot("หมุนจุดนับอุปกรณ์");
      undoPushed = true;
    }
    item.rotation = Number(e.target.value) || 0;
    const valueEl = document.getElementById("countMarkerRotationValue");
    if (valueEl) valueEl.textContent = `${item.rotation}°`;
    updateCountMarkerReadout(item);
    renderOverlay();
  });
  rangeEl.addEventListener("change", () => {
    undoPushed = false;
    const item = getSelectedCountItem();
    if (!item) return;
    renderPageItemsSidebar();
    triggerAutoSave(item);
  });
})();
document.getElementById("selectConduitMethod")?.addEventListener("change", renderConfirmedWirePresetBox);
document.getElementById("selectConduitType")?.addEventListener("change", renderConfirmedWirePresetBox);
document.getElementById("inputConduitCount")?.addEventListener("input", renderConfirmedWirePresetBox);

document.getElementById("btnOpenWireMasterDb").addEventListener("click", () => {
  document.getElementById("modalWireMasterDb").classList.remove("hidden");
  renderMasterDbSyncStatus();
  updateCadCrosshairMode();
});
document.getElementById("btnCloseWireMasterDb").addEventListener("click", () => {
  resetWireDbEditForm();
  document.getElementById("modalWireMasterDb").classList.add("hidden");
  updateCadCrosshairMode();
});

document.getElementById("btnExportWireDbCsv")?.addEventListener("click", () => {
  const maxLen = Math.max(
    state.masterDb.wireTypes.length,
    state.masterDb.wireSizes.length,
    state.masterDb.conduitTypes.length
  );
  const rows = [["電線種別", "サイズ", "管種"]];
  for (let i = 0; i < maxLen; i++) {
    rows.push([
      state.masterDb.wireTypes[i] || "",
      state.masterDb.wireSizes[i] || "",
      state.masterDb.conduitTypes[i] || ""
    ]);
  }
  const csv = "\uFEFF" + rows.map(r => r.map(v => `"${(v || "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Master_Wire_Conduit_DB.csv";
  a.click();
  showToast("ส่งออก CSV ฐานข้อมูลสายไฟและท่อเรียบร้อย", "success");
});

document.getElementById("inputImportWireDbCsv")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  let addedCount = 0;
  lines.forEach((line, idx) => {
    const cols = parseCsvLineSafe(line);
    if (idx === 0 && (cols[0].includes("電線") || cols[1].includes("サイズ") || cols[2].includes("管種"))) return;
    const [wType, wSize, cType] = cols;
    if (wType && !state.masterDb.wireTypes.includes(wType)) {
      state.masterDb.wireTypes.push(wType);
      recordMasterDbAdd("wireTypes", wType);
      addedCount++;
    }
    if (wSize && !state.masterDb.wireSizes.includes(wSize)) {
      state.masterDb.wireSizes.push(wSize);
      recordMasterDbAdd("wireSizes", wSize);
      addedCount++;
    }
    if (cType && !state.masterDb.conduitTypes.includes(cType)) {
      state.masterDb.conduitTypes.push(cType);
      recordMasterDbAdd("conduitTypes", cType);
      addedCount++;
    }
  });
  e.target.value = "";
  saveAndSyncMasterDb();
  showToast(`นำเข้า CSV สายไฟ/ท่อสำเร็จ (${addedCount} รายการใหม่)`, "success");
});

let quickAddTargetField = null;
const quickAddMetaMap = {
  wireTypes: { title: "เพิ่มชนิดสายไฟใหม่ (電線種別)", label: "ระบุชนิดสายไฟ เช่น VV-F, IV, EM-IE", selectId: "selectWireType" },
  wireSizes: { title: "เพิ่มขนาดสายไฟใหม่ (サイズ)", label: "ระบุขนาดสาย เช่น 1.6-2C, 2.0-3C, 14sq", selectId: "selectWireSize" },
  conduitTypes: { title: "เพิ่มชนิดท่อร้อยสายใหม่ (管種)", label: "ระบุชนิดท่อ เช่น E19, PF16, VE16", selectId: "selectConduitType" },
  rackSpecs: { title: "เพิ่มชนิด / ขนาดราง CR/RW ใหม่ (ﾗｯｸ種別・幅)", label: "ระบุชนิดและขนาดราง เช่น CR-200, CR-300, SR-400, ﾚｰｽｳｪｲ", selectId: "selectRackSpec" },
  rackFittings: { title: "เพิ่มข้อต่อราง / ฟิตติ้งใหม่ (継手・ﾌｨｯﾃｨﾝｸﾞ)", label: "ระบุชื่อข้อต่อราง เช่น 水平ｴﾙﾎﾞ, 立上ｴﾙﾎﾞ, ﾁｰｽﾞ", selectId: "selectRackFitting" }
};

document.querySelectorAll("[data-quickadd]").forEach(btn => {
  btn.addEventListener("click", () => {
    const field = btn.dataset.quickadd;
    const meta = quickAddMetaMap[field];
    if (!meta) return;
    quickAddTargetField = field;
    document.getElementById("quickAddModalTitle").textContent = meta.title;
    document.getElementById("quickAddModalLabel").textContent = meta.label;
    const inp = document.getElementById("quickAddModalInput");
    inp.value = "";
    document.getElementById("modalQuickAddWireDb").classList.remove("hidden");
    updateCadCrosshairMode();
    inp.focus();
  });
});

function closeQuickAddModal() {
  document.getElementById("modalQuickAddWireDb").classList.add("hidden");
  quickAddTargetField = null;
  updateCadCrosshairMode();
}

document.getElementById("btnCloseQuickAddModal").addEventListener("click", closeQuickAddModal);
document.getElementById("btnCancelQuickAddModal").addEventListener("click", closeQuickAddModal);
document.getElementById("btnConfirmQuickAddModal").addEventListener("click", () => {
  if (!quickAddTargetField) return;
  const val = toHalfWidthKatakana(document.getElementById("quickAddModalInput").value);
  if (!val) {
    showToast("กรุณาระบุชื่อรายการ", "warn");
    return;
  }
  const meta = quickAddMetaMap[quickAddTargetField];
  if (state.masterDb[quickAddTargetField].includes(val)) {
    document.getElementById(meta.selectId).value = val;
    showToast("รายการนี้มีอยู่แล้ว และได้เลือกให้เรียบร้อย", "info");
    closeQuickAddModal();
    return;
  }
  state.masterDb[quickAddTargetField].push(val);
  recordMasterDbAdd(quickAddTargetField, val);
  saveAndSyncMasterDb();
  document.getElementById(meta.selectId).value = val;
  closeQuickAddModal();
  showToast(`เพิ่ม "${val}" เรียบร้อย`, "success");
});

document.getElementById("quickAddModalInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btnConfirmQuickAddModal").click();
  }
});

const WIRE_DB_INPUT_MAP = { wireTypes: "inputNewWireTypeDb", wireSizes: "inputNewWireSizeDb", conduitTypes: "inputNewConduitTypeDb" };
let editingWireDbField = null;
let editingWireDbOldVal = null;

// โหมดแก้ไขในฟอร์มเพิ่มรายการ (แบบเดียวกับราง CR/RW): ปุ่ม + เปลี่ยนเป็น ✔ และมีปุ่มยกเลิก
function setWireDbEditMode(field, oldVal) {
  editingWireDbField = oldVal ? field : null;
  editingWireDbOldVal = oldVal || null;
  Object.entries(WIRE_DB_INPUT_MAP).forEach(([f, inputId]) => {
    const input = document.getElementById(inputId);
    const addBtn = document.querySelector(`[data-addwiredb="${f}"]`);
    const cancelBtn = document.querySelector(`[data-cancelwiredb="${f}"]`);
    if (!input || !addBtn || !cancelBtn) return;
    const active = f === field && !!oldVal;
    if (active) {
      input.value = oldVal;
      addBtn.textContent = "✔";
      addBtn.className = "shrink-0 px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-bold";
      cancelBtn.classList.remove("hidden");
      input.focus();
      input.select();
    } else {
      input.value = "";
      addBtn.textContent = "+";
      addBtn.className = "shrink-0 px-2.5 py-1 rounded bg-sky-600 text-white font-bold";
      cancelBtn.classList.add("hidden");
    }
  });
}

function resetWireDbEditForm() {
  if (!editingWireDbField && !editingWireDbOldVal) return;
  setWireDbEditMode(null, null);
}

document.querySelectorAll("[data-cancelwiredb]").forEach(btn => {
  btn.addEventListener("click", resetWireDbEditForm);
});

document.querySelectorAll("[data-addwiredb]").forEach(btn => {
  btn.addEventListener("click", () => {
    const field = btn.dataset.addwiredb;
    const inp = document.getElementById(WIRE_DB_INPUT_MAP[field]);
    const val = toHalfWidthKatakana(inp.value);
    const oldVal = editingWireDbField === field ? editingWireDbOldVal : null;
    if (!val) {
      if (oldVal) showToast("กรุณาระบุชื่อรายการ", "warn");
      return;
    }

    if (oldVal) {
      if (oldVal !== val && state.masterDb[field].includes(val)) {
        showToast("มีรายการชื่อนี้อยู่แล้ว", "warn");
        return;
      }
      if (oldVal === val) {
        resetWireDbEditForm();
        return;
      }
      const idx = state.masterDb[field].indexOf(oldVal);
      if (idx >= 0) state.masterDb[field][idx] = val;
      const changedItems = applyMasterDbRenameToItems(field, oldVal, val);
      resetWireDbEditForm();
      finishMasterDbRename({ f: field, from: oldVal, to: val }, changedItems);
      showToast(`เปลี่ยนชื่อ \"${oldVal}\" เป็น \"${val}\" แล้ว`, "success");
      return;
    }

    if (state.masterDb[field].includes(val)) {
      showToast("รายการนี้มีอยู่แล้ว (ป้องกันซ้ำ)", "warn");
      return;
    }
    state.masterDb[field].push(val);
    recordMasterDbAdd(field, val);
    inp.value = "";
    saveAndSyncMasterDb();
  });
});

// ส่งรายการที่ถูกแก้ไขให้เครื่องอื่นในห้องเห็นทันที
function syncChangedRoomItems(items) {
  if (!state.roomId || !fbDb || !Array.isArray(items)) return;
  items.forEach(it => syncSingleItemToRoom(it));
}

// แก้ชื่อชนิดสาย/ขนาดสาย/ชนิดท่อ พร้อมอัปเดตรายการที่ใช้ชื่อเดิมในโปรเจกต์
function applyMasterDbRenameToItems(field, oldVal, nextVal) {
  const pair = { wireTypes: "wireType", wireSizes: "wireSize", conduitTypes: "conduitType" }[field];
  if (!pair) return [];
  const changed = applyRenameLogToItems(state.project.items, [{ f: field, from: oldVal, to: nextVal }]);
  if (state.confirmedWirePreset?.[pair] === oldVal) state.confirmedWirePreset[pair] = nextVal;
  return changed;
}

document.getElementById("modalWireMasterDb").addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-editrackdb]");
  if (editBtn && WIRE_DB_INPUT_MAP[editBtn.dataset.editrackdb]) {
    setWireDbEditMode(editBtn.dataset.editrackdb, editBtn.dataset.val);
    return;
  }
  const delBtn = e.target.closest("[data-delwiredb]");
  if (!delBtn) return;
  const field = delBtn.dataset.delwiredb;
  const val = delBtn.dataset.val;
  state.masterDb[field] = state.masterDb[field].filter(x => x !== val);
  recordMasterDbDelete(field, val);
  saveAndSyncMasterDb();
});

// Cable Rack & Fittings Master DB Modal
document.getElementById("btnOpenRackMasterDb")?.addEventListener("click", () => {
  document.getElementById("modalRackMasterDb").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseRackMasterDb")?.addEventListener("click", () => {
  editingRackSpecOldVal = null;
  editingRackFittingOldVal = null;
  document.getElementById("modalRackMasterDb").classList.add("hidden");
  updateCadCrosshairMode();
});

function resetRackSpecEditForm() {
  editingRackSpecOldVal = null;
  document.getElementById("inputNewRackSpecDb").value = "";
  const saveBtn = document.getElementById("btnSaveRackSpecDb");
  const cancelBtn = document.getElementById("btnCancelEditRackSpec");
  if (saveBtn) {
    saveBtn.textContent = "+";
    saveBtn.className = "shrink-0 px-2.5 py-1 rounded bg-orange-600 text-white font-bold";
  }
  if (cancelBtn) cancelBtn.classList.add("hidden");
}

function resetRackFittingEditForm() {
  editingRackFittingOldVal = null;
  document.getElementById("inputNewRackFittingDb").value = "";
  const saveBtn = document.getElementById("btnSaveRackFittingDb");
  const cancelBtn = document.getElementById("btnCancelEditRackFitting");
  if (saveBtn) {
    saveBtn.textContent = "+";
    saveBtn.className = "shrink-0 px-2.5 py-1 rounded bg-orange-600 text-white font-bold";
  }
  if (cancelBtn) cancelBtn.classList.add("hidden");
}

document.getElementById("btnCancelEditRackSpec")?.addEventListener("click", resetRackSpecEditForm);
document.getElementById("btnCancelEditRackFitting")?.addEventListener("click", resetRackFittingEditForm);

document.querySelectorAll("[data-addrackdb]").forEach(btn => {
  btn.addEventListener("click", () => {
    const field = btn.dataset.addrackdb;
    const inpMap = { rackSpecs: "inputNewRackSpecDb", rackFittings: "inputNewRackFittingDb" };
    const inp = document.getElementById(inpMap[field]);
    const val = toHalfWidthKatakana(inp.value);
    if (!val) return;

    const oldVal = field === "rackSpecs" ? editingRackSpecOldVal : editingRackFittingOldVal;
    if (oldVal) {
      if (oldVal !== val && state.masterDb[field].includes(val)) {
        showToast("มีรายการชื่อนี้อยู่แล้ว", "warn");
        return;
      }
      const idx = state.masterDb[field].indexOf(oldVal);
      if (idx >= 0) state.masterDb[field][idx] = val;
      const changedItems = [];
      for (const it of state.project.items) {
        if (it.kind !== "rack") continue;
        const touched = (field === "rackSpecs" && it.rackSpec === oldVal) || (field === "rackFittings" && it.fittingName === oldVal);
        if (!touched) continue;
        if (field === "rackSpecs") it.rackSpec = val;
        else it.fittingName = val;
        changedItems.push(it);
      }
      if (field === "rackSpecs") resetRackSpecEditForm();
      else resetRackFittingEditForm();
      finishMasterDbRename({ f: field, from: oldVal, to: val }, changedItems);
      showToast("แก้ไขข้อมูลราง/ข้อต่อเรียบร้อย", "success");
      return;
    }

    if (state.masterDb[field].includes(val)) {
      showToast("รายการนี้มีอยู่แล้ว (ป้องกันซ้ำ)", "warn");
      return;
    }
    state.masterDb[field].push(val);
    recordMasterDbAdd(field, val);
    inp.value = "";
    saveAndSyncMasterDb();
    showToast(`เพิ่ม "${val}" เรียบร้อย`, "success");
  });
});

document.getElementById("modalRackMasterDb")?.addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-editrackdb]");
  if (editBtn) {
    const field = editBtn.dataset.editrackdb;
    const val = editBtn.dataset.val;
    if (field === "rackSpecs") {
      editingRackSpecOldVal = val;
      document.getElementById("inputNewRackSpecDb").value = val;
      const saveBtn = document.getElementById("btnSaveRackSpecDb");
      const cancelBtn = document.getElementById("btnCancelEditRackSpec");
      if (saveBtn) {
        saveBtn.textContent = "✔";
        saveBtn.className = "shrink-0 px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-bold";
      }
      if (cancelBtn) cancelBtn.classList.remove("hidden");
    } else if (field === "rackFittings") {
      editingRackFittingOldVal = val;
      document.getElementById("inputNewRackFittingDb").value = val;
      const saveBtn = document.getElementById("btnSaveRackFittingDb");
      const cancelBtn = document.getElementById("btnCancelEditRackFitting");
      if (saveBtn) {
        saveBtn.textContent = "✔";
        saveBtn.className = "shrink-0 px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-bold";
      }
      if (cancelBtn) cancelBtn.classList.remove("hidden");
    }
    return;
  }

  const delBtn = e.target.closest("[data-delwiredb]");
  if (!delBtn) return;
  const field = delBtn.dataset.delwiredb;
  const val = delBtn.dataset.val;
  if (field === "rackSpecs" && editingRackSpecOldVal === val) resetRackSpecEditForm();
  if (field === "rackFittings" && editingRackFittingOldVal === val) resetRackFittingEditForm();
  state.masterDb[field] = state.masterDb[field].filter(x => x !== val);
  recordMasterDbDelete(field, val);
  saveAndSyncMasterDb();
});

document.getElementById("btnExportRackDbCsv")?.addEventListener("click", () => {
  const maxLen = Math.max(state.masterDb.rackSpecs.length, state.masterDb.rackFittings.length);
  const rows = [["ﾗｯｸ種別・幅", "継手・ﾌｨｯﾃｨﾝｸﾞ"]];
  for (let i = 0; i < maxLen; i++) {
    rows.push([
      state.masterDb.rackSpecs[i] || "",
      state.masterDb.rackFittings[i] || ""
    ]);
  }
  const csv = "\uFEFF" + rows.map(r => r.map(v => `"${(v || "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Master_CableRack_DB.csv";
  a.click();
  showToast("ส่งออก CSV ฐานข้อมูลรางและข้อต่อเรียบร้อย", "success");
});

document.getElementById("inputImportRackDbCsv")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  let addedCount = 0;
  lines.forEach((line, idx) => {
    const cols = parseCsvLineSafe(line);
    if (idx === 0 && (cols[0].includes("ﾗｯｸ") || cols[1].includes("継手"))) return;
    const [rSpec, rFit] = cols;
    if (rSpec && !state.masterDb.rackSpecs.includes(rSpec)) {
      state.masterDb.rackSpecs.push(rSpec);
      recordMasterDbAdd("rackSpecs", rSpec);
      addedCount++;
    }
    if (rFit && !state.masterDb.rackFittings.includes(rFit)) {
      state.masterDb.rackFittings.push(rFit);
      recordMasterDbAdd("rackFittings", rFit);
      addedCount++;
    }
  });
  e.target.value = "";
  saveAndSyncMasterDb();
  showToast(`นำเข้า CSV ราง/ข้อต่อสำเร็จ (${addedCount} รายการใหม่)`, "success");
});

// Hiroisho Modal & Exports
document.getElementById("btnOpenHiroisho").addEventListener("click", () => {
  openHiroishoModal();
  updateCadCrosshairMode();
});
document.getElementById("btnCloseHiroisho").addEventListener("click", () => {
  document.getElementById("modalHiroisho").classList.add("hidden");
  updateCadCrosshairMode();
});
document.getElementById("selectHiroishoSystemFilter").addEventListener("change", e => renderHiroishoTables(e.target.value));
document.getElementById("selectHiroishoPageFilter").addEventListener("change", () => renderHiroishoTables(document.getElementById("selectHiroishoSystemFilter").value));
document.getElementById("btnExportExcelHiroisho").addEventListener("click", exportHiroishoExcel);
document.getElementById("btnExportNonFlattenPdf").addEventListener("click", exportNonFlattenPdf);

// Collab Modal & Startup Join
document.getElementById("btnOpenCollab").addEventListener("click", () => {
  renderCollabRoomUI();
  document.getElementById("modalCollab").classList.remove("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCloseCollab").addEventListener("click", () => {
  document.getElementById("modalCollab").classList.add("hidden");
  updateCadCrosshairMode();
});
document.getElementById("btnCreateHostRoom").addEventListener("click", createHostRoom);
document.getElementById("btnJoinRoom").addEventListener("click", () => {
  joinRoomByCode(
    document.getElementById("joinRoomCodeInput").value,
    document.getElementById("collabUserNameInput").value
  );
});
document.getElementById("btnStartupJoinRoom").addEventListener("click", () => {
  joinRoomByCode(
    document.getElementById("startupJoinRoomCodeInput").value,
    document.getElementById("startupJoinUserNameInput").value
  );
});
document.getElementById("btnCopyRoomCode").addEventListener("click", async () => {
  if (!state.roomId) return;
  await copyTextToClipboard(state.roomId);
  showToast(`คัดลอกรหัสห้อง ${state.roomId} แล้ว`, "success");
});
document.getElementById("btnCopyRoomLink").addEventListener("click", async () => {
  if (!state.roomId) return;
  const shareUrl = buildRoomShareUrl(state.roomId);
  await copyTextToClipboard(shareUrl);
  showToast(`คัดลอกลิงก์แชร์ห้อง ${state.roomId} แล้ว ส่งให้เพื่อนคลิกเข้าห้องได้เลย`, "success");
});
document.getElementById("btnCloseOrLeaveRoom").addEventListener("click", closeOrLeaveRoom);
document.getElementById("btnSaveFirebaseConfig").addEventListener("click", async () => {
  try {
    const parsed = JSON.parse(document.getElementById("firebaseConfigTextarea").value);
    localStorage.setItem("hiroisho_firebase_config", JSON.stringify(parsed));
    await initFirebase(parsed);
    showToast("บันทึกและทดสอบการเชื่อมต่อ Firebase สำเร็จ", "success");
  } catch (e) {
    showToast("รูปแบบ JSON ไม่ถูกต้อง: " + e.message, "error");
  }
});

// ==================== 15. INITIALIZATION ====================
(async function boot() {
  lucide.createIcons();
  loadLocalMasterDb();
  if (isFirestoreSyncPaused()) scheduleFirestoreResume();
  syncInputModeUI();
  updateConduitAutoDefaults();
  renderConfirmedWirePresetBox();
  renderExtraWireBundleList();
  renderFavoriteColors();
  syncTagVisibilityUI();
  renderPendingNewSystemsChips();
  await renderSavedProjectsTable();
  void applyRenameLogToSavedProjects();
  refreshProjectUI();
  updateGDriveUIState();
  syncAiSettingsUI();
  syncZoneShapeButtonsUI();
  updateAiRepeatZoneButtonUI();
  updateCadCrosshairMode();

  const urlRoomParam = new URLSearchParams(window.location.search).get("room");
  if (urlRoomParam && urlRoomParam.trim()) {
    const cleanRoomCode = urlRoomParam.trim().toUpperCase();
    state.pendingRoomJoinCode = cleanRoomCode;
    const startupRoomInp = document.getElementById("startupJoinRoomCodeInput");
    const collabRoomInp = document.getElementById("joinRoomCodeInput");
    if (startupRoomInp) startupRoomInp.value = cleanRoomCode;
    if (collabRoomInp) collabRoomInp.value = cleanRoomCode;
  }

  await initFirebase();
})();
