import { initializeApp, getApps, deleteApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
    import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
    import {
      initializeFirestore, getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField,
      collection, onSnapshot, setLogLevel
    } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

    setLogLevel("error");
    pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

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
      favoriteColors: JSON.parse(localStorage.getItem("hiroisho_fav_colors") || '["#ef4444","#0ea5e9","#10b981","#f59e0b","#a855f7","#ec4899"]'),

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
      aiRegionMode: null,
      aiRegionStartNorm: null,
      aiRegionCurrentNorm: null,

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
        rackSpecs: ["CR-200", "CR-300", "CR-400", "CR-500"],
        rackFittings: ["水平ｴﾙﾎﾞ", "立上ｴﾙﾎﾞ", "立下ｴﾙﾎﾞ", "ﾁｰｽﾞ", "ｸﾛｽ", "ｴﾝﾄﾞｷｬｯﾌﾟ"]
      }
    };

    let fbApp = null, fbAuth = null, fbDb = null;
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
        } catch (e) { /* ignore */ }
      }
      refreshMasterDbUI();
    }

    async function saveAndSyncMasterDb() {
      localStorage.setItem("hiroisho_master_db", JSON.stringify(state.masterDb));
      refreshMasterDbUI();
      if (fbDb) {
        try {
          const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "global_master_db", "shared");
          await setDoc(ref, sanitizeFirestorePayload({
            catalog: state.masterDb.catalog,
            wireTypes: state.masterDb.wireTypes,
            wireSizes: state.masterDb.wireSizes,
            conduitTypes: state.masterDb.conduitTypes,
            rackSpecs: state.masterDb.rackSpecs,
            rackFittings: state.masterDb.rackFittings,
            updatedAt: Date.now()
          }), { merge: true });
        } catch (e) {
          console.warn("Cloud master DB sync skipped:", e);
        }
      }
    }

    let unsubscribeGlobalMasterDb = null;

    async function flushPendingRoomJoin() {
      if (state.pendingRoomJoinCode && !state.roomId) {
        const codeToJoin = state.pendingRoomJoinCode;
        state.pendingRoomJoinCode = null;
        await joinRoomByCode(codeToJoin, state.userName);
      }
    }

    function subscribeGlobalMasterDb() {
      if (!fbDb) return;
      if (typeof unsubscribeGlobalMasterDb === "function") {
        unsubscribeGlobalMasterDb();
        unsubscribeGlobalMasterDb = null;
      }
      const ref = doc(fbDb, "artifacts", APP_ID, "public", "data", "global_master_db", "shared");
      unsubscribeGlobalMasterDb = onSnapshot(ref, (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        let changed = false;

        if (Array.isArray(data.catalog)) {
          const existingKeys = new Set(state.masterDb.catalog.map(c => `${c.category}|${c.name}|${c.spec1}|${c.spec2}|${c.spec3}`));
          for (const row of data.catalog) {
            const key = `${row.category}|${row.name}|${row.spec1}|${row.spec2}|${row.spec3}`;
            if (!existingKeys.has(key)) {
              state.masterDb.catalog.push(row);
              existingKeys.add(key);
              changed = true;
            }
          }
        }
        ["wireTypes", "wireSizes", "conduitTypes", "rackSpecs", "rackFittings"].forEach(field => {
          if (Array.isArray(data[field])) {
            const set = new Set(state.masterDb[field]);
            for (const v of data[field]) {
              if (!set.has(v)) {
                state.masterDb[field].push(v);
                set.add(v);
                changed = true;
              }
            }
          }
        });
        if (changed) {
          localStorage.setItem("hiroisho_master_db", JSON.stringify(state.masterDb));
          refreshMasterDbUI();
        }
      }, (err) => {
        console.warn("Global master DB offline/retry:", err?.code || err);
      });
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
        const isRackField = fieldName === "rackSpecs" || fieldName === "rackFittings";
        list.innerHTML = arr.map(v => `
          <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border border-slate-800">
            <span class="truncate">${escapeHtml(v)}</span>
            <div class="flex items-center gap-1 shrink-0 ml-1">
              ${isRackField ? `<button data-editrackdb="${fieldName}" data-val="${escapeHtml(v)}" class="text-amber-400 hover:text-amber-300" title="แก้ไขรายการนี้">✏️</button>` : ""}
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
      const serializableProject = {
        ...state.project,
        pdfs: state.project.pdfs.map(p => ({
          id: p.id,
          name: p.name,
          revision: p.revision || 1,
          base64: p.base64,
          numPages: p.numPages,
          scales: p.scales || { 1: 100 }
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
      resetRoutingState();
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
        items: Array.isArray(projData.items) ? projData.items : [],
        updatedAt: Date.now()
      };

      for (const p of (projData.pdfs || [])) {
        let pdfDocObj = null;
        if (p.base64) {
          try {
            pdfDocObj = await pdfjsLib.getDocument({ data: base64ToUint8Array(p.base64) }).promise;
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

    async function handlePdfUpload(fileList) {
      if (!fileList || fileList.length === 0) return;
      const newlyAddedPdfs = [];
      for (const file of fileList) {
        if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) continue;
        const buf = await file.arrayBuffer();
        const base64 = arrayBufferToBase64(buf);
        const pdfDocObj = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
        const newPdf = {
          id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          revision: 1,
          base64,
          numPages: pdfDocObj.numPages,
          scales: { 1: 100 },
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
        document.getElementById("pageIndicatorText").textContent = "0/0";
        updateCadCrosshairMode();
        return;
      }

      emptyPrompt.classList.add("hidden");
      transformLayer.classList.remove("hidden");

      const pageNum = Math.min(Math.max(1, state.project.activePage), pdf.numPages);
      state.project.activePage = pageNum;
      document.getElementById("pageIndicatorText").textContent = `${pageNum}/${pdf.numPages}`;

      const pageScale = getCurrentPageScale();
      syncScaleDropdownUI(pageScale);

      const page = await pdf.pdfDocObj.getPage(pageNum);
      if (renderSeq !== pdfRenderSeq) return;

      const renderScale = 2.0;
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

    function isConduitlessWiringMethod(wm) {
      return wm === "ｺ" || wm === "ﾗ" || wm === "ｻ" || wm === "ﾄﾞ";
    }

    function getCadLinePattern(wiringMethod, conduitMethod, scaleDenom = 100, invZoom = 1) {
      const wm = wiringMethod || "ｺ";
      const cm = conduitMethod || "ｲ";
      const combo = `${wm}､${cm}`;
      const k = Math.max(0.45, (100 / (scaleDenom || 100)) * Math.min(1.2, invZoom));

      if (wm === "ｺ" || wm === "ﾗ") {
        return { name: "dashdot", dash: [12 * k, 4 * k, 2 * k, 4 * k] };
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
          ctx.beginPath();
          ctx.arc(cx, cy, countRadius, 0, Math.PI * 2);
          ctx.fillStyle = translucentColor;
          ctx.fill();
          ctx.lineWidth = isSelected ? wireWidth * 1.4 : wireWidth * 0.75;
          ctx.strokeStyle = isSelected ? "#facc15" : translucentColor;
          ctx.stroke();
          ctx.restore();

          if ((item.qty || 1) >= 2) {
            const tx = (item.tagX ?? (item.x + 0.008)) * W;
            const ty = (item.tagY ?? (item.y - 0.006)) * H;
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
          ctx.restore();

          if ((item.verticalLength || 0) > 0) {
            const vDir = item.verticalDir || "↑";
            const endPxX = endPt.x * W;
            const endPxY = endPt.y * H;
            const stemPxLen = Math.min(48, Math.max(16, Number(item.verticalLength) * 6.5 * metrics.scaleFactor));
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

          const midPt = item.points[Math.floor(item.points.length / 2)];
          const hVal = Number(item.horizontalLength || 0);
          const vVal = Number(item.verticalLength || 0);
          let tagStr = "";
          if (isRack) {
            const rCnt = Math.max(1, Number(item.rackCount || 1));
            const rMult = rCnt > 1 ? `x${rCnt}` : "";
            const fitNote = (item.fittingName && (item.fittingQty || 0) > 0) ? ` [${item.fittingName}x${item.fittingQty}]` : "";
            if (hVal > 0 && vVal > 0) {
              tagStr = `水平${hVal.toFixed(2)}m ${item.rackSpec}${rMult} ${item.verticalDir || "↑"}垂直${vVal.toFixed(2)}m${fitNote}`;
            } else if (vVal > 0) {
              tagStr = `${item.verticalDir || "↑"}垂直${vVal.toFixed(2)}m ${item.rackSpec}${rMult}${fitNote}`;
            } else {
              tagStr = `水平${hVal.toFixed(2)}m ${item.rackSpec}${rMult}${fitNote}`;
            }
          } else {
            const methodTag = formatWireMethodTag(item.wiringMethod, item.conduitMethod);
            const circuitPrefix = item.wireSideType === "1次側"
              ? `[1次側${item.circuitName ? `:${item.circuitName}` : ""}] `
              : (item.circuitName ? `[${item.circuitName}] ` : "");
            const wireSpecShort = formatWireBundleLabel(item);
            if (hVal > 0 && vVal > 0) {
              tagStr = `${circuitPrefix}${hVal.toFixed(2)}m ${wireSpecShort} ${methodTag} ${item.verticalDir || "↑"}${vVal.toFixed(2)}m`;
            } else if (vVal > 0) {
              tagStr = `${circuitPrefix}${item.verticalDir || "↑"}${vVal.toFixed(2)}m ${wireSpecShort} ${methodTag}`;
            } else {
              tagStr = `${circuitPrefix}${hVal.toFixed(2)}m ${wireSpecShort} ${methodTag}`;
            }
          }
          const tx = (item.tagX ?? (midPt.x + 0.007)) * W;
          const ty = (item.tagY ?? (midPt.y - 0.008)) * H;
          drawCleanTagText(ctx, tagStr, tx, ty, routeColor, isSelected, tagFontPx, invZoom, item.id);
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
        document.getElementById("liveWireLengthBadge").textContent = `${isRackTool ? "水平CR" : "ราบ"} ${liveM.toFixed(2)}m`;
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

        const hPrefix = state.lockedHorizontalMeters > 0 ? `${isRackTool ? "水平" : "ราบ"} ${state.lockedHorizontalMeters.toFixed(2)}m + ` : "";
        drawCleanTagText(ctx, `${state.riserDir}${isRackTool ? "垂直" : ""}${state.riserMeters.toFixed(2)}m`, ax + 8 * invZoom, targetY, previewColor, true, tagFontPx, invZoom);
        ctx.restore();
        document.getElementById("liveWireLengthBadge").textContent = `${hPrefix}${isRackTool ? "垂直CR" : "ดิ่ง"} ${state.riserDir}${state.riserMeters.toFixed(2)}m`;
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

      if (state.aiRegionMode && state.aiRegionStartNorm && state.aiRegionCurrentNorm) {
        const rx = Math.min(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x) * W;
        const ry = Math.min(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y) * H;
        const rw = Math.abs(state.aiRegionCurrentNorm.x - state.aiRegionStartNorm.x) * W;
        const rh = Math.abs(state.aiRegionCurrentNorm.y - state.aiRegionStartNorm.y) * H;
        ctx.save();
        ctx.fillStyle = "rgba(168, 85, 247, 0.16)";
        ctx.fillRect(rx, ry, rw, rh);
        ctx.setLineDash([6 * invZoom, 4 * invZoom]);
        ctx.lineWidth = 2 * invZoom;
        ctx.strokeStyle = "#c084fc";
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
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

      const item = state.selectedItemId
        ? state.project.items.find(i => i.id === state.selectedItemId)
        : null;

      if (!item) {
        inspector.classList.add("hidden");
        return;
      }

      inspector.classList.remove("hidden");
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
          <div class="text-[10px] text-slate-300 font-gothic">水平: ${Number(item.horizontalLength || 0).toFixed(2)}m • 垂直: ${Number(item.verticalLength || 0).toFixed(2)}m</div>
        `;
      } else {
        const mTag = formatWireMethodTag(item.wiringMethod, item.conduitMethod);
        const bundleText = formatWireBundleLabel(item);
        const cCnt = Math.max(0, Number(item.conduitCount || 0));
        const cLabel = (cCnt > 0 && item.conduitType) ? ` • ท่อ: ${item.conduitType}${cCnt > 1 ? `x${cCnt}` : ""}` : "";
        summaryHtml = `
          <div class="font-bold text-sky-300 font-gothic">${escapeHtml(bundleText)}${escapeHtml(cLabel)}</div>
          <div class="text-[10px] text-slate-300 font-gothic">วิธีเดิน: ${escapeHtml(mTag)} • ราบ: ${Number(item.horizontalLength || 0).toFixed(2)}m${item.verticalLength ? ` • ดิ่ง: ${item.verticalDir || "↑"}${Number(item.verticalLength).toFixed(2)}m` : ""}</div>
        `;
      }
      detailsEl.innerHTML = summaryHtml;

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

      const pageItems = state.project.items.filter(
        it => it.pdfId === pdf.id && it.page === state.project.activePage
      );

      if (checkTagFirst) {
        const scaleToDispX = dispW / (overlay.width || 1);
        const scaleToDispY = dispH / (overlay.height || 1);
        const touchSlopPx = 10;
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
            const basePt = it.kind === "count"
              ? { x: it.x + 0.009, y: it.y - 0.007 }
              : it.points[Math.floor(it.points.length / 2)];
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
        : Math.max(4.5, renderedRadiusScreenPx + 1.5);
      const WIRE_HIT_PX = 7;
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
      // ในโหมดปากกา (Apple Pencil / Huawei M-Pencil / S Pen) ไม่แสดงเส้นเล็ง Crosshair และไม่ซ่อนเคอร์เซอร์เมาส์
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

    [wireFloatingBarEl, zoomHudBarEl, document.getElementById('btnCancelAiRegion')].forEach(el => {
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

    function commitWireItem({ points, horizontalLength = 0, verticalLength = 0, verticalDir = "↑" }) {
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

      state.project.items.push(newItem);
      state.selectedItemId = newItem.id;
      updateSelectedItemInspector();
      renderOverlay();
      renderPageItemsSidebar();
      triggerAutoSave(newItem);
      showToast(isRack ? "บันทึกรายการ ｹｰﾌﾞﾙﾗｯｸ (CR) เรียบร้อย" : "บันทึกรายการเดินสาย/ท่อเรียบร้อย (พร้อมลากเส้นถัดไปได้ทันที)", "success");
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

      if (e.button === 1 || (e.button === 0 && e.shiftKey && state.routingPhase === "idle")) {
        lastPanCenter = { x: e.clientX, y: e.clientY };
        return;
      }

      const pdf = getActivePdf();
      if (!pdf) return;
      const norm = getNormalizedCoords(e.clientX, e.clientY);

      if (state.aiRegionMode) {
        state.aiRegionStartNorm = norm;
        state.aiRegionCurrentNorm = norm;
        renderOverlay();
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

      if (state.tool === "select") {
        const hit = findItemHit(norm, true);
        if (hit) {
          state.selectedItemId = hit.item.id;
          updateSelectedItemInspector();
          renderOverlay();
          renderPageItemsSidebar();

          if (hit.hitType === "tag") {
            if (!canModifyItem(hit.item)) {
              showToast("คุณไม่มีสิทธิ์ย้ายป้าย Tag ของสมาชิกอื่น", "warn");
              return;
            }
            const basePt = hit.item.kind === "count"
              ? { x: hit.item.x + 0.009, y: hit.item.y - 0.007 }
              : hit.item.points[Math.floor(hit.item.points.length / 2)];
            state.draggingTagItemId = hit.item.id;
            state.dragTagOffset = {
              x: norm.x - (hit.item.tagX ?? basePt.x),
              y: norm.y - (hit.item.tagY ?? basePt.y)
            };
          } else if (hit.hitType === "marker" && hit.item.kind === "count") {
            if (!canModifyItem(hit.item)) {
              showToast("คุณไม่มีสิทธิ์ย้ายจุดนับของสมาชิกอื่น", "warn");
              return;
            }
            state.draggingCountItemId = hit.item.id;
            state.dragTagOffset = {
              x: norm.x - hit.item.x,
              y: norm.y - hit.item.y
            };
            workspaceEl.style.cursor = "grabbing";
          } else {
            lastPanCenter = { x: e.clientX, y: e.clientY };
          }
        } else {
          state.selectedItemId = null;
          updateSelectedItemInspector();
          renderOverlay();
          lastPanCenter = { x: e.clientX, y: e.clientY };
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

        if (hit && hit.item.kind === "count" && hit.item.equipment?.id === eq.id) {
          if (!canModifyItem(hit.item)) {
            showToast("ไม่สามารถเพิ่มจำนวนบนจุดนับของสมาชิกอื่นได้ (คลิกข้างๆ เพื่อสร้างจุดใหม่)", "warn");
            return;
          }
          hit.item.qty += perClick;
          renderOverlay();
          renderPageItemsSidebar();
          triggerAutoSave(hit.item);
          return;
        }

        const newItem = {
          id: `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          kind: "count",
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
            ? `<span>🪜</span> เดินราง CR (水平 แนวราบ)`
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

      if (state.aiRegionMode && state.aiRegionStartNorm) {
        state.aiRegionCurrentNorm = norm;
        renderOverlay();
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

      if (state.tool === "select" && state.draggingTagItemId) {
        const it = state.project.items.find(i => i.id === state.draggingTagItemId);
        if (it && canModifyItem(it)) {
          it.tagX = norm.x - state.dragTagOffset.x;
          it.tagY = norm.y - state.dragTagOffset.y;
          renderOverlay();
        }
        return;
      }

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

      if (state.tool === "select" && !lastPanCenter && activePointers.size === 0) {
        const hoverHit = findItemHit(norm, true);
        workspaceEl.style.cursor = (hoverHit?.hitType === "tag" || (hoverHit?.hitType === "marker" && hoverHit.item.kind === "count"))
          ? "grab"
          : (hoverHit ? "pointer" : "default");
      }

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
        if (movedItem) triggerAutoSave(movedItem);
      }

      if (state.draggingCountItemId) {
        const movedCountItem = state.project.items.find(i => i.id === state.draggingCountItemId);
        state.draggingCountItemId = null;
        workspaceEl.style.cursor = "default";
        if (movedCountItem) triggerAutoSave(movedCountItem);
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

      if (state.aiRegionMode && state.aiRegionStartNorm && state.aiRegionCurrentNorm) {
        const box = {
          xMin: Math.min(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
          yMin: Math.min(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y),
          xMax: Math.max(state.aiRegionStartNorm.x, state.aiRegionCurrentNorm.x),
          yMax: Math.max(state.aiRegionStartNorm.y, state.aiRegionCurrentNorm.y)
        };
        const completedMode = state.aiRegionMode;
        exitAiRegionSelectionMode();
        if ((box.xMax - box.xMin) < 0.008 || (box.yMax - box.yMin) < 0.008) {
          showToast("กรอบที่ลากเล็กเกินไป กรุณาลากคลุมพื้นที่ให้กว้างขึ้น", "warn");
          return;
        }
        openAiChatDrawer();
        if (completedMode === "autocount") {
          runAiAutoCount(box);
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
            showToast("บันทึกภาพ Legend อ้างอิงสำเร็จ", "success");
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
        updateCadCrosshairMode();
        return;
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
      state.isDraggingRiser = false;
      state.isDraggingSegment = false;
      state.pointerDownClient = null;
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

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "1") document.querySelector('.tool-btn[data-tool="select"]')?.click();
        else if (e.key === "2") document.querySelector('.tool-btn[data-tool="count"]')?.click();
        else if (e.key === "3") document.querySelector('.tool-btn[data-tool="wire"]')?.click();
        else if (e.key === "4") document.querySelector('.tool-btn[data-tool="riser"]')?.click();
        else if (e.key === "5") document.querySelector('.tool-btn[data-tool="rack"]')?.click();
        else if (e.key === "o" || e.key === "O") document.getElementById("btnOrthoLock")?.click();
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
          title = `🪜 ${it.rackSpec}${rMult} (水平${it.horizontalLength}m${it.verticalLength ? ` / 垂直${it.verticalLength}m` : ""}${fitTxt})`;
        } else {
          const cPrefix = it.wireSideType === "1次側" ? `[1次側${it.circuitName ? `:${it.circuitName}` : ""}] ` : (it.circuitName ? `[${it.circuitName}] ` : "");
          const cCnt = Math.max(0, Number(it.conduitCount || 0));
          const cSuffix = (cCnt > 0 && it.conduitType) ? ` [${it.conduitType}${cCnt > 1 ? `x${cCnt}` : ""}]` : "";
          title = `${cPrefix}${formatWireBundleLabel(it)}${cSuffix} (${it.horizontalLength}m${it.verticalLength ? ` + ${it.verticalDir}${it.verticalLength}m` : ""})`;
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
    function buildHiroishoSummaries(systemFilter = "__ALL__") {
      const filteredItems = state.project.items.filter(it => {
        if (systemFilter !== "__ALL__" && it.system !== systemFilter) return false;
        return true;
      });

      const countMap = new Map();
      const wireMap = new Map();
      const rackMap = new Map();

      for (const it of filteredItems) {
        const areaStr = [it.area?.building, it.area?.floor, it.area?.zone].filter(Boolean).join("/") || "-";

        if (it.kind === "count") {
          const eq = it.equipment || {};
          const key = `${it.system}||${areaStr}||${eq.category || ""}||${eq.name || ""}||${eq.spec1 || ""}||${eq.spec2 || ""}||${eq.spec3 || ""}`;
          if (!countMap.has(key)) {
            countMap.set(key, {
              system: it.system,
              areaStr,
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

          const key = `${it.system}||${sideLabel}||${areaStr}||${wire1TypeLabel}||${wire1SizeLabel}||${wire2TypeLabel}||${wire2SizeLabel}||${conduitLabel}||${methodLabel}`;
          if (!wireMap.has(key)) {
            wireMap.set(key, {
              system: it.system,
              sideLabel,
              areaStr,
              wire1TypeLabel,
              wire1SizeLabel,
              wire2TypeLabel,
              wire2SizeLabel,
              conduitLabel,
              methodLabel,
              horizTotal: 0,
              vertTotal: 0,
              riserPlaces: 0
            });
          }
          const wRec = wireMap.get(key);
          wRec.horizTotal += Number(it.horizontalLength || 0);
          const vLen = Number(it.verticalLength || 0);
          wRec.vertTotal += vLen;
          if (vLen > 0) wRec.riserPlaces += 1;
        } else if (it.kind === "rack") {
          const rSpec = it.rackSpec || "CR-200";
          const rCnt = Math.max(1, Number(it.rackCount || 1));
          const rackSpecLabel = rCnt > 1 ? `${rSpec}x${rCnt}` : rSpec;
          const hLen = Number(it.horizontalLength || 0);
          const vLen = Number(it.verticalLength || 0);
          const fitName = it.fittingName || "";
          const fitQty = fitName ? Math.max(0, Number(it.fittingQty || 0)) : 0;

          const key = `${it.system}||${areaStr}||${rackSpecLabel}`;
          if (!rackMap.has(key)) {
            rackMap.set(key, {
              system: it.system,
              areaStr,
              rackSpecLabel,
              horizTotal: 0,
              vertTotal: 0,
              riserPlaces: 0,
              fittings: new Map()
            });
          }
          const rRec = rackMap.get(key);
          rRec.horizTotal += hLen;
          rRec.vertTotal += vLen;
          if (vLen > 0) rRec.riserPlaces += 1;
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
        countRows: [...countMap.values()],
        wireRows: [...wireMap.values()],
        rackRows
      };
    }

    function openHiroishoModal() {
      const filterSel = document.getElementById("selectHiroishoSystemFilter");
      const prev = filterSel.value;
      filterSel.innerHTML = `<option value="__ALL__">ทุกระบบงานรวมกัน</option>` +
        state.project.systems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
      if ([...filterSel.options].some(o => o.value === prev)) filterSel.value = prev;

      renderHiroishoTables(filterSel.value);
      document.getElementById("modalHiroisho").classList.remove("hidden");
    }

    function renderHiroishoTables(systemFilter) {
      const { countRows, wireRows, rackRows } = buildHiroishoSummaries(systemFilter);

      const cBody = document.getElementById("hiroishoCountTableBody");
      cBody.innerHTML = countRows.length === 0
        ? `<tr><td colspan="7" class="py-4 text-center text-slate-500">ไม่มีข้อมูลนับอุปกรณ์</td></tr>`
        : countRows.map(r => {
            const specs = [r.spec1, r.spec2, r.spec3].filter(Boolean).join(" / ") || "-";
            return `
              <tr class="hover:bg-slate-800/40">
                <td class="py-1.5 px-2.5 text-emerald-300">${escapeHtml(r.system)}</td>
                <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.areaStr)}</td>
                <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.category)}</td>
                <td class="py-1.5 px-2.5 font-bold text-white">${escapeHtml(r.name)}</td>
                <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(specs)}</td>
                <td class="py-1.5 px-2.5 text-slate-400 font-mono">${escapeHtml(r.parts.join(" + "))}</td>
                <td class="py-1.5 px-2.5 text-right font-bold text-amber-400 font-mono">${r.total}</td>
              </tr>
            `;
          }).join("");

      const wBody = document.getElementById("hiroishoWireTableBody");
      wBody.innerHTML = wireRows.length === 0
        ? `<tr><td colspan="12" class="py-4 text-center text-slate-500">ไม่มีข้อมูลเดินสายไฟและท่อ</td></tr>`
        : wireRows.map(w => `
            <tr class="hover:bg-slate-800/40">
              <td class="py-1.5 px-2 text-emerald-300">${escapeHtml(w.system)}</td>
              <td class="py-1.5 px-2 text-amber-300 font-bold">${escapeHtml(w.sideLabel)}</td>
              <td class="py-1.5 px-2 text-slate-300">${escapeHtml(w.areaStr)}</td>
              <td class="py-1.5 px-2 font-bold text-white">${escapeHtml(w.wire1TypeLabel)}</td>
              <td class="py-1.5 px-2 text-sky-300">${escapeHtml(w.wire1SizeLabel)}</td>
              <td class="py-1.5 px-2 font-bold text-sky-200">${escapeHtml(w.wire2TypeLabel)}</td>
              <td class="py-1.5 px-2 text-sky-300">${escapeHtml(w.wire2SizeLabel)}</td>
              <td class="py-1.5 px-2 text-amber-300">${escapeHtml(w.conduitLabel)}</td>
              <td class="py-1.5 px-2 text-slate-300">${escapeHtml(w.methodLabel)}</td>
              <td class="py-1.5 px-2 text-right font-mono font-bold text-emerald-400">${w.horizTotal.toFixed(2)}</td>
              <td class="py-1.5 px-2 text-right font-mono font-bold text-sky-400">${w.vertTotal.toFixed(2)}</td>
              <td class="py-1.5 px-2 text-right font-mono text-slate-300">${w.riserPlaces}</td>
            </tr>
          `).join("");

      const rBody = document.getElementById("hiroishoRackTableBody");
      rBody.innerHTML = rackRows.length === 0
        ? `<tr><td colspan="7" class="py-4 text-center text-slate-500">ไม่มีข้อมูลรางเดินสายไฟ (ｹｰﾌﾞﾙﾗｯｸ / CR)</td></tr>`
        : rackRows.map(r => `
            <tr class="hover:bg-slate-800/40">
              <td class="py-1.5 px-2.5 text-emerald-300">${escapeHtml(r.system)}</td>
              <td class="py-1.5 px-2.5 text-slate-300">${escapeHtml(r.areaStr)}</td>
              <td class="py-1.5 px-2.5 font-bold text-orange-300">${escapeHtml(r.rackSpecLabel)}</td>
              <td class="py-1.5 px-2.5 font-mono font-bold text-emerald-400">${r.horizTotal.toFixed(2)}</td>
              <td class="py-1.5 px-2.5 font-mono font-bold text-sky-400">${r.vertTotal.toFixed(2)}</td>
              <td class="py-1.5 px-2.5 text-right font-mono text-slate-300">${r.riserPlaces}</td>
              <td class="py-1.5 px-2.5 text-amber-300">${escapeHtml(r.fittingsText)}</td>
            </tr>
          `).join("");
    }

    function exportHiroishoExcel() {
      const sysFilter = document.getElementById("selectHiroishoSystemFilter").value;
      const { countRows, wireRows, rackRows } = buildHiroishoSummaries(sysFilter);
      const wb = XLSX.utils.book_new();

      const ws1Data = [
        ["システム", "棟/階/区分け", "工種", "名称", "仕様1", "仕様2", "仕様3", "内訳式", "合計"],
        ...countRows.map(r => [r.system, r.areaStr, r.category, r.name, r.spec1, r.spec2, r.spec3, r.parts.join("+"), r.total])
      ];
      const ws1 = XLSX.utils.aoa_to_sheet(ws1Data);
      XLSX.utils.book_append_sheet(wb, ws1, "個数もの集計");

      const ws2Data = [
        ["システム", "区分/回路", "棟/階/区分け", "電線種別", "サイズ1", "電線種別", "サイズ2", "管種", "配線・配管方法", "実測長(m)", "立上り(m)", "箇所"],
        ...wireRows.map(w => [
          w.system, w.sideLabel, w.areaStr, w.wire1TypeLabel, w.wire1SizeLabel,
          w.wire2TypeLabel, w.wire2SizeLabel, w.conduitLabel, w.methodLabel,
          Number(w.horizTotal.toFixed(2)), Number(w.vertTotal.toFixed(2)), w.riserPlaces
        ])
      ];
      const ws2 = XLSX.utils.aoa_to_sheet(ws2Data);
      XLSX.utils.book_append_sheet(wb, ws2, "ケーブル拾い");

      const ws3Data = [
        ["システム", "棟/階/区分け", "ラック種別・サイズ", "水平長(m)", "垂直長(m)", "立上り箇所", "継手・数量"],
        ...rackRows.map(r => [
          r.system, r.areaStr, r.rackSpecLabel,
          Number(r.horizTotal.toFixed(2)), Number(r.vertTotal.toFixed(2)), r.riserPlaces, r.fittingsText
        ])
      ];
      const ws3 = XLSX.utils.aoa_to_sheet(ws3Data);
      XLSX.utils.book_append_sheet(wb, ws3, "ケーブルラック拾い");

      XLSX.writeFile(wb, `${state.project.name}_拾い書.xlsx`);
      showToast("ส่งออกไฟล์ Excel (.xlsx) เรียบร้อยแล้ว", "success");
    }

    function buildCanvasEquivalentTagText(it) {
      if (it.kind === "count") {
        return (it.qty || 1) >= 2 ? `x${it.qty}` : "";
      }
      const hVal = Number(it.horizontalLength || 0);
      const vVal = Number(it.verticalLength || 0);
      if (it.kind === "rack") {
        const rCnt = Math.max(1, Number(it.rackCount || 1));
        const rMult = rCnt > 1 ? `x${rCnt}` : "";
        const fitNote = (it.fittingName && (it.fittingQty || 0) > 0) ? ` [${it.fittingName}x${it.fittingQty}]` : "";
        if (hVal > 0 && vVal > 0) {
          return `水平${hVal.toFixed(2)}m ${it.rackSpec || ""}${rMult} ${it.verticalDir || "↑"}垂直${vVal.toFixed(2)}m${fitNote}`;
        } else if (vVal > 0) {
          return `${it.verticalDir || "↑"}垂直${vVal.toFixed(2)}m ${it.rackSpec || ""}${rMult}${fitNote}`;
        } else {
          return `水平${hVal.toFixed(2)}m ${it.rackSpec || ""}${rMult}${fitNote}`;
        }
      }
      const methodTag = formatWireMethodTag(it.wiringMethod, it.conduitMethod);
      const circuitPrefix = it.wireSideType === "1次側"
        ? `[1次側${it.circuitName ? `:${it.circuitName}` : ""}] `
        : (it.circuitName ? `[${it.circuitName}] ` : "");
      const wireSpecShort = formatWireBundleLabel(it);
      if (hVal > 0 && vVal > 0) {
        return `${circuitPrefix}${hVal.toFixed(2)}m ${wireSpecShort} ${methodTag} ${it.verticalDir || "↑"}${vVal.toFixed(2)}m`;
      } else if (vVal > 0) {
        return `${circuitPrefix}${it.verticalDir || "↑"}${vVal.toFixed(2)}m ${wireSpecShort} ${methodTag}`;
      } else {
        return `${circuitPrefix}${hVal.toFixed(2)}m ${wireSpecShort} ${methodTag}`;
      }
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
              page.drawCircle({
                x: cx,
                y: cy,
                size: pMetrics.pdfCountRadiusPt,
                color: pdfColor,
                opacity: 0.80,
                borderColor: pdfColor,
                borderWidth: pMetrics.pdfPenPt * 0.75
              });
              if (tagStr) {
                const tx = (it.tagX ?? (it.x + 0.008)) * pw;
                const ty = ph - (it.tagY ?? (it.y - 0.006)) * ph;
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
                const midPt = it.points[Math.floor(it.points.length / 2)];
                const tx = (it.tagX ?? (midPt.x + 0.007)) * pw;
                const ty = ph - (it.tagY ?? (midPt.y - 0.008)) * ph;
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

    // ==================== 12. REALTIME COLLABORATION (FIRESTORE + INSTANT ROOM + PRESENCE) ====================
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

    function startRoomPresenceHeartbeat(roomCode) {
      if (state.roomHeartbeatTimer) clearInterval(state.roomHeartbeatTimer);
      state.roomHeartbeatTimer = setInterval(async () => {
        if (!state.roomId || state.roomId !== roomCode || !fbDb) return;
        const uid = getActiveUserId();
        try {
          await setDoc(getRoomMemberDocRef(roomCode, uid), sanitizeFirestorePayload({
            uid,
            name: state.userName,
            role: state.isHost ? "host" : "member",
            lastSeen: Date.now()
          }), { merge: true });
        } catch (_) {}
      }, 25000);
    }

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

        // แสดงห้องและลิงก์แชร์ทันทีโดยไม่ต้องรออัปโหลด PDF เสร็จก่อน
        state.roomId = roomCode;
        state.isHost = true;
        state.roomMembersData = { [uid]: initialMember };
        state.roomPresenceMembers = { [uid]: initialMember };
        renderCollabRoomUI();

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
            scales: p.scales || { 1: 100 }
          })),
          members: {
            [uid]: initialMember
          },
          updatedAt: Date.now()
        })), 10000, "การบันทึกห้องแชร์");

        await registerMemberPresence(roomCode, "host");
        subscribeToRoom(roomCode);
        startRoomPresenceHeartbeat(roomCode);

        // อัปโหลดรายการถอดแบบและไฟล์ PDF ในพื้นหลังเพื่อไม่ให้หน้าจอค้าง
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
        querySnap.forEach(d => remoteItems.push(d.data()));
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
              const pdfDocObj = await pdfjsLib.getDocument({ data: base64ToUint8Array(fullBase64) }).promise;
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
            scales: p.scales || { 1: 100 }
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
            scales: p.scales || { 1: 100 }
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

    async function saveCurrentProjectToGoogleDrive(overwriteExisting = true) {
      const token = await ensureGoogleDriveToken();
      if (!token) return;
      const cfg = getGDriveConfig();
      const payload = buildProjectExportPayload();
      const jsonStr = JSON.stringify(payload);
      const fileName = `${state.project.name || "โครงการ"}.hiroisho.json`;

      showToast("กำลังอัปโหลดโครงการขึ้น Google Drive...", "info");
      try {
        let targetFileId = overwriteExisting ? state.project.driveFileId : null;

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
          targetFileId = created.id;
          state.project.driveFileId = targetFileId;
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

        showToast(`บันทึก "${fileName}" บน Google Drive เรียบร้อยแล้ว`, "success");
        await listGoogleDriveProjects();
      } catch (err) {
        console.error(err);
        showToast("อัปโหลดขึ้น Google Drive ไม่สำเร็จ: " + err.message, "error");
      }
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
          if (Array.isArray(parsed.masterDb.catalog)) state.masterDb.catalog = parsed.masterDb.catalog;
          if (Array.isArray(parsed.masterDb.wireTypes)) state.masterDb.wireTypes = parsed.masterDb.wireTypes;
          if (Array.isArray(parsed.masterDb.wireSizes)) state.masterDb.wireSizes = parsed.masterDb.wireSizes;
          if (Array.isArray(parsed.masterDb.conduitTypes)) state.masterDb.conduitTypes = parsed.masterDb.conduitTypes;
          if (Array.isArray(parsed.masterDb.rackSpecs)) state.masterDb.rackSpecs = parsed.masterDb.rackSpecs;
          if (Array.isArray(parsed.masterDb.rackFittings)) state.masterDb.rackFittings = parsed.masterDb.rackFittings;
          await saveAndSyncMasterDb();
        }

        await loadProjectIntoWorkspace(projData);
        await saveProjectToLocalHistory();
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

    // ==================== 13. AI ASSISTANT (MULTI-PROVIDER VISION + AUTO COUNT + AUTO WIRE + LEGEND SCAN) ====================
    const aiAssistantState = {
      provider: localStorage.getItem("hiroisho_ai_provider") || "openrouter",
      customEndpoint: localStorage.getItem("hiroisho_ai_custom_endpoint") || "",
      apiKey: localStorage.getItem("hiroisho_ai_api_key") || localStorage.getItem("hiroisho_openrouter_api_key") || "",
      model: localStorage.getItem("hiroisho_ai_model") || localStorage.getItem("hiroisho_openrouter_model") || "google/gemini-2.5-flash",
      messages: [],
      pendingAttachments: [],
      legendRefDataUrl: null,
      scannedLegendItems: [],
      lastAiBatchItemIds: [],
      isBusy: false
    };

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
            สวัสดีครับ! สามารถใช้ปุ่มด้านบนเพื่อ <b>สแกน Legend (อุปกรณ์/สาย/ท่อ)</b> ลงฐานข้อมูลกลาง, <b>แยกชนิดสายและถอดปริมาณ</b> อัตโนมัติ หรือพิมพ์ถามเกี่ยวกับแบบแปลนหน้านี้ได้เลยครับ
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
        <div class="relative flex items-center gap-1 bg-slate-950 border border-slate-700 rounded-lg px-1.5 py-1 text-[10px] text-slate-200 max-w-[140px]">
          ${att.type === "image"
            ? `<img src="${att.dataUrl}" class="w-6 h-6 rounded object-cover shrink-0" />`
            : `<span class="text-rose-400 font-bold shrink-0">PDF</span>`}
          <span class="truncate">${escapeHtml(att.name)}</span>
          <button type="button" data-rmatt="${idx}" class="text-rose-400 hover:text-rose-300 font-bold ml-0.5 shrink-0">✕</button>
        </div>
      `).join("");
    }

    function addAiChatAttachment(att) {
      aiAssistantState.pendingAttachments.push(att);
      renderAiChatAttachmentsBar();
    }

    async function convertPdfFileToImageDataUrls(file, maxPages = 3) {
      const buf = await file.arrayBuffer();
      const docObj = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      const pagesToRender = Math.min(docObj.numPages, maxPages);
      const out = [];
      for (let p = 1; p <= pagesToRender; p++) {
        const page = await docObj.getPage(p);
        const vp = page.getViewport({ scale: 1.5 });
        const c = document.createElement("canvas");
        const maxDim = 1600;
        const ratio = Math.min(1, maxDim / Math.max(vp.width, vp.height));
        c.width = Math.round(vp.width * ratio);
        c.height = Math.round(vp.height * ratio);
        await page.render({ canvasContext: c.getContext("2d"), viewport: page.getViewport({ scale: 1.5 * ratio }) }).promise;
        out.push({
          name: `${file.name} (P.${p})`,
          dataUrl: c.toDataURL("image/jpeg", 0.85)
        });
      }
      return out;
    }

    function captureBlueprintImageDataUrl(cropBox = null, maxDim = 2048) {
      const pdfCanvas = document.getElementById("pdfRenderCanvas");
      if (!pdfCanvas || !pdfCanvas.width || !pdfCanvas.height) return null;

      let sx = 0, sy = 0, sw = pdfCanvas.width, sh = pdfCanvas.height;
      if (cropBox) {
        sx = Math.max(0, Math.floor(cropBox.xMin * pdfCanvas.width));
        sy = Math.max(0, Math.floor(cropBox.yMin * pdfCanvas.height));
        sw = Math.max(10, Math.floor((cropBox.xMax - cropBox.xMin) * pdfCanvas.width));
        sh = Math.max(10, Math.floor((cropBox.yMax - cropBox.yMin) * pdfCanvas.height));
      }

      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const outW = Math.max(10, Math.round(sw * scale));
      const outH = Math.max(10, Math.round(sh * scale));

      const tmpCanvas = document.createElement("canvas");
      tmpCanvas.width = outW;
      tmpCanvas.height = outH;
      const ctx = tmpCanvas.getContext("2d");
      ctx.drawImage(pdfCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
      return tmpCanvas.toDataURL("image/jpeg", 0.88);
    }

    function captureBlueprintCropDataUrl(cropBox, maxDim = 2200) {
      return captureBlueprintImageDataUrl(cropBox, maxDim);
    }

    function startAiRegionSelection(mode) {
      if (!getActivePdf()) {
        showToast("กรุณาเปิดไฟล์แบบแปลน PDF ก่อน", "warn");
        return;
      }
      resetRoutingState();
      state.aiRegionMode = mode;
      state.aiRegionStartNorm = null;
      state.aiRegionCurrentNorm = null;

      const banner = document.getElementById("aiRegionBanner");
      const bannerText = document.getElementById("aiRegionBannerText");
      if (mode === "autocount") {
        bannerText.textContent = "🤖 ลากกรอบสี่เหลี่ยมบนแบบแปลนเพื่อให้นับอุปกรณ์ที่เลือกในโซนนี้";
      } else if (mode === "autowire") {
        bannerText.textContent = "〰️ ลากกรอบสี่เหลี่ยมเพื่ออ่านชนิดสาย/ท่อและแยกเส้นในโซนนี้";
      } else if (mode === "legend") {
        bannerText.textContent = "📥 ลากกรอบคลุมตาราง Legend / สัญลักษณ์ เพื่อสแกนลงฐานข้อมูล";
      } else if (mode === "legendref") {
        bannerText.textContent = "🎯 ลากกรอบคลุมภาพ Legend อ้างอิง เพื่อเก็บไว้เทียบตอนนับอุปกรณ์";
      } else if (mode === "snapchat") {
        bannerText.textContent = "✂️ ลากกรอบสี่เหลี่ยมบนแบบแปลนเพื่อแคปภาพส่งให้ AI ในแชต";
      }
      banner.classList.remove("hidden");
      updateCadCrosshairMode();
      renderOverlay();
    }

    function exitAiRegionSelectionMode() {
      state.aiRegionMode = null;
      state.aiRegionStartNorm = null;
      state.aiRegionCurrentNorm = null;
      document.getElementById("aiRegionBanner").classList.add("hidden");
      updateCadCrosshairMode();
      renderOverlay();
    }

    async function callVisionAi(promptText, imageDataUrls = []) {
      const apiKey = (aiAssistantState.apiKey || "").trim();
      const provider = aiAssistantState.provider || "openrouter";
      const model = (aiAssistantState.model || "").trim() || "google/gemini-2.5-flash";
      const customEndpoint = (aiAssistantState.customEndpoint || "").trim();

      if (!apiKey) {
        document.getElementById("aiApiSettingsPanel").classList.remove("hidden");
        throw new Error("กรุณาใส่ API Key ในปุ่ม ⚙️ API ก่อนใช้งานผู้ช่วย AI");
      }

      if (provider === "gemini" && !model.includes("/") && !customEndpoint) {
        const cleanModel = model.replace(/^models\//, "");
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const parts = [{ text: promptText }];
        for (const dataUrl of imageDataUrls) {
          const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(dataUrl);
          if (match) {
            parts.push({
              inline_data: {
                mime_type: match[1],
                data: match[2]
              }
            });
          }
        }
        const res = await fetch(geminiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: { temperature: 0.1 }
          })
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Gemini API Error (${res.status}): ${errText.slice(0, 240)}`);
        }
        const data = await res.json();
        const textOut = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("\n") || "";
        if (!textOut) throw new Error("ไม่ได้รับข้อความตอบกลับจาก Gemini API");
        return textOut;
      }

      let endpoint = "https://openrouter.ai/api/v1/chat/completions";
      const headers = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      };

      if (provider === "openai") {
        endpoint = "https://api.openai.com/v1/chat/completions";
      } else if (provider === "gemini") {
        endpoint = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
      } else if (provider === "custom") {
        if (!customEndpoint) {
          throw new Error("กรุณาระบุ Custom Endpoint URL ในการตั้งค่า ⚙️ API");
        }
        endpoint = customEndpoint.endsWith("/chat/completions")
          ? customEndpoint
          : `${customEndpoint.replace(/\/+$/, "")}/chat/completions`;
      } else {
        headers["HTTP-Referer"] = window.location.origin || "https://hiroisho-pro.local";
        headers["X-Title"] = "Hiroisho Pro";
      }

      const contentParts = [{ type: "text", text: promptText }];
      for (const url of imageDataUrls) {
        contentParts.push({
          type: "image_url",
          image_url: { url }
        });
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: contentParts }],
          temperature: 0.1
        })
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`AI API Error (${res.status}): ${errText.slice(0, 240)}`);
      }

      const data = await res.json();
      const reply = data?.choices?.[0]?.message?.content;
      if (!reply) throw new Error("ไม่ได้รับข้อความตอบกลับจากโมเดล AI");
      return typeof reply === "string" ? reply : JSON.stringify(reply);
    }

    function extractJsonFromAiText(rawText) {
      const cleaned = rawText.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
      try {
        return JSON.parse(cleaned);
      } catch (_) {
        const objMatch = cleaned.match(/\{[\s\S]*\}/);
        if (objMatch) {
          try { return JSON.parse(objMatch[0]); } catch (_) {}
        }
        const arrMatch = cleaned.match(/\[[\s\S]*\]/);
        if (arrMatch) {
          try { return JSON.parse(arrMatch[0]); } catch (_) {}
        }
        return null;
      }
    }

    function updateAiUndoBatchUI() {
      const btn = document.getElementById("btnAiUndoLastBatch");
      const cntEl = document.getElementById("aiLastBatchCount");
      if (!btn || !cntEl) return;
      const existingCount = aiAssistantState.lastAiBatchItemIds.filter(id =>
        state.project.items.some(it => it.id === id)
      ).length;
      if (existingCount > 0) {
        cntEl.textContent = String(existingCount);
        btn.classList.remove("hidden");
      } else {
        aiAssistantState.lastAiBatchItemIds = [];
        btn.classList.add("hidden");
      }
    }

    function resolveCropNormToPageNorm(pt, cropBox = null) {
      const rawX = Number(pt?.x ?? 0.5);
      const rawY = Number(pt?.y ?? 0.5);
      const nx = rawX > 1.5 ? rawX / 1000 : rawX;
      const ny = rawY > 1.5 ? rawY / 1000 : rawY;
      const clampedX = Math.min(1, Math.max(0, nx));
      const clampedY = Math.min(1, Math.max(0, ny));
      if (!cropBox) {
        return { x: clampedX, y: clampedY };
      }
      return {
        x: Math.min(1, Math.max(0, cropBox.xMin + clampedX * (cropBox.xMax - cropBox.xMin))),
        y: Math.min(1, Math.max(0, cropBox.yMin + clampedY * (cropBox.yMax - cropBox.yMin)))
      };
    }

    async function runAiAutoCount(cropBox = null) {
      if (aiAssistantState.isBusy) return;
      const pdf = getActivePdf();
      if (!pdf) {
        showToast("กรุณาเปิดไฟล์ PDF ก่อน", "warn");
        return;
      }
      const eqId = document.getElementById("selectAiTargetEquipment")?.value || document.getElementById("selectCountEquipment")?.value || "";
      const eq = state.masterDb.catalog.find(c => c.id === eqId);
      if (!eq) {
        showToast("กรุณาเลือกอุปกรณ์เป้าหมายก่อนให้ AI นับ", "warn");
        return;
      }

      const imgUrl = captureBlueprintImageDataUrl(cropBox, 2048);
      if (!imgUrl) return;

      aiAssistantState.isBusy = true;
      const scopeLabel = cropBox ? "โซนที่เลือก" : "ทั้งหน้า";
      aiAssistantState.messages.push({
        role: "user",
        text: `ให้นับจำนวนอุปกรณ์ "${eq.name}" (${[eq.spec1, eq.spec2, eq.spec3].filter(Boolean).join(" / ")}) ใน${scopeLabel} และระบุพิกัด`,
        images: [imgUrl]
      });
      const thinkingId = `ai_think_${Date.now()}`;
      aiAssistantState.messages.push({ id: thinkingId, role: "assistant", text: `กำลังวิเคราะห์ตำแหน่งอุปกรณ์ "${eq.name}" ใน${scopeLabel}...` });
      renderAiChatMessages();

      try {
        const imagesToSend = aiAssistantState.legendRefDataUrl ? [aiAssistantState.legendRefDataUrl, imgUrl] : [imgUrl];
        const refNote = aiAssistantState.legendRefDataUrl ? "ภาพแรกคือ Legend อ้างอิง และภาพที่สองคือภาพแบบแปลนเป้าหมายที่ต้องนับอุปกรณ์\n" : "";
        const prompt = `${refNote}จงค้นหาตำแหน่งทั้งหมดของอุปกรณ์: ${eq.name} (${[eq.category, eq.spec1, eq.spec2, eq.spec3].filter(Boolean).join(", ")}) ในภาพแบบแปลนนี้
ตอบเป็น JSON เท่านั้น ในรูปแบบ:
{"detections":[{"x":0.25,"y":0.42,"qty":1,"label":"..."}]}
โดย x และ y เป็นพิกัดแบบ normalized (0.0 ถึง 1.0) เทียบกับความกว้างและความสูงของภาพแบบแปลนที่ส่งให้ (มุมซ้ายบนคือ 0,0 มุมขวาล่างคือ 1,1) หากไม่พบให้คืนค่า {"detections":[]}`;

        const rawReply = await callVisionAi(prompt, imagesToSend);
        const parsed = extractJsonFromAiText(rawReply);
        const detections = Array.isArray(parsed?.detections) ? parsed.detections : (Array.isArray(parsed) ? parsed : []);

        const addedIds = [];
        let totalQtyAdded = 0;

        for (const det of detections) {
          const normPt = resolveCropNormToPageNorm(det, cropBox);
          const qty = Math.max(1, parseInt(det.qty || 1, 10) || 1);
          const newItem = {
            id: `cnt_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            kind: "count",
            system: state.project.activeSystem,
            pdfId: pdf.id,
            page: state.project.activePage,
            x: normPt.x,
            y: normPt.y,
            qty,
            color: state.selectedColor,
            equipment: { ...eq },
            area: { ...state.project.activeArea },
            createdByUid: getActiveUserId(),
            createdByName: `${state.userName} (AI)`
          };
          state.project.items.push(newItem);
          addedIds.push(newItem.id);
          totalQtyAdded += qty;
          if (state.roomId && fbDb) syncSingleItemToRoom(newItem);
        }

        aiAssistantState.lastAiBatchItemIds = addedIds;
        updateAiUndoBatchUI();
        renderOverlay();
        renderPageItemsSidebar();
        await saveProjectToLocalHistory();

        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({
          role: "assistant",
          text: detections.length > 0
            ? `นับพบ "${eq.name}" จำนวน ${detections.length} จุด (รวม ${totalQtyAdded} ชิ้น) ใน${scopeLabel} และปักหมุดลงบนแบบแปลนเรียบร้อยแล้วครับ`
            : `ไม่พบตำแหน่งของอุปกรณ์ "${eq.name}" ใน${scopeLabel}ครับ ลองปรับกรอบหรือซูมใกล้ขึ้นแล้วลองใหม่อีกครั้งได้ครับ`
        });
        renderAiChatMessages();
      } catch (err) {
        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({ role: "assistant", text: `เกิดข้อผิดพลาด: ${err.message}` });
        renderAiChatMessages();
        showToast(err.message, "error");
      } finally {
        aiAssistantState.isBusy = false;
      }
    }

    function guessWireColorByIndex(idx) {
      const palette = ["#0ea5e9", "#10b981", "#f59e0b", "#ec4899", "#a855f7", "#ef4444", "#06b6d4", "#84cc16"];
      return palette[idx % palette.length];
    }

    async function runAiAutoWire(cropBox = null) {
      if (aiAssistantState.isBusy) return;
      const pdf = getActivePdf();
      if (!pdf) {
        showToast("กรุณาเปิดไฟล์ PDF ก่อน", "warn");
        return;
      }

      const imgUrl = captureBlueprintImageDataUrl(cropBox, 2048);
      if (!imgUrl) return;

      aiAssistantState.isBusy = true;
      const scopeLabel = cropBox ? "โซนที่เลือก" : "ทั้งหน้า";
      aiAssistantState.messages.push({
        role: "user",
        text: `〰️ ให้ AI อ่านชนิดสาย/ท่อและแยกเส้นเดินสายตามชนิดสายใน${scopeLabel}อัตโนมัติ`,
        images: [imgUrl]
      });
      const thinkingId = `ai_wire_think_${Date.now()}`;
      aiAssistantState.messages.push({ id: thinkingId, role: "assistant", text: `กำลังวิเคราะห์ชนิดสายไฟ/ท่อและเส้นทางเดินสายใน${scopeLabel}...` });
      renderAiChatMessages();

      try {
        const imagesToSend = aiAssistantState.legendRefDataUrl ? [aiAssistantState.legendRefDataUrl, imgUrl] : [imgUrl];
        const prompt = `จงวิเคราะห์แบบแปลนไฟฟ้านี้เพื่ออ่าน "ชนิดสายไฟ (wireType)", "ขนาดสาย (wireSize)", "จำนวนเส้น (wireCount)", "ชนิดท่อ (conduitType)", "วิธีเดินสาย (wiringMethod: ｺ/ｶ/PF/ﾗ/ｻ/ﾄﾞ)", "วงจร (circuitName)" และแยกเส้นทางเดินสายตามชนิดสายแต่ละเส้น
ตอบเป็น JSON เท่านั้น ในรูปแบบ:
{
  "wireRoutes": [
    {
      "wireType": "VV-F",
      "wireSize": "2.0-3C",
      "wireCount": 1,
      "conduitType": "E19",
      "conduitCount": 1,
      "wiringMethod": "ｶ",
      "conduitMethod": "ｲ",
      "circuitName": "L-1",
      "points": [{"x":0.15,"y":0.30},{"x":0.45,"y":0.30},{"x":0.45,"y":0.60}],
      "verticalLength": 0,
      "verticalDir": "↑"
    }
  ]
}
โดย x และ y เป็นพิกัด normalized (0.0 ถึง 1.0) เทียบกับภาพแบบแปลนที่ส่งให้ หากไม่พบเส้นเดินสายชัดเจนให้คืนค่า {"wireRoutes":[]}`;

        const rawReply = await callVisionAi(prompt, imagesToSend);
        const parsed = extractJsonFromAiText(rawReply);
        const routes = Array.isArray(parsed?.wireRoutes) ? parsed.wireRoutes : (Array.isArray(parsed) ? parsed : []);

        const addedIds = [];
        const dbDirty = { wireTypes: false, wireSizes: false, conduitTypes: false };

        routes.forEach((r, idx) => {
          const ptsRaw = Array.isArray(r.points) ? r.points : [];
          if (ptsRaw.length < 2) return;
          const mappedPts = ptsRaw.map(pt => resolveCropNormToPageNorm(pt, cropBox));
          const hMeters = calcPolylineHorizontalMeters(mappedPts);
          const vMeters = Math.max(0, Number(r.verticalLength || 0));
          if (hMeters <= 0 && vMeters <= 0) return;

          const wType = toHalfWidthKatakana(r.wireType || "VV-F") || "VV-F";
          const wSize = toHalfWidthKatakana(r.wireSize || "1.6-2C") || "1.6-2C";
          const wCount = Math.max(1, parseInt(r.wireCount || 1, 10) || 1);
          const wmRaw = toHalfWidthKatakana(r.wiringMethod || "ｺ");
          const wm = ["ｺ", "ﾄﾞ", "ｶ", "PF", "ﾗ", "ｻ"].includes(wmRaw) ? wmRaw : "ｺ";
          const cmRaw = toHalfWidthKatakana(r.conduitMethod || "ｲ");
          const cm = ["ｲ", "ﾛ", "ﾛﾄ", "ﾄﾞ"].includes(cmRaw) ? cmRaw : "ｲ";
          const noCond = isConduitlessWiringMethod(wm);
          const cType = noCond ? "" : toHalfWidthKatakana(r.conduitType || "E19");
          const cCount = noCond ? 0 : Math.max(1, parseInt(r.conduitCount || 1, 10) || 1);
          const circuitName = toHalfWidthKatakana(r.circuitName || "");

          if (!state.masterDb.wireTypes.includes(wType)) { state.masterDb.wireTypes.push(wType); dbDirty.wireTypes = true; }
          if (!state.masterDb.wireSizes.includes(wSize)) { state.masterDb.wireSizes.push(wSize); dbDirty.wireSizes = true; }
          if (cType && !state.masterDb.conduitTypes.includes(cType)) { state.masterDb.conduitTypes.push(cType); dbDirty.conduitTypes = true; }

          const routeColor = guessWireColorByIndex(idx);
          const newWireItem = {
            id: `wire_ai_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
            kind: "wire",
            system: state.project.activeSystem,
            pdfId: pdf.id,
            page: state.project.activePage,
            points: mappedPts,
            wireSideType: "一般",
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
            verticalLength: Number(vMeters.toFixed(2)),
            verticalDir: r.verticalDir === "↓" ? "↓" : "↑",
            color: routeColor,
            area: { ...state.project.activeArea },
            createdByUid: getActiveUserId(),
            createdByName: `${state.userName} (AI)`
          };
          state.project.items.push(newWireItem);
          addedIds.push(newWireItem.id);
          if (state.roomId && fbDb) syncSingleItemToRoom(newWireItem);
        });

        if (dbDirty.wireTypes || dbDirty.wireSizes || dbDirty.conduitTypes) {
          await saveAndSyncMasterDb();
        }

        aiAssistantState.lastAiBatchItemIds = addedIds;
        updateAiUndoBatchUI();
        renderOverlay();
        renderPageItemsSidebar();
        await saveProjectToLocalHistory();

        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        const summaryLines = routes.map((r, i) => {
          const wt = toHalfWidthKatakana(r.wireType || "VV-F");
          const ws = toHalfWidthKatakana(r.wireSize || "1.6-2C");
          const wm = toHalfWidthKatakana(r.wiringMethod || "ｺ");
          const ct = isConduitlessWiringMethod(wm) ? "ไม่คิดท่อ" : toHalfWidthKatakana(r.conduitType || "E19");
          return `• เส้นที่ ${i + 1}: ${wt} ${ws} (${wm} / ${ct})${r.circuitName ? ` [${toHalfWidthKatakana(r.circuitName)}]` : ""}`;
        });
        aiAssistantState.messages.push({
          role: "assistant",
          text: addedIds.length > 0
            ? `แยกชนิดสายและสร้างเส้นเดินสายบนแบบแปลนใน${scopeLabel}สำเร็จ ${addedIds.length} เส้น:\n${summaryLines.join("\n")}`
            : `ไม่พบเส้นเดินสาย/ชนิดสายที่ชัดเจนใน${scopeLabel}ครับ ลองลากกรอบให้ครอบคลุมเส้นสายและตัวอักษรสเปคสายเพิ่มเติมครับ`
        });
        renderAiChatMessages();
      } catch (err) {
        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({ role: "assistant", text: `เกิดข้อผิดพลาดในการแยกสาย: ${err.message}` });
        renderAiChatMessages();
        showToast(err.message, "error");
      } finally {
        aiAssistantState.isBusy = false;
      }
    }

    async function runAiLegendScan(cropBox = null) {
      if (aiAssistantState.isBusy) return;
      const imgUrl = captureBlueprintImageDataUrl(cropBox, 2200);
      if (!imgUrl) return;

      aiAssistantState.isBusy = true;
      aiAssistantState.messages.push({
        role: "user",
        text: "📥 สแกนตาราง Legend / สัญลักษณ์ (อุปกรณ์ + สายไฟ + ท่อ) เพื่อบันทึกลงฐานข้อมูล",
        images: [imgUrl]
      });
      const thinkingId = `ai_leg_think_${Date.now()}`;
      aiAssistantState.messages.push({ id: thinkingId, role: "assistant", text: "กำลังอ่านรายการอุปกรณ์ ชนิดสาย ขนาดสาย และชนิดท่อจากภาพ Legend..." });
      renderAiChatMessages();

      try {
        const prompt = `จงอ่านตาราง Legend / สัญลักษณ์ (凡例 / シンボル) ในภาพนี้ แล้วแยกข้อมูลออกเป็น 3 ส่วน:
1. "equipment": รายการอุปกรณ์นับ (category, name, spec1, spec2, spec3) — ห้ามใส่หน่วยในชื่อ/สเปค
2. "wireTypes": รายการชนิดสายไฟ เช่น ["VV-F", "IV", "EM-IE", "CV"]
3. "wireSizes": รายการขนาดสายไฟ เช่น ["1.6-2C", "2.0-3C", "2mm2", "5.5mm2", "14sq"]
4. "conduitTypes": รายการชนิดท่อร้อยสาย เช่น ["E19", "E25", "PF16", "VE16"]

ตอบเป็น JSON เท่านั้น ในรูปแบบ:
{
  "equipment": [{"category":"...","name":"...","spec1":"...","spec2":"...","spec3":"..."}],
  "wireTypes": ["..."],
  "wireSizes": ["..."],
  "conduitTypes": ["..."]
}`;

        const rawReply = await callVisionAi(prompt, [imgUrl]);
        const parsed = extractJsonFromAiText(rawReply) || {};
        const rawEqList = Array.isArray(parsed.equipment) ? parsed.equipment : (Array.isArray(parsed) ? parsed : []);

        const cleanEqItems = rawEqList
          .map(row => ({
            category: toHalfWidthKatakana(row.category || "一般") || "一般",
            name: toHalfWidthKatakana(row.name || ""),
            spec1: toHalfWidthKatakana(row.spec1 || ""),
            spec2: toHalfWidthKatakana(row.spec2 || ""),
            spec3: toHalfWidthKatakana(row.spec3 || "")
          }))
          .filter(row => row.name);

        const cleanWireTypes = (Array.isArray(parsed.wireTypes) ? parsed.wireTypes : [])
          .map(v => toHalfWidthKatakana(v)).filter(Boolean);
        const cleanWireSizes = (Array.isArray(parsed.wireSizes) ? parsed.wireSizes : [])
          .map(v => toHalfWidthKatakana(v)).filter(Boolean);
        const cleanConduitTypes = (Array.isArray(parsed.conduitTypes) ? parsed.conduitTypes : [])
          .map(v => toHalfWidthKatakana(v)).filter(Boolean);

        aiAssistantState.scannedLegendItems = cleanEqItems;
        aiAssistantState.scannedWireDb = {
          wireTypes: cleanWireTypes,
          wireSizes: cleanWireSizes,
          conduitTypes: cleanConduitTypes
        };

        const totalFound = cleanEqItems.length + cleanWireTypes.length + cleanWireSizes.length + cleanConduitTypes.length;
        const previewBox = document.getElementById("aiLegendPreviewBox");
        const previewSummary = document.getElementById("aiLegendPreviewSummary");
        if (totalFound > 0) {
          previewSummary.textContent = `พบ อุปกรณ์ ${cleanEqItems.length} • สาย ${cleanWireTypes.length} • ขนาด ${cleanWireSizes.length} • ท่อ ${cleanConduitTypes.length}`;
          previewBox.classList.remove("hidden");
        } else {
          previewBox.classList.add("hidden");
        }

        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({
          role: "assistant",
          text: totalFound > 0
            ? `สแกนพบ:\n• อุปกรณ์: ${cleanEqItems.length} รายการ\n• ชนิดสาย: ${cleanWireTypes.join(", ") || "-"}\n• ขนาดสาย: ${cleanWireSizes.join(", ") || "-"}\n• ชนิดท่อ: ${cleanConduitTypes.join(", ") || "-"}\n\nกดปุ่ม "💾 บันทึกลงฐานข้อมูล" เพื่อบันทึกทั้งหมดลงฐานข้อมูลกลางได้เลยครับ`
            : "ไม่พบรายการในภาพ Legend ครับ ลองลากกรอบให้ครอบคลุมตารางสัญลักษณ์ชัดเจนขึ้นครับ"
        });
        renderAiChatMessages();
      } catch (err) {
        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({ role: "assistant", text: `เกิดข้อผิดพลาดในการสแกน Legend: ${err.message}` });
        renderAiChatMessages();
        showToast(err.message, "error");
      } finally {
        aiAssistantState.isBusy = false;
      }
    }

    async function saveScannedLegendToCatalog() {
      const eqList = aiAssistantState.scannedLegendItems || [];
      const wDb = aiAssistantState.scannedWireDb || { wireTypes: [], wireSizes: [], conduitTypes: [] };

      let addedEq = 0;
      const existingKeys = new Set(state.masterDb.catalog.map(c => `${c.category}|${c.name}|${c.spec1}|${c.spec2}|${c.spec3}`));
      for (const row of eqList) {
        const key = `${row.category}|${row.name}|${row.spec1}|${row.spec2}|${row.spec3}`;
        if (!existingKeys.has(key)) {
          state.masterDb.catalog.push({
            id: `cat_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            ...row
          });
          existingKeys.add(key);
          addedEq++;
        }
      }

      let addedWireMeta = 0;
      ["wireTypes", "wireSizes", "conduitTypes"].forEach(field => {
        const set = new Set(state.masterDb[field]);
        for (const val of (wDb[field] || [])) {
          if (!set.has(val)) {
            state.masterDb[field].push(val);
            set.add(val);
            addedWireMeta++;
          }
        }
      });

      await saveAndSyncMasterDb();
      aiAssistantState.scannedLegendItems = [];
      aiAssistantState.scannedWireDb = { wireTypes: [], wireSizes: [], conduitTypes: [] };
      document.getElementById("aiLegendPreviewBox").classList.add("hidden");
      showToast(`บันทึกอุปกรณ์ใหม่ ${addedEq} รายการ และข้อมูลสาย/ท่อ ${addedWireMeta} รายการลงฐานข้อมูลกลางแล้ว`, "success");
    }

    async function sendAiQaMessage(customPromptText = null) {
      if (aiAssistantState.isBusy) return;
      const inputEl = document.getElementById("inputAiQaPrompt");
      const promptText = (customPromptText !== null ? customPromptText : inputEl.value).trim();
      const attachBlueprint = document.getElementById("chkAiAttachBlueprint")?.checked;
      const pendingFiles = [...aiAssistantState.pendingAttachments];

      if (!promptText && pendingFiles.length === 0) return;

      const finalPrompt = promptText || "ช่วยวิเคราะห์และสรุปข้อมูลจากภาพ/ไฟล์ที่แนบมาให้หน่อยครับ";
      const images = [];
      const pdfTexts = [];

      if (attachBlueprint && getActivePdf()) {
        const bpImg = captureBlueprintImageDataUrl(null, 1800);
        if (bpImg) images.push(bpImg);
      }

      for (const att of pendingFiles) {
        if (att.type === "image" && att.dataUrl) {
          images.push(att.dataUrl);
        } else if (att.type === "pdf" && Array.isArray(att.pageImages)) {
          for (const pImg of att.pageImages) {
            images.push(pImg.dataUrl);
          }
          pdfTexts.push(`[แนบไฟล์ PDF: ${att.name} จำนวน ${att.pageImages.length} หน้า]`);
        }
      }

      if (customPromptText === null) inputEl.value = "";
      aiAssistantState.pendingAttachments = [];
      renderAiChatAttachmentsBar();

      const fullPromptWithContext = pdfTexts.length > 0
        ? `${pdfTexts.join("\n")}\n\n${finalPrompt}`
        : finalPrompt;

      aiAssistantState.messages.push({ role: "user", text: fullPromptWithContext, images });
      const thinkingId = `ai_qa_think_${Date.now()}`;
      aiAssistantState.messages.push({ id: thinkingId, role: "assistant", text: "กำลังประมวลผลคำตอบ..." });
      renderAiChatMessages();

      aiAssistantState.isBusy = true;
      try {
        const reply = await callVisionAi(fullPromptWithContext, images);
        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({ role: "assistant", text: reply });
        renderAiChatMessages();
      } catch (err) {
        aiAssistantState.messages = aiAssistantState.messages.filter(m => m.id !== thinkingId);
        aiAssistantState.messages.push({ role: "assistant", text: `เกิดข้อผิดพลาด: ${err.message}` });
        renderAiChatMessages();
        showToast(err.message, "error");
      } finally {
        aiAssistantState.isBusy = false;
      }
    }

    // ==================== 14. MODAL HELPERS & ALL EVENT BINDINGS ====================
    let scaleModalConfirmCallback = null;
    function openScaleModal({ title, desc, label, defaultVal, onConfirm }) {
      document.getElementById("scaleModalTitle").textContent = title;
      document.getElementById("scaleModalDesc").textContent = desc;
      document.getElementById("scaleModalLabel").textContent = label;
      const numInp = document.getElementById("scaleModalNumberInput");
      numInp.value = defaultVal || "";
      scaleModalConfirmCallback = onConfirm;
      document.getElementById("modalScaleInput").classList.remove("hidden");
      updateCadCrosshairMode();
      setTimeout(() => numInp.focus(), 50);
    }

    function closeScaleModal() {
      document.getElementById("modalScaleInput").classList.add("hidden");
      scaleModalConfirmCallback = null;
      updateCadCrosshairMode();
    }

    let pwdConfirmCallback = null;
    let pwdExpectedPassword = "";
    function openConfirmOrPasswordModal({ title, desc, requirePassword = false, expectedPassword = "", onConfirm }) {
      document.getElementById("pwdConfirmTitle").textContent = title;
      document.getElementById("pwdConfirmDesc").textContent = desc;
      const inputGroup = document.getElementById("pwdConfirmInputGroup");
      const pwdInp = document.getElementById("pwdConfirmInput");
      pwdInp.value = "";
      pwdExpectedPassword = expectedPassword || "";
      pwdConfirmCallback = onConfirm;

      if (requirePassword && pwdExpectedPassword) {
        inputGroup.classList.remove("hidden");
        document.getElementById("modalPasswordConfirm").classList.remove("hidden");
        updateCadCrosshairMode();
        setTimeout(() => pwdInp.focus(), 50);
      } else {
        inputGroup.classList.add("hidden");
        document.getElementById("modalPasswordConfirm").classList.remove("hidden");
        updateCadCrosshairMode();
      }
    }

    function closeConfirmOrPasswordModal() {
      document.getElementById("modalPasswordConfirm").classList.add("hidden");
      document.getElementById("pwdConfirmInput").value = "";
      pwdConfirmCallback = null;
      pwdExpectedPassword = "";
      updateCadCrosshairMode();
    }

    let quickAddTargetField = null;
    const QUICK_ADD_META = {
      wireTypes: { title: "เพิ่มชนิดสายไฟใหม่ (電線種別)", label: "ระบุชนิดสายไฟ เช่น CVV, VCT, Fケーブル" },
      wireSizes: { title: "เพิ่มขนาดสายไฟใหม่ (サイズ)", label: "ระบุขนาดสายไฟ เช่น 3.5mm2, 8mm2, 22sq" },
      conduitTypes: { title: "เพิ่มชนิดท่อร้อยสายใหม่ (管種)", label: "ระบุชนิดท่อ เช่น E31, PF22, CD16, VE22" },
      rackSpecs: { title: "เพิ่มชนิด/ขนาดรางใหม่ (ﾗｯｸ種別・幅)", label: "ระบุชนิด/ขนาดราง เช่น CR-150, CR-600" },
      rackFittings: { title: "เพิ่มข้อต่อราง/ฟิตติ้งใหม่ (継手・ﾌｨｯﾃｨﾝｸﾞ)", label: "ระบุข้อต่อราง เช่น 水平ｴﾙﾎﾞ45°, ﾚﾃﾞｭｰｻ" }
    };

    function openQuickAddWireDbModal(field) {
      const meta = QUICK_ADD_META[field];
      if (!meta) return;
      quickAddTargetField = field;
      document.getElementById("quickAddModalTitle").textContent = meta.title;
      document.getElementById("quickAddModalLabel").textContent = meta.label;
      const inp = document.getElementById("quickAddModalInput");
      inp.value = "";
      document.getElementById("modalQuickAddWireDb").classList.remove("hidden");
      updateCadCrosshairMode();
      setTimeout(() => inp.focus(), 50);
    }

    function closeQuickAddWireDbModal() {
      document.getElementById("modalQuickAddWireDb").classList.add("hidden");
      quickAddTargetField = null;
      updateCadCrosshairMode();
    }

    let draftNewSystems = ["強電", "弱電"];
    function renderDraftSystemChips() {
      const container = document.getElementById("newProjectSystemsChips");
      if (draftNewSystems.length === 0) {
        container.innerHTML = `<span class="text-[11px] text-rose-400">กรุณาเพิ่มอย่างน้อย 1 ระบบงาน</span>`;
        return;
      }
      container.innerHTML = draftNewSystems.map((s, idx) => `
        <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-semibold">
          ${escapeHtml(s)}
          <button type="button" data-rmdraftsys="${idx}" class="hover:text-rose-400 font-bold ml-0.5">×</button>
        </span>
      `).join("");
    }

    function renderFavoriteColors() {
      const container = document.getElementById("favoriteColorsContainer");
      container.innerHTML = state.favoriteColors.map(hex => {
        const active = state.selectedColor.toLowerCase() === hex.toLowerCase();
        return `
          <button type="button" data-favcolor="${hex}"
            class="w-6 h-6 rounded-full border-2 transition transform hover:scale-105 ${active ? "border-white scale-110 ring-2 ring-amber-400" : "border-slate-700"}"
            style="background:${hexToRgba(hex, 0.80)}" title="${hex} (สีโปร่งแสง 80%)"></button>
        `;
      }).join("");
    }

    function bindUiEvents() {
      document.getElementById("btnToggleLeftSidebar").addEventListener("click", () => {
        document.getElementById("leftSidebar").classList.toggle("hidden");
      });
      document.getElementById("btnToggleRightSidebar").addEventListener("click", () => {
        document.getElementById("aiChatDrawer").classList.add("hidden");
        document.getElementById("aiChatDrawer").classList.remove("flex");
        const rs = document.getElementById("rightSidebar");
        const willShow = rs.classList.contains("hidden");
        rs.classList.toggle("hidden", !willShow);
        rs.classList.toggle("flex", willShow);
        updateCadCrosshairMode();
      });

      document.getElementById("btnOpenAiAssistant").addEventListener("click", () => {
        const drawer = document.getElementById("aiChatDrawer");
        if (!drawer.classList.contains("hidden")) {
          closeAiChatDrawer();
        } else {
          openAiChatDrawer();
        }
      });
      document.getElementById("btnCloseAiChatDrawer").addEventListener("click", closeAiChatDrawer);
      document.getElementById("btnToggleAiApiSettings").addEventListener("click", () => {
        syncAiSettingsUI();
        document.getElementById("aiApiSettingsPanel").classList.toggle("hidden");
      });
      document.getElementById("selectAiProvider").addEventListener("change", (e) => {
        const prov = e.target.value;
        document.getElementById("aiCustomEndpointGroup").classList.toggle("hidden", prov !== "custom");
        const modelInp = document.getElementById("inputAiModelName");
        if (prov === "gemini" && (!modelInp.value || modelInp.value.includes("/"))) {
          modelInp.value = "gemini-2.5-flash";
        } else if (prov === "openai" && (!modelInp.value || modelInp.value.includes("/"))) {
          modelInp.value = "gpt-4o";
        } else if (prov === "openrouter" && !modelInp.value.includes("/")) {
          modelInp.value = "google/gemini-2.5-flash";
        }
      });
      document.getElementById("btnSaveOpenRouterConfig").addEventListener("click", () => {
        const prov = document.getElementById("selectAiProvider").value || "openrouter";
        const customEp = document.getElementById("inputAiCustomEndpoint").value.trim();
        const key = document.getElementById("inputOpenRouterApiKey").value.trim();
        const model = document.getElementById("inputAiModelName").value.trim() || "google/gemini-2.5-flash";
        if (!key) {
          showToast("กรุณากรอก API Key ก่อนบันทึก", "warn");
          return;
        }
        if (prov === "custom" && !customEp) {
          showToast("กรุณากรอก Custom Endpoint URL ก่อนบันทึก", "warn");
          return;
        }
        aiAssistantState.provider = prov;
        aiAssistantState.customEndpoint = customEp;
        aiAssistantState.apiKey = key;
        aiAssistantState.model = model;
        localStorage.setItem("hiroisho_ai_provider", prov);
        localStorage.setItem("hiroisho_ai_custom_endpoint", customEp);
        localStorage.setItem("hiroisho_ai_api_key", key);
        localStorage.setItem("hiroisho_ai_model", model);
        localStorage.setItem("hiroisho_openrouter_api_key", key);
        localStorage.setItem("hiroisho_openrouter_model", model);
        document.getElementById("aiApiSettingsPanel").classList.add("hidden");
        showToast("บันทึกการตั้งค่าผู้ช่วย AI เรียบร้อยแล้ว", "success");
      });
      document.getElementById("btnClearAiChat").addEventListener("click", () => {
        aiAssistantState.messages = [];
        renderAiChatMessages();
      });
      document.getElementById("btnAiStartRegionCount").addEventListener("click", () => startAiRegionSelection("autocount"));
      document.getElementById("btnAiFullPageCount").addEventListener("click", () => {
        openAiChatDrawer();
        runAiAutoCount(null);
      });
      document.getElementById("btnAiStartRegionWire").addEventListener("click", () => startAiRegionSelection("autowire"));
      document.getElementById("btnAiFullPageWire").addEventListener("click", () => {
        openAiChatDrawer();
        runAiAutoWire(null);
      });
      document.getElementById("btnAiStartRegionLegend").addEventListener("click", () => startAiRegionSelection("legend"));
      document.getElementById("btnAiSetLegendRef").addEventListener("click", () => startAiRegionSelection("legendref"));
      document.getElementById("btnAiClearLegendRef").addEventListener("click", () => {
        aiAssistantState.legendRefDataUrl = null;
        document.getElementById("aiLegendRefStatus").textContent = "📌 ภาพ Legend อ้างอิง: ยังไม่ได้เลือก";
        document.getElementById("aiLegendRefStatus").className = "text-[10px] text-slate-400 truncate";
        document.getElementById("btnAiClearLegendRef").classList.add("hidden");
      });
      document.getElementById("btnCancelAiRegion").addEventListener("click", exitAiRegionSelectionMode);
      document.getElementById("btnAiSaveScannedLegend").addEventListener("click", saveScannedLegendToCatalog);
      document.getElementById("btnAiUndoLastBatch").addEventListener("click", () => {
        if (aiAssistantState.lastAiBatchItemIds.length === 0) return;
        const delSet = new Set(aiAssistantState.lastAiBatchItemIds);
        const toRemove = state.project.items.filter(it => delSet.has(it.id));
        state.project.items = state.project.items.filter(it => !delSet.has(it.id));
        aiAssistantState.lastAiBatchItemIds = [];
        updateAiUndoBatchUI();
        renderOverlay();
        renderPageItemsSidebar();
        triggerAutoSave(null, toRemove.map(i => i.id));
        showToast(`ลบรายการที่ AI สร้างล่าสุด ${toRemove.length} รายการแล้ว`, "info");
      });
      document.getElementById("btnAiSnapToChat").addEventListener("click", () => startAiRegionSelection("snapchat"));
      document.getElementById("inputAiAttachFiles").addEventListener("change", async (e) => {
        const files = [...(e.target.files || [])];
        for (const f of files) {
          if (f.type.startsWith("image/")) {
            const reader = new FileReader();
            const dataUrl = await new Promise((res, rej) => {
              reader.onload = () => res(reader.result);
              reader.onerror = rej;
              reader.readAsDataURL(f);
            });
            addAiChatAttachment({ id: `att_${Date.now()}_${Math.random()}`, name: f.name, type: "image", dataUrl });
          } else if (f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")) {
            showToast(`กำลังแปลง ${f.name} เป็นภาพเพื่อส่งให้ AI...`, "info");
            const pageImages = await convertPdfFileToImageDataUrls(f, 3);
            addAiChatAttachment({ id: `att_${Date.now()}_${Math.random()}`, name: f.name, type: "pdf", pageImages });
          }
        }
        e.target.value = "";
      });
      document.getElementById("aiChatAttachmentsBar").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-rmatt]");
        if (!btn) return;
        aiAssistantState.pendingAttachments.splice(Number(btn.dataset.rmatt), 1);
        renderAiChatAttachmentsBar();
      });
      document.getElementById("inputAiQaPrompt").addEventListener("paste", (e) => {
        const items = e.clipboardData?.items || [];
        for (const item of items) {
          if (item.type && item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (!file) continue;
            const reader = new FileReader();
            reader.onload = () => {
              addAiChatAttachment({ id: `paste_${Date.now()}_${Math.random()}`, name: "Pasted_Image.png", type: "image", dataUrl: reader.result });
              showToast("วางรูปภาพลงในช่องแชต AI แล้ว", "success");
            };
            reader.readAsDataURL(file);
          }
        }
      });
      document.getElementById("btnAiSendQa").addEventListener("click", () => sendAiQaMessage(null));
      document.getElementById("inputAiQaPrompt").addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          sendAiQaMessage(null);
        }
      });
      document.querySelectorAll(".ai-quick-prompt").forEach(btn => {
        btn.addEventListener("click", () => {
          openAiChatDrawer();
          sendAiQaMessage(btn.dataset.aiprompt);
        });
      });

      document.querySelectorAll(".tool-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const newTool = btn.dataset.tool;
          if (state.tool !== newTool && state.routingPhase !== "idle") {
            resetRoutingState();
          }
          state.tool = newTool;
          document.querySelectorAll(".tool-btn").forEach(b => {
            b.className = "tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 text-slate-300 hover:bg-slate-800";
          });
          btn.className = "tool-btn px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-amber-500 text-slate-950";

          const isCount = state.tool === "count";
          const isWireOrRiser = state.tool === "wire" || state.tool === "riser";
          const isRack = state.tool === "rack";
          document.getElementById("panelCountSettings").classList.toggle("hidden", !isCount && !(!isWireOrRiser && !isRack));
          document.getElementById("panelWireSettings").classList.toggle("hidden", !isWireOrRiser);
          document.getElementById("panelRackSettings").classList.toggle("hidden", !isRack);
          if (isWireOrRiser) {
            updateConduitAutoDefaults();
            renderConfirmedWirePresetBox();
            renderExtraWireBundleList();
          }
          if (isRack) {
            state.rackInitialMode = "horizontal";
            document.getElementById("btnRackModeHoriz").className = "py-1 px-2 rounded-lg bg-orange-600 text-white text-[11px] font-bold";
            document.getElementById("btnRackModeVert").className = "py-1 px-2 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold";
          }
          updateCadCrosshairMode();
        });
      });

      document.getElementById("btnRackModeHoriz").addEventListener("click", () => {
        state.rackInitialMode = "horizontal";
        document.getElementById("btnRackModeHoriz").className = "py-1 px-2 rounded-lg bg-orange-600 text-white text-[11px] font-bold";
        document.getElementById("btnRackModeVert").className = "py-1 px-2 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold";
      });
      document.getElementById("btnRackModeVert").addEventListener("click", () => {
        state.rackInitialMode = "vertical";
        document.getElementById("btnRackModeVert").className = "py-1 px-2 rounded-lg bg-orange-600 text-white text-[11px] font-bold";
        document.getElementById("btnRackModeHoriz").className = "py-1 px-2 rounded-lg bg-slate-800 text-slate-300 text-[11px] font-bold";
      });

      document.getElementById("btnOrthoLock").addEventListener("click", () => {
        state.orthoLock = !state.orthoLock;
        const btn = document.getElementById("btnOrthoLock");
        btn.className = state.orthoLock
          ? "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-amber-500 text-slate-950 border border-amber-400"
          : "px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 bg-slate-800 text-slate-300 border border-slate-700";
        const span = btn.querySelector("span.hidden");
        if (span) span.textContent = state.orthoLock ? "Ortho: เปิด" : "Ortho: ปิด";
        showToast(state.orthoLock ? "เปิดล็อกเส้นตรงตั้งฉาก (0°/90°) แล้ว" : "ปิดล็อกเส้นตรงตั้งฉากแล้ว", "info");
        if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 0) renderOverlay();
      });

      document.querySelectorAll(".input-mode-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          state.inputMode = btn.dataset.inputmode;
          localStorage.setItem("hiroisho_input_mode", state.inputMode);
          syncInputModeUI();
          updateCadCrosshairMode();
          const modeLabels = {
            auto: "โหมดอินพุต: อัตโนมัติ (สลับเมาส์/ปากกาอัตโนมัติ)",
            mouse: "โหมดเมาส์: เปิดใช้งานเส้นเล็ง CAD Crosshair",
            pen: "โหมดปากกา (Apple Pencil / Huawei M-Pencil / S Pen): ไม่ซ่อนเคอร์เซอร์และกันฝ่ามืออัตโนมัติ"
          };
          showToast(modeLabels[state.inputMode] || "เปลี่ยนโหมดอินพุตแล้ว", "info");
        });
      });

      document.getElementById("btnPalmRejection").addEventListener("click", () => {
        if (state.inputMode === "pen") {
          showToast("โหมดปากกาเปิดระบบกันฝ่ามืออัตโนมัติอยู่แล้ว (รับเฉพาะหัวปากกา / 2 นิ้วซูม)", "info");
          return;
        }
        state.palmRejection = !state.palmRejection;
        syncInputModeUI();
        showToast(state.palmRejection ? "เปิดโหมดกันฝ่ามือ (รับเฉพาะปากกา / 2 นิ้วซูม)" : "ปิดโหมดกันฝ่ามือแล้ว", "info");
      });

      document.getElementById("btnWireUndoPoint").addEventListener("click", () => {
        if (state.routingPhase === "horizontal" && state.activeWirePoints.length > 1) {
          state.activeWirePoints.pop();
          positionWireFloatingBarNearPoint(state.activeWirePoints[state.activeWirePoints.length - 1]);
          renderOverlay();
          updateCadCrosshairMode();
        } else if (state.routingPhase === "horizontal" && state.activeWirePoints.length === 1) {
          resetRoutingState();
          updateCadCrosshairMode();
        }
      });

      document.getElementById("btnWireCancelAll").addEventListener("click", () => {
        resetRoutingState();
        updateCadCrosshairMode();
      });

      document.getElementById("btnWireFinishHorizontal").addEventListener("click", () => {
        finishHorizontalWireOnly();
        updateCadCrosshairMode();
      });

      document.getElementById("btnWireSwitchToRiserUp").addEventListener("click", () => {
        if (state.routingPhase !== "horizontal" || state.activeWirePoints.length < 2) {
          showToast("กรุณาคลิกจุดเดินสายแนวราบอย่างน้อย 2 จุดก่อน", "warn");
          return;
        }
        const pts = [...state.activeWirePoints];
        const anchor = pts[pts.length - 1];
        enterVerticalRiserPhase(anchor, "↑", pts);
        updateCadCrosshairMode();
      });

      document.getElementById("btnWireSwitchToRiserDown").addEventListener("click", () => {
        if (state.routingPhase !== "horizontal" || state.activeWirePoints.length < 2) {
          showToast("กรุณาคลิกจุดเดินสายแนวราบอย่างน้อย 2 จุดก่อน", "warn");
          return;
        }
        const pts = [...state.activeWirePoints];
        const anchor = pts[pts.length - 1];
        enterVerticalRiserPhase(anchor, "↓", pts);
        updateCadCrosshairMode();
      });

      document.getElementById("btnRiserDirUp").addEventListener("click", () => {
        state.riserDir = "↑";
        syncRiserDirectionButtons();
        renderOverlay();
        updateCadCrosshairMode();
      });

      document.getElementById("btnRiserDirDown").addEventListener("click", () => {
        state.riserDir = "↓";
        syncRiserDirectionButtons();
        renderOverlay();
        updateCadCrosshairMode();
      });

      document.getElementById("quickVerticalPresetInput").addEventListener("input", (e) => {
        const val = parseFloat(e.target.value);
        if (!Number.isNaN(val) && val > 0) {
          state.riserMeters = Number(val.toFixed(2));
          renderOverlay();
        }
      });

      document.getElementById("btnRiserCancel").addEventListener("click", () => {
        resetRoutingState();
        updateCadCrosshairMode();
      });

      document.getElementById("btnRiserCommit").addEventListener("click", () => {
        commitCurrentVerticalRiser();
        updateCadCrosshairMode();
      });

      document.getElementById("favoriteColorsContainer").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-favcolor]");
        if (!btn) return;
        state.selectedColor = btn.dataset.favcolor;
        renderFavoriteColors();
        renderOverlay();
      });

      document.getElementById("inputAddFavoriteColor").addEventListener("change", (e) => {
        const hex = e.target.value.toLowerCase();
        if (!state.favoriteColors.map(c => c.toLowerCase()).includes(hex)) {
          state.favoriteColors.push(hex);
          localStorage.setItem("hiroisho_fav_colors", JSON.stringify(state.favoriteColors));
        }
        state.selectedColor = hex;
        renderFavoriteColors();
        renderOverlay();
        showToast(`เพิ่มสีโปร่งแสง ${hex} เรียบร้อย`, "success");
      });

      document.getElementById("inputPdfFiles").addEventListener("change", (e) => handlePdfUpload(e.target.files));
      document.getElementById("inputPdfFilesCenter").addEventListener("change", (e) => handlePdfUpload(e.target.files));

      workspaceEl.addEventListener("dragover", (e) => { e.preventDefault(); });
      workspaceEl.addEventListener("drop", (e) => {
        e.preventDefault();
        if (e.dataTransfer?.files?.length) handlePdfUpload(e.dataTransfer.files);
      });

      document.getElementById("inputRevisionPdf").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        const curPdf = getActivePdf();
        if (!file || !curPdf) {
          showToast("กรุณาเลือกไฟล์ PDF ที่ต้องการอัปเดต Revision ก่อน", "warn");
          e.target.value = "";
          return;
        }
        const buf = await file.arrayBuffer();
        curPdf.base64 = arrayBufferToBase64(buf);
        curPdf.pdfDocObj = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
        curPdf.numPages = curPdf.pdfDocObj.numPages;
        curPdf.revision = (curPdf.revision || 1) + 1;
        state.project.activePage = Math.min(state.project.activePage, curPdf.numPages);
        refreshProjectUI();
        await renderCurrentPdfPage();
        await saveProjectToLocalHistory();
        if (state.roomId && state.isHost) {
          await uploadPdfChunksToRoom(state.roomId, curPdf);
          await syncRoomMetadata();
        }
        showToast(`อัปเดตแบบเป็น Revision ${curPdf.revision} เรียบร้อย (รายการถอดแบบเดิมยังคงอยู่)`, "success");
        e.target.value = "";
      });

      document.getElementById("selectActivePdf").addEventListener("change", async (e) => {
        resetRoutingState();
        state.checkedItemIds.clear();
        state.selectedItemId = null;
        state.project.activePdfId = e.target.value || null;
        state.project.activePage = 1;
        refreshProjectUI();
        await renderCurrentPdfPage();
        triggerAutoSave();
      });

      document.getElementById("btnPrevPage").addEventListener("click", async () => {
        const pdf = getActivePdf();
        if (!pdf || state.project.activePage <= 1) return;
        resetRoutingState();
        state.checkedItemIds.clear();
        state.selectedItemId = null;
        state.project.activePage -= 1;
        await renderCurrentPdfPage();
        triggerAutoSave();
      });

      document.getElementById("btnNextPage").addEventListener("click", async () => {
        const pdf = getActivePdf();
        if (!pdf || state.project.activePage >= pdf.numPages) return;
        resetRoutingState();
        state.checkedItemIds.clear();
        state.selectedItemId = null;
        state.project.activePage += 1;
        await renderCurrentPdfPage();
        triggerAutoSave();
      });

      document.getElementById("selectPageScale").addEventListener("change", (e) => {
        if (e.target.value === "custom") {
          openScaleModal({
            title: "กำหนดมาตราส่วนหน้านี้เอง",
            desc: "ระบุตัวส่วนของมาตราส่วน เช่น 100 สำหรับ 1:100 หรือ 75 สำหรับ 1:75",
            label: "ตัวส่วนมาตราส่วน (1 : X)",
            defaultVal: String(getCurrentPageScale()),
            onConfirm: (val) => {
              if (val > 0) setCurrentPageScale(val);
            }
          });
          syncScaleDropdownUI(getCurrentPageScale());
          return;
        }
        setCurrentPageScale(Number(e.target.value));
      });

      document.getElementById("btnCalibrate2Pt").addEventListener("click", () => {
        if (!getActivePdf()) {
          showToast("กรุณาเปิดไฟล์ PDF ก่อน", "warn");
          return;
        }
        state.calibrating2Pt = !state.calibrating2Pt;
        state.calibPoints = [];
        const btn = document.getElementById("btnCalibrate2Pt");
        btn.classList.toggle("bg-amber-500", state.calibrating2Pt);
        btn.classList.toggle("text-slate-950", state.calibrating2Pt);
        updateCadCrosshairMode();
        showToast(state.calibrating2Pt ? "คลิกจุดที่ 1 และจุดที่ 2 บนระยะอ้างอิงในแบบแปลน" : "ยกเลิกการวัดสเกล 2 จุด", "info");
      });

      document.getElementById("btnCancelScaleModal").addEventListener("click", closeScaleModal);
      document.getElementById("btnConfirmScaleModal").addEventListener("click", () => {
        const val = parseFloat(document.getElementById("scaleModalNumberInput").value);
        if (Number.isNaN(val) || val <= 0) {
          showToast("กรุณากรอกตัวเลขที่มากกว่า 0", "warn");
          return;
        }
        const cb = scaleModalConfirmCallback;
        closeScaleModal();
        if (cb) cb(val);
      });

      document.getElementById("btnClosePwdConfirm").addEventListener("click", closeConfirmOrPasswordModal);
      document.getElementById("btnCancelPwdConfirm").addEventListener("click", closeConfirmOrPasswordModal);
      document.getElementById("pwdConfirmInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          document.getElementById("btnSubmitPwdConfirm").click();
        }
      });
      document.getElementById("btnSubmitPwdConfirm").addEventListener("click", () => {
        if (pwdExpectedPassword) {
          const entered = document.getElementById("pwdConfirmInput").value;
          if (entered !== pwdExpectedPassword) {
            showToast("รหัสผ่านไม่ถูกต้อง!", "error");
            return;
          }
        }
        const cb = pwdConfirmCallback;
        closeConfirmOrPasswordModal();
        if (cb) cb();
      });

      document.getElementById("selectActiveSystem").addEventListener("change", (e) => {
        state.project.activeSystem = e.target.value;
        triggerAutoSave();
      });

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
        const val = toHalfWidthKatakana(inp.value);
        if (!val) return;
        if (!state.project.systems.includes(val)) {
          state.project.systems.push(val);
          state.project.activeSystem = val;
          refreshProjectUI();
          renderManageSystemsModal();
          triggerAutoSave();
        }
        inp.value = "";
      });

      function renderManageSystemsModal() {
        const list = document.getElementById("manageSystemsList");
        list.innerHTML = state.project.systems.map(s => `
          <div class="flex items-center justify-between bg-slate-950 px-3 py-2 rounded-xl border border-slate-800 text-xs">
            <span class="font-bold text-emerald-300">${escapeHtml(s)}</span>
            ${state.project.systems.length > 1
              ? `<button data-delsys="${escapeHtml(s)}" class="text-rose-400 hover:text-rose-300 text-[11px]">ลบ</button>`
              : `<span class="text-[10px] text-slate-500">ระบบหลัก</span>`}
          </div>
        `).join("");
      }

      document.getElementById("manageSystemsList").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-delsys]");
        if (!btn || state.project.systems.length <= 1) return;
        const sysName = btn.dataset.delsys;
        state.project.systems = state.project.systems.filter(s => s !== sysName);
        if (state.project.activeSystem === sysName) state.project.activeSystem = state.project.systems[0];
        refreshProjectUI();
        renderManageSystemsModal();
        triggerAutoSave();
      });

      document.getElementById("btnOpenAreaSetup").addEventListener("click", () => {
        renderAreaSetupLists();
        document.getElementById("modalAreaSetup").classList.remove("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("btnCloseAreaSetup").addEventListener("click", () => {
        refreshProjectUI();
        document.getElementById("modalAreaSetup").classList.add("hidden");
        updateCadCrosshairMode();
      });

      const bindAreaAdd = (btnId, inpId, arrKey, activeKey) => {
        document.getElementById(btnId).addEventListener("click", () => {
          const inp = document.getElementById(inpId);
          const val = toHalfWidthKatakana(inp.value);
          if (!val) return;
          if (!state.project.areas[arrKey].includes(val)) {
            state.project.areas[arrKey].push(val);
          }
          state.project.activeArea[activeKey] = val;
          inp.value = "";
          renderAreaSetupLists();
          refreshProjectUI();
          triggerAutoSave();
        });
      };
      bindAreaAdd("btnAddBuilding", "inputNewBuilding", "buildings", "building");
      bindAreaAdd("btnAddFloor", "inputNewFloor", "floors", "floor");
      bindAreaAdd("btnAddZone", "inputNewZone", "zones", "zone");

      function renderAreaSetupLists() {
        const renderCol = (arr, elId, arrKey, activeKey) => {
          const el = document.getElementById(elId);
          el.innerHTML = arr.map(v => `
            <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border border-slate-800">
              <span>${escapeHtml(v)}</span>
              <button data-delarea="${arrKey}" data-val="${escapeHtml(v)}" data-akey="${activeKey}" class="text-rose-400 hover:text-rose-300">✕</button>
            </div>
          `).join("");
        };
        renderCol(state.project.areas.buildings, "listBuildings", "buildings", "building");
        renderCol(state.project.areas.floors, "listFloors", "floors", "floor");
        renderCol(state.project.areas.zones, "listZones", "zones", "zone");
      }

      document.getElementById("modalAreaSetup").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-delarea]");
        if (!btn) return;
        const { delarea, val, akey } = btn.dataset;
        state.project.areas[delarea] = state.project.areas[delarea].filter(x => x !== val);
        if (state.project.activeArea[akey] === val) state.project.activeArea[akey] = "";
        renderAreaSetupLists();
        refreshProjectUI();
        triggerAutoSave();
      });

      document.getElementById("selectSiteBuilding").addEventListener("change", (e) => {
        state.project.activeArea.building = e.target.value;
        triggerAutoSave();
      });
      document.getElementById("selectSiteFloor").addEventListener("change", (e) => {
        state.project.activeArea.floor = e.target.value;
        triggerAutoSave();
      });
      document.getElementById("selectSiteZone").addEventListener("change", (e) => {
        state.project.activeArea.zone = e.target.value;
        triggerAutoSave();
      });

      document.getElementById("btnOpenMasterCatalog").addEventListener("click", () => {
        document.getElementById("modalMasterCatalog").classList.remove("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("btnCloseMasterCatalog").addEventListener("click", () => {
        editingCatalogId = null;
        document.getElementById("btnAddCatalogRow").textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
        document.getElementById("btnCancelEditCatalogRow").classList.add("hidden");
        document.getElementById("modalMasterCatalog").classList.add("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("selectCatalogCategoryFilter").addEventListener("change", refreshMasterDbUI);
      document.getElementById("selectCountEquipment").addEventListener("change", syncAiEquipmentSelect);

      document.getElementById("btnCancelEditCatalogRow").addEventListener("click", () => {
        editingCatalogId = null;
        ["catInputCategory", "catInputName", "catInputSpec1", "catInputSpec2", "catInputSpec3"].forEach(id => {
          document.getElementById(id).value = "";
        });
        document.getElementById("btnAddCatalogRow").textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
        document.getElementById("btnCancelEditCatalogRow").classList.add("hidden");
        refreshMasterDbUI();
      });

      document.getElementById("btnAddCatalogRow").addEventListener("click", async () => {
        const category = toHalfWidthKatakana(document.getElementById("catInputCategory").value) || "一般";
        const name = toHalfWidthKatakana(document.getElementById("catInputName").value);
        const spec1 = toHalfWidthKatakana(document.getElementById("catInputSpec1").value);
        const spec2 = toHalfWidthKatakana(document.getElementById("catInputSpec2").value);
        const spec3 = toHalfWidthKatakana(document.getElementById("catInputSpec3").value);

        if (!name) {
          showToast("กรุณาระบุชื่ออุปกรณ์ (名称)", "warn");
          return;
        }

        const isDup = state.masterDb.catalog.some(c =>
          c.id !== editingCatalogId &&
          c.category === category && c.name === name &&
          c.spec1 === spec1 && c.spec2 === spec2 && c.spec3 === spec3
        );
        if (isDup) {
          showToast("มีรายการอุปกรณ์และสเปคนี้ในฐานข้อมูลกลางอยู่แล้ว (ข้ามการเพิ่มซ้ำ)", "warn");
          return;
        }

        if (editingCatalogId) {
          const target = state.masterDb.catalog.find(c => c.id === editingCatalogId);
          if (target) {
            target.category = category;
            target.name = name;
            target.spec1 = spec1;
            target.spec2 = spec2;
            target.spec3 = spec3;
          }
          editingCatalogId = null;
          document.getElementById("btnAddCatalogRow").textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
          document.getElementById("btnCancelEditCatalogRow").classList.add("hidden");
          showToast("แก้ไขรายการอุปกรณ์เรียบร้อยแล้ว", "success");
        } else {
          state.masterDb.catalog.push({
            id: `cat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            category, name, spec1, spec2, spec3
          });
          showToast("เพิ่มรายการลงฐานข้อมูลกลางเรียบร้อย (แปลงเป็น 半角カタカナ แล้ว)", "success");
        }

        ["catInputName", "catInputSpec1", "catInputSpec2", "catInputSpec3"].forEach(id => {
          document.getElementById(id).value = "";
        });
        await saveAndSyncMasterDb();
      });

      document.getElementById("masterCatalogTableBody").addEventListener("click", async (e) => {
        const editBtn = e.target.closest("[data-editcat]");
        if (editBtn) {
          const row = state.masterDb.catalog.find(c => c.id === editBtn.dataset.editcat);
          if (!row) return;
          editingCatalogId = row.id;
          document.getElementById("catInputCategory").value = row.category || "";
          document.getElementById("catInputName").value = row.name || "";
          document.getElementById("catInputSpec1").value = row.spec1 || "";
          document.getElementById("catInputSpec2").value = row.spec2 || "";
          document.getElementById("catInputSpec3").value = row.spec3 || "";
          document.getElementById("btnAddCatalogRow").textContent = "💾 บันทึกการแก้ไข";
          document.getElementById("btnCancelEditCatalogRow").classList.remove("hidden");
          refreshMasterDbUI();
          return;
        }

        const delBtn = e.target.closest("[data-delcat]");
        if (!delBtn) return;
        if (editingCatalogId === delBtn.dataset.delcat) {
          editingCatalogId = null;
          document.getElementById("btnAddCatalogRow").textContent = "+ เพิ่มรายการ (ตรวจสอบซ้ำอัตโนมัติ)";
          document.getElementById("btnCancelEditCatalogRow").classList.add("hidden");
        }
        state.masterDb.catalog = state.masterDb.catalog.filter(c => c.id !== delBtn.dataset.delcat);
        await saveAndSyncMasterDb();
      });

      document.getElementById("btnExportCatalogCsv").addEventListener("click", () => {
        const header = ["工種", "名称", "仕様1", "仕様2", "仕様3"];
        const rows = state.masterDb.catalog.map(c => [c.category, c.name, c.spec1, c.spec2, c.spec3]);
        const csvContent = "\uFEFF" + [header, ...rows]
          .map(r => r.map(v => `"${String(v || "").replace(/"/g, '""')}"`).join(","))
          .join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "hiroisho_equipment_catalog.csv";
        a.click();
        URL.revokeObjectURL(url);
      });

      document.getElementById("inputImportCatalogCsv").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        let addedCount = 0;
        for (let i = 0; i < lines.length; i++) {
          const cols = parseCsvLineSafe(lines[i]);
          if (i === 0 && (cols[1] === "名称" || cols[0] === "工種")) continue;
          const [category = "一般", name = "", spec1 = "", spec2 = "", spec3 = ""] = cols;
          if (!name) continue;
          const isDup = state.masterDb.catalog.some(c =>
            c.category === category && c.name === name && c.spec1 === spec1 && c.spec2 === spec2 && c.spec3 === spec3
          );
          if (!isDup) {
            state.masterDb.catalog.push({
              id: `cat_csv_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
              category: category || "一般", name, spec1, spec2, spec3
            });
            addedCount++;
          }
        }
        await saveAndSyncMasterDb();
        showToast(`นำเข้า CSV สำเร็จ (เพิ่มรายการใหม่ ${addedCount} รายการ)`, "success");
        e.target.value = "";
      });

      document.getElementById("btnOpenWireMasterDb").addEventListener("click", () => {
        document.getElementById("modalWireMasterDb").classList.remove("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("btnCloseWireMasterDb").addEventListener("click", () => {
        document.getElementById("modalWireMasterDb").classList.add("hidden");
        updateCadCrosshairMode();
      });

      document.querySelectorAll("[data-quickadd]").forEach(btn => {
        btn.addEventListener("click", () => {
          openQuickAddWireDbModal(btn.dataset.quickadd);
        });
      });
      document.getElementById("btnCloseQuickAddModal").addEventListener("click", closeQuickAddWireDbModal);
      document.getElementById("btnCancelQuickAddModal").addEventListener("click", closeQuickAddWireDbModal);
      document.getElementById("btnConfirmQuickAddModal").addEventListener("click", async () => {
        if (!quickAddTargetField) return;
        const inp = document.getElementById("quickAddModalInput");
        const val = toHalfWidthKatakana(inp.value);
        if (!val) {
          showToast("กรุณาระบุชื่อรายการก่อน", "warn");
          return;
        }
        const field = quickAddTargetField;
        if (!state.masterDb[field].includes(val)) {
          state.masterDb[field].push(val);
          await saveAndSyncMasterDb();
        }
        const selectMap = {
          wireTypes: "selectWireType",
          wireSizes: "selectWireSize",
          conduitTypes: "selectConduitType",
          rackSpecs: "selectRackSpec",
          rackFittings: "selectRackFitting"
        };
        const targetSel = document.getElementById(selectMap[field]);
        if (targetSel) targetSel.value = val;
        closeQuickAddWireDbModal();
        showToast(`เพิ่ม "${val}" และเลือกใช้งานทันที`, "success");
      });
      document.getElementById("quickAddModalInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          document.getElementById("btnConfirmQuickAddModal").click();
        }
      });

      document.querySelectorAll("[data-addwiredb]").forEach(btn => {
        btn.addEventListener("click", async () => {
          const field = btn.dataset.addwiredb;
          const inpMap = {
            wireTypes: "inputNewWireTypeDb",
            wireSizes: "inputNewWireSizeDb",
            conduitTypes: "inputNewConduitTypeDb"
          };
          const inp = document.getElementById(inpMap[field]);
          const val = toHalfWidthKatakana(inp.value);
          if (!val) return;
          if (!state.masterDb[field].includes(val)) {
            state.masterDb[field].push(val);
            await saveAndSyncMasterDb();
          } else {
            showToast("มีรายการนี้อยู่แล้ว (ป้องกันการซ้ำ)", "warn");
          }
          inp.value = "";
        });
      });

      document.getElementById("btnExportWireDbCsv").addEventListener("click", () => {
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
        const csvContent = "\uFEFF" + rows
          .map(r => r.map(v => `"${String(v || "").replace(/"/g, '""')}"`).join(","))
          .join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "hiroisho_wire_conduit_db.csv";
        a.click();
        URL.revokeObjectURL(url);
      });

      document.getElementById("inputImportWireDbCsv").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        let added = 0;
        for (let i = 0; i < lines.length; i++) {
          const cols = parseCsvLineSafe(lines[i]);
          if (i === 0 && (cols[0] === "電線種別" || cols[1] === "サイズ")) continue;
          const [wt = "", ws = "", ct = ""] = cols;
          if (wt && !state.masterDb.wireTypes.includes(wt)) { state.masterDb.wireTypes.push(wt); added++; }
          if (ws && !state.masterDb.wireSizes.includes(ws)) { state.masterDb.wireSizes.push(ws); added++; }
          if (ct && !state.masterDb.conduitTypes.includes(ct)) { state.masterDb.conduitTypes.push(ct); added++; }
        }
        await saveAndSyncMasterDb();
        showToast(`นำเข้า CSV สาย/ท่อ สำเร็จ (เพิ่มใหม่ ${added} รายการ)`, "success");
        e.target.value = "";
      });

      document.getElementById("btnOpenRackMasterDb").addEventListener("click", () => {
        document.getElementById("modalRackMasterDb").classList.remove("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("btnCloseRackMasterDb").addEventListener("click", () => {
        editingRackSpecOldVal = null;
        editingRackFittingOldVal = null;
        document.getElementById("inputNewRackSpecDb").value = "";
        document.getElementById("inputNewRackFittingDb").value = "";
        document.getElementById("btnCancelEditRackSpec").classList.add("hidden");
        document.getElementById("btnCancelEditRackFitting").classList.add("hidden");
        document.getElementById("btnSaveRackSpecDb").textContent = "+";
        document.getElementById("btnSaveRackFittingDb").textContent = "+";
        document.getElementById("modalRackMasterDb").classList.add("hidden");
        updateCadCrosshairMode();
      });

      document.getElementById("btnSaveRackSpecDb").addEventListener("click", async () => {
        const inp = document.getElementById("inputNewRackSpecDb");
        const val = toHalfWidthKatakana(inp.value);
        if (!val) return;

        if (editingRackSpecOldVal) {
          const idx = state.masterDb.rackSpecs.indexOf(editingRackSpecOldVal);
          if (idx >= 0) {
            const existsOther = state.masterDb.rackSpecs.some((x, i) => x === val && i !== idx);
            if (existsOther) {
              showToast("มีชื่อรางนี้อยู่แล้ว", "warn");
              return;
            }
            state.masterDb.rackSpecs[idx] = val;
          }
          editingRackSpecOldVal = null;
          document.getElementById("btnCancelEditRackSpec").classList.add("hidden");
          document.getElementById("btnSaveRackSpecDb").textContent = "+";
          showToast("แก้ไขชื่อ/ขนาดรางเรียบร้อยแล้ว", "success");
        } else {
          if (!state.masterDb.rackSpecs.includes(val)) {
            state.masterDb.rackSpecs.push(val);
          } else {
            showToast("มีรายการรางนี้อยู่แล้ว (ป้องกันการซ้ำ)", "warn");
          }
        }
        inp.value = "";
        await saveAndSyncMasterDb();
      });

      document.getElementById("btnCancelEditRackSpec").addEventListener("click", () => {
        editingRackSpecOldVal = null;
        document.getElementById("inputNewRackSpecDb").value = "";
        document.getElementById("btnCancelEditRackSpec").classList.add("hidden");
        document.getElementById("btnSaveRackSpecDb").textContent = "+";
      });

      document.getElementById("btnSaveRackFittingDb").addEventListener("click", async () => {
        const inp = document.getElementById("inputNewRackFittingDb");
        const val = toHalfWidthKatakana(inp.value);
        if (!val) return;

        if (editingRackFittingOldVal) {
          const idx = state.masterDb.rackFittings.indexOf(editingRackFittingOldVal);
          if (idx >= 0) {
            const existsOther = state.masterDb.rackFittings.some((x, i) => x === val && i !== idx);
            if (existsOther) {
              showToast("มีชื่อข้อต่อรางนี้อยู่แล้ว", "warn");
              return;
            }
            state.masterDb.rackFittings[idx] = val;
          }
          editingRackFittingOldVal = null;
          document.getElementById("btnCancelEditRackFitting").classList.add("hidden");
          document.getElementById("btnSaveRackFittingDb").textContent = "+";
          showToast("แก้ไขชื่อข้อต่อรางเรียบร้อยแล้ว", "success");
        } else {
          if (!state.masterDb.rackFittings.includes(val)) {
            state.masterDb.rackFittings.push(val);
          } else {
            showToast("มีรายการข้อต่อรางนี้อยู่แล้ว (ป้องกันการซ้ำ)", "warn");
          }
        }
        inp.value = "";
        await saveAndSyncMasterDb();
      });

      document.getElementById("btnCancelEditRackFitting").addEventListener("click", () => {
        editingRackFittingOldVal = null;
        document.getElementById("inputNewRackFittingDb").value = "";
        document.getElementById("btnCancelEditRackFitting").classList.add("hidden");
        document.getElementById("btnSaveRackFittingDb").textContent = "+";
      });

      document.getElementById("btnExportRackDbCsv").addEventListener("click", () => {
        const maxLen = Math.max(state.masterDb.rackSpecs.length, state.masterDb.rackFittings.length);
        const rows = [["ラック種別・幅", "継手・フィッティング"]];
        for (let i = 0; i < maxLen; i++) {
          rows.push([
            state.masterDb.rackSpecs[i] || "",
            state.masterDb.rackFittings[i] || ""
          ]);
        }
        const csvContent = "\uFEFF" + rows
          .map(r => r.map(v => `"${String(v || "").replace(/"/g, '""')}"`).join(","))
          .join("\n");
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "hiroisho_cable_rack_db.csv";
        a.click();
        URL.revokeObjectURL(url);
      });

      document.getElementById("inputImportRackDbCsv").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        let added = 0;
        for (let i = 0; i < lines.length; i++) {
          const cols = parseCsvLineSafe(lines[i]);
          if (i === 0 && (cols[0].includes("ラック") || cols[1]?.includes("継手"))) continue;
          const [spec = "", fit = ""] = cols;
          if (spec && !state.masterDb.rackSpecs.includes(spec)) { state.masterDb.rackSpecs.push(spec); added++; }
          if (fit && !state.masterDb.rackFittings.includes(fit)) { state.masterDb.rackFittings.push(fit); added++; }
        }
        await saveAndSyncMasterDb();
        showToast(`นำเข้า CSV ราง/ข้อต่อ สำเร็จ (เพิ่มใหม่ ${added} รายการ)`, "success");
        e.target.value = "";
      });

      const handleDbItemAction = async (e) => {
        const editBtn = e.target.closest("[data-editrackdb]");
        if (editBtn) {
          const field = editBtn.dataset.editrackdb;
          const oldVal = editBtn.dataset.val;
          if (field === "rackSpecs") {
            editingRackSpecOldVal = oldVal;
            document.getElementById("inputNewRackSpecDb").value = oldVal;
            document.getElementById("btnCancelEditRackSpec").classList.remove("hidden");
            document.getElementById("btnSaveRackSpecDb").textContent = "💾";
          } else if (field === "rackFittings") {
            editingRackFittingOldVal = oldVal;
            document.getElementById("inputNewRackFittingDb").value = oldVal;
            document.getElementById("btnCancelEditRackFitting").classList.remove("hidden");
            document.getElementById("btnSaveRackFittingDb").textContent = "💾";
          }
          return;
        }

        const delBtn = e.target.closest("[data-delwiredb]");
        if (!delBtn) return;
        const field = delBtn.dataset.delwiredb;
        const val = delBtn.dataset.val;
        state.masterDb[field] = state.masterDb[field].filter(x => x !== val);
        await saveAndSyncMasterDb();
      };
      document.getElementById("modalWireMasterDb").addEventListener("click", handleDbItemAction);
      document.getElementById("modalRackMasterDb").addEventListener("click", handleDbItemAction);

      document.getElementById("selectWiringMethod").addEventListener("change", () => {
        updateConduitAutoDefaults();
      });
      document.getElementById("selectConduitMethod").addEventListener("change", () => {
        updateConduitAutoDefaults();
      });
      document.getElementById("selectConduitType").addEventListener("change", () => {
        updateConduitAutoDefaults();
      });
      document.getElementById("inputConduitCount").addEventListener("change", () => {
        updateConduitAutoDefaults();
      });

      document.getElementById("btnOpenHiroisho").addEventListener("click", openHiroishoModal);
      document.getElementById("btnCloseHiroisho").addEventListener("click", () => {
        document.getElementById("modalHiroisho").classList.add("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("selectHiroishoSystemFilter").addEventListener("change", (e) => {
        renderHiroishoTables(e.target.value);
      });
      document.getElementById("btnExportExcelHiroisho").addEventListener("click", exportHiroishoExcel);
      document.getElementById("btnExportNonFlattenPdf").addEventListener("click", exportNonFlattenPdf);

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

      document.getElementById("btnAddNewSystemTag").addEventListener("click", () => {
        const inp = document.getElementById("newSystemNameInput");
        const val = toHalfWidthKatakana(inp.value);
        if (!val) return;
        if (!draftNewSystems.includes(val)) draftNewSystems.push(val);
        inp.value = "";
        renderDraftSystemChips();
      });
      document.getElementById("newProjectSystemsChips").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-rmdraftsys]");
        if (!btn) return;
        draftNewSystems.splice(Number(btn.dataset.rmdraftsys), 1);
        renderDraftSystemChips();
      });

      document.getElementById("btnCreateProjectSubmit").addEventListener("click", async () => {
        const name = document.getElementById("newProjectNameInput").value.trim() || `โครงการ_${new Date().toLocaleDateString("th-TH")}`;
        const password = document.getElementById("newProjectPasswordInput").value;
        const systems = draftNewSystems.length > 0 ? [...draftNewSystems] : ["強電"];

        await loadProjectIntoWorkspace({
          id: `proj_${Date.now()}`,
          name,
          password,
          systems,
          activeSystem: systems[0],
          areas: { buildings: [], floors: [], zones: [] },
          activeArea: { building: "", floor: "", zone: "" },
          pdfs: [],
          activePdfId: null,
          activePage: 1,
          items: []
        });
        await saveProjectToLocalHistory();
        if (state.roomId && fbDb) await syncRoomMetadata();
        showToast(`สร้างโครงการ "${name}" สำเร็จ`, "success");
      });

      document.getElementById("btnSaveProjectJson").addEventListener("click", async () => {
        await saveProjectToLocalHistory();
        const payload = buildProjectExportPayload();
        const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${state.project.name || "project"}.hiroisho.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast(`บันทึกโปรเจกต์ "${state.project.name}" และดาวน์โหลดไฟล์สำรองเรียบร้อย`, "success");
      });

      document.getElementById("inputImportProjectJson").addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          const projData = parsed.project || parsed;
          if (parsed.masterDb) {
            if (Array.isArray(parsed.masterDb.catalog)) state.masterDb.catalog = parsed.masterDb.catalog;
            if (Array.isArray(parsed.masterDb.wireTypes)) state.masterDb.wireTypes = parsed.masterDb.wireTypes;
            if (Array.isArray(parsed.masterDb.wireSizes)) state.masterDb.wireSizes = parsed.masterDb.wireSizes;
            if (Array.isArray(parsed.masterDb.conduitTypes)) state.masterDb.conduitTypes = parsed.masterDb.conduitTypes;
            if (Array.isArray(parsed.masterDb.rackSpecs)) state.masterDb.rackSpecs = parsed.masterDb.rackSpecs;
            if (Array.isArray(parsed.masterDb.rackFittings)) state.masterDb.rackFittings = parsed.masterDb.rackFittings;
            await saveAndSyncMasterDb();
          }
          await loadProjectIntoWorkspace(projData);
          await saveProjectToLocalHistory();
          showToast(`นำเข้าโปรเจกต์ "${projData.name}" สำเร็จ`, "success");
        } catch (err) {
          showToast("ไฟล์โปรเจกต์ไม่ถูกต้อง: " + err.message, "error");
        }
        e.target.value = "";
      });

      document.getElementById("savedProjectsTableBody").addEventListener("click", async (e) => {
        const openBtn = e.target.closest("[data-openproj]");
        if (openBtn) {
          const list = await getSavedProjectsList();
          const found = list.find(p => p.id === openBtn.dataset.openproj);
          if (found) {
            await loadProjectIntoWorkspace(found);
            showToast(`เปิดโครงการ "${found.name}" แล้ว`, "success");
          }
          return;
        }
        const delBtn = e.target.closest("[data-delproj]");
        if (delBtn) {
          const list = await getSavedProjectsList();
          const target = list.find(p => p.id === delBtn.dataset.delproj);
          if (!target) return;
          openConfirmOrPasswordModal({
            title: "ยืนยันการลบโครงการ",
            desc: target.password
              ? `โครงการ "${target.name}" มีการตั้งรหัสผ่านป้องกันการลบ กรุณากรอกรหัสผ่านเพื่อยืนยัน`
              : `ต้องการลบโครงการ "${target.name}" ออกจากรายการที่เซฟไว้ในเครื่องใช่หรือไม่?`,
            requirePassword: Boolean(target.password),
            expectedPassword: target.password || "",
            onConfirm: async () => {
              await deleteProjectFromIDB(target.id);
              await renderSavedProjectsTable();
              showToast(`ลบโครงการ "${target.name}" แล้ว`, "info");
            }
          });
        }
      });

      document.getElementById("btnToggleGDriveConfig").addEventListener("click", () => {
        document.getElementById("gdriveConfigPanel").classList.toggle("hidden");
        updateGDriveUIState();
      });
      document.getElementById("btnSaveGDriveConfig").addEventListener("click", () => {
        const cid = document.getElementById("inputGDriveClientId").value;
        const fid = document.getElementById("inputGDriveFolderId").value;
        saveGDriveConfig(cid, fid);
        document.getElementById("gdriveConfigPanel").classList.add("hidden");
        updateGDriveUIState();
        showToast("บันทึกการตั้งค่า Google Drive เรียบร้อยแล้ว", "success");
      });
      document.getElementById("btnConnectGoogleDrive").addEventListener("click", () => connectGoogleDrive(false));
      document.getElementById("btnRefreshGDriveProjects").addEventListener("click", () => listGoogleDriveProjects());
      document.getElementById("btnSaveCurrentToGDrive").addEventListener("click", () => saveCurrentProjectToGoogleDrive(true));
      document.getElementById("btnSaveGoogleDriveHeader").addEventListener("click", () => saveCurrentProjectToGoogleDrive(true));
      document.getElementById("gdriveProjectsTableBody").addEventListener("click", async (e) => {
        const openBtn = e.target.closest("[data-opendrive]");
        if (openBtn) {
          await loadProjectFromGoogleDrive(openBtn.dataset.opendrive, openBtn.dataset.drivename);
          return;
        }
        const delBtn = e.target.closest("[data-deldrive]");
        if (delBtn) {
          await deleteProjectFromGoogleDrive(delBtn.dataset.deldrive, delBtn.dataset.drivename);
        }
      });

      document.getElementById("btnStartupJoinRoom").addEventListener("click", async () => {
        const uName = document.getElementById("startupJoinUserNameInput").value.trim();
        const rCode = document.getElementById("startupJoinRoomCodeInput").value.trim();
        await joinRoomByCode(rCode, uName);
      });

      document.getElementById("btnOpenCollab").addEventListener("click", () => {
        renderCollabRoomUI();
        document.getElementById("modalCollab").classList.remove("hidden");
        updateCadCrosshairMode();
        initFirebase();
      });
      document.getElementById("btnCloseCollab").addEventListener("click", () => {
        document.getElementById("modalCollab").classList.add("hidden");
        updateCadCrosshairMode();
      });
      document.getElementById("btnCreateHostRoom").addEventListener("click", createHostRoom);
      document.getElementById("btnJoinRoom").addEventListener("click", async () => {
        const uName = document.getElementById("collabUserNameInput").value.trim();
        const rCode = document.getElementById("joinRoomCodeInput").value.trim();
        await joinRoomByCode(rCode, uName);
      });
      document.getElementById("collabUserNameInput").addEventListener("change", async (e) => {
        const newName = e.target.value.trim();
        if (!newName) return;
        state.userName = newName;
        localStorage.setItem("hiroisho_username", newName);
        if (state.roomId) {
          await registerMemberPresence(state.roomId, state.isHost ? "host" : "member");
        }
      });
      document.getElementById("btnCopyRoomCode").addEventListener("click", async () => {
        if (!state.roomId) return;
        const ok = await copyTextToClipboard(state.roomId);
        showToast(ok ? `คัดลอกรหัสห้อง ${state.roomId} แล้ว` : `รหัสห้องคือ ${state.roomId}`, ok ? "success" : "info");
      });
      document.getElementById("btnCopyRoomLink").addEventListener("click", async () => {
        if (!state.roomId) return;
        const linkStr = buildRoomShareUrl(state.roomId);
        const linkInp = document.getElementById("activeRoomLinkInput");
        if (linkInp) {
          linkInp.value = linkStr;
          linkInp.select();
        }
        const ok = await copyTextToClipboard(linkStr);
        showToast(ok ? "คัดลอกลิงก์แชร์ห้องทำงานร่วมกันแล้ว" : "เลือกข้อความลิงก์ในช่องเพื่อคัดลอก", ok ? "success" : "info");
      });
      document.getElementById("btnCloseOrLeaveRoom").addEventListener("click", closeOrLeaveRoom);

      document.getElementById("btnSaveFirebaseConfig").addEventListener("click", async () => {
        try {
          const parsed = JSON.parse(document.getElementById("firebaseConfigTextarea").value);
          localStorage.setItem("hiroisho_firebase_config", JSON.stringify(parsed));
          fbInitPromise = null;
          await initFirebase(parsed);
          showToast("บันทึกและเชื่อมต่อ Firebase Config ใหม่แล้ว", "success");
        } catch (err) {
          showToast("รูปแบบ JSON ของ Firebase Config ไม่ถูกต้อง", "error");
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

      // Enter key convenience for quick input fields
      const bindEnterClick = (inpId, btnId) => {
        document.getElementById(inpId)?.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            document.getElementById(btnId)?.click();
          }
        });
      };
      bindEnterClick("newSystemNameInput", "btnAddNewSystemTag");
      bindEnterClick("inputAddSystemLater", "btnAddSystemLater");
      bindEnterClick("inputNewBuilding", "btnAddBuilding");
      bindEnterClick("inputNewFloor", "btnAddFloor");
      bindEnterClick("inputNewZone", "btnAddZone");
      bindEnterClick("inputNewRackSpecDb", "btnSaveRackSpecDb");
      bindEnterClick("inputNewRackFittingDb", "btnSaveRackFittingDb");
      bindEnterClick("joinRoomCodeInput", "btnJoinRoom");
      bindEnterClick("startupJoinRoomCodeInput", "btnStartupJoinRoom");
    }

    // ==================== 15. APPLICATION BOOTSTRAP ====================
    (async function bootstrap() {
      lucide.createIcons();
      syncInputModeUI();
      renderFavoriteColors();
      renderDraftSystemChips();
      loadLocalMasterDb();
      updateConduitAutoDefaults();
      renderConfirmedWirePresetBox();
      renderExtraWireBundleList();
      await renderSavedProjectsTable();
      updateGDriveUIState();
      refreshProjectUI();
      bindUiEvents();

      const urlParams = new URLSearchParams(window.location.search);
      const roomParam = urlParams.get("room");
      if (roomParam) {
        const cleanRoomCode = roomParam.trim().toUpperCase();
        state.pendingRoomJoinCode = cleanRoomCode;
        document.getElementById("startupJoinRoomCodeInput").value = cleanRoomCode;
        document.getElementById("joinRoomCodeInput").value = cleanRoomCode;
        document.getElementById("startupJoinUserNameInput").value = state.userName;
        document.getElementById("collabUserNameInput").value = state.userName;
      }

      window.addEventListener("resize", () => {
        if (getActivePdf()) {
          applyCanvasTransform();
        }
      });

      initFirebase();
    })();
