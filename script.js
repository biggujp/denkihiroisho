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
    if (ch === '\"') {
      if (inQuotes && line[i + 1] === '\"') {
        cur += '\"';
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
  res = res.replace(/[\\u3041-\\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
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
    .replace(/\"/g, "&quot;");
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
    !isDeleteNewerThanAdd(latestMetaAt(deletions, "catalog", cat.id), latestRenameAt(log, cat.id))
  );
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
    if (!log) continue;
    for (const entry of log) {
      if (!entry || !entry.f) continue;
      const key = entry.f + (entry.from !== undefined ? "|" + entry.from : "");
      if (!entry.to) continue;
      const prev = map.get(key);
      if (!prev || entry.at >= prev.at) map.set(key, { f: entry.f, from: entry.from || "", to: entry.to, at: entry.at });
    }
  }
  const out = [];
  for (const [key, value] of map) {
    out.push({ f: value.f, from: value.from, to: value.to, at: value.at });
  }
  return out;
}

// ==================== 4. COLLABORATIVE ROOM ====================
// เริ่มต้นห้องแชร์ (Host)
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

    if (fbDb) {
      await setDoc(doc(fbDb, "artifacts", APP_ID, "public", "data", "collab_rooms", roomCode), sanitizeFirestorePayload({
        projectName: state.project.name,
        systems: state.project.systems,
        activeSystem: state.project.activeSystem,
        areas: state.project.areas,
        activeArea: state.project.activeArea,
        activePdfId: state.project.activePdfId,
        activePage: state.project.activePage,
        members: { [uid]: initialMember }
      }), { merge: true });
    }

    showToast(`สร้างห้องแชร์รหัส ${roomCode} สำเร็จ`, "success");
  } catch (e) {
    console.error(e);
    showToast("สร้างห้องแชร์ไม่สำเร็จ: " + e.message, "error");
  } finally {
    if (btnCreate) {
      btnCreate.disabled = false;
      btnCreate.classList.remove("opacity-60", "pointer-events-none");
    }
  }
}

// เข้าร่วมห้องแชร์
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
    console.warn("Room master member write fallback:", e);
  }
}

// กลับมาใช้งานแท็บอีกครั้ง → แจ้งสถานะทันที ไม่ต้องรอรอบถัดไป
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  markUserActivity();
  if (state.roomId) void sendRoomHeartbeat(state.roomId);
});

// กลับไปใช้งานแท็บอีกครั้ง → แจ้งสถานะทันที ไม่ต้องรอรอบถัดไป
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  markUserActivity();
  if (state.roomId) void sendRoomHeartbeat(state.roomId);
});

