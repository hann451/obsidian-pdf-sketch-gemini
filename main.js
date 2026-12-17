const {
  Component,
  FuzzySuggestModal,
  ItemView,
  MarkdownRenderer,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  TFolder,
  TextFileView,
  loadPdfJs,
  requestUrl,
  setIcon,
} = require("obsidian");

const VIEW_TYPE_GOODNOTES = "pdf-sketch-goodnotes-view";
const VIEW_TYPE_INK_INDEX = "pdf-sketch-ink-index-view";
const HANDNOTE_EXT = "handnote";
const TEMPLATE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "webp", "svg"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "svg", "gif"];
const PDF_INK_MAX_CANVAS_PIXELS = 4200000;
const PDF_ZOOM_SETTLE_MS = 200;
const PDF_VIEWPORT_BUFFER_SCREENS = 1.5;
const PDF_SCROLL_SETTLE_MS = 150;
const PDF_SCROLL_RENDER_BUDGET_PAGES = 1;
const PDF_ACTIVE_STAGED_BACKING = true; // false に戻すと表示範囲内の全 active をフル確保
const PDF_ACTIVE_PLACEHOLDER_SIZE = 1;

const DEFAULT_COLOR_SETS = [
  {
    id: "standard",
    name: "標準セット",
    colors: ["#111111", "#d93025", "#1a73e8", "#188038", "#e37400", "#8430ce"],
  },
  {
    id: "lecture",
    name: "講義・論文用",
    colors: ["#1f2937", "#b91c1c", "#1d4ed8", "#047857", "#b45309", "#6d28d9"],
  },
  {
    id: "pastel",
    name: "暗記・パステル",
    colors: ["#f97316", "#ec4899", "#10b981", "#06b6d4", "#8b5cf6", "#64748b"],
  },
];

const DEFAULT_HIGHLIGHT_COLORS = [
  "#facc15",
  "#f472b6",
  "#4ade80",
  "#38bdf8",
  "#fb923c",
  "#c084fc",
];

const DOCK_DEFAULT_INSETS = {
  right: 10,
  bottom: 14,
  left: 4,
  top: 172,
};
const DOCK_INSET_MIN_PX = 4;
const DOCK_INSET_MAX_RATIO = 0.4;

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  noteFolder: "PDF Notes",
  a4NoteFolder: "A4 Notes",
  templateFolder: "PDF Templates",
  customTemplatePaths: [],
  penColorSets: DEFAULT_COLOR_SETS,
  activePenColorSetId: "standard",
  highlightColors: DEFAULT_HIGHLIGHT_COLORS,
  tapeColor: "#ffd66e",
  dynamicStrokeFeel: true,
  includeFullPdfByDefault: true,
  dockPosition: "top",
  dockOffsets: {
    right: { along: 0.5, inset: DOCK_DEFAULT_INSETS.right },
    bottom: { along: 0.5, inset: DOCK_DEFAULT_INSETS.bottom },
    left: { along: 0.5, inset: DOCK_DEFAULT_INSETS.left },
    top: { along: 0.5, inset: DOCK_DEFAULT_INSETS.top },
  },
  dockCompact: false,
  dockHiddenTools: [],
  // v0.7.5 T4: 辺ごとに「畳んだ時の寄せ先」を反対端へ切り替える (false=既定端 / true=反対端)
  dockCollapseOpposite: { right: false, left: false, top: false, bottom: false },
  dockCollapseNoticeShown: false,
  dockEditNoticeShown: false,
  dockInkModeNoticeShown: false,
  dockTapeNoticeShown: false,
  uploadedPdfCache: {},
  deviceMode: "auto",
};

const DEVICE_MODES = ["auto", "edit", "viewer"];
const VIEWER_MIN_EDIT_SCREEN_PX = 600;

function normalizeDeviceMode(value) {
  return value === "edit" || value === "viewer" || value === "auto" ? value : "auto";
}

// v0.10.0: 端末モード解決（純関数）
function resolveDeviceMode(setting, env) {
  if (setting === "edit" || setting === "viewer") {
    return setting;
  }
  const e = env && typeof env === "object" ? env : {};
  const touchPoints = Number(e.maxTouchPoints);
  if (!Number.isFinite(touchPoints) || touchPoints <= 0) {
    return "viewer";
  }
  const rawDim = e.minScreenDimension;
  const hasDim =
    rawDim !== null &&
    rawDim !== undefined &&
    rawDim !== "" &&
    Number.isFinite(Number(rawDim)) &&
    Number(rawDim) > 0;
  if (!hasDim) {
    return "edit";
  }
  return Number(rawDim) >= VIEWER_MIN_EDIT_SCREEN_PX ? "edit" : "viewer";
}

const DOCK_POSITIONS = ["right", "bottom", "left", "top"];
const DOCK_POSITION_LABELS = {
  right: "右",
  bottom: "下",
  left: "左",
  top: "上",
};
const DOCK_SNAP_HYSTERESIS_PX = 60;
const DOCK_SNAP_START_KEEP_PX = 80;
const DOCK_SNAP_CROSS_GATE_MAX_PX = 120;
const DOCK_SNAP_CROSS_GATE_RATIO = 0.3;
const DOCK_SNAP_CROSS_GATE_RELAX_PX = 24;
const DOCK_SNAP_CROSS_POINTER_ZONE_PX = 48;
const DOCK_DRAG_THRESHOLD_PX = 6;
const DOCK_DRAG_THRESHOLD_TOUCH_PX = 10;
const DOCK_POS_TAP_CLICK_IGNORE_MS = 600;
const DOCK_POS_DRAG_CLICK_SUPPRESS_MS = 400;
const DOCK_POS_EVENT_LOG_MAX = 12;

function shouldCloseOnPointerDown({ isOpen, path, insideEls = [], ownerEl = null } = {}) {
  if (!isOpen) return false;
  const list = Array.isArray(path) ? path : [];
  const inside = Array.isArray(insideEls) ? insideEls : [];
  if (inside.some((el) => el && list.includes(el))) return false;
  if (ownerEl && list.includes(ownerEl)) return false;
  return true;
}

function getPointerEventPath(e) {
  if (!e) return [];
  if (typeof e.composedPath === "function") {
    try {
      const p = e.composedPath();
      if (Array.isArray(p) && p.length > 0) return p;
    } catch (_) {}
  }
  const path = [];
  let cur = e.target || null;
  while (cur) {
    path.push(cur);
    cur = cur.parentNode || cur.parentElement || null;
  }
  return path;
}

function resolveNearestDockEdge(
  x,
  y,
  viewportWidth,
  viewportHeight,
  currentEdge = null,
  hysteresis = DOCK_SNAP_HYSTERESIS_PX
) {
  const fallback = DOCK_POSITIONS.includes(currentEdge) ? currentEdge : "top";
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(vw) ||
    !Number.isFinite(vh) ||
    vw <= 0 ||
    vh <= 0
  ) {
    return fallback;
  }
  const cx = Math.min(vw, Math.max(0, x));
  const cy = Math.min(vh, Math.max(0, y));
  const margin = Number.isFinite(hysteresis) && hysteresis > 0 ? hysteresis : 0;
  const dists = {
    top: cy,
    bottom: vh - cy,
    left: cx,
    right: vw - cx,
  };
  let bestEdge = DOCK_POSITIONS[0];
  let bestDist = dists[bestEdge];
  for (let i = 1; i < DOCK_POSITIONS.length; i++) {
    const edge = DOCK_POSITIONS[i];
    if (dists[edge] < bestDist) {
      bestDist = dists[edge];
      bestEdge = edge;
    }
  }
  if (DOCK_POSITIONS.includes(currentEdge) && dists[currentEdge] - bestDist <= margin) {
    return currentEdge;
  }
  return bestEdge;
}

function resolveDockDragSnap(
  x,
  y,
  viewportWidth,
  viewportHeight,
  startEdge,
  currentEdge = startEdge,
  startEdgeProtected = true,
  hysteresis = DOCK_SNAP_HYSTERESIS_PX,
  startKeep = DOCK_SNAP_START_KEEP_PX,
  options = null
) {
  const validStart = DOCK_POSITIONS.includes(startEdge) ? startEdge : null;
  const fallback = DOCK_POSITIONS.includes(currentEdge)
    ? currentEdge
    : validStart || "top";
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(vw) ||
    !Number.isFinite(vh) ||
    vw <= 0 ||
    vh <= 0
  ) {
    return { snapEdge: fallback, startEdgeProtected: Boolean(startEdgeProtected) };
  }
  const cx = Math.min(vw, Math.max(0, x));
  const cy = Math.min(vh, Math.max(0, y));
  const margin = Number.isFinite(hysteresis) && hysteresis > 0 ? hysteresis : 0;
  if (!validStart) {
    const nextEdge = resolveNearestDockEdge(cx, cy, vw, vh, fallback, margin);
    return { snapEdge: nextEdge, startEdgeProtected: false };
  }
  const opts = options && typeof options === "object" ? options : null;
  const isHorizontalStart = validStart === "top" || validStart === "bottom";
  const parallelEdges = isHorizontalStart ? ["bottom", "top"] : ["right", "left"];
  const crossEdges = isHorizontalStart ? ["right", "left"] : ["bottom", "top"];
  const shortDistA = isHorizontalStart ? cy : cx;
  const shortDistB = isHorizontalStart ? vh - cy : vw - cx;
  const parallelDist = Math.min(shortDistA, shortDistB);
  const baseGate = Math.min(
    DOCK_SNAP_CROSS_GATE_MAX_PX,
    Math.min(vw, vh) * DOCK_SNAP_CROSS_GATE_RATIO
  );
  const gateThreshold = crossEdges.includes(fallback)
    ? Math.max(0, baseGate - DOCK_SNAP_CROSS_GATE_RELAX_PX)
    : baseGate;
  const crossAllowed = parallelDist >= gateThreshold;

  let nextEdge;
  if (crossAllowed) {
    let evalX = cx;
    let evalY = cy;
    if (isHorizontalStart) {
      const pointerX = opts && Number.isFinite(opts.pointerX) ? opts.pointerX : NaN;
      const rawX = opts && Number.isFinite(opts.rawCenterX) ? opts.rawCenterX : cx;
      const usePointer =
        Number.isFinite(pointerX) &&
        (pointerX <= DOCK_SNAP_CROSS_POINTER_ZONE_PX ||
          vw - pointerX <= DOCK_SNAP_CROSS_POINTER_ZONE_PX);
      evalX = Math.min(vw, Math.max(0, usePointer ? pointerX : rawX));
    } else {
      const pointerY = opts && Number.isFinite(opts.pointerY) ? opts.pointerY : NaN;
      const rawY = opts && Number.isFinite(opts.rawCenterY) ? opts.rawCenterY : cy;
      const usePointer =
        Number.isFinite(pointerY) &&
        (pointerY <= DOCK_SNAP_CROSS_POINTER_ZONE_PX ||
          vh - pointerY <= DOCK_SNAP_CROSS_POINTER_ZONE_PX);
      evalY = Math.min(vh, Math.max(0, usePointer ? pointerY : rawY));
    }
    nextEdge = resolveNearestDockEdge(evalX, evalY, vw, vh, fallback, margin);
  } else {
    const parallelDists = isHorizontalStart
      ? { top: cy, bottom: vh - cy }
      : { left: cx, right: vw - cx };
    const edgeA = parallelEdges[0];
    const edgeB = parallelEdges[1];
    const bestEdge = parallelDists[edgeA] <= parallelDists[edgeB] ? edgeA : edgeB;
    const bestDist = parallelDists[bestEdge];
    if (parallelEdges.includes(fallback) && parallelDists[fallback] - bestDist <= margin) {
      nextEdge = fallback;
    } else {
      nextEdge = bestEdge;
    }
  }

  if (startEdgeProtected && fallback === validStart) {
    if (nextEdge === validStart) {
      return { snapEdge: validStart, startEdgeProtected: true };
    }
    const startDist =
      validStart === "top"
        ? cy
        : validStart === "bottom"
          ? vh - cy
          : validStart === "left"
            ? cx
            : vw - cx;
    const keepBand =
      Number.isFinite(startKeep) && startKeep > 0
        ? Math.min(startKeep, Math.min(vw, vh) * 0.25)
        : 0;
    if (startDist <= keepBand) {
      return { snapEdge: validStart, startEdgeProtected: true };
    }
    return { snapEdge: nextEdge, startEdgeProtected: false };
  }
  return { snapEdge: nextEdge, startEdgeProtected: false };
}

function clampDockInset(inset, viewportWidth, viewportHeight, fallback = DOCK_INSET_MIN_PX) {
  const base = Number.isFinite(inset) ? inset : fallback;
  const rounded = Number.isFinite(base) ? Math.round(base) : DOCK_INSET_MIN_PX;
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    return Math.max(DOCK_INSET_MIN_PX, rounded);
  }
  const maxInset = Math.max(
    DOCK_INSET_MIN_PX,
    Math.floor(Math.min(vw, vh) * DOCK_INSET_MAX_RATIO)
  );
  return Math.min(maxInset, Math.max(DOCK_INSET_MIN_PX, rounded));
}

function resolveDockDragInset(
  targetEdge,
  state,
  clientX,
  clientY,
  viewportWidth,
  viewportHeight
) {
  const edge = DOCK_POSITIONS.includes(targetEdge) ? targetEdge : "top";
  const fallback = DOCK_DEFAULT_INSETS[edge];
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !Number.isFinite(vw) ||
    !Number.isFinite(vh) ||
    vw <= 0 ||
    vh <= 0
  ) {
    return clampDockInset(fallback, vw, vh, fallback);
  }
  const startEdge = DOCK_POSITIONS.includes(state?.pos) ? state.pos : edge;
  const startHorizontal = startEdge === "top" || startEdge === "bottom";
  const targetHorizontal = edge === "top" || edge === "bottom";
  const sameAxis = startHorizontal === targetHorizontal;
  const dx = Number.isFinite(state?.startX) ? clientX - state.startX : 0;
  const dy = Number.isFinite(state?.startY) ? clientY - state.startY : 0;
  const width = Number.isFinite(state?.width) && state.width > 0 ? state.width : 0;
  const height = Number.isFinite(state?.height) && state.height > 0 ? state.height : 0;
  let rawInset;
  if (sameAxis && Number.isFinite(state?.startLeft) && Number.isFinite(state?.startTop)) {
    if (edge === "top") {
      rawInset = state.startTop + dy;
    } else if (edge === "bottom") {
      rawInset = vh - (state.startTop + dy + height);
    } else if (edge === "left") {
      rawInset = state.startLeft + dx;
    } else {
      rawInset = vw - (state.startLeft + dx + width);
    }
  } else {
    const thickness = startHorizontal ? height : width;
    if (edge === "top") {
      rawInset = clientY - thickness / 2;
    } else if (edge === "bottom") {
      rawInset = vh - clientY - thickness / 2;
    } else if (edge === "left") {
      rawInset = clientX - thickness / 2;
    } else {
      rawInset = vw - clientX - thickness / 2;
    }
  }
  return clampDockInset(rawInset, vw, vh, fallback);
}
const DOCK_TOOLS = [
  { id: "mode", label: "編集 / ロック" },
  { id: "scroll", label: "自動 / 閲覧 / 描画" },
  { id: "pen", label: "ペン" },
  { id: "highlight", label: "蛍光" },
  { id: "eraser", label: "消しゴム" },
  { id: "shape", label: "図形" },
  { id: "text", label: "テキスト" },
  { id: "stamp", label: "要素" },
  { id: "laser", label: "レーザー" },
  { id: "tape", label: "テープ" },
  { id: "lasso", label: "投げ縄" },
  { id: "image", label: "画像" },
  { id: "crop", label: "切抜AI" },
  { id: "index", label: "一覧" },
  { id: "new", label: "新規ノート" },
];
const DOCK_TOOL_IDS = DOCK_TOOLS.map((tool) => tool.id);
const DOCK_MODE_LABEL = Object.freeze({ edit: "編集", locked: "ロック" });
const SETTING_SAVE_DEBOUNCE_MS = 300;

// v0.7.5 T3: 自プラグインのモーダル目印クラス（ドック自動非表示の除外判定に使う）
const OWN_MODAL_CLASS = "pdf-sketch-own-modal";
function markOwnModalClass(Cls) {
  const origOpen = Cls.prototype.open;
  Cls.prototype.open = function (...args) {
    try {
      if (this.containerEl && this.containerEl.classList) {
        this.containerEl.classList.add(OWN_MODAL_CLASS);
      }
    } catch (_) {}
    return origOpen.apply(this, args);
  };
}

const SVG_FALLBACKS = {
  "chevron-right": '<polyline points="9 18 15 12 9 6"/>',
  "chevron-left": '<polyline points="15 18 9 12 15 6"/>',
  "edit-3": '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  "book-open": '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  "image-plus": '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7"/><line x1="16" x2="22" y1="5" y2="5"/><line x1="19" x2="19" y1="2" y2="8"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  "file-plus-2": '<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M3 15h6"/><path d="M6 12v6"/>',
  pen: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  feather: '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  dashed: '<line x1="3" x2="7" y1="12" y2="12"/><line x1="10" x2="14" y1="12" y2="12"/><line x1="17" x2="21" y1="12" y2="12"/>',
  tape: '<rect x="3" y="8" width="18" height="8" rx="1"/><line x1="7" y1="8" x2="7" y2="16"/><line x1="17" y1="8" x2="17" y2="16"/>',
  shapes: '<polygon points="12 3 19 14 5 14"/><circle cx="7.5" cy="18" r="3"/><rect x="14" y="15" width="6" height="6" rx="1"/>',
  type: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  laser: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off": '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  lasso: '<path d="M7 22a5 5 0 0 1-2-4"/><path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1"/><path d="M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/>',
  "undo-2": '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  "redo-2": '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13"/>',
  "trash-2": '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  "refresh-cw": '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  move: '<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="22"/>',
  x: '<line x1="18" x2="6" y1="6" y2="18"/><line x1="6" x2="18" y1="6" y2="18"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
};

function setIconWithFallback(el, iconName, size = 16) {
  if (!el) return;
  if (el._pskIconName === iconName && el._pskIconSize === size) {
    return;
  }
  el._pskIconName = iconName;
  el._pskIconSize = size;
  el.empty();
  if (!["dashed", "lasso", "eraser", "tape", "shapes", "laser"].includes(iconName)) {
    try {
      setIcon(el, iconName);
    } catch (_) {}
  }
  const existingSvg = el.querySelector("svg");
  if (existingSvg) {
    existingSvg.setAttribute("width", String(size));
    existingSvg.setAttribute("height", String(size));
    return;
  }
  const inner = SVG_FALLBACKS[iconName] || SVG_FALLBACKS.pen;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.innerHTML = inner;
  el.appendChild(svg);
}

// ===========================================================================
// フォルダ選択プルダウン＆新規フォルダ作成ヘルパー
// ===========================================================================

function sanitizeFolderPath(raw) {
  return (raw || "")
    .split("/")
    .map((s) => s.trim().replace(/[\\:*?"<>|]/g, "_"))
    .filter(Boolean)
    .join("/");
}

function getAllVaultFolderPaths(app, extraDefaults = []) {
  const set = new Set([""]);
  for (const af of app.vault.getAllLoadedFiles()) {
    if (af instanceof TFolder && af.path) {
      set.add(af.path);
    }
  }
  for (const extra of extraDefaults) {
    const clean = sanitizeFolderPath(extra);
    if (clean) set.add(clean);
  }
  return Array.from(set).sort((a, b) => {
    if (a === "") return -1;
    if (b === "") return 1;
    return a.localeCompare(b, "ja");
  });
}

function createFolderPickerSetting(
  app,
  plugin,
  containerEl,
  { name, desc, initialValue, extraDefaults = [], onChange }
) {
  let current = sanitizeFolderPath(initialValue);
  let selectEl = null;

  const setting = new Setting(containerEl).setName(name).setDesc(desc);
  setting.addDropdown((dd) => {
    selectEl = dd.selectEl;
    const populate = (selected) => {
      dd.selectEl.empty();
      const folders = getAllVaultFolderPaths(app, [selected, ...extraDefaults]);
      for (const f of folders) {
        dd.addOption(f, f === "" ? "/ (保管庫ルート)" : f);
      }
      dd.addOption("__new__", "＋ 新規フォルダを作成...");
      dd.setValue(selected);
    };
    populate(current);

    dd.onChange(async (val) => {
      if (val === "__new__") {
        creatorRow.style.display = "flex";
        newInput.focus();
        return;
      }
      creatorRow.style.display = "none";
      current = val;
      if (typeof onChange === "function") await onChange(current);
    });
  });

  const creatorRow = containerEl.createDiv({ cls: "pdf-sketch-folder-create-row" });
  creatorRow.style.display = "none";

  const newInput = creatorRow.createEl("input", {
    type: "text",
    cls: "pdf-sketch-folder-create-input",
    attr: { placeholder: "新規フォルダ名（例: Lectures/Math）" },
  });
  const createBtn = creatorRow.createEl("button", { text: "作成", cls: "mod-cta" });
  const cancelBtn = creatorRow.createEl("button", { text: "戻る" });

  const submitNewFolder = async () => {
    const clean = sanitizeFolderPath(newInput.value);
    if (!clean) {
      new Notice("フォルダ名を入力してください。");
      return;
    }
    await plugin.ensureFolder(clean);
    current = clean;

    if (selectEl) {
      selectEl.empty();
      const folders = getAllVaultFolderPaths(app, [clean, ...extraDefaults]);
      for (const f of folders) {
        const opt = document.createElement("option");
        opt.value = f;
        opt.text = f === "" ? "/ (保管庫ルート)" : f;
        selectEl.appendChild(opt);
      }
      const newOpt = document.createElement("option");
      newOpt.value = "__new__";
      newOpt.text = "＋ 新規フォルダを作成...";
      selectEl.appendChild(newOpt);
      selectEl.value = clean;
    }

    newInput.value = "";
    creatorRow.style.display = "none";
    new Notice(`フォルダを作成しました: ${clean}`);
    if (typeof onChange === "function") await onChange(clean);
  };

  createBtn.onclick = submitNewFolder;
  newInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitNewFolder();
    }
  });
  cancelBtn.onclick = () => {
    creatorRow.style.display = "none";
    if (selectEl) selectEl.value = current;
  };

  return { getValue: () => current };
}

function createCompactFolderBar(
  app,
  plugin,
  parentEl,
  { initialValue, extraDefaults = [], onChange }
) {
  let current = sanitizeFolderPath(initialValue);
  const wrap = parentEl.createDiv({ cls: "pdf-sketch-folder-row" });
  wrap.createSpan({ text: "保存先:", cls: "pdf-sketch-folder-label" });

  const selectEl = wrap.createEl("select", { cls: "pdf-sketch-folder-select" });
  const populate = (selected) => {
    selectEl.empty();
    const folders = getAllVaultFolderPaths(app, [selected, ...extraDefaults]);
    for (const f of folders) {
      const opt = document.createElement("option");
      opt.value = f;
      opt.text = f === "" ? "/ (ルート)" : f;
      selectEl.appendChild(opt);
    }
    selectEl.value = selected;
  };
  populate(current);

  selectEl.onchange = () => {
    current = selectEl.value;
    if (typeof onChange === "function") onChange(current);
  };

  const newBtn = wrap.createEl("button", {
    text: "＋新規フォルダ",
    cls: "pdf-sketch-folder-newbtn",
  });

  const inlineRow = parentEl.createDiv({ cls: "pdf-sketch-folder-create-row" });
  inlineRow.style.display = "none";
  const input = inlineRow.createEl("input", {
    type: "text",
    cls: "pdf-sketch-folder-create-input",
    attr: { placeholder: "新しいフォルダ名（例: PDF Notes/Physics）" },
  });
  const okBtn = inlineRow.createEl("button", { text: "作成", cls: "mod-cta" });
  const cancelBtn = inlineRow.createEl("button", { text: "✕" });

  newBtn.onclick = () => {
    inlineRow.style.display = inlineRow.style.display === "none" ? "flex" : "none";
    if (inlineRow.style.display === "flex") input.focus();
  };

  const doCreate = async () => {
    const clean = sanitizeFolderPath(input.value);
    if (!clean) {
      new Notice("フォルダ名を入力してください。");
      return;
    }
    await plugin.ensureFolder(clean);
    current = clean;
    populate(clean);
    input.value = "";
    inlineRow.style.display = "none";
    new Notice(`フォルダを作成しました: ${clean}`);
    if (typeof onChange === "function") onChange(clean);
  };

  okBtn.onclick = doCreate;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      doCreate();
    }
  });
  cancelBtn.onclick = () => {
    inlineRow.style.display = "none";
  };

  return { getValue: () => current };
}

// ===========================================================================
// ジオメトリ・消しゴム（ストローク/部分）・投げ縄・4隅リサイズ・直線整形
// ===========================================================================

function distToSegmentSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function hitTestStrokeSegments(points, px, py, radius, scaleX = 1, scaleY = 1) {
  if (!points || !points.length) return false;
  const rSq = radius * radius;
  const sx = px * scaleX;
  const sy = py * scaleY;

  if (points.length === 1) {
    const dx = points[0].x * scaleX - sx;
    const dy = (points[0].y ?? points[0].yPx ?? 0) * scaleY - sy;
    return dx * dx + dy * dy <= rSq;
  }

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const ax = a.x * scaleX;
    const ay = (a.y ?? a.yPx ?? 0) * scaleY;
    const bx = b.x * scaleX;
    const by = (b.y ?? b.yPx ?? 0) * scaleY;
    if (distToSegmentSq(sx, sy, ax, ay, bx, by) <= rSq) {
      return true;
    }
  }
  return false;
}

function applyEraserToStrokes(
  strokes,
  px,
  py,
  radiusPx,
  scaleX,
  scaleY,
  { mode = "stroke", highlighterOnly = false } = {}
) {
  let changed = false;
  const next = [];
  const rSq = radiusPx * radiusPx;
  const cx = px * scaleX;
  const cy = py * scaleY;

  for (const s of strokes) {
    const isHL = s.penStyle === "highlighter" || s.tool === "highlighter";
    if (highlighterOnly && !isHL) {
      next.push(s);
      continue;
    }

    if (!hitTestStrokeSegments(s.points, px, py, radiusPx, scaleX, scaleY)) {
      next.push(s);
      continue;
    }

    changed = true;
    if (mode !== "partial") {
      continue; // ストローク丸ごと消去
    }

    // 部分消しゴム：線分を高密度補間して半径内の点だけ除外し分割
    const pts = s.points || [];
    const usesYPx = pts.length > 0 && "yPx" in pts[0];
    const dense = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const ayVal = a.y ?? a.yPx ?? 0;
      dense.push(a);
      if (i < pts.length - 1) {
        const b = pts[i + 1];
        const byVal = b.y ?? b.yPx ?? 0;
        const distPx = Math.hypot((b.x - a.x) * scaleX, (byVal - ayVal) * scaleY);
        const steps = Math.min(80, Math.floor(distPx / 3.5));
        for (let k = 1; k <= steps; k++) {
          const t = k / (steps + 1);
          const nx = a.x + (b.x - a.x) * t;
          const ny = ayVal + (byVal - ayVal) * t;
          const np = typeof a.p === "number" ? a.p : 0.5;
          dense.push(usesYPx ? { x: nx, yPx: ny, p: np } : { x: nx, y: ny, p: np });
        }
      }
    }

    let currentRun = [];
    for (const p of dense) {
      const pyVal = p.y ?? p.yPx ?? 0;
      const dx = p.x * scaleX - cx;
      const dy = pyVal * scaleY - cy;
      if (dx * dx + dy * dy > rSq) {
        currentRun.push(p);
      } else if (currentRun.length > 0) {
        next.push({ ...s, points: currentRun });
        currentRun = [];
      }
    }
    if (currentRun.length > 0) {
      next.push({ ...s, points: currentRun });
    }
  }

  return { strokes: next, changed };
}

function pointInPolygon(px, py, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function strokeInPolygon(points, poly, scaleX = 1, scaleY = 1) {
  if (!points || !points.length || !poly || poly.length < 3) return false;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const px = p.x * scaleX;
    const py = (p.y ?? p.yPx ?? 0) * scaleY;
    if (pointInPolygon(px, py, poly)) return true;
    if (i < points.length - 1) {
      const n = points[i + 1];
      const mx = ((p.x + n.x) / 2) * scaleX;
      const my = (((p.y ?? p.yPx ?? 0) + (n.y ?? n.yPx ?? 0)) / 2) * scaleY;
      if (pointInPolygon(mx, my, poly)) return true;
    }
  }
  return false;
}

function rectIntersectsPolygon(rect, poly) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const samplePts = [
    { x: cx, y: cy },
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x, y: rect.y + rect.h },
    { x: rect.x + rect.w, y: rect.y + rect.h },
  ];
  return samplePts.some((pt) => pointInPolygon(pt.x, pt.y, poly));
}

function snapStraightEndpoint(startPt, endPt, scaleX = 1, scaleY = 1, snapDeg = 6) {
  const startYVal = startPt.y ?? startPt.yPx ?? 0;
  const endYVal = endPt.y ?? endPt.yPx ?? 0;
  const dxPx = (endPt.x - startPt.x) * scaleX;
  const dyPx = (endYVal - startYVal) * scaleY;
  if (Math.hypot(dxPx, dyPx) < 1) return { ...endPt };

  const deg = (Math.atan2(dyPx, dxPx) * 180) / Math.PI;
  const absDeg = Math.abs(deg);
  let outX = endPt.x;
  let outY = endYVal;

  if (absDeg <= snapDeg || absDeg >= 180 - snapDeg) {
    outY = startYVal;
  } else if (Math.abs(absDeg - 90) <= snapDeg) {
    outX = startPt.x;
  }

  return "yPx" in endPt ? { x: outX, yPx: outY } : { x: outX, y: outY };
}

function createHoldStraightener({
  holdMs = 420,
  jitterPx = 5.5,
  minChordPx = 18,
  minStraightnessRatio = 0.65,
  onStraighten,
}) {
  let active = false;
  let straightened = false;
  let timerId = null;
  let startClientX = 0;
  let startClientY = 0;
  let lastClientX = 0;
  let lastClientY = 0;
  let anchorClientX = 0;
  let anchorClientY = 0;
  let pathPx = 0;
  let startPt = null;
  let currentPt = null;

  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const scheduleTimer = () => {
    clearTimer();
    timerId = window.setTimeout(() => {
      timerId = null;
      if (!active || straightened || !startPt || !currentPt) return;
      const chordPx = Math.hypot(lastClientX - startClientX, lastClientY - startClientY);
      if (chordPx < minChordPx) return;
      if (chordPx / Math.max(1, pathPx) < minStraightnessRatio) return;

      straightened = true;
      if (typeof onStraighten === "function") {
        onStraighten(startPt, currentPt);
      }
    }, holdMs);
  };

  return {
    start(clientX, clientY, pt) {
      clearTimer();
      active = true;
      straightened = false;
      startClientX = clientX;
      startClientY = clientY;
      lastClientX = clientX;
      lastClientY = clientY;
      anchorClientX = clientX;
      anchorClientY = clientY;
      pathPx = 0;
      startPt = { ...pt };
      currentPt = { ...pt };
      scheduleTimer();
    },
    move(clientX, clientY, pt) {
      if (!active) return { straightened: false, startPt, currentPt };
      pathPx += Math.hypot(clientX - lastClientX, clientY - lastClientY);
      lastClientX = clientX;
      lastClientY = clientY;
      currentPt = { ...pt };

      if (straightened) {
        return { straightened: true, startPt, currentPt };
      }
      if (Math.hypot(clientX - anchorClientX, clientY - anchorClientY) > jitterPx) {
        anchorClientX = clientX;
        anchorClientY = clientY;
        scheduleTimer();
      }
      return { straightened: false, startPt, currentPt };
    },
    end() {
      clearTimer();
      active = false;
      straightened = false;
      startPt = null;
      currentPt = null;
    },
  };
}

function get2dContext(canvas, desync = false) {
  if (!canvas) return null;
  if (desync) {
    if (canvas._desyncCtx) return canvas._desyncCtx;
    try {
      const ctx = canvas.getContext("2d", { desynchronized: true });
      if (ctx) {
        canvas._desyncCtx = ctx;
        return ctx;
      }
    } catch (_) {}
  }
  if (canvas._stdCtx) return canvas._stdCtx;
  const std = canvas.getContext("2d");
  if (std) canvas._stdCtx = std;
  return std;
}

// v0.9.0 柱A / v0.9.1 追補 / v0.9.4 / v0.10.0: PDF 直接書き込み 3 レイヤーの必要ビットマップ実寸判定（純関数）
function decidePdfLayerBacking({
  strokes = 0,
  texts = 0,
  images = 0,
  isRecent = false,
  isDrawing = false,
  hasSelection = false,
  inViewportRange = false,
  isCurrent = false,
  scrollBusy = false,
  stagedActive = PDF_ACTIVE_STAGED_BACKING,
  viewer = false,
  targetW = 0,
  targetH = 0,
} = {}) {
  const w = Number.isFinite(targetW) && targetW > 0 ? Math.max(1, Math.round(targetW)) : 0;
  const h = Number.isFinite(targetH) && targetH > 0 ? Math.max(1, Math.round(targetH)) : 0;
  const valid = w > 0 && h > 0;
  const strokeCount = Array.isArray(strokes) ? strokes.length : Number(strokes) || 0;
  const textCount = Array.isArray(texts) ? texts.length : Number(texts) || 0;
  const imageCount = Array.isArray(images) ? images.length : Number(images) || 0;
  const needImg = valid && imageCount > 0;
  const needInk = valid && (strokeCount > 0 || textCount > 0);
  let active = [0, 0];
  if (!viewer) {
    const mustFullActive = valid && Boolean(isRecent || isDrawing || hasSelection);
    if (mustFullActive) {
      active = [w, h];
    } else if (valid && inViewportRange) {
      if (scrollBusy) {
        active = [PDF_ACTIVE_PLACEHOLDER_SIZE, PDF_ACTIVE_PLACEHOLDER_SIZE];
      } else if (!stagedActive || isCurrent) {
        active = [w, h];
      } else {
        active = [PDF_ACTIVE_PLACEHOLDER_SIZE, PDF_ACTIVE_PLACEHOLDER_SIZE];
      }
    }
  }
  return {
    img: needImg ? [w, h] : [0, 0],
    ink: needInk ? [w, h] : [0, 0],
    active,
  };
}

// v0.9.4: PDF スクロール中判定（純関数）
// fingerScroll.state !== "idle"、または最後の scroll イベントから settleMs(150ms) 未満なら true
function isPdfScrollBusy({
  fingerScrollState = "idle",
  lastScrollAt = null,
  now = 0,
  settleMs = PDF_SCROLL_SETTLE_MS,
} = {}) {
  if (fingerScrollState && fingerScrollState !== "idle") {
    return true;
  }
  if (Number.isFinite(lastScrollAt) && Number.isFinite(now)) {
    const elapsed = now - lastScrollAt;
    if (elapsed >= 0 && elapsed < settleMs) {
      return true;
    }
  }
  return false;
}

// v0.9.4: 画面中央を含むページ（余白上なら中央に最も近いページ）を選ぶ純関数
function pickCurrentPdfPage(pages, viewRect) {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  if (
    !viewRect ||
    !Number.isFinite(viewRect.top) ||
    !Number.isFinite(viewRect.bottom) ||
    viewRect.bottom <= viewRect.top
  ) {
    return pages[0];
  }
  const centerY = (viewRect.top + viewRect.bottom) / 2;
  let bestNearest = null;
  let bestDist = Infinity;
  for (const item of pages) {
    if (!item || !Number.isFinite(item.top) || !Number.isFinite(item.bottom)) continue;
    const top = Math.min(item.top, item.bottom);
    const bottom = Math.max(item.top, item.bottom);
    if (centerY >= top && centerY <= bottom) {
      return item;
    }
    const dist = centerY < top ? top - centerY : centerY - bottom;
    if (dist < bestDist) {
      bestDist = dist;
      bestNearest = item;
    }
  }
  return bestNearest;
}

// v0.9.4: スクロール中の1フレーム描画予算（純関数）
function splitPdfRenderBudget(items, budget = Infinity) {
  const list = Array.isArray(items) ? items : [];
  const cap =
    budget === Infinity
      ? list.length
      : Number.isFinite(budget)
        ? Math.max(0, Math.floor(budget))
        : list.length;
  const render = list.slice(0, cap);
  const deferred = list.slice(cap);
  return {
    render,
    deferred,
    needsNextFrame: deferred.length > 0,
  };
}

// v0.9.0 柱A: キャンバスのビットマップ実寸を必要サイズへ合わせる（純関数寄りヘルパー）
// 0×0・1×1 からの再確保・サイズ変更でビットマップが初期化されたときは _renderSig=null と _inkDirty=true を必ずセットする。
function ensureCanvasBacking(canvas, w, h) {
  if (!canvas) return false;
  const nextW =
    Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 ? Math.max(1, Math.round(w)) : 0;
  const nextH = nextW > 0 ? Math.max(1, Math.round(h)) : 0;
  if (
    typeof canvas.width === "number" &&
    canvas.width === nextW &&
    typeof canvas.height === "number" &&
    canvas.height === nextH
  ) {
    return false;
  }
  canvas.width = nextW;
  canvas.height = nextH;
  if (nextW > 0 && nextH > 0) {
    canvas._renderSig = null;
    canvas._inkDirty = true;
  }
  return true;
}

// v0.9.0 柱A / v0.9.4: 同期ループ内でキャンバスを縮小・解放してよいか判定するガード
function canShrinkPdfCanvasBacking(
  activeCanvas,
  fingerScroll,
  pdfZoomSettleTimer,
  scrollBusy = false
) {
  return (
    !activeCanvas?._isDrawing &&
    (!fingerScroll || fingerScroll.state === "idle") &&
    !scrollBusy &&
    pdfZoomSettleTimer == null
  );
}

// v0.9.0 柱A: 論理サイズと DPR からビットマップ確保サイズ [w, h] を算出
function getCanvasTargetBackingSize(canvas, fallbackCanvas = null) {
  const dpr =
    canvas?._dpr ||
    fallbackCanvas?._dpr ||
    (typeof window !== "undefined" ? window.devicePixelRatio : 1) ||
    1;
  let cssW = canvas?._cssW || fallbackCanvas?._cssW || canvas?.clientWidth || 0;
  let cssH = canvas?._cssH || fallbackCanvas?._cssH || canvas?.clientHeight || 0;
  if ((cssW <= 0 || cssH <= 0) && typeof canvas?.getBoundingClientRect === "function") {
    const r = canvas.getBoundingClientRect();
    if (cssW <= 0 && r?.width > 0) cssW = r.width;
    if (cssH <= 0 && r?.height > 0) cssH = r.height;
  }
  if (cssW <= 0 || cssH <= 0) return [0, 0];
  return [Math.max(1, Math.round(cssW * dpr)), Math.max(1, Math.round(cssH * dpr))];
}

function createPointerSampler() {
  let cachedRect = null;
  let lastClientX = 0;
  let lastClientY = 0;
  let lastTime = 0;
  let lastPressure = 0.55;

  const roundP = (val) => Math.round(Math.min(1, Math.max(0.08, val)) * 1000) / 1000;

  const computePressure = (ev, distPx, dtMs) => {
    const hasRealPenPressure =
      ev.pointerType === "pen" &&
      typeof ev.pressure === "number" &&
      ev.pressure > 0 &&
      Math.abs(ev.pressure - 0.5) > 0.001;
    if (hasRealPenPressure) {
      lastPressure = lastPressure * 0.32 + ev.pressure * 0.68;
      return roundP(lastPressure);
    }
    const speedPxPerMs = distPx / Math.max(1, dtMs);
    const targetP = Math.min(0.86, Math.max(0.24, 0.76 - speedPxPerMs * 0.2));
    lastPressure = lastPressure * 0.58 + targetP * 0.42;
    return roundP(lastPressure);
  };

  return {
    begin(e, canvas) {
      cachedRect = canvas.getBoundingClientRect();
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      lastTime = e.timeStamp || performance.now();
      const hasRealPenPressure =
        e.pointerType === "pen" &&
        typeof e.pressure === "number" &&
        e.pressure > 0 &&
        Math.abs(e.pressure - 0.5) > 0.001;
      lastPressure = hasRealPenPressure ? e.pressure : 0.52;
      return {
        rect: cachedRect,
        clientX: e.clientX,
        clientY: e.clientY,
        p: roundP(lastPressure),
      };
    },
    getRect() {
      return cachedRect;
    },
    sampleRealEvents(e, minDistScreenPx = 0.6) {
      if (!cachedRect) return null;
      const coalesced =
        typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : null;
      const rawEvents = coalesced && coalesced.length > 0 ? coalesced : [e];
      const samples = [];

      for (let i = 0; i < rawEvents.length; i++) {
        const ev = rawEvents[i];
        const distPx = Math.hypot(ev.clientX - lastClientX, ev.clientY - lastClientY);
        if (distPx < minDistScreenPx && i < rawEvents.length - 1) {
          continue;
        }
        const nowTs = ev.timeStamp || performance.now();
        const dtMs = Math.max(1, nowTs - lastTime);
        const p = computePressure(ev, distPx, dtMs);
        lastClientX = ev.clientX;
        lastClientY = ev.clientY;
        lastTime = nowTs;
        if (distPx >= minDistScreenPx) {
          samples.push({ clientX: ev.clientX, clientY: ev.clientY, p });
        }
      }

      const latestEv = rawEvents[rawEvents.length - 1] || e;
      return {
        rect: cachedRect,
        samples,
        latestClientX: latestEv.clientX,
        latestClientY: latestEv.clientY,
        latestP: roundP(lastPressure),
      };
    },
    samplePredictedEvents(e, maxCount = 3) {
      if (!cachedRect || typeof e.getPredictedEvents !== "function") return null;
      let predictedRaw = null;
      try {
        predictedRaw = e.getPredictedEvents();
      } catch (_) {
        return null;
      }
      if (!predictedRaw || predictedRaw.length === 0) return null;
      const limit = Math.min(maxCount, predictedRaw.length);
      const out = [];
      let prevX = lastClientX;
      let prevY = lastClientY;
      for (let i = 0; i < limit; i++) {
        const pev = predictedRaw[i];
        const segDist = Math.hypot(pev.clientX - prevX, pev.clientY - prevY);
        if (segDist < 0.5 || segDist > 48) break;
        prevX = pev.clientX;
        prevY = pev.clientY;
        const decay = 1 - (i + 1) * 0.14;
        out.push({
          clientX: pev.clientX,
          clientY: pev.clientY,
          p: roundP(lastPressure * decay),
        });
      }
      return out.length > 0 ? out : null;
    },
    reset() {
      cachedRect = null;
    },
  };
}

function drawEraserCursor(ctx, xPx, yPx, radiusPx) {
  if (!ctx) return;
  ctx.save();
  ctx.beginPath();
  ctx.arc(xPx, yPx, Math.max(4, radiusPx), 0, Math.PI * 2);
  ctx.fillStyle = "rgba(120, 130, 145, 0.14)";
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "rgba(90, 100, 115, 0.65)";
  ctx.stroke();
  ctx.restore();
}

function drawStrokePathCommon(
  ctx,
  stroke,
  mapX,
  mapY,
  lineWidthPx,
  optionsOrShowHandle = false
) {
  const basePts = stroke.points;
  if (!basePts || !basePts.length) return;

  const opts =
    typeof optionsOrShowHandle === "object" && optionsOrShowHandle !== null
      ? optionsOrShowHandle
      : { showEndpointHandle: !!optionsOrShowHandle };
  const showEndpointHandle = !!opts.showEndpointHandle;
  const predictedPts =
    !stroke._straightened && Array.isArray(opts.predictedPoints) && opts.predictedPoints.length > 0
      ? opts.predictedPoints
      : null;
  const dynamicFeel = opts.dynamicFeel !== false;

  const pts = predictedPts ? basePts.concat(predictedPts) : basePts;

  const style =
    stroke.penStyle || (stroke.tool === "highlighter" ? "highlighter" : "ballpen");
  const color = stroke.color || "#111111";

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (style === "tape") {
    ctx.lineCap = "butt";
    ctx.lineJoin = "bevel";
    ctx.globalAlpha = opts.tapeRevealed ? 0.18 : 1;
  } else if (style === "highlighter") {
    if (!color.startsWith("rgba(")) {
      ctx.globalAlpha = typeof stroke.opacity === "number" ? stroke.opacity : 0.35;
    }
  } else if (style === "dashed") {
    ctx.setLineDash([Math.max(4, lineWidthPx * 2.5), Math.max(3, lineWidthPx * 1.9)]);
  }

  if (pts.length === 1) {
    if (style === "tape") {
      const half = Math.max(2, lineWidthPx * 0.5);
      ctx.fillRect(mapX(pts[0]) - half, mapY(pts[0]) - half, half * 2, half * 2);
      ctx.restore();
      return;
    }
    const startFactor =
      dynamicFeel && (style === "fountain" || style === "ballpen")
        ? style === "fountain"
          ? 0.42
          : 0.47
        : 0.5;
    ctx.beginPath();
    ctx.arc(
      mapX(pts[0]),
      mapY(pts[0]),
      Math.max(0.6, lineWidthPx * startFactor),
      0,
      Math.PI * 2
    );
    ctx.fill();
    ctx.restore();
    return;
  }

  const canModulateWidth =
    dynamicFeel &&
    !stroke._straightened &&
    (style === "fountain" || style === "ballpen") &&
    pts.length >= 2;

  if (canModulateWidth) {
    const isFountain = style === "fountain";
    const minFactor = isFountain ? 0.42 : 0.76;
    const rangeFactor = isFountain ? 0.96 : 0.36;
    const total = pts.length;

    const getWidthAt = (idx) => {
      const pVal = typeof pts[idx].p === "number" ? pts[idx].p : 0.5;
      let factor = minFactor + rangeFactor * pVal;
      if (total >= 4) {
        if (idx === 0) factor *= isFountain ? 0.62 : 0.78;
        else if (idx === 1) factor *= isFountain ? 0.82 : 0.9;
        if (idx === total - 1) factor *= isFountain ? 0.6 : 0.74;
        else if (idx === total - 2) factor *= isFountain ? 0.8 : 0.88;
      }
      return Math.max(0.65, lineWidthPx * factor);
    };

    let prevMidX = mapX(pts[0]);
    let prevMidY = mapY(pts[0]);

    for (let i = 1; i < total - 1; i++) {
      const cx = mapX(pts[i]);
      const cy = mapY(pts[i]);
      const nx = mapX(pts[i + 1]);
      const ny = mapY(pts[i + 1]);
      const midX = (cx + nx) * 0.5;
      const midY = (cy + ny) * 0.5;

      ctx.lineWidth = getWidthAt(i);
      ctx.beginPath();
      ctx.moveTo(prevMidX, prevMidY);
      ctx.quadraticCurveTo(cx, cy, midX, midY);
      ctx.stroke();

      prevMidX = midX;
      prevMidY = midY;
    }

    const lastIdx = total - 1;
    ctx.lineWidth = getWidthAt(lastIdx);
    ctx.beginPath();
    ctx.moveTo(prevMidX, prevMidY);
    ctx.lineTo(mapX(pts[lastIdx]), mapY(pts[lastIdx]));
    ctx.stroke();

    ctx.restore();
    return;
  }

  ctx.lineWidth = lineWidthPx;
  ctx.beginPath();
  ctx.moveTo(mapX(pts[0]), mapY(pts[0]));
  if (style === "tape") {
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(mapX(pts[i]), mapY(pts[i]));
    }
  } else {
    for (let i = 1; i < pts.length - 1; i++) {
      const x1 = mapX(pts[i]);
      const y1 = mapY(pts[i]);
      const midX = (x1 + mapX(pts[i + 1])) / 2;
      const midY = (y1 + mapY(pts[i + 1])) / 2;
      ctx.quadraticCurveTo(x1, y1, midX, midY);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(mapX(last), mapY(last));
  }
  ctx.stroke();

  if (showEndpointHandle && stroke._straightened && basePts.length >= 2) {
    const realLast = basePts[basePts.length - 1];
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(mapX(realLast), mapY(realLast), Math.max(4, lineWidthPx * 0.9), 0, Math.PI * 2);
    ctx.fillStyle = "rgba(26, 115, 232, 0.22)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#1a73e8";
    ctx.stroke();
  }
  ctx.restore();
}

function drawLassoOverlay(ctx, lassoPts, mapX, mapY) {
  if (!lassoPts || lassoPts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = "#1a73e8";
  ctx.fillStyle = "rgba(26, 115, 232, 0.08)";
  ctx.lineWidth = 1.75;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(mapX(lassoPts[0]), mapY(lassoPts[0]));
  for (let i = 1; i < lassoPts.length; i++) {
    ctx.lineTo(mapX(lassoPts[i]), mapY(lassoPts[i]));
  }
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

function drawSelectionRectAndHandles(ctx, boxCss) {
  if (!boxCss) return;
  ctx.save();
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 1.6;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(boxCss.x, boxCss.y, boxCss.w, boxCss.h);

  const corners = [
    { x: boxCss.x, y: boxCss.y },
    { x: boxCss.x + boxCss.w, y: boxCss.y },
    { x: boxCss.x, y: boxCss.y + boxCss.h },
    { x: boxCss.x + boxCss.w, y: boxCss.y + boxCss.h },
  ];
  ctx.setLineDash([]);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 2;
  for (const c of corners) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function hitTestSelectionBox(boxCss, xPx, yPx) {
  if (!boxCss) return null;
  const handles = [
    { name: "nw", x: boxCss.x, y: boxCss.y },
    { name: "ne", x: boxCss.x + boxCss.w, y: boxCss.y },
    { name: "sw", x: boxCss.x, y: boxCss.y + boxCss.h },
    { name: "se", x: boxCss.x + boxCss.w, y: boxCss.y + boxCss.h },
  ];
  for (const h of handles) {
    if (Math.hypot(xPx - h.x, yPx - h.y) <= 22) return h.name;
  }
  if (
    xPx >= boxCss.x &&
    xPx <= boxCss.x + boxCss.w &&
    yPx >= boxCss.y &&
    yPx <= boxCss.y + boxCss.h
  ) {
    return "move";
  }
  return null;
}

function scaleBoundsWithHandle(startBounds, handle, ptX, ptY, minW, minH) {
  const b = startBounds;
  let anchorX = b.minX;
  let anchorY = b.minY;
  let newMinX = b.minX;
  let newMaxX = b.maxX;
  let newMinY = b.minY;
  let newMaxY = b.maxY;

  if (handle === "se") {
    anchorX = b.minX;
    anchorY = b.minY;
    newMaxX = Math.max(b.minX + minW, ptX);
    newMaxY = Math.max(b.minY + minH, ptY);
  } else if (handle === "nw") {
    anchorX = b.maxX;
    anchorY = b.maxY;
    newMinX = Math.min(b.maxX - minW, ptX);
    newMinY = Math.min(b.maxY - minH, ptY);
  } else if (handle === "ne") {
    anchorX = b.minX;
    anchorY = b.maxY;
    newMaxX = Math.max(b.minX + minW, ptX);
    newMinY = Math.min(b.maxY - minH, ptY);
  } else if (handle === "sw") {
    anchorX = b.maxX;
    anchorY = b.minY;
    newMinX = Math.min(b.maxX - minW, ptX);
    newMaxY = Math.max(b.minY + minH, ptY);
  }

  const oldW = Math.max(1e-5, b.maxX - b.minX);
  const oldH = Math.max(1e-5, b.maxY - b.minY);
  const fx = (newMaxX - newMinX) / oldW;
  const fy = (newMaxY - newMinY) / oldH;

  return {
    anchorX,
    anchorY,
    fx,
    fy,
    nextBounds: { minX: newMinX, minY: newMinY, maxX: newMaxX, maxY: newMaxY },
  };
}

/**
 * GoodNotes風 選択コンテキストメニュー（サイズ変更・色変更・コピー・切り取り・複製・削除）
 */
function createGoodNotesSelectionBar(
  parentEl,
  {
    plugin,
    hasStrokes,
    hasImages,
    hasTexts = false,
    onScaleFactor,
    onStrokeWidthFactor,
    onRecolor,
    onEditText,
    onTranscribe,
    onCopy,
    onCut,
    onDuplicate,
    onDelete,
    onClose,
  }
) {
  const bar = parentEl.createDiv({ cls: "gnote-selection-bar" });
  bar.addEventListener("pointerdown", (e) => e.stopPropagation());

  const mainRow = bar.createDiv({ cls: "gnote-sel-main-row" });
  const subRow = bar.createDiv({ cls: "gnote-sel-sub-row" });
  subRow.style.display = "none";

  let activePanel = null;
  const togglePanel = (name, builder) => {
    if (activePanel === name) {
      activePanel = null;
      subRow.style.display = "none";
      subRow.empty();
      if (typeof bar._reposition === "function") {
        requestAnimationFrame(() => bar._reposition());
      }
      return;
    }
    activePanel = name;
    subRow.empty();
    subRow.style.display = "flex";
    builder(subRow);
    if (typeof bar._reposition === "function") {
      requestAnimationFrame(() => bar._reposition());
    }
  };

  const sizeBtn = mainRow.createEl("button", { text: "サイズ" });
  sizeBtn.onclick = () =>
    togglePanel("size", (container) => {
      let currentScale = 1.0;
      let lastApplied = 1.0;

      const label = container.createSpan({
        cls: "gnote-sel-sub-label",
        text: "大きさ 100%",
      });

      const minusBtn = container.createEl("button", { text: "−縮小" });
      const slider = container.createEl("input", {
        type: "range",
        cls: "gnote-sel-slider",
        attr: { min: "0.4", max: "2.2", step: "0.05" },
      });
      slider.value = "1.0";
      const plusBtn = container.createEl("button", { text: "＋拡大" });

      const apply = (nextScale) => {
        currentScale = Math.min(2.2, Math.max(0.4, nextScale));
        const deltaFactor = currentScale / lastApplied;
        lastApplied = currentScale;
        slider.value = String(currentScale);
        label.setText(`大きさ ${Math.round(currentScale * 100)}%`);
        onScaleFactor(deltaFactor);
      };

      minusBtn.onclick = () => apply(currentScale - 0.15);
      plusBtn.onclick = () => apply(currentScale + 0.15);
      slider.oninput = () => apply(parseFloat(slider.value) || 1.0);

      if (hasStrokes && typeof onStrokeWidthFactor === "function") {
        container.createEl("button", { text: "線細く" }).onclick = () =>
          onStrokeWidthFactor(0.8);
        container.createEl("button", { text: "線太く" }).onclick = () =>
          onStrokeWidthFactor(1.25);
      }
    });

  if ((hasStrokes || hasTexts) && typeof onRecolor === "function") {
    const colorBtn = mainRow.createEl("button", { text: "カラー" });
    colorBtn.onclick = () =>
      togglePanel("color", (container) => {
        const colors = plugin.getActiveColorSet().colors;
        colors.forEach((c) => {
          const sw = container.createEl("button", { cls: "gnote-sel-swatch" });
          sw.style.background = c;
          sw.onclick = () => onRecolor(c);
        });
        const customWrap = container.createEl("label", {
          cls: "gnote-sel-swatch pdf-sketch-color-custom",
          attr: { title: "自由な色" },
        });
        const inp = customWrap.createEl("input", {
          type: "color",
          cls: "pdf-sketch-color-picker-input",
        });
        inp.value = plugin.directBaseColor || "#111111";
        inp.oninput = () => onRecolor(inp.value);
      });
  }

  if (typeof onEditText === "function") {
    mainRow.createEl("button", { text: "編集" }).onclick = onEditText;
  }
  if (typeof onTranscribe === "function") {
    mainRow.createEl("button", { text: "AI文字起こし" }).onclick = onTranscribe;
  }
  if (typeof onCopy === "function") {
    mainRow.createEl("button", { text: "コピー" }).onclick = onCopy;
  }
  if (typeof onCut === "function") {
    mainRow.createEl("button", { text: "切り取り" }).onclick = onCut;
  }
  if (typeof onDuplicate === "function") {
    mainRow.createEl("button", { text: "複製" }).onclick = onDuplicate;
  }
  if (typeof onDelete === "function") {
    mainRow.createEl("button", { text: "削除" }).onclick = onDelete;
  }
  if (typeof onClose === "function") {
    mainRow.createEl("button", { text: "✕" }).onclick = onClose;
  }

  return bar;
}

function positionBarNearBox(bar, boxCss, containerW, containerH) {
  if (!bar || !boxCss) return;
  const barW = bar.offsetWidth > 0 ? bar.offsetWidth : Math.min(360, containerW - 12);
  const barH = bar.offsetHeight > 0 ? bar.offsetHeight : 96;
  const leftPx = Math.min(Math.max(6, boxCss.x), Math.max(6, containerW - barW - 6));
  const candidateTop = boxCss.y - barH - 16;
  const topPx = candidateTop >= 8 ? candidateTop : 8;
  bar.style.left = `${Math.round(leftPx)}px`;
  bar.style.top = `${Math.round(topPx)}px`;
}

/**
 * 安価な静電容量式スタイラス等をタッチから識別するヘルパー。
 * pen は常に true、touch は接触サイズ (width/height) が取得できて両方 <= 30px なら true。
 * 接触サイズが取得できない (0 / undefined) 場合も寛容側 (true) に倒す。
 */
function isStylusLikePointer(e) {
  if (!e) return false;
  if (e.pointerType === "pen") return true;
  if (e.pointerType === "touch") {
    const w = e.width;
    const h = e.height;
    const hasW = typeof w === "number" && w > 0;
    const hasH = typeof h === "number" && h > 0;
    if (hasW && hasH) return w <= 30 && h <= 30;
    if (hasW) return w <= 30;
    if (hasH) return h <= 30;
    return true;
  }
  return false;
}

function attachStylusScrollGuard(canvas, plugin) {
  const handler = (e) => {
    if (!plugin.directWriteMode) return;
    // v0.7.5 T1: スクロールモードではネイティブスクロールを妨げない（preventDefault しない）
    if (plugin.inkMode === "scroll") return;
    const mode = typeof plugin.getInputMode === "function" ? plugin.getInputMode() : (plugin.directPencilOnly ? "pencil" : "smart");
    if (mode !== "pencil") {
      e.preventDefault();
      return;
    }
    for (let i = 0; i < e.touches.length; i++) {
      if (e.touches[i].touchType === "stylus") {
        e.preventDefault();
        return;
      }
    }
  };
  canvas.addEventListener("touchstart", handler, { passive: false });
  canvas.addEventListener("touchmove", handler, { passive: false });
}

let _scratchMeasureCtx = null;
function getScratchMeasureCtx() {
  if (!_scratchMeasureCtx) {
    const c = document.createElement("canvas");
    _scratchMeasureCtx = c.getContext("2d");
  }
  return _scratchMeasureCtx;
}

function computeTextBoxNorm(ctx, textObj, w, h) {
  const measureCtx = ctx || getScratchMeasureCtx();
  const safeW = Math.max(1, w || 600);
  const safeH = Math.max(1, h || 840);
  const fontPx = Math.max(8, (textObj.sizeNorm || 0.026) * safeW);
  const lineHeightPx = fontPx * 1.35;
  const lines = String(textObj.text || "").split(/\r?\n/);
  let maxLineW = 24;
  if (measureCtx) {
    measureCtx.save();
    measureCtx.font = `500 ${fontPx}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", sans-serif`;
    for (const line of lines) {
      const mw = measureCtx.measureText(line || " ").width;
      if (mw > maxLineW) maxLineW = mw;
    }
    measureCtx.restore();
  }
  const boxW = Math.max(0.04, (maxLineW + 10) / safeW);
  const boxH = Math.max(0.02, (Math.max(1, lines.length) * lineHeightPx + 6) / safeH);
  const x = textObj.x ?? 0.1;
  const y = textObj.y ?? 0.1;
  return {
    minX: x,
    minY: y,
    maxX: Math.min(1, x + boxW),
    maxY: Math.min(1, y + boxH),
    x,
    y,
    w: boxW,
    h: boxH,
  };
}

function drawTextsCommon(ctx, texts, w, h) {
  if (!ctx || !Array.isArray(texts) || texts.length === 0) return;
  for (const t of texts) {
    if (!t || !t.text) continue;
    const fontPx = Math.max(8, (t.sizeNorm || 0.026) * w);
    const lineHeightPx = fontPx * 1.35;
    const lines = String(t.text).split(/\r?\n/);
    ctx.save();
    ctx.fillStyle = t.color || "#111111";
    ctx.font = `500 ${fontPx}px -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", sans-serif`;
    ctx.textBaseline = "top";
    const xPx = (t.x ?? 0.1) * w;
    let yPx = (t.y ?? 0.1) * h;
    for (const line of lines) {
      ctx.fillText(line, xPx, yPx);
      yPx += lineHeightPx;
    }
    ctx.restore();
  }
}

function drawLaserPointer(ctx, laserPts, mapX, mapY) {
  if (!ctx || !Array.isArray(laserPts) || laserPts.length === 0) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let i = 1; i < laserPts.length; i++) {
    const ratio = i / laserPts.length;
    ctx.strokeStyle = `rgba(239, 68, 68, ${(0.18 + ratio * 0.72).toFixed(3)})`;
    ctx.lineWidth = 2 + ratio * 4.5;
    ctx.beginPath();
    ctx.moveTo(mapX(laserPts[i - 1]), mapY(laserPts[i - 1]));
    ctx.lineTo(mapX(laserPts[i]), mapY(laserPts[i]));
    ctx.stroke();
  }
  const tip = laserPts[laserPts.length - 1];
  const tx = mapX(tip);
  const ty = mapY(tip);
  ctx.beginPath();
  ctx.arc(tx, ty, 11, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(239, 68, 68, 0.25)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(tx, ty, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = "#ff1e42";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(tx, ty, 2.2, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
}

function subdividePolylineForShape(vertices, yKey, scaleX, scaleY, sharpCorners = true) {
  if (!vertices || vertices.length < 2) return vertices || [];
  const pts = [];
  const makePt = (x, y) => (yKey === "yPx" ? { x, yPx: y, p: 0.55 } : { x, y, p: 0.55 });
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i];
    const b = vertices[i + 1];
    const ay = a[yKey] ?? a.y ?? 0;
    const by = b[yKey] ?? b.y ?? 0;
    pts.push(makePt(a.x, ay));
    const distPx = Math.hypot((b.x - a.x) * scaleX, (by - ay) * scaleY);
    if (sharpCorners && distPx > 8) {
      pts.push(makePt(a.x + (b.x - a.x) * 0.03, ay + (by - ay) * 0.03));
    }
    const segs = Math.min(14, Math.floor(distPx / 14));
    for (let k = 1; k <= segs; k++) {
      const t = k / (segs + 1);
      if (sharpCorners && (t <= 0.04 || t >= 0.96)) continue;
      pts.push(makePt(a.x + (b.x - a.x) * t, ay + (by - ay) * t));
    }
    if (sharpCorners && distPx > 8) {
      pts.push(makePt(a.x + (b.x - a.x) * 0.97, ay + (by - ay) * 0.97));
    }
  }
  const last = vertices[vertices.length - 1];
  pts.push(makePt(last.x, last[yKey] ?? last.y ?? 0));
  return pts;
}

function buildShapeStrokePoints(
  shapeType,
  startPt,
  endPt,
  { yKey = "y", scaleX = 1, scaleY = 1 } = {}
) {
  const x0 = startPt.x;
  const y0 = startPt[yKey] ?? startPt.y ?? 0;
  const x1 = endPt.x;
  const y1 = endPt[yKey] ?? endPt.y ?? 0;
  const makePt = (x, y) => (yKey === "yPx" ? { x, yPx: y, p: 0.55 } : { x, y, p: 0.55 });

  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = (maxX - minX) / 2;
  const ry = (maxY - minY) / 2;

  if (shapeType === "line") {
    return subdividePolylineForShape([makePt(x0, y0), makePt(x1, y1)], yKey, scaleX, scaleY, false);
  }
  if (shapeType === "rect") {
    return subdividePolylineForShape(
      [
        makePt(minX, minY),
        makePt(maxX, minY),
        makePt(maxX, maxY),
        makePt(minX, maxY),
        makePt(minX, minY),
      ],
      yKey,
      scaleX,
      scaleY,
      true
    );
  }
  if (shapeType === "triangle") {
    return subdividePolylineForShape(
      [
        makePt(cx, minY),
        makePt(maxX, maxY),
        makePt(minX, maxY),
        makePt(cx, minY),
      ],
      yKey,
      scaleX,
      scaleY,
      true
    );
  }
  if (shapeType === "circle") {
    const steps = 48;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const a = -Math.PI / 2 + (i / steps) * Math.PI * 2;
      pts.push(makePt(cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
    }
    return pts;
  }
  if (shapeType === "arrow") {
    const dxPx = (x1 - x0) * scaleX;
    const dyPx = (y1 - y0) * scaleY;
    const distPx = Math.hypot(dxPx, dyPx);
    if (distPx < 3) {
      return [makePt(x0, y0), makePt(x1, y1)];
    }
    const ux = dxPx / distPx;
    const uy = dyPx / distPx;
    const headLen = Math.min(28, Math.max(10, distPx * 0.28));
    const cos = Math.cos(Math.PI / 6);
    const sin = Math.sin(Math.PI / 6);
    const w1x = x1 + ((-ux * cos + uy * sin) * headLen) / scaleX;
    const w1y = y1 + ((-uy * cos - ux * sin) * headLen) / scaleY;
    const w2x = x1 + ((-ux * cos - uy * sin) * headLen) / scaleX;
    const w2y = y1 + ((-uy * cos + ux * sin) * headLen) / scaleY;
    return subdividePolylineForShape(
      [
        makePt(x0, y0),
        makePt(x1, y1),
        makePt(w1x, w1y),
        makePt(x1, y1),
        makePt(w2x, w2y),
      ],
      yKey,
      scaleX,
      scaleY,
      true
    );
  }
  if (shapeType === "star") {
    const verts = [];
    const innerRatio = 0.42;
    for (let i = 0; i <= 10; i++) {
      const idx = i % 10;
      const a = -Math.PI / 2 + (idx * Math.PI) / 5;
      const rScale = idx % 2 === 0 ? 1 : innerRatio;
      verts.push(makePt(cx + rx * rScale * Math.cos(a), cy + ry * rScale * Math.sin(a)));
    }
    return subdividePolylineForShape(verts, yKey, scaleX, scaleY, true);
  }
  return [makePt(x0, y0), makePt(x1, y1)];
}

function buildStampStrokes(
  stampId,
  color,
  { yKey = "y", cx = 0.5, cy = 0.5, scaleX = 600, scaleY = 840, widthNorm = 0.004, tapeColor = "#ffd66e" } = {}
) {
  const hw = 0.08;
  const hh = yKey === "yPx" ? hw * scaleX : hw * (scaleX / Math.max(1, scaleY));
  const makePt = (x, y) => (yKey === "yPx" ? { x, yPx: y, p: 0.55 } : { x, y, p: 0.55 });
  const wrap = (points, extra = {}) => ({
    tool: "pen",
    penStyle: extra.penStyle || "ballpen",
    color: extra.color || color,
    opacity: typeof extra.opacity === "number" ? extra.opacity : 1,
    widthNorm: extra.widthNorm || widthNorm,
    points,
  });

  if (stampId === "star") {
    return [wrap(buildShapeStrokePoints("star", makePt(cx - hw, cy - hh), makePt(cx + hw, cy + hh), { yKey, scaleX, scaleY }))];
  }
  if (stampId === "heart") {
    const pts = [];
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const hx = 16 * Math.pow(Math.sin(t), 3);
      const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      pts.push(makePt(cx + (hx / 17) * hw, cy + (hy / 17) * hh));
    }
    return [wrap(pts)];
  }
  if (stampId === "check") {
    const pts = subdividePolylineForShape(
      [
        makePt(cx - 0.78 * hw, cy + 0.05 * hh),
        makePt(cx - 0.2 * hw, cy + 0.7 * hh),
        makePt(cx + 0.85 * hw, cy - 0.65 * hh),
      ],
      yKey,
      scaleX,
      scaleY,
      true
    );
    return [wrap(pts, { widthNorm: widthNorm * 1.35 })];
  }
  if (stampId === "cross") {
    return [
      wrap(subdividePolylineForShape([makePt(cx - 0.68 * hw, cy - 0.68 * hh), makePt(cx + 0.68 * hw, cy + 0.68 * hh)], yKey, scaleX, scaleY, false), { widthNorm: widthNorm * 1.3 }),
      wrap(subdividePolylineForShape([makePt(cx + 0.68 * hw, cy - 0.68 * hh), makePt(cx - 0.68 * hw, cy + 0.68 * hh)], yKey, scaleX, scaleY, false), { widthNorm: widthNorm * 1.3 }),
    ];
  }
  if (stampId === "arrow-right") {
    return [wrap(buildShapeStrokePoints("arrow", makePt(cx - hw, cy), makePt(cx + hw, cy), { yKey, scaleX, scaleY }))];
  }
  if (stampId === "arrow-up") {
    return [wrap(buildShapeStrokePoints("arrow", makePt(cx, cy + hh), makePt(cx, cy - hh), { yKey, scaleX, scaleY }))];
  }
  if (stampId === "circle-badge") {
    return [
      wrap(buildShapeStrokePoints("circle", makePt(cx - hw, cy - hh), makePt(cx + hw, cy + hh), { yKey, scaleX, scaleY }), { widthNorm: widthNorm * 1.3 }),
      wrap(buildShapeStrokePoints("circle", makePt(cx - hw * 0.82, cy - hh * 0.82), makePt(cx + hw * 0.82, cy + hh * 0.82), { yKey, scaleX, scaleY }), { widthNorm: widthNorm * 0.75 }),
    ];
  }
  if (stampId === "sticky") {
    const bw = hw * 1.25;
    const bh = hh * 1.25;
    const fold = 0.34;
    const boxVerts = [
      makePt(cx - bw, cy - bh),
      makePt(cx + bw, cy - bh),
      makePt(cx + bw, cy + bh * (1 - fold)),
      makePt(cx + bw * (1 - fold), cy + bh),
      makePt(cx - bw, cy + bh),
      makePt(cx - bw, cy - bh),
    ];
    const foldVerts = [
      makePt(cx + bw * (1 - fold), cy + bh),
      makePt(cx + bw * (1 - fold), cy + bh * (1 - fold)),
      makePt(cx + bw, cy + bh * (1 - fold)),
    ];
    const tapePts = [makePt(cx - bw * 0.42, cy - bh), makePt(cx + bw * 0.42, cy - bh)];
    return [
      wrap(tapePts, { penStyle: "tape", color: tapeColor, widthNorm: 0.018 }),
      wrap(subdividePolylineForShape(boxVerts, yKey, scaleX, scaleY, true)),
      wrap(subdividePolylineForShape(foldVerts, yKey, scaleX, scaleY, true)),
    ];
  }
  return [];
}

function attachMultiTouchTapGestures(el, plugin, { isPenDrawing, onUndo, onRedo }) {
  let gestureActive = false;
  let startTime = 0;
  let maxFingers = 0;
  let cancelled = false;
  const startPositions = new Map();

  const reset = () => {
    gestureActive = false;
    maxFingers = 0;
    cancelled = false;
    startPositions.clear();
    el._multiTouchActive = false;
    el._touchActionUnrolled = false;
    el._fingerScrollTouched = false;
  };

  el.addEventListener(
    "touchstart",
    (e) => {
      if (!plugin.directWriteMode) {
        reset();
        return;
      }
      if (typeof isPenDrawing === "function" && isPenDrawing()) {
        // ペン描画中のタッチは「進行中の指ジェスチャー」がある時だけ打ち消す。
        // ジェスチャーが無い時に cancelled を立てると、次のタップ判定まで残ってしまう。
        if (gestureActive) cancelled = true;
        return;
      }
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.touchType === "stylus") {
          if (gestureActive) cancelled = true;
          return;
        }
        if (!startPositions.has(t.identifier)) {
          startPositions.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
      }
      if (!gestureActive) {
        gestureActive = true;
        el._multiTouchActive = true;
        startTime = Date.now();
        maxFingers = e.touches.length;
      } else {
        maxFingers = Math.max(maxFingers, e.touches.length);
      }
      if (e.touches.length > 3) cancelled = true;
    },
    { passive: true }
  );

  el.addEventListener(
    "touchmove",
    (e) => {
      if (!gestureActive || cancelled) return;
      for (let i = 0; i < e.touches.length; i++) {
        const t = e.touches[i];
        const sp = startPositions.get(t.identifier);
        if (sp && Math.hypot(t.clientX - sp.x, t.clientY - sp.y) > 18) {
          cancelled = true;
          return;
        }
      }
    },
    { passive: true }
  );

  el.addEventListener(
    "touchend",
    (e) => {
      if (!gestureActive) {
        // ジェスチャー外の touchend でも残留フラグは掃除する (状態リーク防止)。
        if (e.touches.length === 0) {
          cancelled = false;
          startPositions.clear();
          el._fingerScrollTouched = false;
        }
        return;
      }
      if (e.touches.length > 0) return;
      const elapsed = Date.now() - startTime;
      const hasUnrolledTouchStroke = !!el._touchActionUnrolled;
      const valid =
        !cancelled &&
        !el._fingerScrollTouched && // v0.7.6: 指スクロールが始まった接触はタップ扱いにしない
        !hasUnrolledTouchStroke &&
        plugin.directWriteMode &&
        elapsed <= 350 &&
        (maxFingers === 2 || maxFingers === 3);
      const fingers = maxFingers;
      reset();
      if (!valid) return;
      const now = Date.now();
      if (plugin._lastMultiTapAt && now - plugin._lastMultiTapAt < 220) return;
      plugin._lastMultiTapAt = now;
      if (fingers === 2 && typeof onUndo === "function") onUndo();
      else if (fingers === 3 && typeof onRedo === "function") onRedo();
    },
    { passive: true }
  );

  el.addEventListener("touchcancel", reset, { passive: true });
}

// ===========================================================================
// v0.7.6: オートモード（指スクロール / ペン描画の自動判別）
// ===========================================================================
const INK_MODE_NEXT = Object.freeze({ auto: "scroll", scroll: "draw", draw: "auto" });
const INK_MODE_LABEL = Object.freeze({ auto: "自動", scroll: "閲覧", draw: "描画" });
const INK_MODE_ICON = Object.freeze({ auto: "sparkles", scroll: "hand", draw: "pencil" });
const INK_MODE_TITLE = Object.freeze({
  auto: "現在: 自動（ペンで描画・指でスクロール。タップで閲覧に切替）",
  scroll: "現在: 閲覧（指1本でページを動かせます。タップで描画に切替）",
  draw: "現在: 描画（従来の描画モード。タップで自動に切替）",
});
const INK_MODE_NOTICE = Object.freeze({
  auto: "自動モード: ペンで描画・指でスクロール",
  scroll: "閲覧モード: 指1本でページを動かせます（描画はできません）",
  draw: "描画モード: 書き込みできます（指スクロールなし）",
});

const THUMB_MAX_DIM_PX = 112; // 親指帯の上限辺（実測で調整可能）
const THUMB_MAX_AREA_PX2 = THUMB_MAX_DIM_PX * THUMB_MAX_DIM_PX; // 親指帯の上限面積（112^2）
const THUMB_MOVE_START_PX = 16; // 親指帯のスクロール開始距離

const FINGER_SCROLL = Object.freeze({
  MOVE_START_PX: 8, // 開始点からこの距離を超えたらスクロール開始
  THUMB_MOVE_START_PX, // 親指帯のスクロール開始距離
  MAX_DIM_PX: 80, // 掌ガード: max(width,height) <= 80
  MAX_AREA_PX2: 9000, // 掌ガード: width*height <= 9000
  THUMB_MAX_DIM_PX, // 掌ガード2段目（親指帯）: max(width,height) <= 112
  THUMB_MAX_AREA_PX2, // 掌ガード2段目（親指帯）: width*height <= 112^2
  REWIND_MS: 400, // ペン着地時に巻き戻す: スクロール開始からの経過上限
  REWIND_MAX_DISP_PX: 48, // ペン着地時に巻き戻す: 累積変位の上限
  COOLDOWN_MS: 700, // ペン離脱後に指スクロールを始めない時間
  FLING_STALE_MS: 80, // 最終 move からこれ以上経っていれば慣性なし
  VEL_WINDOW_MS: 100, // 速度サンプル保持/算出の窓
  VEL_MAX: 6.0, // px/ms
  DECAY_PER_MS: 0.0032, // v *= exp(-DECAY * dt)
  DT_MAX_MS: 50,
  V_MIN: 0.04, // px/ms（これ未満で慣性停止）
  STALE_POINTER_MS: 15000, // 離脱イベントを取りこぼしたポインタ記録の掃除
});
const FINGER_SCROLL_WATCHDOG_NON_IDLE_MS = 3000;
const FINGER_SCROLL_WATCHDOG_INERTIA_STALL_MS = 1000;
const PDF_ACTIVE_POINTER_STALE_MS = 1500;
const FINGER_SCROLL_CLAIM_HISTORY_MAX = 8;

/**
 * v0.9.6: タッチ接触サイズを2段の掌ガードで分類する純関数。
 * - "finger": max(w,h) <= 80 かつ w*h <= 9000
 * - "thumb": 80 < max(w,h) <= THUMB_MAX_DIM_PX かつ w*h <= THUMB_MAX_DIM_PX^2
 * - "palm-dim": max(w,h) > THUMB_MAX_DIM_PX
 * - "palm-area": max(w,h) <= THUMB_MAX_DIM_PX かつ w*h > thumbMaxArea
 * - null: サイズ情報なし/不正
 */
function classifyTouchSize(w, h, opts = {}) {
  if (
    !(
      typeof w === "number" &&
      Number.isFinite(w) &&
      w > 0 &&
      typeof h === "number" &&
      Number.isFinite(h) &&
      h > 0
    )
  ) {
    return null;
  }
  const maxDim =
    typeof opts.maxDim === "number" && opts.maxDim > 0
      ? opts.maxDim
      : FINGER_SCROLL.MAX_DIM_PX;
  const maxArea =
    typeof opts.maxArea === "number" && opts.maxArea > 0
      ? opts.maxArea
      : FINGER_SCROLL.MAX_AREA_PX2;
  const thumbMaxDim =
    typeof opts.thumbMaxDim === "number" && opts.thumbMaxDim > 0
      ? opts.thumbMaxDim
      : FINGER_SCROLL.THUMB_MAX_DIM_PX;
  const thumbMaxArea =
    typeof opts.thumbMaxArea === "number" && opts.thumbMaxArea > 0
      ? opts.thumbMaxArea
      : thumbMaxDim * thumbMaxDim;

  const max = Math.max(w, h);
  const area = w * h;
  if (max <= maxDim && area <= maxArea) return "finger";
  if (max > thumbMaxDim) return "palm-dim";
  if (area > thumbMaxArea) return "palm-area";
  return "thumb";
}

function formatDiagNumber(v) {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

/**
 * v0.9.6: 同一フレーム内の複数描画要求を1回の rAF に束ねる純ヘルパー。
 * - schedule(): 未予約なら rAF 予約（予約中なら何もしない）
 * - flush(): 予約中なら rAF を取り消して同期実行し true を返す（未予約なら false）
 * - cancel(): 予約を取り消す（実行しない）
 * - isPending(): 予約中か返す
 */
function createCoalescedRenderer(raf, caf, fn) {
  const rafFn =
    typeof raf === "function"
      ? raf
      : (cb) =>
          typeof requestAnimationFrame === "function"
            ? requestAnimationFrame(cb)
            : (cb(), null);
  const cafFn =
    typeof caf === "function"
      ? caf
      : (id) => {
          if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
        };
  let rafId = null;
  let pending = false;

  const run = () => {
    if (!pending) return;
    pending = false;
    rafId = null;
    fn();
  };

  const schedule = () => {
    if (pending) return;
    pending = true;
    const id = rafFn(run);
    if (pending) rafId = id;
  };

  const flush = () => {
    if (!pending) return false;
    const id = rafId;
    pending = false;
    rafId = null;
    if (id !== null && id !== undefined) cafFn(id);
    fn();
    return true;
  };

  const cancel = () => {
    if (!pending && (rafId === null || rafId === undefined)) return false;
    const id = rafId;
    pending = false;
    rafId = null;
    if (id !== null && id !== undefined) cafFn(id);
    return true;
  };

  const isPending = () => pending;

  return { schedule, flush, cancel, isPending };
}

/**
 * 指スクロール・コントローラ（プラグインに1つ。3面の pointerdown ハンドラから claim() を呼ぶ）。
 * 状態: idle → pending(候補) → scrolling → inertia → idle
 * window レベルの capture リスナで全ポインタを追跡し、ペン着地・マルチタッチ・クールダウンを面に依らず一元判定する。
 */
class FingerScrollController {
  constructor(plugin, env = {}) {
    this.plugin = plugin;
    this.now =
      env.now ||
      (() => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()));
    this.raf = env.raf || ((cb) => requestAnimationFrame(cb));
    this.caf = env.caf || ((id) => cancelAnimationFrame(id));
    this.target = env.target || (typeof window !== "undefined" ? window : null);
    this.doc = env.doc || (typeof document !== "undefined" ? document : null);
    this.touching = new Map(); // pointerId -> { type, seen }
    this.penIds = new Set(); // ペン的ポインタ（離脱でクールダウン開始）
    this.suppressed = new Set(); // 候補化しないポインタ
    this.multiBlock = false; // 全ポインタが離れるまで候補化しない
    this.cooldownUntil = 0;
    this.cand = null;
    this.lastClaimDiag = "";
    this.claimHistory = []; // v0.9.5: 直近8件の claim 結果履歴
    this.lastPointerDownDiag = "";
    this.lastScrollSessionDiag = "";
    this.lastExplicitScroller = null;
    this.inertia = null;
    this.recoveryCount = 0; // v0.9.5: 自己回復回数
    this.lastRecoveryReason = ""; // v0.9.5: 直近の自己回復理由
    this.lastRecoveryAt = null;
    this._attached = false;
    this._h = {
      down: (e) => this.onPointerDown(e),
      move: (e) => this.onPointerMove(e),
      up: (e) => this.onPointerUp(e),
      lost: (e) => this.onLostPointerCapture(e),
      vis: () => {
        if (this.doc && this.doc.visibilityState === "hidden") this.onModeChange();
      },
      blur: (e) => {
        if (!e || e.target !== this.target) return;
        this.onModeChange();
      },
      pagehide: () => this.onModeChange(), // v0.7.6 fix: ページ離脱/BFCache 入りでも完全リセット
    };
  }

  get state() {
    if (this.inertia) return "inertia";
    if (this.cand) return this.cand.scrolling ? "scrolling" : "pending";
    return "idle";
  }

  attach() {
    if (this._attached || !this.target) return;
    this._attached = true;
    const t = this.target;
    const o = { capture: true, passive: true };
    t.addEventListener("pointerdown", this._h.down, o);
    t.addEventListener("pointermove", this._h.move, o);
    t.addEventListener("pointerup", this._h.up, o);
    t.addEventListener("pointercancel", this._h.up, o);
    t.addEventListener("lostpointercapture", this._h.lost, o);
    t.addEventListener("blur", this._h.blur, true);
    t.addEventListener("pagehide", this._h.pagehide);
    if (this.doc) this.doc.addEventListener("visibilitychange", this._h.vis);
  }

  detach() {
    if (!this._attached) return;
    this._attached = false;
    const t = this.target;
    t.removeEventListener("pointerdown", this._h.down, true);
    t.removeEventListener("pointermove", this._h.move, true);
    t.removeEventListener("pointerup", this._h.up, true);
    t.removeEventListener("pointercancel", this._h.up, true);
    t.removeEventListener("lostpointercapture", this._h.lost, true);
    t.removeEventListener("blur", this._h.blur, true);
    t.removeEventListener("pagehide", this._h.pagehide);
    if (this.doc) this.doc.removeEventListener("visibilitychange", this._h.vis);
    this.onModeChange();
  }

  isAuto() {
    if (this.plugin?.isViewerMode?.()) return false;
    return this.plugin.inkMode === "auto" && !!this.plugin.directWriteMode;
  }

  // ---- 停止系（冪等） ----
  stopInertia() {
    const it = this.inertia;
    if (!it) return;
    this.inertia = null;
    if (it.rafId !== null) this.caf(it.rafId);
    if (it.surface === "pdf") this.syncOverlays(it.scroller);
  }

  /**
   * モード切替 / visibilitychange / blur / pagehide / 解除: 完全リセット。
   * 慣性停止＋候補破棄（巻き戻しなし）に加え、抑制セット・マルチタッチブロック・ポインタ追跡レコードも全消去する。
   * （15秒の古いレコード掃除 pruneStale は最後の安全弁として残す）
   */
  onModeChange() {
    this.stopInertia();
    this.cancelCandidate({ rewind: false });
    this.suppressed.clear();
    this.multiBlock = false;
    this.touching.clear();
    this.penIds.clear();
  }

  // ---- v0.9.5: 自己回復・ウォッチドッグ・診断 ----
  recordRecovery(reason = "unknown", t = this.now()) {
    this.recoveryCount++;
    this.lastRecoveryReason = reason || "unknown";
    this.lastRecoveryAt = t;
  }

  recover(reason = "watchdog", t = this.now()) {
    this.stopInertia();
    this.cancelCandidate({ rewind: false, reason, t });
    this.suppressed.clear();
    this.multiBlock = false;
    this.touching.clear();
    this.penIds.clear();
    this.recordRecovery(reason, t);
  }

  isWatchdogStalled(t = this.now()) {
    if (this.inertia) {
      return t - this.inertia.last > FINGER_SCROLL_WATCHDOG_INERTIA_STALL_MS;
    }
    if (this.cand) {
      return !this.touching.has(this.cand.id);
    }
    return false;
  }

  recordClaimDiag(text) {
    this.lastClaimDiag = text;
    this.claimHistory.push({ at: Date.now(), text });
    if (this.claimHistory.length > FINGER_SCROLL_CLAIM_HISTORY_MAX) {
      this.claimHistory.shift();
    }
  }

  getDiagSnapshot(t = this.now()) {
    const cand = this.cand
      ? {
          id: this.cand.id,
          ageMs: Math.max(0, Math.round(t - (this.cand.createdAt ?? this.cand.lastMoveT ?? t))),
          scrolling: !!this.cand.scrolling,
          captureLost: !!this.cand.captureLost,
          sinceMoveMs: Math.max(0, Math.round(t - (this.cand.lastMoveT ?? t))),
          inTouching: this.touching.has(this.cand.id),
          sizeTier: this.cand.sizeTier || "finger",
        }
      : null;
    const touching = Array.from(this.touching.entries()).map(([id, rec]) => ({
      id,
      type: rec.type || "?",
      ageMs: Math.max(0, Math.round(t - rec.seen)),
      isPen: this.penIds.has(id),
    }));
    const cooldownRemainMs = Math.max(0, Math.round(this.cooldownUntil - t));
    const inertia = this.inertia
      ? {
          ageMs: Math.max(0, Math.round(t - (this.inertia.startedAt ?? this.inertia.last ?? t))),
          sinceTickMs: Math.max(0, Math.round(t - (this.inertia.last ?? t))),
        }
      : null;
    return {
      state: this.state,
      cand,
      touching,
      suppressedSize: this.suppressed.size,
      multiBlock: !!this.multiBlock,
      cooldownRemainMs,
      inertia,
      recoveryCount: this.recoveryCount,
      lastRecoveryReason: this.lastRecoveryReason || "",
      claimHistory: this.claimHistory.slice(),
    };
  }

  formatStateDiagLine(t = this.now()) {
    const s = this.getDiagSnapshot(t);
    const candStr = s.cand
      ? `id=${s.cand.id}(age=${s.cand.ageMs}ms,scr=${s.cand.scrolling ? 1 : 0},lost=${s.cand.captureLost ? 1 : 0},mv=${s.cand.sinceMoveMs}ms,inT=${s.cand.inTouching ? 1 : 0})`
      : "なし";
    const touchStr =
      s.touching.length > 0
        ? s.touching.map((x) => `${x.id}:${x.type}(${x.ageMs}ms)`).join(",")
        : "0";
    const inertiaStr = s.inertia
      ? ` inertia=${s.inertia.ageMs}ms(tick=${s.inertia.sinceTickMs}ms)`
      : "";
    return `state=${s.state} cand=${candStr} touching=[${touchStr}] suppressed=${s.suppressedSize} multiBlock=${s.multiBlock ? 1 : 0} cd=${s.cooldownRemainMs}ms${inertiaStr}`;
  }

  releaseCapture(c) {
    // setPointerCapture は scrolling 確定時のみ行う（c.captured）。未捕捉なら解放しない。
    if (!c || !c.captured) return;
    c.captured = false;
    try {
      c.canvas?.releasePointerCapture?.(c.id);
    } catch (_) {}
  }

  canRewind(c, t) {
    if (!c || !c.scrolling || this.inertia) return false;
    if (t - c.scrollStartAt > FINGER_SCROLL.REWIND_MS) return false;
    return Math.hypot(c.vTop - c.startTop, c.vLeft - c.startLeft) <= FINGER_SCROLL.REWIND_MAX_DISP_PX;
  }

  /** 候補/実行中スクロールを破棄。rewind 条件を満たす場合のみ開始位置へ巻き戻し、それ以外は現在位置で確定。 */
  cancelCandidate({ rewind = false, reason = "reset", t = this.now() } = {}) {
    const c = this.cand;
    if (!c) return;
    this.flushCandidateScroll(c);
    this.cand = null;
    this.releaseCapture(c);
    if (rewind && this.canRewind(c, t)) {
      this.applyCandidateScroll(c, c.startTop, c.startLeft);
    }
    this.recordCandidateDiag(c, reason);
  }

  applyCandidateScroll(c, top, left) {
    if (!c) return;
    c.applyCount++;
    this.applyScroll(c.scroller, top, left, c.surface);
  }

  recordCandidateDiag(c, reason) {
    if (!c) return;
    const started = c.scrollStartTop !== null;
    const moved = started ? Math.round(c.scroller.scrollTop - c.scrollStartTop) : 0;
    const tierLabel = c.sizeTier === "thumb" ? "親指" : "指";
    this.lastScrollSessionDiag = `開始=${started ? "有" : "無"} 適用=${c.applyCount}回 移動=${moved}px 終了=${reason} キャプチャ喪失=${c.captureLost ? "有" : "無"} 帯=${tierLabel}`;
  }

  flushCandidateScroll(c) {
    if (!c || c.scrollRafId === null) return;
    this.caf(c.scrollRafId);
    c.scrollRafId = null;
    this.applyCandidateScroll(c, c.vTop, c.vLeft);
  }

  scheduleCandidateScroll(c) {
    if (c.scrollRafId !== null) return;
    c.scrollRafId = this.raf(() => {
      c.scrollRafId = null;
      if (this.cand === c) this.applyCandidateScroll(c, c.vTop, c.vLeft);
    });
  }

  // ---- window レベルのポインタ追跡 ----
  pruneStale(t = this.now()) {
    for (const [id, rec] of this.touching) {
      if (t - rec.seen > FINGER_SCROLL.STALE_POINTER_MS) {
        this.touching.delete(id);
        this.penIds.delete(id);
        this.suppressed.delete(id);
      }
    }
    if (this.cand && !this.touching.has(this.cand.id)) {
      this.cancelCandidate({ rewind: false, reason: "stale", t });
      this.recordRecovery("prune_cand", t);
    }
    if (this.touching.size === 0) {
      this.multiBlock = false;
      this.suppressed.clear();
    }
  }

  onPointerDown(e) {
    // 任意の pointerdown で慣性を止める
    this.stopInertia();
    const target = e?.target;
    const tagName = typeof target?.tagName === "string" ? target.tagName : "?";
    const targetClass =
      typeof target?.className === "string"
        ? target.className
        : typeof target?.className?.baseVal === "string"
          ? target.className.baseVal
          : "";
    this.lastPointerDownDiag = `target=${tagName}${targetClass ? `.${targetClass.slice(0, 60)}` : ""} type=${e?.pointerType || "?"} w=${e?.width ?? "?"} h=${e?.height ?? "?"} at=${Date.now()}`;
    if (!e || e.pointerType === "mouse") return;
    const t = this.now();
    this.pruneStale(t);
    const id = e.pointerId;
    const penLike = isStylusLikePointer(e);
    // v0.9.5: touch かつ isPrimary のとき、残留した他 touch 系エントリ・別 id cand を掃除（pen は保持）
    if (e.pointerType === "touch" && !penLike && e.isPrimary === true) {
      let cleaned = false;
      for (const [k, rec] of Array.from(this.touching.entries())) {
        if (k === id) continue;
        if (!this.penIds.has(k) && rec.type === "touch") {
          this.touching.delete(k);
          this.suppressed.delete(k);
          cleaned = true;
        }
      }
      for (const k of Array.from(this.suppressed)) {
        if (k === id || this.penIds.has(k)) continue;
        const rec = this.touching.get(k);
        if (!rec || rec.type === "touch") {
          this.suppressed.delete(k);
          cleaned = true;
        }
      }
      if (this.cand && this.cand.id !== id) {
        this.cancelCandidate({ rewind: false, reason: "stale", t });
        cleaned = true;
      }
      if (this.multiBlock && this.penIds.size === 0) {
        this.multiBlock = false;
        cleaned = true;
      }
      if (cleaned) {
        this.recordRecovery("primary_cleanup", t);
      }
    }
    this.touching.set(id, { type: e.pointerType, seen: t });
    if (penLike) this.penIds.add(id);
    // ペン的ポインタ: 条件を満たす場合のみ巻き戻し、触れている全ポインタを抑制対象に登録
    if (penLike) {
      this.cancelCandidate({ rewind: true, reason: "巻き戻し", t });
      for (const k of this.touching.keys()) this.suppressed.add(k);
    }
    // 2本目以降: 候補/実行中をキャンセルし、全ポインタが離れるまで候補化しない
    if (this.touching.size > 1) {
      this.cancelCandidate({ rewind: true, reason: "巻き戻し", t });
      this.multiBlock = true;
    }
  }

  onPointerMove(e) {
    if (!e || e.pointerType === "mouse") return;
    const rec = this.touching.get(e.pointerId);
    const t = this.now();
    if (rec) rec.seen = t;
    const c = this.cand;
    if (!c || e.pointerId !== c.id) return;
    c.samples.push({ t, x: e.clientX, y: e.clientY });
    while (c.samples.length > 0 && t - c.samples[0].t > FINGER_SCROLL.VEL_WINDOW_MS) c.samples.shift();
    c.lastMoveT = t;
    const dx = e.clientX - c.sx;
    const dy = e.clientY - c.sy;
    if (!c.scrolling) {
      const startThreshold =
        c.sizeTier === "thumb"
          ? FINGER_SCROLL.THUMB_MOVE_START_PX
          : FINGER_SCROLL.MOVE_START_PX;
      if (Math.hypot(dx, dy) <= startThreshold) return;
      c.scrolling = true;
      c.scrollStartAt = t;
      c.scrollStartTop = c.scroller.scrollTop;
      c.maxTop = Math.max(0, c.scroller.scrollHeight - c.scroller.clientHeight);
      c.maxLeft = Math.max(0, c.scroller.scrollWidth - c.scroller.clientWidth);
      // v0.7.6 fix: setPointerCapture は pending→scrolling 確定（8px超）時に行う。失敗してもスクロールは継続。
      try {
        c.canvas?.setPointerCapture?.(c.id);
        c.captured = true;
      } catch (_) {}
      // 既存のタップ系ジェスチャ認識器（2本指Undo/3本指Redo）がこの接触を数えないよう共有
      if (c.canvas) c.canvas._fingerScrollTouched = true;
    }
    const requestedTop = c.startTop - dy;
    const requestedLeft = c.startLeft - dx;
    if (dy < 0 && requestedTop >= c.maxTop) {
      c.maxTop = Math.max(0, c.scroller.scrollHeight - c.scroller.clientHeight);
    }
    if (dx < 0 && requestedLeft >= c.maxLeft) {
      c.maxLeft = Math.max(0, c.scroller.scrollWidth - c.scroller.clientWidth);
    }
    c.vTop = Math.min(c.maxTop, Math.max(0, requestedTop));
    c.vLeft = Math.min(c.maxLeft, Math.max(0, requestedLeft));
    this.scheduleCandidateScroll(c);
  }

  onPointerUp(e) {
    if (!e || e.pointerType === "mouse") return;
    const id = e.pointerId;
    const t = this.now();
    this.touching.delete(id);
    this.suppressed.delete(id);
    if (this.penIds.delete(id)) this.cooldownUntil = t + FINGER_SCROLL.COOLDOWN_MS;
    const c = this.cand;
    if (c && c.id === id) {
      this.flushCandidateScroll(c);
      this.cand = null;
      this.releaseCapture(c);
      this.recordCandidateDiag(
        c,
        c.captureLost ? "lostcapture継続" : e.type === "pointercancel" ? "cancel" : "up"
      );
      // pointercancel では慣性へ移行せず全停止
      if (e.type !== "pointercancel" && c.scrolling) this.maybeStartInertia(c, t);
    }
    if (this.touching.size === 0) {
      this.multiBlock = false;
      this.suppressed.clear();
    }
  }

  onLostPointerCapture(e) {
    const c = this.cand;
    if (!c || !e || e.pointerId !== c.id) return;
    this.flushCandidateScroll(c);
    if (this.touching.has(c.id)) {
      c.captureLost = true;
      return;
    }
    this.cand = null;
    this.recordCandidateDiag(c, "lostcapture継続");
  }

  // ---- 面の pointerdown ハンドラから呼ぶ: 指スクロール候補として引き受けるか ----
  // true を返した場合、面のハンドラは描画処理に進まず return すること。
  claim(e, canvas, surface, { strokeActive = false } = {}) {
    const reject = (reason) => {
      this.recordClaimDiag(reason);
      return false;
    };
    const diagMeta = (ev) => {
      const parts = [`surface=${surface || "?"}`, `type=${ev?.pointerType || "?"}`];
      if (ev) {
        if (typeof ev.width === "number") parts.push(`w=${ev.width}`);
        if (typeof ev.height === "number") parts.push(`h=${ev.height}`);
      }
      return ` ${parts.join(" ")}`;
    };
    if (!e) return reject(`棄却:イベント無し${diagMeta(e)}`);
    if (!this.isAuto()) return reject(`棄却:モード/編集OFF${diagMeta(e)}`);
    if (e.pointerType !== "touch") return reject(`棄却:pen${diagMeta(e)}`);
    const hasWidth = typeof e.width === "number" && e.width > 0;
    const hasHeight = typeof e.height === "number" && e.height > 0;
    if (!hasWidth && !hasHeight) return reject(`棄却:サイズ無し${diagMeta(e)}`);
    if (isStylusLikePointer(e)) return reject(`棄却:ペン的接触${diagMeta(e)}`);
    const w = e.width;
    const h = e.height;
    const sizeTier = classifyTouchSize(w, h);
    if (!sizeTier) return reject(`棄却:サイズ無し${diagMeta(e)}`);
    const maxDim = Math.max(w, h);
    const area = w * h;
    if (sizeTier === "palm-dim") {
      return reject(
        `棄却:掌ガード(辺${formatDiagNumber(maxDim)}>${FINGER_SCROLL.THUMB_MAX_DIM_PX})${diagMeta(e)}`
      );
    }
    if (sizeTier === "palm-area") {
      return reject(
        `棄却:掌ガード(面積${formatDiagNumber(area)}>${FINGER_SCROLL.THUMB_MAX_AREA_PX2})${diagMeta(e)}`
      );
    }
    if (strokeActive) return reject(`棄却:ストローク中${diagMeta(e)}`);
    const t = this.now();
    if (this.multiBlock || this.touching.size !== 1 || !this.touching.has(e.pointerId))
      return reject(`棄却:マルチタッチ${diagMeta(e)}`);
    if (t < this.cooldownUntil) return reject(`棄却:クールダウン${diagMeta(e)}`);
    if (this.suppressed.has(e.pointerId)) return reject(`棄却:抑制対象${diagMeta(e)}`);
    if (this.cand) return reject(`棄却:候補あり${diagMeta(e)}`);
    this.lastExplicitScroller = null;
    const scroller = this.resolveScroller(canvas, surface);
    const describeScroller = (el) => {
      if (!el) return "(なし)";
      const id = typeof el.id === "string" && el.id ? `#${el.id}` : "";
      const classes =
        typeof el.className === "string"
          ? el.className
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .map((name) => `.${name}`)
              .join("")
          : "";
      const label = id || classes || (el.tagName ? el.tagName.toLowerCase() : "要素");
      let overflowY = "?";
      try {
        const cs =
          this.target && typeof this.target.getComputedStyle === "function"
            ? this.target.getComputedStyle(el)
            : null;
        if (cs) overflowY = cs.overflowY || "?";
      } catch (_) {}
      return `${label} ${el.scrollHeight}/${el.clientHeight} ov=${overflowY}`;
    };
    if (!scroller) {
      this.recordClaimDiag(
        this.lastExplicitScroller
          ? `スクローラ未解決（明示=${describeScroller(this.lastExplicitScroller)}）${diagMeta(e)}`
          : `スクローラ未解決${diagMeta(e)}`
      );
      return true; // スクロールしない（指では描かない）
    }
    this.cand = {
      id: e.pointerId,
      canvas,
      surface,
      scroller,
      sizeTier,
      sx: e.clientX,
      sy: e.clientY,
      startTop: scroller.scrollTop,
      startLeft: scroller.scrollLeft,
      vTop: scroller.scrollTop,
      vLeft: scroller.scrollLeft,
      samples: [{ t, x: e.clientX, y: e.clientY }],
      createdAt: t,
      lastMoveT: t,
      scrolling: false,
      scrollStartAt: 0,
      scrollStartTop: null,
      captured: false,
      captureLost: false,
      applyCount: 0,
      maxTop: 0,
      maxLeft: 0,
      scrollRafId: null,
    };
    const claimPrefix =
      sizeTier === "thumb" ? `候補登録[親指帯 辺=${formatDiagNumber(maxDim)}]` : "候補登録";
    this.recordClaimDiag(`${claimPrefix} scroller=${describeScroller(scroller)}${diagMeta(e)}`);
    return true;
  }

  // ---- スクローラ解決 ----
  static isOverflowing(el) {
    return !!el && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
  }

  resolveScroller(canvas, surface) {
    if (!canvas || typeof canvas.closest !== "function") return null;
    let explicit = null;
    if (surface === "goodnotes") explicit = canvas.closest(".gnote-scroll-container");
    else if (surface === "md") explicit = canvas.closest(".cm-scroller");
    else if (surface === "pdf") {
      explicit =
        typeof this.plugin.resolvePdfScrollEl === "function"
          ? this.plugin.resolvePdfScrollEl(canvas)
          : null;
    }
    this.lastExplicitScroller = explicit;
    if (explicit && FingerScrollController.isOverflowing(explicit)) {
      let cs = null;
      try {
        cs =
          this.target && typeof this.target.getComputedStyle === "function"
            ? this.target.getComputedStyle(explicit)
            : null;
      } catch (_) {}
      const isScrollStyle = (v) => v === "auto" || v === "scroll" || v === "overlay";
      if (!cs || isScrollStyle(cs.overflowY) || isScrollStyle(cs.overflowX)) return explicit;
    }
    return this.findScrollableAncestor(canvas);
  }

  findScrollableAncestor(canvas) {
    const limit = canvas.closest(".workspace-leaf-content");
    const win = this.target;
    const isScrollStyle = (v) => v === "auto" || v === "scroll" || v === "overlay";
    let cur = canvas.parentElement;
    while (cur) {
      let cs = null;
      try {
        cs = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(cur) : null;
      } catch (_) {}
      if (cs) {
        const yOk = isScrollStyle(cs.overflowY) && cur.scrollHeight > cur.clientHeight + 1;
        const xOk = isScrollStyle(cs.overflowX) && cur.scrollWidth > cur.clientWidth + 1;
        if (yOk || xOk) return cur;
      }
      if (cur === limit || (this.doc && cur === this.doc.body)) break;
      cur = cur.parentElement;
    }
    return null;
  }

  // ---- スクロール反映 / 慣性 ----
  applyScroll(el, top, left, surface) {
    if (!el) return;
    let done = false;
    if (typeof el.scrollTo === "function") {
      try {
        el.scrollTo({ top, left, behavior: "instant" });
        done = true;
      } catch (_) {}
    }
    if (!done) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
    if (surface === "pdf") this.syncOverlays(el);
  }

  // PDF 面: 解決したスクローラが onPdfScroll の監視対象と異なる場合のみ手動で再配置を依頼する
  syncOverlays(el) {
    const p = this.plugin;
    if (p && p.observedScrollEl !== el && typeof p.scheduleInkSync === "function") p.scheduleInkSync();
  }

  maybeStartInertia(c, t) {
    if (t - c.lastMoveT >= FINGER_SCROLL.FLING_STALE_MS) return;
    const s = c.samples.filter((p) => c.lastMoveT - p.t <= FINGER_SCROLL.VEL_WINDOW_MS);
    if (s.length < 2) return;
    const first = s[0];
    const last = s[s.length - 1];
    const dt = last.t - first.t;
    if (dt <= 0) return;
    let vx = -(last.x - first.x) / dt; // 指と逆向きにコンテンツが動く
    let vy = -(last.y - first.y) / dt;
    const sp = Math.hypot(vx, vy);
    if (sp > FINGER_SCROLL.VEL_MAX) {
      vx *= FINGER_SCROLL.VEL_MAX / sp;
      vy *= FINGER_SCROLL.VEL_MAX / sp;
    }
    if (Math.hypot(vx, vy) < FINGER_SCROLL.V_MIN) return;
    this.inertia = {
      scroller: c.scroller,
      surface: c.surface,
      top: c.vTop,
      left: c.vLeft,
      vx,
      vy,
      startedAt: t,
      last: t,
      rafId: null,
    };
    this.inertia.rafId = this.raf(() => this.tick());
  }

  tick() {
    const it = this.inertia;
    if (!it) return;
    it.rafId = null;
    const t = this.now();
    const dt = Math.min(FINGER_SCROLL.DT_MAX_MS, Math.max(0, t - it.last));
    it.last = t;
    const f = Math.exp(-FINGER_SCROLL.DECAY_PER_MS * dt);
    it.vx *= f;
    it.vy *= f;
    const el = it.scroller;
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    let nt = it.top + it.vy * dt;
    let nl = it.left + it.vx * dt;
    // 端到達した軸はその軸の速度を 0 にする
    if (nt <= 0 || nt >= maxTop) {
      nt = Math.min(maxTop, Math.max(0, nt));
      it.vy = 0;
    }
    if (nl <= 0 || nl >= maxLeft) {
      nl = Math.min(maxLeft, Math.max(0, nl));
      it.vx = 0;
    }
    it.top = nt;
    it.left = nl;
    this.applyScroll(el, nt, nl, it.surface);
    if (Math.hypot(it.vx, it.vy) < FINGER_SCROLL.V_MIN) {
      this.stopInertia();
      return;
    }
    it.rafId = this.raf(() => this.tick());
  }
}

// ===========================================================================
// GoodNotes 風 手書きノートビュー（.handnote）
// ===========================================================================
class GoodNotesNotebookView extends TextFileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.docData = null;
    this.undoStack = [];
    this.redoStack = [];
    this.zoomScale = 1;
    this.pageEls = [];
    this.lastAppendAt = 0;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;
    this.isPinching = false;
    this.pinchRafId = null;
    this.wheelZoomTimer = null;
    this.resizeObserver = null;
    this.selection = null;
    this.selBarEl = null;
  }

  getViewType() {
    return VIEW_TYPE_GOODNOTES;
  }

  getDisplayText() {
    return this.file ? this.file.basename : "手書きノート";
  }

  getIcon() {
    return "pen-tool";
  }

  getViewData() {
    return JSON.stringify(
      this.docData || {
        version: 1,
        paperType: "grid",
        templatePath: "",
        landscape: false,
        pages: [
          {
            id: "p1",
            paperType: "grid",
            templatePath: "",
            landscape: false,
            templatePage: 1,
            images: [],
            strokes: [],
          },
        ],
      },
      null,
      2
    );
  }

  setViewData(data, clear) {
    if (clear) {
      this.undoStack = [];
      this.redoStack = [];
      this.selection = null;
    }

    let parsed = null;
    try {
      parsed = data && data.trim() ? JSON.parse(data) : null;
    } catch (_) {
      parsed = null;
    }

    if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) {
      parsed = {
        version: 1,
        paperType: "grid",
        templatePath: "",
        landscape: false,
        pages: [
          {
            id: `p_${Date.now()}`,
            paperType: "grid",
            templatePath: "",
            landscape: false,
            templatePage: 1,
            images: [],
            strokes: [],
          },
        ],
      };
    }

    parsed.pages.forEach((p) => {
      if (!Array.isArray(p.strokes)) p.strokes = [];
      if (!Array.isArray(p.images)) p.images = [];
      if (!Array.isArray(p.texts)) p.texts = [];
    });

    this.docData = parsed;
    this.buildAndRender();

    if (this.plugin?.isViewerMode?.()) {
      this.plugin.directWriteMode = false;
    } else {
      this.plugin.directWriteMode = true;
      this.plugin.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
    }
    this.plugin.refreshDockUI();
    this.updateAllCanvasInteractivity();
  }

  requestSave() {
    if (this.plugin?.isViewerMode?.()) return;
    if (typeof super.requestSave === "function") {
      super.requestSave();
    }
  }

  clear() {
    this.docData = null;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;
    this.pageEls = [];
    this.contentEl.empty();
  }

  onOpen() {
    this.contentEl.addClass("gnote-view-content");
    this.resizeObserver = new ResizeObserver(() => {
      if (this.docData) {
        this.relayoutPages();
      }
    });
    this.resizeObserver.observe(this.contentEl);
  }

  onClose() {
    if (this.pinchRafId) {
      cancelAnimationFrame(this.pinchRafId);
      this.pinchRafId = null;
    }
    if (this.wheelZoomTimer) {
      window.clearTimeout(this.wheelZoomTimer);
      this.wheelZoomTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.contentEl.empty();
  }

  buildAndRender() {
    const root = this.contentEl;
    root.empty();
    this.pageEls = [];
    this.clearSelectionUI();

    const viewer = !!this.plugin?.isViewerMode?.();

    const topbar = root.createDiv({ cls: "gnote-topbar" });
    const titleWrap = topbar.createDiv({ cls: "gnote-topbar-title" });
    this.titleLabelEl = titleWrap.createSpan({
      text: `${this.file ? this.file.basename : "手書きノート"}`,
    });
    this.pageCountBadgeEl = titleWrap.createSpan({
      cls: "gnote-page-count-badge",
      text: `全 ${this.docData.pages.length} ページ`,
    });

    const actions = topbar.createDiv({ cls: "gnote-topbar-actions" });
    if (!viewer) {
      actions.createEl("button", { text: "用紙/テンプレ" }).onclick = () => {
        new ChangePageTemplateModal(this.app, this.plugin, this).open();
      };
      actions.createEl("button", { text: "🖼 画像追加" }).onclick = () =>
        this.plugin.openInsertImageFlow();
      actions.createEl("button", { text: "📋 貼付" }).onclick = () =>
        this.pasteClipboardToVisiblePage();

      const addPageBtn = actions.createEl("button", {
        text: "＋ ページ追加",
        cls: "mod-cta",
      });
      addPageBtn.onclick = () => this.appendPage({ scrollIntoView: true });

      actions.createEl("button", { text: "複製", attr: { title: "表示中ページを複製" } }).onclick =
        () => this.duplicateCurrentPage();
      actions.createEl("button", { text: "削除", attr: { title: "表示中ページを削除" } }).onclick =
        () => this.deleteCurrentPage();
      actions.createEl("button", { text: "↑", attr: { title: "表示中ページを前へ移動" } }).onclick =
        () => this.moveCurrentPage(-1);
      actions.createEl("button", { text: "↓", attr: { title: "表示中ページを後ろへ移動" } }).onclick =
        () => this.moveCurrentPage(1);
    }
    actions.createEl("button", {
      text: "PNG書出",
      attr: { title: "表示中ページをPNG画像として書き出す" },
    }).onclick = () => this.exportVisiblePageAsPng();

    const zoomOutBtn = actions.createEl("button", { text: "−", attr: { title: "縮小" } });
    const zoomResetBtn = actions.createEl("button", {
      text: `${Math.round((this.zoomScale || 1) * 100)}%`,
      attr: { title: "倍率リセット" },
    });
    const zoomInBtn = actions.createEl("button", { text: "＋", attr: { title: "拡大" } });
    this.zoomResetBtn = zoomResetBtn;

    const setZoom = (next) => {
      this.zoomScale = Math.min(3.2, Math.max(0.5, Math.round(next * 100) / 100));
      zoomResetBtn.setText(`${Math.round(this.zoomScale * 100)}%`);
      this.relayoutPages();
    };
    zoomOutBtn.onclick = () => setZoom(this.zoomScale - 0.15);
    zoomResetBtn.onclick = () => setZoom(1);
    zoomInBtn.onclick = () => setZoom(this.zoomScale + 0.15);

    const scrollEl = root.createDiv({ cls: "gnote-scroll-container" });
    this.scrollEl = scrollEl;

    const pagesList = scrollEl.createDiv({ cls: "gnote-pages-list" });
    this.pagesListEl = pagesList;

    let pullFooter = null;
    if (!viewer) {
      pullFooter = scrollEl.createDiv({
        cls: "gnote-pull-footer",
        text: "↑ 下端から引き上げて新規ページを追加（タップでも追加）",
      });
      pullFooter.onclick = () => this.appendPage({ scrollIntoView: true });
    }
    this.pullFooterEl = pullFooter;

    this.attachScrollGestures(scrollEl, pullFooter);
    this.rebuildPageElements();

    requestAnimationFrame(() => this.relayoutPages());
  }

  rebuildPageElements() {
    if (!this.pagesListEl || !this.docData) return;
    this.pagesListEl.empty();
    this.pageEls = [];
    this.docData.pages.forEach((pageDef, idx) => {
      this.createPageElement(pageDef, idx);
    });
  }

  attachScrollGestures(scrollEl, pullFooter) {
    let pullTracking = false;
    let pullStartY = 0;
    let pullReady = false;
    let pinchOffsetCenterX = 0;
    let pinchOffsetTopY = 0;
    let pendingTouches = null;

    const resetPullUI = () => {
      pullTracking = false;
      pullReady = false;
      if (!pullFooter) return;
      pullFooter.removeClass("is-ready");
      pullFooter.style.transform = "";
      pullFooter.setText("↑ 下端から引き上げて新規ページを追加（タップでも追加）");
    };

    const applyLiveScaleAtFocal = (nextZoom, midClientX, midClientY, baseZoom, baseOffsetX, baseOffsetTopY) => {
      const ratio = nextZoom / Math.max(0.1, baseZoom);
      this.zoomScale = Math.round(nextZoom * 1000) / 1000;
      this.zoomResetBtn?.setText(`${Math.round(nextZoom * 100)}%`);

      for (const entry of this.pageEls) {
        if (entry._pinchBaseW && entry._pinchBaseH) {
          entry.pageEl.style.width = `${Math.round(entry._pinchBaseW * ratio)}px`;
          entry.pageEl.style.height = `${Math.round(entry._pinchBaseH * ratio)}px`;
        }
      }

      const sr = scrollEl.getBoundingClientRect();
      const curMidX = midClientX - sr.left;
      const curMidY = midClientY - sr.top;
      scrollEl.scrollLeft = Math.max(
        0,
        scrollEl.scrollWidth / 2 + baseOffsetX * ratio - curMidX
      );
      scrollEl.scrollTop = Math.max(0, 16 + baseOffsetTopY * ratio - curMidY);
      this.positionSelectionBar();
    };

    scrollEl.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 2) {
          this.isPinching = true;
          this.pinchStartDist =
            Math.hypot(
              e.touches[0].clientX - e.touches[1].clientX,
              e.touches[0].clientY - e.touches[1].clientY
            ) || 1;
          this.pinchStartZoom = this.zoomScale;

          const midClientX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
          const midClientY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          const listRect = this.pagesListEl.getBoundingClientRect();
          pinchOffsetCenterX = midClientX - (listRect.left + listRect.width / 2);
          pinchOffsetTopY = midClientY - listRect.top;

          for (const entry of this.pageEls) {
            entry._pinchBaseW =
              entry.pageEl.clientWidth || entry._inkCssW || 600;
            entry._pinchBaseH =
              entry.pageEl.clientHeight || entry._inkCssH || 848;
          }
          resetPullUI();
          return;
        }
        if (!pullFooter || this.plugin?.isViewerMode?.()) return;
        if (e.touches.length !== 1 || this.isPinching) return;
        const t = e.touches[0];
        if (this.plugin.directWriteMode) {
          const mode =
            typeof this.plugin.getInputMode === "function"
              ? this.plugin.getInputMode()
              : "smart";
          if (mode !== "pencil") return;
          const isOnActiveCanvas = (el) =>
            !!(
              el &&
              ((typeof el.closest === "function" && el.closest("canvas.gnote-active-canvas")) ||
                (el.classList && el.classList.contains("gnote-active-canvas")))
            );
          if (isOnActiveCanvas(e.target) || isOnActiveCanvas(t.target)) return;
        }
        if (t.touchType === "stylus") return;

        const distToBottom =
          scrollEl.scrollHeight - scrollEl.clientHeight - scrollEl.scrollTop;
        if (distToBottom <= 8) {
          pullTracking = true;
          pullStartY = t.clientY;
          pullReady = false;
        }
      },
      { passive: true }
    );

    scrollEl.addEventListener(
      "touchmove",
      (e) => {
        if (this.isPinching && e.touches.length === 2 && this.pinchStartDist > 0) {
          e.preventDefault();
          const t0 = e.touches[0];
          const t1 = e.touches[1];
          const dist =
            Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY) || 1;
          const nextZoom = Math.min(
            3.2,
            Math.max(0.5, this.pinchStartZoom * (dist / this.pinchStartDist))
          );
          pendingTouches = {
            nextZoom,
            midClientX: (t0.clientX + t1.clientX) / 2,
            midClientY: (t0.clientY + t1.clientY) / 2,
          };
          if (!this.pinchRafId) {
            this.pinchRafId = requestAnimationFrame(() => {
              this.pinchRafId = null;
              if (!pendingTouches || !this.isPinching) return;
              const p = pendingTouches;
              applyLiveScaleAtFocal(
                p.nextZoom,
                p.midClientX,
                p.midClientY,
                this.pinchStartZoom,
                pinchOffsetCenterX,
                pinchOffsetTopY
              );
            });
          }
          return;
        }
        if (!pullFooter || !pullTracking || e.touches.length !== 1) return;
        const t = e.touches[0];
        const pullDelta = pullStartY - t.clientY;
        if (pullDelta > 10) {
          const shift = Math.min(18, (pullDelta - 10) * 0.28);
          pullFooter.style.transform = `translateY(-${shift.toFixed(1)}px)`;
          if (pullDelta >= 56) {
            pullReady = true;
            pullFooter.addClass("is-ready");
            pullFooter.setText("✓ 指を離して新規ページを追加");
          } else {
            pullReady = false;
            pullFooter.removeClass("is-ready");
            pullFooter.setText("↑ もう少し引き上げるとページを追加...");
          }
        }
      },
      { passive: false }
    );

    const onTouchFinish = async (e) => {
      if (this.isPinching && e.touches.length < 2) {
        this.isPinching = false;
        this.pinchStartDist = 0;
        pendingTouches = null;
        if (this.pinchRafId) {
          cancelAnimationFrame(this.pinchRafId);
          this.pinchRafId = null;
        }
        const savedLeft = scrollEl.scrollLeft;
        const savedTop = scrollEl.scrollTop;
        await this.relayoutPages();
        scrollEl.scrollLeft = savedLeft;
        scrollEl.scrollTop = savedTop;
      }
      if (pullTracking && e.touches.length === 0) {
        const shouldAdd = pullReady;
        resetPullUI();
        if (shouldAdd && pullFooter && !this.plugin?.isViewerMode?.()) {
          this.appendPage({ scrollIntoView: true });
        }
      }
    };

    scrollEl.addEventListener("touchend", onTouchFinish, { passive: true });
    scrollEl.addEventListener("touchcancel", onTouchFinish, { passive: true });

    scrollEl.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const listRect = this.pagesListEl.getBoundingClientRect();
        const baseZoom = this.zoomScale;
        const offX = e.clientX - (listRect.left + listRect.width / 2);
        const offY = e.clientY - listRect.top;
        for (const entry of this.pageEls) {
          entry._pinchBaseW = entry.pageEl.clientWidth || entry._inkCssW || 600;
          entry._pinchBaseH = entry.pageEl.clientHeight || entry._inkCssH || 848;
        }
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        const nextZoom = Math.min(3.2, Math.max(0.5, baseZoom * factor));
        applyLiveScaleAtFocal(nextZoom, e.clientX, e.clientY, baseZoom, offX, offY);

        if (this.wheelZoomTimer) window.clearTimeout(this.wheelZoomTimer);
        this.wheelZoomTimer = window.setTimeout(async () => {
          this.wheelZoomTimer = null;
          const sl = scrollEl.scrollLeft;
          const st = scrollEl.scrollTop;
          await this.relayoutPages();
          scrollEl.scrollLeft = sl;
          scrollEl.scrollTop = st;
        }, 140);
      },
      { passive: false }
    );
  }

  getVisiblePageIndex() {
    if (!this.pageEls.length || !this.scrollEl) return 0;
    const sr = this.scrollEl.getBoundingClientRect();
    const midY = sr.top + sr.height / 2;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < this.pageEls.length; i++) {
      const r = this.pageEls[i].pageEl.getBoundingClientRect();
      const center = r.top + r.height / 2;
      const d = Math.abs(center - midY);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  async getPageAspectRatio(pageDef) {
    const landscape = !!pageDef.landscape;
    const defaultAspect = landscape ? 595.28 / 841.89 : 841.89 / 595.28;

    if (pageDef.paperType !== "template" || !pageDef.templatePath) {
      return defaultAspect;
    }

    const tplFile = this.app.vault.getAbstractFileByPath(pageDef.templatePath);
    if (!(tplFile instanceof TFile)) return defaultAspect;

    const ext = tplFile.extension.toLowerCase();
    if (ext === "pdf") {
      try {
        const pdfDoc = await this.plugin.getTemplatePdfDoc(tplFile);
        const pageNum =
          (((pageDef.templatePage || 1) - 1) % Math.max(1, pdfDoc.numPages)) + 1;
        const page = await pdfDoc.getPage(pageNum);
        const vp = page.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) return vp.height / vp.width;
      } catch (_) {}
      return defaultAspect;
    }

    if (TEMPLATE_EXTENSIONS.includes(ext)) {
      try {
        const img = await this.plugin.getTemplateImage(tplFile);
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          return img.naturalHeight / img.naturalWidth;
        }
      } catch (_) {}
    }
    return defaultAspect;
  }

  createPageElement(pageDef, idx) {
    const pageEl = this.pagesListEl.createDiv({
      cls: "gnote-page",
      attr: { "data-page-number": String(idx + 1) },
    });
    pageEl.createDiv({
      cls: "gnote-page-badge",
      text: `${idx + 1} / ${this.docData.pages.length}`,
    });

    const bgCanvas = document.createElement("canvas");
    bgCanvas.className = "gnote-bg-canvas";
    pageEl.appendChild(bgCanvas);

    const imgCanvas = document.createElement("canvas");
    imgCanvas.className = "gnote-img-canvas";
    pageEl.appendChild(imgCanvas);

    const inkCanvas = document.createElement("canvas");
    inkCanvas.className = "gnote-ink-canvas";
    pageEl.appendChild(inkCanvas);

    const activeCanvas = document.createElement("canvas");
    activeCanvas.className = "gnote-active-canvas";
    pageEl.appendChild(activeCanvas);

    const entry = { pageDef, pageEl, bgCanvas, imgCanvas, inkCanvas, activeCanvas, idx };
    this.pageEls.push(entry);
    this.bindPageInkEvents(entry);
    return entry;
  }

  async relayoutPages() {
    if (!this.scrollEl || !this.docData) return;
    const containerW = Math.max(280, this.scrollEl.clientWidth - 28);
    const baseW = Math.min(780, containerW);
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);

    for (let i = 0; i < this.pageEls.length; i++) {
      const entry = this.pageEls[i];
      entry.idx = i;
      entry.pageEl.setAttribute("data-page-number", String(i + 1));
      const badge = entry.pageEl.querySelector(".gnote-page-badge");
      if (badge) badge.setText(`${i + 1} / ${this.docData.pages.length}`);

      const aspect = await this.getPageAspectRatio(entry.pageDef);
      const cssW = Math.round(baseW * this.zoomScale);
      const cssH = Math.round(cssW * aspect);

      entry.pageEl.style.width = `${cssW}px`;
      entry.pageEl.style.height = `${cssH}px`;

      const bgKey = `${cssW}x${cssH}x${dpr}::${entry.pageDef.paperType}::${
        entry.pageDef.templatePath || ""
      }::${entry.pageDef.templatePage || 1}::${!!entry.pageDef.landscape}`;

      if (entry._bgKey !== bgKey) {
        entry._bgKey = bgKey;
        entry.bgCanvas.width = Math.round(cssW * dpr);
        entry.bgCanvas.height = Math.round(cssH * dpr);
        await this.renderPageBackground(entry, cssW, cssH, dpr);
      }

      if (entry._inkCssW !== cssW || entry._inkCssH !== cssH || entry._inkDpr !== dpr) {
        entry._inkCssW = cssW;
        entry._inkCssH = cssH;
        entry._inkDpr = dpr;
        entry.imgCanvas.width = Math.round(cssW * dpr);
        entry.imgCanvas.height = Math.round(cssH * dpr);
        entry.inkCanvas.width = Math.round(cssW * dpr);
        entry.inkCanvas.height = Math.round(cssH * dpr);
        entry.activeCanvas.width = Math.round(cssW * dpr);
        entry.activeCanvas.height = Math.round(cssH * dpr);
      }

      await this.renderPageImages(entry);
      if (entry.activeCanvas && !entry.activeCanvas._inkBound) {
        this.bindPageInkEvents(entry);
      }
      this.applyInteractivityToCanvas(entry.activeCanvas);
      this.renderPageInk(entry);
    }

    this.pageCountBadgeEl?.setText(`全 ${this.docData.pages.length} ページ`);
    this.positionSelectionBar();
  }

  async renderPageBackground(entry, cssW, cssH, dpr) {
    const ctx = entry.bgCanvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cssW, cssH);

    const { paperType, templatePath, templatePage, landscape } = entry.pageDef;

    if (paperType === "template" && templatePath) {
      const tplFile = this.app.vault.getAbstractFileByPath(templatePath);
      if (tplFile instanceof TFile) {
        const ext = tplFile.extension.toLowerCase();
        if (ext === "pdf") {
          try {
            const pdfDoc = await this.plugin.getTemplatePdfDoc(tplFile);
            const pNum = (((templatePage || 1) - 1) % Math.max(1, pdfDoc.numPages)) + 1;
            const page = await pdfDoc.getPage(pNum);
            const baseVp = page.getViewport({ scale: 1 });
            const scale = (cssW * dpr) / baseVp.width;
            const vp = page.getViewport({ scale });
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, entry.bgCanvas.width, entry.bgCanvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            return;
          } catch (err) {
            new Notice(`PDFテンプレート描画エラー: ${err?.message || err}`);
          }
        } else if (TEMPLATE_EXTENSIONS.includes(ext)) {
          try {
            const img = await this.plugin.getTemplateImage(tplFile);
            if (img) {
              ctx.drawImage(img, 0, 0, cssW, cssH);
              return;
            }
          } catch (err) {
            new Notice(`画像テンプレート描画エラー: ${err?.message || err}`);
          }
        }
      }
    }

    const ptPerMm = 72 / 25.4;
    const basePtW = landscape ? 841.89 : 595.28;
    const pxPerPt = cssW / basePtW;

    if (paperType === "grid") {
      const step = 5 * ptPerMm * pxPerPt;
      ctx.save();
      let col = 0;
      for (let x = step; x < cssW - 1; x += step) {
        col += 1;
        ctx.strokeStyle = col % 5 === 0 ? "#c3ccd8" : "#e1e7ef";
        ctx.lineWidth = col % 5 === 0 ? 0.9 : 0.6;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, cssH);
        ctx.stroke();
      }
      let row = 0;
      for (let y = step; y < cssH - 1; y += step) {
        row += 1;
        ctx.strokeStyle = row % 5 === 0 ? "#c3ccd8" : "#e1e7ef";
        ctx.lineWidth = row % 5 === 0 ? 0.9 : 0.6;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(cssW, y);
        ctx.stroke();
      }
      ctx.restore();
    } else if (paperType === "dot") {
      const step = 5 * ptPerMm * pxPerPt;
      ctx.save();
      ctx.fillStyle = "#b9c2cf";
      for (let x = step; x < cssW - 1; x += step) {
        for (let y = step; y < cssH - 1; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    } else if (paperType === "lined") {
      const step = 7 * ptPerMm * pxPerPt;
      const mx = 36 * pxPerPt;
      const topY = 54 * pxPerPt;
      const bottomY = cssH - 42 * pxPerPt;
      ctx.save();
      ctx.strokeStyle = "#d0d8e4";
      ctx.lineWidth = 0.85;
      for (let y = topY; y <= bottomY; y += step) {
        ctx.beginPath();
        ctx.moveTo(mx, y);
        ctx.lineTo(cssW - mx, y);
        ctx.stroke();
      }
      ctx.restore();
    } else if (paperType === "cornell") {
      const step = 7 * ptPerMm * pxPerPt;
      const mx = 28 * pxPerPt;
      const headerY = 74 * pxPerPt;
      const cueX = cssW * 0.28;
      const summaryY = cssH - 110 * pxPerPt;
      ctx.save();
      ctx.strokeStyle = "#e3e8f0";
      ctx.lineWidth = 0.75;
      for (let y = headerY + step; y < summaryY - 4; y += step) {
        ctx.beginPath();
        ctx.moveTo(cueX + 6, y);
        ctx.lineTo(cssW - mx, y);
        ctx.stroke();
      }
      ctx.strokeStyle = "#8fa1b8";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(mx, headerY);
      ctx.lineTo(cssW - mx, headerY);
      ctx.moveTo(cueX, headerY);
      ctx.lineTo(cueX, summaryY);
      ctx.moveTo(mx, summaryY);
      ctx.lineTo(cssW - mx, summaryY);
      ctx.stroke();
      ctx.restore();
    }
  }

  renderPageImages(entry) {
    const ctx = entry.imgCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = entry._inkDpr || window.devicePixelRatio || 1;
    const w = entry._inkCssW || entry.imgCanvas.clientWidth || 1;
    const h = entry._inkCssH || entry.imgCanvas.clientHeight || 1;

    const images = entry.pageDef.images || [];
    const missing = [];

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (const imgObj of images) {
      const f = this.app.vault.getAbstractFileByPath(imgObj.path);
      if (!(f instanceof TFile)) continue;
      const cached = this.plugin.getCachedTemplateImageSync(f);
      if (cached) {
        ctx.drawImage(cached, imgObj.x * w, imgObj.y * h, imgObj.w * w, imgObj.h * h);
      } else {
        missing.push(f);
      }
    }

    if (missing.length > 0) {
      return Promise.all(missing.map((f) => this.plugin.getTemplateImage(f).catch(() => null))).then(
        () => {
          this.renderPageImages(entry);
        }
      );
    }
  }

  renderPageInk(entry) {
    const ctx = get2dContext(entry.inkCanvas, false);
    if (!ctx) return;
    const dpr = entry._inkDpr || window.devicePixelRatio || 1;
    const w = entry._inkCssW || entry.inkCanvas.clientWidth || 1;
    const h = entry._inkCssH || entry.inkCanvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const strokes = entry.pageDef.strokes || [];
    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;
    const dynamicFeel = this.plugin.settings.dynamicStrokeFeel !== false;
    const tapeRevealed = !!this.plugin.tapeRevealed;

    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), {
        showEndpointHandle: false,
        dynamicFeel,
        tapeRevealed,
      });
    }
    drawTextsCommon(ctx, entry.pageDef.texts || [], w, h);
    this.renderPageActive(entry);
  }

  renderPageActive(
    entry,
    {
      activeStroke = null,
      predictedPoints = null,
      lassoPts = null,
      eraserCursor = null,
      shapePreview = null,
      laserPts = null,
    } = {}
  ) {
    if (!entry.activeCanvas) return;
    const ctx = get2dContext(entry.activeCanvas, true);
    if (!ctx) return;
    const dpr = entry._inkDpr || window.devicePixelRatio || 1;
    const w = entry._inkCssW || entry.activeCanvas.clientWidth || entry.inkCanvas.clientWidth || 1;
    const h =
      entry._inkCssH || entry.activeCanvas.clientHeight || entry.inkCanvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;
    const tapeRevealed = !!this.plugin.tapeRevealed;

    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: true,
          predictedPoints,
          dynamicFeel: this.plugin.settings.dynamicStrokeFeel !== false,
          tapeRevealed,
        }
      );
    }
    if (shapePreview) {
      drawStrokePathCommon(
        ctx,
        shapePreview,
        mapX,
        mapY,
        Math.max(1, (shapePreview.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: false,
          dynamicFeel: false,
          tapeRevealed,
        }
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (eraserCursor) {
      drawEraserCursor(ctx, eraserCursor.x * w, eraserCursor.y * h, eraserCursor.radiusPx);
    }
    if (laserPts && laserPts.length > 0) {
      drawLaserPointer(ctx, laserPts, mapX, mapY);
    }
    if (this.selection && this.selection.pageIndex === entry.idx) {
      const b = this.selection.boundsNorm;
      drawSelectionRectAndHandles(ctx, {
        x: b.minX * w,
        y: b.minY * h,
        w: Math.max(16, (b.maxX - b.minX) * w),
        h: Math.max(16, (b.maxY - b.minY) * h),
      });
    }
  }

  computeSelectionBounds(pageIndex, strokeIndices, imageIndices, textIndices = new Set()) {
    const pageDef = this.docData.pages[pageIndex];
    if (!pageDef) return null;
    const entry = this.pageEls[pageIndex];
    const w = entry?._inkCssW || entry?.inkCanvas?.clientWidth || 600;
    const h = entry?._inkCssH || entry?.inkCanvas?.clientHeight || 840;
    const measureCtx = getScratchMeasureCtx();
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;

    strokeIndices.forEach((idx) => {
      const s = pageDef.strokes[idx];
      if (!s) return;
      for (const p of s.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    });
    imageIndices.forEach((idx) => {
      const im = pageDef.images[idx];
      if (!im) return;
      if (im.x < minX) minX = im.x;
      if (im.y < minY) minY = im.y;
      if (im.x + im.w > maxX) maxX = im.x + im.w;
      if (im.y + im.h > maxY) maxY = im.y + im.h;
    });
    textIndices.forEach((idx) => {
      const t = (pageDef.texts || [])[idx];
      if (!t) return;
      const tb = computeTextBoxNorm(measureCtx, t, w, h);
      if (tb.minX < minX) minX = tb.minX;
      if (tb.minY < minY) minY = tb.minY;
      if (tb.maxX > maxX) maxX = tb.maxX;
      if (tb.maxY > maxY) maxY = tb.maxY;
    });

    if (!isFinite(minX)) return null;
    return {
      minX: Math.max(0, minX - 0.015),
      minY: Math.max(0, minY - 0.012),
      maxX: Math.min(1, maxX + 0.015),
      maxY: Math.min(1, maxY + 0.012),
    };
  }

  clearSelectionUI() {
    const prevIdx = this.selection?.pageIndex;
    this.selection = null;
    if (this.selBarEl) {
      this.selBarEl.remove();
      this.selBarEl = null;
    }
    if (typeof prevIdx === "number" && this.pageEls[prevIdx]) {
      this.renderPageInk(this.pageEls[prevIdx]);
    }
  }

  scaleSelectionFromCenter(factor) {
    if (!this.selection) return;
    const { pageIndex, strokeIndices, imageIndices, textIndices = new Set(), boundsNorm } =
      this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;

    const cx = (boundsNorm.minX + boundsNorm.maxX) / 2;
    const cy = (boundsNorm.minY + boundsNorm.maxY) / 2;

    this.pushUndo(pageIndex);
    strokeIndices.forEach((idx) => {
      const s = pageDef.strokes[idx];
      if (!s) return;
      s.points.forEach((p) => {
        p.x = cx + (p.x - cx) * factor;
        p.y = cy + (p.y - cy) * factor;
      });
      s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
    });
    imageIndices.forEach((idx) => {
      const im = pageDef.images[idx];
      if (!im) return;
      im.x = cx + (im.x - cx) * factor;
      im.y = cy + (im.y - cy) * factor;
      im.w = Math.max(0.04, im.w * factor);
      im.h = Math.max(0.04, im.h * factor);
    });
    textIndices.forEach((idx) => {
      const t = (pageDef.texts || [])[idx];
      if (!t) return;
      t.x = cx + (t.x - cx) * factor;
      t.y = cy + (t.y - cy) * factor;
      t.sizeNorm = Math.min(0.15, Math.max(0.01, (t.sizeNorm || 0.026) * factor));
    });

    const newBounds = this.computeSelectionBounds(
      pageIndex,
      strokeIndices,
      imageIndices,
      textIndices
    );
    if (newBounds) this.selection.boundsNorm = newBounds;
    if (imageIndices.size > 0) this.renderPageImages(entry);
    this.renderPageInk(entry);
    this.positionSelectionBar();
    this.requestSave();
  }

  scaleSelectedStrokeWidth(factor) {
    if (!this.selection) return;
    const { pageIndex, strokeIndices } = this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry || strokeIndices.size === 0) return;

    this.pushUndo(pageIndex);
    strokeIndices.forEach((idx) => {
      const s = pageDef.strokes[idx];
      if (s) {
        s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
      }
    });
    this.renderPageInk(entry);
    this.requestSave();
  }

  showSelectionUI(pageIndex, strokeIndices, imageIndices, textIndices = new Set()) {
    this.clearSelectionUI();
    const boundsNorm = this.computeSelectionBounds(
      pageIndex,
      strokeIndices,
      imageIndices,
      textIndices
    );
    if (!boundsNorm) return;
    this.selection = { pageIndex, strokeIndices, imageIndices, textIndices, boundsNorm };

    const entry = this.pageEls[pageIndex];
    if (!entry) return;
    this.renderPageInk(entry);

    const canEditSingleText =
      textIndices.size === 1 && strokeIndices.size === 0 && imageIndices.size === 0;
    const singleTextIdx = canEditSingleText ? Array.from(textIndices)[0] : -1;

    this.selBarEl = createGoodNotesSelectionBar(entry.pageEl, {
      plugin: this.plugin,
      hasStrokes: strokeIndices.size > 0,
      hasImages: imageIndices.size > 0,
      hasTexts: textIndices.size > 0,
      onScaleFactor: (factor) => this.scaleSelectionFromCenter(factor),
      onStrokeWidthFactor: (factor) => this.scaleSelectedStrokeWidth(factor),
      onRecolor: (color) => this.recolorSelectedStrokes(color),
      onEditText: canEditSingleText
        ? () => {
            const pageDef = this.docData.pages[pageIndex];
            const existing = pageDef?.texts?.[singleTextIdx];
            if (!existing) return;
            new TextBoxModal(this.app, this.plugin, {
              initialText: existing.text,
              initialColor: existing.color,
              initialSizeNorm: existing.sizeNorm,
              isEdit: true,
              onConfirm: ({ text, color, sizeNorm }) => {
                this.pushUndo(pageIndex);
                existing.text = text;
                existing.color = color;
                existing.sizeNorm = sizeNorm;
                const nextB = this.computeSelectionBounds(
                  pageIndex,
                  strokeIndices,
                  imageIndices,
                  textIndices
                );
                if (nextB && this.selection) this.selection.boundsNorm = nextB;
                this.renderPageInk(entry);
                this.positionSelectionBar();
                this.requestSave();
              },
            }).open();
          }
        : null,
      onTranscribe: () => this.transcribeSelection(),
      onCopy: () => {
        this.copySelectionToClipboard();
        new Notice("選択範囲をコピーしました（「貼付」で貼り付け可）");
      },
      onCut: () => {
        this.copySelectionToClipboard();
        this.deleteSelectedItems();
        new Notice("切り取りました");
      },
      onDuplicate: () => {
        this.copySelectionToClipboard();
        this.pasteClipboardToPage(pageIndex, 0.03, 0.03);
      },
      onDelete: () => this.deleteSelectedItems(),
      onClose: () => this.clearSelectionUI(),
    });

    this.selBarEl._reposition = () => this.positionSelectionBar();
    this.positionSelectionBar();
    requestAnimationFrame(() => this.positionSelectionBar());
  }

  async transcribeSelection() {
    if (!this.selection) return;
    const { pageIndex, strokeIndices, imageIndices, textIndices = new Set(), boundsNorm } =
      this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;
    const w = entry._inkCssW || entry.inkCanvas.clientWidth || 780;
    const h = entry._inkCssH || entry.inkCanvas.clientHeight || 1100;
    const strokes = Array.from(strokeIndices)
      .map((i) => pageDef.strokes[i])
      .filter(Boolean);
    const images = Array.from(imageIndices)
      .map((i) => pageDef.images[i])
      .filter(Boolean);
    const texts = Array.from(textIndices)
      .map((i) => (pageDef.texts || [])[i])
      .filter(Boolean);
    await this.plugin.transcribeSelectionItems({
      strokes,
      images,
      texts,
      boundsPx: {
        minX: boundsNorm.minX * w,
        minY: boundsNorm.minY * h,
        maxX: boundsNorm.maxX * w,
        maxY: boundsNorm.maxY * h,
      },
      pageW: w,
      pageH: h,
      isMd: false,
    });
  }

  positionSelectionBar() {
    if (!this.selection || !this.selBarEl) return;
    const entry = this.pageEls[this.selection.pageIndex];
    if (!entry) return;
    const w = entry._inkCssW || entry.pageEl.clientWidth || 400;
    const h = entry._inkCssH || entry.pageEl.clientHeight || 500;
    const b = this.selection.boundsNorm;
    positionBarNearBox(
      this.selBarEl,
      { x: b.minX * w, y: b.minY * h, w: (b.maxX - b.minX) * w, h: (b.maxY - b.minY) * h },
      w,
      h
    );
  }

  copySelectionToClipboard() {
    if (!this.selection) return;
    const pageDef = this.docData.pages[this.selection.pageIndex];
    if (!pageDef) return;
    const b = this.selection.boundsNorm;
    const strokes = [];
    this.selection.strokeIndices.forEach((idx) => {
      const s = pageDef.strokes[idx];
      if (s) {
        strokes.push({
          ...s,
          points: s.points.map((p) => ({ ...p, x: p.x - b.minX, y: p.y - b.minY })),
        });
      }
    });
    const images = [];
    this.selection.imageIndices.forEach((idx) => {
      const im = pageDef.images[idx];
      if (im) {
        images.push({ ...im, x: im.x - b.minX, y: im.y - b.minY });
      }
    });
    const texts = [];
    (this.selection.textIndices || new Set()).forEach((idx) => {
      const t = (pageDef.texts || [])[idx];
      if (t) {
        texts.push({ ...t, x: t.x - b.minX, y: t.y - b.minY });
      }
    });
    this.plugin.lassoClipboard = { type: "selection", strokes, images, texts };
  }

  deleteSelectedItems() {
    if (!this.selection) return;
    const { pageIndex, strokeIndices, imageIndices, textIndices = new Set() } = this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;

    this.pushUndo(pageIndex);
    pageDef.strokes = pageDef.strokes.filter((_, idx) => !strokeIndices.has(idx));
    pageDef.images = pageDef.images.filter((_, idx) => !imageIndices.has(idx));
    pageDef.texts = (pageDef.texts || []).filter((_, idx) => !textIndices.has(idx));

    this.clearSelectionUI();
    this.renderPageImages(entry);
    this.renderPageInk(entry);
    this.requestSave();
  }

  recolorSelectedStrokes(newColor) {
    if (!this.selection) return;
    const { pageIndex, strokeIndices, textIndices = new Set() } = this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry || (strokeIndices.size === 0 && textIndices.size === 0)) return;

    this.pushUndo(pageIndex);
    strokeIndices.forEach((idx) => {
      if (pageDef.strokes[idx]) {
        pageDef.strokes[idx].color = newColor;
      }
    });
    textIndices.forEach((idx) => {
      if (pageDef.texts?.[idx]) {
        pageDef.texts[idx].color = newColor;
      }
    });
    this.renderPageInk(entry);
    this.requestSave();
  }

  async pasteClipboardToVisiblePage() {
    if (this.plugin?.isViewerMode?.()) return;
    const idx = this.getVisiblePageIndex();
    await this.pasteClipboardToPage(idx, 0.15, 0.15);
  }

  async pasteClipboardToPage(pageIndex, offsetX = 0.15, offsetY = 0.15) {
    if (this.plugin?.isViewerMode?.()) return;
    const clip = this.plugin.lassoClipboard;
    if (!clip) {
      new Notice("クリップボードが空です（投げ縄または切り抜きでコピーしてください）");
      return;
    }

    if (clip.type === "crop_image" && clip.imagePath) {
      const imgFile = this.app.vault.getAbstractFileByPath(clip.imagePath);
      if (imgFile instanceof TFile) {
        await this.insertImageFileOnPage(imgFile, pageIndex);
      }
      return;
    }

    if (clip.type !== "selection") return;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;
    if (!Array.isArray(pageDef.texts)) pageDef.texts = [];

    this.pushUndo(pageIndex);
    const newStrokeIndices = new Set();
    const newImageIndices = new Set();
    const newTextIndices = new Set();

    for (const s of clip.strokes || []) {
      const idx = pageDef.strokes.length;
      pageDef.strokes.push({
        ...s,
        points: s.points.map((p) => ({
          ...p,
          x: Math.min(1, Math.max(0, p.x + offsetX)),
          y: Math.min(1, Math.max(0, (p.y ?? 0.2) + offsetY)),
        })),
      });
      newStrokeIndices.add(idx);
    }

    for (const im of clip.images || []) {
      const idx = pageDef.images.length;
      pageDef.images.push({
        ...im,
        id: `img_${Date.now()}_${idx}`,
        x: Math.min(0.95 - im.w, Math.max(0, im.x + offsetX)),
        y: Math.min(0.95 - im.h, Math.max(0, im.y + offsetY)),
      });
      newImageIndices.add(idx);
    }

    for (const t of clip.texts || []) {
      const idx = pageDef.texts.length;
      pageDef.texts.push({
        ...t,
        id: `txt_${Date.now()}_${idx}`,
        x: Math.min(0.92, Math.max(0, t.x + offsetX)),
        y: Math.min(0.94, Math.max(0, t.y + offsetY)),
      });
      newTextIndices.add(idx);
    }

    await this.renderPageImages(entry);
    this.showSelectionUI(pageIndex, newStrokeIndices, newImageIndices, newTextIndices);
    this.requestSave();
    new Notice("貼り付けました（ドラッグ・4隅の○で調整できます）");
  }

  async insertImageFileOnPage(imgFile, targetPageIdx = null) {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData || !this.docData.pages.length) return;
    const pageIndex =
      typeof targetPageIdx === "number" ? targetPageIdx : this.getVisiblePageIndex();
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;

    let imgW = 0.48;
    let imgH = 0.34;
    try {
      const imgEl = await this.plugin.getTemplateImage(imgFile);
      const pageAspect = await this.getPageAspectRatio(pageDef);
      if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        const imgAspect = imgEl.naturalHeight / imgEl.naturalWidth;
        imgH = imgW * (imgAspect / pageAspect);
        if (imgH > 0.72) {
          const factor = 0.72 / imgH;
          imgH *= factor;
          imgW *= factor;
        }
      }
    } catch (_) {}

    this.pushUndo(pageIndex);
    const newImg = {
      id: `img_${Date.now()}`,
      path: imgFile.path,
      x: Math.max(0.05, (1 - imgW) / 2),
      y: Math.max(0.05, (1 - imgH) / 2),
      w: imgW,
      h: imgH,
    };
    const imgIdx = pageDef.images.length;
    pageDef.images.push(newImg);

    this.plugin.directWriteMode = true;
    this.plugin.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
    this.plugin.directPenTool = "lasso";
    this.plugin.closeDockPopover();
    this.plugin.refreshDockUI();
    this.updateAllCanvasInteractivity();

    await this.renderPageImages(entry);
    this.showSelectionUI(pageIndex, new Set(), new Set([imgIdx]));
    this.requestSave();
    new Notice("画像を追加しました（4隅の○やバーの「サイズ」で拡大縮小できます）");
  }

  applyInteractivityToCanvas(canvas) {
    // v0.7.5 T1: 決定関数 getCanvasInteractivity に集約（スクロールモードは touch-action: none を付けない）
    const want = this.plugin.getCanvasInteractivity();
    canvas.style.pointerEvents = want.pointerEvents;
    canvas.style.touchAction = want.touchAction;
    if (want.writing) canvas.addClass("is-writing");
    else canvas.removeClass("is-writing");
  }

  updateAllCanvasInteractivity() {
    this.pageEls.forEach((entry) => {
      if (entry.activeCanvas) {
        this.applyInteractivityToCanvas(entry.activeCanvas);
      }
    });
  }

  pushUndo(pageIndex) {
    const pageDef = this.docData.pages[pageIndex];
    if (!pageDef) return;
    this.undoStack.push({
      pageIndex,
      strokesSnapshot: (pageDef.strokes || []).map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p })),
      })),
      imagesSnapshot: (pageDef.images || []).map((im) => ({ ...im })),
      textsSnapshot: (pageDef.texts || []).map((t) => ({ ...t })),
    });
    this.redoStack = [];
    if (this.undoStack.length > 40) {
      this.undoStack.shift();
    }
  }

  bindPageInkEvents(entry) {
    const canvas = entry.activeCanvas;
    if (!canvas || canvas._inkBound) return;
    canvas._inkBound = true;
    attachStylusScrollGuard(canvas, this.plugin);

    const sampler = createPointerSampler();
    let activeStroke = null;
    let predictedPoints = null;
    let activePointerId = null;
    let activePointerType = "";
    let erasedSomething = false;
    let eraserCursor = null;
    let lassoPts = null;
    let shapeOrigin = null;
    let shapePreview = null;
    let laserPts = null;
    let textTapStart = null;
    let dragSelMode = null;
    let dragLastPt = null;
    let resizeStartBounds = null;
    let resizeSnapshot = null;
    let strokeRedoSnapshot = null;
    let activeRafId = null;

    const cancelActiveRaf = () => {
      if (activeRafId !== null) {
        cancelAnimationFrame(activeRafId);
        activeRafId = null;
      }
    };

    const flushActiveLayer = () => {
      cancelActiveRaf();
      this.renderPageActive(entry, {
        activeStroke,
        predictedPoints,
        lassoPts,
        eraserCursor,
        shapePreview,
        laserPts,
      });
    };

    const scheduleActiveLayer = () => {
      if (activeRafId !== null) return;
      activeRafId = requestAnimationFrame(() => {
        activeRafId = null;
        this.renderPageActive(entry, {
          activeStroke,
          predictedPoints,
          lassoPts,
          eraserCursor,
          shapePreview,
          laserPts,
        });
      });
    };

    attachMultiTouchTapGestures(canvas, this.plugin, {
      isPenDrawing: () =>
        activePointerType === "pen" &&
        (activePointerId !== null ||
          !!(activeStroke || shapeOrigin || lassoPts || laserPts || eraserCursor || erasedSomething)),
      onUndo: () => this.undo(),
      onRedo: () => this.redo(),
    });

    const mapSampleToNorm = (rect, clientX, clientY, p = 0.5) => ({
      x: Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1))),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / (rect.height || 1))),
      p,
    });

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, h);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        predictedPoints = null;
        flushActiveLayer();
      },
    });

    const eraseAt = (normPt) => {
      const w = entry._inkCssW || canvas.clientWidth || 1;
      const h = entry._inkCssH || canvas.clientHeight || 1;
      const radius = 14 * (this.plugin.eraserSizeScale || 1);
      eraserCursor = { x: normPt.x, y: normPt.y, radiusPx: radius };
      const res = applyEraserToStrokes(
        entry.pageDef.strokes || [],
        normPt.x,
        normPt.y,
        radius,
        w,
        h,
        {
          mode: this.plugin.eraserMode,
          highlighterOnly: this.plugin.eraserHighlighterOnly,
        }
      );
      if (res.changed) {
        entry.pageDef.strokes = res.strokes;
        erasedSomething = true;
        this.renderPageInk(entry);
      }
      scheduleActiveLayer();
    };

    canvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length >= 2) {
          if (dragSelMode) {
            const wasTouchDrag = activePointerType === "touch";
            dragSelMode = null;
            dragLastPt = null;
            resizeStartBounds = null;
            resizeSnapshot = null;
            activePointerId = null;
            activePointerType = "";
            sampler.reset();
            if (wasTouchDrag) {
              if (this.undoStack.length > 0) {
                const popped = this.undoStack.pop();
                if (popped && popped.pageIndex === entry.idx) {
                  entry.pageDef.strokes = popped.strokesSnapshot;
                  entry.pageDef.images = popped.imagesSnapshot || [];
                  entry.pageDef.texts = popped.textsSnapshot || [];
                  if (this.selection && this.selection.pageIndex === entry.idx) {
                    const nextB = this.computeSelectionBounds(
                      entry.idx,
                      this.selection.strokeIndices,
                      this.selection.imageIndices,
                      this.selection.textIndices || new Set()
                    );
                    if (nextB) this.selection.boundsNorm = nextB;
                  }
                  this.renderPageImages(entry);
                  this.renderPageInk(entry);
                  this.positionSelectionBar();
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.redoStack = strokeRedoSnapshot;
              }
              canvas._touchActionUnrolled = false;
              canvas._multiTapRolledBack = Date.now();
            }
            strokeRedoSnapshot = null;
          } else if (
            activePointerType === "touch" &&
            ((activeStroke && activeStroke.points.length <= 4) ||
              shapeOrigin ||
              lassoPts ||
              laserPts ||
              textTapStart ||
              erasedSomething ||
              eraserCursor)
          ) {
            const wasErased = erasedSomething;
            const hadUndo = !!(activeStroke || shapeOrigin || erasedSomething || eraserCursor);
            straightener.end();
            activeStroke = null;
            shapeOrigin = null;
            shapePreview = null;
            lassoPts = null;
            laserPts = null;
            textTapStart = null;
            erasedSomething = false;
            eraserCursor = null;
            predictedPoints = null;
            activePointerId = null;
            activePointerType = "";
            sampler.reset();
            if (hadUndo) {
              if (this.undoStack.length > 0) {
                const popped = this.undoStack.pop();
                if (wasErased && popped && popped.pageIndex === entry.idx) {
                  entry.pageDef.strokes = popped.strokesSnapshot;
                  this.renderPageInk(entry);
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.redoStack = strokeRedoSnapshot;
              }
            }
            strokeRedoSnapshot = null;
            canvas._touchActionUnrolled = false;
            canvas._multiTapRolledBack = Date.now();
            flushActiveLayer();
          }
        }
      },
      { passive: true }
    );

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.plugin.directWriteMode) {
        this.plugin.lastHandlerDiag = this.plugin.formatHandlerDiag("handnote", "早期終了:編集OFF", e);
        return;
      }
      if (activePointerId !== null) {
        this.plugin.lastHandlerDiag = this.plugin.formatHandlerDiag("handnote", "早期終了:描画中ポインタあり", e);
        return;
      }

      if (this.selection && this.selection.pageIndex === entry.idx) {
        const rect = canvas.getBoundingClientRect();
        const wHit = entry._inkCssW || rect.width || 1;
        const hHit = entry._inkCssH || rect.height || 1;
        const hitPt = mapSampleToNorm(rect, e.clientX, e.clientY, 0.5);
        const b = this.selection.boundsNorm;
        const hit = hitTestSelectionBox(
          {
            x: b.minX * wHit,
            y: b.minY * hHit,
            w: (b.maxX - b.minX) * wHit,
            h: (b.maxY - b.minY) * hHit,
          },
          hitPt.x * wHit,
          hitPt.y * hHit
        );
        if (hit) {
          this.plugin.lastHandlerDiag = this.plugin.formatHandlerDiag("handnote", "選択ボックス操作", e);
          this.plugin.closeDockPopover();
          e.preventDefault();
          e.stopPropagation();
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch (_) {}
          const startSample = sampler.begin(e, canvas);
          const pt = mapSampleToNorm(
            startSample.rect,
            startSample.clientX,
            startSample.clientY,
            startSample.p
          );
          activePointerId = e.pointerId;
          activePointerType = e.pointerType || "";
          if (activePointerType === "touch") {
            canvas._touchActionUnrolled = true;
            canvas._multiTapRolledBack = 0;
          }

          if (hit === "move") {
            dragSelMode = "move";
            dragLastPt = pt;
            strokeRedoSnapshot = this.redoStack.slice();
            this.pushUndo(entry.idx);
            return;
          }
          dragSelMode = hit;
          resizeStartBounds = { ...b };
          strokeRedoSnapshot = this.redoStack.slice();
          this.pushUndo(entry.idx);
          resizeSnapshot = { strokes: new Map(), images: new Map(), texts: new Map() };
          this.selection.strokeIndices.forEach((idx) => {
            const s = entry.pageDef.strokes[idx];
            if (s) {
              resizeSnapshot.strokes.set(idx, {
                widthNorm: s.widthNorm || 0.0032,
                points: s.points.map((p) => ({ ...p })),
              });
            }
          });
          this.selection.imageIndices.forEach((idx) => {
            const im = entry.pageDef.images[idx];
            if (im) resizeSnapshot.images.set(idx, { ...im });
          });
          (this.selection.textIndices || new Set()).forEach((idx) => {
            const t = (entry.pageDef.texts || [])[idx];
            if (t) resizeSnapshot.texts.set(idx, { ...t });
          });
          return;
        }
      }

      // v0.7.6: オートモードの指スクロール候補（引き受けたら描画処理へ進まない）
      this.plugin.lastHandlerDiag = this.plugin.formatHandlerDiag("handnote", "claim到達", e);
      if (this.plugin.fingerScroll?.claim(e, canvas, "goodnotes", { strokeActive: activePointerId !== null })) {
        this.plugin.noteInkDiagDown(e, "手書きノート", false, "指スクロール候補（自動モード）");
        return;
      }
      if (e.isPrimary === false && activePointerId !== null) {
        this.plugin.noteInkDiagDown(e, "手書きノート", false, "描画中の2本目の接触を破棄");
        return;
      }
      if (!this.plugin.shouldAcceptInkPointer(e)) {
        this.plugin.noteInkDiagDown(e, "手書きノート", false, this.plugin.describeInkGateReject(e));
        return;
      }
      this.plugin.noteInkDiagDown(e, "手書きノート", true, "受理");

      this.plugin.closeDockPopover();
      // v0.7.5 T2: テキストツールのタップでは preventDefault を呼ばない（iOS のキーボード起動を妨げない）
      if (this.plugin.directPenTool !== "text") e.preventDefault();
      e.stopPropagation();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const startSample = sampler.begin(e, canvas);
      const pt = mapSampleToNorm(
        startSample.rect,
        startSample.clientX,
        startSample.clientY,
        startSample.p
      );
      const w = entry._inkCssW || startSample.rect.width || 1;
      const h = entry._inkCssH || startSample.rect.height || 1;

      activePointerId = e.pointerId;
      activePointerType = e.pointerType || "";
      if (activePointerType === "touch") {
        canvas._touchActionUnrolled = true;
        canvas._multiTapRolledBack = 0;
      }

      if (this.plugin.directPenTool === "lasso") {
        this.clearSelectionUI();
        lassoPts = [pt];
        flushActiveLayer();
        return;
      }

      this.clearSelectionUI();

      if (this.plugin.directPenTool === "laser") {
        laserPts = [pt];
        flushActiveLayer();
        return;
      }

      if (this.plugin.directPenTool === "text") {
        textTapStart = pt;
        return;
      }

      if (this.plugin.directPenTool === "shape") {
        strokeRedoSnapshot = this.redoStack.slice();
        this.pushUndo(entry.idx);
        shapeOrigin = pt;
        const cfg = this.plugin.getActivePenConfig();
        shapePreview = {
          tool: "pen",
          penStyle: this.plugin.directPenStyle === "dashed" ? "dashed" : "ballpen",
          color: this.plugin.directBaseColor || cfg.color,
          opacity: 1,
          widthNorm: 0.0032 * (this.plugin.directThicknessScale || 1),
          points: buildShapeStrokePoints(this.plugin.shapeType || "rect", pt, pt, {
            yKey: "y",
            scaleX: w,
            scaleY: h,
          }),
        };
        flushActiveLayer();
        return;
      }

      if (this.plugin.directPenTool === "eraser") {
        strokeRedoSnapshot = this.redoStack.slice();
        this.pushUndo(entry.idx);
        erasedSomething = false;
        eraseAt(pt);
        return;
      }

      const cfg = this.plugin.getActivePenConfig();
      strokeRedoSnapshot = this.redoStack.slice();
      this.pushUndo(entry.idx);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      predictedPoints = null;
      if (!this.plugin.rulerMode) {
        straightener.start(e.clientX, e.clientY, pt);
      }
      // pointerdown の瞬間に始点ドットを即時描画して書き出しラグをゼロ化
      flushActiveLayer();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.plugin.directWriteMode || activePointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();

      const sampled = sampler.sampleRealEvents(e, 0.55);
      if (!sampled) return;
      const rect = sampled.rect;
      const w = entry._inkCssW || rect.width || 1;
      const h = entry._inkCssH || rect.height || 1;
      const latestPt = mapSampleToNorm(
        rect,
        sampled.latestClientX,
        sampled.latestClientY,
        sampled.latestP
      );

      if (dragSelMode === "move" && this.selection && dragLastPt) {
        const dx = latestPt.x - dragLastPt.x;
        const dy = latestPt.y - dragLastPt.y;
        dragLastPt = latestPt;

        this.selection.strokeIndices.forEach((idx) => {
          const s = entry.pageDef.strokes[idx];
          if (!s) return;
          for (const p of s.points) {
            p.x += dx;
            p.y += dy;
          }
        });
        this.selection.imageIndices.forEach((idx) => {
          const im = entry.pageDef.images[idx];
          if (!im) return;
          im.x += dx;
          im.y += dy;
        });
        (this.selection.textIndices || new Set()).forEach((idx) => {
          const t = (entry.pageDef.texts || [])[idx];
          if (!t) return;
          t.x += dx;
          t.y += dy;
        });

        this.selection.boundsNorm.minX += dx;
        this.selection.boundsNorm.maxX += dx;
        this.selection.boundsNorm.minY += dy;
        this.selection.boundsNorm.maxY += dy;

        if (this.selection.imageIndices.size > 0) this.renderPageImages(entry);
        this.renderPageInk(entry);
        this.positionSelectionBar();
        return;
      }

      if (dragSelMode && this.selection && resizeSnapshot && resizeStartBounds) {
        const scaled = scaleBoundsWithHandle(
          resizeStartBounds,
          dragSelMode,
          latestPt.x,
          latestPt.y,
          0.03,
          0.03
        );
        const textCount = this.selection.textIndices ? this.selection.textIndices.size : 0;
        const lockAspect =
          this.selection.strokeIndices.size === 0 &&
          (this.selection.imageIndices.size > 0 || textCount > 0);
        const uniform = Math.max(scaled.fx, scaled.fy);
        const fx = lockAspect ? uniform : scaled.fx;
        const fy = lockAspect ? uniform : scaled.fy;
        const widthFactor = (fx + fy) / 2;

        resizeSnapshot.strokes.forEach((orig, idx) => {
          const s = entry.pageDef.strokes[idx];
          if (!s) return;
          s.points = orig.points.map((p) => ({
            ...p,
            x: scaled.anchorX + (p.x - scaled.anchorX) * fx,
            y: scaled.anchorY + (p.y - scaled.anchorY) * fy,
          }));
          s.widthNorm = Math.min(0.08, Math.max(0.001, orig.widthNorm * widthFactor));
        });
        resizeSnapshot.images.forEach((origIm, idx) => {
          const im = entry.pageDef.images[idx];
          if (!im) return;
          im.x = scaled.anchorX + (origIm.x - scaled.anchorX) * fx;
          im.y = scaled.anchorY + (origIm.y - scaled.anchorY) * fy;
          im.w = origIm.w * fx;
          im.h = origIm.h * fy;
        });
        resizeSnapshot.texts.forEach((origT, idx) => {
          const t = (entry.pageDef.texts || [])[idx];
          if (!t) return;
          t.x = scaled.anchorX + (origT.x - scaled.anchorX) * fx;
          t.y = scaled.anchorY + (origT.y - scaled.anchorY) * fy;
          t.sizeNorm = Math.min(0.15, Math.max(0.01, (origT.sizeNorm || 0.026) * widthFactor));
        });

        const nextB = this.computeSelectionBounds(
          entry.idx,
          this.selection.strokeIndices,
          this.selection.imageIndices,
          this.selection.textIndices || new Set()
        );
        if (nextB) this.selection.boundsNorm = nextB;
        if (this.selection.imageIndices.size > 0) this.renderPageImages(entry);
        this.renderPageInk(entry);
        this.positionSelectionBar();
        return;
      }

      if (laserPts) {
        for (const sp of sampled.samples) {
          laserPts.push(mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p));
        }
        if (sampled.samples.length === 0) laserPts.push(latestPt);
        if (laserPts.length > 22) laserPts = laserPts.slice(-22);
        scheduleActiveLayer();
        return;
      }

      if (shapeOrigin && shapePreview) {
        shapePreview.points = buildShapeStrokePoints(
          this.plugin.shapeType || "rect",
          shapeOrigin,
          latestPt,
          { yKey: "y", scaleX: w, scaleY: h }
        );
        scheduleActiveLayer();
        return;
      }

      if (lassoPts) {
        for (const sp of sampled.samples) {
          const npt = mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p);
          const prev = lassoPts[lassoPts.length - 1];
          if (!prev || Math.hypot((npt.x - prev.x) * w, (npt.y - prev.y) * h) >= 3.2) {
            lassoPts.push(npt);
          }
        }
        scheduleActiveLayer();
        return;
      }

      if (this.plugin.directPenTool === "eraser") {
        if (sampled.samples.length > 0) {
          for (const sp of sampled.samples) {
            eraseAt(mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p));
          }
        } else {
          eraseAt(latestPt);
        }
        return;
      }

      if (!activeStroke) return;
      if (this.plugin.rulerMode) {
        const startPt = activeStroke.points[0];
        const snappedEnd = snapStraightEndpoint(startPt, latestPt, w, h);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        predictedPoints = null;
        scheduleActiveLayer();
        return;
      }

      const res = straightener.move(sampled.latestClientX, sampled.latestClientY, latestPt);
      if (res.straightened && res.startPt) {
        const snappedEnd = snapStraightEndpoint(res.startPt, latestPt, w, h);
        activeStroke.points = [{ ...res.startPt }, snappedEnd];
        activeStroke._straightened = true;
        predictedPoints = null;
        scheduleActiveLayer();
        return;
      }

      const pts = activeStroke.points;
      for (const sp of sampled.samples) {
        const npt = mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p);
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot((npt.x - prev.x) * w, (npt.y - prev.y) * h) >= 0.65) {
          pts.push(npt);
        }
      }

      const predSamples = sampler.samplePredictedEvents(e, 3);
      predictedPoints = predSamples
        ? predSamples.map((ps) => mapSampleToNorm(rect, ps.clientX, ps.clientY, ps.p))
        : null;

      scheduleActiveLayer();
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      activePointerType = "";
      if (!canvas._multiTouchActive) {
        canvas._touchActionUnrolled = false;
      }
      cancelActiveRaf();
      sampler.reset();
      straightener.end();
      predictedPoints = null;
      eraserCursor = null;

      if (dragSelMode) {
        dragSelMode = null;
        dragLastPt = null;
        resizeStartBounds = null;
        resizeSnapshot = null;
        strokeRedoSnapshot = null;
        this.requestSave();
        return;
      }

      if (laserPts) {
        laserPts = null;
        strokeRedoSnapshot = null;
        flushActiveLayer();
        return;
      }

      if (textTapStart) {
        const tapPt = textTapStart;
        textTapStart = null;
        strokeRedoSnapshot = null;
        if (e.type !== "pointercancel") {
          new TextBoxModal(this.app, this.plugin, {
            onConfirm: ({ text, color, sizeNorm }) => {
              if (!Array.isArray(entry.pageDef.texts)) entry.pageDef.texts = [];
              this.pushUndo(entry.idx);
              entry.pageDef.texts.push({
                id: `txt_${Date.now()}`,
                x: Math.min(0.9, Math.max(0.02, tapPt.x)),
                y: Math.min(0.94, Math.max(0.02, tapPt.y)),
                text,
                color,
                sizeNorm,
              });
              this.renderPageInk(entry);
              this.requestSave();
            },
          }).open();
        }
        return;
      }

      if (shapeOrigin && shapePreview) {
        const origin = shapeOrigin;
        const preview = shapePreview;
        shapeOrigin = null;
        shapePreview = null;
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;
        const rect = canvas.getBoundingClientRect();
        const endPt = mapSampleToNorm(rect, e.clientX, e.clientY, 0.55);
        const dragPx = Math.hypot((endPt.x - origin.x) * w, (endPt.y - origin.y) * h);
        if (e.type === "pointercancel" || dragPx < 6) {
          if (this.undoStack.length > 0) this.undoStack.pop();
          if (strokeRedoSnapshot !== null) this.redoStack = strokeRedoSnapshot;
          strokeRedoSnapshot = null;
          flushActiveLayer();
          return;
        }
        strokeRedoSnapshot = null;
        preview.points = buildShapeStrokePoints(this.plugin.shapeType || "rect", origin, endPt, {
          yKey: "y",
          scaleX: w,
          scaleY: h,
        });
        entry.pageDef.strokes.push(preview);
        this.renderPageInk(entry);
        this.requestSave();
        return;
      }

      if (lassoPts) {
        strokeRedoSnapshot = null;
        const poly = lassoPts;
        lassoPts = null;
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;
        const measureCtx = getScratchMeasureCtx();

        let spanPx = 0;
        for (let i = 1; i < poly.length; i++) {
          spanPx += Math.hypot((poly[i].x - poly[i - 1].x) * w, (poly[i].y - poly[i - 1].y) * h);
        }

        if (spanPx < 14 && poly.length > 0) {
          const tap = poly[0];
          const texts = entry.pageDef.texts || [];
          for (let i = texts.length - 1; i >= 0; i--) {
            const tb = computeTextBoxNorm(measureCtx, texts[i], w, h);
            if (tap.x >= tb.minX && tap.x <= tb.maxX && tap.y >= tb.minY && tap.y <= tb.maxY) {
              this.showSelectionUI(entry.idx, new Set(), new Set(), new Set([i]));
              return;
            }
          }
          const images = entry.pageDef.images || [];
          for (let i = images.length - 1; i >= 0; i--) {
            const im = images[i];
            if (tap.x >= im.x && tap.x <= im.x + im.w && tap.y >= im.y && tap.y <= im.y + im.h) {
              this.showSelectionUI(entry.idx, new Set(), new Set([i]), new Set());
              return;
            }
          }
          flushActiveLayer();
          return;
        }

        const strokeIndices = new Set();
        if (this.plugin.lassoIncludeStrokes) {
          (entry.pageDef.strokes || []).forEach((s, idx) => {
            if (strokeInPolygon(s.points, poly, 1, 1)) strokeIndices.add(idx);
          });
        }
        const imageIndices = new Set();
        if (this.plugin.lassoIncludeImages) {
          (entry.pageDef.images || []).forEach((im, idx) => {
            if (rectIntersectsPolygon(im, poly)) imageIndices.add(idx);
          });
        }
        const textIndices = new Set();
        (entry.pageDef.texts || []).forEach((t, idx) => {
          const tb = computeTextBoxNorm(measureCtx, t, w, h);
          if (rectIntersectsPolygon(tb, poly)) textIndices.add(idx);
        });

        if (strokeIndices.size > 0 || imageIndices.size > 0 || textIndices.size > 0) {
          this.showSelectionUI(entry.idx, strokeIndices, imageIndices, textIndices);
        } else {
          flushActiveLayer();
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        entry.pageDef.strokes.push(activeStroke);
        this.plugin.noteInkDiagSaved(entry.pageDef.strokes.length, activeStroke);
        activeStroke = null;
        strokeRedoSnapshot = null;
        this.renderPageInk(entry);
        this.requestSave();
      } else if (this.plugin.directPenTool === "eraser") {
        flushActiveLayer();
        if (erasedSomething) {
          this.requestSave();
        } else {
          if (this.undoStack.length > 0) this.undoStack.pop();
          if (strokeRedoSnapshot !== null) this.redoStack = strokeRedoSnapshot;
        }
        erasedSomething = false;
        strokeRedoSnapshot = null;
      } else {
        strokeRedoSnapshot = null;
      }
    };

    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
  }

  remapHistoryPageIndices(mapper) {
    const remap = (arr) =>
      arr
        .map((it) => {
          const nextIdx = mapper(it.pageIndex);
          return typeof nextIdx === "number" && nextIdx >= 0 ? { ...it, pageIndex: nextIdx } : null;
        })
        .filter(Boolean);
    this.undoStack = remap(this.undoStack);
    this.redoStack = remap(this.redoStack);
  }

  async duplicateCurrentPage() {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData || !this.docData.pages.length) return;
    const idx = this.getVisiblePageIndex();
    const src = this.docData.pages[idx];
    if (!src) return;
    this.clearSelectionUI();
    const cloned = {
      ...src,
      id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      images: (src.images || []).map((im, i) => ({ ...im, id: `img_${Date.now()}_${i}` })),
      strokes: (src.strokes || []).map((s) => ({
        ...s,
        points: (s.points || []).map((p) => ({ ...p })),
      })),
      texts: (src.texts || []).map((t, i) => ({ ...t, id: `txt_${Date.now()}_${i}` })),
    };
    this.docData.pages.splice(idx + 1, 0, cloned);
    this.remapHistoryPageIndices((pi) => (pi > idx ? pi + 1 : pi));
    this.rebuildPageElements();
    await this.relayoutPages();
    this.requestSave();
    this.pageEls[idx + 1]?.pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
    new Notice(`ページ ${idx + 1} を複製しました`);
  }

  async deleteCurrentPage() {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData) return;
    if (this.docData.pages.length <= 1) {
      new Notice("最後の1ページは削除できません。");
      return;
    }
    const idx = this.getVisiblePageIndex();
    this.clearSelectionUI();
    this.docData.pages.splice(idx, 1);
    this.remapHistoryPageIndices((pi) => (pi === idx ? -1 : pi > idx ? pi - 1 : pi));
    this.rebuildPageElements();
    await this.relayoutPages();
    this.requestSave();
    const focusIdx = Math.min(idx, this.pageEls.length - 1);
    this.pageEls[focusIdx]?.pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
    new Notice(`ページ ${idx + 1} を削除しました`);
  }

  async moveCurrentPage(delta) {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData || this.docData.pages.length < 2) {
      new Notice("移動できるページがありません。");
      return;
    }
    const idx = this.getVisiblePageIndex();
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= this.docData.pages.length) {
      new Notice(delta < 0 ? "すでに先頭ページです。" : "すでに最終ページです。");
      return;
    }
    this.clearSelectionUI();
    const tmp = this.docData.pages[idx];
    this.docData.pages[idx] = this.docData.pages[targetIdx];
    this.docData.pages[targetIdx] = tmp;
    this.remapHistoryPageIndices((pi) => {
      if (pi === idx) return targetIdx;
      if (pi === targetIdx) return idx;
      return pi;
    });
    this.rebuildPageElements();
    await this.relayoutPages();
    this.requestSave();
    this.pageEls[targetIdx]?.pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
    new Notice(`ページ ${idx + 1} を ${targetIdx + 1} 番目に移動しました`);
  }

  async exportVisiblePageAsPng() {
    if (!this.docData || !this.pageEls.length) return;
    const idx = this.getVisiblePageIndex();
    const entry = this.pageEls[idx];
    if (!entry) return;
    try {
      await this.renderPageImages(entry);
      const outW = entry.bgCanvas.width || entry.inkCanvas.width || 1200;
      const outH = entry.bgCanvas.height || entry.inkCanvas.height || 1700;
      const outCanvas = document.createElement("canvas");
      outCanvas.width = outW;
      outCanvas.height = outH;
      const ctx = outCanvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context を取得できませんでした");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outW, outH);
      if (entry.bgCanvas.width > 0) ctx.drawImage(entry.bgCanvas, 0, 0, outW, outH);
      if (entry.imgCanvas.width > 0) ctx.drawImage(entry.imgCanvas, 0, 0, outW, outH);
      if (entry.inkCanvas.width > 0) ctx.drawImage(entry.inkCanvas, 0, 0, outW, outH);

      const a4Base = sanitizeFolderPath(this.plugin.settings.a4NoteFolder || "A4 Notes");
      const pdfBase = sanitizeFolderPath(this.plugin.settings.noteFolder || "PDF Notes");
      let baseFolder = "A4 Notes";
      if (a4Base && this.app.vault.getAbstractFileByPath(a4Base)) {
        baseFolder = a4Base;
      } else if (this.app.vault.getAbstractFileByPath("A4 Notes")) {
        baseFolder = "A4 Notes";
      } else if (pdfBase && this.app.vault.getAbstractFileByPath(pdfBase)) {
        baseFolder = pdfBase;
      } else if (this.app.vault.getAbstractFileByPath("PDF Notes")) {
        baseFolder = "PDF Notes";
      } else if (a4Base) {
        baseFolder = a4Base;
      }
      const exportFolder = `${baseFolder}/exports`;
      await this.plugin.ensureFolder(exportFolder);

      const safeBase = (this.file ? this.file.basename : "Note").replace(/[\\/:*?"<>|]/g, "_");
      const outPath = `${exportFolder}/${safeBase}_p${idx + 1}_${Date.now()}.png`;
      const dataUrl = outCanvas.toDataURL("image/png");
      await this.app.vault.createBinary(outPath, this.plugin.dataUrlToArrayBuffer(dataUrl));
      new Notice(`PNGを書き出しました: ${outPath}`);
    } catch (err) {
      new Notice(`PNG書き出しエラー: ${err?.message || err}`);
    }
  }

  async appendPage({ scrollIntoView = true } = {}) {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData) return;
    const now = Date.now();
    if (now - this.lastAppendAt < 600) return;
    this.lastAppendAt = now;

    const lastPage = this.docData.pages[this.docData.pages.length - 1];
    const nextPaperType = lastPage?.paperType || this.docData.paperType || "grid";
    const nextTplPath = lastPage?.templatePath ?? this.docData.templatePath ?? "";
    const nextLandscape =
      typeof lastPage?.landscape === "boolean"
        ? lastPage.landscape
        : !!this.docData.landscape;
    const nextTplPage = (lastPage?.templatePage || 1) + 1;

    const newPage = {
      id: `p_${Date.now()}_${this.docData.pages.length + 1}`,
      paperType: nextPaperType,
      templatePath: nextTplPath,
      landscape: nextLandscape,
      templatePage: nextTplPage,
      images: [],
      strokes: [],
      texts: [],
    };

    this.docData.pages.push(newPage);
    const entry = this.createPageElement(newPage, this.docData.pages.length - 1);
    await this.relayoutPages();
    this.requestSave();

    if (scrollIntoView) {
      entry.pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    new Notice(`ページ ${this.docData.pages.length} を追加しました`);
  }

  async applyTemplateToNotebook({ paperType, templatePath, landscape }) {
    if (this.plugin?.isViewerMode?.()) return;
    if (!this.docData) return;
    this.docData.paperType = paperType;
    this.docData.templatePath = templatePath || "";
    this.docData.landscape = !!landscape;

    const targetIdx = this.docData.pages.length - 1;
    if (targetIdx >= 0) {
      const p = this.docData.pages[targetIdx];
      p.paperType = paperType;
      p.templatePath = templatePath || "";
      p.landscape = !!landscape;
      if (this.pageEls[targetIdx]) {
        this.pageEls[targetIdx]._bgKey = "";
      }
    }
    await this.relayoutPages();
    this.requestSave();
    new Notice("用紙 / テンプレートを更新しました");
  }

  undo() {
    if (this.undoStack.length === 0) {
      new Notice("元に戻せる操作がありません。");
      return;
    }
    this.clearSelectionUI();
    const entry = this.undoStack.pop();
    const pageDef = this.docData.pages[entry.pageIndex];
    const pageView = this.pageEls[entry.pageIndex];
    if (pageDef && pageView) {
      this.redoStack.push({
        pageIndex: entry.pageIndex,
        strokesSnapshot: (pageDef.strokes || []).map((s) => ({
          ...s,
          points: s.points.map((p) => ({ ...p })),
        })),
        imagesSnapshot: (pageDef.images || []).map((im) => ({ ...im })),
        textsSnapshot: (pageDef.texts || []).map((t) => ({ ...t })),
      });
      pageDef.strokes = entry.strokesSnapshot;
      pageDef.images = entry.imagesSnapshot || [];
      pageDef.texts = entry.textsSnapshot || [];
      this.renderPageImages(pageView);
      this.renderPageInk(pageView);
      this.requestSave();
    }
  }

  redo() {
    if (this.redoStack.length === 0) {
      new Notice("やり直せる操作がありません。");
      return;
    }
    this.clearSelectionUI();
    const entry = this.redoStack.pop();
    const pageDef = this.docData.pages[entry.pageIndex];
    const pageView = this.pageEls[entry.pageIndex];
    if (pageDef && pageView) {
      this.undoStack.push({
        pageIndex: entry.pageIndex,
        strokesSnapshot: (pageDef.strokes || []).map((s) => ({
          ...s,
          points: s.points.map((p) => ({ ...p })),
        })),
        imagesSnapshot: (pageDef.images || []).map((im) => ({ ...im })),
        textsSnapshot: (pageDef.texts || []).map((t) => ({ ...t })),
      });
      pageDef.strokes = entry.strokesSnapshot;
      pageDef.images = entry.imagesSnapshot || [];
      pageDef.texts = entry.textsSnapshot || [];
      this.renderPageImages(pageView);
      this.renderPageInk(pageView);
      this.requestSave();
    }
  }

  clearAllPages() {
    if (!this.docData) return;
    const total = this.docData.pages.reduce(
      (sum, p) => sum + (p.strokes?.length || 0) + (p.images?.length || 0) + (p.texts?.length || 0),
      0
    );
    if (total === 0) {
      new Notice("消去する書き込みがありません。");
      return;
    }
    if (
      !window.confirm(
        `「${this.file ? this.file.basename : "このノート"}」の全ページの手書き・画像を消去しますか？`
      )
    ) {
      return;
    }
    this.clearSelectionUI();
    this.docData.pages.forEach((p, idx) => {
      p.strokes = [];
      p.images = [];
      p.texts = [];
      if (this.pageEls[idx]) {
        this.renderPageImages(this.pageEls[idx]);
        this.renderPageInk(this.pageEls[idx]);
      }
    });
    this.undoStack = [];
    this.redoStack = [];
    this.requestSave();
    new Notice("手書きと画像を全消去しました。");
  }
}

// ===========================================================================
// 手書きページ逆引きサムネイル一覧ビュー
// ===========================================================================
class PdfInkIndexView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.currentPdfPath = null;
    this.renderToken = 0;
  }

  getViewType() {
    return VIEW_TYPE_INK_INDEX;
  }

  getDisplayText() {
    return "手書きページ一覧";
  }

  getIcon() {
    return "layers";
  }

  async onOpen() {
    await this.refresh();
  }

  async onClose() {
    this.renderToken++;
    this.contentEl.empty();
  }

  async refresh(preferredPdfFile = null) {
    const token = ++this.renderToken;
    const container = this.contentEl;
    container.empty();
    container.addClass("pdf-ink-index-root");

    const pdfFile = this.plugin.resolveInkIndexPdfFile(
      preferredPdfFile,
      this.currentPdfPath
    );
    if (pdfFile) {
      this.currentPdfPath = pdfFile.path;
    }

    const header = container.createDiv({ cls: "pdf-ink-index-header" });
    const titleRow = header.createDiv({ cls: "pdf-ink-index-title-row" });
    const titleWrap = titleRow.createDiv({ cls: "pdf-ink-index-title-wrap" });
    const iconSpan = titleWrap.createSpan({ cls: "pdf-ink-index-title-icon" });
    setIconWithFallback(iconSpan, "layers", 16);
    titleWrap.createSpan({ text: "手書きページ一覧", cls: "pdf-ink-index-title" });

    const refreshBtn = titleRow.createEl("button", {
      cls: "pdf-ink-index-refresh-btn",
      attr: { title: "一覧を更新" },
    });
    setIconWithFallback(refreshBtn, "refresh-cw", 14);
    refreshBtn.onclick = () => this.refresh(pdfFile);

    const candidatePdfs = this.plugin.listAnnotatedPdfFiles(pdfFile);
    if (candidatePdfs.length > 0) {
      const selectEl = header.createEl("select", { cls: "pdf-ink-index-select" });
      for (const f of candidatePdfs) {
        const opt = document.createElement("option");
        opt.value = f.path;
        opt.text = f.basename;
        selectEl.appendChild(opt);
      }
      if (pdfFile) selectEl.value = pdfFile.path;
      selectEl.onchange = () => {
        const chosen = this.app.vault.getAbstractFileByPath(selectEl.value);
        if (chosen instanceof TFile) {
          this.currentPdfPath = chosen.path;
          this.refresh(chosen);
        }
      };
    }

    if (!pdfFile) {
      const emptyBox = container.createDiv({ cls: "pdf-ink-index-empty" });
      emptyBox.createEl("p", {
        text: "対象のPDFが見つかりません。PDFを開くか、PDFを埋め込んだノートを開いてください。",
      });
      return;
    }

    const inkData = await this.plugin.loadInkData(pdfFile);
    if (token !== this.renderToken) return;

    const clipCounts = this.plugin.getClipCountsForPdf(pdfFile);
    const pageSet = new Set();

    for (const [k, arr] of Object.entries(inkData.pages || {})) {
      if (Array.isArray(arr) && arr.length > 0) {
        const n = Number(k);
        if (Number.isFinite(n) && n > 0) pageSet.add(n);
      }
    }
    for (const [k, arr] of Object.entries(inkData.pageImages || {})) {
      if (Array.isArray(arr) && arr.length > 0) {
        const n = Number(k);
        if (Number.isFinite(n) && n > 0) pageSet.add(n);
      }
    }
    for (const [k, arr] of Object.entries(inkData.texts || {})) {
      if (Array.isArray(arr) && arr.length > 0) {
        const n = Number(k);
        if (Number.isFinite(n) && n > 0) pageSet.add(n);
      }
    }
    for (const [pNum, count] of clipCounts.entries()) {
      if (count > 0) pageSet.add(pNum);
    }

    const pageNumbers = Array.from(pageSet).sort((a, b) => a - b);
    if (pageNumbers.length === 0) {
      const emptyBox = container.createDiv({ cls: "pdf-ink-index-empty" });
      emptyBox.createEl("p", {
        text: `「${pdfFile.basename}」には、まだ手書きメモや切り抜きがありません。`,
      });
      emptyBox.createEl("p", {
        cls: "pdf-ink-index-empty-sub",
        text: "右側ドックの「編集」や「ペン」で書き込むか、「切抜AI」で範囲保存すると、ここにサムネイル一覧が表示されます。",
      });
      const openBtn = emptyBox.createEl("button", {
        text: "このPDFを開く",
        cls: "mod-cta",
      });
      openBtn.onclick = () => this.plugin.jumpToPdfPage(pdfFile, 1);
      return;
    }

    const summaryBar = container.createDiv({ cls: "pdf-ink-index-summary" });
    summaryBar.setText(`${pageNumbers.length} ページに書き込み・切り抜き`);

    const listEl = container.createDiv({ cls: "pdf-ink-index-list" });
    let pdfDoc = null;
    try {
      pdfDoc = await this.plugin.getTemplatePdfDoc(pdfFile);
    } catch (_) {
      pdfDoc = null;
    }
    if (token !== this.renderToken) return;

    for (const pageNum of pageNumbers) {
      const strokes = inkData.pages?.[String(pageNum)] || [];
      const pageImages = inkData.pageImages?.[String(pageNum)] || [];
      const pageTexts = inkData.texts?.[String(pageNum)] || [];
      const clipCount = clipCounts.get(pageNum) || 0;

      const card = listEl.createDiv({ cls: "pdf-ink-index-card" });
      card.onclick = () => this.plugin.jumpToPdfPage(pdfFile, pageNum);

      const thumbWrap = card.createDiv({ cls: "pdf-ink-index-thumb-wrap" });
      const bgCanvas = thumbWrap.createEl("canvas", {
        cls: "pdf-ink-index-canvas",
      });
      const inkCanvas = thumbWrap.createEl("canvas", {
        cls: "pdf-ink-index-ink-canvas",
      });

      const meta = card.createDiv({ cls: "pdf-ink-index-meta" });
      meta.createSpan({ text: `P.${pageNum}`, cls: "pdf-ink-index-page" });

      const badges = meta.createDiv({ cls: "pdf-ink-index-badges" });
      if (strokes.length > 0) {
        badges.createSpan({
          text: `✎ ${strokes.length}`,
          cls: "pdf-ink-index-badge is-ink",
          attr: { title: "手書きストローク数" },
        });
      }
      if (pageTexts.length > 0) {
        badges.createSpan({
          text: `T ${pageTexts.length}`,
          cls: "pdf-ink-index-badge is-text",
          attr: { title: "テキスト数" },
        });
      }
      if (pageImages.length > 0) {
        badges.createSpan({
          text: `🖼 ${pageImages.length}`,
          cls: "pdf-ink-index-badge is-img",
          attr: { title: "貼り付け画像数" },
        });
      }
      if (clipCount > 0) {
        badges.createSpan({
          text: `✂ ${clipCount}`,
          cls: "pdf-ink-index-badge is-clip",
          attr: { title: "切り抜き・AI保存数" },
        });
      }

      this.renderPageThumb(
        token,
        pdfDoc,
        pageNum,
        bgCanvas,
        inkCanvas,
        strokes,
        pageImages,
        pageTexts
      );
    }
  }

  async renderPageThumb(
    token,
    pdfDoc,
    pageNum,
    bgCanvas,
    inkCanvas,
    strokes,
    pageImages,
    pageTexts = []
  ) {
    const targetCssW = 240;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = targetCssW;
    let cssH = Math.round(targetCssW * 1.414);

    if (pdfDoc && pageNum >= 1 && pageNum <= pdfDoc.numPages) {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (token !== this.renderToken) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = targetCssW / Math.max(1, baseViewport.width);
        cssW = Math.max(1, Math.round(baseViewport.width * scale));
        cssH = Math.max(1, Math.round(baseViewport.height * scale));

        bgCanvas.width = Math.round(cssW * dpr);
        bgCanvas.height = Math.round(cssH * dpr);
        bgCanvas.style.width = `${cssW}px`;
        bgCanvas.style.height = `${cssH}px`;

        const bgCtx = bgCanvas.getContext("2d");
        if (bgCtx) {
          bgCtx.fillStyle = "#ffffff";
          bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
          const renderViewport = page.getViewport({ scale: scale * dpr });
          await page.render({ canvasContext: bgCtx, viewport: renderViewport }).promise;
        }
      } catch (_) {}
    } else {
      bgCanvas.width = Math.round(cssW * dpr);
      bgCanvas.height = Math.round(cssH * dpr);
      bgCanvas.style.width = `${cssW}px`;
      bgCanvas.style.height = `${cssH}px`;
      const bgCtx = bgCanvas.getContext("2d");
      if (bgCtx) {
        bgCtx.fillStyle = "#ffffff";
        bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
      }
    }

    if (token !== this.renderToken) return;

    inkCanvas.width = Math.round(cssW * dpr);
    inkCanvas.height = Math.round(cssH * dpr);
    inkCanvas.style.width = `${cssW}px`;
    inkCanvas.style.height = `${cssH}px`;

    const inkCtx = inkCanvas.getContext("2d");
    if (!inkCtx) return;

    inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    inkCtx.clearRect(0, 0, cssW, cssH);

    for (const imgObj of pageImages || []) {
      const f = this.app.vault.getAbstractFileByPath(imgObj.path);
      if (!(f instanceof TFile)) continue;
      try {
        const imgEl = await this.plugin.getTemplateImage(f);
        if (token !== this.renderToken) return;
        if (imgEl) {
          inkCtx.drawImage(
            imgEl,
            imgObj.x * cssW,
            imgObj.y * cssH,
            imgObj.w * cssW,
            imgObj.h * cssH
          );
        }
      } catch (_) {}
    }

    const mapX = (p) => p.x * cssW;
    const mapY = (p) => p.y * cssH;
    const dynamicFeel = this.plugin.settings.dynamicStrokeFeel !== false;
    const tapeRevealed = !!this.plugin.tapeRevealed;
    for (const s of strokes || []) {
      drawStrokePathCommon(
        inkCtx,
        s,
        mapX,
        mapY,
        Math.max(0.8, (s.widthNorm || 0.0032) * cssW),
        { showEndpointHandle: false, dynamicFeel, tapeRevealed }
      );
    }
    drawTextsCommon(inkCtx, pageTexts || [], cssW, cssH);
  }
}

// ===========================================================================
// メインプラグインクラス
// ===========================================================================
module.exports = class PdfSketchGeminiPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.overlayEl = null;
    this.popupEl = null;
    this.renderComp = null;

    this.registerView(VIEW_TYPE_GOODNOTES, (leaf) => new GoodNotesNotebookView(leaf, this));
    this.registerView(VIEW_TYPE_INK_INDEX, (leaf) => new PdfInkIndexView(leaf, this));
    this.registerExtensions([HANDNOTE_EXT], VIEW_TYPE_GOODNOTES);
    this.inkIndexRefreshTimer = null;

    this.templateImageCache = new Map();
    this.templatePdfDocCache = new Map();

    // GoodNotes風 ツール状態
    this.dockEl = null;
    this.viewerModeBtnEl = null;
    this.dockPosBtn = null;
    this.dockMainEl = null;
    this._dockResizeObserver = null;
    this._dockPosRaf1 = null;
    this._dockPosRaf2 = null;
    this._dockSnapPreviewEl = null;
    this._dockLastMeasuredWidth = -1;
    this._dockLastMeasuredHeight = -1;
    this.dockCollapsed = false;
    this.openPopover = null; // null | "pen" | "highlighter" | "eraser" | "lasso" | "shape" | "dockpos"
    this.directWriteMode = false;
    // v0.7.6 fix: 入力モードが "all"（指でも描く）なら初期値 "draw"、それ以外は "auto"。
    // この時点では this.inputMode 未設定（getInputMode は "smart" 固定になる）ため、設定値を直接参照する resolveInitialInputMode() を使う。
    let _initInputMode = "smart";
    try {
      _initInputMode = this.resolveInitialInputMode();
    } catch (_) {}
    this.inkMode = _initInputMode === "all" ? "draw" : "auto"; // v0.7.6: "auto"(既定: ペン描画+指スクロール) | "scroll"(閲覧) | "draw"(描画)。セッション内のみ・永続化しない
    this.fingerScroll = new FingerScrollController(this); // v0.7.6: 指スクロールの一元コントローラ
    this.lastInkDiag = null; // v0.7.5 T2: 直近1ストロークの診断
    this.lastHandlerDiag = ""; // v0.7.10: 直近 pointerdown ハンドラの到達/早期終了診断
    this.lastPdfCaptureDiag = ""; // v0.9.2: document capture 経由の PDF 面到達診断
    this._handledPdfPointerDownEvents = new WeakSet(); // v0.9.2: PDF pointerdown 二重実行防止
    this._onDocumentPdfPointerDown = null;
    this._docPdfPointerDownFallback = false;
    this._pendingZoomTransforms = new Map(); // v0.9.2: PDFズーム中の一時CSS transform rAF集約
    this._zoomTransformRafId = null;
    this.lastDockDragDiag = null; // v0.9.1: 直近のドックドラッグ結果診断
    this._dockPositionSuppressClickUntil = null; // v0.9.5: ドラッグ後の click 抑止期限 (ms)
    this._dockPosTapToggledAt = null; // v0.9.5: pointerup タップでトグルした時刻 (ms)
    this._dockPosEventLog = []; // v0.9.5: 位置ボタンのイベント小ログ
    this._outsideClosers = null; // v0.9.5: ポップアップ外タップ閉じ登録リスト
    this._onDocumentOutsidePointerDown = null;
    this._docOutsidePointerDownFallback = false;
    this.lastUiAction = null; // v0.7.5 T2: 最後に操作したドックUI要素
    this.directPenTool = "pen"; // "pen" | "eraser" | "lasso" | "shape" | "text" | "laser"
    this.directPenStyle = "ballpen"; // "ballpen" | "fountain" | "highlighter" | "dashed" | "tape"
    this.lastNonHighlighterStyle = "ballpen";
    this.shapeType = "rect"; // "line" | "rect" | "circle" | "triangle" | "arrow" | "star"
    this.tapeRevealed = false;
    this.rulerMode = false;
    this._lastMultiTapAt = 0;
    this.directBaseColor = this.getActiveColorSet().colors[0] || "#111111";
    this.directHighlightColor = (this.settings.highlightColors || DEFAULT_HIGHLIGHT_COLORS)[0];
    this.directThicknessScale = 1.0;
    this.highlighterThicknessScale = 1.0;
    this.eraserMode = "stroke"; // "stroke" | "partial"
    this.eraserHighlighterOnly = false;
    this.eraserSizeScale = 1.0;
    this.lassoIncludeStrokes = true;
    this.lassoIncludeImages = true;
    this.inputMode = this.resolveInitialInputMode();
    this.lassoClipboard = null;

    this.inkCache = new Map();
    this.pdfInkVersions = new Map();
    this.mdInkCache = new Map();
    this.saveTimers = new Map();
    this._saveTimerFiles = new Map();
    this.directUndoStack = [];
    this.directRedoStack = [];
    this.mdUndoStack = [];
    this.mdRedoStack = [];
    this.pageObserver = null;
    this.observedRoot = null;
    this.observedScrollEl = null;
    this.onPdfScroll = null;
    this.pdfZoomSettleTimer = null;
    this.pdfZoomSettleTarget = null;
    this.pdfScrollSettleTimer = null; // v0.9.4: 最終 scroll から 150ms 後の本同期タイマー
    this._lastPdfScrollAt = null; // v0.9.4: 最終 scroll 時刻 (ms)
    this._pdfScrollDiagActive = null; // v0.9.4: 進行中スクロールの同期統計
    this.lastPdfScrollDiag = null; // v0.9.4: 直前スクロールの同期統計
    this._pdfScrollSettleRearmCount = 0; // v0.9.5: settle 再武装回数
    this._pdfScrollNonIdleSince = null; // v0.9.5: settle ウォッチドッグ用の非idle開始時刻
    this._activePdfOverlayPath = null;
    this._pdfRecentActive = null;
    this.mdResizeObserver = null;
    this.observedMdHost = null;
    this.syncRafId = null;

    this.addRibbonIcon("crop", "範囲選択して手書き質問", () => {
      this.startAreaSelection();
    });
    this.addRibbonIcon("file-plus-2", "新規ノートを作成（GoodNotes風 / A4 PDF）", () => {
      this.openCreateA4Modal();
    });
    this.addRibbonIcon("layers", "PDF手書きページ一覧を開く", () => {
      this.toggleInkIndexView();
    });

    this.addCommand({
      id: "start-pdf-area-sketch",
      name: "範囲を選択して手書きメモ・AI質問（四角・投げ縄）",
      callback: () => this.startAreaSelection(),
    });
    this.addCommand({
      id: "toggle-pdf-direct-write",
      name: "ペン直接書き込みモードを切り替え（PDF・手書きノート・Markdown）",
      callback: () => this.toggleDirectWriteMode(),
    });
    this.addCommand({
      id: "insert-image-to-note",
      name: "ノート・PDFへ画像を追加（端末 / Vault / コピー済み）",
      callback: () => this.openInsertImageFlow(),
    });
    this.addCommand({
      id: "create-a4-note",
      name: "新規ノート（GoodNotes風 / 方眼 / テンプレート）を作成",
      callback: () => this.openCreateA4Modal(),
    });
    this.addCommand({
      id: "open-pdf-ink-index",
      name: "PDFの手書きページ逆引きサムネ一覧を開く",
      callback: () => this.activateInkIndexView(),
    });
    this.addCommand({
      id: "diagnose-pdf-ink-drawing",
      name: "描画診断 (PDFに書けない時)",
      callback: () => this.diagnosePdfInkDrawing(),
    });
    this.addCommand({
      id: "toggle-device-mode",
      name: "閲覧専用モードを切り替え（端末ごと）",
      callback: () => {
        void this.toggleDeviceMode();
      },
    });

    this.addSettingTab(new PdfSketchSettingTab(this.app, this));
    this.createRightDock();
    this.createViewerModeButton();
    this.setupDockOverlayWatcher();

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.onWorkspaceChanged())
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.onWorkspaceChanged())
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.scheduleDockPositionReapply();
        this.scheduleInkSync();
      })
    );

    this.onWindowResize = () => {
      this.refreshDockUI();
      this.applyDockPosition({ renderPopover: false });
      this.scheduleDockPositionReapply();
      this.scheduleInkSync();
    };
    window.addEventListener("resize", this.onWindowResize);
    window.addEventListener("orientationchange", this.onWindowResize);
    this.fingerScroll.attach(); // v0.7.6
    // v0.9.2: PDF面 pointerdown の document キャプチャ委譲（window→document 順なので FingerScroll が先）
    this._onDocumentPdfPointerDown = (e) => this.handleDocumentPdfPointerDown(e);
    if (typeof this.registerDomEvent === "function") {
      this.registerDomEvent(document, "pointerdown", this._onDocumentPdfPointerDown, {
        capture: true,
      });
    } else if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("pointerdown", this._onDocumentPdfPointerDown, { capture: true });
      this._docPdfPointerDownFallback = true;
    }
    // v0.9.5: ポップアップ外タップ閉じ＋残留ドックドラッグ掃除（capture・passive）
    this.ensureOutsideClosers();
    this._onDocumentOutsidePointerDown = (e) => this.handleDocumentOutsidePointerDown(e);
    if (typeof this.registerDomEvent === "function") {
      this.registerDomEvent(document, "pointerdown", this._onDocumentOutsidePointerDown, {
        capture: true,
        passive: true,
      });
    } else if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("pointerdown", this._onDocumentOutsidePointerDown, {
        capture: true,
        passive: true,
      });
      this._docOutsidePointerDownFallback = true;
    }

    window.setTimeout(() => this.onWorkspaceChanged(), 400);
  }

  onunload() {
    this.fingerScroll?.detach(); // v0.7.6
    if (
      this._docPdfPointerDownFallback &&
      this._onDocumentPdfPointerDown &&
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("pointerdown", this._onDocumentPdfPointerDown, {
        capture: true,
      });
    }
    this._docPdfPointerDownFallback = false;
    this._onDocumentPdfPointerDown = null;
    if (
      this._docOutsidePointerDownFallback &&
      this._onDocumentOutsidePointerDown &&
      typeof document !== "undefined" &&
      typeof document.removeEventListener === "function"
    ) {
      document.removeEventListener("pointerdown", this._onDocumentOutsidePointerDown, {
        capture: true,
      });
    }
    this._docOutsidePointerDownFallback = false;
    this._onDocumentOutsidePointerDown = null;
    this._pdfScrollNonIdleSince = null;
    if (this._zoomTransformRafId !== null) {
      cancelAnimationFrame(this._zoomTransformRafId);
      this._zoomTransformRafId = null;
    }
    this._pendingZoomTransforms?.clear?.();
    this.cancelDockPositionDrag();
    this.cancelDockPositionReapply();
    this.disconnectDockResizeObserver();
    if (this._dockPositionClickResetTimer) {
      window.clearTimeout(this._dockPositionClickResetTimer);
      this._dockPositionClickResetTimer = null;
    }
    this.teardownDockOverlayWatcher();
    this.cleanupUI();
    this.disconnectPageObserver({ flush: false });
    this.clearPdfZoomSettleTimer({ flush: false });
    this.clearPdfScrollSettleTimer();
    this.disconnectMdObserver();
    if (this.inkIndexRefreshTimer) {
      window.clearTimeout(this.inkIndexRefreshTimer);
      this.inkIndexRefreshTimer = null;
    }
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_INK_INDEX);
    if (this._workspaceChangeRafId != null) {
      cancelAnimationFrame(this._workspaceChangeRafId);
      this._workspaceChangeRafId = null;
    }
    this._workspaceChangePromise = null;
    if (Array.isArray(this._workspaceSyncTimers)) {
      for (const id of this._workspaceSyncTimers) window.clearTimeout(id);
      this._workspaceSyncTimers = [];
    }
    if (this.syncRafId) {
      cancelAnimationFrame(this.syncRafId);
      this.syncRafId = null;
    }
    window.removeEventListener("resize", this.onWindowResize);
    window.removeEventListener("orientationchange", this.onWindowResize);
    for (const timer of this.saveTimers.values()) {
      window.clearTimeout(timer);
    }
    this.saveTimers.clear();
    this._saveTimerFiles?.clear?.();

    document
      .querySelectorAll(
        "canvas.pdf-direct-ink-canvas, canvas.pdf-direct-active-canvas, canvas.pdf-direct-img-canvas, canvas.md-direct-ink-canvas, canvas.md-direct-active-canvas, canvas.md-direct-img-canvas"
      )
      .forEach((el) => el.remove());
    if (this.dockEl) {
      this.dockEl.remove();
      this.dockEl = null;
    }
    if (this.viewerModeBtnEl) {
      this.viewerModeBtnEl.remove();
      this.viewerModeBtnEl = null;
    }
    this.dockMainEl = null;
    this.dockPosBtn = null;
    this.dockCollapseBtn = null;
    this._pdfRecentActive = null;
  }

  cleanupUI() {
    if (this.renderComp) {
      this.renderComp.unload();
      this.renderComp = null;
    }
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
    if (this.popupEl) {
      this.popupEl.remove();
      this.popupEl = null;
    }
  }

  resolveInitialInputMode(rawData = null) {
    const src = rawData && typeof rawData === "object" ? rawData : this.settings;
    if (["smart", "pencil", "all"].includes(src?.inputMode)) {
      return src.inputMode;
    }
    if (src && src.directPencilOnly === false) {
      return "all";
    }
    return "smart";
  }

  getInputMode() {
    if (["smart", "pencil", "all"].includes(this.inputMode)) {
      return this.inputMode;
    }
    return "smart";
  }

  get directPencilOnly() {
    return this.getInputMode() === "pencil";
  }

  set directPencilOnly(val) {
    this.inputMode = val ? "pencil" : "smart";
  }

  shouldAcceptInkPointer(e) {
    const mode = this.getInputMode();
    if (mode === "all") return true;
    if (mode === "pencil") return e?.pointerType === "pen";
    if (e?.pointerType === "mouse") return true;
    return isStylusLikePointer(e);
  }

  // ---- v0.7.5 T1: 描画 / スクロール 明示モード ----
  toggleInkScrollMode() {
    if (!this.getActiveTargetKind()) {
      new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
      return;
    }
    if (!this.directWriteMode) {
      new Notice("編集モード中に使えます。先に「編集」をオンにしてください。");
      return;
    }
    // v0.7.6: 循環 auto → scroll → draw → auto
    const next = INK_MODE_NEXT[this.inkMode] || "auto";
    this.inkMode = next;
    this.fingerScroll?.onModeChange();
    this.closeDockPopover();
    // トグル直後の最初の1タッチから反映されるよう、同期で全 canvas に適用する
    this.updateAllInkCanvasInteractivity();
    this.refreshDockUI();
    if (this.settings && !this.settings.dockInkModeNoticeShown) {
      this.settings.dockInkModeNoticeShown = true;
      new Notice(INK_MODE_NOTICE[next] || "", 2000);
      void this.saveSettings();
    }
  }

  // v0.7.6: 描画意図のある操作（ペン等のツール選択・編集ON）。scroll のときだけ draw へ戻し、auto は維持する。
  onDrawIntent() {
    if (this.inkMode === "scroll") {
      this.inkMode = "draw";
      this.fingerScroll?.onModeChange();
    }
  }

  // ---- v0.7.5 T2: 直近1ストロークの診断記録（pointer ハンドラから呼ぶ） ----
  noteUiAction(label) {
    this.lastUiAction = { label, at: Date.now() };
  }

  describeInkGateReject(e) {
    const mode = this.getInputMode();
    const w = typeof e?.width === "number" ? Math.round(e.width) : "?";
    const h = typeof e?.height === "number" ? Math.round(e.height) : "?";
    return `入力ゲートで破棄(入力=${mode}, pointerType=${e?.pointerType || "?"}, 接触=${w}x${h})`;
  }

  noteInkDiagDown(e, surface, accepted, reason) {
    this.lastInkDiag = {
      at: Date.now(),
      surface,
      ui: this.lastUiAction ? this.lastUiAction.label : "(未操作)",
      tool: this.directPenTool,
      penStyle: this.directPenStyle,
      pointerType: e?.pointerType || "?",
      pointerId: e?.pointerId,
      accepted: !!accepted,
      reason,
      savedCount: null,
      savedStyle: null,
      tapeRevealed: !!this.tapeRevealed,
      scrollMode: this.inkMode === "scroll",
      inkMode: this.inkMode,
    };
  }

  noteInkDiagSaved(count, stroke) {
    const d = this.lastInkDiag;
    if (!d || !d.accepted) return;
    d.savedCount = count;
    d.savedStyle = stroke?.penStyle || stroke?.tool || "?";
  }

  getHandledPdfPointerDownSet() {
    if (!this._handledPdfPointerDownEvents) {
      this._handledPdfPointerDownEvents = new WeakSet();
    }
    return this._handledPdfPointerDownEvents;
  }

  isPdfDirectActiveCanvas(el) {
    if (!el || typeof el !== "object") return false;
    const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
    if (tag !== "CANVAS") return false;
    if (el.classList?.contains?.("pdf-direct-active-canvas")) return true;
    if (typeof el.className === "string" && /\bpdf-direct-active-canvas\b/.test(el.className)) {
      return true;
    }
    return false;
  }

  handleDocumentPdfPointerDown(e) {
    if (this.isViewerMode()) return;
    const target = e?.target;
    if (!this.isPdfDirectActiveCanvas(target)) return;
    const boundBefore = !!target._inkBound;
    let handlerState = typeof target._pdfSketchPointerDown === "function" ? "有" : "無";
    if (typeof target._pdfSketchPointerDown !== "function" && target._staticCanvas) {
      target._inkBound = false;
      try {
        this.bindDirectInkEvents(target._staticCanvas, target);
      } catch (_) {}
      if (typeof target._pdfSketchPointerDown === "function") {
        handlerState = "再登録";
      }
    }
    this.lastPdfCaptureDiag = `pdf面到達 bound=${boundBefore} handler=${handlerState} type=${e?.pointerType || "?"}`;
    if (typeof target._pdfSketchPointerDown === "function") {
      target._pdfSketchPointerDown(e);
    }
  }

  formatHandlerDiag(surface, stage, e) {
    const ptrType = e?.pointerType || "?";
    return `${surface || "?"}:${stage} type=${ptrType}`;
  }

  formatInkDiagLine() {
    const d = this.lastInkDiag;
    if (!d) return "直近ストローク: なし（まだ書き込みなし）";
    const saved =
      d.savedCount === null
        ? d.accepted
          ? "未確定/保存なし"
          : "保存なし(破棄)"
        : `${d.savedCount}本(${d.savedStyle})`;
    return [
      `面: ${d.surface || "?"}`,
      `UI: ${d.ui}`,
      `penStyle: ${d.penStyle}(tool:${d.tool})`,
      `ポインタ: ${d.accepted ? "受理" : "破棄"}(${d.pointerType || "?"})/${d.reason}`,
      `保存後ストローク数: ${saved}`,
      `テープ表示フラグ: ${d.tapeRevealed ? "透かし(true)" : "隠す(false)"}`,
    ].join(" | ");
  }

  formatDockDragDiagLine() {
    const d = this.lastDockDragDiag;
    if (!d) return "ドックドラッグ: (未記録)";
    const lostSuffix = d.captureLost
      ? ` captureLost=true${d.captureLostTargetTag ? `(${d.captureLostTargetTag})` : ""}`
      : "";
    const insetSuffix = Number.isFinite(d.inset) ? ` inset=${Math.round(d.inset)}px` : "";
    return `ドックドラッグ: 開始=${d.started ? "有" : "無"} 終了=${d.endType} 移動=${d.dist}px (dx=${d.dx}, dy=${d.dy})${lostSuffix}${insetSuffix}`;
  }

  // ---- v0.9.5: 位置ボタン小ログ / ポップアップ外タップ閉じ ----
  get _suppressDockPositionClick() {
    return (
      Number.isFinite(this._dockPositionSuppressClickUntil) &&
      this.getPdfNow() <= this._dockPositionSuppressClickUntil
    );
  }

  set _suppressDockPositionClick(val) {
    this._dockPositionSuppressClickUntil = val
      ? this.getPdfNow() + DOCK_POS_DRAG_CLICK_SUPPRESS_MS
      : null;
  }

  recordDockPosEvent(kind, extra = {}) {
    if (!Array.isArray(this._dockPosEventLog)) this._dockPosEventLog = [];
    const pop = this.penSubBarEl;
    const isOpenClass = Boolean(
      pop?.classList?.contains?.("is-open") || pop?._cls?.has?.("is-open")
    );
    let popRect = null;
    if (pop && typeof pop.getBoundingClientRect === "function") {
      try {
        const r = pop.getBoundingClientRect();
        if (r && Number.isFinite(r.left) && Number.isFinite(r.top)) {
          popRect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width || 0),
            h: Math.round(r.height || 0),
          };
        }
      } catch (_) {}
    }
    this._dockPosEventLog.push({
      at: Date.now(),
      kind,
      isOpenClass,
      popRect,
      ...extra,
    });
    if (this._dockPosEventLog.length > DOCK_POS_EVENT_LOG_MAX) {
      this._dockPosEventLog.shift();
    }
  }

  formatDockPosLogDiagLine() {
    const list = Array.isArray(this._dockPosEventLog) ? this._dockPosEventLog : [];
    if (list.length === 0) return "位置ボタン: (未記録)";
    const recent = list.slice(-4).map((e) => {
      if (e.kind === "down") {
        return `down(${e.pointerType || "?"})`;
      }
      if (e.kind === "click_suppressed") {
        return `click抑止(${e.reason || "?"})`;
      }
      if (e.kind === "click") {
        return `click(${e.before ?? "null"}->${e.after ?? "null"},cls=${e.isOpenClass ? 1 : 0})`;
      }
      if (e.kind === "stale_drag_cancel") {
        return `残留解除(s=${e.started ? 1 : 0})`;
      }
      const popPart =
        e.before !== undefined || e.after !== undefined
          ? `,pop=${e.before ?? "null"}->${e.after ?? "null"}`
          : "";
      return `${e.kind}(s=${e.started ? 1 : 0},d=${e.dist ?? 0}${popPart})`;
    });
    const last = list[list.length - 1];
    const rectStr = last?.popRect
      ? ` rect=${last.popRect.x},${last.popRect.y} ${last.popRect.w}x${last.popRect.h}`
      : "";
    return `位置ボタン: ${recent.join(" -> ")}${rectStr}`;
  }

  getDockPopoverOwnerEl(popoverId = this.openPopover) {
    if (!popoverId) return null;
    if (popoverId === "dockpos") return this.dockPosBtn || null;
    const toolKey = popoverId === "highlighter" ? "highlight" : popoverId;
    return this.dockToolButtons?.get?.(toolKey) || null;
  }

  ensureOutsideClosers() {
    if (!Array.isArray(this._outsideClosers)) {
      this._outsideClosers = [
        {
          id: "dock-popover",
          isOpen: () => this.openPopover !== null,
          insideEls: () => (this.penSubBarEl ? [this.penSubBarEl] : []),
          ownerEl: () => this.getDockPopoverOwnerEl(),
          close: () => this.closeDockPopover(),
        },
      ];
    }
    return this._outsideClosers;
  }

  handleDocumentOutsidePointerDown(e) {
    const hasDrag = !!this._dockPositionDrag;
    const closers = this.ensureOutsideClosers();
    const anyOpen = closers.some((entry) =>
      typeof entry.isOpen === "function" ? !!entry.isOpen() : !!entry.isOpen
    );
    if (!hasDrag && !anyOpen) return;
    const path = getPointerEventPath(e);
    if (hasDrag) {
      const drag = this._dockPositionDrag;
      const isPrimary = e?.isPrimary !== false;
      const diffId = e?.pointerId === undefined || e.pointerId !== drag.pointerId;
      const onPosBtn = !!(this.dockPosBtn && path.includes(this.dockPosBtn));
      if (isPrimary && diffId && !onPosBtn) {
        this.recordDockPosEvent("stale_drag_cancel", {
          oldPointerId: drag.pointerId,
          newPointerId: e?.pointerId ?? null,
          started: !!drag.started,
        });
        this.cancelDockPositionDrag();
      }
    }
    if (!anyOpen) return;
    for (const entry of closers) {
      const isOpen = typeof entry.isOpen === "function" ? !!entry.isOpen() : !!entry.isOpen;
      if (!isOpen) continue;
      const insideEls =
        typeof entry.insideEls === "function" ? entry.insideEls() : entry.insideEls;
      const ownerEl = typeof entry.ownerEl === "function" ? entry.ownerEl() : entry.ownerEl;
      if (shouldCloseOnPointerDown({ isOpen, path, insideEls, ownerEl })) {
        entry.close?.();
      }
    }
  }

  diagnoseCenterElementFromPoint(kind, activeLeaf, canvases) {
    if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") {
      return {
        line: "中心要素: (elementFromPoint非対応)",
        point: null,
        page: null,
        hit: null,
        isActiveCanvas: false,
      };
    }
    let candidates = [];
    if (kind === "pdf") {
      const scope = activeLeaf || this.getActivePdfRoot?.() || null;
      if (scope && typeof scope.querySelectorAll === "function") {
        candidates = Array.from(scope.querySelectorAll(".page[data-page-number]"));
      }
      if (candidates.length === 0) {
        const root = this.getActivePdfRoot?.() || null;
        if (root && typeof root.querySelectorAll === "function") {
          candidates = Array.from(root.querySelectorAll(".page[data-page-number]"));
        }
      }
    } else if (kind === "goodnotes") {
      if (activeLeaf && typeof activeLeaf.querySelectorAll === "function") {
        candidates = Array.from(activeLeaf.querySelectorAll(".gnote-page"));
      }
    }
    if (candidates.length === 0 && Array.isArray(canvases)) {
      candidates = canvases;
    }

    const winW =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
    const winH =
      typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
    let vpLeft = 0;
    let vpTop = 0;
    let vpRight = winW;
    let vpBottom = winH;
    if (activeLeaf && typeof activeLeaf.getBoundingClientRect === "function") {
      const lr = activeLeaf.getBoundingClientRect();
      if (lr && lr.width > 0 && lr.height > 0) {
        vpLeft = winW > 0 ? Math.max(0, lr.left) : lr.left;
        vpTop = winH > 0 ? Math.max(0, lr.top) : lr.top;
        vpRight = winW > 0 ? Math.min(winW, lr.right) : lr.right;
        vpBottom = winH > 0 ? Math.min(winH, lr.bottom) : lr.bottom;
      }
    }
    const hasVp = vpRight > vpLeft && vpBottom > vpTop;

    let bestEl = null;
    let bestArea = -1;
    let bestCx = 0;
    let bestCy = 0;
    let fallbackEl = null;
    let fallbackCx = 0;
    let fallbackCy = 0;
    for (const el of candidates) {
      if (!el || typeof el.getBoundingClientRect !== "function") continue;
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 0 && r.height > 0)) continue;
      const rLeft = Number.isFinite(r.left) ? r.left : 0;
      const rTop = Number.isFinite(r.top) ? r.top : 0;
      const rRight = Number.isFinite(r.right) ? r.right : rLeft + r.width;
      const rBottom = Number.isFinite(r.bottom) ? r.bottom : rTop + r.height;
      if (!fallbackEl) {
        fallbackEl = el;
        fallbackCx = Math.round((rLeft + rRight) / 2);
        fallbackCy = Math.round((rTop + rBottom) / 2);
      }
      if (hasVp) {
        const ix1 = Math.max(rLeft, vpLeft);
        const ix2 = Math.min(rRight, vpRight);
        const iy1 = Math.max(rTop, vpTop);
        const iy2 = Math.min(rBottom, vpBottom);
        const area = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
        if (area > 0 && area > bestArea) {
          bestArea = area;
          bestEl = el;
          bestCx = Math.round((ix1 + ix2) / 2);
          bestCy = Math.round((iy1 + iy2) / 2);
        }
      }
    }

    const targetEl = bestEl || fallbackEl;
    if (!targetEl) {
      return {
        line: "中心要素: (表示中ページなし)",
        point: null,
        page: null,
        hit: null,
        isActiveCanvas: false,
      };
    }
    const cx = bestEl ? bestCx : fallbackCx;
    const cy = bestEl ? bestCy : fallbackCy;
    const pageAttr =
      (typeof targetEl.getAttribute === "function" && targetEl.getAttribute("data-page-number")) ||
      targetEl.dataset?.pageNumber ||
      (typeof targetEl.closest === "function"
        ? targetEl.closest(".page")?.getAttribute?.("data-page-number")
        : null) ||
      null;
    let hit = null;
    try {
      hit = document.elementFromPoint(cx, cy);
    } catch (_) {
      hit = null;
    }
    const describeHit = (el) => {
      if (!el) return "(null)";
      const tag = typeof el.tagName === "string" && el.tagName ? el.tagName.toLowerCase() : "要素";
      const id = typeof el.id === "string" && el.id ? `#${el.id}` : "";
      const rawCls =
        typeof el.className === "string"
          ? el.className
          : typeof el.className?.baseVal === "string"
            ? el.className.baseVal
            : "";
      const cls = rawCls
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((c) => `.${c}`)
        .join("");
      const backing =
        tag === "canvas" && typeof el.width === "number" && typeof el.height === "number"
          ? `(${el.width}x${el.height})`
          : "";
      return `${tag}${id}${cls}${backing}`;
    };
    const hitLabel = describeHit(hit);
    const isActiveCanvas = Boolean(
      hit &&
        (hit.classList?.contains?.("pdf-direct-active-canvas") ||
          hit.classList?.contains?.("gnote-active-canvas") ||
          hit.classList?.contains?.("md-direct-active-canvas") ||
          (typeof hit.className === "string" &&
            /\b(pdf-direct-active-canvas|gnote-active-canvas|md-direct-active-canvas)\b/.test(
              hit.className
            )))
    );
    const pagePrefix = pageAttr ? `p${pageAttr} ` : "";
    const line = `中心要素(${pagePrefix}${cx},${cy}): ${hitLabel}`;
    return {
      line,
      point: { x: cx, y: cy },
      page: pageAttr,
      hit: hitLabel,
      hitEl: hit,
      hitBound: isActiveCanvas && hit ? !!hit._inkBound : null,
      isActiveCanvas,
    };
  }

  async diagnosePdfInkDrawing() {
    const kind = this.getActiveTargetKind() || "none";
    const mode = this.getInputMode();
    let selector =
      "canvas.pdf-direct-active-canvas, canvas.gnote-active-canvas, canvas.md-direct-active-canvas";
    if (kind === "pdf") selector = ".workspace-leaf.mod-active canvas.pdf-direct-active-canvas";
    else if (kind === "goodnotes")
      selector = ".workspace-leaf.mod-active canvas.gnote-active-canvas";
    else if (kind === "md") selector = ".workspace-leaf.mod-active canvas.md-direct-active-canvas";

    let canvases = Array.from(document.querySelectorAll(selector));
    if (canvases.length === 0 && kind === "pdf") {
      canvases = Array.from(document.querySelectorAll("canvas.pdf-direct-active-canvas"));
    }
    const details = canvases.map((c, idx) => {
      const cs = window.getComputedStyle(c);
      return {
        idx,
        cls: c.className,
        inkBound: !!c._inkBound,
        inlinePointerEvents: c.style.pointerEvents || "(empty)",
        computedPointerEvents: cs.pointerEvents,
        inlineTouchAction: c.style.touchAction || "(empty)",
        computedTouchAction: cs.touchAction,
        size: `${c.clientWidth}x${c.clientHeight}`,
      };
    });
    const layerSelectors = [
      ["active", "canvas.pdf-direct-active-canvas, canvas.gnote-active-canvas, canvas.md-direct-active-canvas"],
      ["ink", "canvas.pdf-direct-ink-canvas, canvas.gnote-ink-canvas, canvas.md-direct-ink-canvas"],
      ["img", "canvas.pdf-direct-img-canvas, canvas.gnote-img-canvas, canvas.md-direct-img-canvas"],
    ];
    const placeholderMaxPx = PDF_ACTIVE_PLACEHOLDER_SIZE * PDF_ACTIVE_PLACEHOLDER_SIZE;
    const layerTotals = {
      active: { fullCount: 0, placeholderCount: 0, pixels: 0 },
      ink: { count: 0, pixels: 0 },
      img: { count: 0, pixels: 0 },
    };
    const canvasDetails = [];
    const activeLeaf = document.querySelector(".workspace-leaf.mod-active");
    if (activeLeaf) {
      for (const [layer, layerSelector] of layerSelectors) {
        for (const c of activeLeaf.querySelectorAll(layerSelector)) {
          const pixels = (c.width || 0) * (c.height || 0);
          const isPlaceholder = layer === "active" && pixels > 0 && pixels <= placeholderMaxPx;
          const isFull = layer === "active" ? pixels > placeholderMaxPx : pixels > 0;
          if (layer === "active") {
            if (isFull) {
              layerTotals.active.fullCount++;
              layerTotals.active.pixels += pixels;
            } else if (isPlaceholder) {
              layerTotals.active.placeholderCount++;
            }
          } else if (pixels > 0) {
            layerTotals[layer].count++;
            layerTotals[layer].pixels += pixels;
          }
          const page = c.closest(".page");
          canvasDetails.push({
            layer,
            page: page?.getAttribute("data-page-number") || page?.dataset?.pageNumber || "?",
            width: c.width,
            height: c.height,
            pixels,
            backing: isFull ? "full" : isPlaceholder ? "placeholder" : "empty",
          });
        }
      }
    }
    const totalPixels = layerTotals.active.pixels + layerTotals.ink.pixels + layerTotals.img.pixels;
    const canvasLine = [
      `active フル${layerTotals.active.fullCount}枚+仮${layerTotals.active.placeholderCount}枚/${(layerTotals.active.pixels / 1e6).toFixed(1)}Mpx`,
      `ink ${layerTotals.ink.count}枚/${(layerTotals.ink.pixels / 1e6).toFixed(1)}Mpx`,
      `img ${layerTotals.img.count}枚/${(layerTotals.img.pixels / 1e6).toFixed(1)}Mpx`,
      `合計${(totalPixels / 1e6).toFixed(1)}Mpx≈${Math.round((totalPixels * 4) / (1024 * 1024))}MB`,
    ].join(" ");
    const activeFullCount = canvases.filter((c) => (c.width || 0) * (c.height || 0) > placeholderMaxPx).length;
    const activePlaceholderCount = canvases.filter((c) => {
      const px = (c.width || 0) * (c.height || 0);
      return px > 0 && px <= placeholderMaxPx;
    }).length;
    const activeBackedCount = activeFullCount;
    const scrollDiagRaw =
      (this._pdfScrollDiagActive && this._pdfScrollDiagActive.syncCount > 0
        ? this._pdfScrollDiagActive
        : null) ||
      this.lastPdfScrollDiag ||
      null;
    const scrollDiagSummary =
      scrollDiagRaw && scrollDiagRaw.syncCount > 0
        ? {
            syncCount: scrollDiagRaw.syncCount,
            avgMs: scrollDiagRaw.totalMs / scrollDiagRaw.syncCount,
            maxMs: scrollDiagRaw.maxMs,
            allocCount: scrollDiagRaw.allocCount,
            activeAllocCount: scrollDiagRaw.activeAllocCount,
            maxActiveFullCount: scrollDiagRaw.maxActiveFullCount,
            maxActivePixels: scrollDiagRaw.maxActivePixels,
            maxActiveMpx: scrollDiagRaw.maxActivePixels / 1e6,
          }
        : null;
    const deviceModeSetting = this.getDeviceModeSetting();
    const deviceModeResolved = this.getDeviceMode();
    const deviceModeLine = `端末モード: ${deviceModeResolved} (設定:${deviceModeSetting})`;
    const summary = {
      kind,
      deviceModeSetting,
      deviceModeResolved,
      directWriteMode: this.directWriteMode,
      inputMode: mode,
      tool: this.directPenTool,
      penStyle: this.directPenStyle,
      canvas: canvasLine,
      activeCanvasCount: canvases.length,
      activeCanvasBackedCount: activeBackedCount,
      activeCanvasFullCount: activeFullCount,
      activeCanvasPlaceholderCount: activePlaceholderCount,
      lastPdfScrollDiag: scrollDiagSummary,
      canvases: details,
    };
    const centerHitDiag = this.diagnoseCenterElementFromPoint(kind, activeLeaf, canvases);
    summary.scrollMode = this.inkMode === "scroll";
    summary.inkMode = this.inkMode;
    summary.fingerScrollState = this.fingerScroll ? this.fingerScroll.state : null;
    summary.fingerScrollDiag = this.fingerScroll?.getDiagSnapshot?.() || null;
    summary.fingerScrollRecoveryCount = this.fingerScroll?.recoveryCount || 0;
    summary.fingerScrollLastRecoveryReason = this.fingerScroll?.lastRecoveryReason || "";
    summary.pdfScrollSettleRearmCount = this._pdfScrollSettleRearmCount || 0;
    summary.lastClaimDiag = this.fingerScroll ? this.fingerScroll.lastClaimDiag : "";
    summary.lastHandlerDiag = this.lastHandlerDiag;
    summary.lastPdfCaptureDiag = this.lastPdfCaptureDiag || "";
    summary.lastInkDiag = this.lastInkDiag;
    summary.lastDockDragDiag = this.lastDockDragDiag;
    summary.dockPosEventLog = Array.isArray(this._dockPosEventLog)
      ? this._dockPosEventLog.slice()
      : [];
    summary.lastUiAction = this.lastUiAction;
    summary.elementFromPointDiag = centerHitDiag;
    console.log("[pdf-sketch-gemini] 描画診断:", summary);
    console.log("[pdf-sketch-gemini] canvas ページ別内訳:", canvasDetails);
    let detailCopyStatus = "詳細はコンソール";
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.writeText(JSON.stringify(canvasDetails, null, 2));
      detailCopyStatus = "詳細コピー済み";
    } catch (_) {}
    const inkLine = this.formatInkDiagLine();
    const dockDragLine = this.formatDockDragDiagLine();
    const dockPosLogLine = this.formatDockPosLogDiagLine();
    const scrollSyncLine = this.formatPdfScrollSyncDiagLine();
    const fsStateLine =
      this.fingerScroll?.formatStateDiagLine?.() ||
      `state=${this.fingerScroll ? this.fingerScroll.state : "なし"}`;
    const fsRecoveryLine = `自己回復: ${this.fingerScroll?.recoveryCount || 0}回(${this.fingerScroll?.lastRecoveryReason || "なし"}) | settle再武装: ${this._pdfScrollSettleRearmCount || 0}回`;
    const centerIdx =
      centerHitDiag.isActiveCanvas && centerHitDiag.hitEl
        ? canvases.indexOf(centerHitDiag.hitEl)
        : -1;
    const primary =
      centerIdx >= 0
        ? details[centerIdx]
        : centerHitDiag.isActiveCanvas && centerHitDiag.hitEl
          ? (() => {
              const cs = window.getComputedStyle(centerHitDiag.hitEl);
              return {
                inkBound: !!centerHitDiag.hitEl._inkBound,
                computedPointerEvents: cs.pointerEvents,
                computedTouchAction: cs.touchAction,
              };
            })()
          : details[0];
    const firstMsg = primary
      ? `pointer-events:${primary.computedPointerEvents} / touch-action:${primary.computedTouchAction} / bound:${primary.inkBound}`
      : "active canvas なし";
    new Notice(
      `描画診断\n対象: ${kind} | 編集: ${this.directWriteMode ? "ON" : "OFF"} | 入力: ${mode}\n${deviceModeLine}\nactive canvas: 要素${canvases.length}枚/フル${activeFullCount}枚+仮${activePlaceholderCount}枚 (${firstMsg})\ncanvas: ${canvasLine}\n${scrollSyncLine}\n${centerHitDiag.line}\n${detailCopyStatus}\nモード: ${(INK_MODE_LABEL[this.inkMode] || this.inkMode)}\nコントローラ: ${fsStateLine}\n${fsRecoveryLine}\n指スクロール: ${this.fingerScroll?.lastClaimDiag || "(未記録)"}\nスクロール結果: ${this.fingerScroll?.lastScrollSessionDiag || "(未記録)"}\n直近タッチ: ${this.fingerScroll?.lastPointerDownDiag || "(未記録)"}\nPDF委譲: ${this.lastPdfCaptureDiag || "(未到達)"}\nハンドラ: ${this.lastHandlerDiag || "(未到達)"}\n${dockDragLine}\n${dockPosLogLine}\n${inkLine}`,
      15000
    );
  }

  refreshAllInkCanvases() {
    this.scheduleInkSync();
    const gView = this.getActiveGoodNotesView();
    if (gView) {
      gView.pageEls.forEach((entry) => gView.renderPageInk(entry));
    }
    this.scheduleInkIndexRefresh();
  }

  getActiveColorSet() {
    const sets =
      Array.isArray(this.settings.penColorSets) && this.settings.penColorSets.length > 0
        ? this.settings.penColorSets
        : DEFAULT_COLOR_SETS;
    return sets.find((s) => s.id === this.settings.activePenColorSetId) || sets[0];
  }

  getActivePenConfig() {
    if (this.directPenStyle === "highlighter") {
      const scale = this.highlighterThicknessScale || 1;
      return {
        tool: "highlighter",
        penStyle: "highlighter",
        color: this.directHighlightColor || "#facc15",
        opacity: 0.36,
        widthNorm: 0.018 * scale,
      };
    }
    const scale = this.directThicknessScale || 1;
    if (this.directPenStyle === "tape") {
      return {
        tool: "pen",
        penStyle: "tape",
        color: this.settings.tapeColor || "#ffd66e",
        opacity: 1,
        widthNorm: 0.028 * scale,
      };
    }
    if (this.directPenStyle === "fountain") {
      return {
        tool: "pen",
        penStyle: "fountain",
        color: this.directBaseColor || "#111111",
        opacity: 1,
        widthNorm: 0.0042 * scale,
      };
    }
    if (this.directPenStyle === "dashed") {
      return {
        tool: "pen",
        penStyle: "dashed",
        color: this.directBaseColor || "#111111",
        opacity: 1,
        widthNorm: 0.0034 * scale,
      };
    }
    return {
      tool: "pen",
      penStyle: "ballpen",
      color: this.directBaseColor || "#111111",
      opacity: 1,
      widthNorm: 0.0032 * scale,
    };
  }

  // =========================================================================
  // テンプレート＆画像取得・端末取り込み
  // =========================================================================
  getTemplateFiles() {
    const folder = (this.settings.templateFolder || "PDF Templates")
      .trim()
      .replace(/\/+$/, "");
    const prefix = folder ? `${folder}/` : "";
    const customSet = new Set(this.settings.customTemplatePaths || []);

    const byPath = new Map();
    for (const f of this.app.vault.getFiles()) {
      const ext = f.extension.toLowerCase();
      if (!TEMPLATE_EXTENSIONS.includes(ext)) continue;
      if ((prefix && f.path.startsWith(prefix)) || customSet.has(f.path)) {
        byPath.set(f.path, f);
      }
    }
    return Array.from(byPath.values()).sort((a, b) =>
      a.basename.localeCompare(b.basename, "ja")
    );
  }

  async registerCustomTemplatePath(path) {
    if (!path) return;
    if (!Array.isArray(this.settings.customTemplatePaths)) {
      this.settings.customTemplatePaths = [];
    }
    if (!this.settings.customTemplatePaths.includes(path)) {
      this.settings.customTemplatePaths.push(path);
      await this.saveSettings();
    }
  }

  importTemplateFromDevice(onImported) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.png,.jpg,.jpeg,.webp,.svg,application/pdf,image/*";
    input.style.display = "none";
    document.body.appendChild(input);

    input.onchange = async () => {
      try {
        const file = input.files && input.files[0];
        if (!file) return;

        const folder = (this.settings.templateFolder || "PDF Templates")
          .trim()
          .replace(/^\/+|\/+$/g, "");
        if (folder) await this.ensureFolder(folder);

        const safeName = file.name.replace(/[\\/:*?"<>|]/g, "_");
        let targetPath = folder ? `${folder}/${safeName}` : safeName;
        if (this.app.vault.getAbstractFileByPath(targetPath)) {
          const dotIdx = safeName.lastIndexOf(".");
          const base = dotIdx > 0 ? safeName.slice(0, dotIdx) : safeName;
          const ext = dotIdx > 0 ? safeName.slice(dotIdx) : "";
          targetPath = folder
            ? `${folder}/${base}_${Date.now()}${ext}`
            : `${base}_${Date.now()}${ext}`;
        }

        const buf = await file.arrayBuffer();
        const created = await this.app.vault.createBinary(targetPath, buf);
        await this.registerCustomTemplatePath(created.path);
        new Notice(`テンプレートを追加しました: ${created.basename}`);
        if (typeof onImported === "function") onImported(created);
      } catch (err) {
        new Notice(`テンプレート取り込みエラー: ${err?.message || err}`);
      } finally {
        input.remove();
      }
    };
    input.click();
  }

  importImageAssetFromDevice(onImported) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.style.display = "none";
    document.body.appendChild(input);

    input.onchange = async () => {
      try {
        const file = input.files && input.files[0];
        if (!file) return;

        const noteFolder = (this.settings.noteFolder || "PDF Notes")
          .trim()
          .replace(/^\/+|\/+$/g, "");
        const assetsFolder = noteFolder ? `${noteFolder}/assets` : "assets";
        await this.ensureFolder(assetsFolder);

        const safeName = file.name.replace(/[\\/:*?"<>|]/g, "_");
        const targetPath = `${assetsFolder}/img_${Date.now()}_${safeName}`;
        const buf = await file.arrayBuffer();
        const created = await this.app.vault.createBinary(targetPath, buf);
        if (typeof onImported === "function") await onImported(created);
      } catch (err) {
        new Notice(`画像追加エラー: ${err?.message || err}`);
      } finally {
        input.remove();
      }
    };
    input.click();
  }

  openInsertImageFlow() {
    if (this.isViewerMode()) {
      new Notice("閲覧専用モードです。隅のボタンかコマンドで編集に切り替えてください。");
      return;
    }
    const kind = this.getActiveTargetKind();
    if (!kind) {
      new Notice("先にPDF・手書きノート・またはMarkdownノートを開いてください。");
      return;
    }
    new InsertImageModal(this.app, this, kind).open();
  }

  async insertImageIntoActiveTarget(imgFile, { mdAsLink = false } = {}) {
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      const view = this.getActiveGoodNotesView();
      if (view) await view.insertImageFileOnPage(imgFile);
      return;
    }
    if (kind === "pdf") {
      await this.insertImageIntoActivePdfPage(imgFile);
      return;
    }
    if (kind === "md") {
      if (mdAsLink) {
        const mdFile = this.getActiveMdFile();
        if (mdFile) {
          await this.app.vault.append(mdFile, `\n![[${imgFile.path}]]\n`);
          new Notice(`画像をノート末尾にリンク追記しました: ${imgFile.basename}`);
        }
      } else {
        await this.insertImageIntoActiveMdHost(imgFile);
      }
    }
  }

  getCachedTemplateImageSync(tplFile) {
    const cacheKey = `${tplFile.path}::${tplFile.stat.mtime}`;
    return this.templateImageCache.get(cacheKey) || null;
  }

  async getTemplateImage(tplFile) {
    const cacheKey = `${tplFile.path}::${tplFile.stat.mtime}`;
    if (this.templateImageCache.has(cacheKey)) {
      return this.templateImageCache.get(cacheKey);
    }
    const url = this.app.vault.getResourcePath(tplFile);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
      el.src = url;
    });
    this.templateImageCache.set(cacheKey, img);
    return img;
  }

  async getTemplatePdfDoc(tplFile) {
    const cacheKey = `${tplFile.path}::${tplFile.stat.mtime}`;
    if (this.templatePdfDocCache.has(cacheKey)) {
      return this.templatePdfDocCache.get(cacheKey);
    }
    const pdfjs =
      typeof loadPdfJs === "function" ? await loadPdfJs() : window.pdfjsLib;
    if (!pdfjs || typeof pdfjs.getDocument !== "function") {
      throw new Error("PDF.js を読み込めませんでした");
    }
    const buf = await this.app.vault.readBinary(tplFile);
    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buf) });
    const pdfDoc = await loadingTask.promise;
    this.templatePdfDocCache.set(cacheKey, pdfDoc);
    return pdfDoc;
  }

  // =========================================================================
  // GoodNotes風 右側ドック＆広いポップオーバー（ペン・消しゴム分離・マイセット）
  // =========================================================================
  getActiveGoodNotesView() {
    const leaf = this.app?.workspace?.activeLeaf;
    if (
      leaf &&
      leaf.view &&
      typeof leaf.view.getViewType === "function" &&
      leaf.view.getViewType() === VIEW_TYPE_GOODNOTES
    ) {
      return leaf.view;
    }
    return null;
  }

  getActiveTargetKind() {
    if (this.getActiveGoodNotesView()) return "goodnotes";
    const f = this.app.workspace.getActiveFile();
    if (!f) return null;
    const ext = f.extension.toLowerCase();
    if (ext === "pdf") return "pdf";
    if (ext === "md") return "md";
    if (ext === HANDNOTE_EXT) return "goodnotes";
    return null;
  }

  normalizeDockPosition(pos) {
    return DOCK_POSITIONS.includes(pos) ? pos : "top";
  }

  getDockPosition() {
    return this.normalizeDockPosition(this.settings?.dockPosition);
  }

  normalizeDockOffsets(offsets) {
    const source = offsets && typeof offsets === "object" ? offsets : {};
    const result = {};
    for (const pos of DOCK_POSITIONS) {
      const defaultInset = DOCK_DEFAULT_INSETS[pos];
      const value = source[pos];
      if (typeof value === "number") {
        const along =
          Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0.5;
        result[pos] = { along, inset: defaultInset };
      } else if (value && typeof value === "object") {
        const rawAlong = value.along;
        const along =
          typeof rawAlong === "number" &&
          Number.isFinite(rawAlong) &&
          rawAlong >= 0 &&
          rawAlong <= 1
            ? rawAlong
            : 0.5;
        const rawInset = value.inset;
        const inset =
          typeof rawInset === "number" && Number.isFinite(rawInset)
            ? Math.max(DOCK_INSET_MIN_PX, Math.round(rawInset))
            : defaultInset;
        result[pos] = { along, inset };
      } else {
        result[pos] = { along: 0.5, inset: defaultInset };
      }
    }
    return result;
  }

  getDockLayoutKey() {
    const pos = this.getDockPosition();
    const endSide = this.getDockCollapseEnd(pos);
    const compact = this.settings?.dockCompact === true;
    const collapsed = !!this.dockCollapsed;
    const hidden = Array.isArray(this.settings?.dockHiddenTools)
      ? this.settings.dockHiddenTools.join(",")
      : "";
    return `${pos}|${endSide}|${compact}|${collapsed}|${hidden}`;
  }

  applyDockPosition(options = {}) {
    if (!this.dockEl || this._dockPositionDrag?.started) return;
    const pos = this.getDockPosition();
    this._lastDockLayoutKey = this.getDockLayoutKey();
    for (const p of DOCK_POSITIONS) {
      this.dockEl.toggleClass(`is-pos-${p}`, p === pos);
    }
    // v0.7.5 T4: 畳んだ時の寄せ先（位置のみ。表示/非表示の hidden クラスとは直交）
    const endSide = this.getDockCollapseEnd(pos);
    for (const e of ["top", "right", "bottom", "left"]) {
      this.dockEl.toggleClass(`is-end-${e}`, e === endSide);
    }
    this.dockEl.toggleClass("is-compact", this.settings?.dockCompact === true);
    for (const tool of DOCK_TOOLS) {
      this.dockToolButtons?.get(tool.id)?.toggleClass(
        "is-tool-hidden",
        this.settings?.dockHiddenTools?.includes(tool.id) === true
      );
    }
    if (this.dockEl.style?.removeProperty) {
      this.dockEl.style.removeProperty("top");
      this.dockEl.style.removeProperty("right");
      this.dockEl.style.removeProperty("bottom");
      this.dockEl.style.removeProperty("left");
      this.dockEl.style.removeProperty("transform");
    }
    if (!this.dockCollapsed && this.dockEl.style) {
      const offsets = this.normalizeDockOffsets(this.settings?.dockOffsets);
      const entry = offsets[pos] || { along: 0.5, inset: DOCK_DEFAULT_INSETS[pos] };
      const horizontalEdge = pos === "top" || pos === "bottom";
      const vw = Number(window.innerWidth) || document.documentElement?.clientWidth || 0;
      const vh = Number(window.innerHeight) || document.documentElement?.clientHeight || 0;
      const viewportSize = (horizontalEdge ? vw : vh) || 1;
      const rect = this.dockMainEl?.getBoundingClientRect
        ? this.dockMainEl.getBoundingClientRect()
        : { width: 0, height: 0 };
      const dockSize = horizontalEdge ? rect.width : rect.height;
      const minCenter = 8 + dockSize / 2;
      const maxCenter = viewportSize - 8 - dockSize / 2;
      const requestedCenter = entry.along * viewportSize;
      const clampedCenter =
        maxCenter < minCenter
          ? viewportSize / 2
          : Math.min(maxCenter, Math.max(minCenter, requestedCenter));
      const percentage = `${(clampedCenter / viewportSize) * 100}%`;
      const clampedInset = clampDockInset(entry.inset, vw, vh, DOCK_DEFAULT_INSETS[pos]);
      const insetPx = `${clampedInset}px`;
      if (pos === "top") {
        this.dockEl.style.top = insetPx;
        this.dockEl.style.left = percentage;
      } else if (pos === "bottom") {
        this.dockEl.style.bottom = insetPx;
        this.dockEl.style.left = percentage;
      } else if (pos === "left") {
        this.dockEl.style.left = insetPx;
        this.dockEl.style.top = percentage;
      } else {
        this.dockEl.style.right = insetPx;
        this.dockEl.style.top = percentage;
      }
    }
    this.updateDockCollapseButton();
    if (this.dockPosBtn) {
      const label = DOCK_POSITION_LABELS[pos] || "上";
      const posTitle = `ドックの位置を切り替え (現在: ${label})`;
      this.dockPosBtn.setAttribute("title", posTitle);
      this.dockPosBtn.setAttribute("aria-label", posTitle);
    }
    if (options.renderPopover !== false && this.openPopover === "dockpos") {
      this.renderDockPopover();
    }
  }

  cancelDockPositionReapply() {
    if (this._dockPosRaf1) {
      cancelAnimationFrame(this._dockPosRaf1);
      this._dockPosRaf1 = null;
    }
    if (this._dockPosRaf2) {
      cancelAnimationFrame(this._dockPosRaf2);
      this._dockPosRaf2 = null;
    }
  }

  scheduleDockPositionReapply() {
    if (!this.dockEl) return;
    this.cancelDockPositionReapply();
    if (typeof requestAnimationFrame !== "function") {
      this.applyDockPosition({ renderPopover: false });
      return;
    }
    this._dockPosRaf1 = requestAnimationFrame(() => {
      this._dockPosRaf1 = null;
      if (!this.dockEl) return;
      this.applyDockPosition({ renderPopover: false });
      this._dockPosRaf2 = requestAnimationFrame(() => {
        this._dockPosRaf2 = null;
        if (!this.dockEl) return;
        this.applyDockPosition({ renderPopover: false });
      });
    });
  }

  setupDockResizeObserver() {
    this.disconnectDockResizeObserver();
    if (!this.dockMainEl || typeof ResizeObserver === "undefined") return;
    this._dockLastMeasuredWidth = -1;
    this._dockLastMeasuredHeight = -1;
    this._dockResizeObserver = new ResizeObserver((entries) => {
      if (!this.dockEl || !this.dockMainEl || this._dockPositionDrag?.started) return;
      const entry = entries && entries[0];
      const rect = this.dockMainEl.getBoundingClientRect
        ? this.dockMainEl.getBoundingClientRect()
        : null;
      const w = rect ? Math.round(rect.width) : Math.round(entry?.contentRect?.width || 0);
      const h = rect ? Math.round(rect.height) : Math.round(entry?.contentRect?.height || 0);
      if (w === this._dockLastMeasuredWidth && h === this._dockLastMeasuredHeight) return;
      this._dockLastMeasuredWidth = w;
      this._dockLastMeasuredHeight = h;
      this.applyDockPosition({ renderPopover: false });
    });
    this._dockResizeObserver.observe(this.dockMainEl);
  }

  disconnectDockResizeObserver() {
    if (this._dockResizeObserver) {
      this._dockResizeObserver.disconnect();
      this._dockResizeObserver = null;
    }
    this._dockLastMeasuredWidth = -1;
    this._dockLastMeasuredHeight = -1;
  }

  updateDockSnapPreview(edge, inset = null) {
    const target = DOCK_POSITIONS.includes(edge) ? edge : null;
    if (this.dockEl?.toggleClass) {
      for (const p of DOCK_POSITIONS) {
        this.dockEl.toggleClass(`is-snap-target-${p}`, p === target);
      }
    }
    if (!target) {
      if (this._dockSnapPreviewEl) {
        this._dockSnapPreviewEl.remove?.();
        this._dockSnapPreviewEl = null;
      }
      return;
    }
    if (
      !this._dockSnapPreviewEl &&
      typeof document !== "undefined" &&
      document.body &&
      typeof document.createElement === "function" &&
      typeof document.body.appendChild === "function"
    ) {
      const preview = document.createElement("div");
      preview.className = "pdf-sketch-dock-snap-preview";
      document.body.appendChild(preview);
      this._dockSnapPreviewEl = preview;
    }
    if (this._dockSnapPreviewEl) {
      this._dockSnapPreviewEl.className = `pdf-sketch-dock-snap-preview is-snap-${target}`;
      const st = this._dockSnapPreviewEl.style;
      if (st) {
        for (const p of DOCK_POSITIONS) {
          if (st.removeProperty) st.removeProperty(p);
          else delete st[p];
        }
        if (Number.isFinite(inset)) {
          st[target] = `${Math.round(inset)}px`;
        }
      }
    }
  }

  beginDockPositionDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false || this.dockCollapsed || !this.dockEl) return;
    event.stopPropagation?.();
    this.cancelDockPositionDrag();
    const rect = this.dockMainEl?.getBoundingClientRect
      ? this.dockMainEl.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    const initialPos = this.getDockPosition();
    const dragThresholdPx =
      event.pointerType === "touch" ? DOCK_DRAG_THRESHOLD_TOUCH_PX : DOCK_DRAG_THRESHOLD_PX;
    this.recordDockPosEvent("down", {
      pointerId: event.pointerId ?? null,
      pointerType: event.pointerType || "",
      before: this.openPopover,
    });
    const drag = {
      pointerId: event.pointerId,
      pointerType: event.pointerType || "",
      thresholdPx: dragThresholdPx,
      pos: initialPos,
      snapEdge: initialPos,
      snapInset: DOCK_DEFAULT_INSETS[initialPos],
      startEdgeProtected: true,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      lastMoveX: event.clientX,
      lastMoveY: event.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width: rect.width,
      height: rect.height,
      startCenterX: rect.left + rect.width / 2,
      startCenterY: rect.top + rect.height / 2,
      started: false,
      captured: false,
      captureLost: false,
      captureLostTargetTag: "",
      finished: false,
      captureTarget: this.dockPosBtn || null,
      move: null,
      touchMove: null,
      end: null,
      cancel: null,
      blur: null,
      lostCapture: null,
    };
    const getViewport = () => ({
      vw: Number(window.innerWidth) || document.documentElement?.clientWidth || 1,
      vh: Number(window.innerHeight) || document.documentElement?.clientHeight || 1,
    });
    const resolveClampedPosition = (state, clientX, clientY, vw, vh) => {
      const dx = clientX - state.startX;
      const dy = clientY - state.startY;
      const maxLeft = vw - state.width - 8;
      const maxTop = vh - state.height - 8;
      const left =
        maxLeft < 8
          ? Math.max(0, (vw - state.width) / 2)
          : Math.min(maxLeft, Math.max(8, state.startLeft + dx));
      const top =
        maxTop < 8
          ? Math.max(0, (vh - state.height) / 2)
          : Math.min(maxTop, Math.max(8, state.startTop + dy));
      return {
        left,
        top,
        centerX: left + state.width / 2,
        centerY: top + state.height / 2,
      };
    };
    const resolveSnapForPointer = (state, clientX, clientY, vw, vh) => {
      const clamped = resolveClampedPosition(state, clientX, clientY, vw, vh);
      const rawCenterX = state.startCenterX + (clientX - state.startX);
      const rawCenterY = state.startCenterY + (clientY - state.startY);
      const resolved = resolveDockDragSnap(
        clamped.centerX,
        clamped.centerY,
        vw,
        vh,
        state.pos,
        state.snapEdge,
        state.startEdgeProtected,
        DOCK_SNAP_HYSTERESIS_PX,
        DOCK_SNAP_START_KEEP_PX,
        {
          rawCenterX,
          rawCenterY,
          pointerX: clientX,
          pointerY: clientY,
        }
      );
      const inset = resolveDockDragInset(
        resolved.snapEdge,
        state,
        clientX,
        clientY,
        vw,
        vh
      );
      return { ...resolved, ...clamped, inset };
    };
    const applyFreePosition = (clientX, clientY) => {
      const { vw, vh } = getViewport();
      const resolved = resolveSnapForPointer(drag, clientX, clientY, vw, vh);
      if (this.dockEl?.style) {
        this.dockEl.style.left = `${resolved.left}px`;
        this.dockEl.style.top = `${resolved.top}px`;
        this.dockEl.style.right = "auto";
        this.dockEl.style.bottom = "auto";
        this.dockEl.style.transform = "none";
      }
      drag.snapEdge = resolved.snapEdge;
      drag.snapInset = resolved.inset;
      drag.startEdgeProtected = resolved.startEdgeProtected;
      this.updateDockSnapPreview(drag.snapEdge, drag.snapInset);
    };
    drag.move = (moveEvent) => {
      if (this._dockPositionDrag !== drag) return;
      if (moveEvent.pointerId !== drag.pointerId) return;
      const clientX = Number.isFinite(moveEvent.clientX) ? moveEvent.clientX : drag.lastX;
      const clientY = Number.isFinite(moveEvent.clientY) ? moveEvent.clientY : drag.lastY;
      drag.lastMoveX = clientX;
      drag.lastMoveY = clientY;
      const dx = clientX - drag.startX;
      const dy = clientY - drag.startY;
      if (!drag.started && Math.hypot(dx, dy) <= drag.thresholdPx) return;
      if (!drag.started) {
        drag.started = true;
        if (this.openPopover !== null) this.closeDockPopover();
        this.dockEl?.toggleClass?.("is-dragging", true);
        if (this.dockEl?.style && Number.isFinite(drag.width) && drag.width > 0) {
          this.dockEl.style.width = `${drag.width}px`;
        }
        try {
          if (drag.captureTarget?.setPointerCapture) {
            drag.captureTarget.setPointerCapture(drag.pointerId);
            drag.captured = true;
          }
        } catch (_) {}
      }
      drag.lastX = clientX;
      drag.lastY = clientY;
      moveEvent.preventDefault?.();
      moveEvent.stopPropagation?.();
      applyFreePosition(clientX, clientY);
    };
    drag.touchMove = (touchEvent) => {
      if (this._dockPositionDrag !== drag) return;
      touchEvent.preventDefault?.();
      touchEvent.stopPropagation?.();
    };
    const finishDrag = (
      endEvent,
      isCancel,
      { ignorePointerId = false, endType = "unknown" } = {}
    ) => {
      if (drag.finished || this._dockPositionDrag !== drag) return;
      if (!ignorePointerId && endEvent?.pointerId !== drag.pointerId) return;
      drag.finished = true;
      const hasCoords =
        !ignorePointerId &&
        Number.isFinite(endEvent?.clientX) &&
        Number.isFinite(endEvent?.clientY);
      const isZeroCancel =
        isCancel &&
        hasCoords &&
        endEvent.clientX === 0 &&
        endEvent.clientY === 0 &&
        (drag.lastX !== 0 || drag.lastY !== 0);
      if (hasCoords && !isZeroCancel) {
        drag.move(endEvent);
      }
      const finalX = hasCoords && !isZeroCancel ? endEvent.clientX : drag.lastX;
      const finalY = hasCoords && !isZeroCancel ? endEvent.clientY : drag.lastY;
      const diagX =
        hasCoords && !isZeroCancel
          ? endEvent.clientX
          : drag.started
            ? drag.lastX
            : drag.lastMoveX;
      const diagY =
        hasCoords && !isZeroCancel
          ? endEvent.clientY
          : drag.started
            ? drag.lastY
            : drag.lastMoveY;
      const rawDx =
        Number.isFinite(diagX) && Number.isFinite(drag.startX) ? diagX - drag.startX : 0;
      const rawDy =
        Number.isFinite(diagY) && Number.isFinite(drag.startY) ? diagY - drag.startY : 0;
      const finished = this.clearDockPositionDrag();
      const started = !!finished?.started;
      this.lastDockDragDiag = {
        at: Date.now(),
        started,
        endType,
        dx: Math.round(rawDx),
        dy: Math.round(rawDy),
        dist: Math.round(Math.hypot(rawDx, rawDy)),
        captureLost: !!finished?.captureLost,
        captureLostTargetTag: finished?.captureLostTargetTag || "",
        edge: null,
        inset: null,
      };
      if (!started) {
        const isPointInsidePosBtn = (x, y) => {
          const btn = this.dockPosBtn;
          if (!btn || typeof btn.getBoundingClientRect !== "function") return false;
          if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
          const r = btn.getBoundingClientRect();
          if (!r || !(r.width > 0 && r.height > 0)) return false;
          const right = Number.isFinite(r.right) ? r.right : r.left + r.width;
          const bottom = Number.isFinite(r.bottom) ? r.bottom : r.top + r.height;
          return x >= r.left && x <= right && y >= r.top && y <= bottom;
        };
        const inside = endType === "pointerup" && isPointInsidePosBtn(finalX, finalY);
        const before = this.openPopover;
        if (inside) {
          this.openPopover = this.openPopover === "dockpos" ? null : "dockpos";
          this.renderDockPopover();
          this._dockPosTapToggledAt = this.getPdfNow();
        }
        this.recordDockPosEvent(endType === "pointerup" ? "up" : endType, {
          started: false,
          dist: this.lastDockDragDiag.dist,
          inside,
          toggled: inside,
          before,
          after: this.openPopover,
        });
        return;
      }
      const { vw, vh } = getViewport();
      const resolved = resolveSnapForPointer(finished, finalX, finalY, vw, vh);
      const targetEdge = resolved.snapEdge;
      const horizontalEdge = targetEdge === "top" || targetEdge === "bottom";
      const center = horizontalEdge ? resolved.centerX : resolved.centerY;
      const viewportSize = horizontalEdge ? vw : vh;
      const along = Math.min(1, Math.max(0, center / viewportSize));
      const inset = resolved.inset;
      this.lastDockDragDiag.edge = targetEdge;
      this.lastDockDragDiag.inset = inset;
      this.settings.dockPosition = targetEdge;
      this.settings.dockOffsets = this.normalizeDockOffsets(this.settings.dockOffsets);
      this.settings.dockOffsets[targetEdge] = { along, inset };
      this.applyDockPosition();
      this.scheduleDockPositionReapply();
      if (this._dockPositionClickResetTimer) {
        window.clearTimeout(this._dockPositionClickResetTimer);
        this._dockPositionClickResetTimer = null;
      }
      this._dockPositionSuppressClickUntil = this.getPdfNow() + DOCK_POS_DRAG_CLICK_SUPPRESS_MS;
      this.recordDockPosEvent(endType === "pointerup" ? "up" : endType, {
        started: true,
        dist: this.lastDockDragDiag.dist,
        edge: targetEdge,
        before: this.openPopover,
        after: this.openPopover,
      });
      this.saveSettings();
    };
    drag.end = (endEvent) => finishDrag(endEvent, false, { endType: "pointerup" });
    drag.cancel = (cancelEvent) => finishDrag(cancelEvent, true, { endType: "pointercancel" });
    drag.blur = (blurEvent) =>
      finishDrag(blurEvent, true, { ignorePointerId: true, endType: "blur" });
    drag.lostCapture = (lostEvent) => {
      if (drag.finished || this._dockPositionDrag !== drag) return;
      if (
        lostEvent &&
        lostEvent.pointerId !== undefined &&
        lostEvent.pointerId !== drag.pointerId
      ) {
        return;
      }
      // v0.9.2: lostpointercapture（SVG からのキャプチャ移動等）では終了しない。
      // 終了は pointerup / pointercancel / blur のみに限定する。
      drag.captured = false;
      drag.captureLost = true;
      const rawTag = lostEvent?.target?.tagName;
      if (!drag.captureLostTargetTag && typeof rawTag === "string" && rawTag) {
        drag.captureLostTargetTag = rawTag.toLowerCase();
      }
    };
    this._dockPositionDrag = drag;
    window.addEventListener("pointermove", drag.move, { passive: false });
    window.addEventListener("touchmove", drag.touchMove, { passive: false });
    window.addEventListener("pointerup", drag.end);
    window.addEventListener("pointercancel", drag.cancel);
    window.addEventListener("blur", drag.blur);
    window.addEventListener("lostpointercapture", drag.lostCapture);
    drag.captureTarget?.addEventListener?.("lostpointercapture", drag.lostCapture);
  }

  clearDockPositionDrag() {
    const drag = this._dockPositionDrag;
    if (!drag) return null;
    drag.finished = true;
    this._dockPositionDrag = null;
    window.removeEventListener("pointermove", drag.move);
    window.removeEventListener("touchmove", drag.touchMove);
    window.removeEventListener("pointerup", drag.end);
    window.removeEventListener("pointercancel", drag.cancel);
    window.removeEventListener("blur", drag.blur);
    window.removeEventListener("lostpointercapture", drag.lostCapture);
    drag.captureTarget?.removeEventListener?.("lostpointercapture", drag.lostCapture);
    if (drag.captured) {
      drag.captured = false;
      try {
        (drag.captureTarget || this.dockPosBtn)?.releasePointerCapture?.(drag.pointerId);
      } catch (_) {}
    }
    this.dockEl?.toggleClass?.("is-dragging", false);
    this.updateDockSnapPreview(null);
    if (this.dockEl?.style?.removeProperty) {
      this.dockEl.style.removeProperty("right");
      this.dockEl.style.removeProperty("bottom");
      this.dockEl.style.removeProperty("transform");
      this.dockEl.style.removeProperty("width");
    } else if (this.dockEl?.style) {
      this.dockEl.style.width = "";
    }
    return drag;
  }

  handleDockPositionButtonClick() {
    const now = this.getPdfNow();
    const before = this.openPopover;
    if (
      Number.isFinite(this._dockPositionSuppressClickUntil) &&
      now <= this._dockPositionSuppressClickUntil
    ) {
      this.recordDockPosEvent("click_suppressed", {
        reason: "drag",
        before,
        after: this.openPopover,
      });
      return;
    }
    if (
      Number.isFinite(this._dockPosTapToggledAt) &&
      now - this._dockPosTapToggledAt >= 0 &&
      now - this._dockPosTapToggledAt <= DOCK_POS_TAP_CLICK_IGNORE_MS
    ) {
      this.recordDockPosEvent("click_suppressed", {
        reason: "tap",
        before,
        after: this.openPopover,
      });
      return;
    }
    this.openPopover = this.openPopover === "dockpos" ? null : "dockpos";
    this.renderDockPopover();
    this.recordDockPosEvent("click", {
      before,
      after: this.openPopover,
    });
  }

  cancelDockPositionDrag() {
    const hadStarted = !!this._dockPositionDrag?.started;
    this.clearDockPositionDrag();
    if (hadStarted && this.dockEl) {
      this.applyDockPosition({ renderPopover: false });
    }
  }

  setDockToolHidden(id, hidden) {
    if (!DOCK_TOOL_IDS.includes(id)) return;
    const hiddenTools = new Set(
      Array.isArray(this.settings.dockHiddenTools) ? this.settings.dockHiddenTools : []
    );
    if (hidden) hiddenTools.add(id);
    else hiddenTools.delete(id);
    this.settings.dockHiddenTools = Array.from(hiddenTools).filter((toolId) =>
      DOCK_TOOL_IDS.includes(toolId)
    );
    this.dockToolButtons?.get(id)?.toggleClass("is-tool-hidden", hidden);
    const popoverTool = { pen: "pen", highlight: "highlighter", eraser: "eraser", shape: "shape", lasso: "lasso" }[id];
    if (hidden && this.openPopover === popoverTool) this.closeDockPopover();
    this.applyDockPosition({ renderPopover: false });
    this.scheduleDockPositionReapply();
  }

  // v0.7.5 T4: 辺ごとの畳み先。既定: 縦バー(左/右)→上端、横バー上辺→右端、横バー下辺→左端。
  getDockCollapseEnd(pos = null) {
    const p = this.normalizeDockPosition(pos || this.getDockPosition());
    const opposite = this.settings?.dockCollapseOpposite?.[p] === true;
    if (p === "right" || p === "left") return opposite ? "bottom" : "top";
    if (p === "top") return opposite ? "left" : "right";
    return opposite ? "right" : "left";
  }

  updateDockCollapseButton() {
    const btn = this.dockCollapseBtn;
    if (!btn) return;
    // 畳み中は展開方向（=辺の中央へ戻る向き）を向いたシェブロン。CSS が is-end-* で回転する。
    setIconWithFallback(btn, this.dockCollapsed ? "chevron-left" : "chevron-right", 14);
    const collapseTitle = this.dockCollapsed ? "ツールバーを展開" : "ツールバーを折りたたむ";
    btn.setAttribute("title", collapseTitle);
    btn.setAttribute("aria-label", collapseTitle);
  }

  setDockCollapsed(collapsed) {
    if (!this.dockEl) return;
    this.cancelDockPositionDrag();
    // 畳む前にサブバーを閉じる（展開時に自動で開き直さない）
    if (collapsed && this.openPopover !== null) {
      this.openPopover = null;
      this.renderDockPopover();
    }
    this.dockCollapsed = !!collapsed;
    this.dockEl.toggleClass("is-collapsed", this.dockCollapsed);
    this.applyDockPosition();
    this.scheduleDockPositionReapply();
    this.updateDockCollapseButton();
    this.renderDockPopover();
    if (this.dockCollapsed && !this.settings.dockCollapseNoticeShown) {
      this.settings.dockCollapseNoticeShown = true;
      new Notice("畳んだツールバーは角に移動します");
      this.saveSettings();
    }
  }

  // ---- v0.7.5 T3: 設定・コマンドパレット等のモーダル表示中はドックを隠す ----
  hasForeignModalOpen() {
    if (typeof document === "undefined" || !document.querySelectorAll) return false;
    const list = document.querySelectorAll(".modal-container");
    for (const el of Array.from(list || [])) {
      if (el.classList && el.classList.contains(OWN_MODAL_CLASS)) continue;
      return true;
    }
    return false;
  }

  setDockOverlayHidden(hidden) {
    this._dockOverlayHidden = !!hidden;
    if (this.dockEl) this.dockEl.toggleClass("is-overlay-hidden", this._dockOverlayHidden);
    if (this.viewerModeBtnEl) {
      this.viewerModeBtnEl.toggleClass("is-overlay-hidden", this._dockOverlayHidden);
    }
    if (this._dockOverlayHidden && this.openPopover !== null) {
      this.openPopover = null;
      this.renderDockPopover();
    }
  }

  evaluateDockOverlay() {
    if (this.hasForeignModalOpen()) {
      if (this._dockOverlayRestoreTimer) {
        window.clearTimeout(this._dockOverlayRestoreTimer);
        this._dockOverlayRestoreTimer = null;
      }
      if (!this._dockOverlayHidden) this.setDockOverlayHidden(true);
      return;
    }
    if (this._dockOverlayHidden && !this._dockOverlayRestoreTimer) {
      // モーダル間ハンドオーバーのチラつき防止: 約140ms待って再判定してから復帰
      this._dockOverlayRestoreTimer = window.setTimeout(() => {
        this._dockOverlayRestoreTimer = null;
        if (!this.hasForeignModalOpen()) this.setDockOverlayHidden(false);
      }, 140);
    }
  }

  observeModalContainers() {
    if (!this._dockOverlayInnerObserver) return;
    // 消えた container を掴み続けないよう、毎回張り直す（監視対象は childList のみ・subtree なし）
    this._dockOverlayInnerObserver.disconnect();
    for (const el of Array.from(document.querySelectorAll(".modal-container") || [])) {
      if (el.classList && el.classList.contains(OWN_MODAL_CLASS)) continue;
      this._dockOverlayInnerObserver.observe(el, { childList: true });
    }
  }

  setupDockOverlayWatcher() {
    this.teardownDockOverlayWatcher();
    if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.body) {
      return;
    }
    this._dockOverlayInnerObserver = new MutationObserver(() => this.evaluateDockOverlay());
    this._dockOverlayBodyObserver = new MutationObserver(() => {
      this.observeModalContainers();
      this.evaluateDockOverlay();
    });
    this._dockOverlayBodyObserver.observe(document.body, { childList: true });
    this.observeModalContainers();
    // 起動時にも1回判定（モーダルが開いた状態でプラグインが再読込された場合）
    this.evaluateDockOverlay();
  }

  teardownDockOverlayWatcher() {
    if (this._dockOverlayBodyObserver) {
      this._dockOverlayBodyObserver.disconnect();
      this._dockOverlayBodyObserver = null;
    }
    if (this._dockOverlayInnerObserver) {
      this._dockOverlayInnerObserver.disconnect();
      this._dockOverlayInnerObserver = null;
    }
    if (this._dockOverlayRestoreTimer) {
      window.clearTimeout(this._dockOverlayRestoreTimer);
      this._dockOverlayRestoreTimer = null;
    }
  }

  closeDockPopover() {
    if (this.openPopover !== null) {
      this.openPopover = null;
      this.renderDockPopover();
    }
  }

  createRightDock() {
    this.cancelDockPositionDrag();
    this.cancelDockPositionReapply();
    this.disconnectDockResizeObserver();
    if (this.dockEl) this.dockEl.remove();
    this.dockPosBtn = null;
    this.dockCollapseBtn = null;
    this.dockMainEl = null;
    this._quickColorKey = null;
    this._quickColorDotEls = null;
    this._popoverRenderedKey = null;
    this._lastDockLayoutKey = null;

    const dock = document.body.createDiv({ cls: "pdf-sketch-dock" });
    this.dockEl = dock;
    dock.toggleClass("is-collapsed", this.dockCollapsed);

    const popoverEl = dock.createDiv({ cls: "pdf-sketch-dock-subbar" });
    this.penSubBarEl = popoverEl;

    const mainBar = dock.createDiv({ cls: "pdf-sketch-dock-main" });
    this.dockMainEl = mainBar;

    const collapseBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn pdf-sketch-dock-collapse",
      attr: { title: "ツールバーを折りたたむ", "aria-label": "ツールバーを折りたたむ" },
    });
    this.dockCollapseBtn = collapseBtn;
    collapseBtn.onclick = () => {
      this.setDockCollapsed(!this.dockCollapsed);
    };

    const posBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn pdf-sketch-dock-pos-btn",
      attr: {
        title: "ドックの位置を切り替え (現在: 上)",
        "aria-label": "ドックの位置を切り替え (現在: 上)",
      },
    });
    this.dockPosBtn = posBtn;
    setIconWithFallback(posBtn, "move", 14);
    posBtn.addEventListener("pointerdown", (event) => this.beginDockPositionDrag(event));
    posBtn.onclick = () => this.handleDockPositionButtonClick();

    this.dockToolButtons = new Map();
    const POPOVER_TOOL_IDS = new Set(["pen", "highlight", "eraser", "shape", "lasso"]);
    const makeMainBtn = (id, icon, label, title, onClick) => {
      const hasPopover = POPOVER_TOOL_IDS.has(id);
      const btn = mainBar.createEl("button", {
        cls: hasPopover ? "pdf-sketch-dock-btn has-popover" : "pdf-sketch-dock-btn",
        attr: { title, "aria-label": label, "data-dock-tool": id },
      });
      btn.toggleClass("is-tool-hidden", this.settings.dockHiddenTools.includes(id));
      this.dockToolButtons.set(id, btn);
      const ic = btn.createSpan({ cls: "pdf-sketch-dock-main-icon" });
      setIconWithFallback(ic, icon, 17);
      const lbl = btn.createSpan({ cls: "pdf-sketch-dock-main-label", text: label });
      lbl._pskText = label;
      btn.onclick = (ev) => {
        this.noteUiAction(`ドック「${label}」`);
        return onClick(ev);
      };
      return { btn, ic, lbl };
    };

    // 1. 編集 / ロックモード切替
    this.dockModeObj = makeMainBtn(
      "mode",
      "edit-3",
      DOCK_MODE_LABEL.edit,
      "ペン編集モード / 書き込みロック切替",
      () => {
        this.closeDockPopover();
        this.toggleDirectWriteMode();
      }
    );

    // 1b. 自動 / 閲覧 / 描画 の3状態切替（v0.7.5 T1 → v0.7.6。セッション内のみ・永続化しない）
    this.dockScrollObj = makeMainBtn(
      "scroll",
      INK_MODE_ICON.auto,
      INK_MODE_LABEL.auto,
      INK_MODE_TITLE.auto,
      () => this.toggleInkScrollMode()
    );
    this.dockScrollObj.lbl.addClass("pdf-sketch-dock-scroll-label");

    // 2. ペン（種類・太さ・マイセット）
    this.dockPenObj = makeMainBtn(
      "pen",
      "pen",
      "ペン",
      "ペン（もう1回タップで種類・太さ・色セット）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        const alreadyActive =
          this.directWriteMode &&
          this.directPenTool === "pen" &&
          this.directPenStyle !== "highlighter";

        if (!alreadyActive) {
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "pen";
          this.directPenStyle = this.lastNonHighlighterStyle || "ballpen";
          this.openPopover = null;
        } else {
          this.openPopover = this.openPopover === "pen" ? null : "pen";
        }
        this.refreshDockUI();
        if (!alreadyActive) this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );
    this.dockPenColorBar = this.dockPenObj.btn.createDiv({
      cls: "pdf-sketch-btn-colorbar",
    });

    // クイック3色スロット（マイセットの先頭3色をワンタップ切替）
    this.quickColorsEl = mainBar.createDiv({ cls: "pdf-sketch-quick-colors" });

    // 3. 蛍光ペン
    this.dockHighlightObj = makeMainBtn(
      "highlight",
      "highlighter",
      "蛍光",
      "蛍光マーカー（もう1回タップで太さ・色）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        const alreadyActive =
          this.directWriteMode &&
          this.directPenTool === "pen" &&
          this.directPenStyle === "highlighter";

        if (!alreadyActive) {
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "pen";
          this.directPenStyle = "highlighter";
          this.openPopover = null;
        } else {
          this.openPopover = this.openPopover === "highlighter" ? null : "highlighter";
        }
        this.refreshDockUI();
        if (!alreadyActive) this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );
    this.dockHighlightColorBar = this.dockHighlightObj.btn.createDiv({
      cls: "pdf-sketch-btn-colorbar",
    });

    // 4. 消しゴム（ペンから完全分離）
    this.dockEraserObj = makeMainBtn(
      "eraser",
      "eraser",
      "消しゴム",
      "消しゴム（もう1回タップでストローク/部分切替）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        const alreadyActive = this.directWriteMode && this.directPenTool === "eraser";
        if (!alreadyActive) {
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "eraser";
          this.openPopover = null;
        } else {
          this.openPopover = this.openPopover === "eraser" ? null : "eraser";
        }
        this.refreshDockUI();
        if (!alreadyActive) this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );

    // 4b. 戻す / 進む ペア（v0.9.7: ペン系の直後へ配置し、上配置でも画面外に押し出されにくくする）
    const undoRedoRow = mainBar.createDiv({ cls: "pdf-sketch-dock-undoredo" });
    this.dockUndoRedoEl = undoRedoRow;
    const undoBtn = undoRedoRow.createEl("button", {
      cls: "pdf-sketch-dock-mini-btn",
      attr: { title: "元に戻す", "aria-label": "元に戻す" },
    });
    this.dockUndoBtn = undoBtn;
    setIconWithFallback(undoBtn, "undo-2", 14);
    undoBtn.onclick = () => this.undoDirectInk();

    const redoBtn = undoRedoRow.createEl("button", {
      cls: "pdf-sketch-dock-mini-btn",
      attr: { title: "やり直す", "aria-label": "やり直す" },
    });
    this.dockRedoBtn = redoBtn;
    setIconWithFallback(redoBtn, "redo-2", 14);
    redoBtn.onclick = () => this.redoDirectInk();

    // 5. 図形ツール
    this.dockShapeObj = makeMainBtn(
      "shape",
      "shapes",
      "図形",
      "図形ツール（もう1回タップで種類選択）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        const alreadyActive = this.directWriteMode && this.directPenTool === "shape";
        if (!alreadyActive) {
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "shape";
          this.openPopover = null;
        } else {
          this.openPopover = this.openPopover === "shape" ? null : "shape";
        }
        this.refreshDockUI();
        if (!alreadyActive) this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );

    // 6. テキストボックス
    this.dockTextObj = makeMainBtn(
      "text",
      "type",
      "テキスト",
      "テキストボックス（ページをタップして入力・PDF/手書きノート対応）",
      () => {
        const kind = this.getActiveTargetKind();
        if (!kind) {
          new Notice("先にPDF・手書きノートを開いてください。");
          return;
        }
        if (kind === "md") {
          new Notice("テキストボックスはPDF・手書きノートのみ対応しています。");
          return;
        }
        this.directWriteMode = true;
        this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
        this.directPenTool = "text";
        this.openPopover = null;
        this.refreshDockUI();
        this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );

    // 7. 要素 / スタンプ挿入
    this.dockStampObj = makeMainBtn(
      "stamp",
      "sparkles",
      "要素",
      "スタンプ・付箋などの要素を中央に挿入",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        this.openPopover = null;
        this.renderDockPopover();
        new InsertStampModal(this.app, this).open();
      }
    );

    // 8. レーザーポインター
    this.dockLaserObj = makeMainBtn(
      "laser",
      "laser",
      "レーザー",
      "レーザーポインター（保存されません）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        this.directWriteMode = true;
        this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
        this.directPenTool = "laser";
        this.openPopover = null;
        this.refreshDockUI();
        this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );

    // 9. 暗記テープ 表示/隠す切替
    this.dockTapeRevealObj = makeMainBtn(
      "tape",
      "eye",
      "テープ",
      "暗記テープの表示 / 透かし切替",
      () => {
        this.tapeRevealed = !this.tapeRevealed;
        this.openPopover = null;
        this.refreshDockUI();
        this.refreshAllInkCanvases();
        if (this.settings && !this.settings.dockTapeNoticeShown) {
          this.settings.dockTapeNoticeShown = true;
          new Notice(
            this.tapeRevealed
              ? "暗記テープを透かし表示中（中身確認）"
              : "暗記テープで隠しています",
            2000
          );
          void this.saveSettings();
        }
      }
    );

    // 10. 投げ縄
    this.dockLassoObj = makeMainBtn(
      "lasso",
      "lasso",
      "投げ縄",
      "投げ縄ツール（もう1回タップで対象・貼り付け）",
      () => {
        if (!this.getActiveTargetKind()) {
          new Notice("先にPDF・手書きノート・Markdownノートを開いてください。");
          return;
        }
        const alreadyActive = this.directWriteMode && this.directPenTool === "lasso";
        if (!alreadyActive) {
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "lasso";
          this.openPopover = null;
        } else {
          this.openPopover = this.openPopover === "lasso" ? null : "lasso";
        }
        this.refreshDockUI();
        if (!alreadyActive) this.scheduleInkSync();
        this.updateAllInkCanvasInteractivity();
      }
    );

    // 11. 画像追加（全PDF・手書きノート・Markdown対応）
    this.dockImageObj = makeMainBtn(
      "image",
      "image-plus",
      "画像",
      "画像を追加（すべてのPDF・手書きノート・Markdown対応）",
      () => {
        this.openPopover = null;
        this.renderDockPopover();
        this.openInsertImageFlow();
      }
    );

    // 12. 範囲切り抜きAI
    this.dockCropObj = makeMainBtn(
      "crop",
      "crop",
      "切抜AI",
      "範囲切り取り（四角・投げ縄）＋メモ・AI質問",
      () => {
        this.openPopover = null;
        this.renderDockPopover();
        this.startAreaSelection();
      }
    );

    // 13. 手書きページ一覧（逆引きサムネ）
    this.dockIndexObj = makeMainBtn(
      "index",
      "layers",
      "一覧",
      "手書きページ逆引きサムネ一覧を開閉",
      () => {
        this.openPopover = null;
        this.renderDockPopover();
        this.toggleInkIndexView();
      }
    );

    // 14. 新規ノート作成
    makeMainBtn(
      "new",
      "file-plus-2",
      "新規",
      "新規ノート作成（GoodNotes風 / A4 PDF / テンプレート）",
      () => {
        this.openPopover = null;
        this.renderDockPopover();
        this.openCreateA4Modal();
      }
    );

    this.setupDockResizeObserver();
    this.applyDockPosition();
    dock.toggleClass("is-overlay-hidden", !!this._dockOverlayHidden);
    this.refreshDockUI();
    this.scheduleDockPositionReapply();
  }

  refreshQuickColorSlots() {
    if (!this.quickColorsEl) return;
    const colors = (this.getActiveColorSet().colors || []).slice(0, 3);
    const key = colors.join("|");
    const penStyleActive =
      this.directWriteMode &&
      this.directPenTool === "pen" &&
      this.directPenStyle !== "highlighter";
    const curColor = (this.directBaseColor || "").toLowerCase();

    if (
      this._quickColorKey !== key ||
      !Array.isArray(this._quickColorDotEls) ||
      this._quickColorDotEls.length !== colors.length
    ) {
      this.quickColorsEl.empty();
      this._quickColorDotEls = colors.map((c) => {
        const dot = this.quickColorsEl.createEl("button", {
          cls: "pdf-sketch-quick-color-dot",
          attr: { title: `この色で書く (${c})`, "aria-label": `ペン色 ${c}` },
        });
        dot.style.background = c;
        dot.onclick = () => {
          if (!this.getActiveTargetKind()) return;
          this.directBaseColor = c;
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "pen";
          this.directPenStyle = this.lastNonHighlighterStyle || "ballpen";
          this.refreshDockUI();
          this.updateAllInkCanvasInteractivity();
        };
        return { el: dot, color: c };
      });
      this._quickColorKey = key;
    }

    for (const entry of this._quickColorDotEls) {
      const isActive = penStyleActive && curColor === entry.color.toLowerCase();
      entry.el.toggleClass("is-active", isActive);
      entry.el.setAttribute?.("aria-pressed", isActive ? "true" : "false");
    }
  }

  renderDockPopover() {
    const pop = this.penSubBarEl;
    if (!pop) return;

    const shouldBeOpen = !!(
      this.openPopover &&
      (this.openPopover === "dockpos" || this.getActiveTargetKind())
    );
    if (!shouldBeOpen) {
      if (this._popoverRenderedKey !== null) {
        pop.empty();
        pop.removeClass("is-open");
        this.dockPosBtn?.toggleClass("is-active", false);
        this._popoverRenderedKey = null;
      }
      return;
    }
    pop.empty();
    this._popoverRenderedKey = this.openPopover;
    pop.addClass("is-open");
    this.dockPosBtn?.toggleClass("is-active", this.openPopover === "dockpos");

    const header = pop.createDiv({ cls: "pdf-sketch-popover-header" });
    const titleMap = {
      pen: "ペン設定",
      highlighter: "蛍光マーカー設定",
      eraser: "消しゴム設定",
      lasso: "投げ縄ツール",
      shape: "図形ツール",
      dockpos: "ドックの位置",
    };
    header.createSpan({ text: titleMap[this.openPopover] || "ツール設定" });
    const closeBtn = header.createEl("button", {
      cls: "pdf-sketch-popover-close",
      attr: { title: "閉じる", "aria-label": "設定ポップオーバーを閉じる" },
    });
    setIconWithFallback(closeBtn, "x", 14);
    closeBtn.onclick = () => this.closeDockPopover();

    if (this.openPopover === "pen") {
      // ペンの種類（2列x2行）
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "ペンの種類" });
      const styleGrid = pop.createDiv({ cls: "pdf-sketch-style-grid" });
      const styles = [
        { id: "ballpen", label: "ボールペン", icon: "pen" },
        { id: "fountain", label: "万年筆", icon: "feather" },
        { id: "dashed", label: "点線ペン", icon: "dashed" },
        { id: "tape", label: "テープ", icon: "tape" },
      ];
      styles.forEach((st) => {
        const b = styleGrid.createEl("button", {
          cls: `pdf-sketch-style-btn${this.directPenStyle === st.id ? " is-active" : ""}`,
        });
        const ic = b.createSpan({ cls: "pdf-sketch-dock-tool-icon" });
        setIconWithFallback(ic, st.icon, 15);
        b.createSpan({ text: st.label });
        b.onclick = () => {
          this.noteUiAction(`ペン種ポップオーバー「${st.label}」`);
          this.directPenTool = "pen";
          this.directPenStyle = st.id;
          this.lastNonHighlighterStyle = st.id;
          this.refreshDockUI();
        };
      });

      if (this.directPenStyle === "tape") {
        pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "暗記テープの色" });
        const tapeGrid = pop.createDiv({ cls: "pdf-sketch-dock-color-grid" });
        const tapePalette = ["#ffd66e", "#fca5a5", "#93c5fd", "#86efac", "#cbd5e1"];
        const curTape = (this.settings.tapeColor || "#ffd66e").toLowerCase();
        tapePalette.forEach((c) => {
          const sw = tapeGrid.createEl("button", {
            cls: `pdf-sketch-color-swatch${curTape === c.toLowerCase() ? " is-active" : ""}`,
            attr: { "aria-label": `暗記テープ色 ${c}` },
          });
          sw.style.background = c;
          sw.onclick = async () => {
            this.settings.tapeColor = c;
            await this.saveSettings();
            this.refreshDockUI();
          };
        });
      }

      // 太さ
      const sizeHead = pop.createDiv({ cls: "pdf-sketch-dock-section-row" });
      sizeHead.createSpan({ cls: "pdf-sketch-dock-section-title", text: "太さ" });
      const sizeVal = sizeHead.createSpan({
        cls: "pdf-sketch-dock-size-val",
        text: `${this.directThicknessScale.toFixed(1)}x`,
      });
      const sizeRow = pop.createDiv({ cls: "pdf-sketch-dock-size-presets" });
      [
        { label: "細", scale: 0.65, dotPx: 4 },
        { label: "中", scale: 1.0, dotPx: 7 },
        { label: "太", scale: 1.85, dotPx: 11 },
      ].forEach((sp) => {
        const b = sizeRow.createEl("button", {
          cls: `pdf-sketch-dock-size-btn${
            Math.abs(this.directThicknessScale - sp.scale) < 0.08 ? " is-active" : ""
          }`,
        });
        const dot = b.createSpan({ cls: "pdf-sketch-size-dot" });
        dot.style.width = `${sp.dotPx}px`;
        dot.style.height = `${sp.dotPx}px`;
        b.createSpan({ text: sp.label });
        b.onclick = () => {
          this.directThicknessScale = sp.scale;
          this.renderDockPopover();
        };
      });
      const slider = pop.createEl("input", {
        type: "range",
        cls: "pdf-sketch-dock-slider",
        attr: { min: "0.4", max: "3.2", step: "0.1" },
      });
      slider.value = String(this.directThicknessScale);
      slider.oninput = () => {
        this.directThicknessScale = parseFloat(slider.value) || 1.0;
        sizeVal.setText(`${this.directThicknessScale.toFixed(1)}x`);
      };

      // カラーマイセット
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "カラーマイセット" });
      const setBar = pop.createDiv({ cls: "pdf-sketch-myset-bar" });
      const setSelect = setBar.createEl("select", { cls: "pdf-sketch-myset-select" });
      const sets = this.settings.penColorSets || DEFAULT_COLOR_SETS;
      sets.forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.text = s.name;
        setSelect.appendChild(opt);
      });
      const activeSet = this.getActiveColorSet();
      setSelect.value = activeSet.id;
      setSelect.onchange = async () => {
        this.settings.activePenColorSetId = setSelect.value;
        await this.saveSettings();
        this.refreshQuickColorSlots();
        this.renderDockPopover();
      };

      const addSetBtn = setBar.createEl("button", {
        text: "＋セット",
        cls: "pdf-sketch-myset-btn",
        attr: { title: "新しいカラーマイセットを作成" },
      });
      if (sets.length > 1) {
        const delSetBtn = setBar.createEl("button", {
          text: "削除",
          cls: "pdf-sketch-myset-btn",
          attr: { title: "現在のマイセットを削除" },
        });
        delSetBtn.onclick = async () => {
          this.settings.penColorSets = sets.filter((s) => s.id !== activeSet.id);
          this.settings.activePenColorSetId = this.settings.penColorSets[0].id;
          await this.saveSettings();
          this.refreshQuickColorSlots();
          this.renderDockPopover();
          new Notice(`マイセット「${activeSet.name}」を削除しました`);
        };
      }

      const newSetRow = pop.createDiv({ cls: "pdf-sketch-myset-create" });
      newSetRow.style.display = "none";
      const newSetInput = newSetRow.createEl("input", {
        type: "text",
        attr: { placeholder: "新しいセット名（例: 数学ノート）" },
      });
      const saveSetBtn = newSetRow.createEl("button", { text: "登録", cls: "mod-cta" });
      addSetBtn.onclick = () => {
        newSetRow.style.display = newSetRow.style.display === "none" ? "flex" : "none";
        if (newSetRow.style.display === "flex") newSetInput.focus();
      };
      saveSetBtn.onclick = async () => {
        const name = newSetInput.value.trim();
        if (!name) return;
        const newId = `set_${Date.now()}`;
        this.settings.penColorSets.push({
          id: newId,
          name,
          colors: [...activeSet.colors],
        });
        this.settings.activePenColorSetId = newId;
        await this.saveSettings();
        this.refreshQuickColorSlots();
        this.renderDockPopover();
        new Notice(`マイセット「${name}」を登録しました`);
      };

      // スウォッチ一覧＋色追加・削除
      const swatchGrid = pop.createDiv({ cls: "pdf-sketch-dock-color-grid" });
      activeSet.colors.forEach((c) => {
        const sw = swatchGrid.createEl("button", {
          cls: `pdf-sketch-color-swatch${
            (this.directBaseColor || "").toLowerCase() === c.toLowerCase()
              ? " is-active"
              : ""
          }`,
          attr: { "aria-label": `ペン色 ${c}` },
        });
        sw.style.background = c;
        sw.onclick = () => {
          this.directBaseColor = c;
          this.refreshDockUI();
        };
      });

      const addColorLabel = swatchGrid.createEl("label", {
        cls: "pdf-sketch-color-swatch pdf-sketch-color-custom",
        attr: { title: "好きな色を選んでマイセットに追加" },
      });
      const addColorInp = addColorLabel.createEl("input", {
        type: "color",
        cls: "pdf-sketch-color-picker-input",
      });
      addColorInp.value = this.directBaseColor || "#111111";
      addColorInp.onchange = async () => {
        const picked = addColorInp.value;
        this.directBaseColor = picked;
        if (!activeSet.colors.some((x) => x.toLowerCase() === picked.toLowerCase())) {
          activeSet.colors.push(picked);
          await this.saveSettings();
        }
        this.refreshDockUI();
      };

      if (activeSet.colors.length > 1) {
        const rmColorBtn = pop.createEl("button", {
          text: "選択中の色をこのセットから削除",
          cls: "pdf-sketch-myset-rmcolor",
        });
        rmColorBtn.onclick = async () => {
          const cur = (this.directBaseColor || "").toLowerCase();
          const nextColors = activeSet.colors.filter((x) => x.toLowerCase() !== cur);
          if (nextColors.length > 0 && nextColors.length !== activeSet.colors.length) {
            activeSet.colors = nextColors;
            this.directBaseColor = nextColors[0];
            await this.saveSettings();
            this.refreshDockUI();
          }
        };
      }

      // 定規モード（常に直線）
      const rulerLabel = pop.createEl("label", { cls: "pdf-sketch-popover-check" });
      const rulerCheck = rulerLabel.createEl("input", { type: "checkbox" });
      rulerCheck.checked = this.rulerMode;
      rulerLabel.appendText(" 定規モード（始点〜終点を直線化）");
      rulerCheck.onchange = () => {
        this.rulerMode = rulerCheck.checked;
      };

      // 筆圧・速度による線幅変化（入り抜き・テーパー）トグル
      const feelLabel = pop.createEl("label", { cls: "pdf-sketch-popover-check" });
      const feelCheck = feelLabel.createEl("input", { type: "checkbox" });
      feelCheck.checked = this.settings.dynamicStrokeFeel !== false;
      feelLabel.appendText(" 筆圧・速度による入り抜き（書き味補正）");
      feelCheck.onchange = async () => {
        this.settings.dynamicStrokeFeel = feelCheck.checked;
        await this.saveSettings();
        this.scheduleInkSync();
        const gView = this.getActiveGoodNotesView();
        if (gView) gView.pageEls.forEach((entry) => gView.renderPageInk(entry));
      };

      // 入力モード（3状態セレクト）
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "入力" });
      const inputSelect = pop.createEl("select", { cls: "pdf-sketch-input-select" });
      [
        { value: "smart", label: "スマート（スタイラス/細タッチ）" },
        { value: "pencil", label: "Apple Pencilのみ (pen)" },
        { value: "all", label: "すべて（指・マウスも描画）" },
      ].forEach((optDef) => {
        const opt = document.createElement("option");
        opt.value = optDef.value;
        opt.text = optDef.label;
        inputSelect.appendChild(opt);
      });
      inputSelect.value = this.getInputMode();
      inputSelect.onchange = async () => {
        this.inputMode = inputSelect.value;
        this.settings.inputMode = this.inputMode;
        await this.saveSettings();
        this.updateAllInkCanvasInteractivity();
        this.refreshDockUI();
      };
    } else if (this.openPopover === "highlighter") {
      const sizeHead = pop.createDiv({ cls: "pdf-sketch-dock-section-row" });
      sizeHead.createSpan({ cls: "pdf-sketch-dock-section-title", text: "蛍光ペンの太さ" });
      const sizeVal = sizeHead.createSpan({
        cls: "pdf-sketch-dock-size-val",
        text: `${this.highlighterThicknessScale.toFixed(1)}x`,
      });
      const sizeRow = pop.createDiv({ cls: "pdf-sketch-dock-size-presets" });
      [
        { label: "細", scale: 0.65, dotPx: 6 },
        { label: "中", scale: 1.0, dotPx: 9 },
        { label: "太", scale: 1.7, dotPx: 13 },
      ].forEach((sp) => {
        const b = sizeRow.createEl("button", {
          cls: `pdf-sketch-dock-size-btn${
            Math.abs(this.highlighterThicknessScale - sp.scale) < 0.08 ? " is-active" : ""
          }`,
        });
        const dot = b.createSpan({ cls: "pdf-sketch-size-dot" });
        dot.style.width = `${sp.dotPx}px`;
        dot.style.height = `${sp.dotPx}px`;
        b.createSpan({ text: sp.label });
        b.onclick = () => {
          this.highlighterThicknessScale = sp.scale;
          this.renderDockPopover();
        };
      });
      const slider = pop.createEl("input", {
        type: "range",
        cls: "pdf-sketch-dock-slider",
        attr: { min: "0.4", max: "2.8", step: "0.1" },
      });
      slider.value = String(this.highlighterThicknessScale);
      slider.oninput = () => {
        this.highlighterThicknessScale = parseFloat(slider.value) || 1.0;
        sizeVal.setText(`${this.highlighterThicknessScale.toFixed(1)}x`);
      };

      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "蛍光カラーセット" });
      const hlColors = this.settings.highlightColors || DEFAULT_HIGHLIGHT_COLORS;
      const swatchGrid = pop.createDiv({ cls: "pdf-sketch-dock-color-grid" });
      hlColors.forEach((c) => {
        const sw = swatchGrid.createEl("button", {
          cls: `pdf-sketch-color-swatch${
            (this.directHighlightColor || "").toLowerCase() === c.toLowerCase()
              ? " is-active"
              : ""
          }`,
          attr: { "aria-label": `蛍光色 ${c}` },
        });
        sw.style.background = c;
        sw.onclick = () => {
          this.directHighlightColor = c;
          this.refreshDockUI();
        };
      });
      const addLabel = swatchGrid.createEl("label", {
        cls: "pdf-sketch-color-swatch pdf-sketch-color-custom",
        attr: { title: "蛍光色を追加" },
      });
      const addInp = addLabel.createEl("input", {
        type: "color",
        cls: "pdf-sketch-color-picker-input",
      });
      addInp.value = this.directHighlightColor || "#facc15";
      addInp.onchange = async () => {
        this.directHighlightColor = addInp.value;
        if (!hlColors.some((x) => x.toLowerCase() === addInp.value.toLowerCase())) {
          hlColors.push(addInp.value);
          this.settings.highlightColors = hlColors;
          await this.saveSettings();
        }
        this.refreshDockUI();
      };
    } else if (this.openPopover === "eraser") {
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "消しゴムの種類" });
      const modeRow = pop.createDiv({ cls: "pdf-sketch-eraser-modes" });
      [
        { id: "stroke", label: "ストローク全体" },
        { id: "partial", label: "部分消しゴム" },
      ].forEach((m) => {
        const b = modeRow.createEl("button", {
          text: m.label,
          cls: `pdf-sketch-eraser-mode-btn${this.eraserMode === m.id ? " is-active" : ""}`,
        });
        b.onclick = () => {
          this.eraserMode = m.id;
          this.renderDockPopover();
        };
      });

      const hlCheckLabel = pop.createEl("label", { cls: "pdf-sketch-popover-check" });
      const hlCheck = hlCheckLabel.createEl("input", { type: "checkbox" });
      hlCheck.checked = this.eraserHighlighterOnly;
      hlCheckLabel.appendText(" 蛍光マーカーのみ消去");
      hlCheck.onchange = () => {
        this.eraserHighlighterOnly = hlCheck.checked;
      };

      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "消しゴムサイズ" });
      const sizeRow = pop.createDiv({ cls: "pdf-sketch-dock-size-presets" });
      [
        { label: "小", scale: 0.7, dotPx: 6 },
        { label: "中", scale: 1.0, dotPx: 10 },
        { label: "大", scale: 2.0, dotPx: 14 },
      ].forEach((sp) => {
        const b = sizeRow.createEl("button", {
          cls: `pdf-sketch-dock-size-btn${
            Math.abs(this.eraserSizeScale - sp.scale) < 0.08 ? " is-active" : ""
          }`,
        });
        const dot = b.createSpan({ cls: "pdf-sketch-size-dot" });
        dot.style.width = `${sp.dotPx}px`;
        dot.style.height = `${sp.dotPx}px`;
        b.createSpan({ text: sp.label });
        b.onclick = () => {
          this.eraserSizeScale = sp.scale;
          this.renderDockPopover();
        };
      });

      const clearAllBtn = pop.createEl("button", {
        text: "🗑 書き込みをすべて消去",
        cls: "pdf-sketch-clear-all-btn",
      });
      clearAllBtn.onclick = () => {
        this.closeDockPopover();
        this.clearActivePdfInk();
      };
    } else if (this.openPopover === "lasso") {
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "囲んで選択する対象" });
      const sLabel = pop.createEl("label", { cls: "pdf-sketch-popover-check" });
      const sCheck = sLabel.createEl("input", { type: "checkbox" });
      sCheck.checked = this.lassoIncludeStrokes;
      sLabel.appendText(" 手書きストロークを選択");
      sCheck.onchange = () => {
        this.lassoIncludeStrokes = sCheck.checked;
      };

      const iLabel = pop.createEl("label", { cls: "pdf-sketch-popover-check" });
      const iCheck = iLabel.createEl("input", { type: "checkbox" });
      iCheck.checked = this.lassoIncludeImages;
      iLabel.appendText(" 配置した画像を選択");
      iCheck.onchange = () => {
        this.lassoIncludeImages = iCheck.checked;
      };

      const pasteBtn = pop.createEl("button", {
        text: "📋 コピーした要素をここへ貼り付け",
        cls: "mod-cta pdf-sketch-lasso-paste-btn",
      });
      pasteBtn.onclick = async () => {
        this.closeDockPopover();
        await this.pasteLassoClipboardToActiveTarget();
      };
    } else if (this.openPopover === "shape") {
      pop.createDiv({ cls: "pdf-sketch-dock-section-title", text: "図形の種類" });
      const shapeGrid = pop.createDiv({ cls: "pdf-sketch-shape-grid" });
      [
        { id: "line", label: "／ 直線" },
        { id: "rect", label: "□ 四角" },
        { id: "circle", label: "○ 丸" },
        { id: "triangle", label: "△ 三角" },
        { id: "arrow", label: "→ 矢印" },
        { id: "star", label: "★ 星" },
      ].forEach((sh) => {
        const b = shapeGrid.createEl("button", {
          text: sh.label,
          cls: `pdf-sketch-eraser-mode-btn${this.shapeType === sh.id ? " is-active" : ""}`,
        });
        b.onclick = () => {
          this.shapeType = sh.id;
          this.directWriteMode = true;
          this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
          this.directPenTool = "shape";
          this.renderDockPopover();
        };
      });
      pop.createDiv({
        cls: "pdf-sketch-dock-section-title",
        text: "色と太さはペンの現在設定を使用します",
      });
    } else if (this.openPopover === "dockpos") {
      const curPos = this.getDockPosition();
      const posGrid = pop.createDiv({
        cls: "pdf-sketch-eraser-modes pdf-sketch-dock-pos-grid",
      });
      DOCK_POSITIONS.forEach((pos) => {
        const label = DOCK_POSITION_LABELS[pos] || pos;
        const b = posGrid.createEl("button", {
          text: label,
          cls: `pdf-sketch-eraser-mode-btn pdf-sketch-dock-pos-option${
            curPos === pos ? " is-active" : ""
          }`,
          attr: { "data-dock-pos": pos },
        });
        b.onclick = async () => {
          this.settings.dockPosition = pos;
          this.closeDockPopover();
          this.applyDockPosition();
          this.scheduleDockPositionReapply();
          await this.saveSettings();
        };
      });
      const compactBtn = pop.createEl("button", {
        text: "コンパクト表示",
        cls: `pdf-sketch-eraser-mode-btn${this.settings.dockCompact ? " is-active" : ""}`,
      });
      compactBtn.onclick = async () => {
        this.settings.dockCompact = !this.settings.dockCompact;
        this.applyDockPosition();
        this.scheduleDockPositionReapply();
        await this.saveSettings();
      };
    }
  }

  // =========================================================================
  // v0.10.0: 閲覧専用モード（端末モード判定・隅ボタン・切替・保留保存フラッシュ）
  // =========================================================================
  getDeviceEnv() {
    const nav = typeof navigator !== "undefined" ? navigator : null;
    const maxTouchPoints =
      nav && nav.maxTouchPoints !== undefined && nav.maxTouchPoints !== null
        ? Number(nav.maxTouchPoints)
        : 0;
    const win = typeof window !== "undefined" ? window : null;
    const scr =
      (win && win.screen) || (typeof screen !== "undefined" ? screen : null);
    let minScreenDimension;
    if (
      scr &&
      Number.isFinite(scr.width) &&
      Number.isFinite(scr.height) &&
      scr.width > 0 &&
      scr.height > 0
    ) {
      minScreenDimension = Math.min(scr.width, scr.height);
    } else if (
      win &&
      Number.isFinite(win.innerWidth) &&
      Number.isFinite(win.innerHeight) &&
      win.innerWidth > 0 &&
      win.innerHeight > 0
    ) {
      minScreenDimension = Math.min(win.innerWidth, win.innerHeight);
    }
    return { maxTouchPoints, minScreenDimension };
  }

  getDeviceModeSetting() {
    return normalizeDeviceMode(this.settings?.deviceMode);
  }

  getDeviceMode() {
    const raw = this.settings?.deviceMode;
    // loadSettings() 未実行の既存単体テスト互換フォールバック（実環境では loadSettings が必ず "auto" 等を代入）
    if (raw === undefined) return "edit";
    return resolveDeviceMode(raw, this.getDeviceEnv());
  }

  isViewerMode() {
    return this.getDeviceMode() === "viewer";
  }

  createViewerModeButton() {
    if (this.viewerModeBtnEl) {
      this.viewerModeBtnEl.remove();
      this.viewerModeBtnEl = null;
    }
    if (
      typeof document === "undefined" ||
      !document.body ||
      typeof document.body.createEl !== "function"
    ) {
      return;
    }
    const btn = document.body.createEl("button", {
      cls: "pdf-sketch-viewer-corner-btn is-hidden",
      attr: {
        type: "button",
        "aria-label": "閲覧専用モードを切り替え",
      },
    });
    btn.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    btn.onclick = (e) => {
      e?.stopPropagation?.();
      void this.toggleDeviceMode();
    };
    this.viewerModeBtnEl = btn;
    this.refreshViewerModeButton();
  }

  refreshViewerModeButton() {
    const btn = this.viewerModeBtnEl;
    if (!btn) return;
    const kind =
      typeof this.getActiveTargetKind === "function" ? this.getActiveTargetKind() : null;
    const supported = kind === "pdf" || kind === "md" || kind === "goodnotes";
    const viewer = this.isViewerMode();
    const label = viewer ? "閲覧中" : "編集可";
    const title = viewer
      ? "閲覧専用モード（閲覧中・タップで編集可へ切替）"
      : "編集可（タップで閲覧専用モードへ切替）";
    if (btn._pskText !== label) {
      btn._pskText = label;
      if (typeof btn.setText === "function") btn.setText(label);
      else btn.textContent = label;
    }
    if (btn._pskTitle !== title) {
      btn._pskTitle = title;
      btn.setAttribute?.("title", title);
      btn.setAttribute?.("aria-label", title);
    }
    btn.toggleClass?.("is-hidden", !supported);
    btn.toggleClass?.("is-viewer", viewer);
    btn.toggleClass?.("is-edit", !viewer);
    btn.toggleClass?.("is-overlay-hidden", !!this._dockOverlayHidden);
  }

  async flushPendingInkSaves() {
    if (!this.saveTimers || this.saveTimers.size === 0) return;
    for (let pass = 0; pass < 3 && this.saveTimers.size > 0; pass++) {
      const entries = Array.from(this.saveTimers.entries());
      for (const [key, timer] of entries) {
        window.clearTimeout(timer);
        this.saveTimers.delete(key);
        const savedFile = this._saveTimerFiles?.get(key) || null;
        this._saveTimerFiles?.delete(key);
        if (key.startsWith("pdf::")) {
          const filePath = key.slice(5);
          const pdfFile =
            savedFile ||
            this.app?.vault?.getAbstractFileByPath?.(filePath) ||
            (this.inkCache?.has(filePath) ? { path: filePath } : null);
          if (pdfFile) {
            try {
              await this.saveInkDataNow(pdfFile, { skipVersionBump: true });
            } catch (err) {
              console.error("[pdf-sketch-gemini] flushPendingInkSaves pdf error:", err);
            }
          }
        } else if (key.startsWith("md::")) {
          const filePath = key.slice(4);
          const mdFile =
            savedFile ||
            this.app?.vault?.getAbstractFileByPath?.(filePath) ||
            (this.mdInkCache?.has(filePath) ? { path: filePath } : null);
          if (mdFile) {
            try {
              await this.saveMdInkDataNow(mdFile);
            } catch (err) {
              console.error("[pdf-sketch-gemini] flushPendingInkSaves md error:", err);
            }
          }
        }
      }
    }
  }

  async setDeviceMode(nextSetting, { notify = false } = {}) {
    const normalized = normalizeDeviceMode(nextSetting);
    const wasViewer = this.isViewerMode();
    const willBeViewer = resolveDeviceMode(normalized, this.getDeviceEnv()) === "viewer";

    if (willBeViewer) {
      this.directWriteMode = false;
      this.openPopover = null;
      this.fingerScroll?.onModeChange?.();
    }

    // edit -> viewer 切替時は、新規描画・新規保存タイマーを止めた後、
    // viewer 判定が変わる前に保留中の保存（PDF/MD・GoodNotes）を即時フラッシュして await する
    if (!wasViewer && willBeViewer) {
      await this.flushPendingInkSaves();
      const gView =
        typeof this.getActiveGoodNotesView === "function"
          ? this.getActiveGoodNotesView()
          : null;
      if (gView && typeof gView.save === "function") {
        try {
          await gView.save();
        } catch (_) {}
      }
    }

    if (!this.settings) this.settings = {};
    this.settings.deviceMode = normalized;

    await this.saveSettings();

    this.refreshDockUI();
    this.updateAllInkCanvasInteractivity();
    this.scheduleInkSync();

    const activeGView =
      typeof this.getActiveGoodNotesView === "function"
        ? this.getActiveGoodNotesView()
        : null;
    if (activeGView && activeGView.docData && typeof activeGView.buildAndRender === "function") {
      activeGView.buildAndRender();
      if (typeof activeGView.updateAllCanvasInteractivity === "function") {
        activeGView.updateAllCanvasInteractivity();
      }
    }

    if (notify) {
      new Notice(
        willBeViewer
          ? "閲覧専用モードに切り替えました（この端末のみ）"
          : "編集モードに切り替えました（この端末のみ）",
        2200
      );
    }
  }

  async toggleDeviceMode() {
    const next = this.isViewerMode() ? "edit" : "viewer";
    await this.setDeviceMode(next, { notify: true });
  }

  refreshDockUI() {
    const viewer = this.isViewerMode();
    if (viewer && this.directWriteMode) {
      this.directWriteMode = false;
    }
    this.refreshViewerModeButton();
    if (!this.dockEl) return;
    this.dockEl.toggleClass("is-viewer-hidden", viewer);
    if (viewer) {
      if (this.openPopover !== null) {
        this.openPopover = null;
        this.renderDockPopover();
      }
      if (this.inkMode === "scroll") {
        this.inkMode = "auto";
        this.fingerScroll?.onModeChange();
      }
      return;
    }
    const kind = this.getActiveTargetKind();
    const supported = kind === "goodnotes" || kind === "pdf" || kind === "md";

    if (!supported && this.directWriteMode) {
      this.directWriteMode = false;
      this.openPopover = null;
    }

    // v0.7.6: 編集モードでなければ閲覧(scroll)は意味を持たない → 既定の auto に戻す（draw は維持）
    if (!this.directWriteMode && this.inkMode === "scroll") {
      this.inkMode = "auto";
      this.fingerScroll?.onModeChange();
      this.updateAllInkCanvasInteractivity();
    }
    const setLabelIfChanged = (lbl, text) => {
      if (!lbl || lbl._pskText === text) return;
      lbl._pskText = text;
      lbl.setText(text);
    };
    const setAttrIfChanged = (el, name, val) => {
      if (!el || typeof el.setAttribute !== "function") return;
      const cacheKey = `_pskAttr_${name}`;
      if (el[cacheKey] === val) return;
      el[cacheKey] = val;
      el.setAttribute(name, val);
    };

    if (this.dockScrollObj) {
      const mode = this.inkMode;
      setIconWithFallback(this.dockScrollObj.ic, INK_MODE_ICON[mode] || "pencil", 17);
      const scrollLabel = INK_MODE_LABEL[mode] || "自動";
      setLabelIfChanged(this.dockScrollObj.lbl, scrollLabel);
      setAttrIfChanged(this.dockScrollObj.btn, "title", INK_MODE_TITLE[mode] || "");
      setAttrIfChanged(this.dockScrollObj.btn, "aria-label", `入力モード: ${scrollLabel}`);
      const editing = supported && this.directWriteMode;
      this.dockScrollObj.btn.toggleClass("is-dimmed", !editing);
      this.dockScrollObj.btn.toggleClass("is-active", editing && mode === "draw");
      this.dockScrollObj.btn.toggleClass("is-scroll-mode", editing && mode === "scroll");
    }

    if (this.dockModeObj) {
      setIconWithFallback(
        this.dockModeObj.ic,
        this.directWriteMode ? "edit-3" : "book-open",
        17
      );
      const modeLabel = this.directWriteMode ? DOCK_MODE_LABEL.edit : DOCK_MODE_LABEL.locked;
      setLabelIfChanged(this.dockModeObj.lbl, modeLabel);
      const modeAria = this.directWriteMode
        ? "編集モード（タップで書き込みロック）"
        : "書き込みロック中（タップで編集開始）";
      setAttrIfChanged(this.dockModeObj.btn, "title", modeAria);
      setAttrIfChanged(this.dockModeObj.btn, "aria-label", modeAria);
      this.dockModeObj.btn.toggleClass("is-dimmed", !supported);
      this.dockModeObj.btn.toggleClass("is-active", supported && this.directWriteMode);
    }

    const penActive =
      supported &&
      this.directWriteMode &&
      this.directPenTool === "pen" &&
      this.directPenStyle !== "highlighter";
    const hlActive =
      supported &&
      this.directWriteMode &&
      this.directPenTool === "pen" &&
      this.directPenStyle === "highlighter";
    const eraserActive =
      supported && this.directWriteMode && this.directPenTool === "eraser";
    const shapeActive =
      supported && this.directWriteMode && this.directPenTool === "shape";
    const textActive =
      supported && this.directWriteMode && this.directPenTool === "text";
    const laserActive =
      supported && this.directWriteMode && this.directPenTool === "laser";
    const lassoActive =
      supported && this.directWriteMode && this.directPenTool === "lasso";

    this.dockPenObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockPenObj?.btn.toggleClass("is-active", penActive);
    if (this.dockPenColorBar) {
      const nextPenColor =
        this.directPenStyle === "tape"
          ? this.settings.tapeColor || "#ffd66e"
          : this.directBaseColor || "#111111";
      if (this.dockPenColorBar._pskBg !== nextPenColor) {
        this.dockPenColorBar._pskBg = nextPenColor;
        this.dockPenColorBar.style.background = nextPenColor;
      }
    }

    this.dockHighlightObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockHighlightObj?.btn.toggleClass("is-active", hlActive);
    if (this.dockHighlightColorBar) {
      const nextHlColor = this.directHighlightColor || "#facc15";
      if (this.dockHighlightColorBar._pskBg !== nextHlColor) {
        this.dockHighlightColorBar._pskBg = nextHlColor;
        this.dockHighlightColorBar.style.background = nextHlColor;
      }
    }

    this.dockEraserObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockEraserObj?.btn.toggleClass("is-active", eraserActive);

    this.dockShapeObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockShapeObj?.btn.toggleClass("is-active", shapeActive);

    this.dockTextObj?.btn.toggleClass("is-dimmed", !supported || kind === "md");
    this.dockTextObj?.btn.toggleClass("is-active", textActive);

    this.dockStampObj?.btn.toggleClass("is-dimmed", !supported);

    this.dockLaserObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockLaserObj?.btn.toggleClass("is-active", laserActive);

    if (this.dockTapeRevealObj) {
      setIconWithFallback(
        this.dockTapeRevealObj.ic,
        this.tapeRevealed ? "eye-off" : "eye",
        17
      );
      const tapeLabel = this.tapeRevealed ? "透かし" : "テープ";
      setLabelIfChanged(this.dockTapeRevealObj.lbl, tapeLabel);
      setAttrIfChanged(
        this.dockTapeRevealObj.btn,
        "aria-label",
        this.tapeRevealed ? "暗記テープ（透かし表示中）" : "暗記テープ（隠す）"
      );
      this.dockTapeRevealObj.btn.toggleClass("is-dimmed", !supported);
      this.dockTapeRevealObj.btn.toggleClass("is-active", this.tapeRevealed);
    }

    this.dockLassoObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockLassoObj?.btn.toggleClass("is-active", lassoActive);

    this.dockImageObj?.btn.toggleClass("is-dimmed", !supported);
    this.dockCropObj?.btn.toggleClass("is-dimmed", !supported);

    this.refreshQuickColorSlots();
    this.renderDockPopover();
    const layoutKey = this.getDockLayoutKey();
    if (this._lastDockLayoutKey !== layoutKey) {
      this.applyDockPosition({ renderPopover: false });
    }
  }

  toggleDirectWriteMode(forceState = null) {
    if (this.isViewerMode()) {
      this.directWriteMode = false;
      if (forceState !== false) {
        new Notice("閲覧専用モードです。隅のボタンかコマンドで編集に切り替えてください。");
      }
      this.refreshDockUI();
      this.updateAllInkCanvasInteractivity();
      return;
    }
    const kind = this.getActiveTargetKind();
    if (!kind) {
      new Notice("先にPDF・手書きノート・またはMarkdownノートを開いてください。");
      return;
    }

    this.directWriteMode =
      typeof forceState === "boolean" ? forceState : !this.directWriteMode;
    this.refreshDockUI();
    this.scheduleInkSync();
    this.updateAllInkCanvasInteractivity();

    if (this.directWriteMode && this.settings && !this.settings.dockEditNoticeShown) {
      const modeLabelMap = {
        smart: "ペン編集 ON（スマート：スタイラス描画）",
        pencil: "ペン編集 ON（Apple Pencilのみ描画）",
        all: "ペン編集 ON（全タッチ/マウス描画）",
      };
      this.settings.dockEditNoticeShown = true;
      new Notice(modeLabelMap[this.getInputMode()] || "ペン編集 ON", 2200);
      void this.saveSettings();
    }
  }

  // =========================================================================
  // ワークスペース変更 & 同期
  // =========================================================================
  getActivePdfFile() {
    const f = this.app.workspace.getActiveFile();
    return f && f.extension.toLowerCase() === "pdf" ? f : null;
  }

  getActiveMdFile() {
    const f = this.app.workspace.getActiveFile();
    return f && f.extension.toLowerCase() === "md" ? f : null;
  }

  getActivePdfRoot() {
    const leafEl = document.querySelector(".workspace-leaf.mod-active");
    if (!leafEl) return null;
    return leafEl.querySelector(".pdfViewer, .pdf-container") || leafEl;
  }

  clearWorkspaceSyncTimers() {
    if (Array.isArray(this._workspaceSyncTimers)) {
      for (const id of this._workspaceSyncTimers) window.clearTimeout(id);
    }
    this._workspaceSyncTimers = [];
  }

  onWorkspaceChanged() {
    if (this._workspaceChangePromise) {
      return this._workspaceChangePromise;
    }
    this._workspaceChangePromise = new Promise((resolve) => {
      const run = async () => {
        this._workspaceChangeRafId = null;
        this._workspaceChangePromise = null;
        try {
          await this._runWorkspaceChangedNow();
        } finally {
          resolve();
        }
      };
      if (typeof requestAnimationFrame === "function") {
        this._workspaceChangeRafId = requestAnimationFrame(() => {
          void run();
        });
      } else {
        Promise.resolve().then(() => {
          void run();
        });
      }
    });
    return this._workspaceChangePromise;
  }

  async _runWorkspaceChangedNow() {
    this.clearWorkspaceSyncTimers();
    this.refreshDockUI();
    const kind = this.getActiveTargetKind();

    if (kind === "pdf") {
      this.disconnectMdObserver();
      const pdfFile = this.getActivePdfFile();
      if (pdfFile) {
        if (this._activePdfOverlayPath && this._activePdfOverlayPath !== pdfFile.path) {
          this.clearPdfZoomSettleTimer({ flush: true });
        }
        await this.loadInkData(pdfFile);
        this.attachPageObserver();
        this.scheduleInkSync();
        this._workspaceSyncTimers.push(
          window.setTimeout(() => this.scheduleInkSync(), 350),
          window.setTimeout(() => this.scheduleInkSync(), 900)
        );
        this.scheduleInkIndexRefresh(pdfFile);
      }
      return;
    }

    this.disconnectPageObserver({ flush: true });
    if (kind === "md") {
      const mdFile = this.getActiveMdFile();
      if (mdFile) {
        await this.loadMdInkData(mdFile);
        this.scheduleInkSync();
        this._workspaceSyncTimers.push(window.setTimeout(() => this.scheduleInkSync(), 250));
      }
      this.scheduleInkIndexRefresh();
      return;
    }

    this.disconnectMdObserver();
    if (kind === "goodnotes") {
      this.updateAllInkCanvasInteractivity();
    }
    this.scheduleInkIndexRefresh();
  }

  clearPdfZoomSettleTimer({ flush = true } = {}) {
    const hadTimer = this.pdfZoomSettleTimer !== null;
    if (this.pdfZoomSettleTimer !== null) {
      window.clearTimeout(this.pdfZoomSettleTimer);
      this.pdfZoomSettleTimer = null;
    }
    const pendingTarget = this.pdfZoomSettleTarget;
    this.pdfZoomSettleTarget = null;
    if (flush && hadTimer && pendingTarget && pendingTarget.pdfFile && pendingTarget.root) {
      this.syncDirectInkOverlays(pendingTarget);
    }
  }

  schedulePdfZoomSettle(target = null) {
    this.clearPdfZoomSettleTimer({ flush: false });
    if (target && target.pdfFile && target.root) {
      this.pdfZoomSettleTarget = { pdfFile: target.pdfFile, root: target.root };
    }
    this.pdfZoomSettleTimer = window.setTimeout(() => {
      this.pdfZoomSettleTimer = null;
      const pendingTarget = this.pdfZoomSettleTarget;
      this.pdfZoomSettleTarget = null;
      if (this.getActiveTargetKind() === "pdf") {
        const activePdf = this.getActivePdfFile();
        const activeRoot = this.getActivePdfRoot();
        if (
          pendingTarget &&
          pendingTarget.pdfFile &&
          pendingTarget.root &&
          (pendingTarget.pdfFile.path !== activePdf?.path ||
            pendingTarget.root !== activeRoot)
        ) {
          this.syncDirectInkOverlays(pendingTarget);
        }
        this.syncDirectInkOverlays();
      } else if (pendingTarget && pendingTarget.pdfFile && pendingTarget.root) {
        this.syncDirectInkOverlays(pendingTarget);
      }
    }, PDF_ZOOM_SETTLE_MS);
  }

  hasPdfOverlayZoomTransform(canvas, activeCanvas = null, imgCanvas = null) {
    const img = imgCanvas || canvas?._imgCanvas || null;
    const act = activeCanvas || canvas?._activeCanvas || null;
    return Boolean(
      canvas?._zoomTransformed ||
        act?._zoomTransformed ||
        img?._zoomTransformed ||
        (canvas?._zoomBaseW > 0 && canvas?._zoomBaseH > 0) ||
        (canvas && this._pendingZoomTransforms?.has?.(canvas))
    );
  }

  clearPdfOverlayZoomTransform(canvas, activeCanvas = null, imgCanvas = null) {
    if (canvas && this._pendingZoomTransforms?.has?.(canvas)) {
      this._pendingZoomTransforms.delete(canvas);
      if (this._pendingZoomTransforms.size === 0 && this._zoomTransformRafId !== null) {
        cancelAnimationFrame(this._zoomTransformRafId);
        this._zoomTransformRafId = null;
      }
    }
    const img = imgCanvas || canvas?._imgCanvas || null;
    const act = activeCanvas || canvas?._activeCanvas || null;
    for (const el of [img, canvas, act]) {
      if (!el) continue;
      if (el.style) {
        if (typeof el.style.removeProperty === "function") {
          el.style.removeProperty("transform");
          el.style.removeProperty("transform-origin");
          el.style.removeProperty("width");
          el.style.removeProperty("height");
        } else {
          el.style.transform = "";
          el.style.transformOrigin = "";
          el.style.width = "";
          el.style.height = "";
        }
      }
      el._zoomTransformed = false;
    }
    if (canvas) {
      canvas._zoomBaseW = 0;
      canvas._zoomBaseH = 0;
    }
  }

  schedulePdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas, baseW, baseH, cssW, cssH) {
    if (!canvas || !(baseW > 0) || !(baseH > 0) || !(cssW > 0) || !(cssH > 0)) return;
    if (!this._pendingZoomTransforms) {
      this._pendingZoomTransforms = new Map();
    }
    this._pendingZoomTransforms.set(canvas, {
      canvas,
      activeCanvas,
      imgCanvas,
      baseW,
      baseH,
      cssW,
      cssH,
    });
    if (this._zoomTransformRafId == null) {
      this._zoomTransformRafId = requestAnimationFrame(() => {
        this._zoomTransformRafId = null;
        const pending = this._pendingZoomTransforms;
        if (!pending || pending.size === 0) return;
        const entries = Array.from(pending.values());
        pending.clear();
        for (const item of entries) {
          if (item.canvas?.isConnected === false) continue;
          const sx = item.cssW / item.baseW;
          const sy = item.cssH / item.baseH;
          if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) continue;
          const transformStr = `scale(${sx}, ${sy})`;
          for (const el of [item.imgCanvas, item.canvas, item.activeCanvas]) {
            if (!el || !el.style) continue;
            el.style.width = `${item.baseW}px`;
            el.style.height = `${item.baseH}px`;
            el.style.transformOrigin = "0 0";
            el.style.transform = transformStr;
            el._zoomTransformed = true;
          }
        }
      });
    }
  }

  getPdfScrollContainer(root, samplePageEl = null) {
    if (!root) return null;
    const startEl =
      samplePageEl?.parentElement ||
      (typeof root.querySelector === "function"
        ? root.querySelector(".page[data-page-number]")?.parentElement ||
          root.querySelector(".pdf-viewer-container, #viewerContainer") ||
          root.querySelector(".pdfViewer")
        : null) ||
      root;
    const winH = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
    let boundedCandidate = null;
    let cur = startEl;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try {
          const cs = window.getComputedStyle(cur);
          const oy = cs?.overflowY || cs?.overflow || "";
          if (oy === "auto" || oy === "scroll" || oy === "overlay") {
            const clientH = cur.clientHeight || 0;
            const scrollH = cur.scrollHeight || 0;
            const rect =
              typeof cur.getBoundingClientRect === "function"
                ? cur.getBoundingClientRect()
                : null;
            const rectH =
              rect && Number.isFinite(rect.height)
                ? rect.height
                : rect && Number.isFinite(rect.bottom) && Number.isFinite(rect.top)
                  ? rect.bottom - rect.top
                  : 0;
            const elemH = clientH > 0 ? clientH : rectH;
            const isPdfViewer = !!cur.classList?.contains?.("pdfViewer");
            const isOversized = winH > 0 && elemH > winH * 1.5;

            if (elemH > 0) {
              if (clientH > 0 && scrollH > clientH + 1 && !(isPdfViewer && isOversized)) {
                return cur;
              }
              if (!isPdfViewer && !boundedCandidate && (winH === 0 || elemH <= winH * 1.5)) {
                const knownScroller =
                  !!cur.classList?.contains?.("pdf-viewer-container") ||
                  cur.id === "viewerContainer";
                if (knownScroller || !(clientH > 0 && scrollH > 0 && scrollH <= clientH + 1)) {
                  boundedCandidate = cur;
                }
              }
            }
          }
        } catch (_) {}
      }
      cur = cur.parentElement;
    }
    if (boundedCandidate) return boundedCandidate;
    if (typeof startEl.closest === "function") {
      const fallback = startEl.closest(
        ".pdf-viewer-container, #viewerContainer, .view-content, .pdf-container"
      );
      if (fallback) return fallback;
    }
    return root;
  }

  // v0.7.6: 指スクロール用に、canvas が属する PDF のスクロール要素を解決する（既存の解決機構を再利用）。
  // 優先: ① onPdfScroll の監視対象（同じ leaf 内） ② getPdfScrollContainer の結果（確認済みのもの） ③ 同 leaf 内の既知コンテナ。
  resolvePdfScrollEl(canvas) {
    const leaf = canvas?.closest?.(".workspace-leaf-content") || null;
    const obs = this.observedScrollEl;
    if (obs && leaf && leaf.contains(obs)) return obs;
    const root = leaf?.querySelector?.(".pdfViewer, .pdf-container") || leaf || this.getActivePdfRoot();
    const pageEl = canvas?.closest?.(".page[data-page-number], .page") || null;
    if (root) {
      const el = this.getPdfScrollContainer(root, pageEl);
      if (el && el !== root && this.isConfirmedPdfScrollContainer(el)) return el;
    }
    return leaf?.querySelector?.(".pdf-viewer-container, #viewerContainer") || null;
  }

  isConfirmedPdfScrollContainer(el) {
    if (!el) return false;
    const winH = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
    const clientH = el.clientHeight || 0;
    const scrollH = el.scrollHeight || 0;
    const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    const rectH =
      rect && Number.isFinite(rect.height)
        ? rect.height
        : rect && Number.isFinite(rect.bottom) && Number.isFinite(rect.top)
          ? rect.bottom - rect.top
          : 0;
    const elemH = clientH > 0 ? clientH : rectH;
    if (elemH <= 0) return false;

    const isPdfViewer = !!el.classList?.contains?.("pdfViewer");
    let scrollableStyle = false;
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(el);
        const oy = cs?.overflowY || cs?.overflow || "";
        scrollableStyle = oy === "auto" || oy === "scroll" || oy === "overlay";
      } catch (_) {}
    }

    if (isPdfViewer) {
      return (
        scrollableStyle &&
        clientH > 0 &&
        scrollH > clientH + 1 &&
        (winH === 0 || elemH <= winH * 1.5)
      );
    }

    if (scrollableStyle) {
      if (clientH > 0 && scrollH > clientH + 1) {
        return true;
      }
      if (clientH > 0 && scrollH > 0 && scrollH <= clientH + 1) {
        const knownScroller =
          !!el.classList?.contains?.("pdf-viewer-container") || el.id === "viewerContainer";
        return knownScroller && (winH === 0 || elemH <= winH * 1.5);
      }
      return winH === 0 || elemH <= winH * 1.5;
    }

    if (
      (el.classList?.contains?.("pdf-viewer-container") || el.id === "viewerContainer") &&
      (winH === 0 || elemH <= winH * 1.5)
    ) {
      return true;
    }
    return false;
  }

  getPdfViewportRect(scrollEl) {
    const winH = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
    if (!scrollEl || typeof scrollEl.getBoundingClientRect !== "function") {
      return winH > 0 ? { top: 0, bottom: winH, height: winH } : null;
    }
    const sr = scrollEl.getBoundingClientRect();
    if (!sr || !Number.isFinite(sr.top) || !Number.isFinite(sr.bottom)) {
      return winH > 0 ? { top: 0, bottom: winH, height: winH } : null;
    }
    const height = Number.isFinite(sr.height) ? sr.height : sr.bottom - sr.top;
    if (!Number.isFinite(height) || height <= 0) {
      return winH > 0 ? { top: 0, bottom: winH, height: winH } : null;
    }
    if (
      winH > 0 &&
      height > winH * 1.5 &&
      scrollEl.classList?.contains?.("pdfViewer")
    ) {
      return null;
    }
    return { top: sr.top, bottom: sr.bottom, height };
  }

  isPdfPageInViewportRange(pageEl, viewRect, precomputedRect = null) {
    if (!viewRect || !Number.isFinite(viewRect.height) || viewRect.height <= 0) {
      return true;
    }
    if (!pageEl || (!precomputedRect && typeof pageEl.getBoundingClientRect !== "function")) {
      return true;
    }
    const pr = precomputedRect || pageEl.getBoundingClientRect();
    if (!pr || !Number.isFinite(pr.top) || !Number.isFinite(pr.bottom)) {
      return true;
    }
    const height = Number.isFinite(pr.height) ? pr.height : pr.bottom - pr.top;
    if (height <= 0 && pr.top === 0 && pr.bottom === 0) {
      return true;
    }
    const buffer = viewRect.height * PDF_VIEWPORT_BUFFER_SCREENS;
    return pr.bottom >= viewRect.top - buffer && pr.top <= viewRect.bottom + buffer;
  }

  getPdfNow() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  }

  isPdfScrollCurrentlyBusy(now = this.getPdfNow()) {
    return isPdfScrollBusy({
      fingerScrollState: this.fingerScroll ? this.fingerScroll.state : "idle",
      lastScrollAt: this._lastPdfScrollAt ?? null,
      now,
      settleMs: PDF_SCROLL_SETTLE_MS,
    });
  }

  ensureActivePdfScrollDiagSession() {
    if (!this._pdfScrollDiagActive) {
      this._pdfScrollDiagActive = {
        syncCount: 0,
        totalMs: 0,
        maxMs: 0,
        allocCount: 0,
        activeAllocCount: 0,
        maxActiveFullCount: 0,
        maxActivePixels: 0,
      };
    }
    return this._pdfScrollDiagActive;
  }

  finishPdfScrollDiagSession() {
    if (this._pdfScrollDiagActive) {
      if (this._pdfScrollDiagActive.syncCount > 0) {
        this.lastPdfScrollDiag = { ...this._pdfScrollDiagActive };
      }
      this._pdfScrollDiagActive = null;
    }
  }

  formatPdfScrollSyncDiagLine() {
    const d =
      (this._pdfScrollDiagActive && this._pdfScrollDiagActive.syncCount > 0
        ? this._pdfScrollDiagActive
        : null) || this.lastPdfScrollDiag;
    if (!d || !d.syncCount) {
      return "スクロール同期: (未記録)";
    }
    const avgMs = d.totalMs / d.syncCount;
    const maxMpx = (d.maxActivePixels || 0) / 1e6;
    return `スクロール同期: ${d.syncCount}回 平均${avgMs.toFixed(1)}ms/最大${d.maxMs.toFixed(1)}ms | 確保${d.allocCount}回 | active最大${d.maxActiveFullCount}枚/${maxMpx.toFixed(1)}Mpx`;
  }

  clearPdfScrollSettleTimer() {
    if (this.pdfScrollSettleTimer != null) {
      window.clearTimeout(this.pdfScrollSettleTimer);
      this.pdfScrollSettleTimer = null;
    }
  }

  checkPdfScrollSettleGuard(now = this.getPdfNow()) {
    const fs = this.fingerScroll;
    if (!fs || fs.state === "idle") {
      this._pdfScrollNonIdleSince = null;
      return false;
    }
    if (this._pdfScrollNonIdleSince === null) {
      this._pdfScrollNonIdleSince = now;
    }
    const nonIdleMs = now - this._pdfScrollNonIdleSince;
    const fsNow = typeof fs.now === "function" ? fs.now() : now;
    const stalled =
      typeof fs.isWatchdogStalled === "function" ? fs.isWatchdogStalled(fsNow) : false;
    if (nonIdleMs > FINGER_SCROLL_WATCHDOG_NON_IDLE_MS && stalled) {
      if (typeof fs.recover === "function") {
        fs.recover("watchdog", fsNow);
      }
      this._pdfScrollNonIdleSince = null;
      return false;
    }
    this._pdfScrollSettleRearmCount = (this._pdfScrollSettleRearmCount || 0) + 1;
    this.schedulePdfScrollSettle();
    return true;
  }

  schedulePdfScrollSettle() {
    this.clearPdfScrollSettleTimer();
    this.pdfScrollSettleTimer = window.setTimeout(() => {
      this.pdfScrollSettleTimer = null;
      const now = this.getPdfNow();
      if (this.checkPdfScrollSettleGuard(now)) {
        return;
      }
      if (
        Number.isFinite(this._lastPdfScrollAt) &&
        now - this._lastPdfScrollAt >= 0 &&
        now - this._lastPdfScrollAt < PDF_SCROLL_SETTLE_MS
      ) {
        const remain = Math.max(1, Math.ceil(PDF_SCROLL_SETTLE_MS - (now - this._lastPdfScrollAt)));
        this.pdfScrollSettleTimer = window.setTimeout(() => {
          this.pdfScrollSettleTimer = null;
          this.runPdfScrollSettleSync();
        }, remain);
        return;
      }
      this.runPdfScrollSettleSync();
    }, PDF_SCROLL_SETTLE_MS);
  }

  runPdfScrollSettleSync() {
    if (this.checkPdfScrollSettleGuard(this.getPdfNow())) {
      return;
    }
    this.finishPdfScrollDiagSession();
    if (this.getActiveTargetKind() === "pdf") {
      this.syncDirectInkOverlays();
    }
  }

  markPdfScrollActivity() {
    const now = this.getPdfNow();
    this._lastPdfScrollAt = now;
    if (this.fingerScroll && this.fingerScroll.state !== "idle") {
      if (this._pdfScrollNonIdleSince === null) this._pdfScrollNonIdleSince = now;
    } else {
      this._pdfScrollNonIdleSince = null;
    }
    this.ensureActivePdfScrollDiagSession();
    this.schedulePdfScrollSettle();
  }

  attachPdfScrollListener(scrollEl) {
    if (!scrollEl || this.observedScrollEl === scrollEl) return;
    if (this.observedScrollEl && this.onPdfScroll) {
      this.observedScrollEl.removeEventListener("scroll", this.onPdfScroll, { capture: true });
    }
    this.observedScrollEl = scrollEl;
    if (!this.onPdfScroll) {
      this.onPdfScroll = () => {
        this.markPdfScrollActivity();
        this.scheduleInkSync();
      };
    }
    scrollEl.addEventListener("scroll", this.onPdfScroll, { capture: true, passive: true });
  }

  disconnectPageObserver({ flush = true } = {}) {
    if (this.pageObserver) {
      this.pageObserver.disconnect();
      this.pageObserver = null;
    }
    if (this.observedScrollEl && this.onPdfScroll) {
      this.observedScrollEl.removeEventListener("scroll", this.onPdfScroll, { capture: true });
    }
    this.observedScrollEl = null;
    this.observedRoot = null;
    this._pdfScrollNonIdleSince = null;
    this.clearPdfScrollSettleTimer();
    this.clearPdfZoomSettleTimer({ flush });
  }

  attachPageObserver() {
    const root = this.getActivePdfRoot();
    if (!root) return;
    if (this.observedRoot === root && this.pageObserver) {
      const scrollEl = this.getPdfScrollContainer(root);
      if (scrollEl) this.attachPdfScrollListener(scrollEl);
      return;
    }

    this.disconnectPageObserver({ flush: true });
    this.observedRoot = root;
    this.pageObserver = new MutationObserver(() => {
      this.scheduleInkSync();
    });
    this.pageObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-loaded", "data-page-number"],
    });
    const scrollEl = this.getPdfScrollContainer(root);
    if (scrollEl) this.attachPdfScrollListener(scrollEl);
  }

  disconnectMdObserver() {
    if (this.mdResizeObserver) {
      this.mdResizeObserver.disconnect();
      this.mdResizeObserver = null;
    }
    this.observedMdHost = null;
  }

  scheduleInkSync() {
    if (this.syncRafId) return;
    this.syncRafId = requestAnimationFrame(() => {
      this.syncRafId = null;
      const kind = this.getActiveTargetKind();
      if (kind === "pdf") {
        this.syncDirectInkOverlays();
      } else if (kind === "md") {
        this.syncMdInkOverlay();
      } else if (kind === "goodnotes") {
        this.updateAllInkCanvasInteractivity();
      }
    });
  }

  // =========================================================================
  // PDF 直接書き込み・画像配置・4隅投げ縄（すべてのPDF対応）
  // =========================================================================
  getInkFilePath(pdfFile) {
    const folder = (this.settings.noteFolder || "PDF Notes").trim();
    const inkFolder = folder ? `${folder}/ink` : "ink";
    const safeKey = pdfFile.path.replace(/[\\/:*?"<>|]/g, "_");
    return `${inkFolder}/${safeKey}.json`;
  }

  async loadInkData(pdfFile) {
    if (this.inkCache.has(pdfFile.path)) {
      return this.inkCache.get(pdfFile.path);
    }

    const inkPath = this.getInkFilePath(pdfFile);
    const existing = this.app.vault.getAbstractFileByPath(inkPath);
    let data = { version: 1, pages: {}, pageImages: {} };
    if (existing instanceof TFile) {
      try {
        const raw = await this.app.vault.read(existing);
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.pages === "object") {
          data = parsed;
        }
      } catch (_) {}
    }
    if (!data.pages || typeof data.pages !== "object") data.pages = {};
    if (!data.pageImages || typeof data.pageImages !== "object") data.pageImages = {};
    if (!data.texts || typeof data.texts !== "object") data.texts = {};
    this.inkCache.set(pdfFile.path, data);
    this.bumpPdfInkVersion(pdfFile);
    return data;
  }

  getPdfInkVersions(pdfPath) {
    if (!pdfPath) return { inkVersion: 0, imagesVersion: 0 };
    let entry = this.pdfInkVersions.get(pdfPath);
    if (!entry) {
      entry = { inkVersion: 1, imagesVersion: 1 };
      this.pdfInkVersions.set(pdfPath, entry);
    }
    return entry;
  }

  bumpPdfInkVersion(pdfFileOrPath, { ink = true, images = true } = {}) {
    const pdfPath =
      typeof pdfFileOrPath === "string" ? pdfFileOrPath : pdfFileOrPath?.path;
    if (!pdfPath) return;
    const entry = this.getPdfInkVersions(pdfPath);
    if (ink) entry.inkVersion += 1;
    if (images) entry.imagesVersion += 1;
  }

  computePdfOverlayDpr(cssW, cssH) {
    const rawDpr = window.devicePixelRatio || 1;
    const area = Math.max(1, cssW * cssH);
    const capped = Math.min(rawDpr, Math.sqrt(PDF_INK_MAX_CANVAS_PIXELS / area));
    return Math.max(1, capped);
  }

  scheduleSaveInk(pdfFile, { ink = true, images = true, skipVersionBump = false } = {}) {
    if (this.isViewerMode()) return;
    if (!pdfFile) return;
    if (!skipVersionBump) {
      this.bumpPdfInkVersion(pdfFile, { ink, images });
    }
    const key = `pdf::${pdfFile.path}`;
    if (this.saveTimers.has(key)) {
      window.clearTimeout(this.saveTimers.get(key));
    }
    if (!this._saveTimerFiles) this._saveTimerFiles = new Map();
    this._saveTimerFiles.set(key, pdfFile);
    const timer = window.setTimeout(async () => {
      this.saveTimers.delete(key);
      this._saveTimerFiles?.delete(key);
      await this.saveInkDataNow(pdfFile, { skipVersionBump: true });
    }, 600);
    this.saveTimers.set(key, timer);
  }

  async saveInkDataNow(pdfFile, { skipVersionBump = false } = {}) {
    if (this.isViewerMode()) return;
    if (!pdfFile) return;
    if (!skipVersionBump) {
      this.bumpPdfInkVersion(pdfFile);
    }
    const data = this.inkCache.get(pdfFile.path);
    if (!data) return;

    const inkPath = this.getInkFilePath(pdfFile);
    const folder = inkPath.substring(0, inkPath.lastIndexOf("/"));
    await this.ensureFolder(folder);

    const serialized = JSON.stringify(data);
    const existing = this.app.vault.getAbstractFileByPath(inkPath);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, serialized);
    } else {
      await this.app.vault.create(inkPath, serialized);
    }
    this.scheduleInkIndexRefresh(pdfFile);
  }

  listAnnotatedPdfFiles(currentPdf = null) {
    const allPdfs = this.app.vault
      .getFiles()
      .filter((f) => f.extension.toLowerCase() === "pdf");
    const result = [];
    const seen = new Set();
    if (currentPdf instanceof TFile) {
      result.push(currentPdf);
      seen.add(currentPdf.path);
    }
    for (const f of allPdfs) {
      if (seen.has(f.path)) continue;
      const inkPath = this.getInkFilePath(f);
      const hasInkFile = !!this.app.vault.getAbstractFileByPath(inkPath);
      const cached = this.inkCache.get(f.path);
      const hasCached =
        cached &&
        (Object.values(cached.pages || {}).some((a) => Array.isArray(a) && a.length > 0) ||
          Object.values(cached.pageImages || {}).some(
            (a) => Array.isArray(a) && a.length > 0
          ) ||
          Object.values(cached.texts || {}).some((a) => Array.isArray(a) && a.length > 0));
      const hasClips = this.getClipCountsForPdf(f).size > 0;
      if (hasInkFile || hasCached || hasClips) {
        result.push(f);
        seen.add(f.path);
      }
    }
    return result.sort((a, b) => {
      if (currentPdf && a.path === currentPdf.path) return -1;
      if (currentPdf && b.path === currentPdf.path) return 1;
      return a.basename.localeCompare(b.basename, "ja");
    });
  }

  resolveInkIndexPdfFile(preferredPdfFile = null, fallbackPath = null) {
    if (preferredPdfFile instanceof TFile && preferredPdfFile.extension.toLowerCase() === "pdf") {
      return preferredPdfFile;
    }
    const activePdf = this.getActivePdfFile();
    if (activePdf) return activePdf;

    const activeMd = this.getActiveMdFile();
    if (activeMd) {
      const cache = this.app.metadataCache.getFileCache(activeMd);
      const candidates = [
        ...(cache?.embeds || []),
        ...(cache?.links || []),
      ];
      for (const ref of candidates) {
        const cleanLink = (ref.link || "").split("#")[0].split("|")[0];
        if (!cleanLink) continue;
        const target = this.app.metadataCache.getFirstLinkpathDest(
          cleanLink,
          activeMd.path
        );
        if (target instanceof TFile && target.extension.toLowerCase() === "pdf") {
          return target;
        }
      }
    }

    if (fallbackPath) {
      const fb = this.app.vault.getAbstractFileByPath(fallbackPath);
      if (fb instanceof TFile && fb.extension.toLowerCase() === "pdf") {
        return fb;
      }
    }

    const annotated = this.listAnnotatedPdfFiles();
    if (annotated.length > 0) return annotated[0];

    const firstPdf = this.app.vault
      .getFiles()
      .find((f) => f.extension.toLowerCase() === "pdf");
    return firstPdf || null;
  }

  getClipCountsForPdf(pdfFile) {
    const counts = new Map();
    if (!pdfFile) return counts;
    const safeBase = pdfFile.basename.replace(/[\\/:*?"<>|]/g, "_");
    const escaped = safeBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${escaped}_p(\\d+)_(\\d+)_.*\\.png$`, "i");
    const stampsByPage = new Map();

    for (const f of this.app.vault.getFiles()) {
      if (f.extension.toLowerCase() !== "png") continue;
      if (!f.path.includes("/assets/") && !f.path.startsWith("assets/")) continue;
      const m = f.name.match(re);
      if (!m) continue;
      const pNum = Number(m[1]);
      const stamp = m[2];
      if (!Number.isFinite(pNum) || pNum <= 0) continue;
      if (!stampsByPage.has(pNum)) stampsByPage.set(pNum, new Set());
      stampsByPage.get(pNum).add(stamp);
    }

    for (const [pNum, set] of stampsByPage.entries()) {
      counts.set(pNum, set.size);
    }
    return counts;
  }

  async activateInkIndexView(preferredPdfFile = null) {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_INK_INDEX);
    let leaf = existing[0] || null;
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE_INK_INDEX, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
    if (leaf.view instanceof PdfInkIndexView) {
      await leaf.view.refresh(preferredPdfFile);
    }
  }

  async toggleInkIndexView() {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_INK_INDEX);
    if (existing.length > 0) {
      for (const leaf of existing) {
        leaf.detach();
      }
      return;
    }
    await this.activateInkIndexView();
  }

  scheduleInkIndexRefresh(preferredPdfFile = null) {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_INK_INDEX);
    if (!leaves.length) return;
    if (this.inkIndexRefreshTimer) {
      window.clearTimeout(this.inkIndexRefreshTimer);
    }
    this.inkIndexRefreshTimer = window.setTimeout(() => {
      this.inkIndexRefreshTimer = null;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_INK_INDEX)) {
        if (leaf.view instanceof PdfInkIndexView) {
          leaf.view.refresh(preferredPdfFile);
        }
      }
    }, 250);
  }

  async jumpToPdfPage(pdfFile, pageNumber) {
    if (!(pdfFile instanceof TFile)) return;
    let targetLeaf = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!targetLeaf && leaf.view && leaf.view.file && leaf.view.file.path === pdfFile.path) {
        targetLeaf = leaf;
      }
    });

    if (targetLeaf) {
      this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
      await targetLeaf.openFile(pdfFile, {
        eState: { subpath: `#page=${pageNumber}` },
      });
      window.setTimeout(() => {
        const container = targetLeaf.view?.containerEl || document;
        const pageEl = container.querySelector(`.page[data-page-number="${pageNumber}"]`);
        if (pageEl) {
          pageEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 180);
    } else {
      await this.app.workspace.openLinkText(
        `${pdfFile.path}#page=${pageNumber}`,
        "",
        false
      );
    }
  }

  getVisiblePdfPageEl() {
    const root = this.getActivePdfRoot();
    if (!root) return null;
    const pages = Array.from(root.querySelectorAll(".page[data-page-number]"));
    if (!pages.length) return null;
    const midY = window.innerHeight / 2;
    let best = pages[0];
    let bestDist = Infinity;
    for (const p of pages) {
      const r = p.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) continue;
      const d = Math.abs(r.top + r.height / 2 - midY);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  async insertImageIntoActivePdfPage(imgFile, targetPageEl = null) {
    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) return;
    await this.syncDirectInkOverlays();

    const pageEl = targetPageEl || this.getVisiblePdfPageEl();
    if (!pageEl) {
      new Notice("PDFのページ領域を取得できませんでした。");
      return;
    }
    const pageNumber = pageEl.getAttribute("data-page-number") || "1";
    const inkData = await this.loadInkData(pdfFile);
    if (!inkData.pageImages[pageNumber]) inkData.pageImages[pageNumber] = [];

    const w = pageEl.clientWidth || 600;
    const h = pageEl.clientHeight || 840;
    const pageAspect = h / w;

    let imgW = 0.44;
    let imgH = 0.32;
    try {
      const imgEl = await this.getTemplateImage(imgFile);
      if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        const imgAspect = imgEl.naturalHeight / imgEl.naturalWidth;
        imgH = imgW * (imgAspect / pageAspect);
        if (imgH > 0.7) {
          const f = 0.7 / imgH;
          imgH *= f;
          imgW *= f;
        }
      }
    } catch (_) {}

    this.pushPdfUndo(
      pdfFile.path,
      pageNumber,
      inkData.pages[pageNumber] || [],
      inkData.pageImages[pageNumber],
      inkData.texts?.[pageNumber] || []
    );
    const imgIdx = inkData.pageImages[pageNumber].length;
    inkData.pageImages[pageNumber].push({
      id: `img_${Date.now()}`,
      path: imgFile.path,
      x: Math.max(0.05, (1 - imgW) / 2),
      y: Math.max(0.05, (1 - imgH) / 2),
      w: imgW,
      h: imgH,
    });

    this.directWriteMode = true;
    this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
    this.directPenTool = "lasso";
    this.closeDockPopover();
    this.refreshDockUI();
    this.bumpPdfInkVersion(pdfFile, { ink: false, images: true });
    await this.syncDirectInkOverlays();

    const inkCanvas = pageEl.querySelector("canvas.pdf-direct-ink-canvas");
    if (inkCanvas && typeof inkCanvas._selectPdfItems === "function") {
      inkCanvas._selectPdfItems(new Set(), new Set([imgIdx]));
    }
    this.scheduleSaveInk(pdfFile, { skipVersionBump: true });
    new Notice(`PDF p.${pageNumber} に画像を追加しました（4隅の○でサイズ変更可）`);
  }

  pushPdfUndo(pdfPath, pageNumber, strokes, images = [], texts = []) {
    this.directUndoStack.push({
      pdfPath,
      pageNumber,
      strokesSnapshot: (strokes || []).map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p })),
      })),
      imagesSnapshot: (images || []).map((im) => ({ ...im })),
      textsSnapshot: (texts || []).map((t) => ({ ...t })),
    });
    this.directRedoStack = [];
    if (this.directUndoStack.length > 35) {
      this.directUndoStack.shift();
    }
  }

  async syncDirectInkOverlays(overrideTarget = null) {
    const isOverride = !!(overrideTarget && overrideTarget.pdfFile && overrideTarget.root);
    const pdfFile = isOverride ? overrideTarget.pdfFile : this.getActivePdfFile();
    if (!pdfFile) return;

    const root = isOverride ? overrideTarget.root : this.getActivePdfRoot();
    if (!root || (isOverride && root.isConnected === false)) return;

    if (!isOverride) {
      if (
        (this._activePdfOverlayPath && this._activePdfOverlayPath !== pdfFile.path) ||
        (this.pdfZoomSettleTarget &&
          (this.pdfZoomSettleTarget.pdfFile?.path !== pdfFile.path ||
            this.pdfZoomSettleTarget.root !== root))
      ) {
        this.clearPdfZoomSettleTimer({ flush: true });
      }
      this._activePdfOverlayPath = pdfFile.path;
    }

    const inkData = this.inkCache.get(pdfFile.path) || (await this.loadInkData(pdfFile));
    if (!isOverride && this.getActivePdfFile()?.path !== pdfFile.path) return;
    if (root.isConnected === false) return;
    const pages = Array.from(root.querySelectorAll(".page[data-page-number]"));
    if (!pages.length) return;

    const syncStart = this.getPdfNow();
    const scrollBusy = isOverride ? false : this.isPdfScrollCurrentlyBusy(syncStart);
    if (!isOverride && !scrollBusy && this._pdfScrollDiagActive) {
      this.finishPdfScrollDiagSession();
    }
    const scrollDiag = !isOverride && scrollBusy ? this.ensureActivePdfScrollDiagSession() : null;
    const placeholderMaxPx = PDF_ACTIVE_PLACEHOLDER_SIZE * PDF_ACTIVE_PLACEHOLDER_SIZE;

    const scrollEl = this.getPdfScrollContainer(root, pages[0]);
    if (!isOverride && scrollEl) {
      this.attachPdfScrollListener(scrollEl);
    }
    const hasListener = isOverride
      ? !!scrollEl
      : !!this.observedScrollEl && this.observedScrollEl === scrollEl;
    const viewRect =
      hasListener && this.isConfirmedPdfScrollContainer(scrollEl)
        ? this.getPdfViewportRect(scrollEl)
        : null;
    const winH = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
    const centerViewRect =
      viewRect || (winH > 0 ? { top: 0, bottom: winH, height: winH } : null);
    const inViewportFlags = new Array(pages.length);
    const centerCandidates = [];
    for (let i = 0; i < pages.length; i++) {
      const pageEl = pages[i];
      const pr =
        typeof pageEl.getBoundingClientRect === "function"
          ? pageEl.getBoundingClientRect()
          : null;
      const inVp = this.isPdfPageInViewportRange(pageEl, viewRect, pr);
      inViewportFlags[i] = inVp;
      if (inVp && pageEl.clientWidth >= 20 && pageEl.clientHeight >= 20) {
        centerCandidates.push({
          pageEl,
          top: pr && Number.isFinite(pr.top) ? pr.top : 0,
          bottom: pr && Number.isFinite(pr.bottom) ? pr.bottom : pageEl.clientHeight || 0,
        });
      }
    }
    const currentPageEl = pickCurrentPdfPage(centerCandidates, centerViewRect)?.pageEl || null;

    const versions = this.getPdfInkVersions(pdfFile.path);
    const dynamicFeel = this.settings.dynamicStrokeFeel !== false ? 1 : 0;
    const tapeRevealed = this.tapeRevealed ? 1 : 0;
    let sawZoomResize = false;
    if (this._pdfRecentActive && this._pdfRecentActive.isConnected === false) {
      this._pdfRecentActive = null;
    }

    const viewer = this.isViewerMode();
    const renderQueue = [];
    let frameActiveFullCount = 0;
    let frameActiveFullPixels = 0;
    const trackActiveSample = (ac) => {
      if (!ac) return;
      const px = (ac.width || 0) * (ac.height || 0);
      if (px > placeholderMaxPx) {
        frameActiveFullCount++;
        frameActiveFullPixels += px;
      }
    };

    for (let i = 0; i < pages.length; i++) {
      const pageEl = pages[i];
      const pageNumber = pageEl.getAttribute("data-page-number");
      if (!pageNumber) continue;

      const cssW = pageEl.clientWidth;
      const cssH = pageEl.clientHeight;
      if (cssW < 20 || cssH < 20) continue;

      const pageImages = inkData.pageImages?.[pageNumber] || [];
      const pageStrokes = inkData.pages?.[pageNumber] || [];
      const pageTexts = inkData.texts?.[pageNumber] || [];
      const hasPageContent =
        pageStrokes.length > 0 || pageTexts.length > 0 || pageImages.length > 0;

      let imgCanvas = pageEl.querySelector("canvas.pdf-direct-img-canvas");
      let canvas = pageEl.querySelector("canvas.pdf-direct-ink-canvas");
      let activeCanvas = pageEl.querySelector("canvas.pdf-direct-active-canvas");

      // v0.10.0: 閲覧専用モードでは空ページに canvas 要素を新規作成しない。既存 canvas がある空ページは backing を 0 に落とす。
      if (viewer && !hasPageContent) {
        if (!imgCanvas && !canvas && !activeCanvas) {
          continue;
        }
        if (canvas) {
          canvas._pdfFile = pdfFile;
          canvas._pageNumber = pageNumber;
          if (canvas._pdfSelection) canvas._pdfSelection = null;
          if (canvas._selBarEl) {
            canvas._selBarEl.remove();
            canvas._selBarEl = null;
          }
        }
        if (imgCanvas) {
          imgCanvas._pdfFile = pdfFile;
          imgCanvas._pageNumber = pageNumber;
        }
        if (activeCanvas) {
          if (this._pdfRecentActive === activeCanvas && !activeCanvas._isDrawing) {
            this._pdfRecentActive = null;
          }
          this.applyCanvasInteractivity(activeCanvas);
        }
        const allowEmptyShrink = canShrinkPdfCanvasBacking(
          activeCanvas,
          this.fingerScroll,
          this.pdfZoomSettleTimer,
          scrollBusy
        );
        if (allowEmptyShrink) {
          if (activeCanvas && (activeCanvas.width > 0 || activeCanvas.height > 0)) {
            ensureCanvasBacking(activeCanvas, 0, 0);
          }
          if (canvas && (canvas.width > 0 || canvas.height > 0)) {
            ensureCanvasBacking(canvas, 0, 0);
            canvas._inkDirty = true;
            canvas._renderSig = null;
          }
          if (imgCanvas && (imgCanvas.width > 0 || imgCanvas.height > 0)) {
            ensureCanvasBacking(imgCanvas, 0, 0);
            imgCanvas._inkDirty = true;
            imgCanvas._renderSig = null;
          }
        }
        if (
          !this.pdfZoomSettleTimer &&
          canvas &&
          activeCanvas &&
          imgCanvas &&
          this.hasPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas)
        ) {
          this.clearPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas);
        }
        trackActiveSample(activeCanvas);
        continue;
      }

      if (!imgCanvas) {
        imgCanvas = document.createElement("canvas");
        imgCanvas.className = "pdf-direct-img-canvas";
        imgCanvas.width = 0;
        imgCanvas.height = 0;
        pageEl.appendChild(imgCanvas);
      }

      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "pdf-direct-ink-canvas";
        canvas.width = 0;
        canvas.height = 0;
        pageEl.appendChild(canvas);
      }

      if (!activeCanvas) {
        activeCanvas = document.createElement("canvas");
        activeCanvas.className = "pdf-direct-active-canvas";
        activeCanvas.width = 0;
        activeCanvas.height = 0;
        pageEl.appendChild(activeCanvas);
        canvas._activeCanvas = activeCanvas;
        activeCanvas._staticCanvas = canvas;
        if (!viewer) {
          this.bindDirectInkEvents(canvas, activeCanvas);
        }
      } else {
        canvas._activeCanvas = activeCanvas;
        activeCanvas._staticCanvas = canvas;
        if (!viewer && !activeCanvas._inkBound) {
          this.bindDirectInkEvents(canvas, activeCanvas);
        }
      }

      const pageRecycled =
        (canvas._pageNumber && canvas._pageNumber !== pageNumber) ||
        (canvas._pdfFile && canvas._pdfFile.path !== pdfFile.path);

      canvas._pdfFile = pdfFile;
      canvas._pageNumber = pageNumber;
      canvas._imgCanvas = imgCanvas;
      imgCanvas._pdfFile = pdfFile;
      imgCanvas._pageNumber = pageNumber;
      imgCanvas._staticCanvas = canvas;

      if (pageRecycled) {
        if (this.hasPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas)) {
          this.clearPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas);
        }
        if (canvas._pdfSelection) canvas._pdfSelection = null;
        if (canvas._selBarEl) {
          canvas._selBarEl.remove();
          canvas._selBarEl = null;
        }
        if (this._pdfRecentActive === activeCanvas && !activeCanvas._isDrawing) {
          this._pdfRecentActive = null;
        }
        if (activeCanvas && !activeCanvas._isDrawing && activeCanvas._cssW > 0) {
          this.renderPageActiveCanvas(activeCanvas);
        }
      }

      this.applyCanvasInteractivity(activeCanvas);

      // P1: 実効 dpr を 4,200,000 px 上限・下限 1.0 でキャップ
      const dpr = this.computePdfOverlayDpr(cssW, cssH);
      const imgVer = versions.imagesVersion;
      const inkVer = versions.inkVersion;
      const imgSig = `${pdfFile.path}|${pageNumber}|${cssW}|${cssH}|${dpr}|${imgVer}`;
      const inkSig = `${pdfFile.path}|${pageNumber}|${cssW}|${cssH}|${dpr}|${inkVer}|${dynamicFeel}|${tapeRevealed}`;

      const inViewportRange = inViewportFlags[i];

      // P4: スクロールコンテナから上下 1.5 画面分以上外れているページはリサイズ・描画をスキップ
      // v0.9.1 追補 / v0.9.4: 表示範囲外かつ直近・描画中・選択中でないページのみ active を 0×0 へ解放する（スクロール中は見送り）
      if (!activeCanvas._isDrawing && !inViewportRange) {
        if (
          imgCanvas._cssW !== cssW ||
          imgCanvas._cssH !== cssH ||
          imgCanvas._dpr !== dpr ||
          imgCanvas._renderSig !== imgSig
        ) {
          imgCanvas._inkDirty = true;
        }
        if (
          canvas._cssW !== cssW ||
          canvas._cssH !== cssH ||
          canvas._dpr !== dpr ||
          canvas._renderSig !== inkSig
        ) {
          canvas._inkDirty = true;
        }
        const offscreenBacking = decidePdfLayerBacking({
          isRecent: this._pdfRecentActive === activeCanvas,
          isDrawing: !!activeCanvas._isDrawing,
          hasSelection: !!canvas._pdfSelection,
          inViewportRange: false,
          isCurrent: false,
          scrollBusy,
          viewer,
          targetW: Math.max(1, Math.round(cssW * dpr)),
          targetH: Math.max(1, Math.round(cssH * dpr)),
        });
        const allowOffscreenShrink = canShrinkPdfCanvasBacking(
          activeCanvas,
          this.fingerScroll,
          this.pdfZoomSettleTimer,
          scrollBusy
        );
        if (
          offscreenBacking.active[0] === 0 &&
          offscreenBacking.active[1] === 0 &&
          (activeCanvas.width > 0 || activeCanvas.height > 0) &&
          allowOffscreenShrink
        ) {
          ensureCanvasBacking(activeCanvas, 0, 0);
        }
        // v0.10.0: 閲覧専用モードの画面外ページは ink/img canvas の backing も解放する（復帰時に再描画）
        if (viewer && allowOffscreenShrink) {
          if (canvas.width > 0 || canvas.height > 0) {
            ensureCanvasBacking(canvas, 0, 0);
            canvas._inkDirty = true;
            canvas._renderSig = null;
          }
          if (imgCanvas.width > 0 || imgCanvas.height > 0) {
            ensureCanvasBacking(imgCanvas, 0, 0);
            imgCanvas._inkDirty = true;
            imgCanvas._renderSig = null;
          }
        }
        if (
          !this.pdfZoomSettleTimer &&
          this.hasPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas)
        ) {
          this.clearPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas);
        }
        canvas._offscreenSkipped = true;
        trackActiveSample(activeCanvas);
        continue;
      }

      const prevCssW = canvas._cssW || 0;
      const prevCssH = canvas._cssH || 0;
      const hadPriorSize = prevCssW > 0 && prevCssH > 0;
      const wasOffscreenSkipped = !!canvas._offscreenSkipped;
      canvas._offscreenSkipped = false;

      const needResize =
        canvas._cssW !== cssW ||
        canvas._cssH !== cssH ||
        canvas._dpr !== dpr ||
        activeCanvas._cssW !== cssW ||
        activeCanvas._cssH !== cssH ||
        activeCanvas._dpr !== dpr ||
        imgCanvas._cssW !== cssW ||
        imgCanvas._cssH !== cssH ||
        imgCanvas._dpr !== dpr;

      let deferRender = false;
      if (needResize) {
        canvas._cssW = cssW;
        canvas._cssH = cssH;
        canvas._dpr = dpr;
        activeCanvas._cssW = cssW;
        activeCanvas._cssH = cssH;
        activeCanvas._dpr = dpr;
        imgCanvas._cssW = cssW;
        imgCanvas._cssH = cssH;
        imgCanvas._dpr = dpr;

        imgCanvas._renderSig = null;
        canvas._renderSig = null;
        imgCanvas._inkDirty = true;
        canvas._inkDirty = true;

        // P3: 既存ページのサイズ変更（ズーム等）またはズーム中なら静定まで描画保留
        if (
          !isOverride &&
          ((hadPriorSize && !wasOffscreenSkipped) || this.pdfZoomSettleTimer !== null)
        ) {
          deferRender = true;
          if (
            hadPriorSize &&
            !wasOffscreenSkipped &&
            !canvas._zoomBaseW &&
            prevCssW > 0 &&
            prevCssH > 0
          ) {
            canvas._zoomBaseW = prevCssW;
            canvas._zoomBaseH = prevCssH;
          }
          if (!sawZoomResize) {
            sawZoomResize = true;
            this.schedulePdfZoomSettle({ pdfFile, root });
          }
        }
      }

      // v0.9.2: ズーム静定待ち中は既存ビットマップを消さず CSS transform: scale で追従させ、
      // settle 再描画時に transform 解除＋新サイズ確保＋再描画を行う。
      const isZoomDeferring = deferRender || (!isOverride && this.pdfZoomSettleTimer !== null);
      if (isZoomDeferring) {
        if (canvas._zoomBaseW > 0 && canvas._zoomBaseH > 0) {
          this.schedulePdfOverlayZoomTransform(
            canvas,
            activeCanvas,
            imgCanvas,
            canvas._zoomBaseW,
            canvas._zoomBaseH,
            cssW,
            cssH
          );
        }
        if (needResize || imgCanvas._inkDirty || imgCanvas._renderSig !== imgSig) {
          imgCanvas._inkDirty = true;
        }
        if (needResize || canvas._inkDirty || canvas._renderSig !== inkSig) {
          canvas._inkDirty = true;
        }
        trackActiveSample(activeCanvas);
        continue;
      }

      if (this.hasPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas)) {
        this.clearPdfOverlayZoomTransform(canvas, activeCanvas, imgCanvas);
      }

      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      const isCurrent = pageEl === currentPageEl;
      const backing = decidePdfLayerBacking({
        strokes: pageStrokes,
        texts: pageTexts,
        images: pageImages,
        isRecent: this._pdfRecentActive === activeCanvas,
        isDrawing: !!activeCanvas._isDrawing,
        hasSelection: !!canvas._pdfSelection,
        inViewportRange,
        isCurrent,
        scrollBusy,
        viewer,
        targetW,
        targetH,
      });
      // v0.9.0 柱A / v0.9.4: 描画中・スクロール中・ズーム静定待ち中は縮小・解放を見送る
      const allowShrink = canShrinkPdfCanvasBacking(
        activeCanvas,
        this.fingerScroll,
        this.pdfZoomSettleTimer,
        scrollBusy
      );

      // v0.9.4: active の段階確保（中央・直近・描画中・選択中はフル、表示範囲内その他は 1×1 仮確保、スクロール中は新規フル確保なし・縮小見送り）
      const curActivePixels = (activeCanvas.width || 0) * (activeCanvas.height || 0);
      const targetActiveW = backing.active[0];
      const targetActiveH = backing.active[1];
      const targetActivePixels = targetActiveW * targetActiveH;
      if (targetActivePixels > placeholderMaxPx) {
        if (ensureCanvasBacking(activeCanvas, targetActiveW, targetActiveH)) {
          if (scrollDiag) {
            scrollDiag.allocCount++;
            scrollDiag.activeAllocCount++;
          }
        }
      } else if (targetActivePixels > 0) {
        if (curActivePixels === 0 || (curActivePixels > placeholderMaxPx && allowShrink)) {
          ensureCanvasBacking(activeCanvas, targetActiveW, targetActiveH);
        }
      } else if (curActivePixels > 0) {
        if (allowShrink) {
          ensureCanvasBacking(activeCanvas, 0, 0);
        }
      }
      trackActiveSample(activeCanvas);

      // P2 + v0.9.4: 実際の ink/img 描画が必要なページだけ描画予算キューへ積む
      const needImgAlloc =
        backing.img[0] > 0 &&
        backing.img[1] > 0 &&
        (imgCanvas.width !== backing.img[0] || imgCanvas.height !== backing.img[1]);
      const needInkAlloc =
        backing.ink[0] > 0 &&
        backing.ink[1] > 0 &&
        (canvas.width !== backing.ink[0] || canvas.height !== backing.ink[1]);
      const needImgRender =
        !!imgCanvas._inkDirty || imgCanvas._renderSig !== imgSig || needImgAlloc;
      const needInkRender =
        !!canvas._inkDirty || canvas._renderSig !== inkSig || needInkAlloc;

      if (!needImgRender && !needInkRender) {
        continue;
      }

      const hasImgWork =
        needImgAlloc ||
        (needImgRender && (pageImages.length > 0 || (imgCanvas.width > 0 && imgCanvas.height > 0)));
      const hasInkWork =
        needInkAlloc ||
        (needInkRender &&
          (pageStrokes.length > 0 ||
            pageTexts.length > 0 ||
            (canvas.width > 0 && canvas.height > 0)));

      if (!hasImgWork && !hasInkWork) {
        if (needImgRender) {
          imgCanvas._inkDirty = false;
          imgCanvas._renderSig = imgSig;
        }
        if (needInkRender) {
          canvas._inkDirty = false;
          canvas._renderSig = inkSig;
        }
        continue;
      }

      renderQueue.push({
        pageEl,
        pageNumber,
        cssW,
        cssH,
        dpr,
        imgCanvas,
        canvas,
        activeCanvas,
        pageImages,
        pageStrokes,
        pageTexts,
        backing,
        allowShrink,
        imgVer,
        inkVer,
        imgSig,
        inkSig,
        needImgRender,
        needInkRender,
      });
    }

    const renderBudget = scrollBusy ? PDF_SCROLL_RENDER_BUDGET_PAGES : Infinity;
    const { render: pagesToRender, deferred: deferredPages, needsNextFrame } =
      splitPdfRenderBudget(renderQueue, renderBudget);

    for (const item of deferredPages) {
      if (item.needImgRender) item.imgCanvas._inkDirty = true;
      if (item.needInkRender) item.canvas._inkDirty = true;
    }

    let scrollDiagRecorded = false;
    const recordScrollDiag = () => {
      if (!scrollDiag || scrollDiagRecorded) return;
      scrollDiagRecorded = true;
      const syncMs = Math.max(0, this.getPdfNow() - syncStart);
      scrollDiag.syncCount += 1;
      scrollDiag.totalMs += syncMs;
      if (syncMs > scrollDiag.maxMs) scrollDiag.maxMs = syncMs;
      if (frameActiveFullCount > scrollDiag.maxActiveFullCount) {
        scrollDiag.maxActiveFullCount = frameActiveFullCount;
      }
      if (frameActiveFullPixels > scrollDiag.maxActivePixels) {
        scrollDiag.maxActivePixels = frameActiveFullPixels;
      }
    };

    for (const item of pagesToRender) {
      const {
        pageEl,
        pageNumber,
        cssW,
        cssH,
        dpr,
        imgCanvas,
        canvas,
        activeCanvas,
        pageImages,
        pageStrokes,
        backing,
        allowShrink,
        imgVer,
        inkVer,
        imgSig,
        inkSig,
        needImgRender,
        needInkRender,
      } = item;

      let imgShrinkDeferred = false;
      let inkShrinkDeferred = false;

      if (backing.img[0] > 0 && backing.img[1] > 0) {
        if (ensureCanvasBacking(imgCanvas, backing.img[0], backing.img[1]) && scrollDiag) {
          scrollDiag.allocCount++;
        }
      } else if (imgCanvas.width > 0 || imgCanvas.height > 0) {
        if (allowShrink) {
          ensureCanvasBacking(imgCanvas, 0, 0);
        } else {
          imgShrinkDeferred = true;
        }
      }

      if (backing.ink[0] > 0 && backing.ink[1] > 0) {
        if (ensureCanvasBacking(canvas, backing.ink[0], backing.ink[1]) && scrollDiag) {
          scrollDiag.allocCount++;
        }
      } else if (canvas.width > 0 || canvas.height > 0) {
        if (allowShrink) {
          ensureCanvasBacking(canvas, 0, 0);
        } else {
          inkShrinkDeferred = true;
        }
      }

      if (needImgRender) {
        const imgPromise = this.renderPdfPageImages(imgCanvas, pageImages);
        if (imgPromise && typeof imgPromise.then === "function") {
          recordScrollDiag();
          await imgPromise;
          const curVersions = this.getPdfInkVersions(pdfFile.path);
          const curDynamicFeel = this.settings.dynamicStrokeFeel !== false ? 1 : 0;
          const curTapeRevealed = this.tapeRevealed ? 1 : 0;
          if (
            curVersions.imagesVersion !== imgVer ||
            curVersions.inkVersion !== inkVer ||
            canvas._pageNumber !== pageNumber ||
            imgCanvas._pageNumber !== pageNumber ||
            pageEl.getAttribute("data-page-number") !== pageNumber ||
            canvas._pdfFile !== pdfFile ||
            imgCanvas._pdfFile !== pdfFile ||
            pageEl.isConnected === false ||
            root.isConnected === false ||
            curTapeRevealed !== tapeRevealed ||
            curDynamicFeel !== dynamicFeel ||
            imgCanvas._cssW !== cssW ||
            imgCanvas._cssH !== cssH ||
            imgCanvas._dpr !== dpr ||
            canvas._cssW !== cssW ||
            canvas._cssH !== cssH ||
            canvas._dpr !== dpr ||
            (!isOverride && this.pdfZoomSettleTimer !== null) ||
            (!isOverride && this.getActivePdfFile()?.path !== pdfFile.path)
          ) {
            if (isOverride) {
              if (root.isConnected !== false) {
                requestAnimationFrame(() => this.syncDirectInkOverlays(overrideTarget));
              }
            } else {
              this.scheduleInkSync();
            }
            return;
          }
        }
        const curVersions = this.getPdfInkVersions(pdfFile.path);
        if (
          imgCanvas._cssW === cssW &&
          imgCanvas._cssH === cssH &&
          imgCanvas._dpr === dpr &&
          imgCanvas._pageNumber === pageNumber &&
          imgCanvas._pdfFile === pdfFile &&
          curVersions.imagesVersion === imgVer &&
          (isOverride || this.pdfZoomSettleTimer === null)
        ) {
          if (imgShrinkDeferred) {
            imgCanvas._inkDirty = true;
          } else {
            imgCanvas._inkDirty = false;
            imgCanvas._renderSig = imgSig;
          }
        }
      }

      if (needInkRender) {
        const curVersions = this.getPdfInkVersions(pdfFile.path);
        const curDynamicFeel = this.settings.dynamicStrokeFeel !== false ? 1 : 0;
        const curTapeRevealed = this.tapeRevealed ? 1 : 0;
        if (
          canvas._cssW === cssW &&
          canvas._cssH === cssH &&
          canvas._dpr === dpr &&
          canvas._pageNumber === pageNumber &&
          pageEl.getAttribute("data-page-number") === pageNumber &&
          canvas._pdfFile === pdfFile &&
          curVersions.inkVersion === inkVer &&
          curDynamicFeel === dynamicFeel &&
          curTapeRevealed === tapeRevealed &&
          (isOverride || this.pdfZoomSettleTimer === null)
        ) {
          if (!activeCanvas._isDrawing) {
            this.renderPageInkCanvas(canvas, pageStrokes);
          } else {
            this.renderPageInkCanvas(canvas, pageStrokes, { skipActiveSync: true });
          }
          if (inkShrinkDeferred) {
            canvas._inkDirty = true;
          } else {
            canvas._inkDirty = false;
            canvas._renderSig = inkSig;
          }
        }
      }
    }

    recordScrollDiag();
    if (needsNextFrame) {
      if (isOverride) {
        if (root.isConnected !== false) {
          requestAnimationFrame(() => this.syncDirectInkOverlays(overrideTarget));
        }
      } else {
        this.scheduleInkSync();
      }
    }
  }

  prepareCanvasForDraw(ctx, canvas, dpr, fallbackW = 1, fallbackH = 1) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(
      0,
      0,
      canvas.width ?? Math.ceil((fallbackW + 1) * dpr),
      canvas.height ?? Math.ceil((fallbackH + 1) * dpr)
    );
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  renderPdfPageImages(imgCanvas, images, allowReload = true) {
    if (!imgCanvas) return;
    const hasImages = Array.isArray(images) && images.length > 0;
    if (hasImages) {
      const [tw, th] = getCanvasTargetBackingSize(imgCanvas, imgCanvas._staticCanvas);
      if (tw > 0 && th > 0) {
        ensureCanvasBacking(imgCanvas, tw, th);
      }
    } else if (!imgCanvas.width || !imgCanvas.height) {
      return;
    }
    const ctx = imgCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = imgCanvas._dpr || window.devicePixelRatio || 1;
    const w = imgCanvas._cssW || imgCanvas.clientWidth || 1;
    const h = imgCanvas._cssH || imgCanvas.clientHeight || 1;

    this.prepareCanvasForDraw(ctx, imgCanvas, dpr, w, h);

    const missing = [];
    for (const imgObj of images || []) {
      const f = this.app.vault.getAbstractFileByPath(imgObj.path);
      if (!(f instanceof TFile)) continue;
      const cached = this.getCachedTemplateImageSync(f);
      if (cached) {
        ctx.drawImage(cached, imgObj.x * w, imgObj.y * h, imgObj.w * w, imgObj.h * h);
      } else {
        missing.push(f);
      }
    }

    if (missing.length > 0 && allowReload) {
      const snapPdfFile = imgCanvas._pdfFile || null;
      const snapPageNumber = imgCanvas._pageNumber || null;
      const snapCssW = imgCanvas._cssW;
      const snapCssH = imgCanvas._cssH;
      const snapDpr = imgCanvas._dpr;
      const snapImagesVersion = snapPdfFile?.path
        ? this.getPdfInkVersions(snapPdfFile.path).imagesVersion
        : null;
      return Promise.all(missing.map((f) => this.getTemplateImage(f).catch(() => null))).then(
        () => {
          if (imgCanvas.isConnected === false) return;
          if (snapPdfFile) {
            if (imgCanvas._pdfFile !== snapPdfFile) return;
            if (imgCanvas._pageNumber !== snapPageNumber) return;
            const livePageNum = imgCanvas.parentElement?.getAttribute?.("data-page-number");
            if (livePageNum && snapPageNumber && livePageNum !== snapPageNumber) return;
            if (
              imgCanvas._staticCanvas &&
              (imgCanvas._staticCanvas._pdfFile !== snapPdfFile ||
                imgCanvas._staticCanvas._pageNumber !== snapPageNumber)
            ) {
              return;
            }
            if (
              imgCanvas._cssW !== snapCssW ||
              imgCanvas._cssH !== snapCssH ||
              imgCanvas._dpr !== snapDpr
            ) {
              return;
            }
            const curImagesVersion = this.getPdfInkVersions(snapPdfFile.path).imagesVersion;
            if (curImagesVersion !== snapImagesVersion) return;
          }
          this.renderPdfPageImages(imgCanvas, images, false);
        }
      );
    }
  }

  async pluginGetTemplateImageSafe(f) {
    return await this.getTemplateImage(f);
  }

  // v0.7.5 T1: オーバーレイ canvas の pointer-events / touch-action を決める単一の決定関数。
  //  閲覧モード / 編集×スクロールモード: pointer-events:none + touch-action:auto（下層のネイティブスクロールへ透過）
  //  編集×描画モード: pointer-events:auto + touch-action:none（従来動作）
  getCanvasInteractivity() {
    if (this.isViewerMode()) {
      return {
        mode: this.inkMode,
        writing: false,
        pointerEvents: "none",
        touchAction: "auto",
      };
    }
    // v0.7.6: auto と draw は pointer-events:auto + touch-action:none、scroll は none + auto
    const writing = !!this.directWriteMode && this.inkMode !== "scroll";
    return {
      mode: this.inkMode,
      writing,
      pointerEvents: writing ? "auto" : "none",
      touchAction: writing ? "none" : "auto",
    };
  }

  applyCanvasInteractivity(canvas) {
    const want = this.getCanvasInteractivity();
    const wantWriting = want.writing;
    const wantPointerEvents = want.pointerEvents;
    const wantTouchAction = want.touchAction;
    if (canvas.style.pointerEvents !== wantPointerEvents) {
      canvas.style.pointerEvents = wantPointerEvents;
    }
    if (canvas.style.touchAction !== wantTouchAction) {
      canvas.style.touchAction = wantTouchAction;
    }
    if (canvas._wantWriting === wantWriting) return;
    canvas._wantWriting = wantWriting;
    if (!wantWriting) {
      canvas.removeClass("is-writing");
    } else {
      canvas.addClass("is-writing");
    }
  }

  updateAllInkCanvasInteractivity() {
    document
      .querySelectorAll("canvas.pdf-direct-active-canvas, canvas.md-direct-active-canvas")
      .forEach((c) => {
        this.applyCanvasInteractivity(c);
      });
    this.getActiveGoodNotesView()?.updateAllCanvasInteractivity();
  }

  renderPageInkCanvas(canvas, strokes, { skipActiveSync = false, texts = null } = {}) {
    if (!canvas) return;
    const strokeList = Array.isArray(strokes) ? strokes : [];
    const pageTexts =
      texts ??
      (canvas._pdfFile && canvas._pageNumber
        ? this.inkCache.get(canvas._pdfFile.path)?.texts?.[canvas._pageNumber] || []
        : []);
    const hasContent = strokeList.length > 0 || pageTexts.length > 0;
    if (hasContent) {
      const [tw, th] = getCanvasTargetBackingSize(canvas, canvas._activeCanvas);
      if (tw > 0 && th > 0) {
        ensureCanvasBacking(canvas, tw, th);
      }
    } else if (!canvas.width || !canvas.height) {
      if (!skipActiveSync && canvas._activeCanvas) {
        this.renderPageActiveCanvas(canvas._activeCanvas);
      }
      return;
    }
    const ctx = get2dContext(canvas, false);
    if (!ctx) return;
    const dpr = canvas._dpr || window.devicePixelRatio || 1;
    const w = canvas._cssW || canvas.clientWidth || 1;
    const h = canvas._cssH || canvas.clientHeight || 1;

    this.prepareCanvasForDraw(ctx, canvas, dpr, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;
    const dynamicFeel = this.settings.dynamicStrokeFeel !== false;
    const tapeRevealed = !!this.tapeRevealed;

    for (const s of strokeList) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), {
        showEndpointHandle: false,
        dynamicFeel,
        tapeRevealed,
      });
    }
    drawTextsCommon(ctx, pageTexts, w, h);
    if (!skipActiveSync && canvas._activeCanvas) {
      this.renderPageActiveCanvas(canvas._activeCanvas);
    }
  }

  renderPageActiveCanvas(
    activeCanvas,
    {
      activeStroke = null,
      predictedPoints = null,
      lassoPts = null,
      eraserCursor = null,
      shapePreview = null,
      laserPts = null,
    } = {}
  ) {
    if (!activeCanvas) return;
    const staticCanvas = activeCanvas._staticCanvas;
    const hasContent = Boolean(
      activeStroke ||
        shapePreview ||
        (lassoPts && lassoPts.length > 1) ||
        eraserCursor ||
        (laserPts && laserPts.length > 0) ||
        staticCanvas?._pdfSelection?.boundsNorm
    );
    if (hasContent) {
      const [tw, th] = getCanvasTargetBackingSize(activeCanvas, staticCanvas);
      if (tw > 0 && th > 0) {
        ensureCanvasBacking(activeCanvas, tw, th);
      }
    } else if (
      !activeCanvas.width ||
      !activeCanvas.height ||
      activeCanvas.width * activeCanvas.height <=
        PDF_ACTIVE_PLACEHOLDER_SIZE * PDF_ACTIVE_PLACEHOLDER_SIZE
    ) {
      return;
    }
    const ctx = get2dContext(activeCanvas, true);
    if (!ctx) return;
    const dpr = activeCanvas._dpr || staticCanvas?._dpr || window.devicePixelRatio || 1;
    const w =
      activeCanvas._cssW || staticCanvas?._cssW || activeCanvas.clientWidth || 1;
    const h =
      activeCanvas._cssH || staticCanvas?._cssH || activeCanvas.clientHeight || 1;

    this.prepareCanvasForDraw(ctx, activeCanvas, dpr, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;
    const tapeRevealed = !!this.tapeRevealed;

    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: true,
          predictedPoints,
          dynamicFeel: this.settings.dynamicStrokeFeel !== false,
          tapeRevealed,
        }
      );
    }
    if (shapePreview) {
      drawStrokePathCommon(
        ctx,
        shapePreview,
        mapX,
        mapY,
        Math.max(1, (shapePreview.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: false,
          dynamicFeel: false,
          tapeRevealed,
        }
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (eraserCursor) {
      drawEraserCursor(ctx, eraserCursor.x * w, eraserCursor.y * h, eraserCursor.radiusPx);
    }
    if (laserPts && laserPts.length > 0) {
      drawLaserPointer(ctx, laserPts, mapX, mapY);
    }
    if (staticCanvas?._pdfSelection?.boundsNorm) {
      const b = staticCanvas._pdfSelection.boundsNorm;
      drawSelectionRectAndHandles(ctx, {
        x: b.minX * w,
        y: b.minY * h,
        w: Math.max(16, (b.maxX - b.minX) * w),
        h: Math.max(16, (b.maxY - b.minY) * h),
      });
    }
  }

  isPdfActiveCanvasInViewportRange(activeCanvas) {
    if (!activeCanvas || activeCanvas.isConnected === false) return false;
    const pageEl = activeCanvas.closest?.(".page") || activeCanvas.parentElement || null;
    if (!pageEl || pageEl.isConnected === false) return false;
    const root = this.getActivePdfRoot?.() || null;
    const scrollEl = root ? this.getPdfScrollContainer?.(root, pageEl) : null;
    const viewRect =
      scrollEl && this.isConfirmedPdfScrollContainer?.(scrollEl)
        ? this.getPdfViewportRect?.(scrollEl)
        : null;
    return this.isPdfPageInViewportRange(pageEl, viewRect);
  }

  // v0.9.0 柱A / v0.9.1 追補: ペン着地時に active（および必要なら ink）を同期確保し、
  // 表示範囲外かつ非使用の旧直近ページのみ 0×0 へ解放する
  activatePdfActiveCanvas(activeCanvas, { ensureInk = false } = {}) {
    if (!activeCanvas) return;
    const staticCanvas = activeCanvas._staticCanvas || null;
    const prev = this._pdfRecentActive;
    if (prev && prev !== activeCanvas) {
      if (
        !prev._isDrawing &&
        !prev._staticCanvas?._pdfSelection &&
        !this.isPdfActiveCanvasInViewportRange(prev)
      ) {
        ensureCanvasBacking(prev, 0, 0);
      }
    }
    this._pdfRecentActive = activeCanvas;

    const [tw, th] = getCanvasTargetBackingSize(activeCanvas, staticCanvas);
    if (tw > 0 && th > 0) {
      ensureCanvasBacking(activeCanvas, tw, th);
      if (ensureInk && staticCanvas) {
        ensureCanvasBacking(staticCanvas, tw, th);
      }
    }
  }

  bindDirectInkEvents(canvas, activeCanvas) {
    if (!activeCanvas || activeCanvas._inkBound) return;
    attachStylusScrollGuard(activeCanvas, this);

    const sampler = createPointerSampler();
    let activeStroke = null;
    let predictedPoints = null;
    let activePointerId = null;
    let activePointerType = "";
    let activePointerActivityAt = 0;
    let erasedSomething = false;
    let eraserCursor = null;
    let lassoPts = null;
    let shapeOrigin = null;
    let shapePreview = null;
    let laserPts = null;
    let textTapStart = null;
    let dragMode = null;
    let dragLastPt = null;
    let resizeStartBounds = null;
    let resizeSnapshot = null;
    let strokeRedoSnapshot = null;
    let activeRafId = null;

    const cancelActiveRaf = () => {
      if (activeRafId !== null) {
        cancelAnimationFrame(activeRafId);
        activeRafId = null;
      }
    };

    const flushActiveLayer = () => {
      cancelActiveRaf();
      this.renderPageActiveCanvas(activeCanvas, {
        activeStroke,
        predictedPoints,
        lassoPts,
        eraserCursor,
        shapePreview,
        laserPts,
      });
    };

    const scheduleActiveLayer = () => {
      if (activeRafId !== null) return;
      activeRafId = requestAnimationFrame(() => {
        activeRafId = null;
        this.renderPageActiveCanvas(activeCanvas, {
          activeStroke,
          predictedPoints,
          lassoPts,
          eraserCursor,
          shapePreview,
          laserPts,
        });
      });
    };

    // v0.9.6: PDF 消しゴム / 選択移動・リサイズの描画を rAF に集約（データ変更は同期、rAF内で getPageInfo を読み直す）
    let pendingInkImages = false;
    let pendingInkBar = false;
    const inkRenderer = createCoalescedRenderer(
      (cb) => requestAnimationFrame(cb),
      (id) => cancelAnimationFrame(id),
      () => {
        const needImages = pendingInkImages;
        const needBar = pendingInkBar;
        pendingInkImages = false;
        pendingInkBar = false;
        const cur = getPageInfo();
        if (!cur) return;
        this.renderPageInkCanvas(canvas, cur.strokes, { skipActiveSync: true });
        if (needImages && canvas._pdfSelection && canvas._pdfSelection.imageIndices.size > 0) {
          this.renderPdfPageImages(canvas._imgCanvas, cur.images);
        }
        if (needBar) {
          positionPdfBar();
        }
        flushActiveLayer();
      }
    );

    const cancelInkRender = () => {
      pendingInkImages = false;
      pendingInkBar = false;
      return inkRenderer.cancel();
    };

    const flushInkRender = () => inkRenderer.flush();

    const scheduleInkRender = ({ images = false, bar = false } = {}) => {
      if (images) pendingInkImages = true;
      if (bar) pendingInkBar = true;
      cancelActiveRaf();
      inkRenderer.schedule();
    };

    attachMultiTouchTapGestures(activeCanvas, this, {
      isPenDrawing: () =>
        activePointerType === "pen" &&
        (activePointerId !== null ||
          !!(activeStroke || shapeOrigin || lassoPts || laserPts || eraserCursor || erasedSomething)),
      onUndo: () => this.undoDirectInk(),
      onRedo: () => this.redoDirectInk(),
    });

    const mapSampleToNorm = (rect, clientX, clientY, p = 0.5) => ({
      x: Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1))),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / (rect.height || 1))),
      p,
    });

    const getPageInfo = () => {
      const pdfFile = canvas._pdfFile;
      const pageNumber = canvas._pageNumber;
      if (!pdfFile || !pageNumber) return null;
      let data = this.inkCache.get(pdfFile.path);
      if (!data) {
        data = { version: 1, pages: {}, pageImages: {}, texts: {} };
        this.inkCache.set(pdfFile.path, data);
      }
      if (!data.pages[pageNumber]) data.pages[pageNumber] = [];
      if (!data.pageImages) data.pageImages = {};
      if (!data.pageImages[pageNumber]) data.pageImages[pageNumber] = [];
      if (!data.texts) data.texts = {};
      if (!data.texts[pageNumber]) data.texts[pageNumber] = [];
      return {
        pdfFile,
        pageNumber,
        data,
        strokes: data.pages[pageNumber],
        images: data.pageImages[pageNumber],
        texts: data.texts[pageNumber],
      };
    };

    const computeBounds = (info, strokeIndices, imageIndices, textIndices = new Set()) => {
      const w = canvas._cssW || activeCanvas.clientWidth || 600;
      const h = canvas._cssH || activeCanvas.clientHeight || 840;
      const measureCtx = getScratchMeasureCtx();
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      strokeIndices.forEach((idx) => {
        const s = info.strokes[idx];
        if (!s) return;
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      });
      imageIndices.forEach((idx) => {
        const im = info.images[idx];
        if (!im) return;
        if (im.x < minX) minX = im.x;
        if (im.y < minY) minY = im.y;
        if (im.x + im.w > maxX) maxX = im.x + im.w;
        if (im.y + im.h > maxY) maxY = im.y + im.h;
      });
      textIndices.forEach((idx) => {
        const t = info.texts[idx];
        if (!t) return;
        const tb = computeTextBoxNorm(measureCtx, t, w, h);
        if (tb.minX < minX) minX = tb.minX;
        if (tb.minY < minY) minY = tb.minY;
        if (tb.maxX > maxX) maxX = tb.maxX;
        if (tb.maxY > maxY) maxY = tb.maxY;
      });
      if (!isFinite(minX)) return null;
      return {
        minX: Math.max(0, minX - 0.015),
        minY: Math.max(0, minY - 0.012),
        maxX: Math.min(1, maxX + 0.015),
        maxY: Math.min(1, maxY + 0.012),
      };
    };

    const clearCanvasSelection = () => {
      canvas._pdfSelection = null;
      if (canvas._selBarEl) {
        canvas._selBarEl.remove();
        canvas._selBarEl = null;
      }
    };

    const positionPdfBar = () => {
      if (!canvas._pdfSelection || !canvas._selBarEl) return;
      const w = canvas._cssW || canvas.clientWidth || 400;
      const h = canvas._cssH || canvas.clientHeight || 500;
      const b = canvas._pdfSelection.boundsNorm;
      positionBarNearBox(
        canvas._selBarEl,
        { x: b.minX * w, y: b.minY * h, w: (b.maxX - b.minX) * w, h: (b.maxY - b.minY) * h },
        w,
        h
      );
    };

    const showCanvasSelection = (strokeIndices, imageIndices, textIndices = new Set()) => {
      const info = getPageInfo();
      if (!info) return;
      clearCanvasSelection();
      const boundsNorm = computeBounds(info, strokeIndices, imageIndices, textIndices);
      if (!boundsNorm) return;
      canvas._pdfSelection = { strokeIndices, imageIndices, textIndices, boundsNorm };

      const pageEl = canvas.parentElement;
      if (pageEl) {
        const copySel = () => {
          const cur = getPageInfo();
          if (!cur || !canvas._pdfSelection) return;
          const b = canvas._pdfSelection.boundsNorm;
          const strokes = [];
          canvas._pdfSelection.strokeIndices.forEach((idx) => {
            const s = cur.strokes[idx];
            if (s) {
              strokes.push({
                ...s,
                points: s.points.map((p) => ({ ...p, x: p.x - b.minX, y: p.y - b.minY })),
              });
            }
          });
          const images = [];
          canvas._pdfSelection.imageIndices.forEach((idx) => {
            const im = cur.images[idx];
            if (im) images.push({ ...im, x: im.x - b.minX, y: im.y - b.minY });
          });
          const texts = [];
          (canvas._pdfSelection.textIndices || new Set()).forEach((idx) => {
            const t = cur.texts[idx];
            if (t) texts.push({ ...t, x: t.x - b.minX, y: t.y - b.minY });
          });
          this.lassoClipboard = { type: "selection", strokes, images, texts };
        };

        const deleteSel = () => {
          const cur = getPageInfo();
          if (!cur || !canvas._pdfSelection) return;
          this.pushPdfUndo(cur.pdfFile.path, cur.pageNumber, cur.strokes, cur.images, cur.texts);
          cur.data.pages[cur.pageNumber] = cur.strokes.filter(
            (_, idx) => !canvas._pdfSelection.strokeIndices.has(idx)
          );
          cur.data.pageImages[cur.pageNumber] = cur.images.filter(
            (_, idx) => !canvas._pdfSelection.imageIndices.has(idx)
          );
          cur.data.texts[cur.pageNumber] = cur.texts.filter(
            (_, idx) => !(canvas._pdfSelection.textIndices || new Set()).has(idx)
          );
          clearCanvasSelection();
          this.renderPdfPageImages(canvas._imgCanvas, cur.data.pageImages[cur.pageNumber]);
          this.renderPageInkCanvas(canvas, cur.data.pages[cur.pageNumber]);
          this.scheduleSaveInk(cur.pdfFile);
        };

        const canEditSingleText =
          textIndices.size === 1 && strokeIndices.size === 0 && imageIndices.size === 0;
        const singleTextIdx = canEditSingleText ? Array.from(textIndices)[0] : -1;

        canvas._selBarEl = createGoodNotesSelectionBar(pageEl, {
          plugin: this,
          hasStrokes: strokeIndices.size > 0,
          hasImages: imageIndices.size > 0,
          hasTexts: textIndices.size > 0,
          onScaleFactor: (factor) => {
            const cur = getPageInfo();
            if (!cur || !canvas._pdfSelection) return;
            const b = canvas._pdfSelection.boundsNorm;
            const cx = (b.minX + b.maxX) / 2;
            const cy = (b.minY + b.maxY) / 2;
            this.pushPdfUndo(cur.pdfFile.path, cur.pageNumber, cur.strokes, cur.images, cur.texts);
            canvas._pdfSelection.strokeIndices.forEach((idx) => {
              const s = cur.strokes[idx];
              if (!s) return;
              s.points.forEach((p) => {
                p.x = cx + (p.x - cx) * factor;
                p.y = cy + (p.y - cy) * factor;
              });
              s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
            });
            canvas._pdfSelection.imageIndices.forEach((idx) => {
              const im = cur.images[idx];
              if (!im) return;
              im.x = cx + (im.x - cx) * factor;
              im.y = cy + (im.y - cy) * factor;
              im.w = Math.max(0.04, im.w * factor);
              im.h = Math.max(0.04, im.h * factor);
            });
            (canvas._pdfSelection.textIndices || new Set()).forEach((idx) => {
              const t = cur.texts[idx];
              if (!t) return;
              t.x = cx + (t.x - cx) * factor;
              t.y = cy + (t.y - cy) * factor;
              t.sizeNorm = Math.min(0.15, Math.max(0.01, (t.sizeNorm || 0.026) * factor));
            });
            const nextB = computeBounds(
              cur,
              canvas._pdfSelection.strokeIndices,
              canvas._pdfSelection.imageIndices,
              canvas._pdfSelection.textIndices || new Set()
            );
            if (nextB) canvas._pdfSelection.boundsNorm = nextB;
            this.renderPdfPageImages(canvas._imgCanvas, cur.images);
            this.renderPageInkCanvas(canvas, cur.strokes);
            positionPdfBar();
            this.scheduleSaveInk(cur.pdfFile);
          },
          onStrokeWidthFactor: (factor) => {
            const cur = getPageInfo();
            if (!cur || !canvas._pdfSelection) return;
            this.pushPdfUndo(cur.pdfFile.path, cur.pageNumber, cur.strokes, cur.images, cur.texts);
            canvas._pdfSelection.strokeIndices.forEach((idx) => {
              const s = cur.strokes[idx];
              if (s) s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
            });
            this.renderPageInkCanvas(canvas, cur.strokes);
            this.scheduleSaveInk(cur.pdfFile, { images: false });
          },
          onRecolor: (color) => {
            const cur = getPageInfo();
            if (!cur || !canvas._pdfSelection) return;
            this.pushPdfUndo(cur.pdfFile.path, cur.pageNumber, cur.strokes, cur.images, cur.texts);
            canvas._pdfSelection.strokeIndices.forEach((idx) => {
              if (cur.strokes[idx]) cur.strokes[idx].color = color;
            });
            (canvas._pdfSelection.textIndices || new Set()).forEach((idx) => {
              if (cur.texts[idx]) cur.texts[idx].color = color;
            });
            this.renderPageInkCanvas(canvas, cur.strokes);
            this.scheduleSaveInk(cur.pdfFile, { images: false });
          },
          onEditText: canEditSingleText
            ? () => {
                const cur = getPageInfo();
                const existing = cur?.texts?.[singleTextIdx];
                if (!cur || !existing) return;
                new TextBoxModal(this.app, this, {
                  initialText: existing.text,
                  initialColor: existing.color,
                  initialSizeNorm: existing.sizeNorm,
                  isEdit: true,
                  onConfirm: ({ text, color, sizeNorm }) => {
                    this.pushPdfUndo(
                      cur.pdfFile.path,
                      cur.pageNumber,
                      cur.strokes,
                      cur.images,
                      cur.texts
                    );
                    existing.text = text;
                    existing.color = color;
                    existing.sizeNorm = sizeNorm;
                    const nextB = computeBounds(
                      cur,
                      strokeIndices,
                      imageIndices,
                      textIndices
                    );
                    if (nextB && canvas._pdfSelection) {
                      canvas._pdfSelection.boundsNorm = nextB;
                    }
                    this.renderPageInkCanvas(canvas, cur.strokes);
                    positionPdfBar();
                    this.scheduleSaveInk(cur.pdfFile, { images: false });
                  },
                }).open();
              }
            : null,
          onTranscribe: async () => {
            const cur = getPageInfo();
            if (!cur || !canvas._pdfSelection) return;
            const w = canvas._cssW || activeCanvas.clientWidth || 600;
            const h = canvas._cssH || activeCanvas.clientHeight || 840;
            const b = canvas._pdfSelection.boundsNorm;
            const strokes = Array.from(canvas._pdfSelection.strokeIndices)
              .map((i) => cur.strokes[i])
              .filter(Boolean);
            const images = Array.from(canvas._pdfSelection.imageIndices)
              .map((i) => cur.images[i])
              .filter(Boolean);
            const texts = Array.from(canvas._pdfSelection.textIndices || new Set())
              .map((i) => cur.texts[i])
              .filter(Boolean);
            await this.transcribeSelectionItems({
              strokes,
              images,
              texts,
              boundsPx: {
                minX: b.minX * w,
                minY: b.minY * h,
                maxX: b.maxX * w,
                maxY: b.maxY * h,
              },
              pageW: w,
              pageH: h,
              isMd: false,
            });
          },
          onCopy: () => {
            copySel();
            new Notice("コピーしました（「投げ縄」メニューから貼り付けできます）");
          },
          onCut: () => {
            copySel();
            deleteSel();
            new Notice("切り取りました");
          },
          onDuplicate: () => {
            copySel();
            this.pasteClipboardToPdfPage(canvas, 0.03, 0.03);
          },
          onDelete: deleteSel,
          onClose: () => {
            const cur = getPageInfo();
            clearCanvasSelection();
            if (cur) this.renderPageInkCanvas(canvas, cur.strokes);
          },
        });
        canvas._selBarEl._reposition = positionPdfBar;
        positionPdfBar();
        requestAnimationFrame(positionPdfBar);
      }
      this.renderPageInkCanvas(canvas, info.strokes);
    };

    canvas._selectPdfItems = showCanvasSelection;

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const h = canvas._cssH || activeCanvas.clientHeight || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, h);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        predictedPoints = null;
        flushActiveLayer();
      },
    });

    const eraseNear = (info, normPt) => {
      const w = canvas._cssW || activeCanvas.clientWidth || 1;
      const h = canvas._cssH || activeCanvas.clientHeight || 1;
      const radius = 14 * (this.eraserSizeScale || 1);
      eraserCursor = { x: normPt.x, y: normPt.y, radiusPx: radius };
      const res = applyEraserToStrokes(info.strokes, normPt.x, normPt.y, radius, w, h, {
        mode: this.eraserMode,
        highlighterOnly: this.eraserHighlighterOnly,
      });
      if (res.changed) {
        info.data.pages[info.pageNumber] = res.strokes;
        info.strokes = res.strokes;
        erasedSomething = true;
        scheduleInkRender();
      } else if (!inkRenderer.isPending()) {
        scheduleActiveLayer();
      }
    };

    activeCanvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length >= 2) {
          if (dragMode) {
            cancelInkRender();
            const wasTouchDrag = activePointerType === "touch";
            dragMode = null;
            dragLastPt = null;
            resizeStartBounds = null;
            resizeSnapshot = null;
            activePointerId = null;
            activePointerType = "";
            activePointerActivityAt = 0;
            activeCanvas._isDrawing = false;
            sampler.reset();
            if (wasTouchDrag) {
              if (this.directUndoStack.length > 0) {
                const popped = this.directUndoStack.pop();
                const info = getPageInfo();
                if (
                  popped &&
                  info &&
                  info.pdfFile.path === popped.pdfPath &&
                  info.pageNumber === popped.pageNumber
                ) {
                  info.data.pages[info.pageNumber] = popped.strokesSnapshot;
                  if (!info.data.pageImages) info.data.pageImages = {};
                  info.data.pageImages[info.pageNumber] = popped.imagesSnapshot || [];
                  if (!info.data.texts) info.data.texts = {};
                  info.data.texts[info.pageNumber] = popped.textsSnapshot || [];
                  if (canvas._pdfSelection) {
                    const nextB = computeBounds(
                      getPageInfo(),
                      canvas._pdfSelection.strokeIndices,
                      canvas._pdfSelection.imageIndices,
                      canvas._pdfSelection.textIndices || new Set()
                    );
                    if (nextB) canvas._pdfSelection.boundsNorm = nextB;
                  }
                  this.renderPdfPageImages(canvas._imgCanvas, info.data.pageImages[info.pageNumber]);
                  this.renderPageInkCanvas(canvas, info.data.pages[info.pageNumber]);
                  positionPdfBar();
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.directRedoStack = strokeRedoSnapshot;
              }
              activeCanvas._touchActionUnrolled = false;
              activeCanvas._multiTapRolledBack = Date.now();
            }
            strokeRedoSnapshot = null;
          } else if (
            activePointerType === "touch" &&
            ((activeStroke && activeStroke.points.length <= 4) ||
              shapeOrigin ||
              lassoPts ||
              laserPts ||
              textTapStart ||
              erasedSomething ||
              eraserCursor)
          ) {
            const wasErased = erasedSomething;
            const hadUndo = !!(activeStroke || shapeOrigin || erasedSomething || eraserCursor);
            cancelInkRender();
            straightener.end();
            activeStroke = null;
            shapeOrigin = null;
            shapePreview = null;
            lassoPts = null;
            laserPts = null;
            textTapStart = null;
            erasedSomething = false;
            eraserCursor = null;
            predictedPoints = null;
            activePointerId = null;
            activePointerType = "";
            activePointerActivityAt = 0;
            activeCanvas._isDrawing = false;
            sampler.reset();
            if (hadUndo) {
              if (this.directUndoStack.length > 0) {
                const popped = this.directUndoStack.pop();
                if (wasErased && popped) {
                  const info = getPageInfo();
                  if (
                    info &&
                    info.pdfFile.path === popped.pdfPath &&
                    info.pageNumber === popped.pageNumber
                  ) {
                    info.data.pages[info.pageNumber] = popped.strokesSnapshot;
                    this.renderPageInkCanvas(canvas, popped.strokesSnapshot, {
                      skipActiveSync: true,
                    });
                  }
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.directRedoStack = strokeRedoSnapshot;
              }
            }
            strokeRedoSnapshot = null;
            activeCanvas._touchActionUnrolled = false;
            activeCanvas._multiTapRolledBack = Date.now();
            flushActiveLayer();
          }
        }
      },
      { passive: true }
    );

    const onPdfPointerDown = (e) => {
      const handledSet = this.getHandledPdfPointerDownSet();
      if (e && typeof e === "object") {
        if (handledSet.has(e)) return;
        handledSet.add(e);
      }
      if (!this.directWriteMode) {
        this.lastHandlerDiag = this.formatHandlerDiag("pdf", "早期終了:編集OFF", e);
        return;
      }
      if (activePointerId !== null) {
        const now = this.getPdfNow();
        if (
          activePointerActivityAt > 0 &&
          now - activePointerActivityAt >= PDF_ACTIVE_POINTER_STALE_MS
        ) {
          activePointerId = null;
          activePointerType = "";
          activePointerActivityAt = 0;
          activeCanvas._isDrawing = false;
          if (!activeCanvas._multiTouchActive) {
            activeCanvas._touchActionUnrolled = false;
          }
          cancelActiveRaf();
          cancelInkRender();
          sampler.reset();
          straightener.end();
          activeStroke = null;
          predictedPoints = null;
          eraserCursor = null;
          erasedSomething = false;
          lassoPts = null;
          shapeOrigin = null;
          shapePreview = null;
          laserPts = null;
          textTapStart = null;
          dragMode = null;
          dragLastPt = null;
          resizeStartBounds = null;
          resizeSnapshot = null;
          strokeRedoSnapshot = null;
          flushActiveLayer();
          this.fingerScroll?.recordRecovery?.("stale_active_pointer", now);
        } else {
          this.lastHandlerDiag = this.formatHandlerDiag("pdf", "早期終了:描画中ポインタあり", e);
          return;
        }
      }

      const info = getPageInfo();
      if (!info) {
        this.lastHandlerDiag = this.formatHandlerDiag("pdf", "早期終了:ページ情報なし", e);
        return;
      }

      if (canvas._pdfSelection?.boundsNorm) {
        if (this.hasPdfOverlayZoomTransform(canvas, activeCanvas, canvas._imgCanvas)) {
          this.clearPdfOverlayZoomTransform(canvas, activeCanvas, canvas._imgCanvas);
        }
        const rect = activeCanvas.getBoundingClientRect();
        const wHit = canvas._cssW || rect.width || 1;
        const hHit = canvas._cssH || rect.height || 1;
        const hitPt = mapSampleToNorm(rect, e.clientX, e.clientY, 0.5);
        const b = canvas._pdfSelection.boundsNorm;
        const hit = hitTestSelectionBox(
          {
            x: b.minX * wHit,
            y: b.minY * hHit,
            w: (b.maxX - b.minX) * wHit,
            h: (b.maxY - b.minY) * hHit,
          },
          hitPt.x * wHit,
          hitPt.y * hHit
        );
        if (hit) {
          this.lastHandlerDiag = this.formatHandlerDiag("pdf", "選択ボックス操作", e);
          this.closeDockPopover();
          e.preventDefault();
          e.stopPropagation();
          try {
            activeCanvas.setPointerCapture(e.pointerId);
          } catch (_) {}
          const startSample = sampler.begin(e, activeCanvas);
          const pt = mapSampleToNorm(
            startSample.rect,
            startSample.clientX,
            startSample.clientY,
            startSample.p
          );
          activePointerId = e.pointerId;
          activePointerType = e.pointerType || "";
          activePointerActivityAt = this.getPdfNow();
          activeCanvas._isDrawing = true;
          this.activatePdfActiveCanvas(activeCanvas);
          if (activePointerType === "touch") {
            activeCanvas._touchActionUnrolled = true;
            activeCanvas._multiTapRolledBack = 0;
          }

          if (hit === "move") {
            dragMode = "move";
            dragLastPt = pt;
            strokeRedoSnapshot = this.directRedoStack.slice();
            this.pushPdfUndo(info.pdfFile.path, info.pageNumber, info.strokes, info.images, info.texts);
            return;
          }
          dragMode = hit;
          resizeStartBounds = { ...b };
          strokeRedoSnapshot = this.directRedoStack.slice();
          this.pushPdfUndo(info.pdfFile.path, info.pageNumber, info.strokes, info.images, info.texts);
          resizeSnapshot = { strokes: new Map(), images: new Map(), texts: new Map() };
          canvas._pdfSelection.strokeIndices.forEach((idx) => {
            const s = info.strokes[idx];
            if (s) {
              resizeSnapshot.strokes.set(idx, {
                widthNorm: s.widthNorm || 0.0032,
                points: s.points.map((p) => ({ ...p })),
              });
            }
          });
          canvas._pdfSelection.imageIndices.forEach((idx) => {
            const im = info.images[idx];
            if (im) resizeSnapshot.images.set(idx, { ...im });
          });
          (canvas._pdfSelection.textIndices || new Set()).forEach((idx) => {
            const t = info.texts[idx];
            if (t) resizeSnapshot.texts.set(idx, { ...t });
          });
          return;
        }
      }

      // v0.7.6: オートモードの指スクロール候補（引き受けたら描画処理へ進まない）
      this.lastHandlerDiag = this.formatHandlerDiag("pdf", "claim到達", e);
      if (this.fingerScroll?.claim(e, activeCanvas, "pdf", { strokeActive: activePointerId !== null })) {
        this.noteInkDiagDown(e, "PDF", false, "指スクロール候補（自動モード）");
        return;
      }
      if (e.isPrimary === false && activePointerId !== null) {
        this.noteInkDiagDown(e, "PDF", false, "描画中の2本目の接触を破棄");
        return;
      }
      if (!this.shouldAcceptInkPointer(e)) {
        this.noteInkDiagDown(e, "PDF", false, this.describeInkGateReject(e));
        return;
      }
      const hadZoomTransform = this.hasPdfOverlayZoomTransform(
        canvas,
        activeCanvas,
        canvas._imgCanvas
      );
      if (hadZoomTransform) {
        this.clearPdfOverlayZoomTransform(canvas, activeCanvas, canvas._imgCanvas);
      }
      this.noteInkDiagDown(e, "PDF", true, "受理");
      this.activatePdfActiveCanvas(activeCanvas, {
        ensureInk: this.directPenTool === "pen" || this.directPenTool === "shape",
      });
      if (
        hadZoomTransform &&
        canvas._inkDirty &&
        (info.strokes.length > 0 || info.texts.length > 0)
      ) {
        this.renderPageInkCanvas(canvas, info.strokes, { skipActiveSync: true });
      }

      this.closeDockPopover();
      // v0.7.5 T2: テキストツールのタップでは preventDefault を呼ばない（iOS のキーボード起動を妨げない）
      if (this.directPenTool !== "text") e.preventDefault();
      e.stopPropagation();
      try {
        activeCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const startSample = sampler.begin(e, activeCanvas);
      const pt = mapSampleToNorm(
        startSample.rect,
        startSample.clientX,
        startSample.clientY,
        startSample.p
      );
      const w = canvas._cssW || startSample.rect.width || 1;
      const h = canvas._cssH || startSample.rect.height || 1;

      activePointerId = e.pointerId;
      activePointerType = e.pointerType || "";
      activePointerActivityAt = this.getPdfNow();
      activeCanvas._isDrawing = true;
      if (activePointerType === "touch") {
        activeCanvas._touchActionUnrolled = true;
        activeCanvas._multiTapRolledBack = 0;
      }

      const hadSelection = !!canvas._pdfSelection;
      clearCanvasSelection();

      if (this.directPenTool === "lasso") {
        lassoPts = [pt];
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "laser") {
        if (hadSelection) flushActiveLayer();
        laserPts = [pt];
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "text") {
        if (hadSelection) flushActiveLayer();
        textTapStart = pt;
        return;
      }

      if (this.directPenTool === "shape") {
        if (hadSelection) flushActiveLayer();
        strokeRedoSnapshot = this.directRedoStack.slice();
        this.pushPdfUndo(info.pdfFile.path, info.pageNumber, info.strokes, info.images, info.texts);
        shapeOrigin = pt;
        const cfg = this.getActivePenConfig();
        shapePreview = {
          tool: "pen",
          penStyle: this.directPenStyle === "dashed" ? "dashed" : "ballpen",
          color: this.directBaseColor || cfg.color,
          opacity: 1,
          widthNorm: 0.0032 * (this.directThicknessScale || 1),
          points: buildShapeStrokePoints(this.shapeType || "rect", pt, pt, {
            yKey: "y",
            scaleX: w,
            scaleY: h,
          }),
        };
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "eraser") {
        if (hadSelection) flushActiveLayer();
        strokeRedoSnapshot = this.directRedoStack.slice();
        this.pushPdfUndo(info.pdfFile.path, info.pageNumber, info.strokes, info.images, info.texts);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      const cfg = this.getActivePenConfig();
      strokeRedoSnapshot = this.directRedoStack.slice();
      this.pushPdfUndo(info.pdfFile.path, info.pageNumber, info.strokes, info.images, info.texts);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      predictedPoints = null;
      if (!this.rulerMode) {
        straightener.start(e.clientX, e.clientY, pt);
      }
      // pointerdown 時に activeCanvas のみへ即時始点ドット描画（staticCanvas再描画なし）
      flushActiveLayer();
    };
    activeCanvas.addEventListener("pointerdown", onPdfPointerDown);

    activeCanvas.addEventListener("pointermove", (e) => {
      if (!this.directWriteMode || activePointerId !== e.pointerId) return;
      activePointerActivityAt = this.getPdfNow();
      e.preventDefault();
      e.stopPropagation();

      const info = getPageInfo();
      if (!info) return;
      const sampled = sampler.sampleRealEvents(e, 0.55);
      if (!sampled) return;
      const rect = sampled.rect;
      const w = canvas._cssW || rect.width || 1;
      const h = canvas._cssH || rect.height || 1;
      const latestPt = mapSampleToNorm(
        rect,
        sampled.latestClientX,
        sampled.latestClientY,
        sampled.latestP
      );

      if (dragMode === "move" && canvas._pdfSelection && dragLastPt) {
        const dx = latestPt.x - dragLastPt.x;
        const dy = latestPt.y - dragLastPt.y;
        dragLastPt = latestPt;
        canvas._pdfSelection.strokeIndices.forEach((idx) => {
          const s = info.strokes[idx];
          if (s) s.points.forEach((p) => { p.x += dx; p.y += dy; });
        });
        canvas._pdfSelection.imageIndices.forEach((idx) => {
          const im = info.images[idx];
          if (im) { im.x += dx; im.y += dy; }
        });
        (canvas._pdfSelection.textIndices || new Set()).forEach((idx) => {
          const t = info.texts[idx];
          if (t) { t.x += dx; t.y += dy; }
        });
        canvas._pdfSelection.boundsNorm.minX += dx;
        canvas._pdfSelection.boundsNorm.maxX += dx;
        canvas._pdfSelection.boundsNorm.minY += dy;
        canvas._pdfSelection.boundsNorm.maxY += dy;
        scheduleInkRender({
          images: canvas._pdfSelection.imageIndices.size > 0,
          bar: true,
        });
        return;
      }

      if (dragMode && canvas._pdfSelection && resizeSnapshot && resizeStartBounds) {
        const scaled = scaleBoundsWithHandle(
          resizeStartBounds,
          dragMode,
          latestPt.x,
          latestPt.y,
          0.03,
          0.03
        );
        const textCount = canvas._pdfSelection.textIndices ? canvas._pdfSelection.textIndices.size : 0;
        const lockAspect =
          canvas._pdfSelection.strokeIndices.size === 0 &&
          (canvas._pdfSelection.imageIndices.size > 0 || textCount > 0);
        const uniform = Math.max(scaled.fx, scaled.fy);
        const fx = lockAspect ? uniform : scaled.fx;
        const fy = lockAspect ? uniform : scaled.fy;
        const widthFactor = (fx + fy) / 2;

        resizeSnapshot.strokes.forEach((orig, idx) => {
          const s = info.strokes[idx];
          if (!s) return;
          s.points = orig.points.map((p) => ({
            ...p,
            x: scaled.anchorX + (p.x - scaled.anchorX) * fx,
            y: scaled.anchorY + (p.y - scaled.anchorY) * fy,
          }));
          s.widthNorm = Math.min(0.08, Math.max(0.001, orig.widthNorm * widthFactor));
        });
        resizeSnapshot.images.forEach((origIm, idx) => {
          const im = info.images[idx];
          if (!im) return;
          im.x = scaled.anchorX + (origIm.x - scaled.anchorX) * fx;
          im.y = scaled.anchorY + (origIm.y - scaled.anchorY) * fy;
          im.w = origIm.w * fx;
          im.h = origIm.h * fy;
        });
        resizeSnapshot.texts.forEach((origT, idx) => {
          const t = info.texts[idx];
          if (!t) return;
          t.x = scaled.anchorX + (origT.x - scaled.anchorX) * fx;
          t.y = scaled.anchorY + (origT.y - scaled.anchorY) * fy;
          t.sizeNorm = Math.min(0.15, Math.max(0.01, (origT.sizeNorm || 0.026) * widthFactor));
        });

        const nextB = computeBounds(
          info,
          canvas._pdfSelection.strokeIndices,
          canvas._pdfSelection.imageIndices,
          canvas._pdfSelection.textIndices || new Set()
        );
        if (nextB) canvas._pdfSelection.boundsNorm = nextB;
        scheduleInkRender({
          images: canvas._pdfSelection.imageIndices.size > 0,
          bar: true,
        });
        return;
      }

      if (laserPts) {
        for (const sp of sampled.samples) {
          laserPts.push(mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p));
        }
        if (sampled.samples.length === 0) laserPts.push(latestPt);
        if (laserPts.length > 22) laserPts = laserPts.slice(-22);
        scheduleActiveLayer();
        return;
      }

      if (shapeOrigin && shapePreview) {
        shapePreview.points = buildShapeStrokePoints(
          this.shapeType || "rect",
          shapeOrigin,
          latestPt,
          { yKey: "y", scaleX: w, scaleY: h }
        );
        scheduleActiveLayer();
        return;
      }

      if (lassoPts) {
        for (const sp of sampled.samples) {
          const npt = mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p);
          const prev = lassoPts[lassoPts.length - 1];
          if (!prev || Math.hypot((npt.x - prev.x) * w, (npt.y - prev.y) * h) >= 3.2) {
            lassoPts.push(npt);
          }
        }
        scheduleActiveLayer();
        return;
      }

      if (this.directPenTool === "eraser") {
        if (sampled.samples.length > 0) {
          for (const sp of sampled.samples) {
            eraseNear(info, mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p));
          }
        } else {
          eraseNear(info, latestPt);
        }
        return;
      }

      if (activeStroke) {
        if (this.rulerMode) {
          const startPt = activeStroke.points[0];
          const snappedEnd = snapStraightEndpoint(startPt, latestPt, w, h);
          activeStroke.points = [{ ...startPt }, snappedEnd];
          activeStroke._straightened = true;
          predictedPoints = null;
          scheduleActiveLayer();
          return;
        }
        const res = straightener.move(
          sampled.latestClientX,
          sampled.latestClientY,
          latestPt
        );
        if (res.straightened && res.startPt) {
          const snappedEnd = snapStraightEndpoint(res.startPt, latestPt, w, h);
          activeStroke.points = [{ ...res.startPt }, snappedEnd];
          activeStroke._straightened = true;
          predictedPoints = null;
          scheduleActiveLayer();
          return;
        }

        const pts = activeStroke.points;
        for (const sp of sampled.samples) {
          const npt = mapSampleToNorm(rect, sp.clientX, sp.clientY, sp.p);
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot((npt.x - prev.x) * w, (npt.y - prev.y) * h) >= 0.65) {
            pts.push(npt);
          }
        }

        const predSamples = sampler.samplePredictedEvents(e, 3);
        predictedPoints = predSamples
          ? predSamples.map((ps) => mapSampleToNorm(rect, ps.clientX, ps.clientY, ps.p))
          : null;

        scheduleActiveLayer();
      }
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      activePointerType = "";
      activePointerActivityAt = 0;
      activeCanvas._isDrawing = false;
      if (!activeCanvas._multiTouchActive) {
        activeCanvas._touchActionUnrolled = false;
      }
      cancelActiveRaf();
      sampler.reset();
      straightener.end();
      predictedPoints = null;
      eraserCursor = null;

      const info = getPageInfo();
      if (!info) {
        cancelInkRender();
        activeStroke = null;
        shapeOrigin = null;
        shapePreview = null;
        lassoPts = null;
        laserPts = null;
        textTapStart = null;
        dragMode = null;
        erasedSomething = false;
        strokeRedoSnapshot = null;
        flushActiveLayer();
        return;
      }

      if (dragMode) {
        dragMode = null;
        dragLastPt = null;
        resizeStartBounds = null;
        resizeSnapshot = null;
        strokeRedoSnapshot = null;
        flushInkRender();
        this.scheduleSaveInk(info.pdfFile);
        return;
      }

      if (laserPts) {
        laserPts = null;
        strokeRedoSnapshot = null;
        flushActiveLayer();
        return;
      }

      if (textTapStart) {
        const tapPt = textTapStart;
        textTapStart = null;
        strokeRedoSnapshot = null;
        if (e.type !== "pointercancel") {
          new TextBoxModal(this.app, this, {
            onConfirm: ({ text, color, sizeNorm }) => {
              const cur = getPageInfo();
              if (!cur) return;
              this.pushPdfUndo(
                cur.pdfFile.path,
                cur.pageNumber,
                cur.strokes,
                cur.images,
                cur.texts
              );
              cur.texts.push({
                id: `txt_${Date.now()}`,
                x: Math.min(0.9, Math.max(0.02, tapPt.x)),
                y: Math.min(0.94, Math.max(0.02, tapPt.y)),
                text,
                color,
                sizeNorm,
              });
              this.renderPageInkCanvas(canvas, cur.strokes);
              this.scheduleSaveInk(cur.pdfFile, { images: false });
            },
          }).open();
        }
        return;
      }

      if (shapeOrigin && shapePreview) {
        const origin = shapeOrigin;
        const preview = shapePreview;
        shapeOrigin = null;
        shapePreview = null;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const h = canvas._cssH || activeCanvas.clientHeight || 1;
        const rect = activeCanvas.getBoundingClientRect();
        const endPt = mapSampleToNorm(rect, e.clientX, e.clientY, 0.55);
        const dragPx = Math.hypot((endPt.x - origin.x) * w, (endPt.y - origin.y) * h);
        if (e.type === "pointercancel" || dragPx < 6) {
          if (this.directUndoStack.length > 0) this.directUndoStack.pop();
          if (strokeRedoSnapshot !== null) this.directRedoStack = strokeRedoSnapshot;
          strokeRedoSnapshot = null;
          flushActiveLayer();
          return;
        }
        strokeRedoSnapshot = null;
        preview.points = buildShapeStrokePoints(this.shapeType || "rect", origin, endPt, {
          yKey: "y",
          scaleX: w,
          scaleY: h,
        });
        info.strokes.push(preview);
        this.renderPageInkCanvas(canvas, info.strokes);
        this.scheduleSaveInk(info.pdfFile, { images: false });
        return;
      }

      if (lassoPts) {
        strokeRedoSnapshot = null;
        const poly = lassoPts;
        lassoPts = null;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const h = canvas._cssH || activeCanvas.clientHeight || 1;
        const measureCtx = getScratchMeasureCtx();

        let spanPx = 0;
        for (let i = 1; i < poly.length; i++) {
          spanPx += Math.hypot((poly[i].x - poly[i - 1].x) * w, (poly[i].y - poly[i - 1].y) * h);
        }

        if (spanPx < 14 && poly.length > 0) {
          const tap = poly[0];
          for (let i = info.texts.length - 1; i >= 0; i--) {
            const tb = computeTextBoxNorm(measureCtx, info.texts[i], w, h);
            if (tap.x >= tb.minX && tap.x <= tb.maxX && tap.y >= tb.minY && tap.y <= tb.maxY) {
              showCanvasSelection(new Set(), new Set(), new Set([i]));
              return;
            }
          }
          for (let i = info.images.length - 1; i >= 0; i--) {
            const im = info.images[i];
            if (tap.x >= im.x && tap.x <= im.x + im.w && tap.y >= im.y && tap.y <= im.y + im.h) {
              showCanvasSelection(new Set(), new Set([i]), new Set());
              return;
            }
          }
          flushActiveLayer();
          return;
        }

        const strokeIndices = new Set();
        if (this.lassoIncludeStrokes) {
          info.strokes.forEach((s, idx) => {
            if (strokeInPolygon(s.points, poly, 1, 1)) strokeIndices.add(idx);
          });
        }
        const imageIndices = new Set();
        if (this.lassoIncludeImages) {
          info.images.forEach((im, idx) => {
            if (rectIntersectsPolygon(im, poly)) imageIndices.add(idx);
          });
        }
        const textIndices = new Set();
        info.texts.forEach((t, idx) => {
          const tb = computeTextBoxNorm(measureCtx, t, w, h);
          if (rectIntersectsPolygon(tb, poly)) textIndices.add(idx);
        });

        if (strokeIndices.size > 0 || imageIndices.size > 0 || textIndices.size > 0) {
          showCanvasSelection(strokeIndices, imageIndices, textIndices);
        } else {
          flushActiveLayer();
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        info.strokes.push(activeStroke);
        this.noteInkDiagSaved(info.strokes.length, activeStroke);
        activeStroke = null;
        strokeRedoSnapshot = null;
        this.renderPageInkCanvas(canvas, info.strokes);
        this.scheduleSaveInk(info.pdfFile, { images: false });
      } else if (this.directPenTool === "eraser") {
        if (!flushInkRender()) {
          flushActiveLayer();
        }
        if (erasedSomething) {
          this.scheduleSaveInk(info.pdfFile, { images: false });
        } else {
          if (this.directUndoStack.length > 0) this.directUndoStack.pop();
          if (strokeRedoSnapshot !== null) this.directRedoStack = strokeRedoSnapshot;
        }
        erasedSomething = false;
        strokeRedoSnapshot = null;
      } else {
        strokeRedoSnapshot = null;
      }
    };

    activeCanvas.addEventListener("pointerup", finishStroke);
    activeCanvas.addEventListener("pointercancel", finishStroke);
    activeCanvas._pdfSketchPointerDown = onPdfPointerDown;
    activeCanvas._inkBound = true;
  }

  async pasteClipboardToPdfPage(canvas, offsetX = 0.15, offsetY = 0.15) {
    const clip = this.lassoClipboard;
    if (!clip) {
      new Notice("クリップボードが空です。");
      return;
    }
    await this.syncDirectInkOverlays();
    const pdfFile = canvas?._pdfFile;
    const pageNumber = canvas?._pageNumber;
    if (!pdfFile || !pageNumber) return;

    if (clip.type === "crop_image" && clip.imagePath) {
      const f = this.app.vault.getAbstractFileByPath(clip.imagePath);
      if (f instanceof TFile) {
        await this.insertImageIntoActivePdfPage(f, canvas.parentElement);
      }
      return;
    }

    if (clip.type !== "selection") return;
    const data = await this.loadInkData(pdfFile);
    if (!data.pages[pageNumber]) data.pages[pageNumber] = [];
    if (!data.pageImages[pageNumber]) data.pageImages[pageNumber] = [];
    if (!data.texts) data.texts = {};
    if (!data.texts[pageNumber]) data.texts[pageNumber] = [];

    this.pushPdfUndo(
      pdfFile.path,
      pageNumber,
      data.pages[pageNumber],
      data.pageImages[pageNumber],
      data.texts[pageNumber]
    );

    const newStrokes = new Set();
    const newImages = new Set();
    const newTexts = new Set();
    for (const s of clip.strokes || []) {
      const idx = data.pages[pageNumber].length;
      data.pages[pageNumber].push({
        ...s,
        points: s.points.map((p) => ({
          ...p,
          x: Math.min(1, Math.max(0, p.x + offsetX)),
          y: Math.min(1, Math.max(0, (p.y ?? 0.2) + offsetY)),
        })),
      });
      newStrokes.add(idx);
    }
    for (const im of clip.images || []) {
      const idx = data.pageImages[pageNumber].length;
      data.pageImages[pageNumber].push({
        ...im,
        id: `img_${Date.now()}_${idx}`,
        x: Math.min(0.95 - im.w, Math.max(0, im.x + offsetX)),
        y: Math.min(0.95 - im.h, Math.max(0, im.y + offsetY)),
      });
      newImages.add(idx);
    }
    for (const t of clip.texts || []) {
      const idx = data.texts[pageNumber].length;
      data.texts[pageNumber].push({
        ...t,
        id: `txt_${Date.now()}_${idx}`,
        x: Math.min(0.92, Math.max(0, t.x + offsetX)),
        y: Math.min(0.94, Math.max(0, t.y + offsetY)),
      });
      newTexts.add(idx);
    }

    await this.renderPdfPageImages(canvas._imgCanvas, data.pageImages[pageNumber]);
    if (typeof canvas._selectPdfItems === "function") {
      canvas._selectPdfItems(newStrokes, newImages, newTexts);
    }
    this.scheduleSaveInk(pdfFile);
  }

  // =========================================================================
  // 通常の Markdown ノート (.md) 直接書き込み＆自由配置画像レイヤー
  // =========================================================================
  getMdInkFilePath(mdFile) {
    const folder = (this.settings.noteFolder || "PDF Notes").trim();
    const inkFolder = folder ? `${folder}/ink` : "ink";
    const safeKey = mdFile.path.replace(/[\\/:*?"<>|]/g, "_");
    return `${inkFolder}/md_${safeKey}.json`;
  }

  async loadMdInkData(mdFile) {
    if (this.mdInkCache.has(mdFile.path)) {
      return this.mdInkCache.get(mdFile.path);
    }
    const inkPath = this.getMdInkFilePath(mdFile);
    const existing = this.app.vault.getAbstractFileByPath(inkPath);
    let data = { version: 1, type: "md", strokes: [], images: [] };
    if (existing instanceof TFile) {
      try {
        const raw = await this.app.vault.read(existing);
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.strokes)) {
          data = parsed;
        }
      } catch (_) {}
    }
    if (!Array.isArray(data.strokes)) data.strokes = [];
    if (!Array.isArray(data.images)) data.images = [];
    this.mdInkCache.set(mdFile.path, data);
    return data;
  }

  scheduleSaveMdInk(mdFile) {
    if (this.isViewerMode()) return;
    if (!mdFile) return;
    const key = `md::${mdFile.path}`;
    if (this.saveTimers.has(key)) {
      window.clearTimeout(this.saveTimers.get(key));
    }
    if (!this._saveTimerFiles) this._saveTimerFiles = new Map();
    this._saveTimerFiles.set(key, mdFile);
    const timer = window.setTimeout(async () => {
      this.saveTimers.delete(key);
      this._saveTimerFiles?.delete(key);
      await this.saveMdInkDataNow(mdFile);
    }, 600);
    this.saveTimers.set(key, timer);
  }

  async saveMdInkDataNow(mdFile) {
    if (this.isViewerMode()) return;
    if (!mdFile) return;
    const data = this.mdInkCache.get(mdFile.path);
    if (!data) return;

    const inkPath = this.getMdInkFilePath(mdFile);
    const folder = inkPath.substring(0, inkPath.lastIndexOf("/"));
    await this.ensureFolder(folder);

    const serialized = JSON.stringify(data);
    const existing = this.app.vault.getAbstractFileByPath(inkPath);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, serialized);
    } else {
      await this.app.vault.create(inkPath, serialized);
    }
  }

  findActiveMdHost() {
    const leafEl = document.querySelector(".workspace-leaf.mod-active");
    if (!leafEl) return null;
    const candidates = Array.from(
      leafEl.querySelectorAll(".cm-sizer, .markdown-preview-sizer")
    );
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width > 40 && el.offsetParent !== null) {
        return el;
      }
    }
    return candidates[0] || null;
  }

  pushMdUndo(mdPath, strokes, images = []) {
    this.mdUndoStack.push({
      mdPath,
      strokesSnapshot: (strokes || []).map((s) => ({
        ...s,
        points: s.points.map((p) => ({ ...p })),
      })),
      imagesSnapshot: (images || []).map((im) => ({ ...im })),
    });
    this.mdRedoStack = [];
    if (this.mdUndoStack.length > 35) {
      this.mdUndoStack.shift();
    }
  }

  async insertImageIntoActiveMdHost(imgFile) {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;
    await this.syncMdInkOverlay();
    const host = this.findActiveMdHost();
    const inkCanvas = host?.querySelector("canvas.md-direct-ink-canvas");
    const data = await this.loadMdInkData(mdFile);

    const cssW = host ? Math.max(200, host.clientWidth) : 600;
    const wNorm = 0.44;
    let hPx = 180;
    try {
      const imgEl = await this.getTemplateImage(imgFile);
      if (imgEl && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
        hPx = Math.round(wNorm * cssW * (imgEl.naturalHeight / imgEl.naturalWidth));
      }
    } catch (_) {}

    const leafEl = document.querySelector(".workspace-leaf.mod-active .view-content");
    const scrollOffset = leafEl ? leafEl.scrollTop + 40 : 40;

    this.pushMdUndo(mdFile.path, data.strokes, data.images);
    const imgIdx = data.images.length;
    data.images.push({
      id: `img_${Date.now()}`,
      path: imgFile.path,
      x: 0.25,
      yPx: scrollOffset,
      w: wNorm,
      hPx,
    });

    this.directWriteMode = true;
    this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
    this.directPenTool = "lasso";
    this.closeDockPopover();
    this.refreshDockUI();
    await this.syncMdInkOverlay();

    if (inkCanvas && typeof inkCanvas._selectMdItems === "function") {
      inkCanvas._selectMdItems(new Set(), new Set([imgIdx]));
    }
    this.scheduleSaveMdInk(mdFile);
    new Notice("ノートに画像を追加しました（4隅の○でサイズ変更・移動できます）");
  }

  async syncMdInkOverlay() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;

    const host = this.findActiveMdHost();
    if (!host) return;

    host.addClass("pdf-sketch-md-host");

    if (this.observedMdHost !== host) {
      this.disconnectMdObserver();
      this.observedMdHost = host;
      this.mdResizeObserver = new ResizeObserver(() => {
        this.scheduleInkSync();
      });
      this.mdResizeObserver.observe(host);
    }

    const viewer = this.isViewerMode();
    const inkData = await this.loadMdInkData(mdFile);
    const hasMdContent =
      (Array.isArray(inkData.strokes) && inkData.strokes.length > 0) ||
      (Array.isArray(inkData.images) && inkData.images.length > 0);
    let imgCanvas = host.querySelector("canvas.md-direct-img-canvas");
    let canvas = host.querySelector("canvas.md-direct-ink-canvas");
    let activeCanvas = host.querySelector("canvas.md-direct-active-canvas");
    if (viewer && !hasMdContent && !imgCanvas && !canvas && !activeCanvas) {
      return;
    }
    if (!imgCanvas) {
      imgCanvas = document.createElement("canvas");
      imgCanvas.className = "md-direct-img-canvas";
      host.appendChild(imgCanvas);
    }

    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "md-direct-ink-canvas";
      host.appendChild(canvas);
    }

    if (!activeCanvas) {
      activeCanvas = document.createElement("canvas");
      activeCanvas.className = "md-direct-active-canvas";
      host.appendChild(activeCanvas);
      canvas._activeCanvas = activeCanvas;
      activeCanvas._staticCanvas = canvas;
      if (!viewer) {
        this.bindMdInkEvents(canvas, activeCanvas);
      }
    } else {
      canvas._activeCanvas = activeCanvas;
      activeCanvas._staticCanvas = canvas;
      if (!viewer && !activeCanvas._inkBound) {
        this.bindMdInkEvents(canvas, activeCanvas);
      }
    }

    canvas._mdFile = mdFile;
    canvas._imgCanvas = imgCanvas;

    const cssW = Math.max(200, host.clientWidth);
    const cssH = Math.max(host.scrollHeight, host.clientHeight, 480);
    const rawDpr = window.devicePixelRatio || 1;
    const maxPixels = 12000000;
    const dpr = Math.min(rawDpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH)));

    const needResize =
      canvas._cssW !== cssW ||
      canvas._cssH !== cssH ||
      canvas._dpr !== dpr ||
      activeCanvas._cssW !== cssW ||
      activeCanvas._cssH !== cssH;

    if (needResize) {
      canvas._cssW = cssW;
      canvas._cssH = cssH;
      canvas._dpr = dpr;
      activeCanvas._cssW = cssW;
      activeCanvas._cssH = cssH;
      activeCanvas._dpr = dpr;
      imgCanvas._cssW = cssW;
      imgCanvas._cssH = cssH;
      imgCanvas._dpr = dpr;
      imgCanvas.style.width = `${cssW}px`;
      imgCanvas.style.height = `${cssH}px`;
      imgCanvas.width = Math.max(1, Math.round(cssW * dpr));
      imgCanvas.height = Math.max(1, Math.round(cssH * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      activeCanvas.style.width = `${cssW}px`;
      activeCanvas.style.height = `${cssH}px`;
      activeCanvas.width = Math.max(1, Math.round(cssW * dpr));
      activeCanvas.height = Math.max(1, Math.round(cssH * dpr));
    }

    this.applyCanvasInteractivity(activeCanvas);
    if (!activeCanvas._isDrawing) {
      await this.renderMdImages(imgCanvas, inkData.images || []);
      this.renderMdInkCanvas(canvas, inkData.strokes || []);
    } else if (needResize) {
      await this.renderMdImages(imgCanvas, inkData.images || []);
      this.renderMdInkCanvas(canvas, inkData.strokes || [], { skipActiveSync: true });
    }
  }

  renderMdImages(imgCanvas, images) {
    if (!imgCanvas) return;
    const ctx = imgCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = imgCanvas._dpr || 1;
    const w = imgCanvas._cssW || imgCanvas.clientWidth || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, imgCanvas._cssH || imgCanvas.clientHeight || 1);

    const missing = [];
    for (const imgObj of images || []) {
      const f = this.app.vault.getAbstractFileByPath(imgObj.path);
      if (!(f instanceof TFile)) continue;
      const cached = this.getCachedTemplateImageSync(f);
      if (cached) {
        ctx.drawImage(cached, imgObj.x * w, imgObj.yPx, imgObj.w * w, imgObj.hPx);
      } else {
        missing.push(f);
      }
    }

    if (missing.length > 0) {
      return Promise.all(missing.map((f) => this.getTemplateImage(f).catch(() => null))).then(
        () => {
          this.renderMdImages(imgCanvas, images);
        }
      );
    }
  }

  renderMdInkCanvas(canvas, strokes, { skipActiveSync = false } = {}) {
    const ctx = get2dContext(canvas, false);
    if (!ctx) return;
    const dpr = canvas._dpr || 1;
    const w = canvas._cssW || canvas.clientWidth || 1;
    const h = canvas._cssH || canvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.yPx;
    const dynamicFeel = this.settings.dynamicStrokeFeel !== false;
    const tapeRevealed = !!this.tapeRevealed;

    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), {
        showEndpointHandle: false,
        dynamicFeel,
        tapeRevealed,
      });
    }
    if (!skipActiveSync && canvas._activeCanvas) {
      this.renderMdActiveCanvas(canvas._activeCanvas);
    }
  }

  renderMdActiveCanvas(
    activeCanvas,
    {
      activeStroke = null,
      predictedPoints = null,
      lassoPts = null,
      eraserCursor = null,
      shapePreview = null,
      laserPts = null,
    } = {}
  ) {
    if (!activeCanvas) return;
    const staticCanvas = activeCanvas._staticCanvas;
    const ctx = get2dContext(activeCanvas, true);
    if (!ctx) return;
    const dpr = activeCanvas._dpr || staticCanvas?._dpr || 1;
    const w =
      activeCanvas._cssW || staticCanvas?._cssW || activeCanvas.clientWidth || 1;
    const h =
      activeCanvas._cssH || staticCanvas?._cssH || activeCanvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.yPx;
    const tapeRevealed = !!this.tapeRevealed;

    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: true,
          predictedPoints,
          dynamicFeel: this.settings.dynamicStrokeFeel !== false,
          tapeRevealed,
        }
      );
    }
    if (shapePreview) {
      drawStrokePathCommon(
        ctx,
        shapePreview,
        mapX,
        mapY,
        Math.max(1, (shapePreview.widthNorm || 0.0032) * w),
        {
          showEndpointHandle: false,
          dynamicFeel: false,
          tapeRevealed,
        }
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (eraserCursor) {
      drawEraserCursor(ctx, eraserCursor.x * w, eraserCursor.yPx, eraserCursor.radiusPx);
    }
    if (laserPts && laserPts.length > 0) {
      drawLaserPointer(ctx, laserPts, mapX, mapY);
    }
    if (staticCanvas?._mdSelection?.boundsPx) {
      const b = staticCanvas._mdSelection.boundsPx;
      drawSelectionRectAndHandles(ctx, {
        x: b.minX,
        y: b.minY,
        w: Math.max(16, b.maxX - b.minX),
        h: Math.max(16, b.maxY - b.minY),
      });
    }
  }

  bindMdInkEvents(canvas, activeCanvas) {
    // テキストボックス機能は PDF・手書きノートのみ対象（MD面は対象外）
    if (!activeCanvas || activeCanvas._inkBound) return;
    activeCanvas._inkBound = true;
    attachStylusScrollGuard(activeCanvas, this);

    const sampler = createPointerSampler();
    let activeStroke = null;
    let predictedPoints = null;
    let activePointerId = null;
    let activePointerType = "";
    let erasedSomething = false;
    let eraserCursor = null;
    let lassoPts = null;
    let shapeOrigin = null;
    let shapePreview = null;
    let laserPts = null;
    let dragMode = null;
    let dragLastPt = null;
    let resizeStartBounds = null;
    let resizeSnapshot = null;
    let strokeRedoSnapshot = null;
    let activeRafId = null;

    const cancelActiveRaf = () => {
      if (activeRafId !== null) {
        cancelAnimationFrame(activeRafId);
        activeRafId = null;
      }
    };

    const flushActiveLayer = () => {
      cancelActiveRaf();
      this.renderMdActiveCanvas(activeCanvas, {
        activeStroke,
        predictedPoints,
        lassoPts,
        eraserCursor,
        shapePreview,
        laserPts,
      });
    };

    const scheduleActiveLayer = () => {
      if (activeRafId !== null) return;
      activeRafId = requestAnimationFrame(() => {
        activeRafId = null;
        this.renderMdActiveCanvas(activeCanvas, {
          activeStroke,
          predictedPoints,
          lassoPts,
          eraserCursor,
          shapePreview,
          laserPts,
        });
      });
    };

    attachMultiTouchTapGestures(activeCanvas, this, {
      isPenDrawing: () =>
        activePointerType === "pen" &&
        (activePointerId !== null ||
          !!(activeStroke || shapeOrigin || lassoPts || laserPts || eraserCursor || erasedSomething)),
      onUndo: () => this.undoMdInk(),
      onRedo: () => this.redoMdInk(),
    });

    const mapSampleToMdPos = (rect, clientX, clientY, p = 0.5) => ({
      x: Math.min(1, Math.max(0, (clientX - rect.left) / (rect.width || 1))),
      yPx: Math.max(0, clientY - rect.top),
      p,
    });

    const getMdInfo = () => {
      const mdFile = canvas._mdFile;
      if (!mdFile) return null;
      let data = this.mdInkCache.get(mdFile.path);
      if (!data) {
        data = { version: 1, type: "md", strokes: [], images: [] };
        this.mdInkCache.set(mdFile.path, data);
      }
      if (!Array.isArray(data.images)) data.images = [];
      return { mdFile, data, strokes: data.strokes, images: data.images };
    };

    const computeBoundsPx = (info, strokeIndices, imageIndices) => {
      const w = canvas._cssW || canvas.clientWidth || 1;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      strokeIndices.forEach((idx) => {
        const s = info.strokes[idx];
        if (!s) return;
        for (const p of s.points) {
          const px = p.x * w;
          const py = p.yPx;
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
        }
      });
      imageIndices.forEach((idx) => {
        const im = info.images[idx];
        if (!im) return;
        const px = im.x * w;
        const pw = im.w * w;
        if (px < minX) minX = px;
        if (im.yPx < minY) minY = im.yPx;
        if (px + pw > maxX) maxX = px + pw;
        if (im.yPx + im.hPx > maxY) maxY = im.yPx + im.hPx;
      });
      if (!isFinite(minX)) return null;
      return {
        minX: Math.max(0, minX - 10),
        minY: Math.max(0, minY - 10),
        maxX: Math.min(w, maxX + 10),
        maxY: maxY + 10,
      };
    };

    const clearMdSelection = () => {
      canvas._mdSelection = null;
      if (canvas._selBarEl) {
        canvas._selBarEl.remove();
        canvas._selBarEl = null;
      }
    };

    const positionMdBar = () => {
      if (!canvas._mdSelection || !canvas._selBarEl) return;
      const w = canvas._cssW || canvas.clientWidth || 400;
      const h = canvas._cssH || canvas.clientHeight || 500;
      const b = canvas._mdSelection.boundsPx;
      positionBarNearBox(
        canvas._selBarEl,
        { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY },
        w,
        h
      );
    };

    const showMdSelection = (strokeIndices, imageIndices) => {
      const info = getMdInfo();
      if (!info) return;
      clearMdSelection();
      const boundsPx = computeBoundsPx(info, strokeIndices, imageIndices);
      if (!boundsPx) return;
      canvas._mdSelection = { strokeIndices, imageIndices, boundsPx };

      const hostEl = canvas.parentElement;
      if (hostEl) {
        const copySel = () => {
          const cur = getMdInfo();
          if (!cur || !canvas._mdSelection) return;
          const w = canvas._cssW || canvas.clientWidth || 1;
          const b = canvas._mdSelection.boundsPx;
          const minXNorm = b.minX / w;
          const strokes = [];
          canvas._mdSelection.strokeIndices.forEach((idx) => {
            const s = cur.strokes[idx];
            if (s) {
              strokes.push({
                ...s,
                points: s.points.map((p) => ({
                  ...p,
                  x: p.x - minXNorm,
                  y: (p.yPx - b.minY) / 800,
                  yPxOffset: p.yPx - b.minY,
                })),
              });
            }
          });
          const images = [];
          canvas._mdSelection.imageIndices.forEach((idx) => {
            const im = cur.images[idx];
            if (im) {
              images.push({
                ...im,
                x: im.x - minXNorm,
                y: 0,
                h: im.hPx / 800,
                yPxOffset: im.yPx - b.minY,
              });
            }
          });
          this.lassoClipboard = { type: "selection", strokes, images };
        };

        const deleteSel = () => {
          const cur = getMdInfo();
          if (!cur || !canvas._mdSelection) return;
          this.pushMdUndo(cur.mdFile.path, cur.strokes, cur.images);
          cur.data.strokes = cur.strokes.filter(
            (_, idx) => !canvas._mdSelection.strokeIndices.has(idx)
          );
          cur.data.images = cur.images.filter(
            (_, idx) => !canvas._mdSelection.imageIndices.has(idx)
          );
          clearMdSelection();
          this.renderMdImages(canvas._imgCanvas, cur.data.images);
          this.renderMdInkCanvas(canvas, cur.data.strokes);
          this.scheduleSaveMdInk(cur.mdFile);
        };

        canvas._selBarEl = createGoodNotesSelectionBar(hostEl, {
          plugin: this,
          hasStrokes: strokeIndices.size > 0,
          hasImages: imageIndices.size > 0,
          onScaleFactor: (factor) => {
            const cur = getMdInfo();
            if (!cur || !canvas._mdSelection) return;
            const w = canvas._cssW || canvas.clientWidth || 1;
            const b = canvas._mdSelection.boundsPx;
            const cx = (b.minX + b.maxX) / 2;
            const cy = (b.minY + b.maxY) / 2;
            this.pushMdUndo(cur.mdFile.path, cur.strokes, cur.images);
            canvas._mdSelection.strokeIndices.forEach((idx) => {
              const s = cur.strokes[idx];
              if (!s) return;
              s.points.forEach((p) => {
                p.x = (cx + (p.x * w - cx) * factor) / w;
                p.yPx = cy + (p.yPx - cy) * factor;
              });
              s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
            });
            canvas._mdSelection.imageIndices.forEach((idx) => {
              const im = cur.images[idx];
              if (!im) return;
              im.x = (cx + (im.x * w - cx) * factor) / w;
              im.yPx = cy + (im.yPx - cy) * factor;
              im.w = Math.max(0.04, im.w * factor);
              im.hPx = Math.max(20, im.hPx * factor);
            });
            const nextB = computeBoundsPx(
              cur,
              canvas._mdSelection.strokeIndices,
              canvas._mdSelection.imageIndices
            );
            if (nextB) canvas._mdSelection.boundsPx = nextB;
            this.renderMdImages(canvas._imgCanvas, cur.images);
            this.renderMdInkCanvas(canvas, cur.strokes);
            positionMdBar();
            this.scheduleSaveMdInk(cur.mdFile);
          },
          onStrokeWidthFactor: (factor) => {
            const cur = getMdInfo();
            if (!cur || !canvas._mdSelection) return;
            this.pushMdUndo(cur.mdFile.path, cur.strokes, cur.images);
            canvas._mdSelection.strokeIndices.forEach((idx) => {
              const s = cur.strokes[idx];
              if (s) s.widthNorm = Math.min(0.08, Math.max(0.001, (s.widthNorm || 0.0032) * factor));
            });
            this.renderMdInkCanvas(canvas, cur.strokes);
            this.scheduleSaveMdInk(cur.mdFile);
          },
          onRecolor: (color) => {
            const cur = getMdInfo();
            if (!cur || !canvas._mdSelection) return;
            this.pushMdUndo(cur.mdFile.path, cur.strokes, cur.images);
            canvas._mdSelection.strokeIndices.forEach((idx) => {
              if (cur.strokes[idx]) cur.strokes[idx].color = color;
            });
            this.renderMdInkCanvas(canvas, cur.strokes);
            this.scheduleSaveMdInk(cur.mdFile);
          },
          onTranscribe: async () => {
            const cur = getMdInfo();
            if (!cur || !canvas._mdSelection) return;
            const w = canvas._cssW || activeCanvas.clientWidth || 600;
            const h = canvas._cssH || activeCanvas.clientHeight || 800;
            const b = canvas._mdSelection.boundsPx;
            const strokes = Array.from(canvas._mdSelection.strokeIndices)
              .map((i) => cur.strokes[i])
              .filter(Boolean);
            const images = Array.from(canvas._mdSelection.imageIndices)
              .map((i) => cur.images[i])
              .filter(Boolean);
            await this.transcribeSelectionItems({
              strokes,
              images,
              texts: [],
              boundsPx: b,
              pageW: w,
              pageH: h,
              isMd: true,
            });
          },
          onCopy: () => {
            copySel();
            new Notice("コピーしました（「投げ縄」メニューから貼り付けできます）");
          },
          onCut: () => {
            copySel();
            deleteSel();
            new Notice("切り取りました");
          },
          onDuplicate: () => {
            copySel();
            this.pasteClipboardToMd(canvas, 0.03, 24);
          },
          onDelete: deleteSel,
          onClose: () => {
            const cur = getMdInfo();
            clearMdSelection();
            if (cur) this.renderMdInkCanvas(canvas, cur.strokes);
          },
        });
        canvas._selBarEl._reposition = positionMdBar;
        positionMdBar();
        requestAnimationFrame(positionMdBar);
      }
      this.renderMdInkCanvas(canvas, info.strokes);
    };

    canvas._selectMdItems = showMdSelection;

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, 1);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        predictedPoints = null;
        flushActiveLayer();
      },
    });

    const eraseNear = (info, pt) => {
      const w = canvas._cssW || activeCanvas.clientWidth || 1;
      const radius = 14 * (this.eraserSizeScale || 1);
      eraserCursor = { x: pt.x, yPx: pt.yPx, radiusPx: radius };
      const res = applyEraserToStrokes(info.strokes, pt.x, pt.yPx, radius, w, 1, {
        mode: this.eraserMode,
        highlighterOnly: this.eraserHighlighterOnly,
      });
      if (res.changed) {
        info.data.strokes = res.strokes;
        erasedSomething = true;
        this.renderMdInkCanvas(canvas, res.strokes, { skipActiveSync: true });
      }
      scheduleActiveLayer();
    };

    activeCanvas.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length >= 2) {
          if (dragMode) {
            const wasTouchDrag = activePointerType === "touch";
            dragMode = null;
            dragLastPt = null;
            resizeStartBounds = null;
            resizeSnapshot = null;
            activePointerId = null;
            activePointerType = "";
            activeCanvas._isDrawing = false;
            sampler.reset();
            if (wasTouchDrag) {
              if (this.mdUndoStack.length > 0) {
                const popped = this.mdUndoStack.pop();
                const info = getMdInfo();
                if (popped && info && info.mdFile.path === popped.mdPath) {
                  info.data.strokes = popped.strokesSnapshot;
                  info.data.images = popped.imagesSnapshot || [];
                  if (canvas._mdSelection) {
                    const nextB = computeBoundsPx(
                      getMdInfo(),
                      canvas._mdSelection.strokeIndices,
                      canvas._mdSelection.imageIndices
                    );
                    if (nextB) canvas._mdSelection.boundsPx = nextB;
                  }
                  this.renderMdImages(canvas._imgCanvas, info.data.images);
                  this.renderMdInkCanvas(canvas, info.data.strokes);
                  positionMdBar();
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.mdRedoStack = strokeRedoSnapshot;
              }
              activeCanvas._touchActionUnrolled = false;
              activeCanvas._multiTapRolledBack = Date.now();
            }
            strokeRedoSnapshot = null;
          } else if (
            activePointerType === "touch" &&
            ((activeStroke && activeStroke.points.length <= 4) ||
              shapeOrigin ||
              lassoPts ||
              laserPts ||
              erasedSomething ||
              eraserCursor)
          ) {
            const wasErased = erasedSomething;
            const hadUndo = !!(activeStroke || shapeOrigin || erasedSomething || eraserCursor);
            straightener.end();
            activeStroke = null;
            shapeOrigin = null;
            shapePreview = null;
            lassoPts = null;
            laserPts = null;
            erasedSomething = false;
            eraserCursor = null;
            predictedPoints = null;
            activePointerId = null;
            activePointerType = "";
            activeCanvas._isDrawing = false;
            sampler.reset();
            if (hadUndo) {
              if (this.mdUndoStack.length > 0) {
                const popped = this.mdUndoStack.pop();
                if (wasErased && popped) {
                  const info = getMdInfo();
                  if (info && info.mdFile.path === popped.mdPath) {
                    info.data.strokes = popped.strokesSnapshot;
                    this.renderMdInkCanvas(canvas, popped.strokesSnapshot, {
                      skipActiveSync: true,
                    });
                  }
                }
              }
              if (strokeRedoSnapshot !== null) {
                this.mdRedoStack = strokeRedoSnapshot;
              }
            }
            strokeRedoSnapshot = null;
            activeCanvas._touchActionUnrolled = false;
            activeCanvas._multiTapRolledBack = Date.now();
            flushActiveLayer();
          }
        }
      },
      { passive: true }
    );

    activeCanvas.addEventListener("pointerdown", (e) => {
      if (!this.directWriteMode) {
        this.lastHandlerDiag = this.formatHandlerDiag("md", "早期終了:編集OFF", e);
        return;
      }
      if (activePointerId !== null) {
        this.lastHandlerDiag = this.formatHandlerDiag("md", "早期終了:描画中ポインタあり", e);
        return;
      }

      const info = getMdInfo();
      if (!info) {
        this.lastHandlerDiag = this.formatHandlerDiag("md", "早期終了:ページ情報なし", e);
        return;
      }

      if (canvas._mdSelection?.boundsPx) {
        const rect = activeCanvas.getBoundingClientRect();
        const wHit = canvas._cssW || rect.width || 1;
        const hitPt = mapSampleToMdPos(rect, e.clientX, e.clientY, 0.5);
        const b = canvas._mdSelection.boundsPx;
        const hit = hitTestSelectionBox(
          { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY },
          hitPt.x * wHit,
          hitPt.yPx
        );
        if (hit) {
          this.lastHandlerDiag = this.formatHandlerDiag("md", "選択ボックス操作", e);
          this.closeDockPopover();
          e.preventDefault();
          e.stopPropagation();
          try {
            activeCanvas.setPointerCapture(e.pointerId);
          } catch (_) {}
          const startSample = sampler.begin(e, activeCanvas);
          const pt = mapSampleToMdPos(
            startSample.rect,
            startSample.clientX,
            startSample.clientY,
            startSample.p
          );
          activePointerId = e.pointerId;
          activePointerType = e.pointerType || "";
          activeCanvas._isDrawing = true;
          if (activePointerType === "touch") {
            activeCanvas._touchActionUnrolled = true;
            activeCanvas._multiTapRolledBack = 0;
          }

          if (hit === "move") {
            dragMode = "move";
            dragLastPt = pt;
            strokeRedoSnapshot = this.mdRedoStack.slice();
            this.pushMdUndo(info.mdFile.path, info.strokes, info.images);
            return;
          }
          dragMode = hit;
          resizeStartBounds = { ...b };
          strokeRedoSnapshot = this.mdRedoStack.slice();
          this.pushMdUndo(info.mdFile.path, info.strokes, info.images);
          resizeSnapshot = { strokes: new Map(), images: new Map() };
          canvas._mdSelection.strokeIndices.forEach((idx) => {
            const s = info.strokes[idx];
            if (s) {
              resizeSnapshot.strokes.set(idx, {
                widthNorm: s.widthNorm || 0.0032,
                points: s.points.map((p) => ({ ...p })),
              });
            }
          });
          canvas._mdSelection.imageIndices.forEach((idx) => {
            const im = info.images[idx];
            if (im) resizeSnapshot.images.set(idx, { ...im });
          });
          return;
        }
      }

      // v0.7.6: オートモードの指スクロール候補（引き受けたら描画処理へ進まない）
      this.lastHandlerDiag = this.formatHandlerDiag("md", "claim到達", e);
      if (this.fingerScroll?.claim(e, activeCanvas, "md", { strokeActive: activePointerId !== null })) {
        this.noteInkDiagDown(e, "Markdown", false, "指スクロール候補（自動モード）");
        return;
      }
      if (e.isPrimary === false && activePointerId !== null) {
        this.noteInkDiagDown(e, "Markdown", false, "描画中の2本目の接触を破棄");
        return;
      }
      if (!this.shouldAcceptInkPointer(e)) {
        this.noteInkDiagDown(e, "Markdown", false, this.describeInkGateReject(e));
        return;
      }
      this.noteInkDiagDown(e, "Markdown", true, "受理");

      if (this.directPenTool === "text") {
        new Notice("テキストボックスはPDF・手書きノートのみ対応しています。");
        return;
      }

      this.closeDockPopover();
      e.preventDefault();
      e.stopPropagation();
      try {
        activeCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const startSample = sampler.begin(e, activeCanvas);
      const pt = mapSampleToMdPos(
        startSample.rect,
        startSample.clientX,
        startSample.clientY,
        startSample.p
      );
      const w = canvas._cssW || startSample.rect.width || 1;

      activePointerId = e.pointerId;
      activePointerType = e.pointerType || "";
      activeCanvas._isDrawing = true;
      if (activePointerType === "touch") {
        activeCanvas._touchActionUnrolled = true;
        activeCanvas._multiTapRolledBack = 0;
      }

      const hadSelection = !!canvas._mdSelection;
      clearMdSelection();

      if (this.directPenTool === "lasso") {
        lassoPts = [pt];
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "laser") {
        if (hadSelection) flushActiveLayer();
        laserPts = [pt];
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "shape") {
        if (hadSelection) flushActiveLayer();
        strokeRedoSnapshot = this.mdRedoStack.slice();
        this.pushMdUndo(info.mdFile.path, info.strokes, info.images);
        shapeOrigin = pt;
        const cfg = this.getActivePenConfig();
        shapePreview = {
          tool: "pen",
          penStyle: this.directPenStyle === "dashed" ? "dashed" : "ballpen",
          color: this.directBaseColor || cfg.color,
          opacity: 1,
          widthNorm: 0.0032 * (this.directThicknessScale || 1),
          points: buildShapeStrokePoints(this.shapeType || "rect", pt, pt, {
            yKey: "yPx",
            scaleX: w,
            scaleY: 1,
          }),
        };
        flushActiveLayer();
        return;
      }

      if (this.directPenTool === "eraser") {
        if (hadSelection) flushActiveLayer();
        strokeRedoSnapshot = this.mdRedoStack.slice();
        this.pushMdUndo(info.mdFile.path, info.strokes, info.images);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      const cfg = this.getActivePenConfig();
      strokeRedoSnapshot = this.mdRedoStack.slice();
      this.pushMdUndo(info.mdFile.path, info.strokes, info.images);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      predictedPoints = null;
      if (!this.rulerMode) {
        straightener.start(e.clientX, e.clientY, pt);
      }
      flushActiveLayer();
    });

    activeCanvas.addEventListener("pointermove", (e) => {
      if (!this.directWriteMode || activePointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();

      const info = getMdInfo();
      if (!info) return;
      const sampled = sampler.sampleRealEvents(e, 0.55);
      if (!sampled) return;
      const rect = sampled.rect;
      const w = canvas._cssW || rect.width || 1;
      const latestPt = mapSampleToMdPos(
        rect,
        sampled.latestClientX,
        sampled.latestClientY,
        sampled.latestP
      );

      if (dragMode === "move" && canvas._mdSelection && dragLastPt) {
        const dxNorm = latestPt.x - dragLastPt.x;
        const dyPx = latestPt.yPx - dragLastPt.yPx;
        dragLastPt = latestPt;
        canvas._mdSelection.strokeIndices.forEach((idx) => {
          const s = info.strokes[idx];
          if (s) s.points.forEach((p) => { p.x += dxNorm; p.yPx += dyPx; });
        });
        canvas._mdSelection.imageIndices.forEach((idx) => {
          const im = info.images[idx];
          if (im) { im.x += dxNorm; im.yPx += dyPx; }
        });
        canvas._mdSelection.boundsPx.minX += dxNorm * w;
        canvas._mdSelection.boundsPx.maxX += dxNorm * w;
        canvas._mdSelection.boundsPx.minY += dyPx;
        canvas._mdSelection.boundsPx.maxY += dyPx;
        if (canvas._mdSelection.imageIndices.size > 0) {
          this.renderMdImages(canvas._imgCanvas, info.images);
        }
        positionMdBar();
        this.renderMdInkCanvas(canvas, info.strokes);
        return;
      }

      if (dragMode && canvas._mdSelection && resizeSnapshot && resizeStartBounds) {
        const scaled = scaleBoundsWithHandle(
          resizeStartBounds,
          dragMode,
          latestPt.x * w,
          latestPt.yPx,
          24,
          24
        );
        const lockAspect =
          canvas._mdSelection.imageIndices.size > 0 &&
          canvas._mdSelection.strokeIndices.size === 0;
        const uniform = Math.max(scaled.fx, scaled.fy);
        const fx = lockAspect ? uniform : scaled.fx;
        const fy = lockAspect ? uniform : scaled.fy;
        const widthFactor = (fx + fy) / 2;

        resizeSnapshot.strokes.forEach((orig, idx) => {
          const s = info.strokes[idx];
          if (!s) return;
          s.points = orig.points.map((p) => ({
            ...p,
            x: (scaled.anchorX + (p.x * w - scaled.anchorX) * fx) / w,
            yPx: scaled.anchorY + (p.yPx - scaled.anchorY) * fy,
          }));
          s.widthNorm = Math.min(0.08, Math.max(0.001, orig.widthNorm * widthFactor));
        });
        resizeSnapshot.images.forEach((origIm, idx) => {
          const im = info.images[idx];
          if (!im) return;
          im.x = (scaled.anchorX + (origIm.x * w - scaled.anchorX) * fx) / w;
          im.yPx = scaled.anchorY + (origIm.yPx - scaled.anchorY) * fy;
          im.w = origIm.w * fx;
          im.hPx = origIm.hPx * fy;
        });

        const nextB = computeBoundsPx(
          info,
          canvas._mdSelection.strokeIndices,
          canvas._mdSelection.imageIndices
        );
        if (nextB) canvas._mdSelection.boundsPx = nextB;
        if (canvas._mdSelection.imageIndices.size > 0) {
          this.renderMdImages(canvas._imgCanvas, info.images);
        }
        positionMdBar();
        this.renderMdInkCanvas(canvas, info.strokes);
        return;
      }

      if (laserPts) {
        for (const sp of sampled.samples) {
          laserPts.push(mapSampleToMdPos(rect, sp.clientX, sp.clientY, sp.p));
        }
        if (sampled.samples.length === 0) laserPts.push(latestPt);
        if (laserPts.length > 22) laserPts = laserPts.slice(-22);
        scheduleActiveLayer();
        return;
      }

      if (shapeOrigin && shapePreview) {
        shapePreview.points = buildShapeStrokePoints(
          this.shapeType || "rect",
          shapeOrigin,
          latestPt,
          { yKey: "yPx", scaleX: w, scaleY: 1 }
        );
        scheduleActiveLayer();
        return;
      }

      if (lassoPts) {
        for (const sp of sampled.samples) {
          const npt = mapSampleToMdPos(rect, sp.clientX, sp.clientY, sp.p);
          const prev = lassoPts[lassoPts.length - 1];
          if (!prev || Math.hypot((npt.x - prev.x) * w, npt.yPx - prev.yPx) >= 3.2) {
            lassoPts.push(npt);
          }
        }
        scheduleActiveLayer();
        return;
      }

      if (this.directPenTool === "eraser") {
        if (sampled.samples.length > 0) {
          for (const sp of sampled.samples) {
            eraseNear(info, mapSampleToMdPos(rect, sp.clientX, sp.clientY, sp.p));
          }
        } else {
          eraseNear(info, latestPt);
        }
        return;
      }

      if (activeStroke) {
        if (this.rulerMode) {
          const startPt = activeStroke.points[0];
          const snappedEnd = snapStraightEndpoint(startPt, latestPt, w, 1);
          activeStroke.points = [{ ...startPt }, snappedEnd];
          activeStroke._straightened = true;
          predictedPoints = null;
          scheduleActiveLayer();
          return;
        }
        const res = straightener.move(
          sampled.latestClientX,
          sampled.latestClientY,
          latestPt
        );
        if (res.straightened && res.startPt) {
          const snappedEnd = snapStraightEndpoint(res.startPt, latestPt, w, 1);
          activeStroke.points = [{ ...res.startPt }, snappedEnd];
          activeStroke._straightened = true;
          predictedPoints = null;
          scheduleActiveLayer();
          return;
        }

        const pts = activeStroke.points;
        for (const sp of sampled.samples) {
          const npt = mapSampleToMdPos(rect, sp.clientX, sp.clientY, sp.p);
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot((npt.x - prev.x) * w, npt.yPx - prev.yPx) >= 0.75) {
            pts.push(npt);
          }
        }

        const predSamples = sampler.samplePredictedEvents(e, 3);
        predictedPoints = predSamples
          ? predSamples.map((ps) => mapSampleToMdPos(rect, ps.clientX, ps.clientY, ps.p))
          : null;

        scheduleActiveLayer();
      }
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      activePointerType = "";
      activeCanvas._isDrawing = false;
      if (!activeCanvas._multiTouchActive) {
        activeCanvas._touchActionUnrolled = false;
      }
      cancelActiveRaf();
      sampler.reset();
      straightener.end();
      predictedPoints = null;
      eraserCursor = null;

      const info = getMdInfo();
      if (!info) {
        activeStroke = null;
        shapeOrigin = null;
        shapePreview = null;
        lassoPts = null;
        laserPts = null;
        dragMode = null;
        erasedSomething = false;
        strokeRedoSnapshot = null;
        flushActiveLayer();
        return;
      }

      if (dragMode) {
        dragMode = null;
        dragLastPt = null;
        resizeStartBounds = null;
        resizeSnapshot = null;
        strokeRedoSnapshot = null;
        this.scheduleSaveMdInk(info.mdFile);
        return;
      }

      if (laserPts) {
        laserPts = null;
        strokeRedoSnapshot = null;
        flushActiveLayer();
        return;
      }

      if (shapeOrigin && shapePreview) {
        const origin = shapeOrigin;
        const preview = shapePreview;
        shapeOrigin = null;
        shapePreview = null;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const rect = activeCanvas.getBoundingClientRect();
        const endPt = mapSampleToMdPos(rect, e.clientX, e.clientY, 0.55);
        const dragPx = Math.hypot((endPt.x - origin.x) * w, endPt.yPx - origin.yPx);
        if (e.type === "pointercancel" || dragPx < 6) {
          if (this.mdUndoStack.length > 0) this.mdUndoStack.pop();
          if (strokeRedoSnapshot !== null) this.mdRedoStack = strokeRedoSnapshot;
          strokeRedoSnapshot = null;
          flushActiveLayer();
          return;
        }
        strokeRedoSnapshot = null;
        preview.points = buildShapeStrokePoints(this.shapeType || "rect", origin, endPt, {
          yKey: "yPx",
          scaleX: w,
          scaleY: 1,
        });
        info.strokes.push(preview);
        this.renderMdInkCanvas(canvas, info.strokes);
        this.scheduleSaveMdInk(info.mdFile);
        return;
      }

      if (lassoPts) {
        strokeRedoSnapshot = null;
        const w = canvas._cssW || activeCanvas.clientWidth || 1;
        const polyPx = lassoPts.map((p) => ({ x: p.x * w, y: p.yPx }));
        let spanPx = 0;
        for (let i = 1; i < polyPx.length; i++) {
          spanPx += Math.hypot(polyPx[i].x - polyPx[i - 1].x, polyPx[i].y - polyPx[i - 1].y);
        }
        lassoPts = null;

        if (spanPx < 14 && polyPx.length > 0) {
          const tap = polyPx[0];
          for (let i = info.images.length - 1; i >= 0; i--) {
            const im = info.images[i];
            if (
              tap.x >= im.x * w &&
              tap.x <= (im.x + im.w) * w &&
              tap.y >= im.yPx &&
              tap.y <= im.yPx + im.hPx
            ) {
              showMdSelection(new Set(), new Set([i]));
              return;
            }
          }
          flushActiveLayer();
          return;
        }

        const strokeIndices = new Set();
        if (this.lassoIncludeStrokes) {
          info.strokes.forEach((s, idx) => {
            if (strokeInPolygon(s.points, polyPx, w, 1)) strokeIndices.add(idx);
          });
        }
        const imageIndices = new Set();
        if (this.lassoIncludeImages) {
          info.images.forEach((im, idx) => {
            if (
              rectIntersectsPolygon(
                { x: im.x * w, y: im.yPx, w: im.w * w, h: im.hPx },
                polyPx
              )
            ) {
              imageIndices.add(idx);
            }
          });
        }

        if (strokeIndices.size > 0 || imageIndices.size > 0) {
          showMdSelection(strokeIndices, imageIndices);
        } else {
          flushActiveLayer();
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        info.strokes.push(activeStroke);
        this.noteInkDiagSaved(info.strokes.length, activeStroke);
        activeStroke = null;
        strokeRedoSnapshot = null;
        this.renderMdInkCanvas(canvas, info.strokes);
        this.scheduleSaveMdInk(info.mdFile);
      } else if (this.directPenTool === "eraser") {
        flushActiveLayer();
        if (erasedSomething) {
          this.scheduleSaveMdInk(info.mdFile);
        } else {
          if (this.mdUndoStack.length > 0) this.mdUndoStack.pop();
          if (strokeRedoSnapshot !== null) this.mdRedoStack = strokeRedoSnapshot;
        }
        erasedSomething = false;
        strokeRedoSnapshot = null;
      } else {
        strokeRedoSnapshot = null;
      }
    };

    activeCanvas.addEventListener("pointerup", finishStroke);
    activeCanvas.addEventListener("pointercancel", finishStroke);
  }

  async pasteClipboardToMd(canvas, offsetX = 0.08, offsetYPx = 40) {
    const clip = this.lassoClipboard;
    if (!clip) {
      new Notice("クリップボードが空です。");
      return;
    }
    const mdFile = canvas._mdFile;
    if (!mdFile) return;

    if (clip.type === "crop_image" && clip.imagePath) {
      const f = this.app.vault.getAbstractFileByPath(clip.imagePath);
      if (f instanceof TFile) {
        await this.insertImageIntoActiveMdHost(f);
      }
      return;
    }

    if (clip.type !== "selection") return;
    const data = await this.loadMdInkData(mdFile);
    this.pushMdUndo(mdFile.path, data.strokes, data.images);

    const newStrokes = new Set();
    const newImages = new Set();
    for (const s of clip.strokes || []) {
      const idx = data.strokes.length;
      data.strokes.push({
        ...s,
        points: s.points.map((p) => ({
          ...p,
          x: Math.min(1, Math.max(0, p.x + offsetX)),
          yPx:
            typeof p.yPxOffset === "number"
              ? Math.max(10, p.yPxOffset + offsetYPx)
              : Math.max(10, (p.y ?? 0.1) * 700 + offsetYPx),
        })),
      });
      newStrokes.add(idx);
    }
    for (const im of clip.images || []) {
      const idx = data.images.length;
      data.images.push({
        id: `img_${Date.now()}_${idx}`,
        path: im.path,
        x: Math.min(0.95 - im.w, Math.max(0, im.x + offsetX)),
        yPx:
          typeof im.yPxOffset === "number"
            ? Math.max(10, im.yPxOffset + offsetYPx)
            : Math.max(10, offsetYPx),
        w: im.w,
        hPx: im.hPx || 180,
      });
      newImages.add(idx);
    }

    await this.renderMdImages(canvas._imgCanvas, data.images);
    if (typeof canvas._selectMdItems === "function") {
      canvas._selectMdItems(newStrokes, newImages);
    }
    this.scheduleSaveMdInk(mdFile);
  }

  async pasteLassoClipboardToActiveTarget() {
    if (!this.lassoClipboard) {
      new Notice("クリップボードが空です（投げ縄または切抜AIでコピーしてください）");
      return;
    }
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      await this.getActiveGoodNotesView()?.pasteClipboardToVisiblePage();
      return;
    }
    if (kind === "pdf") {
      const pageEl = this.getVisiblePdfPageEl();
      const canvas = pageEl?.querySelector("canvas.pdf-direct-ink-canvas");
      if (canvas) await this.pasteClipboardToPdfPage(canvas, 0.12, 0.12);
      return;
    }
    if (kind === "md") {
      const host = this.findActiveMdHost();
      const canvas = host?.querySelector("canvas.md-direct-ink-canvas");
      if (canvas) await this.pasteClipboardToMd(canvas, 0.1, 80);
    }
  }

  clearDirectInkSelections(kind = null) {
    const clearCanvasList = (canvases, prop, renderActive) => {
      for (const c of canvases) {
        c[prop] = null;
        if (c._selBarEl) {
          c._selBarEl.remove();
          c._selBarEl = null;
        }
        if (c._activeCanvas) {
          renderActive(c._activeCanvas);
        }
      }
    };
    if (!kind || kind === "pdf") {
      const pdfRoot = this.getActivePdfRoot() || document;
      if (typeof pdfRoot?.querySelectorAll === "function") {
        clearCanvasList(
          pdfRoot.querySelectorAll("canvas.pdf-direct-ink-canvas"),
          "_pdfSelection",
          (ac) => this.renderPageActiveCanvas(ac)
        );
      }
    }
    if (!kind || kind === "md") {
      const mdRoot =
        document.querySelector(".workspace-leaf.mod-active") ||
        this.findActiveMdHost() ||
        document;
      if (typeof mdRoot?.querySelectorAll === "function") {
        clearCanvasList(
          mdRoot.querySelectorAll("canvas.md-direct-ink-canvas"),
          "_mdSelection",
          (ac) => this.renderMdActiveCanvas(ac)
        );
      }
    }
  }

  undoMdInk() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;

    for (let i = this.mdUndoStack.length - 1; i >= 0; i--) {
      if (this.mdUndoStack[i].mdPath === mdFile.path) {
        this.clearDirectInkSelections("md");
        const entry = this.mdUndoStack.splice(i, 1)[0];
        const data = this.mdInkCache.get(mdFile.path);
        if (data) {
          this.mdRedoStack.push({
            mdPath: mdFile.path,
            strokesSnapshot: (data.strokes || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
            imagesSnapshot: (data.images || []).map((im) => ({ ...im })),
          });
          data.strokes = entry.strokesSnapshot;
          data.images = entry.imagesSnapshot || [];
          this.scheduleSaveMdInk(mdFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる操作がありません。");
  }

  redoMdInk() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;
    for (let i = this.mdRedoStack.length - 1; i >= 0; i--) {
      if (this.mdRedoStack[i].mdPath === mdFile.path) {
        this.clearDirectInkSelections("md");
        const entry = this.mdRedoStack.splice(i, 1)[0];
        const data = this.mdInkCache.get(mdFile.path);
        if (data) {
          this.mdUndoStack.push({
            mdPath: mdFile.path,
            strokesSnapshot: (data.strokes || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
            imagesSnapshot: (data.images || []).map((im) => ({ ...im })),
          });
          data.strokes = entry.strokesSnapshot;
          data.images = entry.imagesSnapshot || [];
          this.scheduleSaveMdInk(mdFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("やり直せる操作がありません。");
  }

  clearActiveMdInk() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;
    const data = this.mdInkCache.get(mdFile.path);
    if (!data || (!data.strokes.length && !(data.images || []).length)) {
      new Notice("消去する書き込みがありません。");
      return;
    }
    if (!window.confirm(`「${mdFile.basename}」のノート手書き・画像をすべて消去しますか？`)) {
      return;
    }
    this.clearDirectInkSelections("md");
    data.strokes = [];
    data.images = [];
    this.scheduleSaveMdInk(mdFile);
    this.scheduleInkSync();
    new Notice("ノートの手書きと画像を全消去しました。");
  }

  undoDirectInk() {
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      this.getActiveGoodNotesView()?.undo();
      return;
    }
    if (kind === "md") {
      this.undoMdInk();
      return;
    }

    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) return;

    for (let i = this.directUndoStack.length - 1; i >= 0; i--) {
      if (this.directUndoStack[i].pdfPath === pdfFile.path) {
        this.clearDirectInkSelections("pdf");
        const entry = this.directUndoStack.splice(i, 1)[0];
        const data = this.inkCache.get(pdfFile.path);
        if (data) {
          this.directRedoStack.push({
            pdfPath: pdfFile.path,
            pageNumber: entry.pageNumber,
            strokesSnapshot: (data.pages[entry.pageNumber] || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
            imagesSnapshot: (data.pageImages?.[entry.pageNumber] || []).map((im) => ({
              ...im,
            })),
            textsSnapshot: (data.texts?.[entry.pageNumber] || []).map((t) => ({ ...t })),
          });
          data.pages[entry.pageNumber] = entry.strokesSnapshot;
          if (!data.pageImages) data.pageImages = {};
          data.pageImages[entry.pageNumber] = entry.imagesSnapshot || [];
          if (!data.texts) data.texts = {};
          data.texts[entry.pageNumber] = entry.textsSnapshot || [];
          this.scheduleSaveInk(pdfFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる操作がありません。");
  }

  redoDirectInk() {
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      this.getActiveGoodNotesView()?.redo();
      return;
    }
    if (kind === "md") {
      this.redoMdInk();
      return;
    }

    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) return;

    for (let i = this.directRedoStack.length - 1; i >= 0; i--) {
      if (this.directRedoStack[i].pdfPath === pdfFile.path) {
        this.clearDirectInkSelections("pdf");
        const entry = this.directRedoStack.splice(i, 1)[0];
        const data = this.inkCache.get(pdfFile.path);
        if (data) {
          this.directUndoStack.push({
            pdfPath: pdfFile.path,
            pageNumber: entry.pageNumber,
            strokesSnapshot: (data.pages[entry.pageNumber] || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
            imagesSnapshot: (data.pageImages?.[entry.pageNumber] || []).map((im) => ({
              ...im,
            })),
            textsSnapshot: (data.texts?.[entry.pageNumber] || []).map((t) => ({ ...t })),
          });
          data.pages[entry.pageNumber] = entry.strokesSnapshot;
          if (!data.pageImages) data.pageImages = {};
          data.pageImages[entry.pageNumber] = entry.imagesSnapshot || [];
          if (!data.texts) data.texts = {};
          data.texts[entry.pageNumber] = entry.textsSnapshot || [];
          this.scheduleSaveInk(pdfFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("やり直せる操作がありません。");
  }

  clearActivePdfInk() {
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      this.getActiveGoodNotesView()?.clearAllPages();
      return;
    }
    if (kind === "md") {
      this.clearActiveMdInk();
      return;
    }

    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) return;
    const data = this.inkCache.get(pdfFile.path);
    if (!data) return;

    const total =
      Object.values(data.pages || {}).reduce((sum, arr) => sum + arr.length, 0) +
      Object.values(data.pageImages || {}).reduce((sum, arr) => sum + arr.length, 0) +
      Object.values(data.texts || {}).reduce((sum, arr) => sum + arr.length, 0);
    if (total === 0) {
      new Notice("消去する書き込みがありません。");
      return;
    }

    if (!window.confirm(`「${pdfFile.basename}」の直接書き込み・画像をすべて消去しますか？`)) {
      return;
    }
    this.clearDirectInkSelections("pdf");
    data.pages = {};
    data.pageImages = {};
    data.texts = {};
    this.scheduleSaveInk(pdfFile);
    this.scheduleInkSync();
    new Notice("直接書き込みと画像を全消去しました。");
  }

  async insertStampIntoActiveTarget(stampId, color = null) {
    const kind = this.getActiveTargetKind();
    if (!kind) {
      new Notice("先にPDF・手書きノート・またはMarkdownノートを開いてください。");
      return;
    }
    const stampColor = color || this.directBaseColor || "#111111";
    const tapeColor = this.settings.tapeColor || "#ffd66e";

    if (kind === "goodnotes") {
      const view = this.getActiveGoodNotesView();
      if (!view || !view.docData || !view.pageEls.length) return;
      const pageIdx = view.getVisiblePageIndex();
      const pageDef = view.docData.pages[pageIdx];
      const entry = view.pageEls[pageIdx];
      if (!pageDef || !entry) return;
      const w = entry._inkCssW || entry.inkCanvas.clientWidth || 600;
      const h = entry._inkCssH || entry.inkCanvas.clientHeight || 840;
      const strokes = buildStampStrokes(stampId, stampColor, {
        yKey: "y",
        cx: 0.5,
        cy: 0.5,
        scaleX: w,
        scaleY: h,
        widthNorm: 0.0042,
        tapeColor,
      });
      if (!strokes.length) return;
      view.pushUndo(pageIdx);
      const addedIndices = new Set();
      for (const s of strokes) {
        addedIndices.add(pageDef.strokes.length);
        pageDef.strokes.push(s);
      }
      this.directWriteMode = true;
      this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
      this.directPenTool = "lasso";
      this.closeDockPopover();
      this.refreshDockUI();
      view.updateAllCanvasInteractivity();
      view.showSelectionUI(pageIdx, addedIndices, new Set(), new Set());
      view.requestSave();
      new Notice("要素を挿入しました（移動・拡大縮小できます）");
      return;
    }

    if (kind === "pdf") {
      const pdfFile = this.getActivePdfFile();
      if (!pdfFile) return;
      await this.syncDirectInkOverlays();
      const pageEl = this.getVisiblePdfPageEl();
      if (!pageEl) {
        new Notice("PDFのページ領域を取得できませんでした。");
        return;
      }
      const pageNumber = pageEl.getAttribute("data-page-number") || "1";
      const inkData = await this.loadInkData(pdfFile);
      if (!inkData.pages[pageNumber]) inkData.pages[pageNumber] = [];
      const w = pageEl.clientWidth || 600;
      const h = pageEl.clientHeight || 840;
      const strokes = buildStampStrokes(stampId, stampColor, {
        yKey: "y",
        cx: 0.5,
        cy: 0.5,
        scaleX: w,
        scaleY: h,
        widthNorm: 0.0042,
        tapeColor,
      });
      if (!strokes.length) return;
      this.pushPdfUndo(
        pdfFile.path,
        pageNumber,
        inkData.pages[pageNumber],
        inkData.pageImages?.[pageNumber] || [],
        inkData.texts?.[pageNumber] || []
      );
      const addedIndices = new Set();
      for (const s of strokes) {
        addedIndices.add(inkData.pages[pageNumber].length);
        inkData.pages[pageNumber].push(s);
      }
      this.directWriteMode = true;
      this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
      this.directPenTool = "lasso";
      this.closeDockPopover();
      this.refreshDockUI();
      this.bumpPdfInkVersion(pdfFile, { ink: true, images: false });
      await this.syncDirectInkOverlays();
      const inkCanvas = pageEl.querySelector("canvas.pdf-direct-ink-canvas");
      if (inkCanvas && typeof inkCanvas._selectPdfItems === "function") {
        inkCanvas._selectPdfItems(addedIndices, new Set(), new Set());
      }
      this.scheduleSaveInk(pdfFile, { skipVersionBump: true });
      new Notice("要素を挿入しました（移動・拡大縮小できます）");
      return;
    }

    if (kind === "md") {
      const mdFile = this.getActiveMdFile();
      if (!mdFile) return;
      await this.syncMdInkOverlay();
      const host = this.findActiveMdHost();
      const inkCanvas = host?.querySelector("canvas.md-direct-ink-canvas");
      const data = await this.loadMdInkData(mdFile);
      const w = host ? Math.max(200, host.clientWidth) : 600;
      const leafEl = document.querySelector(".workspace-leaf.mod-active .view-content");
      const cyPx = leafEl ? leafEl.scrollTop + 200 : 200;
      const strokes = buildStampStrokes(stampId, stampColor, {
        yKey: "yPx",
        cx: 0.5,
        cy: cyPx,
        scaleX: w,
        scaleY: 1,
        widthNorm: 0.0042,
        tapeColor,
      });
      if (!strokes.length) return;
      this.pushMdUndo(mdFile.path, data.strokes, data.images);
      const addedIndices = new Set();
      for (const s of strokes) {
        addedIndices.add(data.strokes.length);
        data.strokes.push(s);
      }
      this.directWriteMode = true;
      this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
      this.directPenTool = "lasso";
      this.closeDockPopover();
      this.refreshDockUI();
      await this.syncMdInkOverlay();
      if (inkCanvas && typeof inkCanvas._selectMdItems === "function") {
        inkCanvas._selectMdItems(addedIndices, new Set());
      }
      this.scheduleSaveMdInk(mdFile);
      new Notice("要素を挿入しました（移動・拡大縮小できます）");
    }
  }

  async transcribeSelectionItems({
    strokes = [],
    images = [],
    texts = [],
    boundsPx,
    pageW = 600,
    pageH = 840,
    isMd = false,
  }) {
    if (!this.settings.apiKey) {
      new Notice("設定画面で Gemini API キーを入力してください。");
      return;
    }
    if (!boundsPx) return;

    const bw = Math.max(40, boundsPx.maxX - boundsPx.minX);
    const bh = Math.max(40, boundsPx.maxY - boundsPx.minY);
    const pad = 20;
    const scale = Math.min(2.5, Math.max(1.5, 900 / Math.max(bw, bh, 1)));

    const outCanvas = document.createElement("canvas");
    outCanvas.width = Math.max(64, Math.round((bw + pad * 2) * scale));
    outCanvas.height = Math.max(64, Math.round((bh + pad * 2) * scale));
    const ctx = outCanvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);

    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(pad - boundsPx.minX, pad - boundsPx.minY);

    for (const im of images) {
      const f = this.app.vault.getAbstractFileByPath(im.path);
      if (!(f instanceof TFile)) continue;
      try {
        const imgEl = await this.getTemplateImage(f);
        if (imgEl) {
          if (isMd) {
            ctx.drawImage(imgEl, im.x * pageW, im.yPx, im.w * pageW, im.hPx);
          } else {
            ctx.drawImage(imgEl, im.x * pageW, im.y * pageH, im.w * pageW, im.h * pageH);
          }
        }
      } catch (_) {}
    }

    const mapX = (p) => p.x * pageW;
    const mapY = isMd ? (p) => p.yPx : (p) => p.y * pageH;
    const dynamicFeel = this.settings.dynamicStrokeFeel !== false;
    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1.2, (s.widthNorm || 0.0032) * pageW), {
        showEndpointHandle: false,
        dynamicFeel,
        tapeRevealed: false,
      });
    }
    if (!isMd && texts.length > 0) {
      drawTextsCommon(ctx, texts, pageW, pageH);
    }
    ctx.restore();

    const base64Png = outCanvas.toDataURL("image/png").split(",")[1];
    new Notice("Gemini で手書き文字を書き起こし中...", 4000);
    try {
      const result = await this.callGeminiMultimodal(
        "この手書きをテキストに書き起こしてください。数式が含まれる場合は必要に応じてLaTeX（$...$）を用い、余計な前置きや解説は省いて書き起こし結果のみ出力してください。",
        base64Png,
        null,
        null
      );
      try {
        await navigator.clipboard.writeText(result);
        new Notice("文字起こし結果をクリップボードにコピーしました");
      } catch (_) {}
      new TranscribeResultModal(this.app, result).open();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      new Notice(`文字起こしエラー: ${msg}`, 8000);
    }
  }

  // =========================================================================
  // 新規ノート作成（GoodNotes風 .handnote / 固定 A4 PDF / テンプレート）
  // =========================================================================
  openCreateA4Modal() {
    if (this.isViewerMode()) {
      new Notice("閲覧専用モードです。隅のボタンかコマンドで編集に切り替えてください。");
      return;
    }
    new CreateA4NoteModal(this.app, this).open();
  }

  generateA4PdfBytes({ paperType = "grid", pageCount = 3, landscape = false }) {
    const W = landscape ? 841.89 : 595.28;
    const H = landscape ? 595.28 : 841.89;
    const pages = Math.min(30, Math.max(1, Math.round(pageCount)));

    const cmds = [];
    if (paperType === "grid") {
      const step = 14.1732;
      cmds.push("q");
      let col = 0;
      for (let x = step; x < W - 1; x += step) {
        col += 1;
        cmds.push(col % 5 === 0 ? "0.76 0.80 0.86 RG 0.55 w" : "0.87 0.90 0.94 RG 0.35 w");
        cmds.push(`${x.toFixed(2)} 0 m ${x.toFixed(2)} ${H.toFixed(2)} l S`);
      }
      let row = 0;
      for (let y = H - step; y > 1; y -= step) {
        row += 1;
        cmds.push(row % 5 === 0 ? "0.76 0.80 0.86 RG 0.55 w" : "0.87 0.90 0.94 RG 0.35 w");
        cmds.push(`0 ${y.toFixed(2)} m ${W.toFixed(2)} ${y.toFixed(2)} l S`);
      }
      cmds.push("Q");
    } else if (paperType === "dot") {
      const step = 14.1732;
      cmds.push("q 0.72 0.76 0.82 RG 1.35 w 1 J");
      for (let x = step; x < W - 1; x += step) {
        for (let y = H - step; y > 1; y -= step) {
          cmds.push(
            `${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 0.01).toFixed(2)} ${y.toFixed(2)} l S`
          );
        }
      }
      cmds.push("Q");
    } else if (paperType === "lined") {
      const step = 19.8425;
      const marginX = 36;
      const topMargin = 54;
      const bottomMargin = 42;
      cmds.push("q 0.78 0.82 0.88 RG 0.45 w");
      for (let y = H - topMargin; y >= bottomMargin; y -= step) {
        cmds.push(
          `${marginX.toFixed(2)} ${y.toFixed(2)} m ${(W - marginX).toFixed(2)} ${y.toFixed(2)} l S`
        );
      }
      cmds.push("Q");
    } else if (paperType === "cornell") {
      const step = 19.8425;
      const mx = 28;
      const headerY = H - 74;
      const cueX = W * 0.28;
      const summaryY = 110;
      cmds.push("q 0.87 0.90 0.94 RG 0.45 w");
      for (let y = headerY - step; y > summaryY + 4; y -= step) {
        cmds.push(
          `${(cueX + 6).toFixed(2)} ${y.toFixed(2)} m ${(W - mx).toFixed(2)} ${y.toFixed(2)} l S`
        );
      }
      cmds.push("0.56 0.63 0.72 RG 1.0 w");
      cmds.push(
        `${mx.toFixed(2)} ${headerY.toFixed(2)} m ${(W - mx).toFixed(2)} ${headerY.toFixed(2)} l S`
      );
      cmds.push(`${cueX.toFixed(2)} ${headerY.toFixed(2)} m ${cueX.toFixed(2)} ${summaryY.toFixed(2)} l S`);
      cmds.push(
        `${mx.toFixed(2)} ${summaryY.toFixed(2)} m ${(W - mx).toFixed(2)} ${summaryY.toFixed(2)} l S`
      );
      cmds.push("Q");
    }

    const streamContent = cmds.length ? `${cmds.join("\n")}\n` : "";
    const objects = [];
    const kids = [];
    for (let i = 0; i < pages; i++) {
      kids.push(`${4 + i} 0 R`);
    }

    objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    objects.push(
      `2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>\nendobj\n`
    );
    objects.push(
      `3 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}endstream\nendobj\n`
    );

    for (let i = 0; i < pages; i++) {
      const objId = 4 + i;
      objects.push(
        `${objId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(
          2
        )} ${H.toFixed(2)}] /Contents 3 0 R /Resources << >> >>\nendobj\n`
      );
    }

    const header = "%PDF-1.4\n";
    let body = header;
    const offsets = [];
    for (const obj of objects) {
      offsets.push(body.length);
      body += obj;
    }

    const xrefStart = body.length;
    const total = objects.length + 1;
    let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (const off of offsets) {
      xref += `${String(off).padStart(10, "0")} 00000 n \n`;
    }

    const trailer = `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    const pdfStr = body + xref + trailer;

    const bytes = new Uint8Array(pdfStr.length);
    for (let i = 0; i < pdfStr.length; i++) {
      bytes[i] = pdfStr.charCodeAt(i) & 0xff;
    }
    return bytes.buffer;
  }

  async createAndOpenGoodNotesNote({
    fileName,
    folder,
    paperType,
    templatePath,
    pageCount,
    landscape,
  }) {
    const cleanFolder = sanitizeFolderPath(folder);
    if (cleanFolder) await this.ensureFolder(cleanFolder);

    let safeName = (fileName || "Note").trim().replace(/[\\/:*?"<>|]/g, "_");
    if (!safeName.toLowerCase().endsWith(`.${HANDNOTE_EXT}`)) {
      safeName += `.${HANDNOTE_EXT}`;
    }

    let targetPath = cleanFolder ? `${cleanFolder}/${safeName}` : safeName;
    if (this.app.vault.getAbstractFileByPath(targetPath)) {
      const base = safeName.slice(0, -(HANDNOTE_EXT.length + 1));
      targetPath = cleanFolder
        ? `${cleanFolder}/${base}_${Date.now()}.${HANDNOTE_EXT}`
        : `${base}_${Date.now()}.${HANDNOTE_EXT}`;
    }

    const count = Math.min(30, Math.max(1, Math.round(pageCount || 1)));
    const pages = [];
    for (let i = 0; i < count; i++) {
      pages.push({
        id: `p_${Date.now()}_${i + 1}`,
        paperType,
        templatePath: templatePath || "",
        landscape: !!landscape,
        templatePage: i + 1,
        images: [],
        strokes: [],
      });
    }

    const docObj = {
      version: 1,
      paperType,
      templatePath: templatePath || "",
      landscape: !!landscape,
      pages,
    };

    const createdFile = await this.app.vault.create(
      targetPath,
      JSON.stringify(docObj, null, 2)
    );
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(createdFile);

    this.directWriteMode = true;
    this.onDrawIntent(); // v0.7.6: 描画意図のある操作（scroll のときだけ draw へ戻す。auto は維持）
    this.refreshDockUI();
    new Notice(`手書きノートを作成しました: ${createdFile.path}`);
  }

  async createAndOpenA4Note({
    fileName,
    folder,
    paperType,
    templatePath,
    pageCount,
    landscape,
  }) {
    const cleanFolder = sanitizeFolderPath(folder);
    if (cleanFolder) await this.ensureFolder(cleanFolder);

    let safeName = (fileName || "A4_Note").trim().replace(/[\\/:*?"<>|]/g, "_");
    if (!safeName.toLowerCase().endsWith(".pdf")) {
      safeName += ".pdf";
    }

    let targetPath = cleanFolder ? `${cleanFolder}/${safeName}` : safeName;
    if (this.app.vault.getAbstractFileByPath(targetPath)) {
      const base = safeName.slice(0, -4);
      targetPath = cleanFolder
        ? `${cleanFolder}/${base}_${Date.now()}.pdf`
        : `${base}_${Date.now()}.pdf`;
    }

    let pdfBuffer;
    if (paperType === "template" && templatePath) {
      const tplFile = this.app.vault.getAbstractFileByPath(templatePath);
      if (!(tplFile instanceof TFile)) {
        throw new Error("選択したテンプレートファイルが見つかりませんでした。");
      }
      if (tplFile.extension.toLowerCase() !== "pdf") {
        throw new Error(
          "固定PDF形式ではPDFテンプレートのみ利用できます（画像はGoodNotes風形式をご利用ください）。"
        );
      }
      pdfBuffer = await this.app.vault.readBinary(tplFile);
    } else {
      pdfBuffer = this.generateA4PdfBytes({ paperType, pageCount, landscape });
    }

    const createdFile = await this.app.vault.createBinary(targetPath, pdfBuffer);
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(createdFile);

    window.setTimeout(() => {
      this.toggleDirectWriteMode(true);
    }, 450);

    new Notice(`A4 PDFノートを作成しました: ${createdFile.path}`);
  }

  // =========================================================================
  // 範囲選択（四角 ＆ 投げ縄切り取り）→ 無限ホワイトボード → Gemini 質問・保存
  // =========================================================================
  startAreaSelection() {
    if (this.isViewerMode()) {
      new Notice("閲覧専用モードです。隅のボタンかコマンドで編集に切り替えてください。");
      return;
    }
    const activeFile = this.app.workspace.getActiveFile();
    const kind = this.getActiveTargetKind();
    if (!activeFile || !kind) {
      new Notice("先にPDF・手書きノート・またはMarkdownノートを開いてください。");
      return;
    }

    this.cleanupUI();

    const overlay = document.body.createDiv({ cls: "pdf-sketch-overlay" });
    this.overlayEl = overlay;

    const modeBar = overlay.createDiv({ cls: "pdf-sketch-overlay-bar" });
    modeBar.addEventListener("pointerdown", (e) => e.stopPropagation());
    modeBar.addEventListener("pointerup", (e) => e.stopPropagation());

    let cropMode = "rect";
    const rectBtn = modeBar.createEl("button", {
      text: "▭ 四角で切り取り",
      cls: "is-active",
    });
    const lassoBtn = modeBar.createEl("button", { text: "➰ 投げ縄で切り取り" });
    const cancelBtn = modeBar.createEl("button", { text: "✕ キャンセル" });

    const selectionBox = overlay.createDiv({ cls: "pdf-sketch-selection-box" });
    const lassoCanvas = overlay.createEl("canvas", { cls: "pdf-sketch-overlay-canvas" });
    const dpr = window.devicePixelRatio || 1;
    lassoCanvas.width = Math.round(window.innerWidth * dpr);
    lassoCanvas.height = Math.round(window.innerHeight * dpr);
    lassoCanvas.style.width = `${window.innerWidth}px`;
    lassoCanvas.style.height = `${window.innerHeight}px`;
    const lCtx = lassoCanvas.getContext("2d");
    lCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const hint = overlay.createDiv({
      cls: "pdf-sketch-hint",
      text: "疑問のある箇所をドラッグして四角で囲んでください",
    });

    rectBtn.onclick = () => {
      cropMode = "rect";
      rectBtn.addClass("is-active");
      lassoBtn.removeClass("is-active");
      hint.setText("疑問のある箇所をドラッグして四角で囲んでください");
    };
    lassoBtn.onclick = () => {
      cropMode = "lasso";
      lassoBtn.addClass("is-active");
      rectBtn.removeClass("is-active");
      hint.setText("切り抜きたい形を自由な輪（投げ縄）で囲んでください");
    };
    cancelBtn.onclick = () => this.cleanupUI();

    let startX = 0;
    let startY = 0;
    let isDragging = false;
    let lassoPts = [];

    const drawOverlayLasso = () => {
      lCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      if (lassoPts.length < 2) return;
      lCtx.save();
      lCtx.strokeStyle = "#1a73e8";
      lCtx.fillStyle = "rgba(26, 115, 232, 0.16)";
      lCtx.lineWidth = 2.5;
      lCtx.setLineDash([6, 4]);
      lCtx.beginPath();
      lCtx.moveTo(lassoPts[0].x, lassoPts[0].y);
      for (let i = 1; i < lassoPts.length; i++) {
        lCtx.lineTo(lassoPts[i].x, lassoPts[i].y);
      }
      lCtx.closePath();
      lCtx.fill();
      lCtx.stroke();
      lCtx.restore();
    };

    overlay.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".pdf-sketch-overlay-bar")) return;
      e.preventDefault();
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      hint.style.display = "none";

      if (cropMode === "rect") {
        selectionBox.style.left = `${startX}px`;
        selectionBox.style.top = `${startY}px`;
        selectionBox.style.width = "0px";
        selectionBox.style.height = "0px";
        selectionBox.style.display = "block";
      } else {
        lassoPts = [{ x: e.clientX, y: e.clientY }];
        drawOverlayLasso();
      }
    });

    overlay.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      if (cropMode === "rect") {
        const left = Math.min(startX, e.clientX);
        const top = Math.min(startY, e.clientY);
        const width = Math.abs(e.clientX - startX);
        const height = Math.abs(e.clientY - startY);
        selectionBox.style.left = `${left}px`;
        selectionBox.style.top = `${top}px`;
        selectionBox.style.width = `${width}px`;
        selectionBox.style.height = `${height}px`;
      } else {
        const prev = lassoPts[lassoPts.length - 1];
        if (!prev || Math.hypot(e.clientX - prev.x, e.clientY - prev.y) >= 4) {
          lassoPts.push({ x: e.clientX, y: e.clientY });
          drawOverlayLasso();
        }
      }
    });

    overlay.addEventListener("pointerup", () => {
      if (!isDragging) return;
      isDragging = false;

      let selRect;
      let finalPolygon = null;

      if (cropMode === "rect") {
        selRect = selectionBox.getBoundingClientRect();
      } else {
        if (lassoPts.length < 3) {
          overlay.remove();
          this.overlayEl = null;
          return;
        }
        let minX = Infinity,
          minY = Infinity,
          maxX = -Infinity,
          maxY = -Infinity;
        for (const p of lassoPts) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        selRect = {
          left: minX,
          top: minY,
          right: maxX,
          bottom: maxY,
          width: maxX - minX,
          height: maxY - minY,
        };
        finalPolygon = lassoPts;
      }

      overlay.remove();
      this.overlayEl = null;

      if (selRect.width < 15 || selRect.height < 15) return;

      const crop = this.cropActiveCanvas(selRect, kind, finalPolygon);
      if (!crop) {
        new Notice("描画領域を取得できませんでした。");
        return;
      }

      this.openSketchPopup(activeFile, crop);
    });
  }

  cropCanvasLayers(layers, selRect, fillWhiteFirst = false, lassoPolygon = null) {
    const baseCanvas = layers[0];
    if (!baseCanvas || !baseCanvas.width || !baseCanvas.height) return null;

    const cRect = baseCanvas.getBoundingClientRect();
    const interLeft = Math.max(selRect.left, cRect.left);
    const interTop = Math.max(selRect.top, cRect.top);
    const interRight = Math.min(selRect.right, cRect.right);
    const interBottom = Math.min(selRect.bottom, cRect.bottom);
    const interW = interRight - interLeft;
    const interH = interBottom - interTop;

    if (interW <= 10 || interH <= 10 || cRect.width <= 0 || cRect.height <= 0) {
      return null;
    }

    const scaleX = baseCanvas.width / cRect.width;
    const scaleY = baseCanvas.height / cRect.height;

    const outCanvas = document.createElement("canvas");
    outCanvas.width = Math.max(1, Math.round(interW * scaleX));
    outCanvas.height = Math.max(1, Math.round(interH * scaleY));
    const ctx = outCanvas.getContext("2d");
    if (!ctx) return null;

    if (fillWhiteFirst || lassoPolygon) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    }

    ctx.save();
    if (lassoPolygon && lassoPolygon.length >= 3) {
      ctx.beginPath();
      lassoPolygon.forEach((pt, idx) => {
        const px = (pt.x - interLeft) * scaleX;
        const py = (pt.y - interTop) * scaleY;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.clip();
    }

    for (const layer of layers) {
      if (!layer || !layer.width || !layer.height) continue;
      const r = layer.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const lsx = layer.width / r.width;
      const lsy = layer.height / r.height;
      ctx.drawImage(
        layer,
        (interLeft - r.left) * lsx,
        (interTop - r.top) * lsy,
        interW * lsx,
        interH * lsy,
        0,
        0,
        outCanvas.width,
        outCanvas.height
      );
    }
    ctx.restore();

    return outCanvas.toDataURL("image/png");
  }

  cropActiveCanvas(selRect, kind, lassoPolygon = null) {
    if (kind === "goodnotes") {
      const pages = Array.from(
        document.querySelectorAll(".workspace-leaf.mod-active .gnote-page")
      );
      for (const pageEl of pages) {
        const bgCanvas = pageEl.querySelector("canvas.gnote-bg-canvas");
        const imgCanvas = pageEl.querySelector("canvas.gnote-img-canvas");
        const inkCanvas = pageEl.querySelector("canvas.gnote-ink-canvas");
        if (!bgCanvas) continue;
        const dataUrl = this.cropCanvasLayers(
          [bgCanvas, imgCanvas, inkCanvas],
          selRect,
          true,
          lassoPolygon
        );
        if (dataUrl) {
          return {
            dataUrl,
            pageNumber: pageEl.getAttribute("data-page-number") || "1",
            rect: selRect,
          };
        }
      }
      return null;
    }

    if (kind === "md") {
      const mdImgCanvas = document.querySelector(
        ".workspace-leaf.mod-active canvas.md-direct-img-canvas"
      );
      const mdCanvas = document.querySelector(
        ".workspace-leaf.mod-active canvas.md-direct-ink-canvas"
      );
      const layers = [mdImgCanvas, mdCanvas].filter(Boolean);
      if (layers.length) {
        const dataUrl = this.cropCanvasLayers(layers, selRect, true, lassoPolygon);
        if (dataUrl) return { dataUrl, pageNumber: "1", rect: selRect };
      }
      return null;
    }

    const canvases = Array.from(
      document.querySelectorAll(
        ".pdf-container canvas, .pdfViewer canvas, .workspace-leaf.mod-active canvas"
      )
    ).filter(
      (c) =>
        !c.classList.contains("pdf-sketch-canvas") &&
        !c.classList.contains("pdf-sketch-static-canvas") &&
        !c.classList.contains("pdf-direct-ink-canvas") &&
        !c.classList.contains("pdf-direct-active-canvas") &&
        !c.classList.contains("pdf-direct-img-canvas") &&
        !c.classList.contains("md-direct-ink-canvas") &&
        !c.classList.contains("md-direct-active-canvas") &&
        !c.classList.contains("md-direct-img-canvas") &&
        !c.classList.contains("gnote-bg-canvas") &&
        !c.classList.contains("gnote-img-canvas") &&
        !c.classList.contains("gnote-ink-canvas") &&
        !c.classList.contains("gnote-active-canvas")
    );

    for (const canvas of canvases) {
      const pageEl = canvas.closest(".page");
      const imgCanvas = pageEl?.querySelector("canvas.pdf-direct-img-canvas") || null;
      const inkCanvas = pageEl?.querySelector("canvas.pdf-direct-ink-canvas") || null;
      const dataUrl = this.cropCanvasLayers(
        [canvas, imgCanvas, inkCanvas],
        selRect,
        false,
        lassoPolygon
      );
      if (dataUrl) {
        return {
          dataUrl,
          pageNumber: pageEl?.getAttribute("data-page-number") || "1",
          rect: selRect,
        };
      }
    }
    return null;
  }

  openSketchPopup(targetFile, crop) {
    this.cleanupUI();

    const isPdfTarget = targetFile.extension.toLowerCase() === "pdf";
    const popup = document.body.createDiv({ cls: "pdf-sketch-popup" });
    this.popupEl = popup;

    const placeCompactPopup = () => {
      popup.removeClass("is-expanded");
      const popupWidth = Math.min(540, window.innerWidth - 24);
      popup.style.width = `${popupWidth}px`;
      if (window.innerWidth >= 700) {
        const left = Math.min(
          Math.max(12, crop.rect.left),
          window.innerWidth - popupWidth - 12
        );
        const measuredH = popup.offsetHeight > 80 ? popup.offsetHeight : 560;
        const popupHeight = Math.min(measuredH, Math.round(window.innerHeight * 0.84));
        const margin = 12;
        const gap = 10;
        let top;
        if (crop.rect.bottom + gap + popupHeight <= window.innerHeight - margin) {
          top = crop.rect.bottom + gap;
        } else {
          top = Math.max(margin, crop.rect.top - popupHeight - gap);
        }
        const maxTop = Math.max(margin, window.innerHeight - popupHeight - margin);
        top = Math.min(Math.max(margin, top), maxTop);
        popup.style.left = `${Math.round(left)}px`;
        popup.style.top = `${Math.round(top)}px`;
      }
    };
    placeCompactPopup();

    const header = popup.createDiv({ cls: "pdf-sketch-header" });
    header.createSpan({
      text: `${targetFile.basename} (p.${crop.pageNumber})`,
      cls: "pdf-sketch-title",
    });

    const headerBtns = header.createDiv({ cls: "pdf-sketch-header-btns" });
    const expandBtn = headerBtns.createEl("button", { text: "全画面" });
    const closeBtn = headerBtns.createEl("button", { text: "✕", cls: "pdf-sketch-close" });
    closeBtn.onclick = () => this.cleanupUI();

    const previewWrap = popup.createDiv({ cls: "pdf-sketch-preview" });
    previewWrap.createEl("img", { attr: { src: crop.dataUrl, alt: "Selected Area" } });

    const toolbar = popup.createDiv({ cls: "pdf-sketch-toolbar" });
    let toolMode = "pen";
    let currentColor = "#111111";
    let currentWidth = 2.4;

    const blackBtn = toolbar.createEl("button", { text: "黒" });
    const redBtn = toolbar.createEl("button", { text: "赤" });
    const blueBtn = toolbar.createEl("button", { text: "青" });
    const eraserBtn = toolbar.createEl("button", { text: "消しゴム" });
    const panBtn = toolbar.createEl("button", { text: "移動" });
    const undoBtn = toolbar.createEl("button", { text: "戻す" });
    const resetViewBtn = toolbar.createEl("button", { text: "中央" });
    const clearBtn = toolbar.createEl("button", { text: "全消去" });

    const fingerPanLabel = toolbar.createEl("label", { cls: "pdf-sketch-pen-only" });
    const fingerPanCheck = fingerPanLabel.createEl("input", { type: "checkbox" });
    fingerPanCheck.checked = true;
    fingerPanLabel.appendText(" 指で移動 / スタイラス描画");

    const taperLabel = toolbar.createEl("label", { cls: "pdf-sketch-pen-only" });
    const taperCheck = taperLabel.createEl("input", { type: "checkbox" });
    taperCheck.checked = this.settings.dynamicStrokeFeel !== false;
    taperLabel.appendText(" 筆圧・入り抜き");

    const toolButtons = [blackBtn, redBtn, blueBtn, eraserBtn, panBtn];
    const setActiveTool = (btn, mode, color = currentColor, width = currentWidth) => {
      toolButtons.forEach((b) => b.removeClass("is-active"));
      btn.addClass("is-active");
      toolMode = mode;
      currentColor = color;
      currentWidth = width;
    };

    blackBtn.onclick = () => setActiveTool(blackBtn, "pen", "#111111", 2.4);
    redBtn.onclick = () => setActiveTool(redBtn, "pen", "#d93025", 2.6);
    blueBtn.onclick = () => setActiveTool(blueBtn, "pen", "#1a73e8", 2.6);
    eraserBtn.onclick = () => setActiveTool(eraserBtn, "eraser");
    panBtn.onclick = () => setActiveTool(panBtn, "pan");
    setActiveTool(blackBtn, "pen", "#111111", 2.4);

    const boardWrap = popup.createDiv({ cls: "pdf-sketch-board-wrap" });
    // 2層キャンバス分離: staticCanvas (背景グリッド＋確定ストローク) / drawCanvas (描画中1ストローク・desynchronized)
    const staticCanvas = boardWrap.createEl("canvas", { cls: "pdf-sketch-static-canvas" });
    const drawCanvas = boardWrap.createEl("canvas", { cls: "pdf-sketch-canvas" });
    const zoomBadge = boardWrap.createDiv({ cls: "pdf-sketch-zoom-badge", text: "100%" });

    let strokes = [];
    let historyStack = [];
    let camera = { x: 0, y: 0, scale: 1 };
    let currentStroke = null;
    let currentStrokePointerType = "";
    let predictedWorldPts = null;
    let eraserWorldCursor = null;
    const activePointers = new Map();
    const sampler = createPointerSampler();
    let cachedBoardRect = null;
    let panPointerId = null;
    let lastPanScreen = null;
    let pinchStart = null;
    let eraserChanged = false;
    let activeRafId = null;
    let cameraRafId = null;
    let boardCssW = 400;
    let boardCssH = 260;
    let boardDpr = window.devicePixelRatio || 1;

    const staticCtx = get2dContext(staticCanvas, false);
    const activeCtx = get2dContext(drawCanvas, true);

    const cancelBoardRafs = () => {
      if (activeRafId !== null) {
        cancelAnimationFrame(activeRafId);
        activeRafId = null;
      }
      if (cameraRafId !== null) {
        cancelAnimationFrame(cameraRafId);
        cameraRafId = null;
      }
    };

    const screenToWorld = (sx, sy, p = 0.5) => ({
      x: (sx - camera.x) / camera.scale,
      y: (sy - camera.y) / camera.scale,
      p,
    });

    const drawStrokePath = (targetCtx, stroke, opts = false) => {
      drawStrokePathCommon(
        targetCtx,
        stroke,
        (p) => p.x,
        (p) => p.y,
        stroke.width,
        typeof opts === "object" && opts !== null
          ? opts
          : {
              showEndpointHandle: !!opts,
              dynamicFeel: this.settings.dynamicStrokeFeel !== false,
            }
      );
    };

    const renderStaticBoard = () => {
      if (!staticCtx) return;
      staticCtx.setTransform(boardDpr, 0, 0, boardDpr, 0, 0);
      staticCtx.fillStyle = "#ffffff";
      staticCtx.fillRect(0, 0, boardCssW, boardCssH);

      const gridStep = 28 * camera.scale;
      if (gridStep >= 10) {
        const offsetX = ((camera.x % gridStep) + gridStep) % gridStep;
        const offsetY = ((camera.y % gridStep) + gridStep) % gridStep;
        staticCtx.fillStyle = "#dce2ea";
        for (let x = offsetX; x < boardCssW; x += gridStep) {
          for (let y = offsetY; y < boardCssH; y += gridStep) {
            staticCtx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
          }
        }
      }

      staticCtx.save();
      staticCtx.translate(camera.x, camera.y);
      staticCtx.scale(camera.scale, camera.scale);
      const dynamicFeel = this.settings.dynamicStrokeFeel !== false;
      for (const s of strokes) {
        drawStrokePath(staticCtx, s, { showEndpointHandle: false, dynamicFeel });
      }
      staticCtx.restore();

      zoomBadge.setText(`${Math.round(camera.scale * 100)}%`);
    };

    const renderActiveBoard = () => {
      if (!activeCtx) return;
      activeCtx.setTransform(boardDpr, 0, 0, boardDpr, 0, 0);
      activeCtx.clearRect(0, 0, boardCssW, boardCssH);

      if (!currentStroke && !eraserWorldCursor) return;

      activeCtx.save();
      activeCtx.translate(camera.x, camera.y);
      activeCtx.scale(camera.scale, camera.scale);
      if (currentStroke) {
        drawStrokePath(activeCtx, currentStroke, {
          showEndpointHandle: true,
          predictedPoints: predictedWorldPts,
          dynamicFeel: this.settings.dynamicStrokeFeel !== false,
        });
      }
      if (eraserWorldCursor) {
        drawEraserCursor(
          activeCtx,
          eraserWorldCursor.x,
          eraserWorldCursor.y,
          eraserWorldCursor.radiusWorld
        );
      }
      activeCtx.restore();
    };

    const flushActiveBoard = () => {
      if (activeRafId !== null) {
        cancelAnimationFrame(activeRafId);
        activeRafId = null;
      }
      renderActiveBoard();
    };

    const scheduleActiveBoard = () => {
      if (activeRafId !== null) return;
      activeRafId = requestAnimationFrame(() => {
        activeRafId = null;
        renderActiveBoard();
      });
    };

    const scheduleCameraRender = () => {
      if (cameraRafId !== null) return;
      cameraRafId = requestAnimationFrame(() => {
        cameraRafId = null;
        renderStaticBoard();
        renderActiveBoard();
      });
    };

    const resizeBoard = () => {
      const rect = boardWrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      boardCssW = rect.width;
      boardCssH = rect.height;
      boardDpr = window.devicePixelRatio || 1;
      const pxW = Math.round(rect.width * boardDpr);
      const pxH = Math.round(rect.height * boardDpr);

      staticCanvas.width = pxW;
      staticCanvas.height = pxH;
      staticCanvas.style.width = `${rect.width}px`;
      staticCanvas.style.height = `${rect.height}px`;

      drawCanvas.width = pxW;
      drawCanvas.height = pxH;
      drawCanvas.style.width = `${rect.width}px`;
      drawCanvas.style.height = `${rect.height}px`;

      renderStaticBoard();
      flushActiveBoard();
    };

    taperCheck.onchange = async () => {
      this.settings.dynamicStrokeFeel = taperCheck.checked;
      await this.saveSettings();
      this.scheduleInkSync();
      renderStaticBoard();
      flushActiveBoard();
    };

    const pushHistory = () => {
      historyStack.push(strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })));
      if (historyStack.length > 40) historyStack.shift();
    };

    const eraseAtWorld = (wx, wy) => {
      const radius = 16 / camera.scale;
      eraserWorldCursor = { x: wx, y: wy, radiusWorld: radius };
      const beforeLen = strokes.length;
      strokes = strokes.filter(
        (stroke) => !hitTestStrokeSegments(stroke.points, wx, wy, radius, 1, 1)
      );
      if (strokes.length !== beforeLen) {
        eraserChanged = true;
        renderStaticBoard();
      }
      scheduleActiveBoard();
    };

    const getPinchInfo = () => {
      const pts = Array.from(activePointers.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      return {
        dist: Math.hypot(dx, dy) || 1,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
      };
    };

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!currentStroke) return;
        const snappedEnd = snapStraightEndpoint(
          startPt,
          currentPt,
          camera.scale,
          camera.scale
        );
        currentStroke.points = [{ ...startPt }, snappedEnd];
        currentStroke._straightened = true;
        predictedWorldPts = null;
        flushActiveBoard();
      },
    });

    drawCanvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      try {
        drawCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      if (!cachedBoardRect || activePointers.size === 0) {
        cachedBoardRect = drawCanvas.getBoundingClientRect();
      }
      const pos = {
        x: e.clientX - cachedBoardRect.left,
        y: e.clientY - cachedBoardRect.top,
      };
      activePointers.set(e.pointerId, pos);

      if (activePointers.size === 2 && e.pointerType !== "pen") {
        straightener.end();
        if (currentStroke && currentStrokePointerType === "touch" && historyStack.length > 0) {
          historyStack.pop();
        }
        currentStroke = null;
        predictedWorldPts = null;
        eraserWorldCursor = null;
        panPointerId = null;
        sampler.reset();
        flushActiveBoard();
        const info = getPinchInfo();
        pinchStart = {
          dist: info.dist,
          midX: info.midX,
          midY: info.midY,
          camX: camera.x,
          camY: camera.y,
          camScale: camera.scale,
        };
        return;
      }

      const isPanGesture =
        toolMode === "pan" || (fingerPanCheck.checked && !this.shouldAcceptInkPointer(e));

      if (isPanGesture) {
        panPointerId = e.pointerId;
        lastPanScreen = pos;
        return;
      }

      const startSample = sampler.begin(e, drawCanvas);
      cachedBoardRect = startSample.rect;
      const localX = startSample.clientX - startSample.rect.left;
      const localY = startSample.clientY - startSample.rect.top;
      const world = screenToWorld(localX, localY, startSample.p);

      if (toolMode === "eraser") {
        pushHistory();
        eraserChanged = false;
        eraseAtWorld(world.x, world.y);
        return;
      }

      pushHistory();
      currentStrokePointerType = e.pointerType || "";
      currentStroke = {
        color: currentColor,
        width: currentWidth,
        penStyle: "ballpen",
        points: [world],
      };
      predictedWorldPts = null;
      straightener.start(e.clientX, e.clientY, world);
      // pointerdown 時に activeCanvas のみへ即時始点ドット描画（staticCanvas再描画なし）
      flushActiveBoard();
    });

    drawCanvas.addEventListener("pointermove", (e) => {
      if (!activePointers.has(e.pointerId) || !cachedBoardRect) return;
      e.preventDefault();

      // pointermove 内では getBoundingClientRect() を一切呼ばずキャッシュ済み矩形を使用
      const pos = {
        x: e.clientX - cachedBoardRect.left,
        y: e.clientY - cachedBoardRect.top,
      };
      activePointers.set(e.pointerId, pos);

      if (activePointers.size === 2 && pinchStart) {
        const info = getPinchInfo();
        const nextScale = Math.min(
          4,
          Math.max(0.25, pinchStart.camScale * (info.dist / pinchStart.dist))
        );
        const worldMidX = (pinchStart.midX - pinchStart.camX) / pinchStart.camScale;
        const worldMidY = (pinchStart.midY - pinchStart.camY) / pinchStart.camScale;
        camera.scale = nextScale;
        camera.x = info.midX - worldMidX * nextScale;
        camera.y = info.midY - worldMidY * nextScale;
        scheduleCameraRender();
        return;
      }

      if (panPointerId === e.pointerId && lastPanScreen) {
        camera.x += pos.x - lastPanScreen.x;
        camera.y += pos.y - lastPanScreen.y;
        lastPanScreen = pos;
        scheduleCameraRender();
        return;
      }

      const sampled = sampler.sampleRealEvents(e, 0.55);
      if (!sampled) return;
      const rect = sampled.rect;
      const latestWorld = screenToWorld(
        sampled.latestClientX - rect.left,
        sampled.latestClientY - rect.top,
        sampled.latestP
      );

      if (toolMode === "eraser") {
        if (sampled.samples.length > 0) {
          for (const sp of sampled.samples) {
            const wpt = screenToWorld(sp.clientX - rect.left, sp.clientY - rect.top, sp.p);
            eraseAtWorld(wpt.x, wpt.y);
          }
        } else {
          eraseAtWorld(latestWorld.x, latestWorld.y);
        }
        return;
      }

      if (currentStroke) {
        const res = straightener.move(
          sampled.latestClientX,
          sampled.latestClientY,
          latestWorld
        );
        if (res.straightened && res.startPt) {
          const snappedEnd = snapStraightEndpoint(
            res.startPt,
            latestWorld,
            camera.scale,
            camera.scale
          );
          currentStroke.points = [{ ...res.startPt }, snappedEnd];
          currentStroke._straightened = true;
          predictedWorldPts = null;
          scheduleActiveBoard();
          return;
        }

        const minWorldDist = 0.65 / Math.max(0.25, camera.scale);
        const pts = currentStroke.points;
        for (const sp of sampled.samples) {
          const wpt = screenToWorld(sp.clientX - rect.left, sp.clientY - rect.top, sp.p);
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(wpt.x - prev.x, wpt.y - prev.y) >= minWorldDist) {
            pts.push(wpt);
          }
        }

        const predSamples = sampler.samplePredictedEvents(e, 3);
        predictedWorldPts = predSamples
          ? predSamples.map((ps) =>
              screenToWorld(ps.clientX - rect.left, ps.clientY - rect.top, ps.p)
            )
          : null;

        scheduleActiveBoard();
      }
    });

    const endPointer = (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinchStart = null;
      if (panPointerId === e.pointerId) {
        panPointerId = null;
        lastPanScreen = null;
      }
      if (activePointers.size === 0) {
        cachedBoardRect = null;
      }
      sampler.reset();
      straightener.end();
      predictedWorldPts = null;
      eraserWorldCursor = null;

      if (currentStroke) {
        delete currentStroke._straightened;
        strokes.push(currentStroke);
        currentStroke = null;
        currentStrokePointerType = "";
        flushActiveBoard();
        renderStaticBoard();
      } else if (toolMode === "eraser") {
        flushActiveBoard();
        if (!eraserChanged && historyStack.length > 0) {
          historyStack.pop();
        }
      }
    };

    drawCanvas.addEventListener("pointerup", endPointer);
    drawCanvas.addEventListener("pointercancel", endPointer);

    drawCanvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const r = drawCanvas.getBoundingClientRect();
        const pos = { x: e.clientX - r.left, y: e.clientY - r.top };
        const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
        const nextScale = Math.min(4, Math.max(0.25, camera.scale * zoomFactor));
        const wx = (pos.x - camera.x) / camera.scale;
        const wy = (pos.y - camera.y) / camera.scale;
        camera.scale = nextScale;
        camera.x = pos.x - wx * nextScale;
        camera.y = pos.y - wy * nextScale;
        scheduleCameraRender();
      },
      { passive: false }
    );

    undoBtn.onclick = () => {
      if (historyStack.length === 0) return;
      cancelBoardRafs();
      strokes = historyStack.pop();
      renderStaticBoard();
      flushActiveBoard();
    };

    clearBtn.onclick = () => {
      if (strokes.length === 0) return;
      cancelBoardRafs();
      pushHistory();
      strokes = [];
      renderStaticBoard();
      flushActiveBoard();
    };

    resetViewBtn.onclick = () => {
      cancelBoardRafs();
      if (strokes.length === 0) {
        camera = { x: 0, y: 0, scale: 1 };
        renderStaticBoard();
        flushActiveBoard();
        return;
      }
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const s of strokes) {
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
      const w = boardCssW || 400;
      const h = boardCssH || 260;
      const bw = Math.max(60, maxX - minX + 48);
      const bh = Math.max(60, maxY - minY + 48);
      const fitScale = Math.min(1.5, Math.max(0.3, Math.min(w / bw, h / bh)));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      camera.scale = fitScale;
      camera.x = w / 2 - cx * fitScale;
      camera.y = h / 2 - cy * fitScale;
      renderStaticBoard();
      flushActiveBoard();
    };

    let isExpanded = false;
    expandBtn.onclick = () => {
      isExpanded = !isExpanded;
      if (isExpanded) {
        popup.addClass("is-expanded");
        popup.style.left = "";
        popup.style.top = "";
        popup.style.width = "";
        expandBtn.setText("標準サイズ");
      } else {
        placeCompactPopup();
        expandBtn.setText("全画面");
      }
      requestAnimationFrame(() => {
        resizeBoard();
        if (!isExpanded) placeCompactPopup();
      });
    };

    const exportTrimmedSketch = () => {
      if (strokes.length === 0) return null;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const s of strokes) {
        const half = s.width / 2;
        for (const p of s.points) {
          if (p.x - half < minX) minX = p.x - half;
          if (p.y - half < minY) minY = p.y - half;
          if (p.x + half > maxX) maxX = p.x + half;
          if (p.y + half > maxY) maxY = p.y + half;
        }
      }
      const pad = 24;
      const contentW = Math.max(40, maxX - minX + pad * 2);
      const contentH = Math.max(40, maxY - minY + pad * 2);
      const maxDim = 1600;
      const exportScale = Math.min(2, maxDim / Math.max(contentW, contentH));

      const outCanvas = document.createElement("canvas");
      outCanvas.width = Math.round(contentW * exportScale);
      outCanvas.height = Math.round(contentH * exportScale);
      const outCtx = outCanvas.getContext("2d");
      outCtx.scale(exportScale, exportScale);

      outCtx.fillStyle = "#ffffff";
      outCtx.fillRect(0, 0, contentW, contentH);

      outCtx.save();
      outCtx.translate(-minX + pad, -minY + pad);
      for (const s of strokes) {
        drawStrokePath(outCtx, s, false);
      }
      outCtx.restore();

      return outCanvas.toDataURL("image/png");
    };

    let fullPdfCheck = null;
    let refreshCacheBadge = () => {};
    if (isPdfTarget) {
      const contextRow = popup.createDiv({ cls: "pdf-sketch-context-row" });
      const fullPdfLabel = contextRow.createEl("label", {
        cls: "pdf-sketch-context-label",
      });
      fullPdfCheck = fullPdfLabel.createEl("input", { type: "checkbox" });
      fullPdfCheck.checked = this.settings.includeFullPdfByDefault !== false;
      fullPdfLabel.appendText(" PDF全体を踏まえて回答");

      const pdfCacheBadge = contextRow.createSpan({ cls: "pdf-sketch-cache-badge" });
      refreshCacheBadge = () => {
        const cached = this.getValidCachedPdf(targetFile);
        const sizeMb = (targetFile.stat.size / (1024 * 1024)).toFixed(1);
        pdfCacheBadge.setText(
          cached
            ? `PDFキャッシュ済 (${sizeMb}MB)`
            : `未アップロード (${sizeMb}MB・初回のみ送信)`
        );
      };
      refreshCacheBadge();
    }

    const textInput = popup.createEl("input", {
      type: "text",
      cls: "pdf-sketch-input",
      attr: { placeholder: "補足質問・メモ（空欄のまま手書きだけでもOK）" },
    });

    let targetSaveFolder = this.settings.noteFolder || "PDF Notes";
    createCompactFolderBar(this.app, this, popup, {
      initialValue: targetSaveFolder,
      extraDefaults: ["PDF Notes", "A4 Notes"],
      onChange: (val) => {
        targetSaveFolder = val;
      },
    });

    const actions = popup.createDiv({ cls: "pdf-sketch-actions" });
    const askBtn = actions.createEl("button", { text: "Geminiに聞く", cls: "mod-cta" });
    const saveRawBtn = actions.createEl("button", { text: "画像付き保存" });
    const saveAiNoteBtn = actions.createEl("button", { text: "AI整形して保存" });
    const copyCropBtn = actions.createEl("button", { text: "📌 貼付用にコピー" });

    const statusEl = popup.createDiv({ cls: "pdf-sketch-status" });
    const setStatus = (msg, isError = false) => {
      statusEl.setText(msg);
      statusEl.toggleClass("is-error", isError);
      statusEl.style.display = msg ? "block" : "none";
    };
    setStatus("");

    const answerEl = popup.createDiv({ cls: "pdf-sketch-answer" });
    let latestAnswer = "";

    const setButtonsBusy = (busy) => {
      askBtn.disabled = busy;
      saveRawBtn.disabled = busy;
      saveAiNoteBtn.disabled = busy;
      copyCropBtn.disabled = busy;
    };

    copyCropBtn.onclick = async () => {
      try {
        const folder = sanitizeFolderPath(targetSaveFolder || this.settings.noteFolder);
        const assetsFolder = folder ? `${folder}/assets` : "assets";
        await this.ensureFolder(assetsFolder);
        const path = `${assetsFolder}/crop_${Date.now()}.png`;
        await this.app.vault.createBinary(path, this.dataUrlToArrayBuffer(crop.dataUrl));
        this.lassoClipboard = { type: "crop_image", imagePath: path };
        setStatus("切り抜き画像をコピーしました。「投げ縄」→「貼り付け」で配置できます。");
        new Notice("切り抜き画像をコピーしました！");
      } catch (err) {
        setStatus(`コピーエラー: ${err?.message || err}`, true);
      }
    };

    askBtn.onclick = async () => {
      if (!this.settings.apiKey) {
        const msg = "設定画面で Gemini API キーを入力してください。";
        new Notice(msg);
        setStatus(msg, true);
        return;
      }

      setButtonsBusy(true);
      let sec = 0;
      askBtn.setText("送信中... 0秒");
      setStatus("準備中...");
      new Notice("Gemini へ送信しました...");

      const timer = window.setInterval(() => {
        sec += 1;
        askBtn.setText(`送信中... ${sec}秒`);
      }, 1000);

      try {
        const cropBase64 = crop.dataUrl.split(",")[1];
        const sketchDataUrl = exportTrimmedSketch();
        const sketchBase64 = sketchDataUrl ? sketchDataUrl.split(",")[1] : null;
        const userText = textInput.value.trim();
        const useFullPdf = !!(isPdfTarget && fullPdfCheck?.checked);

        const instruction = [
          useFullPdf
            ? `添付したPDFファイルはユーザーが読んでいる資料（${targetFile.name}）の全体です。まず論文・資料全体の目的、前提、手法、記号の定義や構成を把握してください。`
            : "",
          `添付された1枚目のPNG画像は、「${targetFile.basename}」の ${crop.pageNumber} ページ目からユーザーが切り出した注目箇所です。`,
          sketchBase64
            ? "2枚目のPNG画像は、ユーザーがホワイトボードにペンで書いた手書きメモ・疑問点です。手書きの文字・数式・矢印を読み取り、切り抜き箇所の内容を踏まえてわかりやすく回答してください。"
            : "切り抜き箇所の要点や数式・手書き文字の意味をわかりやすく解説してください。",
          userText ? `ユーザーからの補足質問: ${userText}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        latestAnswer = await this.askWithOptionalFullPdf({
          pdfFile: targetFile,
          useFullPdf,
          promptText: instruction,
          cropBase64,
          sketchBase64,
          onStatus: (msg) => setStatus(msg),
        });

        refreshCacheBadge();

        answerEl.empty();
        if (this.renderComp) this.renderComp.unload();
        this.renderComp = new Component();
        this.renderComp.load();
        await MarkdownRenderer.render(
          this.app,
          latestAnswer,
          answerEl,
          targetFile.path,
          this.renderComp
        );

        setStatus(
          `回答を取得しました（${sec}秒${useFullPdf ? "・PDF全体参照" : "・切り抜きのみ"}）`
        );
        answerEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if (!isExpanded) {
          requestAnimationFrame(() => placeCompactPopup());
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`エラー: ${msg}`, true);
        new Notice(`Gemini エラー: ${msg}`, 8000);
      } finally {
        window.clearInterval(timer);
        askBtn.setText("Geminiに聞く");
        setButtonsBusy(false);
      }
    };

    saveRawBtn.onclick = async () => {
      setButtonsBusy(true);
      setStatus("画像とメモを保存中...");
      try {
        const sketchDataUrl = exportTrimmedSketch();
        const savedPath = await this.saveNoteWithAssets({
          pdfFile: targetFile,
          pageNumber: crop.pageNumber,
          pdfDataUrl: crop.dataUrl,
          sketchDataUrl,
          userText: textInput.value.trim(),
          bodyMarkdown: latestAnswer,
          headingLabel: "メモ・Q&A",
          noteFolderOverride: targetSaveFolder,
        });
        setStatus(`保存しました: ${savedPath}`);
        new Notice(`${savedPath} に保存しました`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`保存エラー: ${msg}`, true);
        new Notice(`保存エラー: ${msg}`, 6000);
      } finally {
        setButtonsBusy(false);
      }
    };

    saveAiNoteBtn.onclick = async () => {
      if (!this.settings.apiKey) {
        const msg = "AI整形を使うには設定画面で Gemini API キーを入力してください。";
        new Notice(msg);
        setStatus(msg, true);
        return;
      }

      setButtonsBusy(true);
      let sec = 0;
      saveAiNoteBtn.setText("整形中... 0秒");
      setStatus("Gemini が手書きメモをノート用に整理しています...");

      const timer = window.setInterval(() => {
        sec += 1;
        saveAiNoteBtn.setText(`整形中... ${sec}秒`);
      }, 1000);

      try {
        const cropBase64 = crop.dataUrl.split(",")[1];
        const sketchDataUrl = exportTrimmedSketch();
        const sketchBase64 = sketchDataUrl ? sketchDataUrl.split(",")[1] : null;
        const userText = textInput.value.trim();
        const useFullPdf = !!(isPdfTarget && fullPdfCheck?.checked);

        const formatPrompt = [
          useFullPdf
            ? `添付したPDFファイル全体（${targetFile.name}）の文脈を踏まえ、${crop.pageNumber}ページ目の切り抜き画像とユーザーの手書きホワイトボードメモを、後から見返しやすいObsidian用のMarkdownノートに整理してください。`
            : `以下の資料（1枚目: ${targetFile.basename} p.${crop.pageNumber} 抜粋、2枚目: ユーザーの手書きホワイトボードメモ）を、後から見返しやすいObsidian用のMarkdownノートに整理してください。`,
          "出力ルール:",
          "- 余計な挨拶や前置きは省き、Markdown本文のみ出力する",
          "- 「### 要点」「### 手書きメモの書き起こし・疑問」「### 解説・整理」の見出しで構成する",
          "- 数式がある場合は LaTeX（$...$ / $$...$$）で綺麗に整形する",
          userText ? `ユーザーの補足テキスト: ${userText}` : "",
          latestAnswer ? `参考（直前のAI解説）:\n${latestAnswer}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        const formattedMd = await this.askWithOptionalFullPdf({
          pdfFile: targetFile,
          useFullPdf,
          promptText: formatPrompt,
          cropBase64,
          sketchBase64,
          onStatus: (msg) => setStatus(msg),
        });

        refreshCacheBadge();

        const savedPath = await this.saveNoteWithAssets({
          pdfFile: targetFile,
          pageNumber: crop.pageNumber,
          pdfDataUrl: crop.dataUrl,
          sketchDataUrl,
          userText: "",
          bodyMarkdown: formattedMd,
          headingLabel: "AI整形ノート",
          noteFolderOverride: targetSaveFolder,
        });

        setStatus(`AI整形して保存しました: ${savedPath}（${sec}秒）`);
        new Notice(`AI整形ノートを ${savedPath} に保存しました`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatus(`AI整形エラー: ${msg}`, true);
        new Notice(`AI整形エラー: ${msg}`, 8000);
      } finally {
        window.clearInterval(timer);
        saveAiNoteBtn.setText("AI整形して保存");
        setButtonsBusy(false);
      }
    };

    requestAnimationFrame(() => {
      resizeBoard();
      if (!isExpanded) placeCompactPopup();
    });
  }

  // =========================================================================
  // Gemini Files API & Multimodal 通信
  // =========================================================================
  hashApiKey(apiKey) {
    let h = 0;
    for (let i = 0; i < apiKey.length; i++) {
      h = (h * 31 + apiKey.charCodeAt(i)) | 0;
    }
    return String(h);
  }

  getValidCachedPdf(pdfFile) {
    const cache = this.settings.uploadedPdfCache || {};
    const entry = cache[pdfFile.path];
    if (!entry) return null;
    const keyHash = this.hashApiKey((this.settings.apiKey || "").trim());
    if (
      entry.mtime === pdfFile.stat.mtime &&
      entry.size === pdfFile.stat.size &&
      entry.keyHash === keyHash &&
      entry.expiresAt > Date.now()
    ) {
      return entry;
    }
    return null;
  }

  async pruneExpiredPdfCache() {
    const cache = this.settings.uploadedPdfCache || {};
    const now = Date.now();
    let changed = false;
    for (const key of Object.keys(cache)) {
      if (!cache[key] || cache[key].expiresAt <= now) {
        delete cache[key];
        changed = true;
      }
    }
    if (changed) await this.saveSettings();
  }

  async ensurePdfAttachment(pdfFile, onStatus = () => {}, forceReupload = false) {
    if (!forceReupload) {
      const cached = this.getValidCachedPdf(pdfFile);
      if (cached) {
        onStatus(`キャッシュ済みPDF全体を参照して「${this.settings.model}」へ送信中...`);
        return { type: "file_data", uri: cached.uri, fromCache: true };
      }
    }

    const apiKey = (this.settings.apiKey || "").trim();
    const buffer = await this.app.vault.readBinary(pdfFile);
    const sizeMb = (buffer.byteLength / (1024 * 1024)).toFixed(1);

    try {
      onStatus(`PDF全体（${sizeMb}MB）をGeminiへ初回アップロード中...`);

      const startRes = await requestUrl({
        url: "https://generativelanguage.googleapis.com/upload/v1beta/files",
        method: "POST",
        throw: false,
        headers: {
          "x-goog-api-key": apiKey,
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(buffer.byteLength),
          "X-Goog-Upload-Header-Content-Type": "application/pdf",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ file: { display_name: pdfFile.name } }),
      });

      if (startRes.status >= 400) {
        throw new Error(`Upload start HTTP ${startRes.status}: ${startRes.text}`);
      }

      const uploadUrlKey = Object.keys(startRes.headers || {}).find(
        (k) => k.toLowerCase() === "x-goog-upload-url"
      );
      const uploadUrl = uploadUrlKey ? startRes.headers[uploadUrlKey] : null;
      if (!uploadUrl) {
        throw new Error("x-goog-upload-url ヘッダーを取得できませんでした。");
      }

      const uploadRes = await requestUrl({
        url: uploadUrl,
        method: "POST",
        throw: false,
        headers: {
          "x-goog-api-key": apiKey,
          "X-Goog-Upload-Offset": "0",
          "X-Goog-Upload-Command": "upload, finalize",
          "Content-Type": "application/pdf",
        },
        body: buffer,
      });

      if (uploadRes.status >= 400) {
        throw new Error(`Upload finalize HTTP ${uploadRes.status}: ${uploadRes.text}`);
      }

      const uploadJson = uploadRes.json || JSON.parse(uploadRes.text);
      let fileInfo = uploadJson.file || uploadJson;

      if (fileInfo?.state === "PROCESSING" && fileInfo?.name) {
        onStatus("アップロード完了。Gemini側でPDFを解析中...");
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => window.setTimeout(r, 1500));
          const checkRes = await requestUrl({
            url: `https://generativelanguage.googleapis.com/v1beta/${fileInfo.name}`,
            method: "GET",
            throw: false,
            headers: { "x-goog-api-key": apiKey },
          });
          if (checkRes.status < 400) {
            const checkJson = checkRes.json || JSON.parse(checkRes.text);
            fileInfo = checkJson.file || checkJson;
            if (fileInfo.state === "ACTIVE") break;
            if (fileInfo.state === "FAILED") {
              throw new Error("Gemini側でのPDF処理に失敗しました。");
            }
          }
        }
      }

      if (!fileInfo?.uri) {
        throw new Error("アップロード後のファイルURIを取得できませんでした。");
      }

      await this.pruneExpiredPdfCache();
      this.settings.uploadedPdfCache[pdfFile.path] = {
        uri: fileInfo.uri,
        fileName: fileInfo.name || "",
        mtime: pdfFile.stat.mtime,
        size: pdfFile.stat.size,
        keyHash: this.hashApiKey(apiKey),
        expiresAt: Date.now() + 46 * 60 * 60 * 1000,
      };
      await this.saveSettings();

      onStatus(`PDFアップロード完了。「${this.settings.model}」で回答生成中...`);
      return { type: "file_data", uri: fileInfo.uri, fromCache: false };
    } catch (uploadErr) {
      if (buffer.byteLength <= 15 * 1024 * 1024) {
        onStatus(`直接添付方式でPDF（${sizeMb}MB）を送信中...`);
        return {
          type: "inline_data",
          base64: this.arrayBufferToBase64(buffer),
          fromCache: false,
        };
      }
      throw uploadErr;
    }
  }

  async askWithOptionalFullPdf({
    pdfFile,
    useFullPdf,
    promptText,
    cropBase64,
    sketchBase64,
    onStatus,
  }) {
    if (!useFullPdf) {
      onStatus(`モデル「${this.settings.model}」へ送信中...`);
      return await this.callGeminiMultimodal(promptText, cropBase64, sketchBase64, null);
    }

    const pdfAttachment = await this.ensurePdfAttachment(pdfFile, onStatus, false);
    try {
      return await this.callGeminiMultimodal(
        promptText,
        cropBase64,
        sketchBase64,
        pdfAttachment
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        pdfAttachment?.fromCache &&
        (msg.includes("HTTP 400") || msg.includes("HTTP 403") || msg.includes("HTTP 404"))
      ) {
        delete this.settings.uploadedPdfCache[pdfFile.path];
        await this.saveSettings();
        const refreshed = await this.ensurePdfAttachment(pdfFile, onStatus, true);
        return await this.callGeminiMultimodal(
          promptText,
          cropBase64,
          sketchBase64,
          refreshed
        );
      }
      throw err;
    }
  }

  async callGeminiMultimodal(
    promptText,
    cropBase64 = null,
    sketchBase64 = null,
    pdfAttachment = null
  ) {
    const model = (this.settings.model || "gemini-3.5-flash-lite").trim();
    const apiKey = (this.settings.apiKey || "").trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const parts = [];
    if (pdfAttachment) {
      if (pdfAttachment.type === "file_data") {
        parts.push({
          file_data: { mime_type: "application/pdf", file_uri: pdfAttachment.uri },
        });
      } else if (pdfAttachment.type === "inline_data") {
        parts.push({
          inline_data: { mime_type: "application/pdf", data: pdfAttachment.base64 },
        });
      }
    }

    parts.push({ text: promptText });
    if (cropBase64) {
      parts.push({ inline_data: { mime_type: "image/png", data: cropBase64 } });
    }
    if (sketchBase64) {
      parts.push({ inline_data: { mime_type: "image/png", data: sketchBase64 } });
    }

    const res = await requestUrl({
      url,
      method: "POST",
      throw: false,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({ contents: [{ parts }] }),
    });

    if (res.status >= 400) {
      let detail = res.text || "";
      try {
        const errObj = JSON.parse(detail);
        if (errObj?.error?.message) detail = errObj.error.message;
      } catch (_) {}
      throw new Error(`HTTP ${res.status}: ${detail}`);
    }

    let data;
    try {
      data = res.json;
    } catch (_) {
      data = JSON.parse(res.text);
    }

    const rawParts = data?.candidates?.[0]?.content?.parts || [];
    const visibleText = rawParts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();

    if (visibleText) return visibleText;

    const fallbackText = rawParts.map((p) => p.text || "").join("").trim();
    return fallbackText || "応答が空でした。";
  }

  arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(
        null,
        bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
      );
    }
    return btoa(binary);
  }

  dataUrlToArrayBuffer(dataUrl) {
    const base64 = dataUrl.split(",")[1];
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  async ensureFolder(folderPath) {
    if (!folderPath) return;
    const parts = folderPath.split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  async saveNoteWithAssets({
    pdfFile,
    pageNumber,
    pdfDataUrl,
    sketchDataUrl,
    userText,
    bodyMarkdown,
    headingLabel,
    noteFolderOverride = null,
  }) {
    const folder = sanitizeFolderPath(
      noteFolderOverride !== null ? noteFolderOverride : this.settings.noteFolder
    );
    if (folder) await this.ensureFolder(folder);

    const assetsFolder = folder ? `${folder}/assets` : "assets";
    await this.ensureFolder(assetsFolder);

    const safeBase = pdfFile.basename.replace(/[\\/:*?"<>|]/g, "_");
    const stamp = Date.now();

    const pdfImgName = `${safeBase}_p${pageNumber}_${stamp}_pdf.png`;
    const pdfImgPath = `${assetsFolder}/${pdfImgName}`;
    await this.app.vault.createBinary(pdfImgPath, this.dataUrlToArrayBuffer(pdfDataUrl));

    let sketchEmbed = "";
    if (sketchDataUrl) {
      const sketchImgName = `${safeBase}_p${pageNumber}_${stamp}_sketch.png`;
      const sketchImgPath = `${assetsFolder}/${sketchImgName}`;
      await this.app.vault.createBinary(
        sketchImgPath,
        this.dataUrlToArrayBuffer(sketchDataUrl)
      );
      sketchEmbed = `![[${sketchImgName}]]`;
    }

    const notePath = folder ? `${folder}/${pdfFile.basename}.md` : `${pdfFile.basename}.md`;
    const timestamp = new Date().toLocaleString("ja-JP");

    const block = [
      `\n## [[${pdfFile.name}#page=${pageNumber}|Page ${pageNumber}]] - ${headingLabel} (${timestamp})`,
      `![[${pdfImgName}]]`,
      sketchEmbed,
      userText ? `- **メモ・疑問:** ${userText}` : "",
      bodyMarkdown ? `\n${bodyMarkdown}\n` : "",
      "---",
    ]
      .filter(Boolean)
      .join("\n");

    const existing = this.app.vault.getAbstractFileByPath(notePath);
    if (existing instanceof TFile) {
      await this.app.vault.append(existing, block);
    } else {
      await this.app.vault.create(notePath, `# ${pdfFile.basename}\n${block}`);
    }

    this.scheduleInkIndexRefresh(pdfFile);
    return notePath;
  }

  async loadSettings() {
    const rawData = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, rawData);
    this.settings.inputMode = this.resolveInitialInputMode(rawData);
    if (!this.settings.uploadedPdfCache || typeof this.settings.uploadedPdfCache !== "object") {
      this.settings.uploadedPdfCache = {};
    }
    if (!Array.isArray(this.settings.customTemplatePaths)) {
      this.settings.customTemplatePaths = [];
    }
    if (!Array.isArray(this.settings.penColorSets) || this.settings.penColorSets.length === 0) {
      this.settings.penColorSets = JSON.parse(JSON.stringify(DEFAULT_COLOR_SETS));
    }
    if (!Array.isArray(this.settings.highlightColors) || this.settings.highlightColors.length === 0) {
      this.settings.highlightColors = [...DEFAULT_HIGHLIGHT_COLORS];
    }
    if (!this.settings.tapeColor) {
      this.settings.tapeColor = "#ffd66e";
    }
    this.settings.dockPosition = this.normalizeDockPosition(this.settings.dockPosition);
    this.settings.dockOffsets = this.normalizeDockOffsets(this.settings.dockOffsets);
    this.settings.dockCompact = this.settings.dockCompact === true;
    this.settings.dockHiddenTools = Array.isArray(this.settings.dockHiddenTools)
      ? [...new Set(this.settings.dockHiddenTools.filter((id) => DOCK_TOOL_IDS.includes(id)))]
      : [];
    const rawOpp =
      this.settings.dockCollapseOpposite && typeof this.settings.dockCollapseOpposite === "object"
        ? this.settings.dockCollapseOpposite
        : {};
    this.settings.dockCollapseOpposite = {};
    for (const p of DOCK_POSITIONS) {
      this.settings.dockCollapseOpposite[p] = rawOpp[p] === true;
    }
    this.settings.deviceMode = normalizeDeviceMode(this.settings.deviceMode);
  }

  async saveSettings() {
    if (typeof this.saveData === "function") {
      await this.saveData(this.settings);
    }
  }
};
// v0.7.6: 単体テスト用に公開（Obsidian はクラス本体のみ使用する）
module.exports.FingerScrollController = FingerScrollController;
module.exports.FINGER_SCROLL = FINGER_SCROLL;
module.exports.INK_MODE_LABEL = INK_MODE_LABEL;
module.exports.DOCK_MODE_LABEL = DOCK_MODE_LABEL;
module.exports.DOCK_TOOLS = DOCK_TOOLS;
module.exports.SETTING_SAVE_DEBOUNCE_MS = SETTING_SAVE_DEBOUNCE_MS;
module.exports.resolveNearestDockEdge = resolveNearestDockEdge;
module.exports.DOCK_SNAP_HYSTERESIS_PX = DOCK_SNAP_HYSTERESIS_PX;
module.exports.DOCK_SNAP_START_KEEP_PX = DOCK_SNAP_START_KEEP_PX;
module.exports.DOCK_SNAP_CROSS_GATE_MAX_PX = DOCK_SNAP_CROSS_GATE_MAX_PX;
module.exports.DOCK_SNAP_CROSS_GATE_RATIO = DOCK_SNAP_CROSS_GATE_RATIO;
module.exports.DOCK_SNAP_CROSS_GATE_RELAX_PX = DOCK_SNAP_CROSS_GATE_RELAX_PX;
module.exports.DOCK_SNAP_CROSS_POINTER_ZONE_PX = DOCK_SNAP_CROSS_POINTER_ZONE_PX;
module.exports.resolveDockDragSnap = resolveDockDragSnap;
module.exports.DOCK_DEFAULT_INSETS = DOCK_DEFAULT_INSETS;
module.exports.DOCK_INSET_MIN_PX = DOCK_INSET_MIN_PX;
module.exports.DOCK_INSET_MAX_RATIO = DOCK_INSET_MAX_RATIO;
module.exports.clampDockInset = clampDockInset;
module.exports.resolveDockDragInset = resolveDockDragInset;
module.exports.decidePdfLayerBacking = decidePdfLayerBacking;
module.exports.ensureCanvasBacking = ensureCanvasBacking;
module.exports.canShrinkPdfCanvasBacking = canShrinkPdfCanvasBacking;
module.exports.PDF_SCROLL_SETTLE_MS = PDF_SCROLL_SETTLE_MS;
module.exports.PDF_SCROLL_RENDER_BUDGET_PAGES = PDF_SCROLL_RENDER_BUDGET_PAGES;
module.exports.PDF_ACTIVE_STAGED_BACKING = PDF_ACTIVE_STAGED_BACKING;
module.exports.PDF_ACTIVE_PLACEHOLDER_SIZE = PDF_ACTIVE_PLACEHOLDER_SIZE;
module.exports.isPdfScrollBusy = isPdfScrollBusy;
module.exports.pickCurrentPdfPage = pickCurrentPdfPage;
module.exports.splitPdfRenderBudget = splitPdfRenderBudget;
module.exports.shouldCloseOnPointerDown = shouldCloseOnPointerDown;
module.exports.DOCK_DRAG_THRESHOLD_PX = DOCK_DRAG_THRESHOLD_PX;
module.exports.DOCK_DRAG_THRESHOLD_TOUCH_PX = DOCK_DRAG_THRESHOLD_TOUCH_PX;
module.exports.DOCK_POS_TAP_CLICK_IGNORE_MS = DOCK_POS_TAP_CLICK_IGNORE_MS;
module.exports.DOCK_POS_DRAG_CLICK_SUPPRESS_MS = DOCK_POS_DRAG_CLICK_SUPPRESS_MS;
module.exports.FINGER_SCROLL_WATCHDOG_NON_IDLE_MS = FINGER_SCROLL_WATCHDOG_NON_IDLE_MS;
module.exports.FINGER_SCROLL_WATCHDOG_INERTIA_STALL_MS = FINGER_SCROLL_WATCHDOG_INERTIA_STALL_MS;
module.exports.PDF_ACTIVE_POINTER_STALE_MS = PDF_ACTIVE_POINTER_STALE_MS;
module.exports.THUMB_MAX_DIM_PX = THUMB_MAX_DIM_PX;
module.exports.THUMB_MAX_AREA_PX2 = THUMB_MAX_AREA_PX2;
module.exports.THUMB_MOVE_START_PX = THUMB_MOVE_START_PX;
module.exports.classifyTouchSize = classifyTouchSize;
module.exports.createCoalescedRenderer = createCoalescedRenderer;
module.exports.resolveDeviceMode = resolveDeviceMode;

// ===========================================================================
// Vault 内テンプレート選択モーダル（PDF・画像）
// ===========================================================================
class VaultTemplateSuggestModal extends FuzzySuggestModal {
  constructor(app, plugin, onChooseCallback) {
    super(app);
    this.plugin = plugin;
    this.onChooseCallback = onChooseCallback;
    this.setPlaceholder("テンプレートにするPDFまたは画像（PNG/JPG等）を選択...");
  }

  getItems() {
    const assetsPrefix = `${(this.plugin.settings.noteFolder || "PDF Notes").trim()}/assets/`;
    const all = this.app.vault
      .getFiles()
      .filter((f) => TEMPLATE_EXTENSIONS.includes(f.extension.toLowerCase()));
    const filtered = all.filter((f) => !f.path.startsWith(assetsPrefix));
    return (filtered.length > 0 ? filtered : all).sort((a, b) =>
      a.path.localeCompare(b.path, "ja")
    );
  }

  getItemText(file) {
    return file.path;
  }

  async onChooseItem(file) {
    await this.plugin.registerCustomTemplatePath(file.path);
    if (typeof this.onChooseCallback === "function") {
      this.onChooseCallback(file);
    }
  }
}

// ===========================================================================
// Vault 内画像選択モーダル＆画像追加モーダル（全PDF・手書きノート・Markdown対応）
// ===========================================================================
class VaultImageSuggestModal extends FuzzySuggestModal {
  constructor(app, onChooseCallback) {
    super(app);
    this.onChooseCallback = onChooseCallback;
    this.setPlaceholder("追加する画像（PNG/JPG等）を選択...");
  }

  getItems() {
    return this.app.vault
      .getFiles()
      .filter((f) => IMAGE_EXTENSIONS.includes(f.extension.toLowerCase()))
      .sort((a, b) => b.stat.mtime - a.stat.mtime);
  }

  getItemText(file) {
    return file.path;
  }

  onChooseItem(file) {
    if (typeof this.onChooseCallback === "function") {
      this.onChooseCallback(file);
    }
  }
}

class InsertImageModal extends Modal {
  constructor(app, plugin, targetKind) {
    super(app);
    this.plugin = plugin;
    this.targetKind = targetKind;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "画像を追加（自由移動・サイズ変更可）" });

    let mdAsLink = false;
    if (this.targetKind === "md") {
      new Setting(contentEl)
        .setName("配置方法（Markdownノート）")
        .setDesc("自由配置にするとドラッグ移動やサイズ変更ができ、OFFでMarkdownリンクとして追記します")
        .addToggle((toggle) =>
          toggle.setValue(true).onChange((v) => {
            mdAsLink = !v;
          })
        );
    }

    new Setting(contentEl)
      .setName("端末の写真・ファイルから追加")
      .setDesc("iPadの「写真」「ファイル」などから画像を取り込んで配置します")
      .addButton((btn) =>
        btn
          .setButtonText("端末から選ぶ")
          .setCta()
          .onClick(() => {
            this.plugin.importImageAssetFromDevice(async (file) => {
              await this.plugin.insertImageIntoActiveTarget(file, { mdAsLink });
              this.close();
            });
          })
      );

    new Setting(contentEl)
      .setName("保管庫（Vault）内の画像から選ぶ")
      .setDesc("すでにあるスクリーンショットや資料画像を選択します")
      .addButton((btn) =>
        btn.setButtonText("Vaultから選ぶ").onClick(() => {
          new VaultImageSuggestModal(this.app, async (file) => {
            await this.plugin.insertImageIntoActiveTarget(file, { mdAsLink });
            this.close();
          }).open();
        })
      );

    if (
      this.plugin.lassoClipboard?.type === "crop_image" &&
      this.plugin.lassoClipboard.imagePath
    ) {
      new Setting(contentEl)
        .setName("直前に切り抜いてコピーした画像")
        .setDesc("「切抜AI」でコピーした画像を貼り付けます")
        .addButton((btn) =>
          btn.setButtonText("コピーした画像を貼り付け").onClick(async () => {
            const f = this.app.vault.getAbstractFileByPath(
              this.plugin.lassoClipboard.imagePath
            );
            if (f instanceof TFile) {
              await this.plugin.insertImageIntoActiveTarget(f, { mdAsLink });
            }
            this.close();
          })
        );
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ===========================================================================
// 新規ノート作成モーダル（GoodNotes風 .handnote / 固定 A4 PDF）
// ===========================================================================
class CreateA4NoteModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "新規ノートを作成" });

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    let noteFormat = "goodnotes";
    let fileName = `Note_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    let folder = this.plugin.settings.a4NoteFolder || "A4 Notes";
    let paperType = "grid";
    let templatePath = "";
    let pageCount = 1;
    let landscape = false;

    new Setting(contentEl)
      .setName("ノート形式")
      .setDesc("GoodNotes風は下スワイプでページ追加・画像配置・投げ縄編集ができます")
      .addDropdown((dd) => {
        dd.addOption("goodnotes", "GoodNotes風ノート (.handnote・下スワイプでページ追加)");
        dd.addOption("pdf", "固定PDFノート (.pdf)");
        dd.setValue(noteFormat);
        dd.onChange((v) => {
          noteFormat = v;
        });
      });

    new Setting(contentEl).setName("ノート名").addText((t) =>
      t.setValue(fileName).onChange((v) => {
        fileName = v;
      })
    );

    createFolderPickerSetting(this.app, this.plugin, contentEl, {
      name: "保存先フォルダ",
      desc: "既存フォルダの選択、または「＋ 新規フォルダを作成...」を選べます",
      initialValue: folder,
      extraDefaults: ["A4 Notes", "PDF Notes"],
      onChange: (val) => {
        folder = val;
      },
    });

    let orientSetting;
    let pagesSetting;
    let paperDropdown;

    const updateVisibility = () => {
      const isTpl = paperType === "template";
      orientSetting.settingEl.style.display = isTpl ? "none" : "";
      pagesSetting.settingEl.style.display =
        isTpl && noteFormat === "pdf" ? "none" : "";
    };

    const populatePaperDropdown = (selectValue = null) => {
      const dd = paperDropdown;
      dd.selectEl.empty();
      dd.addOption("grid", "A4 方眼 (5mm)");
      dd.addOption("dot", "A4 ドット方眼 (5mm)");
      dd.addOption("lined", "A4 横罫線 (7mm)");
      dd.addOption("cornell", "コーネル式ノート");
      dd.addOption("blank", "白紙");

      const templates = this.plugin.getTemplateFiles();
      templates.forEach((tpl) => {
        const prefix = tpl.extension.toLowerCase() === "pdf" ? "PDF" : "画像";
        dd.addOption(`tpl::${tpl.path}`, `テンプレ (${prefix}): ${tpl.basename}`);
      });

      const targetVal =
        selectValue ||
        (paperType === "template" && templatePath ? `tpl::${templatePath}` : paperType);
      dd.setValue(targetVal);
      if (targetVal.startsWith("tpl::")) {
        paperType = "template";
        templatePath = targetVal.slice(5);
      } else {
        paperType = targetVal;
        templatePath = "";
      }
      updateVisibility();
    };

    new Setting(contentEl)
      .setName("用紙タイプ / テンプレート")
      .setDesc(
        `「${this.plugin.settings.templateFolder}」または下の追加ボタンからPDF/画像をテンプレート登録できます`
      )
      .addDropdown((dd) => {
        paperDropdown = dd;
        dd.onChange((v) => {
          if (v.startsWith("tpl::")) {
            paperType = "template";
            templatePath = v.slice(5);
          } else {
            paperType = v;
            templatePath = "";
          }
          updateVisibility();
        });
      });

    new Setting(contentEl)
      .setName("テンプレートを追加")
      .setDesc("Vault内のPDF/画像、またはiPad・PC内のファイルをそのまま使えます")
      .addButton((btn) =>
        btn.setButtonText("Vault内から選ぶ").onClick(() => {
          new VaultTemplateSuggestModal(this.app, this.plugin, (file) => {
            populatePaperDropdown(`tpl::${file.path}`);
          }).open();
        })
      )
      .addButton((btn) =>
        btn.setButtonText("端末から取り込む").onClick(() => {
          this.plugin.importTemplateFromDevice((file) => {
            populatePaperDropdown(`tpl::${file.path}`);
          });
        })
      );

    orientSetting = new Setting(contentEl).setName("向き").addDropdown((dd) => {
      dd.addOption("portrait", "縦 (Portrait)");
      dd.addOption("landscape", "横 (Landscape)");
      dd.setValue("portrait");
      dd.onChange((v) => {
        landscape = v === "landscape";
      });
    });

    pagesSetting = new Setting(contentEl)
      .setName("初期ページ数")
      .setDesc("1〜30ページ（GoodNotes風は後から下スワイプで何ページでも追加できます）")
      .addText((t) =>
        t.setValue(String(pageCount)).onChange((v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n >= 1) pageCount = Math.min(30, n);
        })
      );

    populatePaperDropdown("grid");

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("作成して開く")
        .setCta()
        .onClick(async () => {
          try {
            btn.setDisabled(true);
            if (noteFormat === "goodnotes") {
              await this.plugin.createAndOpenGoodNotesNote({
                fileName,
                folder,
                paperType,
                templatePath,
                pageCount,
                landscape,
              });
            } else {
              await this.plugin.createAndOpenA4Note({
                fileName,
                folder,
                paperType,
                templatePath,
                pageCount,
                landscape,
              });
            }
            this.close();
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`作成エラー: ${msg}`);
            btn.setDisabled(false);
          }
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ===========================================================================
// GoodNotes風ノートの用紙・テンプレート変更モーダル
// ===========================================================================
class ChangePageTemplateModal extends Modal {
  constructor(app, plugin, view) {
    super(app);
    this.plugin = plugin;
    this.view = view;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "用紙 / テンプレートを変更" });

    const doc = this.view.docData;
    let paperType = doc?.paperType || "grid";
    let templatePath = doc?.templatePath || "";
    let landscape = !!doc?.landscape;
    let dropdown;
    let orientSetting;

    const updateVisibility = () => {
      orientSetting.settingEl.style.display = paperType === "template" ? "none" : "";
    };

    const populate = (selectVal = null) => {
      dropdown.selectEl.empty();
      dropdown.addOption("grid", "A4 方眼 (5mm)");
      dropdown.addOption("dot", "A4 ドット方眼 (5mm)");
      dropdown.addOption("lined", "A4 横罫線 (7mm)");
      dropdown.addOption("cornell", "コーネル式ノート");
      dropdown.addOption("blank", "白紙");
      this.plugin.getTemplateFiles().forEach((tpl) => {
        const prefix = tpl.extension.toLowerCase() === "pdf" ? "PDF" : "画像";
        dropdown.addOption(`tpl::${tpl.path}`, `テンプレ (${prefix}): ${tpl.basename}`);
      });
      const val =
        selectVal ||
        (paperType === "template" && templatePath ? `tpl::${templatePath}` : paperType);
      dropdown.setValue(val);
      if (val.startsWith("tpl::")) {
        paperType = "template";
        templatePath = val.slice(5);
      } else {
        paperType = val;
        templatePath = "";
      }
      updateVisibility();
    };

    new Setting(contentEl)
      .setName("新しい用紙 / テンプレート")
      .addDropdown((dd) => {
        dropdown = dd;
        dd.onChange((v) => {
          if (v.startsWith("tpl::")) {
            paperType = "template";
            templatePath = v.slice(5);
          } else {
            paperType = v || "grid";
            templatePath = "";
          }
          updateVisibility();
        });
      });

    new Setting(contentEl)
      .setName("ファイルからテンプレート追加")
      .addButton((btn) =>
        btn.setButtonText("Vault内から選ぶ").onClick(() => {
          new VaultTemplateSuggestModal(this.app, this.plugin, (file) => {
            populate(`tpl::${file.path}`);
          }).open();
        })
      )
      .addButton((btn) =>
        btn.setButtonText("端末から取り込む").onClick(() => {
          this.plugin.importTemplateFromDevice((file) => {
            populate(`tpl::${file.path}`);
          });
        })
      );

    orientSetting = new Setting(contentEl).setName("向き").addDropdown((dd) => {
      dd.addOption("portrait", "縦 (Portrait)");
      dd.addOption("landscape", "横 (Landscape)");
      dd.setValue(landscape ? "landscape" : "portrait");
      dd.onChange((v) => {
        landscape = v === "landscape";
      });
    });

    populate();

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("適用する")
        .setCta()
        .onClick(async () => {
          await this.view.applyTemplateToNotebook({
            paperType,
            templatePath,
            landscape,
          });
          this.close();
        })
    );
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ===========================================================================
// 設定画面（フォルダプルダウン＋新規作成対応）
// ===========================================================================
class PdfSketchSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this._saveDebounceTimer = null;
    this._saveDirty = false;
  }

  scheduleDebouncedSave() {
    this._saveDirty = true;
    if (this._saveDebounceTimer !== null) {
      window.clearTimeout(this._saveDebounceTimer);
    }
    this._saveDebounceTimer = window.setTimeout(() => {
      this._saveDebounceTimer = null;
      if (!this._saveDirty) return;
      this._saveDirty = false;
      void this.plugin.saveSettings();
    }, SETTING_SAVE_DEBOUNCE_MS);
  }

  flushDebouncedSave() {
    if (this._saveDebounceTimer !== null) {
      window.clearTimeout(this._saveDebounceTimer);
      this._saveDebounceTimer = null;
    }
    if (this._saveDirty) {
      this._saveDirty = false;
      return this.plugin.saveSettings();
    }
    return Promise.resolve();
  }

  async saveSettingsImmediate() {
    if (this._saveDebounceTimer !== null) {
      window.clearTimeout(this._saveDebounceTimer);
      this._saveDebounceTimer = null;
    }
    this._saveDirty = false;
    await this.plugin.saveSettings();
  }

  hide() {
    void this.flushDebouncedSave();
    if (typeof super.hide === "function") {
      super.hide();
    }
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    const addHeading = (title) => {
      const s = new Setting(containerEl).setName(title);
      if (typeof s.setHeading === "function") {
        s.setHeading();
      } else {
        s.settingEl?.classList?.add?.("setting-item-heading");
      }
      return s;
    };

    // ===== 1. ペンと入力 =====
    addHeading("ペンと入力");

    new Setting(containerEl)
      .setName("端末モード")
      .setDesc(
        "設定は端末ごとに保存されます。iPadは編集、PC・iPhoneは閲覧専用がおすすめです（閲覧専用ではドック非表示・保存無効・軽量表示になります）"
      )
      .addDropdown((dd) => {
        dd.addOption("auto", "自動判定（既定）");
        dd.addOption("edit", "常に編集");
        dd.addOption("viewer", "常に閲覧専用");
        dd.setValue(this.plugin.getDeviceModeSetting());
        dd.onChange(async (value) => {
          if (this._saveDebounceTimer !== null) {
            window.clearTimeout(this._saveDebounceTimer);
            this._saveDebounceTimer = null;
          }
          this._saveDirty = false;
          await this.plugin.setDeviceMode(value);
        });
      });

    new Setting(containerEl)
      .setName("入力方式（スタイラス / タッチ判定）")
      .setDesc(
        "「スマート」は静電容量式スタイラスや細いタッチで描画し、大きな指タッチは無視します"
      )
      .addDropdown((dd) => {
        dd.addOption("smart", "スマート（既定・スタイラス対応）");
        dd.addOption("pencil", "Apple Pencilのみ (pen)");
        dd.addOption("all", "すべて（指・スタイラス・マウス）");
        dd.setValue(this.plugin.getInputMode());
        dd.onChange(async (value) => {
          this.plugin.inputMode = value;
          this.plugin.settings.inputMode = value;
          await this.saveSettingsImmediate();
          this.plugin.updateAllInkCanvasInteractivity();
          this.plugin.refreshDockUI();
        });
      });

    new Setting(containerEl)
      .setName("ペンの筆圧・速度による入り抜き（テーパー処理）")
      .setDesc(
        "Apple Pencilの筆圧（未取得時は描画速度）に応じて線幅と始点・終点を滑らかに補正します"
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.dynamicStrokeFeel !== false)
          .onChange(async (value) => {
            this.plugin.settings.dynamicStrokeFeel = value;
            await this.saveSettingsImmediate();
            this.plugin.scheduleInkSync();
          })
      );

    let tapeTextCtrl = null;
    let tapePickerCtrl = null;
    const tapeSetting = new Setting(containerEl)
      .setName("暗記テープの色")
      .setDesc("ペンの「テープ」スタイルで使用するマスキング色");
    if (typeof tapeSetting.addColorPicker === "function") {
      tapeSetting.addColorPicker((picker) => {
        tapePickerCtrl = picker;
        picker
          .setValue(this.plugin.settings.tapeColor || "#ffd66e")
          .onChange((value) => {
            const v = String(value || "").trim();
            if (!v) return;
            this.plugin.settings.tapeColor = v;
            if (tapeTextCtrl && typeof tapeTextCtrl.setValue === "function") {
              tapeTextCtrl.setValue(v);
            }
            this.scheduleDebouncedSave();
            this.plugin.refreshDockUI();
          });
      });
    }
    tapeSetting.addText((text) => {
      tapeTextCtrl = text;
      text
        .setPlaceholder("#ffd66e")
        .setValue(this.plugin.settings.tapeColor || "#ffd66e")
        .onChange((value) => {
          const v = String(value || "").trim();
          if (v) {
            this.plugin.settings.tapeColor = v;
            if (
              tapePickerCtrl &&
              typeof tapePickerCtrl.setValue === "function" &&
              /^#[0-9a-fA-F]{6}$/.test(v)
            ) {
              tapePickerCtrl.setValue(v);
            }
            this.scheduleDebouncedSave();
            this.plugin.refreshDockUI();
          }
        });
    });

    // ===== 2. ドック =====
    addHeading("ドック");

    new Setting(containerEl)
      .setName("ドックの位置")
      .setDesc("ツールバー（ドック）を画面の上下左右どこに配置するかを選択します")
      .addDropdown((dd) => {
        dd.addOption("right", "右");
        dd.addOption("left", "左");
        dd.addOption("top", "上");
        dd.addOption("bottom", "下");
        dd.setValue(this.plugin.getDockPosition());
        dd.onChange(async (value) => {
          this.plugin.settings.dockPosition = this.plugin.normalizeDockPosition(value);
          this.plugin.applyDockPosition();
          this.plugin.scheduleDockPositionReapply();
          await this.saveSettingsImmediate();
          this.display();
        });
      });

    // v0.9.7: 畳んだドックの寄せ先は現在選択している辺のみ1行表示
    const collapseEndLabels = {
      right: ["上端（既定）", "下端"],
      left: ["上端（既定）", "下端"],
      top: ["右端（既定）", "左端"],
      bottom: ["左端（既定）", "右端"],
    };
    const collapseEdgeNames = { right: "右", left: "左", top: "上", bottom: "下" };
    const currentEdge = this.plugin.getDockPosition();
    new Setting(containerEl)
      .setName(`畳んだドックの寄せ先（${collapseEdgeNames[currentEdge]}辺）`)
      .setDesc(
        `ドックを${collapseEdgeNames[currentEdge]}辺に置いて畳んだ時、辺のどちらの端に寄せるかを選びます`
      )
      .addDropdown((dd) => {
        dd.addOption("default", collapseEndLabels[currentEdge][0]);
        dd.addOption("opposite", collapseEndLabels[currentEdge][1]);
        dd.setValue(
          this.plugin.settings.dockCollapseOpposite?.[currentEdge] === true
            ? "opposite"
            : "default"
        );
        dd.onChange(async (value) => {
          if (!this.plugin.settings.dockCollapseOpposite) {
            this.plugin.settings.dockCollapseOpposite = {};
          }
          this.plugin.settings.dockCollapseOpposite[currentEdge] = value === "opposite";
          this.plugin.applyDockPosition();
          await this.saveSettingsImmediate();
        });
      });

    new Setting(containerEl)
      .setName("ドックをコンパクト表示")
      .setDesc("ツールバーを省スペースなコンパクトサイズで表示します")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.dockCompact === true)
          .onChange(async (value) => {
            this.plugin.settings.dockCompact = value;
            this.plugin.applyDockPosition();
            this.plugin.scheduleDockPositionReapply();
            await this.saveSettingsImmediate();
          })
      );

    // ===== 3. 表示ツール =====
    addHeading("表示ツール");

    const paperReadingVisible = new Set([
      "mode",
      "scroll",
      "pen",
      "highlight",
      "eraser",
      "lasso",
      "crop",
    ]);
    new Setting(containerEl)
      .setName("表示プリセット")
      .setDesc("よく使う構成を一括反映できます（個別のオン/オフも下で変更できます）")
      .addButton((btn) =>
        btn.setButtonText("論文精読").onClick(async () => {
          this.plugin.settings.dockHiddenTools = DOCK_TOOL_IDS.filter(
            (id) => !paperReadingVisible.has(id)
          );
          this.plugin.applyDockPosition();
          this.plugin.scheduleDockPositionReapply();
          await this.saveSettingsImmediate();
          this.display();
        })
      )
      .addButton((btn) =>
        btn.setButtonText("すべて表示").onClick(async () => {
          this.plugin.settings.dockHiddenTools = [];
          this.plugin.applyDockPosition();
          this.plugin.scheduleDockPositionReapply();
          await this.saveSettingsImmediate();
          this.display();
        })
      );

    for (const tool of DOCK_TOOLS) {
      new Setting(containerEl)
        .setName(tool.label)
        .addToggle((toggle) =>
          toggle
            .setValue(!this.plugin.settings.dockHiddenTools.includes(tool.id))
            .onChange(async (visible) => {
              this.plugin.setDockToolHidden(tool.id, !visible);
              await this.saveSettingsImmediate();
            })
        );
    }

    // ===== 4. AI（Gemini） =====
    addHeading("AI（Gemini）");

    new Setting(containerEl)
      .setName("Gemini API Key")
      .setDesc("Google AI Studio で取得した API キー")
      .addText((text) => {
        if (text.inputEl) text.inputEl.type = "password";
        text
          .setPlaceholder("AIzaSy...")
          .setValue(this.plugin.settings.apiKey)
          .onChange((value) => {
            this.plugin.settings.apiKey = String(value || "").trim();
            this.scheduleDebouncedSave();
          });
      });

    new Setting(containerEl)
      .setName("Model ID")
      .setDesc("安定: gemini-3.5-flash-lite / 高精度: gemini-3.8-flash, gemini-4-hydrogen")
      .addText((text) =>
        text.setValue(this.plugin.settings.model).onChange((value) => {
          this.plugin.settings.model = String(value || "").trim();
          this.scheduleDebouncedSave();
        })
      );

    new Setting(containerEl)
      .setName("デフォルトでPDF全体を読み込む")
      .setDesc("オンにすると、切り抜き箇所の質問時に論文全体の文脈も自動で参照します")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeFullPdfByDefault !== false)
          .onChange(async (value) => {
            this.plugin.settings.includeFullPdfByDefault = value;
            await this.saveSettingsImmediate();
          })
      );

    new Setting(containerEl)
      .setName("API 接続テスト")
      .setDesc("現在の API キーと Model ID で Gemini に繋がるか確認します")
      .addButton((btn) =>
        btn
          .setButtonText("接続テストを実行")
          .setCta()
          .onClick(async () => {
            await this.flushDebouncedSave();
            if (!this.plugin.settings.apiKey) {
              new Notice("先に API キーを入力してください。");
              return;
            }
            btn.setButtonText("テスト中...");
            btn.setDisabled(true);
            try {
              const res = await this.plugin.callGeminiMultimodal(
                "接続テストです。「OK」とだけ返答してください。"
              );
              new Notice(`接続成功！返答: ${res}`, 6000);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(`接続失敗: ${msg}`, 10000);
            } finally {
              btn.setButtonText("接続テストを実行");
              btn.setDisabled(false);
            }
          })
      );

    // ===== 5. 保存先 =====
    addHeading("保存先");

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "メモ・直接書き込みデータ保存先フォルダ",
      desc: "PDF/ノートのMarkdownメモ、画像(assets/)、直接書き込み(ink/)の保存先",
      initialValue: this.plugin.settings.noteFolder || "PDF Notes",
      extraDefaults: ["PDF Notes", "A4 Notes"],
      onChange: async (value) => {
        this.plugin.settings.noteFolder = value;
        await this.saveSettingsImmediate();
      },
    });

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "新規ノートの保存先フォルダ",
      desc: "ドックの「新規」から作成した手書きノート / A4 PDFの保存先",
      initialValue: this.plugin.settings.a4NoteFolder || "A4 Notes",
      extraDefaults: ["A4 Notes", "PDF Notes"],
      onChange: async (value) => {
        this.plugin.settings.a4NoteFolder = value;
        await this.saveSettingsImmediate();
      },
    });

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "自作テンプレートフォルダ",
      desc: "PDFや画像テンプレートの保存・読み込み先フォルダ",
      initialValue: this.plugin.settings.templateFolder || "PDF Templates",
      extraDefaults: ["PDF Templates"],
      onChange: async (value) => {
        this.plugin.settings.templateFolder = value;
        await this.saveSettingsImmediate();
      },
    });

    // ===== 6. メンテナンス =====
    addHeading("メンテナンス");

    new Setting(containerEl)
      .setName("PDFアップロードキャッシュをクリア")
      .setDesc("PDFの読み込みがおかしい場合に再アップロードを強制します")
      .addButton((btn) =>
        btn.setButtonText("キャッシュをクリア").onClick(async () => {
          this.plugin.settings.uploadedPdfCache = {};
          await this.saveSettingsImmediate();
          new Notice("PDFキャッシュをクリアしました。");
        })
      );
  }
}
module.exports.PdfSketchSettingTab = PdfSketchSettingTab;

// ===========================================================================
// テキストボックス入力・編集モーダル (C3)
// ===========================================================================
class TextBoxModal extends Modal {
  constructor(
    app,
    plugin,
    { initialText = "", initialColor = null, initialSizeNorm = 0.026, isEdit = false, onConfirm } = {}
  ) {
    super(app);
    this.plugin = plugin;
    this.initialText = initialText;
    this.initialColor = initialColor || plugin.directBaseColor || "#111111";
    this.initialSizeNorm = initialSizeNorm || 0.026;
    this.isEdit = isEdit;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("pdf-sketch-text-modal");
    // v0.7.5 T2: モーダルを上寄せ配置（キーボードに隠れにくくする。CSS 側で位置指定）
    if (this.containerEl) this.containerEl.addClass("pdf-sketch-text-modal-container");
    contentEl.createEl("h3", {
      text: this.isEdit ? "テキストを編集" : "テキストボックスを追加",
    });

    const textarea = contentEl.createEl("textarea", {
      cls: "pdf-sketch-text-input",
      attr: { rows: "4", placeholder: "テキストを入力（改行可）..." },
    });
    textarea.value = this.initialText;

    let selectedColor = this.initialColor;
    let selectedSizeNorm = this.initialSizeNorm;

    const colorTitle = contentEl.createDiv({
      cls: "pdf-sketch-dock-section-title",
      text: "文字色",
    });
    colorTitle.style.marginTop = "10px";
    const colorRow = contentEl.createDiv({ cls: "pdf-sketch-modal-color-row" });
    const palette = this.plugin.getActiveColorSet().colors || ["#111111", "#d93025", "#1a73e8"];
    const swatchBtns = [];
    const syncColorActive = () => {
      swatchBtns.forEach(({ btn, col }) => {
        btn.toggleClass("is-active", col.toLowerCase() === (selectedColor || "").toLowerCase());
      });
    };
    palette.forEach((c) => {
      const sw = colorRow.createEl("button", { cls: "pdf-sketch-color-swatch" });
      sw.style.background = c;
      sw.onclick = () => {
        selectedColor = c;
        syncColorActive();
      };
      swatchBtns.push({ btn: sw, col: c });
    });
    const customLabel = colorRow.createEl("label", {
      cls: "pdf-sketch-color-swatch pdf-sketch-color-custom",
      attr: { title: "自由な色" },
    });
    const colorInp = customLabel.createEl("input", {
      type: "color",
      cls: "pdf-sketch-color-picker-input",
    });
    colorInp.value = selectedColor;
    colorInp.oninput = () => {
      selectedColor = colorInp.value;
      syncColorActive();
    };
    syncColorActive();

    const sizeTitle = contentEl.createDiv({
      cls: "pdf-sketch-dock-section-title",
      text: "文字サイズ",
    });
    sizeTitle.style.marginTop = "10px";
    const sizeRow = contentEl.createDiv({ cls: "pdf-sketch-modal-size-row" });
    const sizeOpts = [
      { label: "小", val: 0.018 },
      { label: "中", val: 0.026 },
      { label: "大", val: 0.038 },
      { label: "特大", val: 0.052 },
    ];
    const sizeBtns = [];
    const syncSizeActive = () => {
      sizeBtns.forEach(({ btn, val }) => {
        btn.toggleClass("is-active", Math.abs(selectedSizeNorm - val) < 0.005);
      });
    };
    sizeOpts.forEach((so) => {
      const b = sizeRow.createEl("button", { text: so.label });
      b.onclick = () => {
        selectedSizeNorm = so.val;
        syncSizeActive();
      };
      sizeBtns.push({ btn: b, val: so.val });
    });
    syncSizeActive();

    const actions = contentEl.createDiv({ cls: "pdf-sketch-modal-actions" });
    const cancelBtn = actions.createEl("button", { text: "キャンセル" });
    cancelBtn.onclick = () => this.close();
    const okBtn = actions.createEl("button", {
      text: this.isEdit ? "更新" : "追加",
      cls: "mod-cta",
    });
    const submit = () => {
      const text = textarea.value.trim();
      if (!text) {
        new Notice("テキストを入力してください。");
        return;
      }
      if (typeof this.onConfirm === "function") {
        this.onConfirm({ text, color: selectedColor, sizeNorm: selectedSizeNorm });
      }
      this.close();
    };
    okBtn.onclick = submit;
    textarea.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    // v0.7.5 T2: ユーザー操作の同期コンテキスト内で focus（modal.open() → onOpen 直後）。
    // setTimeout だと iOS はユーザー操作扱いを失いキーボードが出ない。
    try {
      textarea.focus({ preventScroll: true });
    } catch (_) {
      textarea.focus();
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ===========================================================================
// 要素 / スタンプ挿入モーダル (C4)
// ===========================================================================
class InsertStampModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "要素 / スタンプを挿入" });

    let chosenColor = this.plugin.directBaseColor || "#111111";
    const colorRow = contentEl.createDiv({ cls: "pdf-sketch-modal-color-row" });
    const swatches = [];
    const syncColor = () => {
      swatches.forEach(({ btn, col }) => {
        btn.toggleClass("is-active", col.toLowerCase() === chosenColor.toLowerCase());
      });
    };
    (this.plugin.getActiveColorSet().colors || []).forEach((c) => {
      const sw = colorRow.createEl("button", { cls: "pdf-sketch-color-swatch" });
      sw.style.background = c;
      sw.onclick = () => {
        chosenColor = c;
        syncColor();
      };
      swatches.push({ btn: sw, col: c });
    });
    syncColor();

    const grid = contentEl.createDiv({ cls: "pdf-sketch-stamp-grid" });
    const stamps = [
      { id: "star", label: "★ 星" },
      { id: "heart", label: "♥ ハート" },
      { id: "check", label: "✓ チェック" },
      { id: "cross", label: "✕ バツ" },
      { id: "arrow-right", label: "→ 右矢印" },
      { id: "arrow-up", label: "↑ 上矢印" },
      { id: "circle-badge", label: "◎ 丸囲み" },
      { id: "sticky", label: "🗒 付箋枠" },
    ];
    stamps.forEach((st) => {
      const btn = grid.createEl("button", {
        text: st.label,
        cls: "pdf-sketch-stamp-btn",
      });
      btn.onclick = async () => {
        this.close();
        await this.plugin.insertStampIntoActiveTarget(st.id, chosenColor);
      };
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

// ===========================================================================
// AI文字起こし結果表示モーダル (C5)
// ===========================================================================
class TranscribeResultModal extends Modal {
  constructor(app, text) {
    super(app);
    this.resultText = text || "";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("pdf-sketch-transcribe-modal");
    contentEl.createEl("h3", { text: "AI文字起こし結果" });

    const ta = contentEl.createEl("textarea", {
      cls: "pdf-sketch-text-input",
      attr: { rows: "8" },
    });
    ta.value = this.resultText;

    const actions = contentEl.createDiv({ cls: "pdf-sketch-modal-actions" });
    const copyBtn = actions.createEl("button", {
      text: "クリップボードにコピー",
      cls: "mod-cta",
    });
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(ta.value);
        new Notice("クリップボードにコピーしました");
      } catch (_) {
        new Notice("コピーに失敗しました");
      }
    };
    const closeBtn = actions.createEl("button", { text: "閉じる" });
    closeBtn.onclick = () => this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

// v0.7.5 T3: 自プラグインのモーダルに目印クラスを付与（ドック自動非表示の除外対象）
[
  VaultTemplateSuggestModal,
  VaultImageSuggestModal,
  InsertImageModal,
  CreateA4NoteModal,
  ChangePageTemplateModal,
  TextBoxModal,
  InsertStampModal,
  TranscribeResultModal,
].forEach(markOwnModalClass);
