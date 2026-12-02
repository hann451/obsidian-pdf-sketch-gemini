const {
  Component,
  FuzzySuggestModal,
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
const HANDNOTE_EXT = "handnote";
const TEMPLATE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "webp", "svg"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "svg", "gif"];

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  noteFolder: "PDF Notes",
  a4NoteFolder: "A4 Notes",
  templateFolder: "PDF Templates",
  customTemplatePaths: [],
  includeFullPdfByDefault: true,
  uploadedPdfCache: {},
};

const PRESET_PEN_COLORS = [
  { label: "黒", value: "#111111" },
  { label: "濃紺", value: "#1e3a8a" },
  { label: "青", value: "#1a73e8" },
  { label: "赤", value: "#d93025" },
  { label: "緑", value: "#188038" },
  { label: "橙", value: "#e37400" },
  { label: "紫", value: "#8430ce" },
];

const PRESET_HIGHLIGHT_COLORS = [
  { label: "黄", value: "#facc15" },
  { label: "桃", value: "#f472b6" },
  { label: "緑", value: "#4ade80" },
  { label: "水", value: "#38bdf8" },
  { label: "橙", value: "#fb923c" },
  { label: "紫", value: "#c084fc" },
  { label: "レモン", value: "#fde047" },
];

const SVG_FALLBACKS = {
  "chevron-right": '<polyline points="9 18 15 12 9 6"/>',
  "chevron-left": '<polyline points="15 18 9 12 15 6"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  "pen-tool": '<path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/>',
  "image-plus": '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7"/><line x1="16" x2="22" y1="5" y2="5"/><line x1="19" x2="19" y1="2" y2="8"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  "file-plus-2": '<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M3 15h6"/><path d="M6 12v6"/>',
  pen: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  feather: '<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" x2="2" y1="8" y2="22"/><line x1="17.5" x2="9" y1="15" y2="15"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  dashed: '<line x1="3" x2="7" y1="12" y2="12"/><line x1="10" x2="14" y1="12" y2="12"/><line x1="17" x2="21" y1="12" y2="12"/>',
  eraser: '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>',
  lasso: '<path d="M7 22a5 5 0 0 1-2-4"/><path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1"/><path d="M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/>',
  "undo-2": '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/>',
  "redo-2": '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13"/>',
  hand: '<path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0"/><path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
  "trash-2": '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
};

