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
  TextFileView,
  loadPdfJs,
  requestUrl,
} = require("obsidian");

const VIEW_TYPE_GOODNOTES = "pdf-sketch-goodnotes-view";
const HANDNOTE_EXT = "handnote";
const TEMPLATE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "webp", "svg"];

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

// ===========================================================================
// 共通ジオメトリ・消しゴム・ホールド直線化ヘルパー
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

/**
 * 2点間線分も含めて等方CSSピクセル空間でストロークの当たり判定を行う
 */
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

/**
 * 始点〜終点がほぼ水平・垂直（±snapDeg度以内）ならピタッとスナップさせる
 */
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

/**
 * GoodNotes風: 線を描いて約0.42秒ホールドすると綺麗な直線へ整形し、
 * ホールドしたまま指/ペン先を動かせば終点と角度をリアルタイム微調整できる
 */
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
    isStraightened() {
      return straightened;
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
 * ストローク共通描画ヘルパー
 */
function drawStrokePathCommon(ctx, stroke, mapX, mapY, lineWidthPx, showEndpointHandle = false) {
  const pts = stroke.points;
  if (!pts || !pts.length) return;

  ctx.save();
  ctx.strokeStyle = stroke.color || "#111111";
  ctx.fillStyle = stroke.color || "#111111";
  ctx.lineWidth = lineWidthPx;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(mapX(pts[0]), mapY(pts[0]), lineWidthPx / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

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

/**
 * iPadOS で Apple Pencil 描画時のみスクロールを抑止し、指スクロールを通す共通ハンドラを付与
 */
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
    this.zoomScale = 1;
    this.pageEls = [];
    this.lastAppendAt = 0;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;
    this.resizeObserver = null;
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
        pages: [{ id: "p1", paperType: "grid", templatePath: "", landscape: false, templatePage: 1, strokes: [] }],
      },
      null,
      2
    );
  }

  setViewData(data, clear) {
    if (clear) {
      this.undoStack = [];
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
            strokes: [],
          },
        ],
      };
    }

    this.docData = parsed;
    this.buildAndRender();

    // 開いたらすぐに書き始められるよう直接書き込みON
    this.plugin.directWriteMode = true;
    this.plugin.refreshDockUI();
    this.updateAllCanvasInteractivity();
  }

  clear() {
    this.docData = null;
    this.undoStack = [];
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

    const addPageBtn = actions.createEl("button", { text: "＋ ページ追加", cls: "mod-cta" });
    addPageBtn.onclick = () => this.appendPage({ scrollIntoView: true });

    const zoomOutBtn = actions.createEl("button", { text: "−", attr: { title: "縮小" } });
    const zoomResetBtn = actions.createEl("button", { text: "100%", attr: { title: "倍率リセット" } });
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

    // スクロール領域
    const scrollEl = root.createDiv({ cls: "gnote-scroll-container" });
    this.scrollEl = scrollEl;

    const pagesList = scrollEl.createDiv({ cls: "gnote-pages-list" });
    this.pagesListEl = pagesList;

    // 下端引き上げ（スワイプ）で新規ページ追加フッター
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

    const inkCanvas = document.createElement("canvas");
    inkCanvas.className = "gnote-ink-canvas";
    pageEl.appendChild(inkCanvas);

    const entry = { pageDef, pageEl, bgCanvas, inkCanvas, idx };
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

      if (
        entry._inkCssW !== cssW ||
        entry._inkCssH !== cssH ||
        entry._inkDpr !== dpr
      ) {
        entry._inkCssW = cssW;
        entry._inkCssH = cssH;
        entry._inkDpr = dpr;
        entry.inkCanvas.width = Math.round(cssW * dpr);
        entry.inkCanvas.height = Math.round(cssH * dpr);
      }

      this.applyInteractivityToCanvas(entry.inkCanvas);
      this.renderPageInk(entry);
    }

    this.pageCountBadgeEl?.setText(`全 ${this.docData.pages.length} ページ`);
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

  renderPageInk(entry, activeStroke = null) {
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
    const strokes = this.docData.pages[pageIndex]?.strokes || [];
    this.undoStack.push({
      pageIndex,
      snapshot: strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })) })),
    });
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

    const getNormPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / (r.height || 1))),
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
      const strokes = entry.pageDef.strokes || [];
      const before = strokes.length;
      entry.pageDef.strokes = strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, normPt.x, normPt.y, 14, w, h)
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

      if (this.plugin.directPenTool === "eraser") {
        this.pushUndo(entry.idx);
        erasedSomething = false;
        eraseAt(pt);
        return;
      }

      this.pushUndo(entry.idx);
      activeStroke = {
        tool: this.plugin.directPenTool,
        color: this.plugin.directPenColor,
        widthNorm: this.plugin.directPenWidthNorm,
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
      if (this.plugin.directPenTool === "eraser") {
        eraseAt(pt);
        return;
      }

      if (!activeStroke) return;
      const res = straightener.move(e.clientX, e.clientY, pt);
      if (res.straightened && res.startPt) {
        const w = entry._inkCssW || canvas.clientWidth || 1;
        const h = entry._inkCssH || canvas.clientHeight || 1;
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
      new Notice("元に戻せる書き込みがありません。");
      return;
    }
    const entry = this.undoStack.pop();
    const pageDef = this.docData.pages[entry.pageIndex];
    const pageView = this.pageEls[entry.pageIndex];
    if (pageDef && pageView) {
      pageDef.strokes = entry.snapshot;
      this.renderPageInk(pageView);
      this.requestSave();
    }
  }

  clearAllPages() {
    if (!this.docData) return;
    const total = this.docData.pages.reduce(
      (sum, p) => sum + (p.strokes?.length || 0),
      0
    );
    if (total === 0) {
      new Notice("消去する書き込みがありません。");
      return;
    }
    if (
      !window.confirm(
        `「${this.file ? this.file.basename : "このノート"}」の全ページの手書きを消去しますか？`
      )
    ) {
      return;
    }
    this.docData.pages.forEach((p, idx) => {
      p.strokes = [];
      if (this.pageEls[idx]) this.renderPageInk(this.pageEls[idx]);
    });
    this.undoStack = [];
    this.requestSave();
    new Notice("手書きを全消去しました。");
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

    // ビュー登録（GoodNotes風 .handnote）
    this.registerView(VIEW_TYPE_GOODNOTES, (leaf) => new GoodNotesNotebookView(leaf, this));
    this.registerExtensions([HANDNOTE_EXT], VIEW_TYPE_GOODNOTES);

    // テンプレートキャッシュ
    this.templateImageCache = new Map();
    this.templatePdfDocCache = new Map();

    // 右側ドック・直接書き込み状態
    this.dockEl = null;
    this.dockCollapsed = false;
    this.directWriteMode = false;
    this.directPenTool = "pen"; // "pen" | "highlighter" | "eraser"
    this.directPenColor = "#111111";
    this.directPenWidthNorm = 0.0032; // ページ幅比の線幅
    this.directPencilOnly = true;

    this.inkCache = new Map(); // pdfPath -> { version: 1, pages: { [pageNum]: Stroke[] } }
    this.mdInkCache = new Map(); // mdPath -> { version: 1, type: "md", strokes: Stroke[] }
    this.saveTimers = new Map();
    this.directUndoStack = [];
    this.mdUndoStack = [];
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
      name: "範囲を選択して手書きメモ・AI質問",
      callback: () => this.startAreaSelection(),
    });
    this.addCommand({
      id: "toggle-pdf-direct-write",
      name: "ペン直接書き込みモードを切り替え（PDF・手書きノート・Markdown）",
      callback: () => this.toggleDirectWriteMode(),
    });
    this.addCommand({
      id: "create-a4-note",
      name: "新規ノート（GoodNotes風 / 方眼 / テンプレート）を作成",
      callback: () => this.openCreateA4Modal(),
    });

    this.addSettingTab(new PdfSketchSettingTab(this.app, this));

    // 右側ショートカットドックを生成
    this.createRightDock();

    // ファイル切替・レイアウト変更時に直接書き込みオーバーレイを同期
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

    // 初期同期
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

  // =========================================================================
  // テンプレート取得・登録・端末取り込み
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
        if (folder) {
          await this.ensureFolder(folder);
        }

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
        if (typeof onImported === "function") {
          onImported(created);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        new Notice(`テンプレート取り込みエラー: ${msg}`);
      } finally {
        input.remove();
      }
    };

    input.click();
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
      el.onerror = () => reject(new Error("画像テンプレートの読み込みに失敗しました"));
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
  // 右側フローティング・ショートカットドック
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

    // 直接書き込みON時のみ展開するペンサブバー
    const penSubBar = dock.createDiv({ cls: "pdf-sketch-dock-subbar" });
    this.penSubBarEl = penSubBar;

    const penDefs = [
      { label: "黒", tool: "pen", color: "#111111", width: 0.0032, dot: "#111111" },
      { label: "赤", tool: "pen", color: "#d93025", width: 0.0034, dot: "#d93025" },
      { label: "青", tool: "pen", color: "#1a73e8", width: 0.0034, dot: "#1a73e8" },
      {
        label: "蛍光",
        tool: "highlighter",
        color: "rgba(255, 232, 56, 0.38)",
        width: 0.022,
        dot: "#fbbc04",
      },
      { label: "消", tool: "eraser", color: "", width: 0.025, dot: null },
    ];

    this.directToolButtons = [];
    penDefs.forEach((def, idx) => {
      const btn = penSubBar.createEl("button", {
        cls: "pdf-sketch-dock-subbtn",
        attr: { title: def.label },
      });
      if (def.dot) {
        const dot = btn.createSpan({ cls: "pdf-sketch-color-dot" });
        dot.style.background = def.dot;
      } else {
        btn.setText(def.label);
      }
      btn.onclick = () => {
        this.directPenTool = def.tool;
        this.directPenColor = def.color;
        this.directPenWidthNorm = def.width;
        this.directToolButtons.forEach((b) => b.removeClass("is-active"));
        btn.addClass("is-active");
      };
      if (idx === 0) btn.addClass("is-active");
      this.directToolButtons.push(btn);
    });

    const undoInkBtn = penSubBar.createEl("button", {
      cls: "pdf-sketch-dock-subbtn",
      text: "↩",
      attr: { title: "1画戻す" },
    });
    undoInkBtn.onclick = () => this.undoDirectInk();

    const pencilOnlyBtn = penSubBar.createEl("button", {
      cls: "pdf-sketch-dock-subbtn is-active",
      text: "Pen",
      attr: { title: "ON: Pencilのみ描画（指でスクロール） / OFF: 指でも描画" },
    });
    this.pencilOnlyDockBtn = pencilOnlyBtn;
    pencilOnlyBtn.onclick = () => {
      this.directPencilOnly = !this.directPencilOnly;
      pencilOnlyBtn.toggleClass("is-active", this.directPencilOnly);
      new Notice(
        this.directPencilOnly
          ? "Pencilのみ描画（指でスクロール可）"
          : "指・マウスでも書き込み可"
      );
      this.updateAllInkCanvasInteractivity();
    };

    const clearPageBtn = penSubBar.createEl("button", {
      cls: "pdf-sketch-dock-subbtn",
      text: "🗑",
      attr: { title: "書き込みを全消去" },
    });
    clearPageBtn.onclick = () => this.clearActivePdfInk();

    // メインの縦ボタン列
    const mainBar = dock.createDiv({ cls: "pdf-sketch-dock-main" });

    const collapseBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn pdf-sketch-dock-collapse",
      text: "▶",
      attr: { title: "ツールバーを折りたたむ" },
    });
    collapseBtn.onclick = () => {
      this.dockCollapsed = !this.dockCollapsed;
      dock.toggleClass("is-collapsed", this.dockCollapsed);
      collapseBtn.setText(this.dockCollapsed ? "◀" : "▶");
    };

    const cropBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn",
      text: "✂️",
      attr: { title: "範囲切り取り＋メモ・AI質問" },
    });
    cropBtn.onclick = () => this.startAreaSelection();
    this.dockCropBtn = cropBtn;

    const writeBtn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn",
      text: "✏️",
      attr: { title: "ペン直接書き込み（ON/OFF）" },
    });
    writeBtn.onclick = () => this.toggleDirectWriteMode();
    this.dockWriteBtn = writeBtn;

    const newA4Btn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn",
      text: "📄+",
      attr: { title: "新規ノート作成（GoodNotes風 / A4 PDF / テンプレート）" },
    });
    newA4Btn.onclick = () => this.openCreateA4Modal();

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
  // PDF 直接書き込み（ページ仮想化対応・自動保存・ホールド直線化）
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

  renderPageInkCanvas(canvas, strokes, activeStroke = null) {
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
  }

  bindDirectInkEvents(canvas) {
    attachStylusScrollGuard(canvas, this);

    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;

    const getNormPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / (r.height || 1))),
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
        snapshot: strokes.map((s) => ({ ...s, points: [...s.points] })),
      });
      if (this.directUndoStack.length > 35) {
        this.directUndoStack.shift();
      }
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
      const before = info.strokes.length;
      info.data.pages[info.pageNumber] = info.strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, normPt.x, normPt.y, 14, w, h)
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

      if (this.directPenTool === "eraser") {
        pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      pushUndo(info.pdfFile.path, info.pageNumber, info.strokes);
      activeStroke = {
        tool: this.directPenTool,
        color: this.directPenColor,
        widthNorm: this.directPenWidthNorm,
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
    // iPadOS WebKit のキャンバス上限を超えないように安全にクリップ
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

  renderMdInkCanvas(canvas, strokes, activeStroke = null) {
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
  }

  bindMdInkEvents(canvas) {
    attachStylusScrollGuard(canvas, this);

    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;

    const getPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1))),
        yPx: Math.max(0, e.clientY - r.top),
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
      if (this.mdUndoStack.length > 35) {
        this.mdUndoStack.shift();
      }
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
      const before = info.strokes.length;
      info.data.strokes = info.strokes.filter(
        (s) => !hitTestStrokeSegments(s.points, pt.x, pt.yPx, 14, w, 1)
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

      if (this.directPenTool === "eraser") {
        pushUndo(info.mdFile.path, info.strokes);
        erasedSomething = false;
        eraseNear(info, pt);
        return;
      }

      pushUndo(info.mdFile.path, info.strokes);
      activeStroke = {
        tool: this.directPenTool,
        color: this.directPenColor,
        widthNorm: this.directPenWidthNorm,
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

      if (this.directPenTool === "eraser") {
        eraseNear(info, pt);
        return;
      }

      if (activeStroke) {
        const res = straightener.move(e.clientX, e.clientY, pt);
        if (res.straightened && res.startPt) {
          const w = canvas._cssW || canvas.clientWidth || 1;
          const snappedEnd = snapStraightEndpoint(res.startPt, pt, w, 1);
          activeStroke.points = [{ ...res.startPt }, snappedEnd];
          activeStroke._straightened = true;
          this.renderMdInkCanvas(canvas, info.strokes, activeStroke);
          return;
        }

        const w = canvas._cssW || canvas.clientWidth || 1;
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
          data.strokes = entry.snapshot;
          this.scheduleSaveMdInk(mdFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる書き込みがありません。");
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
          data.pages[entry.pageNumber] = entry.snapshot;
          this.scheduleSaveInk(pdfFile);
          this.scheduleInkSync();
        }
        return;
      }
    }
    new Notice("元に戻せる書き込みがありません。");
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

  /**
   * 外部ライブラリ不要・純JSでベクター品質のA4 PDFバイナリを生成
   */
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
        cmds.push(`${(cueX + 6).toFixed(2)} ${y.toFixed(2)} m ${(W - mx).toFixed(2)} ${y.toFixed(2)} l S`);
      }
      cmds.push("0.56 0.63 0.72 RG 1.0 w");
      cmds.push(`${mx.toFixed(2)} ${headerY.toFixed(2)} m ${(W - mx).toFixed(2)} ${headerY.toFixed(2)} l S`);
      cmds.push(`${cueX.toFixed(2)} ${headerY.toFixed(2)} m ${cueX.toFixed(2)} ${summaryY.toFixed(2)} l S`);
      cmds.push(`${mx.toFixed(2)} ${summaryY.toFixed(2)} m ${(W - mx).toFixed(2)} ${summaryY.toFixed(2)} l S`);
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
    const cleanFolder = (folder || "").trim().replace(/^\/+|\/+$/g, "");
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
    const cleanFolder = (folder || "").trim().replace(/^\/+|\/+$/g, "");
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
        throw new Error("固定PDF形式ではPDFテンプレートのみ利用できます（画像はGoodNotes風形式をご利用ください）。");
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
  // 範囲選択 → 無限ホワイトボード → Gemini 質問・保存（直接書き込み合成つき）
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
    const selectionBox = overlay.createDiv({ cls: "pdf-sketch-selection-box" });
    const hint = overlay.createDiv({
      cls: "pdf-sketch-hint",
      text: "疑問のある箇所をドラッグして四角で囲んでください（タップでキャンセル）",
    });

    this.overlayEl = overlay;

    let startX = 0;
    let startY = 0;
    let isDragging = false;

    overlay.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      selectionBox.style.left = `${startX}px`;
      selectionBox.style.top = `${startY}px`;
      selectionBox.style.width = "0px";
      selectionBox.style.height = "0px";
      selectionBox.style.display = "block";
      hint.style.display = "none";
    });

    overlay.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const left = Math.min(startX, e.clientX);
      const top = Math.min(startY, e.clientY);
      const width = Math.abs(e.clientX - startX);
      const height = Math.abs(e.clientY - startY);

      selectionBox.style.left = `${left}px`;
      selectionBox.style.top = `${top}px`;
      selectionBox.style.width = `${width}px`;
      selectionBox.style.height = `${height}px`;
    });

    overlay.addEventListener("pointerup", () => {
      if (!isDragging) return;
      isDragging = false;

      const selRect = selectionBox.getBoundingClientRect();
      overlay.remove();
      this.overlayEl = null;

      if (selRect.width < 15 || selRect.height < 15) return;

      const crop = this.cropActiveCanvas(selRect, kind);
      if (!crop) {
        new Notice("描画領域を取得できませんでした。");
        return;
      }

      this.openSketchPopup(activeFile, crop);
    });
  }

  cropCanvasPair(baseCanvas, inkCanvas, selRect, fillWhiteFirst = false) {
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

    if (fillWhiteFirst) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    }

    ctx.drawImage(
      baseCanvas,
      (interLeft - cRect.left) * scaleX,
      (interTop - cRect.top) * scaleY,
      interW * scaleX,
      interH * scaleY,
      0,
      0,
      outCanvas.width,
      outCanvas.height
    );

    if (inkCanvas) {
      const iRect = inkCanvas.getBoundingClientRect();
      if (iRect.width > 0 && iRect.height > 0) {
        const iScaleX = inkCanvas.width / iRect.width;
        const iScaleY = inkCanvas.height / iRect.height;
        ctx.drawImage(
          inkCanvas,
          (interLeft - iRect.left) * iScaleX,
          (interTop - iRect.top) * iScaleY,
          interW * iScaleX,
          interH * iScaleY,
          0,
          0,
          outCanvas.width,
          outCanvas.height
        );
      }
    }

    return outCanvas.toDataURL("image/png");
  }

  cropActiveCanvas(selRect, kind) {
    if (kind === "goodnotes") {
      const pages = Array.from(
        document.querySelectorAll(".workspace-leaf.mod-active .gnote-page")
      );
      for (const pageEl of pages) {
        const bgCanvas = pageEl.querySelector("canvas.gnote-bg-canvas");
        const inkCanvas = pageEl.querySelector("canvas.gnote-ink-canvas");
        if (!bgCanvas) continue;
        const dataUrl = this.cropCanvasPair(bgCanvas, inkCanvas, selRect, true);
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
        const dataUrl = this.cropCanvasPair(mdCanvas, null, selRect, true);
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
        !c.classList.contains("gnote-ink-canvas")
    );

    for (const canvas of canvases) {
      const pageEl = canvas.closest(".page");
      const inkCanvas = pageEl?.querySelector("canvas.pdf-direct-ink-canvas") || null;
      const dataUrl = this.cropCanvasPair(canvas, inkCanvas, selRect, false);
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

    // PDF全体コンテキストのオン/オフ行（PDFファイルのときのみ表示）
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

    const actions = popup.createDiv({ cls: "pdf-sketch-actions" });
    const askBtn = actions.createEl("button", { text: "Geminiに聞く", cls: "mod-cta" });
    const saveRawBtn = actions.createEl("button", { text: "画像付き保存" });
    const saveAiNoteBtn = actions.createEl("button", { text: "AI整形して保存" });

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
          `添付された1枚目のPNG画像は、「${targetFile.basename}」の ${crop.pageNumber} ページ目からユーザーが四角で囲んで切り出した注目箇所です。`,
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
  }) {
    const folder = this.settings.noteFolder.trim();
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
      .setDesc("GoodNotes風は下スワイプでページ追加や画像テンプレートが使えます")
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

    new Setting(contentEl).setName("保存先フォルダ").addText((t) =>
      t.setValue(folder).onChange((v) => {
        folder = v;
      })
    );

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
            paperType = v;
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
// 設定画面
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

    new Setting(containerEl)
      .setName("メモ・直接書き込みデータ保存先フォルダ")
      .setDesc("PDF/ノートのMarkdownメモ、画像(assets/)、直接書き込み(ink/)の保存先")
      .addText((text) =>
        text.setValue(this.plugin.settings.noteFolder).onChange(async (value) => {
          this.plugin.settings.noteFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("新規ノートの保存先フォルダ")
      .setDesc("右側ドックの「📄+」から作成した手書きノート / A4 PDFの保存先")
      .addText((text) =>
        text.setValue(this.plugin.settings.a4NoteFolder).onChange(async (value) => {
          this.plugin.settings.a4NoteFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("自作テンプレートフォルダ")
      .setDesc("ここにPDFや画像テンプレートを入れるか、作成画面のボタンから登録できます")
      .addText((text) =>
        text.setValue(this.plugin.settings.templateFolder).onChange(async (value) => {
          this.plugin.settings.templateFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );
  }
}