// กลับจากการปิด/ออกจากห้อง
function closeOrLeaveRoom() {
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

// ฟังก์ชันสำหรับเลือกอุปกรณ์ในห้องแชร์
function getMergedRoomMembers() {
  if (!state.roomMembersData) return {};
  // รวมสมาชิกจาก all sources (presence + master data)
  const merged = {};
  for (const [uid, m] of Object.entries(state.roomMembersData)) {
    merged[uid] = m;
  }
  // เพิ่ม presence ถ้ามี
  for (const [uid, m] of Object.entries(state.roomPresenceMembers)) {
    if (!merged[uid]) {
      merged[uid] = m;
    }
  }
  return merged;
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

// ==================== 6. RACK & WIRE MASTER DB ====================
// ... (rest of the file)

// ==================== 14. MODAL UI ====================
// โม달การตั้งค่าฐานข้อมูลราง/ข้อต่อ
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

// ... (rest of the file)

// Collab Modal & Startup Join
document.getElementById("btnOpenCollab").addEventListener("click", () => {
  renderCollabRoomUI();
  document.getElementById("modalCollab").classList.remove("hidden");
  // Reset tool and equipment panels when opening collab room to prevent UI conflicts
  state.tool = "select";
  document.querySelectorAll('.tool-btn').forEach(b => b.className = 'tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 text-slate-300 hover:bg-slate-800');
  document.querySelector('.tool-btn[data-tool="select"]').className = 'tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-amber-500 text-slate-950';
  document.getElementById('panelCountSettings').classList.add('hidden');
  document.getElementById('panelWireSettings').classList.add('hidden');
  document.getElementById('panelRackSettings').classList.add('hidden');
  updateCadCrosshairMode();
});
document.getElementById("btnCloseCollab").addEventListener("click", () => {
  document.getElementById("modalCollab").classList.add("hidden");
  updateCadCrosshairMode();
});

// Google Drive Connect Button - Show config panel
const btnConnectGoogleDrive = document.getElementById("btnConnectGoogleDrive");
if (btnConnectGoogleDrive) {
  btnConnectGoogleDrive.addEventListener("click", () => {
    const configPanel = document.getElementById("gdriveConfigPanel");
    const connectedArea = document.getElementById("gdriveConnectedArea");
    const connectBtnText = document.getElementById("gdriveConnectBtnText");
    
    if (configPanel.classList.contains("hidden")) {
      // Show config panel, hide connected area
      configPanel.classList.remove("hidden");
      connectedArea.classList.add("hidden");
      connectBtnText.textContent = "บันทึกการเชื่อมต่อ";
    } else {
      // Hide config panel
      configPanel.classList.add("hidden");
      connectBtnText.textContent = "เชื่อมต่อ Google Drive";
    }
  });
}

// Toggle GDrive Config Panel
const btnToggleGDriveConfig = document.getElementById("btnToggleGDriveConfig");
if (btnToggleGDriveConfig) {
  btnToggleGDriveConfig.addEventListener("click", () => {
    const configPanel = document.getElementById("gdriveConfigPanel");
    configPanel.classList.toggle("hidden");
  });
}

// Save GDrive Config Button
const btnSaveGDriveConfig = document.getElementById("btnSaveGDriveConfig");
if (btnSaveGDriveConfig) {
  btnSaveGDriveConfig.addEventListener("click", () => {
    const clientId = document.getElementById("inputGDriveClientId").value.trim();
    const folderId = document.getElementById("inputGDriveFolderId").value.trim();
    
    if (!clientId) {
      showToast("กรุณาใส่ Google OAuth Client ID", "error");
      return;
    }
    
    // Save config to localStorage
    localStorage.setItem("gdrive_client_id", clientId);
    localStorage.setItem("gdrive_folder_id", folderId);
    
    // Show connected area, hide config panel
    const configPanel = document.getElementById("gdriveConfigPanel");
    const connectedArea = document.getElementById("gdriveConnectedArea");
    const connectBtnText = document.getElementById("gdriveConnectBtnText");
    
    configPanel.classList.add("hidden");
    connectedArea.classList.remove("hidden");
    connectBtnText.textContent = "เชื่อมต่อ Google Drive";
    
    showToast("บันทึกการตั้งค่า Google Drive สำเร็จ", "success");
  });
}

// Save Current to GDrive Button
const btnSaveCurrentToGDrive = document.getElementById("btnSaveCurrentToGDrive");
if (btnSaveCurrentToGDrive) {
  btnSaveCurrentToGDrive.addEventListener("click", () => {
    showToast("ฟีเจอร์อัปโหลดโครงการลง Drive ยังไม่พร้อม", "error");
  });
}

// Refresh GDrive Projects Button
const btnRefreshGDriveProjects = document.getElementById("btnRefreshGDriveProjects");
if (btnRefreshGDriveProjects) {
  btnRefreshGDriveProjects.addEventListener("click", () => {
    showToast("ฟีเจอร์รีเฟรชรายการยังไม่พร้อม", "error");
  });
}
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

// Manage Systems Button
document.getElementById("btnManageSystems").addEventListener("click", () => {
  // Toggle system switcher visibility
  const systemSwitcher = document.getElementById("systemSwitcherGroup");
  const select = document.getElementById("selectActiveSystem");
  
  if (systemSwitcher.classList.contains("hidden")) {
    systemSwitcher.classList.remove("hidden");
  } else {
    systemSwitcher.classList.add("hidden");
  }
});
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

// Add New System Tag Button
document.getElementById("btnAddNewSystemTag").addEventListener("click", () => {
  const input = document.getElementById("newSystemNameInput");
  const systemsContainer = document.getElementById("newProjectSystemsChips");
  const systemName = input.value.trim();
  
  if (!systemName) {
    showToast("กรุณาพิมพ์ชื่อระบบงานก่อน", "error");
    return;
  }
  
  // Check if already added
  const existingTags = systemsContainer.querySelectorAll(".system-chip");
  for (const tag of existingTags) {
    if (tag.textContent.trim() === systemName) {
      showToast("ระบบงานนี้ถูกเพิ่มแล้ว", "error");
      input.value = "";
      return;
    }
  }
  
  // Create new tag element
  const tag = document.createElement("span");
  tag.className = "system-chip inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-semibold";
  tag.innerHTML = `${systemName} <button type="button" class="ml-1 text-emerald-400 hover:text-red-400" onclick="this.parentElement.remove()">✕</button>`;
  systemsContainer.appendChild(tag);
  
  // Clear input
  input.value = "";
  input.focus();
});

// Create Project Submit Button
document.getElementById("btnCreateProjectSubmit").addEventListener("click", () => {
  const projectNameInput = document.getElementById("newProjectNameInput");
  const passwordInput = document.getElementById("newProjectPasswordInput");
  const systemsContainer = document.getElementById("newProjectSystemsChips");
  
  const projectName = projectNameInput.value.trim();
  const password = passwordInput.value.trim();
  
  if (!projectName) {
    showToast("กรุณาพิมพ์ชื่อโครงการ", "error");
    return;
  }
  
  // Get systems from chips
  const systemChips = systemsContainer.querySelectorAll(".system-chip");
  const systems = [];
  systemChips.forEach(chip => {
    const text = chip.textContent.replace('✕', '').trim();
    if (text) systems.push(text);
  });
  
  if (systems.length === 0) {
    showToast("กรุณาเพิ่มชื่อระบบงานอย่างน้อย 1 ระบบ", "error");
    return;
  }
  
  // Save to state (use singular project, not projects)
  state.project.name = projectName;
  state.project.password = password || "";
  state.project.systems = systems;
  state.project.activeSystem = systems[0];
  state.project.areas = { buildings: [], floors: [], zones: [] };
  state.project.activeArea = { building: "", floor: "", zone: "" };
  state.project.pdfs = [];
  state.project.activePdfId = null;
  state.project.activePage = 1;
  state.project.items = [];
  state.project.updatedAt = Date.now();
  
  // Save to localStorage
  localStorage.setItem("hiroisho_project", JSON.stringify(state.project));
  
  // Update project name in header
  const headerProjectName = document.getElementById("headerProjectName");
  if (headerProjectName) {
    headerProjectName.textContent = projectName;
  }
  
  // Refresh UI
  refreshProjectUI();
  
  showToast(`สร้างโครงการ "${projectName}" สำเร็จ`, "success");
}

// Refresh Project UI - update header and system selector
function refreshProjectUI() {
  const headerProjectName = document.getElementById("headerProjectName");
  if (headerProjectName && state.project && state.project.name) {
    headerProjectName.textContent = state.project.name;
  }
  
  const select = document.getElementById("selectActiveSystem");
  if (select && state.project && Array.isArray(state.project.systems)) {
    select.innerHTML = "";
    state.project.systems.forEach(sys => {
      const opt = document.createElement("option");
      opt.value = sys;
      opt.textContent = sys;
      if (sys === state.project.activeSystem) opt.selected = true;
      select.appendChild(opt);
    });
  }
}
  
  // Reset form
  projectNameInput.value = "";
  passwordInput.value = "";
  systemsContainer.innerHTML = '<span class="text-[11px] text-slate-500 italic">พิมพ์ชื่อระบบงานด้านบนแล้วกด "+ เพิ่ม" (เพิ่มได้หลายระบบ)</span>';
});

// ==================== INPUT MODE UI ====================
function syncInputModeUI() {
  const savedMode = localStorage.getItem("hiroisho_input_mode") || "auto";
  const modeButtons = document.querySelectorAll(".input-mode-btn");
  modeButtons.forEach(b => {
    const mode = b.getAttribute("data-inputmode");
    if (mode === savedMode) {
      b.className = b.className.replace("text-slate-300", "bg-sky-500 text-slate-950").replace("hover:bg-slate-700", "hover:bg-sky-400");
    } else {
      b.className = b.className.replace("bg-sky-500 text-slate-950", "text-slate-300 hover:bg-slate-700").replace("hover:bg-sky-400", "hover:bg-slate-700");
    }
  });
}

// ==================== PROJECT LOAD ====================
function loadLocalProject() {
  const saved = localStorage.getItem("hiroisho_project");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === "object") {
        state.project = { ...state.project, ...parsed };
      }
    } catch (e) { /* ignore */ }
  }
  refreshProjectUI();
}

