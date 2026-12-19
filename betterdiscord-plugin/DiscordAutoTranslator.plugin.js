/**
 * @name DiscordAutoTranslator
 * @author Antigravity
 * @description Traduz automaticamente mensagens recebidas e enviadas no Discord Desktop (PT-BR ⇄ Inglês e outros idiomas). Salva configuração por conversa.
 * @version 1.0.5
 */

module.exports = class DiscordAutoTranslator {
  constructor() {
    this.PLUGIN_NAME = "DiscordAutoTranslator";
    this.STYLE_ID = "dat-bd-styles";
    this.UI_ID = "dat-floating-root";

    this.DEFAULT_CONFIG = {
      enabled: false,
      myLang: "pt-BR",
      theirLang: "en",
      displayMode: "below",
      autoSend: true,
      autoReceive: true
    };

    this.LANGUAGES = [
      { code: "en", label: "Inglês (EN)" },
      { code: "es", label: "Espanhol (ES)" },
      { code: "fr", label: "Francês (FR)" },
      { code: "de", label: "Alemão (DE)" },
      { code: "it", label: "Italiano (IT)" },
      { code: "ja", label: "Japonês (JA)" },
      { code: "ko", label: "Coreano (KO)" },
      { code: "zh-CN", label: "Chinês (ZH)" },
      { code: "ru", label: "Russo (RU)" },
      { code: "pt-BR", label: "Português (PT-BR)" }
    ];

    this.allConfigs = {};
    this.panelOpen = false;
    this.currentChannelKey = "";
    this.config = { ...this.DEFAULT_CONFIG };
    this.cache = new Map();
    this.processingNodes = new WeakSet();
    this.queue = [];
    this.activeRequests = 0;
    this.MAX_CONCURRENT = 3;
    this.isTranslatingOutgoing = false;
    this.bypassNextEnter = false;
    this.observer = null;
    this.channelTimer = null;
    this.scanTimeout = null;
    this.uiRoot = null;

    this.handleKeyDownBound = this.onKeyDownCapture.bind(this);
  }

  start() {
    this.allConfigs = BdApi.Data.load(this.PLUGIN_NAME, "channelConfigs") || {};
    this.panelOpen = Boolean(BdApi.Data.load(this.PLUGIN_NAME, "panelOpen"));
    this.currentChannelKey = this.getChannelKey();
    this.config = {
      ...this.DEFAULT_CONFIG,
      ...(this.allConfigs[this.currentChannelKey] || {})
    };

    this.injectStyles();
    this.createUI();
    document.addEventListener("keydown", this.handleKeyDownBound, true);
    this.startObserver();
    this.watchChannelChanges();

    if (this.config.enabled && this.config.autoReceive) {
      this.scanVisibleMessages();
    }
  }

  stop() {
    document.removeEventListener("keydown", this.handleKeyDownBound, true);
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.channelTimer) {
      clearInterval(this.channelTimer);
      this.channelTimer = null;
    }
    clearTimeout(this.scanTimeout);
    this.clearAllInjectedTranslations();
    document.getElementById(this.UI_ID)?.remove();
    this.uiRoot = null;
    BdApi.DOM.removeStyle(this.STYLE_ID);
  }

  getChannelKey() {
    const match = window.location.pathname.match(/\/channels\/([^/]+\/[^/]+)/);
    return match ? match[1] : window.location.pathname;
  }

  normalizeBaseLang(lang) {
    if (!lang) return "";
    return String(lang).toLowerCase().split(/[-_]/)[0];
  }

  isSameLanguage(a, b) {
    const la = this.normalizeBaseLang(a);
    const lb = this.normalizeBaseLang(b);
    return Boolean(la && lb && la === lb);
  }

  shouldSkipText(text) {
    if (!text) return true;
    const trimmed = text.trim();
    if (trimmed.length < 2) return true;
    const stripped = trimmed
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/<a?:\w+:\d+>/g, "")
      .replace(/<[@#][!&]?\d+>/g, "")
      .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "")
      .replace(/[\s\d.,!?;:'"()\[\]{}<>@#$%^&*\-_=+/\\|`~]+/g, "");
    return stripped.length < 2;
  }

  async fetchJson(url) {
    const fetcher = BdApi?.Net?.fetch ? BdApi.Net.fetch.bind(BdApi.Net) : fetch;
    const res = await fetcher(url, { method: "GET" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async translateText(text, sourceLang, targetLang) {
    const clean = (text || "").trim();
    if (!clean) return { translatedText: "", detectedSource: sourceLang || "auto" };

    const key = `${sourceLang || "auto"}|${targetLang}|${clean}`;
    if (this.cache.has(key)) return this.cache.get(key);

    // 1. Mesmo endpoint usado pelo Google Tradutor do Chrome
    try {
      const sl = sourceLang || "auto";
      const tl = targetLang || "pt-BR";
      const url =
        `https://clients5.google.com/translate_a/t?client=dict-chrome-ex` +
        `&sl=${encodeURIComponent(sl)}` +
        `&tl=${encodeURIComponent(tl)}` +
        `&q=${encodeURIComponent(clean)}`;
      const data = await this.fetchJson(url);
      let translatedText = "";
      let detectedSource = sl;
      if (Array.isArray(data) && Array.isArray(data[0])) {
        translatedText = data.map((row) => row?.[0] || "").join("").trim();
        detectedSource = typeof data[0][1] === "string" ? data[0][1] : sl;
      } else if (Array.isArray(data)) {
        translatedText = data.map((item) => (typeof item === "string" ? item : "")).join("").trim();
      }
      if (!translatedText) throw new Error("Empty dict-chrome-ex response");
      const result = { translatedText, detectedSource };
      this.setCache(key, result);
      return result;
    } catch (_chromeErr) {
      // 2. Endpoint secundário do Google Tradutor (GTX)
      try {
        const url =
          `https://translate.googleapis.com/translate_a/single?client=gtx` +
          `&sl=${encodeURIComponent(sourceLang || "auto")}` +
          `&tl=${encodeURIComponent(targetLang || "en")}` +
          `&dt=t&q=${encodeURIComponent(clean)}`;
        const data = await this.fetchJson(url);
        const translatedText = data[0]
          .map((seg) => (Array.isArray(seg) ? seg[0] : ""))
          .join("")
          .trim();
        const result = {
          translatedText,
          detectedSource: typeof data[2] === "string" ? data[2] : sourceLang || "auto"
        };
        this.setCache(key, result);
        return result;
      } catch (_gtxErr) {
        // 3. Fallback final: MyMemory
        const sl = sourceLang && sourceLang !== "auto" ? sourceLang : "en";
        const url =
          `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}` +
          `&langpair=${encodeURIComponent(`${sl}|${targetLang}`)}`;
        const data = await this.fetchJson(url);
        const translatedText = data?.responseData?.translatedText?.trim() || "";
        const result = { translatedText, detectedSource: sl };
        this.setCache(key, result);
        return result;
      }
    }
  }

  setCache(key, val) {
    if (this.cache.size >= 1500) {
      this.cache.delete(this.cache.keys().next().value);
    }
    this.cache.set(key, val);
  }

  enqueue(task) {
    this.queue.push(task);
    this.pumpQueue();
  }

  pumpQueue() {
    while (this.activeRequests < this.MAX_CONCURRENT && this.queue.length > 0) {
      const task = this.queue.shift();
      this.activeRequests++;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          this.activeRequests--;
          this.pumpQueue();
        });
    }
  }

  saveChannelConfig(partial) {
    this.config = { ...this.config, ...partial };
    this.allConfigs[this.currentChannelKey] = { ...this.config };
    BdApi.Data.save(this.PLUGIN_NAME, "channelConfigs", this.allConfigs);
    this.updateUI();
    this.reapplyTranslations();
  }

  showToast(text) {
    if (BdApi?.UI?.showToast) {
      BdApi.UI.showToast(text, { type: "info" });
    }
  }

  extractCleanMessageText(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".dat-translation-box").forEach((n) => n.remove());
    clone.querySelectorAll("pre").forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || "").trim();
  }

  clearAllInjectedTranslations() {
    document.querySelectorAll(".dat-translation-box").forEach((el) => el.remove());
    document.querySelectorAll("[data-dat-original-hidden]").forEach((el) => {
      el.classList.remove("dat-original-hidden");
      delete el.dataset.datOriginalHidden;
    });
    document.querySelectorAll("[data-dat-processed]").forEach((el) => {
      delete el.dataset.datProcessed;
      delete el.dataset.datChannel;
      delete el.dataset.datLang;
      delete el.dataset.datMode;
    });
  }

  reapplyTranslations() {
    this.clearAllInjectedTranslations();
    if (this.config.enabled && this.config.autoReceive) {
      this.scanVisibleMessages();
    }
  }

  renderTranslation(contentEl, result, originalText) {
    if (!contentEl.isConnected) return;
    const existing = contentEl.parentElement?.querySelector(
      `.dat-translation-box[data-for="${contentEl.id}"]`
    );
    if (existing) existing.remove();

    const detected = result.detectedSource || "";
    const translated = (result.translatedText || "").trim();

    if (
      !translated ||
      this.isSameLanguage(detected, this.config.myLang) ||
      translated.toLowerCase() === originalText.toLowerCase()
    ) {
      contentEl.dataset.datProcessed = "skipped";
      contentEl.dataset.datLang = this.config.myLang;
      return;
    }

    const box = document.createElement("div");
    box.className = "dat-translation-box";
    if (contentEl.id) box.dataset.for = contentEl.id;

    const badge = document.createElement("span");
    badge.className = "dat-translation-badge";
    badge.textContent = `${(detected || "AUTO").toUpperCase()} → ${this.config.myLang.toUpperCase()}`;

    const textSpan = document.createElement("span");
    textSpan.className = "dat-translation-text";
    textSpan.textContent = translated;

    box.appendChild(badge);
    box.appendChild(textSpan);

    if (this.config.displayMode === "replace") {
      contentEl.classList.add("dat-original-hidden");
      contentEl.dataset.datOriginalHidden = "1";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dat-toggle-original";
      btn.textContent = "Ver original";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const hidden = contentEl.classList.toggle("dat-original-hidden");
        btn.textContent = hidden ? "Ver original" : "Ocultar original";
      });
      box.appendChild(btn);
    }

    contentEl.insertAdjacentElement("afterend", box);
    contentEl.dataset.datProcessed = "done";
    contentEl.dataset.datLang = this.config.myLang;
    contentEl.dataset.datMode = this.config.displayMode;
  }

  processMessageElement(el) {
    if (!this.config.enabled || !this.config.autoReceive) return;
    if (!el || !el.isConnected || this.processingNodes.has(el)) return;

    if (
      el.dataset.datProcessed &&
      el.dataset.datChannel === this.currentChannelKey &&
      el.dataset.datLang === this.config.myLang &&
      el.dataset.datMode === this.config.displayMode
    ) {
      return;
    }

    const text = this.extractCleanMessageText(el);
    if (this.shouldSkipText(text)) {
      el.dataset.datProcessed = "skipped";
      el.dataset.datChannel = this.currentChannelKey;
      el.dataset.datLang = this.config.myLang;
      return;
    }

    this.processingNodes.add(el);
    el.dataset.datChannel = this.currentChannelKey;
    const channelSnap = this.currentChannelKey;
    const targetLang = this.config.myLang;

    this.enqueue(async () => {
      try {
        if (!this.config.enabled || this.currentChannelKey !== channelSnap) return;
        const result = await this.translateText(text, "auto", targetLang);
        if (!this.config.enabled || this.currentChannelKey !== channelSnap) return;
        this.renderTranslation(el, result, text);
      } catch (_err) {
        delete el.dataset.datProcessed;
      } finally {
        this.processingNodes.delete(el);
      }
    });
  }

  scanVisibleMessages() {
    if (!this.config.enabled || !this.config.autoReceive) return;
    document.querySelectorAll('div[id^="message-content-"]').forEach((el) => {
      this.processMessageElement(el);
    });
  }

  scheduleScan() {
    if (!this.config.enabled || !this.config.autoReceive) return;
    clearTimeout(this.scanTimeout);
    this.scanTimeout = setTimeout(() => this.scanVisibleMessages(), 180);
  }

  findComposer() {
    return (
      document.querySelector('[role="textbox"][data-slate-editor="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]')
    );
  }

  getComposerText(composer) {
    if (!composer) return "";
    return (composer.innerText || composer.textContent || "").replace(/\u200b/g, "").trim();
  }

  getChannelIdFromUrl() {
    const match = window.location.pathname.match(/\/channels\/[^/]+\/(\d+)/);
    return match ? match[1] : null;
  }

  sendDirectViaDiscordApi(text) {
    try {
      const channelId = this.getChannelIdFromUrl();
      if (!channelId || !window.BdApi?.Webpack?.getByKeys) return false;
      const MessageActions = BdApi.Webpack.getByKeys("sendMessage", "editMessage");
      if (!MessageActions || typeof MessageActions.sendMessage !== "function") return false;
      MessageActions.sendMessage(channelId, {
        content: text,
        invalidEmojis: [],
        validNonShortcutEmojis: []
      });
      return true;
    } catch (_err) {
      return false;
    }
  }

  wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  clearComposerCleanly(composer) {
    // 1. Limpa pelo despachante interno do Discord (sem corromper o DOM do Slate)
    try {
      const dispatcherModule = BdApi?.Webpack?.getByKeys?.("ComponentDispatch");
      if (dispatcherModule?.ComponentDispatch?.dispatch) {
        dispatcherModule.ComponentDispatch.dispatch("CLEAR_TEXT");
        return;
      }
    } catch (_err) {}

    // 2. Fallback simples (uma única seleção + Backspace via execCommand)
    if (composer) {
      composer.focus();
      document.execCommand("selectAll", false, null);
      document.execCommand("delete", false, null);
    }
  }

  async replaceComposerText(composer, newText) {
    composer.focus();
    document.execCommand("selectAll", false, null);
    await this.nextFrame();
    await this.wait(30);

    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", newText);
      composer.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt })
      );
    } catch (_err) {
      document.execCommand("insertText", false, newText);
    }

    await this.nextFrame();
    await this.wait(60);
    return this.getComposerText(composer) === newText.trim();
  }

  dispatchEnter(composer) {
    this.bypassNextEnter = true;
    composer.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      })
    );
    setTimeout(() => {
      this.bypassNextEnter = false;
    }, 100);
  }

  async translateComposerNow({ sendAfter = false } = {}) {
    const composer = this.findComposer();
    if (!composer) return;

    const raw = this.getComposerText(composer);
    if (!raw) return;

    if (raw.startsWith("//") || raw.toLowerCase().startsWith("!raw ")) {
      const stripped = raw.startsWith("//") ? raw.slice(2).trimStart() : raw.slice(5).trimStart();
      await this.replaceComposerText(composer, stripped);
      if (sendAfter) {
        await this.wait(40);
        this.dispatchEnter(composer);
      }
      return;
    }

    if (this.shouldSkipText(raw)) {
      if (sendAfter) this.dispatchEnter(composer);
      return;
    }

    this.isTranslatingOutgoing = true;
    composer.classList.add("dat-composer-translating");

    try {
      const sourceLang = this.config.myLang === "pt-BR" ? "pt" : this.config.myLang || "auto";
      const result = await this.translateText(raw, sourceLang, this.config.theirLang);
      const translated = (result.translatedText || "").trim();

      if (translated) {
        if (sendAfter) {
          // Envia diretamente pela API interna do Discord e limpa com ComponentDispatch (sem tocar no Slate antes!)
          if (this.sendDirectViaDiscordApi(translated)) {
            this.clearComposerCleanly(composer);
            return;
          }
          await this.replaceComposerText(composer, translated);
          await this.wait(90);
          this.dispatchEnter(composer);
        } else {
          await this.replaceComposerText(composer, translated);
          this.showToast(`Traduzido → ${this.config.theirLang.toUpperCase()}`);
        }
      } else if (sendAfter) {
        this.dispatchEnter(composer);
      }
    } catch (err) {
      this.showToast("Erro ao traduzir mensagem.");
      console.error("[DiscordAutoTranslator]", err);
    } finally {
      this.isTranslatingOutgoing = false;
      composer.classList.remove("dat-composer-translating");
    }
  }

  onKeyDownCapture(event) {
    if (event.altKey && (event.key === "t" || event.key === "T")) {
      const composer = this.findComposer();
      if (composer && (event.target === composer || composer.contains(event.target))) {
        event.preventDefault();
        event.stopPropagation();
        this.translateComposerNow({ sendAfter: false });
      }
      return;
    }

    if (this.bypassNextEnter || !this.config.enabled || !this.config.autoSend) return;
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.isComposing) return;

    const composer = this.findComposer();
    if (!composer || !(event.target === composer || composer.contains(event.target))) return;
    if (document.querySelector('[role="listbox"]')) return;
    if (!this.getComposerText(composer)) return;

    if (this.isTranslatingOutgoing) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.translateComposerNow({ sendAfter: true });
  }

  startObserver() {
    if (this.observer) this.observer.disconnect();
    this.observer = new MutationObserver(() => this.scheduleScan());
    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  watchChannelChanges() {
    this.channelTimer = setInterval(() => {
      const next = this.getChannelKey();
      if (next !== this.currentChannelKey) {
        this.currentChannelKey = next;
        this.config = {
          ...this.DEFAULT_CONFIG,
          ...(this.allConfigs[this.currentChannelKey] || {})
        };
        this.updateUI();
        this.reapplyTranslations();
      }
    }, 600);
  }

  createUI() {
    document.getElementById(this.UI_ID)?.remove();
    const root = document.createElement("div");
    root.id = this.UI_ID;

    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "dat-chip";
    chip.innerHTML = `<span class="dat-dot"></span><span class="dat-chip-label">Tradutor</span>`;
    chip.addEventListener("click", () => {
      this.panelOpen = !this.panelOpen;
      BdApi.Data.save(this.PLUGIN_NAME, "panelOpen", this.panelOpen);
      this.updateUI();
    });

    const opts = this.LANGUAGES.map((l) => `<option value="${l.code}">${l.label}</option>`).join("");
    const panel = document.createElement("div");
    panel.className = "dat-panel";
    panel.innerHTML = `
      <div class="dat-panel-header">
        <strong>Discord Translator</strong>
        <button type="button" class="dat-close-btn">✕</button>
      </div>
      <label class="dat-row dat-switch-row">
        <span>Ativar neste chat</span>
        <input type="checkbox" class="dat-input-enabled" />
      </label>
      <div class="dat-row">
        <span class="dat-label">Meu idioma</span>
        <select class="dat-select dat-input-mylang">${opts}</select>
      </div>
      <div class="dat-row">
        <span class="dat-label">Idioma do contato</span>
        <select class="dat-select dat-input-theirlang">${opts}</select>
      </div>
      <div class="dat-row">
        <span class="dat-label">Exibir recebidas</span>
        <select class="dat-select dat-input-mode">
          <option value="below">Abaixo do original</option>
          <option value="replace">Substituir texto</option>
        </select>
      </div>
      <label class="dat-row dat-switch-row">
        <span>Traduzir ao enviar (Enter)</span>
        <input type="checkbox" class="dat-input-autosend" />
      </label>
      <label class="dat-row dat-switch-row">
        <span>Traduzir recebidas</span>
        <input type="checkbox" class="dat-input-autoreceive" />
      </label>
      <button type="button" class="dat-action-btn dat-btn-preview">Traduzir rascunho (Alt+T)</button>
      <div class="dat-hint">Comece com <code>//</code> para enviar sem traduzir. Salvo por conversa.</div>
    `;

    panel.querySelector(".dat-close-btn").addEventListener("click", () => {
      this.panelOpen = false;
      BdApi.Data.save(this.PLUGIN_NAME, "panelOpen", false);
      this.updateUI();
    });
    panel.querySelector(".dat-input-enabled").addEventListener("change", (e) => {
      this.saveChannelConfig({ enabled: e.target.checked });
      this.showToast(e.target.checked ? "Tradutor ATIVADO neste chat" : "Tradutor DESATIVADO");
    });
    panel.querySelector(".dat-input-mylang").addEventListener("change", (e) => {
      this.saveChannelConfig({ myLang: e.target.value });
    });
    panel.querySelector(".dat-input-theirlang").addEventListener("change", (e) => {
      this.saveChannelConfig({ theirLang: e.target.value });
    });
    panel.querySelector(".dat-input-mode").addEventListener("change", (e) => {
      this.saveChannelConfig({ displayMode: e.target.value });
    });
    panel.querySelector(".dat-input-autosend").addEventListener("change", (e) => {
      this.saveChannelConfig({ autoSend: e.target.checked });
    });
    panel.querySelector(".dat-input-autoreceive").addEventListener("change", (e) => {
      this.saveChannelConfig({ autoReceive: e.target.checked });
    });
    panel.querySelector(".dat-btn-preview").addEventListener("click", () => {
      this.translateComposerNow({ sendAfter: false });
    });

    root.appendChild(chip);
    root.appendChild(panel);
    document.body.appendChild(root);
    this.uiRoot = root;
    this.updateUI();
  }

  updateUI() {
    if (!this.uiRoot) return;
    const chip = this.uiRoot.querySelector(".dat-chip");
    const label = this.uiRoot.querySelector(".dat-chip-label");
    const panel = this.uiRoot.querySelector(".dat-panel");

    chip.classList.toggle("dat-active", this.config.enabled);
    label.textContent = this.config.enabled
      ? `${this.config.myLang.toUpperCase()} ⇄ ${this.config.theirLang.toUpperCase()}`
      : "Tradutor OFF";

    panel.classList.toggle("dat-open", this.panelOpen);
    panel.querySelector(".dat-input-enabled").checked = this.config.enabled;
    panel.querySelector(".dat-input-mylang").value = this.config.myLang;
    panel.querySelector(".dat-input-theirlang").value = this.config.theirLang;
    panel.querySelector(".dat-input-mode").value = this.config.displayMode;
    panel.querySelector(".dat-input-autosend").checked = this.config.autoSend;
    panel.querySelector(".dat-input-autoreceive").checked = this.config.autoReceive;
  }

  injectStyles() {
    BdApi.DOM.addStyle(
      this.STYLE_ID,
      `
      #dat-floating-root {
        position: fixed; top: 56px; right: 20px; z-index: 99999;
        font-family: "gg sans", "Noto Sans", "Segoe UI", system-ui, sans-serif;
        display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      }
      .dat-chip {
        display: inline-flex; align-items: center; gap: 7px;
        background: #2b2d31; color: #dbdee1; border: 1px solid #3f4147;
        border-radius: 999px; padding: 6px 12px; font-size: 12px; font-weight: 600;
        cursor: pointer; box-shadow: 0 4px 12px rgba(0,0,0,0.35);
      }
      .dat-chip:hover { background: #35373c; border-color: #5865f2; }
      .dat-chip.dat-active { background: #1f2a24; border-color: #23a55a; color: #f2f3f5; }
      .dat-dot { width: 8px; height: 8px; border-radius: 50%; background: #80848e; }
      .dat-chip.dat-active .dat-dot { background: #23a55a; box-shadow: 0 0 6px #23a55a; }
      .dat-panel {
        display: none; width: 268px; background: #2b2d31; color: #dbdee1;
        border: 1px solid #3f4147; border-radius: 10px; padding: 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.45); flex-direction: column; gap: 9px;
      }
      .dat-panel.dat-open { display: flex; }
      .dat-panel-header {
        display: flex; align-items: center; justify-content: space-between;
        font-size: 13px; color: #f2f3f5; padding-bottom: 6px; border-bottom: 1px solid #3f4147;
      }
      .dat-close-btn { background: transparent; border: none; color: #949ba4; cursor: pointer; font-size: 13px; }
      .dat-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
      .dat-switch-row { cursor: pointer; }
      .dat-switch-row input { accent-color: #5865f2; width: 15px; height: 15px; cursor: pointer; }
      .dat-label { color: #b5bac1; }
      .dat-select { background: #1e1f22; color: #f2f3f5; border: 1px solid #3f4147; border-radius: 5px; padding: 4px 6px; font-size: 12px; }
      .dat-action-btn {
        background: #5865f2; color: #fff; border: none; border-radius: 6px;
        padding: 7px 10px; font-size: 12px; font-weight: 600; cursor: pointer;
      }
      .dat-action-btn:hover { background: #4752c4; }
      .dat-hint { font-size: 11px; color: #949ba4; line-height: 1.35; }
      .dat-hint code { background: #1e1f22; color: #f2f3f5; padding: 1px 4px; border-radius: 3px; }
      .dat-translation-box {
        display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px;
        margin-top: 3px; padding: 4px 8px; border-left: 3px solid #5865f2;
        background: rgba(88,101,242,0.08); border-radius: 0 5px 5px 0;
        font-size: 0.92em; line-height: 1.35; color: #dbdee1;
      }
      .dat-translation-badge {
        font-size: 10px; font-weight: 700; color: #949cf7;
        background: rgba(88,101,242,0.18); padding: 1px 5px; border-radius: 4px;
      }
      .dat-translation-text { color: #e3e5e8; word-break: break-word; }
      .dat-original-hidden { display: none !important; }
      .dat-toggle-original {
        background: transparent; border: 1px solid #4e5058; color: #b5bac1;
        font-size: 10px; padding: 1px 6px; border-radius: 4px; cursor: pointer; margin-left: auto;
      }
      .dat-composer-translating { outline: 1px solid #5865f2 !important; border-radius: 6px; }
      `
    );
  }
};