function setIconWithFallback(el, iconName, size = 16) {
  el.empty();
  if (iconName !== "dashed" && iconName !== "lasso" && iconName !== "eraser") {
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
  const createBtn = creatorRow.createEl("button", {
    text: "作成",
    cls: "mod-cta",
  });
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

  return {
    getValue: () => current,
  };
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

  return {
    getValue: () => current,
  };
}

// ===========================================================================
// 共通ジオメトリ・消しゴム・投げ縄・ホールド直線化ヘルパー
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
  const dist = Math.hypot(dxPx, dyPx);
  if (dist < 1) {
    return { ...endPt };
  }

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

/**
 * ストローク共通描画ヘルパー（ボールペン・万年筆筆圧・蛍光・点線対応）
 */
function drawStrokePathCommon(ctx, stroke, mapX, mapY, lineWidthPx, showEndpointHandle = false) {
  const pts = stroke.points;
  if (!pts || !pts.length) return;

  const style =
    stroke.penStyle || (stroke.tool === "highlighter" ? "highlighter" : "ballpen");
  const color = stroke.color || "#111111";

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (style === "highlighter") {
    if (!color.startsWith("rgba(")) {
      ctx.globalAlpha = typeof stroke.opacity === "number" ? stroke.opacity : 0.35;
    }
  } else if (style === "dashed") {
    ctx.setLineDash([Math.max(4, lineWidthPx * 2.5), Math.max(3, lineWidthPx * 1.9)]);
  }

  if (pts.length === 1) {
    ctx.lineWidth = lineWidthPx;
    ctx.beginPath();
    ctx.arc(mapX(pts[0]), mapY(pts[0]), lineWidthPx / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // 万年筆モード（筆圧による強弱表現、直線整形時は均一）
  if (style === "fountain" && !stroke._straightened && pts.length > 2) {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const pA = typeof a.p === "number" ? a.p : 0.5;
      const pB = typeof b.p === "number" ? b.p : 0.5;
      const pressure = (pA + pB) / 2;
      ctx.lineWidth = Math.max(0.8, lineWidthPx * (0.45 + 0.95 * pressure));
      ctx.beginPath();
      ctx.moveTo(mapX(a), mapY(a));
      ctx.lineTo(mapX(b), mapY(b));
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  ctx.lineWidth = lineWidthPx;
  ctx.beginPath();
  ctx.moveTo(mapX(pts[0]), mapY(pts[0]));
  for (let i = 1; i < pts.length - 1; i++) {
    const x1 = mapX(pts[i]);
    const y1 = mapY(pts[i]);
    const midX = (x1 + mapX(pts[i + 1])) / 2;
    const midY = (y1 + mapY(pts[i + 1])) / 2;
    ctx.quadraticCurveTo(x1, y1, midX, midY);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(mapX(last), mapY(last));
  ctx.stroke();

  if (showEndpointHandle && stroke._straightened && pts.length >= 2) {
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(mapX(last), mapY(last), Math.max(4, lineWidthPx * 0.9), 0, Math.PI * 2);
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

function drawSelectionRectAndHandle(ctx, boxCss) {
  if (!boxCss) return;
  ctx.save();
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(boxCss.x, boxCss.y, boxCss.w, boxCss.h);

  ctx.setLineDash([]);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#1a73e8";
  ctx.lineWidth = 2;
  const hx = boxCss.x + boxCss.w;
  const hy = boxCss.y + boxCss.h;
  ctx.beginPath();
  ctx.arc(hx, hy, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function attachStylusScrollGuard(canvas, plugin) {
  const handler = (e) => {
    if (!plugin.directWriteMode) return;
    if (!plugin.directPencilOnly) {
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
    this.resizeObserver = null;
    this.selection = null; // { pageIndex, strokeIndices: Set<number>, imageIndices: Set<number>, boundsNorm }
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
    });

    this.docData = parsed;
    this.buildAndRender();

    this.plugin.directWriteMode = true;
    this.plugin.refreshDockUI();
    this.updateAllCanvasInteractivity();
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

    // トップバー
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
    const tplBtn = actions.createEl("button", { text: "用紙/テンプレ" });
    tplBtn.onclick = () => {
      new ChangePageTemplateModal(this.app, this.plugin, this).open();
    };

    const imgBtn = actions.createEl("button", { text: "🖼 画像追加" });
    imgBtn.onclick = () => this.plugin.openInsertImageFlow();

    const pasteBtn = actions.createEl("button", { text: "📋 貼付" });
    pasteBtn.onclick = () => this.pasteClipboardToVisiblePage();

    const addPageBtn = actions.createEl("button", {
      text: "＋ ページ追加",
      cls: "mod-cta",
    });
    addPageBtn.onclick = () => this.appendPage({ scrollIntoView: true });

    const zoomOutBtn = actions.createEl("button", { text: "−", attr: { title: "縮小" } });
    const zoomResetBtn = actions.createEl("button", {
      text: "100%",
      attr: { title: "倍率リセット" },
    });
    const zoomInBtn = actions.createEl("button", { text: "＋", attr: { title: "拡大" } });
    this.zoomResetBtn = zoomResetBtn;

    const setZoom = (next) => {
      this.zoomScale = Math.min(2.4, Math.max(0.6, Math.round(next * 100) / 100));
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

    const pullFooter = scrollEl.createDiv({
      cls: "gnote-pull-footer",
      text: "↑ 下端から引き上げて新規ページを追加（タップでも追加）",
    });
    this.pullFooterEl = pullFooter;
    pullFooter.onclick = () => this.appendPage({ scrollIntoView: true });

    this.attachScrollGestures(scrollEl, pullFooter);

    this.docData.pages.forEach((pageDef, idx) => {
      this.createPageElement(pageDef, idx);
    });

    requestAnimationFrame(() => this.relayoutPages());
  }

  attachScrollGestures(scrollEl, pullFooter) {
    let pullTracking = false;
    let pullStartY = 0;
    let pullReady = false;

    const resetPullUI = () => {
      pullTracking = false;
      pullReady = false;
      pullFooter.removeClass("is-ready");
      pullFooter.style.transform = "";
      pullFooter.setText("↑ 下端から引き上げて新規ページを追加（タップでも追加）");
    };

    scrollEl.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 2) {
          this.pinchStartDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          this.pinchStartZoom = this.zoomScale;
          resetPullUI();
          return;
        }
        if (e.touches.length !== 1) return;
        const t = e.touches[0];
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
        if (e.touches.length === 2 && this.pinchStartDist > 0) {
          const dist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          const next = Math.min(
            2.4,
            Math.max(0.6, this.pinchStartZoom * (dist / this.pinchStartDist))
          );
          this.zoomScale = Math.round(next * 100) / 100;
          this.zoomResetBtn?.setText(`${Math.round(this.zoomScale * 100)}%`);
          return;
        }
        if (!pullTracking || e.touches.length !== 1) return;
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
      { passive: true }
    );

    const onTouchFinish = () => {
      if (this.pinchStartDist > 0) {
        this.pinchStartDist = 0;
        this.relayoutPages();
      }
      if (pullTracking) {
        const shouldAdd = pullReady;
        resetPullUI();
        if (shouldAdd) {
          this.appendPage({ scrollIntoView: true });
        }
      }
    };

    scrollEl.addEventListener("touchend", onTouchFinish, { passive: true });
    scrollEl.addEventListener("touchcancel", onTouchFinish, { passive: true });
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

    const entry = { pageDef, pageEl, bgCanvas, imgCanvas, inkCanvas, idx };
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
      }

      await this.renderPageImages(entry);
      this.applyInteractivityToCanvas(entry.inkCanvas);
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

  async renderPageImages(entry) {
    const ctx = entry.imgCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = entry._inkDpr || window.devicePixelRatio || 1;
    const w = entry._inkCssW || entry.imgCanvas.clientWidth || 1;
    const h = entry._inkCssH || entry.imgCanvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const images = entry.pageDef.images || [];
    for (const imgObj of images) {
      const f = this.app.vault.getAbstractFileByPath(imgObj.path);
      if (!(f instanceof TFile)) continue;
      try {
        const el = await this.plugin.getTemplateImage(f);
        if (el) {
          ctx.drawImage(el, imgObj.x * w, imgObj.y * h, imgObj.w * w, imgObj.h * h);
        }
      } catch (_) {}
    }
  }

  renderPageInk(entry, activeStroke = null, lassoPts = null) {
    const ctx = entry.inkCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = entry._inkDpr || window.devicePixelRatio || 1;
    const w = entry._inkCssW || entry.inkCanvas.clientWidth || 1;
    const h = entry._inkCssH || entry.inkCanvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const strokes = entry.pageDef.strokes || [];
    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;

    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), false);
    }
    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        true
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (this.selection && this.selection.pageIndex === entry.idx) {
      const b = this.selection.boundsNorm;
      drawSelectionRectAndHandle(ctx, {
        x: b.minX * w,
        y: b.minY * h,
        w: Math.max(16, (b.maxX - b.minX) * w),
        h: Math.max(16, (b.maxY - b.minY) * h),
      });
    }
  }

  computeSelectionBounds(pageIndex, strokeIndices, imageIndices) {
    const pageDef = this.docData.pages[pageIndex];
    if (!pageDef) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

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

    if (!isFinite(minX)) return null;
    const padX = 0.015;
    const padY = 0.012;
    return {
      minX: Math.max(0, minX - padX),
      minY: Math.max(0, minY - padY),
      maxX: Math.min(1, maxX + padX),
      maxY: Math.min(1, maxY + padY),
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

  showSelectionUI(pageIndex, strokeIndices, imageIndices) {
    this.clearSelectionUI();
    const boundsNorm = this.computeSelectionBounds(pageIndex, strokeIndices, imageIndices);
    if (!boundsNorm) return;
    this.selection = { pageIndex, strokeIndices, imageIndices, boundsNorm };

    const entry = this.pageEls[pageIndex];
    if (!entry) return;
    this.renderPageInk(entry);

    const bar = entry.pageEl.createDiv({ cls: "gnote-selection-bar" });
    this.selBarEl = bar;
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());

    const cutBtn = bar.createEl("button", { text: "切り取り" });
    const copyBtn = bar.createEl("button", { text: "コピー" });
    const dupBtn = bar.createEl("button", { text: "複製" });
    const recolorBtn = bar.createEl("button", { text: "色変更" });
    const delBtn = bar.createEl("button", { text: "削除" });
    const closeBtn = bar.createEl("button", { text: "✕" });

    if (strokeIndices.size === 0) {
      recolorBtn.style.display = "none";
    }

    copyBtn.onclick = () => {
      this.copySelectionToClipboard();
      new Notice("選択範囲をコピーしました（「貼付」で貼り付け可）");
    };
    cutBtn.onclick = () => {
      this.copySelectionToClipboard();
      this.deleteSelectedItems();
      new Notice("切り取りました");
    };
    dupBtn.onclick = () => {
      this.copySelectionToClipboard();
      this.pasteClipboardToPage(pageIndex, 0.03, 0.03);
    };
    recolorBtn.onclick = () => {
      this.recolorSelectedStrokes(this.plugin.directBaseColor);
    };
    delBtn.onclick = () => {
      this.deleteSelectedItems();
    };
    closeBtn.onclick = () => this.clearSelectionUI();

    this.positionSelectionBar();
  }

  positionSelectionBar() {
    if (!this.selection || !this.selBarEl) return;
    const entry = this.pageEls[this.selection.pageIndex];
    if (!entry) return;
    const w = entry._inkCssW || entry.pageEl.clientWidth || 400;
    const h = entry._inkCssH || entry.pageEl.clientHeight || 500;
    const b = this.selection.boundsNorm;
    const leftPx = Math.min(Math.max(6, b.minX * w), Math.max(6, w - 260));
    const topPx = b.minY * h > 44 ? b.minY * h - 38 : Math.min(h - 40, b.maxY * h + 10);
    this.selBarEl.style.left = `${Math.round(leftPx)}px`;
    this.selBarEl.style.top = `${Math.round(topPx)}px`;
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
    this.plugin.lassoClipboard = {
      type: "selection",
      strokes,
      images,
    };
  }

  deleteSelectedItems() {
    if (!this.selection) return;
    const { pageIndex, strokeIndices, imageIndices } = this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry) return;

    this.pushUndo(pageIndex);
    pageDef.strokes = pageDef.strokes.filter((_, idx) => !strokeIndices.has(idx));
    pageDef.images = pageDef.images.filter((_, idx) => !imageIndices.has(idx));

    this.clearSelectionUI();
    this.renderPageImages(entry);
    this.renderPageInk(entry);
    this.requestSave();
  }

  recolorSelectedStrokes(newColor) {
    if (!this.selection) return;
    const { pageIndex, strokeIndices } = this.selection;
    const pageDef = this.docData.pages[pageIndex];
    const entry = this.pageEls[pageIndex];
    if (!pageDef || !entry || strokeIndices.size === 0) return;

    this.pushUndo(pageIndex);
    strokeIndices.forEach((idx) => {
      if (pageDef.strokes[idx]) {
        pageDef.strokes[idx].color = newColor;
      }
    });
    this.renderPageInk(entry);
    this.requestSave();
  }

  async pasteClipboardToVisiblePage() {
    const idx = this.getVisiblePageIndex();
    await this.pasteClipboardToPage(idx, 0.15, 0.15);
  }

  async pasteClipboardToPage(pageIndex, offsetX = 0.15, offsetY = 0.15) {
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

    this.pushUndo(pageIndex);
    const newStrokeIndices = new Set();
    const newImageIndices = new Set();

    for (const s of clip.strokes || []) {
      const idx = pageDef.strokes.length;
      pageDef.strokes.push({
        ...s,
        points: s.points.map((p) => ({
          ...p,
          x: Math.min(1, Math.max(0, p.x + offsetX)),
          y: Math.min(1, Math.max(0, p.y + offsetY)),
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

    await this.renderPageImages(entry);
    this.showSelectionUI(pageIndex, newStrokeIndices, newImageIndices);
    this.requestSave();
    new Notice("貼り付けました（ドラッグで位置調整できます）");
  }

  async insertImageFileOnPage(imgFile, targetPageIdx = null) {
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
    this.plugin.directPenTool = "lasso";
    this.plugin.refreshDockUI();
    this.updateAllCanvasInteractivity();

    await this.renderPageImages(entry);
    this.showSelectionUI(pageIndex, new Set(), new Set([imgIdx]));
    this.requestSave();
    new Notice("画像を追加しました（ドラッグで移動・右下○で拡大縮小できます）");
  }

  applyInteractivityToCanvas(canvas) {
    if (!this.plugin.directWriteMode) {
      canvas.style.pointerEvents = "none";
      canvas.style.touchAction = "auto";
      canvas.removeClass("is-writing");
    } else {
      canvas.style.pointerEvents = "auto";
      canvas.style.touchAction = this.plugin.directPencilOnly
        ? "pan-x pan-y pinch-zoom"
        : "none";
      canvas.addClass("is-writing");
    }
  }

  updateAllCanvasInteractivity() {
    this.pageEls.forEach((entry) => {
      this.applyInteractivityToCanvas(entry.inkCanvas);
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
    });
    this.redoStack = [];
    if (this.undoStack.length > 40) {
      this.undoStack.shift();
    }
  }

  bindPageInkEvents(entry) {
    const canvas = entry.inkCanvas;
    attachStylusScrollGuard(canvas, this.plugin);

    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;
    let lassoPts = null;
    let dragSelMode = null; // "move" | "resize"
    let dragStartPt = null;
    let dragLastPt = null;
    let resizeStartBounds = null;
    let resizeSnapshot = null;

    const getNormPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / (r.height || 1))),
        p: e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5,
      };
    };

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, h);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        this.renderPageInk(entry, activeStroke);
      },
    });

    const eraseAt = (normPt) => {
      const w = entry._inkCssW || canvas.clientWidth || 1;
      const h = entry._inkCssH || canvas.clientHeight || 1;
      const radius = 14 * (this.plugin.directThicknessScale || 1);
      const strokes = entry.pageDef.strokes || [];
      const before = strokes.length;
      entry.pageDef.strokes = strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, normPt.x, normPt.y, radius, w, h)
      );
      if (entry.pageDef.strokes.length !== before) {
        erasedSomething = true;
        this.renderPageInk(entry);
      }
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.plugin.directWriteMode) return;
      if (this.plugin.directPencilOnly && e.pointerType !== "pen") return;

      e.preventDefault();
      e.stopPropagation();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      activePointerId = e.pointerId;
      const pt = getNormPos(e);
      const w = entry._inkCssW || canvas.clientWidth || 1;
      const h = entry._inkCssH || canvas.clientHeight || 1;

      // 既存の選択範囲内／リサイズハンドル上をドラッグしたかチェック
      if (this.selection && this.selection.pageIndex === entry.idx) {
        const b = this.selection.boundsNorm;
        const hx = b.maxX * w;
        const hy = b.maxY * h;
        const px = pt.x * w;
        const py = pt.y * h;
        if (Math.hypot(px - hx, py - hy) <= 20) {
          dragSelMode = "resize";
          dragStartPt = pt;
          resizeStartBounds = { ...b };
          this.pushUndo(entry.idx);
          resizeSnapshot = {
            strokes: new Map(),
            images: new Map(),
          };
          this.selection.strokeIndices.forEach((idx) => {
            const s = entry.pageDef.strokes[idx];
            if (s) resizeSnapshot.strokes.set(idx, s.points.map((p) => ({ ...p })));
          });
          this.selection.imageIndices.forEach((idx) => {
            const im = entry.pageDef.images[idx];
            if (im) resizeSnapshot.images.set(idx, { ...im });
          });
          return;
        }
        if (pt.x >= b.minX && pt.x <= b.maxX && pt.y >= b.minY && pt.y <= b.maxY) {
          dragSelMode = "move";
          dragLastPt = pt;
          this.pushUndo(entry.idx);
          return;
        }
      }

      if (this.plugin.directPenTool === "lasso") {
        this.clearSelectionUI();
        lassoPts = [pt];
        this.renderPageInk(entry, null, lassoPts);
        return;
      }

      this.clearSelectionUI();

      if (this.plugin.directPenTool === "eraser") {
        this.pushUndo(entry.idx);
        erasedSomething = false;
        eraseAt(pt);
        return;
      }

      const cfg = this.plugin.getActivePenConfig();
      this.pushUndo(entry.idx);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      straightener.start(e.clientX, e.clientY, pt);
      this.renderPageInk(entry, activeStroke);
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.plugin.directWriteMode || activePointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();

      const pt = getNormPos(e);
      const w = entry._inkCssW || canvas.clientWidth || 1;
      const h = entry._inkCssH || canvas.clientHeight || 1;

      if (dragSelMode === "move" && this.selection && dragLastPt) {
        const dx = pt.x - dragLastPt.x;
        const dy = pt.y - dragLastPt.y;
        dragLastPt = pt;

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

        this.selection.boundsNorm.minX += dx;
        this.selection.boundsNorm.maxX += dx;
        this.selection.boundsNorm.minY += dy;
        this.selection.boundsNorm.maxY += dy;

        if (this.selection.imageIndices.size > 0) this.renderPageImages(entry);
        this.renderPageInk(entry);
        this.positionSelectionBar();
        return;
      }

      if (dragSelMode === "resize" && this.selection && resizeSnapshot && resizeStartBounds) {
        const bw = Math.max(0.02, resizeStartBounds.maxX - resizeStartBounds.minX);
        const bh = Math.max(0.02, resizeStartBounds.maxY - resizeStartBounds.minY);
        const sx = Math.max(0.2, (pt.x - resizeStartBounds.minX) / bw);
        const sy = Math.max(0.2, (pt.y - resizeStartBounds.minY) / bh);
        const scale =
          this.selection.imageIndices.size > 0 && this.selection.strokeIndices.size === 0
            ? Math.max(sx, sy)
            : null;
        const fx = scale ?? sx;
        const fy = scale ?? sy;

        resizeSnapshot.strokes.forEach((origPts, idx) => {
          const s = entry.pageDef.strokes[idx];
          if (!s) return;
          s.points = origPts.map((p) => ({
            ...p,
            x: resizeStartBounds.minX + (p.x - resizeStartBounds.minX) * fx,
            y: resizeStartBounds.minY + (p.y - resizeStartBounds.minY) * fy,
          }));
        });
        resizeSnapshot.images.forEach((origIm, idx) => {
          const im = entry.pageDef.images[idx];
          if (!im) return;
          im.x = resizeStartBounds.minX + (origIm.x - resizeStartBounds.minX) * fx;
          im.y = resizeStartBounds.minY + (origIm.y - resizeStartBounds.minY) * fy;
          im.w = origIm.w * fx;
          im.h = origIm.h * fy;
        });

        this.selection.boundsNorm = {
          minX: resizeStartBounds.minX,
          minY: resizeStartBounds.minY,
          maxX: Math.min(1, resizeStartBounds.minX + bw * fx),
          maxY: Math.min(1, resizeStartBounds.minY + bh * fy),
        };
        if (this.selection.imageIndices.size > 0) this.renderPageImages(entry);
        this.renderPageInk(entry);
        this.positionSelectionBar();
        return;
      }

      if (lassoPts) {
        const prev = lassoPts[lassoPts.length - 1];
        if (!prev || Math.hypot((pt.x - prev.x) * w, (pt.y - prev.y) * h) >= 4) {
          lassoPts.push(pt);
          this.renderPageInk(entry, null, lassoPts);
        }
        return;
      }

      if (this.plugin.directPenTool === "eraser") {
        eraseAt(pt);
        return;
      }

      if (!activeStroke) return;
      const res = straightener.move(e.clientX, e.clientY, pt);
      if (res.straightened && res.startPt) {
        const snappedEnd = snapStraightEndpoint(res.startPt, pt, w, h);
        activeStroke.points = [{ ...res.startPt }, snappedEnd];
        activeStroke._straightened = true;
        this.renderPageInk(entry, activeStroke);
        return;
      }

      const pts = activeStroke.points;
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.0018) {
        pts.push(pt);
        this.renderPageInk(entry, activeStroke);
      }
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      straightener.end();

      if (dragSelMode) {
        dragSelMode = null;
        dragStartPt = null;
        dragLastPt = null;
        resizeStartBounds = null;
        resizeSnapshot = null;
        this.requestSave();
        return;
      }

      if (lassoPts) {
        const poly = lassoPts;
        lassoPts = null;
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;

        let spanPx = 0;
        for (let i = 1; i < poly.length; i++) {
          spanPx += Math.hypot((poly[i].x - poly[i - 1].x) * w, (poly[i].y - poly[i - 1].y) * h);
        }

        if (spanPx < 14 && poly.length > 0) {
          // タップ：画像上をタップしたら画像選択
          const tap = poly[0];
          const images = entry.pageDef.images || [];
          for (let i = images.length - 1; i >= 0; i--) {
            const im = images[i];
            if (tap.x >= im.x && tap.x <= im.x + im.w && tap.y >= im.y && tap.y <= im.y + im.h) {
              this.showSelectionUI(entry.idx, new Set(), new Set([i]));
              return;
            }
          }
          this.renderPageInk(entry);
          return;
        }

        const strokeIndices = new Set();
        (entry.pageDef.strokes || []).forEach((s, idx) => {
          if (strokeInPolygon(s.points, poly, 1, 1)) {
            strokeIndices.add(idx);
          }
        });
        const imageIndices = new Set();
        (entry.pageDef.images || []).forEach((im, idx) => {
          if (rectIntersectsPolygon(im, poly)) {
            imageIndices.add(idx);
          }
        });

        if (strokeIndices.size > 0 || imageIndices.size > 0) {
          this.showSelectionUI(entry.idx, strokeIndices, imageIndices);
        } else {
          this.renderPageInk(entry);
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        entry.pageDef.strokes.push(activeStroke);
        activeStroke = null;
        this.renderPageInk(entry);
        this.requestSave();
      } else if (this.plugin.directPenTool === "eraser") {
        if (erasedSomething) {
          this.requestSave();
        } else if (this.undoStack.length > 0) {
          this.undoStack.pop();
        }
      }
    };

    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
  }

  async appendPage({ scrollIntoView = true } = {}) {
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
      });
      pageDef.strokes = entry.strokesSnapshot;
      pageDef.images = entry.imagesSnapshot || [];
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
      });
      pageDef.strokes = entry.strokesSnapshot;
      pageDef.images = entry.imagesSnapshot || [];
      this.renderPageImages(pageView);
      this.renderPageInk(pageView);
      this.requestSave();
    }
  }

  clearAllPages() {
    if (!this.docData) return;
    const total = this.docData.pages.reduce(
      (sum, p) => sum + (p.strokes?.length || 0) + (p.images?.length || 0),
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
// メインプラグインクラス
// ===========================================================================
module.exports = class PdfSketchGeminiPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.overlayEl = null;
    this.popupEl = null;
    this.renderComp = null;

    this.registerView(VIEW_TYPE_GOODNOTES, (leaf) => new GoodNotesNotebookView(leaf, this));
    this.registerExtensions([HANDNOTE_EXT], VIEW_TYPE_GOODNOTES);

    this.templateImageCache = new Map();
    this.templatePdfDocCache = new Map();

    // 右側ドック・ペン詳細設定状態
    this.dockEl = null;
    this.dockCollapsed = false;
    this.directWriteMode = false;
    this.directPenTool = "pen"; // "pen" | "eraser" | "lasso"
    this.directPenStyle = "ballpen"; // "ballpen" | "fountain" | "highlighter" | "dashed"
    this.directBaseColor = "#111111";
    this.directHighlightColor = "#facc15";
    this.directThicknessScale = 1.0;
    this.directPencilOnly = true;
    this.lassoClipboard = null;

    this.inkCache = new Map();
    this.mdInkCache = new Map();
    this.saveTimers = new Map();
    this.directUndoStack = [];
    this.directRedoStack = [];
    this.mdUndoStack = [];
    this.mdRedoStack = [];
    this.pageObserver = null;
    this.observedRoot = null;
    this.mdResizeObserver = null;
    this.observedMdHost = null;
    this.syncRafId = null;

    // リボンアイコン
    this.addRibbonIcon("crop", "範囲選択して手書き質問", () => {
      this.startAreaSelection();
    });
    this.addRibbonIcon("file-plus-2", "新規ノートを作成（GoodNotes風 / A4 PDF）", () => {
      this.openCreateA4Modal();
    });

    // コマンドパレット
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
      name: "ノートへ画像を追加（端末 / Vault / コピー済み）",
      callback: () => this.openInsertImageFlow(),
    });
    this.addCommand({
      id: "create-a4-note",
      name: "新規ノート（GoodNotes風 / 方眼 / テンプレート）を作成",
      callback: () => this.openCreateA4Modal(),
    });

    this.addSettingTab(new PdfSketchSettingTab(this.app, this));
    this.createRightDock();

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.onWorkspaceChanged())
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => this.onWorkspaceChanged())
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.scheduleInkSync())
    );

    this.onWindowResize = () => this.scheduleInkSync();
    window.addEventListener("resize", this.onWindowResize);

    window.setTimeout(() => this.onWorkspaceChanged(), 400);
  }

  onunload() {
    this.cleanupUI();
    this.disconnectPageObserver();
    this.disconnectMdObserver();
    if (this.syncRafId) {
      cancelAnimationFrame(this.syncRafId);
      this.syncRafId = null;
    }
    window.removeEventListener("resize", this.onWindowResize);
    for (const timer of this.saveTimers.values()) {
      window.clearTimeout(timer);
    }
    this.saveTimers.clear();

    document
      .querySelectorAll("canvas.pdf-direct-ink-canvas, canvas.md-direct-ink-canvas")
      .forEach((el) => el.remove());
    if (this.dockEl) {
      this.dockEl.remove();
      this.dockEl = null;
    }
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

  getActivePenConfig() {
    const scale = this.directThicknessScale || 1;
    if (this.directPenStyle === "highlighter") {
      return {
        tool: "highlighter",
        penStyle: "highlighter",
        color: this.directHighlightColor || "#facc15",
        opacity: 0.36,
        widthNorm: 0.018 * scale,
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
    const kind = this.getActiveTargetKind();
    if (!kind) {
      new Notice("先に手書きノート(.handnote)またはMarkdownノート(.md)を開いてください。");
      return;
    }
    if (kind === "pdf") {
      new Notice(
        "固定PDFへの直接画像貼付は未対応です。GoodNotes風ノート(.handnote)へ貼り付けるか、「✂️ 切抜AI」の「コピー」機能をご利用ください。",
        6000
      );
      return;
    }
    new InsertImageModal(this.app, this).open();
  }

  async insertImageIntoActiveTarget(imgFile) {
    const kind = this.getActiveTargetKind();
    if (kind === "goodnotes") {
      const view = this.getActiveGoodNotesView();
      if (view) {
        await view.insertImageFileOnPage(imgFile);
      }
      return;
    }
    if (kind === "md") {
      const mdFile = this.getActiveMdFile();
      if (mdFile) {
        await this.app.vault.append(mdFile, `\n![[${imgFile.path}]]\n`);
        new Notice(`画像をノート末尾に追加しました: ${imgFile.basename}`);
      }
    }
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
  // 右側フローティング・ショートカットドック（刷新：アイコン＋ラベル＋詳細ツール）
  // =========================================================================
  getActiveGoodNotesView() {
    const leaf = this.app.workspace.activeLeaf;
    if (leaf && leaf.view && leaf.view.getViewType() === VIEW_TYPE_GOODNOTES) {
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

  createRightDock() {
    if (this.dockEl) this.dockEl.remove();

    const dock = document.body.createDiv({ cls: "pdf-sketch-dock" });
    this.dockEl = dock;

    // 左側に展開する見やすいペン・ツールパレット
    const subbar = dock.createDiv({ cls: "pdf-sketch-dock-subbar" });
    this.penSubBarEl = subbar;

    // 1. ツール選択グリッド（2列×3行）
    subbar.createDiv({ cls: "pdf-sketch-dock-section-title", text: "ペン・ツール" });
    const toolGrid = subbar.createDiv({ cls: "pdf-sketch-dock-tool-grid" });

    const toolSpecs = [
      { id: "ballpen", label: "ペン", icon: "pen", mode: "pen", style: "ballpen" },
      { id: "fountain", label: "万年筆", icon: "feather", mode: "pen", style: "fountain" },
      { id: "highlighter", label: "蛍光", icon: "highlighter", mode: "pen", style: "highlighter" },
      { id: "dashed", label: "点線", icon: "dashed", mode: "pen", style: "dashed" },
      { id: "eraser", label: "消しゴム", icon: "eraser", mode: "eraser", style: null },
      { id: "lasso", label: "投げ縄", icon: "lasso", mode: "lasso", style: null },
    ];

    this.toolGridButtons = [];
    const syncToolGridHighlight = () => {
      this.toolGridButtons.forEach(({ btn, spec }) => {
        const active =
          spec.mode === "pen"
            ? this.directPenTool === "pen" && this.directPenStyle === spec.style
            : this.directPenTool === spec.mode;
        btn.toggleClass("is-active", active);
      });
    };

    toolSpecs.forEach((spec) => {
      const btn = toolGrid.createEl("button", {
        cls: "pdf-sketch-dock-tool-item",
        attr: { title: spec.label },
      });
      const iconBox = btn.createSpan({ cls: "pdf-sketch-dock-tool-icon" });
      setIconWithFallback(iconBox, spec.icon, 16);
      btn.createSpan({ cls: "pdf-sketch-dock-tool-label", text: spec.label });

      btn.onclick = () => {
        this.directPenTool = spec.mode;
        if (spec.style) this.directPenStyle = spec.style;
        syncToolGridHighlight();
        refreshColorSwatches();
      };
      this.toolGridButtons.push({ btn, spec });
    });

    // 2. 太さ調整（細・中・太 ＋ スライダー）
    const sizeRowHeader = subbar.createDiv({ cls: "pdf-sketch-dock-section-row" });
    sizeRowHeader.createSpan({ cls: "pdf-sketch-dock-section-title", text: "太さ" });
    const sizeValLabel = sizeRowHeader.createSpan({
      cls: "pdf-sketch-dock-size-val",
      text: "1.0x",
    });

    const sizePresetRow = subbar.createDiv({ cls: "pdf-sketch-dock-size-presets" });
    const sizePresets = [
      { label: "細", scale: 0.65, dotPx: 4 },
      { label: "中", scale: 1.0, dotPx: 7 },
      { label: "太", scale: 1.85, dotPx: 11 },
    ];
    const sizeButtons = [];
    const sizeSlider = subbar.createEl("input", {
      type: "range",
      cls: "pdf-sketch-dock-slider",
      attr: { min: "0.4", max: "3.2", step: "0.1" },
    });
    sizeSlider.value = String(this.directThicknessScale);

    const syncSizeUI = () => {
      sizeValLabel.setText(`${this.directThicknessScale.toFixed(1)}x`);
      sizeSlider.value = String(this.directThicknessScale);
      sizeButtons.forEach(({ btn, scale }) => {
        btn.toggleClass("is-active", Math.abs(this.directThicknessScale - scale) < 0.08);
      });
    };

    sizePresets.forEach((sp) => {
      const btn = sizePresetRow.createEl("button", {
        cls: "pdf-sketch-dock-size-btn",
        attr: { title: `${sp.label} (${sp.scale}x)` },
      });
      const dot = btn.createSpan({ cls: "pdf-sketch-size-dot" });
      dot.style.width = `${sp.dotPx}px`;
      dot.style.height = `${sp.dotPx}px`;
      btn.createSpan({ text: sp.label });
      btn.onclick = () => {
        this.directThicknessScale = sp.scale;
        syncSizeUI();
      };
      sizeButtons.push({ btn, scale: sp.scale });
    });

    sizeSlider.oninput = () => {
      this.directThicknessScale = parseFloat(sizeSlider.value) || 1.0;
      syncSizeUI();
    };
    syncSizeUI();

    // 3. 色選択（7色プリセット ＋ カスタムカラー）
    subbar.createDiv({ cls: "pdf-sketch-dock-section-title", text: "色" });
    const colorGrid = subbar.createDiv({ cls: "pdf-sketch-dock-color-grid" });
    const swatchButtons = [];
    const customColorInput = document.createElement("input");
    customColorInput.type = "color";
    customColorInput.className = "pdf-sketch-color-picker-input";

    const refreshColorSwatches = () => {
      const isHL = this.directPenStyle === "highlighter";
      const palette = isHL ? PRESET_HIGHLIGHT_COLORS : PRESET_PEN_COLORS;
      const activeColor = isHL ? this.directHighlightColor : this.directBaseColor;

      swatchButtons.forEach((btn, idx) => {
        const c = palette[idx];
        btn.style.background = c.value;
        btn.title = c.label;
        btn.toggleClass("is-active", activeColor.toLowerCase() === c.value.toLowerCase());
      });
      customColorInput.value = activeColor;
    };

    for (let i = 0; i < 7; i++) {
      const btn = colorGrid.createEl("button", { cls: "pdf-sketch-color-swatch" });
      btn.onclick = () => {
        const isHL = this.directPenStyle === "highlighter";
        const palette = isHL ? PRESET_HIGHLIGHT_COLORS : PRESET_PEN_COLORS;
        const chosen = palette[i].value;
        if (isHL) {
          this.directHighlightColor = chosen;
        } else {
          this.directBaseColor = chosen;
        }
        if (this.directPenTool === "eraser") {
          this.directPenTool = "pen";
          syncToolGridHighlight();
        }
        refreshColorSwatches();
      };
      swatchButtons.push(btn);
    }

    const customSwatchWrap = colorGrid.createEl("label", {
      cls: "pdf-sketch-color-swatch pdf-sketch-color-custom",
      attr: { title: "自由な色を選ぶ" },
    });
    customSwatchWrap.appendChild(customColorInput);
    customColorInput.oninput = () => {
      if (this.directPenStyle === "highlighter") {
        this.directHighlightColor = customColorInput.value;
      } else {
        this.directBaseColor = customColorInput.value;
      }
      if (this.directPenTool === "eraser") {
        this.directPenTool = "pen";
        syncToolGridHighlight();
      }
      refreshColorSwatches();
    };

    syncToolGridHighlight();
    refreshColorSwatches();

    // 4. 操作ボタン（戻す・進む・指スクロール・全消去）
    const actionGrid = subbar.createDiv({ cls: "pdf-sketch-dock-action-grid" });

    const makeActionBtn = (icon, label, title, onClick, isActive = false) => {
      const btn = actionGrid.createEl("button", {
        cls: `pdf-sketch-dock-action-btn${isActive ? " is-active" : ""}`,
        attr: { title },
      });
      const ic = btn.createSpan({ cls: "pdf-sketch-dock-tool-icon" });
      setIconWithFallback(ic, icon, 14);
      btn.createSpan({ text: label });
      btn.onclick = onClick;
      return btn;
    };

    makeActionBtn("undo-2", "戻す", "1つ戻す", () => this.undoDirectInk());
    makeActionBtn("redo-2", "進む", "やり直す", () => this.redoDirectInk());

    const pencilOnlyBtn = makeActionBtn(
      "hand",
      "指移動",
      "ON: Pencilのみ描画（指でスクロール） / OFF: 指でも描画",
      () => {
        this.directPencilOnly = !this.directPencilOnly;
        pencilOnlyBtn.toggleClass("is-active", this.directPencilOnly);
        new Notice(
          this.directPencilOnly
            ? "Pencilのみ描画（指でスクロール可）"
            : "指・マウスでも書き込み可"
        );
        this.updateAllInkCanvasInteractivity();
      },
      this.directPencilOnly
    );
    this.pencilOnlyDockBtn = pencilOnlyBtn;

    makeActionBtn("trash-2", "全消去", "すべて消去", () => this.clearActivePdfInk());

    // メインの縦ボタン列（アイコン＋短いラベル）
    const mainBar = dock.createDiv({ cls: "pdf-sketch-dock-main" });

    const collapseBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn pdf-sketch-dock-collapse",
      attr: { title: "ツールバーを折りたたむ" },
    });
    setIconWithFallback(collapseBtn, "chevron-right", 15);
    collapseBtn.onclick = () => {
      this.dockCollapsed = !this.dockCollapsed;
      dock.toggleClass("is-collapsed", this.dockCollapsed);
      setIconWithFallback(
        collapseBtn,
        this.dockCollapsed ? "chevron-left" : "chevron-right",
        15
      );
    };

    const makeMainBtn = (icon, label, title, onClick) => {
      const btn = mainBar.createEl("button", {
        cls: "pdf-sketch-dock-btn",
        attr: { title },
      });
      const ic = btn.createSpan({ cls: "pdf-sketch-dock-main-icon" });
      setIconWithFallback(ic, icon, 18);
      btn.createSpan({ cls: "pdf-sketch-dock-main-label", text: label });
      btn.onclick = onClick;
      return btn;
    };

    this.dockCropBtn = makeMainBtn(
      "crop",
      "切抜AI",
      "範囲切り取り（四角・投げ縄）＋メモ・AI質問",
      () => this.startAreaSelection()
    );
    this.dockWriteBtn = makeMainBtn(
      "pen-tool",
      "ペン",
      "ペン直接書き込み（ON/OFF）",
      () => this.toggleDirectWriteMode()
    );
    this.dockImageBtn = makeMainBtn(
      "image-plus",
      "画像",
      "ノートに画像を追加（端末 / Vault）",
      () => this.openInsertImageFlow()
    );
    makeMainBtn(
      "file-plus-2",
      "新規",
      "新規ノート作成（GoodNotes風 / A4 PDF / テンプレート）",
      () => this.openCreateA4Modal()
    );

    this.refreshDockUI();
  }

  refreshDockUI() {
    if (!this.dockEl) return;
    const kind = this.getActiveTargetKind();
    const supported = kind === "goodnotes" || kind === "pdf" || kind === "md";

    if (!supported && this.directWriteMode) {
      this.directWriteMode = false;
    }

    this.dockCropBtn?.toggleClass("is-dimmed", !supported);
    this.dockWriteBtn?.toggleClass("is-dimmed", !supported);
    this.dockImageBtn?.toggleClass("is-dimmed", !(kind === "goodnotes" || kind === "md"));
    this.dockWriteBtn?.toggleClass("is-active", supported && this.directWriteMode);
    this.penSubBarEl?.toggleClass("is-open", supported && this.directWriteMode);
  }

  toggleDirectWriteMode(forceState = null) {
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

    new Notice(
      this.directWriteMode
        ? this.directPencilOnly
          ? "ペン書き込み ON（Pencilで描画・指でスクロール）"
          : "ペン書き込み ON"
        : "ペン書き込み OFF"
    );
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

  async onWorkspaceChanged() {
    this.refreshDockUI();
    const kind = this.getActiveTargetKind();

    if (kind === "pdf") {
      this.disconnectMdObserver();
      const pdfFile = this.getActivePdfFile();
      if (pdfFile) {
        await this.loadInkData(pdfFile);
        this.attachPageObserver();
        this.scheduleInkSync();
        window.setTimeout(() => this.scheduleInkSync(), 350);
        window.setTimeout(() => this.scheduleInkSync(), 900);
      }
      return;
    }

    this.disconnectPageObserver();
    if (kind === "md") {
      const mdFile = this.getActiveMdFile();
      if (mdFile) {
        await this.loadMdInkData(mdFile);
        this.scheduleInkSync();
        window.setTimeout(() => this.scheduleInkSync(), 250);
      }
      return;
    }

    this.disconnectMdObserver();
    if (kind === "goodnotes") {
      this.updateAllInkCanvasInteractivity();
    }
  }

  disconnectPageObserver() {
    if (this.pageObserver) {
      this.pageObserver.disconnect();
      this.pageObserver = null;
    }
    this.observedRoot = null;
  }

  attachPageObserver() {
    const root = this.getActivePdfRoot();
    if (!root) return;
    if (this.observedRoot === root && this.pageObserver) return;

    this.disconnectPageObserver();
    this.observedRoot = root;
    this.pageObserver = new MutationObserver(() => {
      this.scheduleInkSync();
    });
    this.pageObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-loaded"],
    });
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
  // PDF 直接書き込み（ペン種別・太さ・色・投げ縄・ホールド直線化）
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
    let data = { version: 1, pages: {} };
    if (existing instanceof TFile) {
      try {
        const raw = await this.app.vault.read(existing);
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.pages === "object") {
          data = parsed;
        }
      } catch (_) {}
    }
    this.inkCache.set(pdfFile.path, data);
    return data;
  }

  scheduleSaveInk(pdfFile) {
    const key = `pdf::${pdfFile.path}`;
    if (this.saveTimers.has(key)) {
      window.clearTimeout(this.saveTimers.get(key));
    }
    const timer = window.setTimeout(async () => {
      this.saveTimers.delete(key);
      await this.saveInkDataNow(pdfFile);
    }, 600);
    this.saveTimers.set(key, timer);
  }

  async saveInkDataNow(pdfFile) {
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
  }

  async syncDirectInkOverlays() {
    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) return;

    const root = this.getActivePdfRoot();
    if (!root) return;

    const inkData = await this.loadInkData(pdfFile);
    const pages = Array.from(root.querySelectorAll(".page[data-page-number]"));

    for (const pageEl of pages) {
      const pageNumber = pageEl.getAttribute("data-page-number");
      if (!pageNumber) continue;

      const cssW = pageEl.clientWidth;
      const cssH = pageEl.clientHeight;
      if (cssW < 20 || cssH < 20) continue;

      let canvas = pageEl.querySelector("canvas.pdf-direct-ink-canvas");
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.className = "pdf-direct-ink-canvas";
        pageEl.appendChild(canvas);
        this.bindDirectInkEvents(canvas);
      }

      canvas._pdfFile = pdfFile;
      canvas._pageNumber = pageNumber;

      const dpr = window.devicePixelRatio || 1;
      const needResize =
        canvas._cssW !== cssW || canvas._cssH !== cssH || canvas._dpr !== dpr;

      if (needResize) {
        canvas._cssW = cssW;
        canvas._cssH = cssH;
        canvas._dpr = dpr;
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      this.applyCanvasInteractivity(canvas);
      this.renderPageInkCanvas(canvas, inkData.pages[pageNumber] || []);
    }
  }

  applyCanvasInteractivity(canvas) {
    if (!this.directWriteMode) {
      canvas.style.pointerEvents = "none";
      canvas.style.touchAction = "auto";
      canvas.removeClass("is-writing");
    } else {
      canvas.style.pointerEvents = "auto";
      canvas.style.touchAction = this.directPencilOnly
        ? "pan-x pan-y pinch-zoom"
        : "none";
      canvas.addClass("is-writing");
    }
  }

  updateAllInkCanvasInteractivity() {
    document
      .querySelectorAll("canvas.pdf-direct-ink-canvas, canvas.md-direct-ink-canvas")
      .forEach((c) => {
        this.applyCanvasInteractivity(c);
      });
    this.getActiveGoodNotesView()?.updateAllCanvasInteractivity();
  }

  renderPageInkCanvas(canvas, strokes, activeStroke = null, lassoPts = null) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = canvas._dpr || window.devicePixelRatio || 1;
    const w = canvas._cssW || canvas.clientWidth;
    const h = canvas._cssH || canvas.clientHeight;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.y * h;

    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), false);
    }
    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        true
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (canvas._pdfSelection && canvas._pdfSelection.boundsNorm) {
      const b = canvas._pdfSelection.boundsNorm;
      drawSelectionRectAndHandle(ctx, {
        x: b.minX * w,
        y: b.minY * h,
        w: Math.max(16, (b.maxX - b.minX) * w),
        h: Math.max(16, (b.maxY - b.minY) * h),
      });
    }
  }

  bindDirectInkEvents(canvas) {
    attachStylusScrollGuard(canvas, this);

    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;
    let lassoPts = null;
    let dragMode = null;
    let dragLastPt = null;

    const getNormPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / (r.height || 1))),
        p: e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5,
      };
    };

    const getPageStrokes = () => {
      const pdfFile = canvas._pdfFile;
      const pageNumber = canvas._pageNumber;
      if (!pdfFile || !pageNumber) return null;
      let data = this.inkCache.get(pdfFile.path);
      if (!data) {
        data = { version: 1, pages: {} };
        this.inkCache.set(pdfFile.path, data);
      }
      if (!data.pages[pageNumber]) {
        data.pages[pageNumber] = [];
      }
      return { pdfFile, pageNumber, data, strokes: data.pages[pageNumber] };
    };

    const pushUndo = (pdfPath, pageNumber, strokes) => {
      this.directUndoStack.push({
        pdfPath,
        pageNumber,
        snapshot: strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })),
      });
      this.directRedoStack = [];
      if (this.directUndoStack.length > 35) {
        this.directUndoStack.shift();
      }
    };

    const clearCanvasSelection = () => {
      canvas._pdfSelection = null;
      if (canvas._selBarEl) {
        canvas._selBarEl.remove();
        canvas._selBarEl = null;
      }
    };

    const showCanvasSelection = (info, indices) => {
      clearCanvasSelection();
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      indices.forEach((idx) => {
        const s = info.strokes[idx];
        if (!s) return;
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      });
      if (!isFinite(minX)) return;
      const boundsNorm = {
        minX: Math.max(0, minX - 0.015),
        minY: Math.max(0, minY - 0.012),
        maxX: Math.min(1, maxX + 0.015),
        maxY: Math.min(1, maxY + 0.012),
      };
      canvas._pdfSelection = { indices, boundsNorm };

      const pageEl = canvas.parentElement;
      if (pageEl) {
        const bar = pageEl.createDiv({ cls: "gnote-selection-bar" });
        canvas._selBarEl = bar;
        bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        const w = canvas._cssW || canvas.clientWidth || 400;
        const h = canvas._cssH || canvas.clientHeight || 500;
        bar.style.left = `${Math.round(Math.max(6, boundsNorm.minX * w))}px`;
        bar.style.top = `${Math.round(Math.max(6, boundsNorm.minY * h - 38))}px`;

        bar.createEl("button", { text: "色変更" }).onclick = () => {
          pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
          indices.forEach((idx) => {
            if (info.strokes[idx]) info.strokes[idx].color = this.directBaseColor;
          });
          this.renderPageInkCanvas(canvas, info.strokes);
          this.scheduleSaveInk(info.pdfFile);
        };
        bar.createEl("button", { text: "削除" }).onclick = () => {
          pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
          info.data.pages[info.pageNumber] = info.strokes.filter(
            (_, idx) => !indices.has(idx)
          );
          clearCanvasSelection();
          this.renderPageInkCanvas(canvas, info.data.pages[info.pageNumber]);
          this.scheduleSaveInk(info.pdfFile);
        };
        bar.createEl("button", { text: "✕" }).onclick = () => {
          clearCanvasSelection();
          this.renderPageInkCanvas(canvas, info.strokes);
        };
      }
      this.renderPageInkCanvas(canvas, info.strokes);
    };

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const info = getPageStrokes();
        if (!info) return;
        const w = canvas._cssW || canvas.clientWidth || 1;
        const h = canvas._cssH || canvas.clientHeight || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, h);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        this.renderPageInkCanvas(canvas, info.strokes, activeStroke);
      },
    });

    const eraseNear = (info, normPt) => {
      const w = canvas._cssW || canvas.clientWidth || 1;
      const h = canvas._cssH || canvas.clientHeight || 1;
      const radius = 14 * (this.directThicknessScale || 1);
      const before = info.strokes.length;
      info.data.pages[info.pageNumber] = info.strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, normPt.x, normPt.y, radius, w, h)
      );
      if (info.data.pages[info.pageNumber].length !== before) {
        erasedSomething = true;
        this.renderPageInkCanvas(canvas, info.data.pages[info.pageNumber]);
      }
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.directWriteMode) return;
      if (this.directPencilOnly && e.pointerType !== "pen") return;

      e.preventDefault();
      e.stopPropagation();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const info = getPageStrokes();
      if (!info) return;

      activePointerId = e.pointerId;
      const pt = getNormPos(e);

      if (canvas._pdfSelection?.boundsNorm) {
        const b = canvas._pdfSelection.boundsNorm;
        if (pt.x >= b.minX && pt.x <= b.maxX && pt.y >= b.minY && pt.y <= b.maxY) {
          dragMode = "move";
          dragLastPt = pt;
          pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
          return;
        }
      }

      clearCanvasSelection();

      if (this.directPenTool === "lasso") {
        lassoPts = [pt];
        this.renderPageInkCanvas(canvas, info.strokes, null, lassoPts);
        return;
      }

      if (this.directPenTool === "eraser") {
        pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      const cfg = this.getActivePenConfig();
      pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      straightener.start(e.clientX, e.clientY, pt);
      this.renderPageInkCanvas(canvas, info.strokes, activeStroke);
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.directWriteMode || activePointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();

      const info = getPageStrokes();
      if (!info) return;
      const pt = getNormPos(e);

      if (dragMode === "move" && canvas._pdfSelection && dragLastPt) {
        const dx = pt.x - dragLastPt.x;
        const dy = pt.y - dragLastPt.y;
        dragLastPt = pt;
        canvas._pdfSelection.indices.forEach((idx) => {
          const s = info.strokes[idx];
          if (!s) return;
          for (const p of s.points) {
            p.x += dx;
            p.y += dy;
          }
        });
        canvas._pdfSelection.boundsNorm.minX += dx;
        canvas._pdfSelection.boundsNorm.maxX += dx;
        canvas._pdfSelection.boundsNorm.minY += dy;
        canvas._pdfSelection.boundsNorm.maxY += dy;
        if (canvas._selBarEl) {
          const w = canvas._cssW || canvas.clientWidth || 400;
          const h = canvas._cssH || canvas.clientHeight || 500;
          canvas._selBarEl.style.left = `${Math.round(
            Math.max(6, canvas._pdfSelection.boundsNorm.minX * w)
          )}px`;
          canvas._selBarEl.style.top = `${Math.round(
            Math.max(6, canvas._pdfSelection.boundsNorm.minY * h - 38)
          )}px`;
        }
        this.renderPageInkCanvas(canvas, info.strokes);
        return;
      }

      if (lassoPts) {
        const w = canvas._cssW || canvas.clientWidth || 1;
        const h = canvas._cssH || canvas.clientHeight || 1;
        const prev = lassoPts[lassoPts.length - 1];
        if (!prev || Math.hypot((pt.x - prev.x) * w, (pt.y - prev.y) * h) >= 4) {
          lassoPts.push(pt);
          this.renderPageInkCanvas(canvas, info.strokes, null, lassoPts);
        }
        return;
      }

      if (this.directPenTool === "eraser") {
        eraseNear(info, pt);
        return;
      }

      if (activeStroke) {
        const res = straightener.move(e.clientX, e.clientY, pt);
        if (res.straightened && res.startPt) {
          const w = canvas._cssW || canvas.clientWidth || 1;
          const h = canvas._cssH || canvas.clientHeight || 1;
          const snappedEnd = snapStraightEndpoint(res.startPt, pt, w, h);
          activeStroke.points = [{ ...res.startPt }, snappedEnd];
          activeStroke._straightened = true;
          this.renderPageInkCanvas(canvas, info.strokes, activeStroke);
          return;
        }

        const pts = activeStroke.points;
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.0018) {
          pts.push(pt);
          this.renderPageInkCanvas(canvas, info.strokes, activeStroke);
        }
      }
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      straightener.end();

      const info = getPageStrokes();
      if (!info) {
        activeStroke = null;
        lassoPts = null;
        dragMode = null;
        return;
      }

      if (dragMode) {
        dragMode = null;
        dragLastPt = null;
        this.scheduleSaveInk(info.pdfFile);
        return;
      }

      if (lassoPts) {
        const poly = lassoPts;
        lassoPts = null;
        const indices = new Set();
        info.strokes.forEach((s, idx) => {
          if (strokeInPolygon(s.points, poly, 1, 1)) indices.add(idx);
        });
        if (indices.size > 0) {
          showCanvasSelection(info, indices);
        } else {
          this.renderPageInkCanvas(canvas, info.strokes);
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        info.strokes.push(activeStroke);
        activeStroke = null;
        this.renderPageInkCanvas(canvas, info.strokes);
        this.scheduleSaveInk(info.pdfFile);
      } else if (this.directPenTool === "eraser") {
        if (erasedSomething) {
          this.scheduleSaveInk(info.pdfFile);
        } else if (this.directUndoStack.length > 0) {
          this.directUndoStack.pop();
        }
      }
    };

    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
  }

  // =========================================================================
  // 通常の Markdown ノート (.md) 直接書き込みレイヤー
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
    let data = { version: 1, type: "md", strokes: [] };
    if (existing instanceof TFile) {
      try {
        const raw = await this.app.vault.read(existing);
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.strokes)) {
          data = parsed;
        }
      } catch (_) {}
    }
    this.mdInkCache.set(mdFile.path, data);
    return data;
  }

  scheduleSaveMdInk(mdFile) {
    const key = `md::${mdFile.path}`;
    if (this.saveTimers.has(key)) {
      window.clearTimeout(this.saveTimers.get(key));
    }
    const timer = window.setTimeout(async () => {
      this.saveTimers.delete(key);
      await this.saveMdInkDataNow(mdFile);
    }, 600);
    this.saveTimers.set(key, timer);
  }

  async saveMdInkDataNow(mdFile) {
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

    const inkData = await this.loadMdInkData(mdFile);
    let canvas = host.querySelector("canvas.md-direct-ink-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "md-direct-ink-canvas";
      host.appendChild(canvas);
      this.bindMdInkEvents(canvas);
    }

    canvas._mdFile = mdFile;

    const cssW = Math.max(200, host.clientWidth);
    const cssH = Math.max(host.scrollHeight, host.clientHeight, 480);
    const rawDpr = window.devicePixelRatio || 1;
    const maxPixels = 12000000;
    const dpr = Math.min(rawDpr, Math.sqrt(maxPixels / Math.max(1, cssW * cssH)));

    if (canvas._cssW !== cssW || canvas._cssH !== cssH || canvas._dpr !== dpr) {
      canvas._cssW = cssW;
      canvas._cssH = cssH;
      canvas._dpr = dpr;
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
    }

    this.applyCanvasInteractivity(canvas);
    this.renderMdInkCanvas(canvas, inkData.strokes || []);
  }

  renderMdInkCanvas(canvas, strokes, activeStroke = null, lassoPts = null) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = canvas._dpr || 1;
    const w = canvas._cssW || canvas.clientWidth || 1;
    const h = canvas._cssH || canvas.clientHeight || 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mapX = (p) => p.x * w;
    const mapY = (p) => p.yPx;

    for (const s of strokes) {
      drawStrokePathCommon(ctx, s, mapX, mapY, Math.max(1, (s.widthNorm || 0.0032) * w), false);
    }
    if (activeStroke) {
      drawStrokePathCommon(
        ctx,
        activeStroke,
        mapX,
        mapY,
        Math.max(1, (activeStroke.widthNorm || 0.0032) * w),
        true
      );
    }
    if (lassoPts && lassoPts.length > 1) {
      drawLassoOverlay(ctx, lassoPts, mapX, mapY);
    }
    if (canvas._mdSelection?.boundsPx) {
      const b = canvas._mdSelection.boundsPx;
      drawSelectionRectAndHandle(ctx, {
        x: b.minX,
        y: b.minY,
        w: Math.max(16, b.maxX - b.minX),
        h: Math.max(16, b.maxY - b.minY),
      });
    }
  }

  bindMdInkEvents(canvas) {
    attachStylusScrollGuard(canvas, this);

    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;
    let lassoPts = null;
    let dragMode = null;
    let dragLastPt = null;

    const getPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        yPx: Math.max(0, e.clientY - r.top),
        p: e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5,
      };
    };

    const getMdInfo = () => {
      const mdFile = canvas._mdFile;
      if (!mdFile) return null;
      let data = this.mdInkCache.get(mdFile.path);
      if (!data) {
        data = { version: 1, type: "md", strokes: [] };
        this.mdInkCache.set(mdFile.path, data);
      }
      return { mdFile, data, strokes: data.strokes };
    };

    const pushUndo = (mdPath, strokes) => {
      this.mdUndoStack.push({
        mdPath,
        snapshot: strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })),
      });
      this.mdRedoStack = [];
      if (this.mdUndoStack.length > 35) {
        this.mdUndoStack.shift();
      }
    };

    const clearMdSelection = () => {
      canvas._mdSelection = null;
      if (canvas._selBarEl) {
        canvas._selBarEl.remove();
        canvas._selBarEl = null;
      }
    };

    const showMdSelection = (info, indices) => {
      clearMdSelection();
      const w = canvas._cssW || canvas.clientWidth || 1;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      indices.forEach((idx) => {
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
      if (!isFinite(minX)) return;
      const boundsPx = {
        minX: Math.max(0, minX - 10),
        minY: Math.max(0, minY - 10),
        maxX: Math.min(w, maxX + 10),
        maxY: maxY + 10,
      };
      canvas._mdSelection = { indices, boundsPx };

      const hostEl = canvas.parentElement;
      if (hostEl) {
        const bar = hostEl.createDiv({ cls: "gnote-selection-bar" });
        canvas._selBarEl = bar;
        bar.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        bar.style.left = `${Math.round(Math.max(6, boundsPx.minX))}px`;
        bar.style.top = `${Math.round(Math.max(6, boundsPx.minY - 38))}px`;

        bar.createEl("button", { text: "色変更" }).onclick = () => {
          pushUndo(info.mdFile.path, info.strokes);
          indices.forEach((idx) => {
            if (info.strokes[idx]) info.strokes[idx].color = this.directBaseColor;
          });
          this.renderMdInkCanvas(canvas, info.strokes);
          this.scheduleSaveMdInk(info.mdFile);
        };
        bar.createEl("button", { text: "削除" }).onclick = () => {
          pushUndo(info.mdFile.path, info.strokes);
          info.data.strokes = info.strokes.filter((_, idx) => !indices.has(idx));
          clearMdSelection();
          this.renderMdInkCanvas(canvas, info.data.strokes);
          this.scheduleSaveMdInk(info.mdFile);
        };
        bar.createEl("button", { text: "✕" }).onclick = () => {
          clearMdSelection();
          this.renderMdInkCanvas(canvas, info.strokes);
        };
      }
      this.renderMdInkCanvas(canvas, info.strokes);
    };

    const straightener = createHoldStraightener({
      onStraighten: (startPt, currentPt) => {
        if (!activeStroke) return;
        const info = getMdInfo();
        if (!info) return;
        const w = canvas._cssW || canvas.clientWidth || 1;
        const snappedEnd = snapStraightEndpoint(startPt, currentPt, w, 1);
        activeStroke.points = [{ ...startPt }, snappedEnd];
        activeStroke._straightened = true;
        this.renderMdInkCanvas(canvas, info.strokes, activeStroke);
      },
    });

    const eraseNear = (info, pt) => {
      const w = canvas._cssW || canvas.clientWidth || 1;
      const radius = 14 * (this.directThicknessScale || 1);
      const before = info.strokes.length;
      info.data.strokes = info.strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, pt.x, pt.yPx, radius, w, 1)
      );
      if (info.data.strokes.length !== before) {
        erasedSomething = true;
        this.renderMdInkCanvas(canvas, info.data.strokes);
      }
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.directWriteMode) return;
      if (this.directPencilOnly && e.pointerType !== "pen") return;

      e.preventDefault();
      e.stopPropagation();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const info = getMdInfo();
      if (!info) return;

      activePointerId = e.pointerId;
      const pt = getPos(e);
      const w = canvas._cssW || canvas.clientWidth || 1;

      if (canvas._mdSelection?.boundsPx) {
        const b = canvas._mdSelection.boundsPx;
        const px = pt.x * w;
        if (px >= b.minX && px <= b.maxX && pt.yPx >= b.minY && pt.yPx <= b.maxY) {
          dragMode = "move";
          dragLastPt = pt;
          pushUndo(info.mdFile.path, info.strokes);
          return;
        }
      }

      clearMdSelection();

      if (this.directPenTool === "lasso") {
        lassoPts = [pt];
        this.renderMdInkCanvas(canvas, info.strokes, null, lassoPts);
        return;
      }

      if (this.directPenTool === "eraser") {
        pushUndo(info.mdFile.path, info.strokes);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      const cfg = this.getActivePenConfig();
      pushUndo(info.mdFile.path, info.strokes);
      activeStroke = {
        tool: cfg.tool,
        penStyle: cfg.penStyle,
        color: cfg.color,
        opacity: cfg.opacity,
        widthNorm: cfg.widthNorm,
        points: [pt],
      };
      straightener.start(e.clientX, e.clientY, pt);
      this.renderMdInkCanvas(canvas, info.strokes, activeStroke);
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.directWriteMode || activePointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();

      const info = getMdInfo();
      if (!info) return;
      const pt = getPos(e);
      const w = canvas._cssW || canvas.clientWidth || 1;

      if (dragMode === "move" && canvas._mdSelection && dragLastPt) {
        const dxNorm = pt.x - dragLastPt.x;
        const dyPx = pt.yPx - dragLastPt.yPx;
        dragLastPt = pt;
        canvas._mdSelection.indices.forEach((idx) => {
          const s = info.strokes[idx];
          if (!s) return;
          for (const p of s.points) {
            p.x += dxNorm;
            p.yPx += dyPx;
          }
        });
        canvas._mdSelection.boundsPx.minX += dxNorm * w;
        canvas._mdSelection.boundsPx.maxX += dxNorm * w;
        canvas._mdSelection.boundsPx.minY += dyPx;
        canvas._mdSelection.boundsPx.maxY += dyPx;
        if (canvas._selBarEl) {
          canvas._selBarEl.style.left = `${Math.round(
            Math.max(6, canvas._mdSelection.boundsPx.minX)
          )}px`;
          canvas._selBarEl.style.top = `${Math.round(
            Math.max(6, canvas._mdSelection.boundsPx.minY - 38)
          )}px`;
        }
        this.renderMdInkCanvas(canvas, info.strokes);
        return;
      }

      if (lassoPts) {
        const prev = lassoPts[lassoPts.length - 1];
        if (!prev || Math.hypot((pt.x - prev.x) * w, pt.yPx - prev.yPx) >= 4) {
          lassoPts.push(pt);
          this.renderMdInkCanvas(canvas, info.strokes, null, lassoPts);
        }
        return;
      }

      if (this.directPenTool === "eraser") {
        eraseNear(info, pt);
        return;
      }

      if (activeStroke) {
        const res = straightener.move(e.clientX, e.clientY, pt);
        if (res.straightened && res.startPt) {
          const snappedEnd = snapStraightEndpoint(res.startPt, pt, w, 1);
          activeStroke.points = [{ ...res.startPt }, snappedEnd];
          activeStroke._straightened = true;
          this.renderMdInkCanvas(canvas, info.strokes, activeStroke);
          return;
        }

        const pts = activeStroke.points;
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot((pt.x - prev.x) * w, pt.yPx - prev.yPx) >= 2.2) {
          pts.push(pt);
          this.renderMdInkCanvas(canvas, info.strokes, activeStroke);
        }
      }
    });

    const finishStroke = (e) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      straightener.end();

      const info = getMdInfo();
      if (!info) {
        activeStroke = null;
        lassoPts = null;
        dragMode = null;
        return;
      }

      if (dragMode) {
        dragMode = null;
        dragLastPt = null;
        this.scheduleSaveMdInk(info.mdFile);
        return;
      }

      if (lassoPts) {
        const w = canvas._cssW || canvas.clientWidth || 1;
        const polyPx = lassoPts.map((p) => ({ x: p.x * w, y: p.yPx }));
        lassoPts = null;
        const indices = new Set();
        info.strokes.forEach((s, idx) => {
          if (strokeInPolygon(s.points, polyPx, w, 1)) indices.add(idx);
        });
        if (indices.size > 0) {
          showMdSelection(info, indices);
        } else {
          this.renderMdInkCanvas(canvas, info.strokes);
        }
        return;
      }

      if (activeStroke) {
        delete activeStroke._straightened;
        info.strokes.push(activeStroke);
        activeStroke = null;
        this.renderMdInkCanvas(canvas, info.strokes);
        this.scheduleSaveMdInk(info.mdFile);
      } else if (this.directPenTool === "eraser") {
        if (erasedSomething) {
          this.scheduleSaveMdInk(info.mdFile);
        } else if (this.mdUndoStack.length > 0) {
          this.mdUndoStack.pop();
        }
      }
    };

    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
  }

  undoMdInk() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;

    for (let i = this.mdUndoStack.length - 1; i >= 0; i--) {
      if (this.mdUndoStack[i].mdPath === mdFile.path) {
        const entry = this.mdUndoStack.splice(i, 1)[0];
        const data = this.mdInkCache.get(mdFile.path);
        if (data) {
          this.mdRedoStack.push({
            mdPath: mdFile.path,
            snapshot: data.strokes.map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
          });
          data.strokes = entry.snapshot;
          this.scheduleSaveMdInk(mdFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる書き込みがありません。");
  }

  redoMdInk() {
    const mdFile = this.getActiveMdFile();
    if (!mdFile) return;
    for (let i = this.mdRedoStack.length - 1; i >= 0; i--) {
      if (this.mdRedoStack[i].mdPath === mdFile.path) {
        const entry = this.mdRedoStack.splice(i, 1)[0];
        const data = this.mdInkCache.get(mdFile.path);
        if (data) {
          this.mdUndoStack.push({
            mdPath: mdFile.path,
            snapshot: data.strokes.map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
          });
          data.strokes = entry.snapshot;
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
    if (!data || !data.strokes.length) {
      new Notice("消去する書き込みがありません。");
      return;
    }
    if (!window.confirm(`「${mdFile.basename}」のノート手書きをすべて消去しますか？`)) {
      return;
    }
    data.strokes = [];
    this.scheduleSaveMdInk(mdFile);
    this.scheduleInkSync();
    new Notice("ノートの手書きを全消去しました。");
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
        const entry = this.directUndoStack.splice(i, 1)[0];
        const data = this.inkCache.get(pdfFile.path);
        if (data) {
          this.directRedoStack.push({
            pdfPath: pdfFile.path,
            pageNumber: entry.pageNumber,
            snapshot: (data.pages[entry.pageNumber] || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
          });
          data.pages[entry.pageNumber] = entry.snapshot;
          this.scheduleSaveInk(pdfFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる書き込みがありません。");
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
        const entry = this.directRedoStack.splice(i, 1)[0];
        const data = this.inkCache.get(pdfFile.path);
        if (data) {
          this.directUndoStack.push({
            pdfPath: pdfFile.path,
            pageNumber: entry.pageNumber,
            snapshot: (data.pages[entry.pageNumber] || []).map((s) => ({
              ...s,
              points: s.points.map((p) => ({ ...p })),
            })),
          });
          data.pages[entry.pageNumber] = entry.snapshot;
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

    const total = Object.values(data.pages).reduce((sum, arr) => sum + arr.length, 0);
    if (total === 0) {
      new Notice("消去する書き込みがありません。");
      return;
    }

    if (!window.confirm(`「${pdfFile.basename}」の直接書き込みをすべて消去しますか？`)) {
      return;
    }
    data.pages = {};
    this.scheduleSaveInk(pdfFile);
    this.scheduleInkSync();
    new Notice("直接書き込みを全消去しました。");
  }

  // =========================================================================
  // 新規ノート作成（GoodNotes風 .handnote / 固定 A4 PDF / テンプレート）
  // =========================================================================
  openCreateA4Modal() {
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
    if (cleanFolder) {
      await this.ensureFolder(cleanFolder);
    }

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
    if (cleanFolder) {
      await this.ensureFolder(cleanFolder);
    }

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

    let cropMode = "rect"; // "rect" | "lasso"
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
    if (!baseCanvas) return null;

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
      if (!layer) continue;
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
      const mdCanvas = document.querySelector(
        ".workspace-leaf.mod-active canvas.md-direct-ink-canvas"
      );
      if (mdCanvas) {
        const dataUrl = this.cropCanvasLayers([mdCanvas], selRect, true, lassoPolygon);
        if (dataUrl) {
          return { dataUrl, pageNumber: "1", rect: selRect };
        }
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
        !c.classList.contains("pdf-direct-ink-canvas") &&
        !c.classList.contains("md-direct-ink-canvas") &&
        !c.classList.contains("gnote-bg-canvas") &&
        !c.classList.contains("gnote-img-canvas") &&
        !c.classList.contains("gnote-ink-canvas")
    );

    for (const canvas of canvases) {
      const pageEl = canvas.closest(".page");
      const inkCanvas = pageEl?.querySelector("canvas.pdf-direct-ink-canvas") || null;
      const dataUrl = this.cropCanvasLayers(
        [canvas, inkCanvas],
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
        const top = Math.min(crop.rect.bottom + 10, window.innerHeight - 560);
        popup.style.left = `${left}px`;
        popup.style.top = `${Math.max(12, top)}px`;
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
    fingerPanLabel.appendText(" 指で移動 / Pencilで描画");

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
    const drawCanvas = boardWrap.createEl("canvas", { cls: "pdf-sketch-canvas" });
    const zoomBadge = boardWrap.createDiv({ cls: "pdf-sketch-zoom-badge", text: "100%" });

    let strokes = [];
    let historyStack = [];
    let camera = { x: 0, y: 0, scale: 1 };
    let currentStroke = null;
    const activePointers = new Map();
    let panPointerId = null;
    let lastPanScreen = null;
    let pinchStart = null;
    let eraserChanged = false;

    const ctx = drawCanvas.getContext("2d");

    const resizeBoard = () => {
      const rect = boardWrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      drawCanvas.width = Math.round(rect.width * dpr);
      drawCanvas.height = Math.round(rect.height * dpr);
      drawCanvas.style.width = `${rect.width}px`;
      drawCanvas.style.height = `${rect.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderBoard();
    };

    const screenToWorld = (sx, sy) => ({
      x: (sx - camera.x) / camera.scale,
      y: (sy - camera.y) / camera.scale,
    });

    const drawStrokePath = (targetCtx, stroke, showEndpointHandle = false) => {
      drawStrokePathCommon(
        targetCtx,
        stroke,
        (p) => p.x,
        (p) => p.y,
        stroke.width,
        showEndpointHandle
      );
    };

    const renderBoard = () => {
      const w = parseFloat(drawCanvas.style.width) || 400;
      const h = parseFloat(drawCanvas.style.height) || 260;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);

      const gridStep = 28 * camera.scale;
      if (gridStep >= 10) {
        const offsetX = ((camera.x % gridStep) + gridStep) % gridStep;
        const offsetY = ((camera.y % gridStep) + gridStep) % gridStep;
        ctx.fillStyle = "#dce2ea";
        for (let x = offsetX; x < w; x += gridStep) {
          for (let y = offsetY; y < h; y += gridStep) {
            ctx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
          }
        }
      }

      ctx.save();
      ctx.translate(camera.x, camera.y);
      ctx.scale(camera.scale, camera.scale);
      for (const s of strokes) {
        drawStrokePath(ctx, s, false);
      }
      if (currentStroke) {
        drawStrokePath(ctx, currentStroke, true);
      }
      ctx.restore();

      zoomBadge.setText(`${Math.round(camera.scale * 100)}%`);
    };

    const pushHistory = () => {
      historyStack.push(strokes.map((s) => ({ ...s, points: [...s.points] })));
      if (historyStack.length > 40) historyStack.shift();
    };

    const eraseAtWorld = (wx, wy) => {
      const radius = 16 / camera.scale;
      const beforeLen = strokes.length;
      strokes = strokes.filter(
        (stroke) => !hitTestStrokeSegments(stroke.points, wx, wy, radius, 1, 1)
      );
      if (strokes.length !== beforeLen) {
        eraserChanged = true;
        renderBoard();
      }
    };

    const getLocalPos = (e) => {
      const r = drawCanvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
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
        renderBoard();
      },
    });

    drawCanvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      try {
        drawCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const pos = getLocalPos(e);
      activePointers.set(e.pointerId, pos);

      if (activePointers.size === 2 && e.pointerType !== "pen") {
        straightener.end();
        currentStroke = null;
        panPointerId = null;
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
        toolMode === "pan" || (fingerPanCheck.checked && e.pointerType === "touch");

      if (isPanGesture) {
        panPointerId = e.pointerId;
        lastPanScreen = pos;
        return;
      }

      const world = screenToWorld(pos.x, pos.y);
      if (toolMode === "eraser") {
        pushHistory();
        eraserChanged = false;
        eraseAtWorld(world.x, world.y);
        return;
      }

      pushHistory();
      currentStroke = {
        color: currentColor,
        width: currentWidth,
        points: [world],
      };
      straightener.start(e.clientX, e.clientY, world);
      renderBoard();
    });

    drawCanvas.addEventListener("pointermove", (e) => {
      if (!activePointers.has(e.pointerId)) return;
      e.preventDefault();

      const pos = getLocalPos(e);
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
        renderBoard();
        return;
      }

      if (panPointerId === e.pointerId && lastPanScreen) {
        camera.x += pos.x - lastPanScreen.x;
        camera.y += pos.y - lastPanScreen.y;
        lastPanScreen = pos;
        renderBoard();
        return;
      }

      const world = screenToWorld(pos.x, pos.y);
      if (toolMode === "eraser") {
        eraseAtWorld(world.x, world.y);
        return;
      }

      if (currentStroke) {
        const res = straightener.move(e.clientX, e.clientY, world);
        if (res.straightened && res.startPt) {
          const snappedEnd = snapStraightEndpoint(
            res.startPt,
            world,
            camera.scale,
            camera.scale
          );
          currentStroke.points = [{ ...res.startPt }, snappedEnd];
          currentStroke._straightened = true;
          renderBoard();
          return;
        }

        const pts = currentStroke.points;
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(world.x - prev.x, world.y - prev.y) >= 1.2) {
          pts.push(world);
          renderBoard();
        }
      }
    });

    const endPointer = (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) {
        pinchStart = null;
      }
      if (panPointerId === e.pointerId) {
        panPointerId = null;
        lastPanScreen = null;
      }
      straightener.end();
      if (currentStroke) {
        delete currentStroke._straightened;
        strokes.push(currentStroke);
        currentStroke = null;
        renderBoard();
      }
      if (toolMode === "eraser" && !eraserChanged && historyStack.length > 0) {
        historyStack.pop();
      }
    };

    drawCanvas.addEventListener("pointerup", endPointer);
    drawCanvas.addEventListener("pointercancel", endPointer);

    drawCanvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const pos = getLocalPos(e);
        const zoomFactor = e.deltaY < 0 ? 1.12 : 0.89;
        const nextScale = Math.min(4, Math.max(0.25, camera.scale * zoomFactor));
        const wx = (pos.x - camera.x) / camera.scale;
        const wy = (pos.y - camera.y) / camera.scale;
        camera.scale = nextScale;
        camera.x = pos.x - wx * nextScale;
        camera.y = pos.y - wy * nextScale;
        renderBoard();
      },
      { passive: false }
    );

    undoBtn.onclick = () => {
      if (historyStack.length === 0) return;
      strokes = historyStack.pop();
      renderBoard();
    };

    clearBtn.onclick = () => {
      if (strokes.length === 0) return;
      pushHistory();
      strokes = [];
      renderBoard();
    };

    resetViewBtn.onclick = () => {
      if (strokes.length === 0) {
        camera = { x: 0, y: 0, scale: 1 };
        renderBoard();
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
      const w = parseFloat(drawCanvas.style.width) || 400;
      const h = parseFloat(drawCanvas.style.height) || 260;
      const bw = Math.max(60, maxX - minX + 48);
      const bh = Math.max(60, maxY - minY + 48);
      const fitScale = Math.min(1.5, Math.max(0.3, Math.min(w / bw, h / bh)));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      camera.scale = fitScale;
      camera.x = w / 2 - cx * fitScale;
      camera.y = h / 2 - cy * fitScale;
      renderBoard();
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
      requestAnimationFrame(resizeBoard);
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

    // 保存先フォルダ（既存フォルダプルダウン ＋ 新規作成）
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
        setStatus("切り抜き画像をコピーしました。手書きノートの「📋 貼付」で配置できます。");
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

    requestAnimationFrame(resizeBoard);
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
    if (changed) {
      await this.saveSettings();
    }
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
        body: JSON.stringify({
          file: { display_name: pdfFile.name },
        }),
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
          file_data: {
            mime_type: "application/pdf",
            file_uri: pdfAttachment.uri,
          },
        });
      } else if (pdfAttachment.type === "inline_data") {
        parts.push({
          inline_data: {
            mime_type: "application/pdf",
            data: pdfAttachment.base64,
          },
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
      body: JSON.stringify({
        contents: [{ parts }],
      }),
    });

    if (res.status >= 400) {
      let detail = res.text || "";
      try {
        const errObj = JSON.parse(detail);
        if (errObj?.error?.message) {
          detail = errObj.error.message;
        }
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

    const fallbackText = rawParts
      .map((p) => p.text || "")
      .join("")
      .trim();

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

    return notePath;
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    if (!this.settings.uploadedPdfCache || typeof this.settings.uploadedPdfCache !== "object") {
      this.settings.uploadedPdfCache = {};
    }
    if (!Array.isArray(this.settings.customTemplatePaths)) {
      this.settings.customTemplatePaths = [];
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
};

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
// Vault 内画像選択モーダル＆画像追加モーダル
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
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "ノートに画像を追加" });

    new Setting(contentEl)
      .setName("端末の写真・ファイルから追加")
      .setDesc("iPadの「写真」「ファイル」などから画像を取り込んで配置します")
      .addButton((btn) =>
        btn
          .setButtonText("端末から選ぶ")
          .setCta()
          .onClick(() => {
            this.plugin.importImageAssetFromDevice(async (file) => {
              await this.plugin.insertImageIntoActiveTarget(file);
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
            await this.plugin.insertImageIntoActiveTarget(file);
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
        .setDesc("「✂️ 切抜AI」でコピーした画像を貼り付けます")
        .addButton((btn) =>
          btn.setButtonText("コピーした画像を貼り付け").onClick(async () => {
            const f = this.app.vault.getAbstractFileByPath(
              this.plugin.lassoClipboard.imagePath
            );
            if (f instanceof TFile) {
              await this.plugin.insertImageIntoActiveTarget(f);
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
            paperType = valOrDefault(v);
            templatePath = "";
          }
          updateVisibility();
        });
      });

    const valOrDefault = (v) => v || "grid";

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
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Gemini API Key")
      .setDesc("Google AI Studio で取得した API キー")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("AIzaSy...")
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.apiKey = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Model ID")
      .setDesc("安定: gemini-3.5-flash-lite / 高精度: gemini-3.8-flash, gemini-4-hydrogen")
      .addText((text) =>
        text.setValue(this.plugin.settings.model).onChange(async (value) => {
          this.plugin.settings.model = value.trim();
          await this.plugin.saveSettings();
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
            await this.plugin.saveSettings();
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

    new Setting(containerEl)
      .setName("PDFアップロードキャッシュをクリア")
      .setDesc("PDFの読み込みがおかしい場合に再アップロードを強制します")
      .addButton((btn) =>
        btn.setButtonText("キャッシュをクリア").onClick(async () => {
          this.plugin.settings.uploadedPdfCache = {};
          await this.plugin.saveSettings();
          new Notice("PDFキャッシュをクリアしました。");
        })
      );

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "メモ・直接書き込みデータ保存先フォルダ",
      desc: "PDF/ノートのMarkdownメモ、画像(assets/)、直接書き込み(ink/)の保存先",
      initialValue: this.plugin.settings.noteFolder || "PDF Notes",
      extraDefaults: ["PDF Notes", "A4 Notes"],
      onChange: async (value) => {
        this.plugin.settings.noteFolder = value;
        await this.plugin.saveSettings();
      },
    });

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "新規ノートの保存先フォルダ",
      desc: "右側ドックの「新規」から作成した手書きノート / A4 PDFの保存先",
      initialValue: this.plugin.settings.a4NoteFolder || "A4 Notes",
      extraDefaults: ["A4 Notes", "PDF Notes"],
      onChange: async (value) => {
        this.plugin.settings.a4NoteFolder = value;
        await this.plugin.saveSettings();
      },
    });

    createFolderPickerSetting(this.app, this.plugin, containerEl, {
      name: "自作テンプレートフォルダ",
      desc: "PDFや画像テンプレートの保存・読み込み先フォルダ",
      initialValue: this.plugin.settings.templateFolder || "PDF Templates",
      extraDefaults: ["PDF Templates"],
      onChange: async (value) => {
        this.plugin.settings.templateFolder = value;
        await this.plugin.saveSettings();
      },
    });
  }
}