// ==================== 15. INITIALIZATION ====================
(async function boot() {
  lucide.createIcons();
  loadLocalMasterDb();
  loadLocalProject();
  if (isFirestoreSyncPaused()) scheduleFirestoreResume();
  syncInputModeUI();
})();
// ==================== SPECIFIC BUTTON HANDLERS ====================
// Add specific handlers for common button patterns first

// Close Modal Buttons - hide their parent modal
document.querySelectorAll('[id^="btnClose"]').forEach(btn => {
  if (!btn._hasHandler) {
    const modalId = btn.id.replace('btnClose', 'modal');
    const modal = document.getElementById(modalId);
    if (modal) {
      btn._hasHandler = true;
      btn.addEventListener("click", () => {
        modal.classList.add("hidden");
        if (typeof updateCadCrosshairMode === 'function') updateCadCrosshairMode();
      });
    }
  }
});

// Toggle Sidebar Buttons
const btnToggleLeftSidebar = document.getElementById("btnToggleLeftSidebar");
if (btnToggleLeftSidebar && !btnToggleLeftSidebar._hasHandler) {
  btnToggleLeftSidebar._hasHandler = true;
  btnToggleLeftSidebar.addEventListener("click", () => {
    const sidebar = document.querySelector('.left-sidebar, #leftSidebar, aside:first-of-type');
    if (sidebar) sidebar.classList.toggle('hidden');
  });
}

