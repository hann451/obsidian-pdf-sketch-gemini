const {
  Component,
  MarkdownRenderer,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  requestUrl,
} = require("obsidian");

const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-3.5-flash-lite",
  noteFolder: "PDF Notes",
  a4NoteFolder: "A4 Notes",
  templateFolder: "PDF Templates",
  includeFullPdfByDefault: true,
  uploadedPdfCache: {},
};

module.exports = class PdfSketchGeminiPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.overlayEl = null;
    this.popupEl = null;
    this.renderComp = null;

    // 右側ドック・PDF直接書き込み状態
    this.dockEl = null;
    this.dockCollapsed = false;
    this.directWriteMode = false;
    this.directPenTool = "pen"; // "pen" | "highlighter" | "eraser"
    this.directPenColor = "#111111";
    this.directPenWidthNorm = 0.0032; // ページ幅比の線幅
    this.directPencilOnly = true;

    this.inkCache = new Map(); // pdfPath -> { version: 1, pages: { [pageNum]: Stroke[] } }
    this.saveTimers = new Map();
    this.directUndoStack = [];
    this.pageObserver = null;
    this.observedRoot = null;
    this.syncRafId = null;

    // リボンアイコン
    this.addRibbonIcon("crop", "PDF範囲選択して手書き質問", () => {
      this.startAreaSelection();
    });
    this.addRibbonIcon("file-plus-2", "新規A4ノートを作成", () => {
      this.openCreateA4Modal();
    });

    // コマンドパレット
    this.addCommand({
      id: "start-pdf-area-sketch",
      name: "PDFの範囲を選択して手書きメモ・AI質問",
      callback: () => this.startAreaSelection(),
    });
    this.addCommand({
      id: "toggle-pdf-direct-write",
      name: "PDF直接書き込みモードを切り替え",
      callback: () => this.toggleDirectWriteMode(),
    });
    this.addCommand({
      id: "create-a4-note",
      name: "新規A4ノート（白紙・方眼・テンプレート）を作成",
      callback: () => this.openCreateA4Modal(),
    });

    this.addSettingTab(new PdfSketchSettingTab(this.app, this));

    // 右側ショートカットドックを生成
    this.createRightDock();

    // ファイル切替・レイアウト変更時にPDF直接書き込みオーバーレイを同期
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
    if (this.syncRafId) {
      cancelAnimationFrame(this.syncRafId);
      this.syncRafId = null;
    }
    window.removeEventListener("resize", this.onWindowResize);
    for (const timer of this.saveTimers.values()) {
      window.clearTimeout(timer);
    }
    this.saveTimers.clear();

    document.querySelectorAll("canvas.pdf-direct-ink-canvas").forEach((el) => el.remove());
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
  // 右側フローティング・ショートカットドック
  // =========================================================================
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
      { label: "蛍光", tool: "highlighter", color: "rgba(255, 232, 56, 0.38)", width: 0.022, dot: "#fbbc04" },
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
          ? "Pencilのみ描画（指でPDFスクロール可）"
          : "指・マウスでもPDFに書き込み可"
      );
      this.updateAllInkCanvasInteractivity();
    };

    const clearPageBtn = penSubBar.createEl("button", {
      cls: "pdf-sketch-dock-subbtn",
      text: "🗑",
      attr: { title: "このPDFの書き込みを全消去" },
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
      attr: { title: "PDFに直接書き込む（ON/OFF）" },
    });
    writeBtn.onclick = () => this.toggleDirectWriteMode();
    this.dockWriteBtn = writeBtn;

    const newA4Btn = mainBar.createEl("button", {
      cls: "pdf-sketch-dock-btn",
      text: "📄+",
      attr: { title: "新規A4ノート作成（方眼・白紙・テンプレート）" },
    });
    newA4Btn.onclick = () => this.openCreateA4Modal();

    this.refreshDockUI();
  }

  refreshDockUI() {
    if (!this.dockEl) return;
    const activeFile = this.app.workspace.getActiveFile();
    const isPdf = !!(activeFile && activeFile.extension.toLowerCase() === "pdf");

    if (!isPdf && this.directWriteMode) {
      this.directWriteMode = false;
    }

    this.dockCropBtn?.toggleClass("is-dimmed", !isPdf);
    this.dockWriteBtn?.toggleClass("is-dimmed", !isPdf);
    this.dockWriteBtn?.toggleClass("is-active", isPdf && this.directWriteMode);
    this.penSubBarEl?.toggleClass("is-open", isPdf && this.directWriteMode);
  }

  toggleDirectWriteMode(forceState = null) {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile || activeFile.extension.toLowerCase() !== "pdf") {
      new Notice("先にPDFまたはA4ノートを開いてください。");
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
          ? "PDF直接書き込み ON（Pencilで描画・指でスクロール）"
          : "PDF直接書き込み ON"
        : "PDF直接書き込み OFF"
    );
  }

  // =========================================================================
  // PDF 直接書き込み（ページ仮想化対応・自動保存）
  // =========================================================================
  getActivePdfFile() {
    const f = this.app.workspace.getActiveFile();
    return f && f.extension.toLowerCase() === "pdf" ? f : null;
  }

  getActivePdfRoot() {
    const leafEl = document.querySelector(".workspace-leaf.mod-active");
    if (!leafEl) return null;
    return leafEl.querySelector(".pdfViewer, .pdf-container") || leafEl;
  }

  async onWorkspaceChanged() {
    this.refreshDockUI();
    const pdfFile = this.getActivePdfFile();
    if (!pdfFile) {
      this.disconnectPageObserver();
      return;
    }

    await this.loadInkData(pdfFile);
    this.attachPageObserver();
    this.scheduleInkSync();
    // PDF.js の初期描画完了を待って追加同期
    window.setTimeout(() => this.scheduleInkSync(), 350);
    window.setTimeout(() => this.scheduleInkSync(), 900);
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

  scheduleInkSync() {
    if (this.syncRafId) return;
    this.syncRafId = requestAnimationFrame(() => {
      this.syncRafId = null;
      this.syncDirectInkOverlays();
    });
  }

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
    const key = pdfFile.path;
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
    document.querySelectorAll("canvas.pdf-direct-ink-canvas").forEach((c) => {
      this.applyCanvasInteractivity(c);
    });
  }

  renderPageInkCanvas(canvas, strokes, activeStroke = null) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = canvas._dpr || window.devicePixelRatio || 1;
    const w = canvas._cssW || canvas.clientWidth;
    const h = canvas._cssH || canvas.clientHeight;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const drawNormalized = (s) => {
      const pts = s.points;
      if (!pts || !pts.length) return;
      const lineW = Math.max(1, (s.widthNorm || 0.0032) * w);

      ctx.save();
      ctx.strokeStyle = s.color || "#111111";
      ctx.fillStyle = s.color || "#111111";
      ctx.lineWidth = lineW;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0].x * w, pts[0].y * h, lineW / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        return;
      }

      ctx.beginPath();
      ctx.moveTo(pts[0].x * w, pts[0].y * h);
      for (let i = 1; i < pts.length - 1; i++) {
        const x1 = pts[i].x * w;
        const y1 = pts[i].y * h;
        const midX = (x1 + pts[i + 1].x * w) / 2;
        const midY = (y1 + pts[i + 1].y * h) / 2;
        ctx.quadraticCurveTo(x1, y1, midX, midY);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x * w, last.y * h);
      ctx.stroke();
      ctx.restore();
    };

    for (const s of strokes) {
      drawNormalized(s);
    }
    if (activeStroke) {
      drawNormalized(activeStroke);
    }
  }

  bindDirectInkEvents(canvas) {
    let activeStroke = null;
    let activePointerId = null;
    let erasedSomething = false;

    // iPadOS で Apple Pencil 描画時にページスクロールを確実に抑止しつつ、指スクロールは通す
    const preventStylusScroll = (e) => {
      if (!this.directWriteMode) return;
      if (!this.directPencilOnly) {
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
    canvas.addEventListener("touchstart", preventStylusScroll, { passive: false });
    canvas.addEventListener("touchmove", preventStylusScroll, { passive: false });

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

    const eraseNear = (info, normPt) => {
      const rNorm = 0.022;
      const rSq = rNorm * rNorm;
      const aspect = (canvas._cssH || 1) / (canvas._cssW || 1);
      const before = info.strokes.length;
      info.data.pages[info.pageNumber] = info.strokes.filter((s) => {
        for (const p of s.points) {
          const dx = p.x - normPt.x;
          const dy = (p.y - normPt.y) * aspect;
          if (dx * dx + dy * dy <= rSq) return false;
        }
        return true;
      });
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

      const info = getPageStrokes();
      if (!info) {
        activeStroke = null;
        return;
      }

      if (activeStroke) {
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

  undoDirectInk() {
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
  // 新規 A4 ノート（白紙・方眼・ドット・罫線・自作PDFテンプレート）作成
  // =========================================================================
  openCreateA4Modal() {
    new CreateA4NoteModal(this.app, this).open();
  }

  getTemplatePdfFiles() {
    const folder = (this.settings.templateFolder || "PDF Templates").trim().replace(/\/+$/, "");
    if (!folder) return [];
    const prefix = `${folder}/`;
    return this.app.vault
      .getFiles()
      .filter((f) => f.extension.toLowerCase() === "pdf" && f.path.startsWith(prefix))
      .sort((a, b) => a.basename.localeCompare(b.basename, "ja"));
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
      // 5mm 方眼（14.1732pt）、25mmごとに少し濃い線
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
      // 5mm ドット方眼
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
      // 7mm 横罫線（19.8425pt）＋上下左右余白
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
        throw new Error("選択したテンプレートPDFが見つかりませんでした。");
      }
      pdfBuffer = await this.app.vault.readBinary(tplFile);
    } else {
      pdfBuffer = this.generateA4PdfBytes({ paperType, pageCount, landscape });
    }

    const createdFile = await this.app.vault.createBinary(targetPath, pdfBuffer);
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(createdFile);

    // 作成したA4ノートを開いたらすぐ書けるように直接書き込みON
    window.setTimeout(() => {
      this.toggleDirectWriteMode(true);
    }, 450);

    new Notice(`A4ノートを作成しました: ${createdFile.path}`);
  }

  // =========================================================================
  // 範囲選択 → 無限ホワイトボード → Gemini 質問・保存（直接書き込み合成つき）
  // =========================================================================
  startAreaSelection() {
    const activeFile = this.app.workspace.getActiveFile();
    if (!activeFile || activeFile.extension.toLowerCase() !== "pdf") {
      new Notice("先にPDFファイルを開いてください。");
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

      const crop = this.cropPdfCanvas(selRect);
      if (!crop) {
        new Notice("PDFの描画領域を取得できませんでした。");
        return;
      }

      this.openSketchPopup(activeFile, crop);
    });
  }

  cropPdfCanvas(selRect) {
    const canvases = Array.from(
      document.querySelectorAll(
        ".pdf-container canvas, .pdfViewer canvas, .workspace-leaf.mod-active canvas"
      )
    ).filter(
      (c) =>
        !c.classList.contains("pdf-sketch-canvas") &&
        !c.classList.contains("pdf-direct-ink-canvas")
    );

    for (const canvas of canvases) {
      const cRect = canvas.getBoundingClientRect();
      const interLeft = Math.max(selRect.left, cRect.left);
      const interTop = Math.max(selRect.top, cRect.top);
      const interRight = Math.min(selRect.right, cRect.right);
      const interBottom = Math.min(selRect.bottom, cRect.bottom);

      const interW = interRight - interLeft;
      const interH = interBottom - interTop;

      if (interW > 10 && interH > 10 && cRect.width > 0 && cRect.height > 0) {
        const scaleX = canvas.width / cRect.width;
        const scaleY = canvas.height / cRect.height;

        const sx = (interLeft - cRect.left) * scaleX;
        const sy = (interTop - cRect.top) * scaleY;
        const sw = interW * scaleX;
        const sh = interH * scaleY;

        const outCanvas = document.createElement("canvas");
        outCanvas.width = Math.round(sw);
        outCanvas.height = Math.round(sh);
        const ctx = outCanvas.getContext("2d");
        if (!ctx) return null;

        ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, outCanvas.width, outCanvas.height);

        // PDF上に直接書き込んだ手書きレイヤーもあれば合成する
        const pageEl = canvas.closest(".page");
        const inkCanvas = pageEl?.querySelector("canvas.pdf-direct-ink-canvas");
        if (inkCanvas) {
          const iRect = inkCanvas.getBoundingClientRect();
          if (iRect.width > 0 && iRect.height > 0) {
            const iScaleX = inkCanvas.width / iRect.width;
            const iScaleY = inkCanvas.height / iRect.height;
            const isx = (interLeft - iRect.left) * iScaleX;
            const isy = (interTop - iRect.top) * iScaleY;
            const isw = interW * iScaleX;
            const ish = interH * iScaleY;
            ctx.drawImage(
              inkCanvas,
              isx,
              isy,
              isw,
              ish,
              0,
              0,
              outCanvas.width,
              outCanvas.height
            );
          }
        }

        const pageNumber = pageEl?.getAttribute("data-page-number") || "1";

        return {
          dataUrl: outCanvas.toDataURL("image/png"),
          pageNumber,
          rect: selRect,
        };
      }
    }
    return null;
  }

  openSketchPopup(pdfFile, crop) {
    this.cleanupUI();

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
      text: `${pdfFile.basename} (p.${crop.pageNumber})`,
      cls: "pdf-sketch-title",
    });

    const headerBtns = header.createDiv({ cls: "pdf-sketch-header-btns" });
    const expandBtn = headerBtns.createEl("button", { text: "全画面" });
    const closeBtn = headerBtns.createEl("button", { text: "✕", cls: "pdf-sketch-close" });
    closeBtn.onclick = () => this.cleanupUI();

    const previewWrap = popup.createDiv({ cls: "pdf-sketch-preview" });
    previewWrap.createEl("img", { attr: { src: crop.dataUrl, alt: "Selected PDF" } });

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

    const drawStrokePath = (targetCtx, stroke) => {
      const pts = stroke.points;
      if (!pts.length) return;
      targetCtx.strokeStyle = stroke.color;
      targetCtx.fillStyle = stroke.color;
      targetCtx.lineWidth = stroke.width;
      targetCtx.lineCap = "round";
      targetCtx.lineJoin = "round";

      if (pts.length === 1) {
        targetCtx.beginPath();
        targetCtx.arc(pts[0].x, pts[0].y, stroke.width / 2, 0, Math.PI * 2);
        targetCtx.fill();
        return;
      }

      targetCtx.beginPath();
      targetCtx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i].x + pts[i + 1].x) / 2;
        const midY = (pts[i].y + pts[i + 1].y) / 2;
        targetCtx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
      }
      const last = pts[pts.length - 1];
      targetCtx.lineTo(last.x, last.y);
      targetCtx.stroke();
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
        drawStrokePath(ctx, s);
      }
      if (currentStroke) {
        drawStrokePath(ctx, currentStroke);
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
      const rSq = radius * radius;
      const beforeLen = strokes.length;
      strokes = strokes.filter((stroke) => {
        for (const p of stroke.points) {
          const dx = p.x - wx;
          const dy = p.y - wy;
          if (dx * dx + dy * dy <= rSq) return false;
        }
        return true;
      });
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

    drawCanvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      try {
        drawCanvas.setPointerCapture(e.pointerId);
      } catch (_) {}

      const pos = getLocalPos(e);
      activePointers.set(e.pointerId, pos);

      if (activePointers.size === 2 && e.pointerType !== "pen") {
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
      if (currentStroke) {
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
        drawStrokePath(outCtx, s);
      }
      outCtx.restore();

      return outCanvas.toDataURL("image/png");
    };

    // PDF全体コンテキストのオン/オフ行
    const contextRow = popup.createDiv({ cls: "pdf-sketch-context-row" });
    const fullPdfLabel = contextRow.createEl("label", { cls: "pdf-sketch-context-label" });
    const fullPdfCheck = fullPdfLabel.createEl("input", { type: "checkbox" });
    fullPdfCheck.checked = this.settings.includeFullPdfByDefault !== false;
    fullPdfLabel.appendText(" PDF全体を踏まえて回答");

    const pdfCacheBadge = contextRow.createSpan({ cls: "pdf-sketch-cache-badge" });
    const refreshCacheBadge = () => {
      const cached = this.getValidCachedPdf(pdfFile);
      const sizeMb = (pdfFile.stat.size / (1024 * 1024)).toFixed(1);
      pdfCacheBadge.setText(
        cached
          ? `PDFキャッシュ済 (${sizeMb}MB)`
          : `未アップロード (${sizeMb}MB・初回のみ送信)`
      );
    };
    refreshCacheBadge();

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
        const useFullPdf = fullPdfCheck.checked;

        const instruction = [
          useFullPdf
            ? `添付したPDFファイルはユーザーが読んでいる資料（${pdfFile.name}）の全体です。まず論文・資料全体の目的、前提、手法、記号の定義や構成を把握してください。`
            : "",
          `次に添付された1枚目のPNG画像は、そのPDFの ${crop.pageNumber} ページ目からユーザーが四角で囲んで切り出した注目箇所です。`,
          sketchBase64
            ? "2枚目のPNG画像は、ユーザーがホワイトボードにペンで書いた手書きメモ・疑問点です。手書きの文字・数式・矢印を読み取り、PDF全体の文脈と切り抜き箇所の内容を踏まえてわかりやすく回答してください。"
            : "PDF全体の文脈を踏まえ、この切り抜き箇所の要点や数式・専門用語の意味をわかりやすく解説してください。",
          userText ? `ユーザーからの補足質問: ${userText}` : "",
        ]
          .filter(Boolean)
          .join("\n");

        latestAnswer = await this.askWithOptionalFullPdf({
          pdfFile,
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
          pdfFile.path,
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
          pdfFile,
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
      setStatus("Gemini が手書きメモとPDFをノート用に整理しています...");

      const timer = window.setInterval(() => {
        sec += 1;
        saveAiNoteBtn.setText(`整形中... ${sec}秒`);
      }, 1000);

      try {
        const cropBase64 = crop.dataUrl.split(",")[1];
        const sketchDataUrl = exportTrimmedSketch();
        const sketchBase64 = sketchDataUrl ? sketchDataUrl.split(",")[1] : null;
        const userText = textInput.value.trim();
        const useFullPdf = fullPdfCheck.checked;

        const formatPrompt = [
          useFullPdf
            ? `添付したPDFファイル全体（${pdfFile.name}）の文脈を踏まえ、${crop.pageNumber}ページ目の切り抜き画像とユーザーの手書きホワイトボードメモを、後から見返しやすいObsidian用のMarkdownノートに整理してください。`
            : `以下の資料（1枚目: PDF ${crop.pageNumber}ページ目の抜粋、2枚目: ユーザーの手書きホワイトボードメモ）を、後から見返しやすいObsidian用のMarkdownノートに整理してください。`,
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
          pdfFile,
          useFullPdf,
          promptText: formatPrompt,
          cropBase64,
          sketchBase64,
          onStatus: (msg) => setStatus(msg),
        });

        refreshCacheBadge();

        const savedPath = await this.saveNoteWithAssets({
          pdfFile,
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
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
};

// =========================================================================
// 新規 A4 ノート作成モーダル
// =========================================================================
class CreateA4NoteModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "新規 A4 ノートを作成" });

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    let fileName = `A4_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )}_${pad(now.getHours())}${pad(now.getMinutes())}`;
    let folder = this.plugin.settings.a4NoteFolder || "A4 Notes";
    let paperType = "grid";
    let templatePath = "";
    let pageCount = 3;
    let landscape = false;

    const templates = this.plugin.getTemplatePdfFiles();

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

    const updateVisibility = () => {
      const isTpl = paperType === "template";
      orientSetting.settingEl.style.display = isTpl ? "none" : "";
      pagesSetting.settingEl.style.display = isTpl ? "none" : "";
    };

    new Setting(contentEl)
      .setName("用紙タイプ / テンプレート")
      .setDesc(
        `自作テンプレートは「${this.plugin.settings.templateFolder}」フォルダにPDFを入れると自動で表示されます`
      )
      .addDropdown((dd) => {
        dd.addOption("grid", "A4 方眼 (5mm)");
        dd.addOption("dot", "A4 ドット方眼 (5mm)");
        dd.addOption("lined", "A4 横罫線 (7mm)");
        dd.addOption("blank", "A4 白紙");
        templates.forEach((tpl) => {
          dd.addOption(`tpl::${tpl.path}`, `テンプレート: ${tpl.basename}`);
        });
        dd.setValue("grid");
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

    orientSetting = new Setting(contentEl).setName("向き").addDropdown((dd) => {
      dd.addOption("portrait", "縦 (Portrait)");
      dd.addOption("landscape", "横 (Landscape)");
      dd.setValue("portrait");
      dd.onChange((v) => {
        landscape = v === "landscape";
      });
    });

    pagesSetting = new Setting(contentEl)
      .setName("ページ数")
      .setDesc("1〜30ページ")
      .addText((t) =>
        t.setValue(String(pageCount)).onChange((v) => {
          const n = parseInt(v, 10);
          if (!isNaN(n) && n >= 1) pageCount = Math.min(30, n);
        })
      );

    updateVisibility();

    new Setting(contentEl).addButton((btn) =>
      btn
        .setButtonText("作成して開く")
        .setCta()
        .onClick(async () => {
          try {
            btn.setDisabled(true);
            await this.plugin.createAndOpenA4Note({
              fileName,
              folder,
              paperType,
              templatePath,
              pageCount,
              landscape,
            });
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

// =========================================================================
// 設定画面
// =========================================================================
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
      .setDesc("PDFごとのMarkdownノート、画像(assets/)、直接書き込み(ink/)の保存先")
      .addText((text) =>
        text.setValue(this.plugin.settings.noteFolder).onChange(async (value) => {
          this.plugin.settings.noteFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("新規A4ノートの保存先フォルダ")
      .setDesc("右側ドックの「📄+」から作成したA4 PDFの保存先")
      .addText((text) =>
        text.setValue(this.plugin.settings.a4NoteFolder).onChange(async (value) => {
          this.plugin.settings.a4NoteFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("自作テンプレートフォルダ")
      .setDesc("ここに自作のPDFテンプレートを入れると新規A4ノート作成時に選べます")
      .addText((text) =>
        text.setValue(this.plugin.settings.templateFolder).onChange(async (value) => {
          this.plugin.settings.templateFolder = value.trim();
          await this.plugin.saveSettings();
        })
      );
  }
}