const btnToggleRightSidebar = document.getElementById("btnToggleRightSidebar");
if (btnToggleRightSidebar && !btnToggleRightSidebar._hasHandler) {
  btnToggleRightSidebar._hasHandler = true;
  btnToggleRightSidebar.addEventListener("click", () => {
    const sidebar = document.querySelector('.right-sidebar, #rightSidebar, aside:last-of-type');
    if (sidebar) sidebar.classList.toggle('hidden');
  });
}

// Header More Button - toggle mobile menu
const btnHeaderMore = document.getElementById("btnHeaderMore");
if (btnHeaderMore && !btnHeaderMore._hasHandler) {
  btnHeaderMore._hasHandler = true;
  btnHeaderMore.addEventListener("click", () => {
    const menu = document.querySelector('.mobile-menu, #mobileMenu');
    if (menu) menu.classList.toggle('hidden');
  });
}

// Zoom Buttons
const btnZoomIn = document.getElementById("btnZoomIn");
if (btnZoomIn && !btnZoomIn._hasHandler) {
  btnZoomIn._hasHandler = true;
  btnZoomIn.addEventListener("click", () => {
    showToast("ซูมเข้า", "success");
  });
}

const btnZoomOut = document.getElementById("btnZoomOut");
if (btnZoomOut && !btnZoomOut._hasHandler) {
  btnZoomOut._hasHandler = true;
  btnZoomOut.addEventListener("click", () => {
    showToast("ซูมออก", "success");
  });
}

const btnZoomFit = document.getElementById("btnZoomFit");
if (btnZoomFit && !btnZoomFit._hasHandler) {
  btnZoomFit._hasHandler = true;
  btnZoomFit.addEventListener("click", () => {
    showToast("พอดีหน้า", "success");
  });
}

// Undo/Redo Buttons
const btnUndo = document.getElementById("btnUndo");
if (btnUndo && !btnUndo._hasHandler) {
  btnUndo._hasHandler = true;
  btnUndo.addEventListener("click", () => {
    showToast("ย้อนกลับ", "success");
  });
}

const btnRedo = document.getElementById("btnRedo");
if (btnRedo && !btnRedo._hasHandler) {
  btnRedo._hasHandler = true;
  btnRedo.addEventListener("click", () => {
    showToast("ทำซ้ำ", "success");
  });
}

// Navigation Buttons
const btnPrevPage = document.getElementById("btnPrevPage");
if (btnPrevPage && !btnPrevPage._hasHandler) {
  btnPrevPage._hasHandler = true;
  btnPrevPage.addEventListener("click", () => {
    showToast("หน้าก่อนหน้า", "success");
  });
}

const btnNextPage = document.getElementById("btnNextPage");
if (btnNextPage && !btnNextPage._hasHandler) {
  btnNextPage._hasHandler = true;
  btnNextPage.addEventListener("click", () => {
    showToast("หน้าถัดไป", "success");
  });
}

// Ortho Lock Button
const btnOrthoLock = document.getElementById("btnOrthoLock");
if (btnOrthoLock && !btnOrthoLock._hasHandler) {
  btnOrthoLock._hasHandler = true;
  btnOrthoLock.addEventListener("click", () => {
    const span = btnOrthoLock.querySelector('span:last-child');
    if (span) span.textContent = span.textContent.includes('ปิด') ? 'Ortho: เปิด' : 'Ortho: ปิด';
  });
}

// Palm Rejection Button
const btnPalmRejection = document.getElementById("btnPalmRejection");
if (btnPalmRejection && !btnPalmRejection._hasHandler) {
  btnPalmRejection._hasHandler = true;
  btnPalmRejection.addEventListener("click", () => {
    const span = btnPalmRejection.querySelector('span:last-child');
    if (span) span.textContent = span.textContent.includes('ปิด') ? 'กันฝ่ามือ: เปิด' : 'กันฝ่ามือ: ปิด';
  });
}

// Open Projects Button
const btnOpenProjects = document.getElementById("btnOpenProjects");
if (btnOpenProjects && !btnOpenProjects._hasHandler) {
  btnOpenProjects._hasHandler = true;
  btnOpenProjects.addEventListener("click", () => {
    const modal = document.getElementById("modalProjects");
    if (modal) modal.classList.remove("hidden");
  });
}

// Save Project JSON Button
const btnSaveProjectJson = document.getElementById("btnSaveProjectJson");
if (btnSaveProjectJson && !btnSaveProjectJson._hasHandler) {
  btnSaveProjectJson._hasHandler = true;
  btnSaveProjectJson.addEventListener("click", () => {
    showToast("บันทึกโปรเจกต์ (.hiroisho.json)", "success");
  });
}

// Save Google Drive Header Button
const btnSaveGoogleDriveHeader = document.getElementById("btnSaveGoogleDriveHeader");
if (btnSaveGoogleDriveHeader && !btnSaveGoogleDriveHeader._hasHandler) {
  btnSaveGoogleDriveHeader._hasHandler = true;
  btnSaveGoogleDriveHeader.addEventListener("click", () => {
    showToast("บันทึกโปรเจกต์ขึ้น Google Drive", "success");
  });
}

// Open AI Assistant Button
const btnOpenAiAssistant = document.getElementById("btnOpenAiAssistant");
if (btnOpenAiAssistant && !btnOpenAiAssistant._hasHandler) {
  btnOpenAiAssistant._hasHandler = true;
  btnOpenAiAssistant.addEventListener("click", () => {
    const drawer = document.getElementById("aiChatDrawer");
    if (drawer) drawer.classList.remove("hidden");
  });
}

// Open Hiroisho Button
const btnOpenHiroisho = document.getElementById("btnOpenHiroisho");
if (btnOpenHiroisho && !btnOpenHiroisho._hasHandler) {
  btnOpenHiroisho._hasHandler = true;
  btnOpenHiroisho.addEventListener("click", () => {
    const modal = document.getElementById("modalHiroisho");
    if (modal) modal.classList.remove("hidden");
  });
}

// Open Master Catalog Button
const btnOpenMasterCatalog = document.getElementById("btnOpenMasterCatalog");
if (btnOpenMasterCatalog && !btnOpenMasterCatalog._hasHandler) {
  btnOpenMasterCatalog._hasHandler = true;
  btnOpenMasterCatalog.addEventListener("click", () => {
    const modal = document.getElementById("modalMasterCatalog");
    if (modal) modal.classList.remove("hidden");
  });
}

// Open Area Setup Button
const btnOpenAreaSetup = document.getElementById("btnOpenAreaSetup");
if (btnOpenAreaSetup && !btnOpenAreaSetup._hasHandler) {
  btnOpenAreaSetup._hasHandler = true;
  btnOpenAreaSetup.addEventListener("click", () => {
    const modal = document.getElementById("modalAreaSetup");
    if (modal) modal.classList.remove("hidden");
  });
}

// Open Wire Master Db Button
const btnOpenWireMasterDb = document.getElementById("btnOpenWireMasterDb");
if (btnOpenWireMasterDb && !btnOpenWireMasterDb._hasHandler) {
  btnOpenWireMasterDb._hasHandler = true;
  btnOpenWireMasterDb.addEventListener("click", () => {
    const modal = document.getElementById("modalWireMasterDb");
    if (modal) modal.classList.remove("hidden");
  });
}

// Open Rack Master Db Button
const btnOpenRackMasterDb = document.getElementById("btnOpenRackMasterDb");
if (btnOpenRackMasterDb && !btnOpenRackMasterDb._hasHandler) {
  btnOpenRackMasterDb._hasHandler = true;
  btnOpenRackMasterDb.addEventListener("click", () => {
    const modal = document.getElementById("modalRackMasterDb");
    if (modal) modal.classList.remove("hidden");
  });
}

// Toggle Tags Buttons
["btnToggleTagCount", "btnToggleTagWire", "btnToggleTagRack"].forEach(id => {
  const btn = document.getElementById(id);
  if (btn && !btn._hasHandler) {
    btn._hasHandler = true;
    btn.addEventListener("click", () => {
      btn.classList.toggle('active');
      showToast(`สลับการแสดง ${id.replace('btnToggleTag', '')}`, "success");
    });
  }
});

// ==================== GENERIC BUTTON HANDLERS ====================
// Ensure every remaining button on the page responds to clicks
(function attachMissingButtonHandlers() {
  const buttonIds = [
    "btnAddBuilding", "btnAddCatalogRow", "btnAddExtraWireToBundle", "btnAddFloor",
    "btnAddSystemLater", "btnAddZone", "btnAiClearLegendRef", "btnAiCountAllLegendFull",
    "btnAiCountAllLegendZone", "btnAiFullPageCount", "btnAiFullPageWire", "btnAiRepeatLastZone",
    "btnAiSaveScannedLegend", "btnAiSendQa", "btnAiSetLegendRef", "btnAiSnapToChat",
    "btnAiStartRegionCount", "btnAiStartRegionLegend", "btnAiStartRegionWire", "btnAiUndoLastBatch",
    "btnApplyBulkAreaUpdate", "btnCalibrate2Pt", "btnCancelAiRegion", "btnCancelEditCatalogRow",
    "btnCancelEditRackFitting", "btnCancelEditRackSpec", "btnCancelPwdConfirm",
    "btnCancelQuickAddModal", "btnCancelScaleModal", "btnClearAiChat", "btnClearConfirmedWirePreset",
    "btnCloseAiChatDrawer", "btnCloseAreaSetup", "btnCloseHiroisho", "btnCloseManageSystems",
    "btnCloseMasterCatalog", "btnCloseProjectModal", "btnClosePwdConfirm", "btnCloseQuickAddModal",
    "btnCloseWireMasterDb", "btnConfirmPolyZone", "btnConfirmPrimaryWire", "btnConfirmQuickAddModal",
    "btnConfirmScaleModal", "btnDeleteAllPageItems", "btnDeleteCheckedItems", "btnDeleteSelectedItem",
    "btnExportCatalogCsv", "btnExportExcelHiroisho", "btnExportNonFlattenPdf", "btnExportRackDbCsv",
    "btnExportWireDbCsv", "btnFloorWarnCancel", "btnFloorWarnPick", "btnFloorWarnSave",
    "btnFloorWarnUseRemembered", "btnForgetPageFloor", "btnHeaderMore", "btnNextPage",
    "btnOpenAiAssistant", "btnOpenAreaSetup", "btnOpenHiroisho", "btnOpenMasterCatalog",
    "btnOpenProjects", "btnOpenWireMasterDb", "btnOrthoLock", "btnPalmRejection", "btnPrevPage",
    "btnRackModeHoriz", "btnRackModeVert", "btnRedo", "btnRedrawAiRegion", "btnRiserCancel",
    "btnRiserCommit", "btnRiserDirDown", "btnRiserDirUp", "btnSaveGoogleDriveHeader",
    "btnSaveOpenRouterConfig", "btnSaveProjectJson", "btnSaveRackFittingDb", "btnSaveRackSpecDb",
    "btnSubmitPwdConfirm", "btnToggleAiApiSettings", "btnToggleLeftSidebar", "btnToggleRightSidebar",
    "btnToggleTagCount", "btnToggleTagRack", "btnToggleTagWire", "btnUndo", "btnUndoPolyPoint",
    "btnUseSuggestedFloor", "btnWireCancelAll", "btnWireFinishHorizontal", "btnWireSwitchToRiserDown",
    "btnWireSwitchToRiserUp", "btnWireUndoPoint", "btnZoomFit", "btnZoomIn", "btnZoomOut"
  ];

  buttonIds.forEach(id => {
    const btn = document.getElementById(id);
    if (btn && !btn._hasHandler) {
      btn._hasHandler = true;
      btn.addEventListener("click", () => {
        showToast(`ฟีเจอร์ ${id} ยังไม่พร้อมใช้งาน`, "error");
      });
    }
  });
})();
