// content.js - Discord Auto Translator (Discord Web)

(() => {
  if (window.__DISCORD_AUTO_TRANSLATOR_LOADED__) return;
  window.__DISCORD_AUTO_TRANSLATOR_LOADED__ = true;

  const DEFAULT_CHANNEL_CONFIG = {
    enabled: false,
    myLang: "pt-BR",       // Idioma que você escreve e lê
    theirLang: "en",       // Idioma do contato / canal
    displayMode: "below",  // "below" (abaixo da original) ou "replace" (substituir)
    autoSend: true,        // Traduzir automaticamente ao apertar Enter
    autoReceive: true      // Traduzir automaticamente mensagens recebidas
  };

  const LANGUAGES = [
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

  const STORAGE_KEY = "dat_channel_configs_v1";
  const UI_POS_KEY = "dat_widget_pos_v1";
  const PANEL_OPEN_KEY = "dat_panel_open_v1";

  let allConfigs = {};
  let currentChannelKey = getChannelKey();
  let config = { ...DEFAULT_CHANNEL_CONFIG };
  let isTranslatingOutgoing = false;
  let bypassNextEnter = false;
  let panelOpen = false;
  let uiRoot = null;
  let observer = null;
  let scanTimeout = null;
  const processingNodes = new WeakSet();
  const translatedCacheLocal = new Map();

  // Fila simples para evitar disparar dezenas de requisições simultâneas ao rolar o chat
  const queue = [];
  let activeRequests = 0;
  const MAX_CONCURRENT = 3;

  function getChannelKey() {
    const match = window.location.pathname.match(/\/channels\/([^/]+\/[^/]+)/);
    return match ? match[1] : window.location.pathname;
  }

  function normalizeBaseLang(lang) {
    if (!lang) return "";
    return String(lang).toLowerCase().split(/[-_]/)[0];
  }

  function isSameLanguage(langA, langB) {
    const a = normalizeBaseLang(langA);
    const b = normalizeBaseLang(langB);
    return Boolean(a && b && a === b);
  }

  function shouldSkipText(text) {
    if (!text) return true;
    const trimmed = text.trim();
    if (trimmed.length < 2) return true;

    // Remove URLs, menções <@123>, emojis customizados <:nome:123>, códigos inline curtos
    const stripped = trimmed
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/<a?:\w+:\d+>/g, "")
      .replace(/<[@#][!&]?\d+>/g, "")
      .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "")
      .replace(/[\s\d.,!?;:'"()\[\]{}<>@#$%^&*\-_=+/\\|`~]+/g, "");

    // Se não sobrar pelo menos 2 letras, não há texto útil para traduzir
    return stripped.length < 2;
  }

  function extractCleanMessageText(contentEl) {
    // Clona o nó para remover nosso próprio bloco de tradução se existir
    const clone = contentEl.cloneNode(true);
    clone.querySelectorAll(".dat-translation-box").forEach((el) => el.remove());
    // Ignora blocos de código grandes
    clone.querySelectorAll("pre").forEach((el) => el.remove());
    return (clone.innerText || clone.textContent || "").trim();
  }

  function requestTranslation(text, sourceLang, targetLang) {
    const cacheKey = `${sourceLang}|${targetLang}|${text}`;
    if (translatedCacheLocal.has(cacheKey)) {
      return Promise.resolve(translatedCacheLocal.get(cacheKey));
    }

    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          { type: "TRANSLATE_TEXT", text, sourceLang, targetLang },
          (response) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (!response || !response.ok) {
              reject(new Error(response?.error || "Erro desconhecido na tradução"));
              return;
            }
            translatedCacheLocal.set(cacheKey, response);
            resolve(response);
          }
        );
      } catch (err) {
        reject(err);
      }
    });
  }

  function enqueueTranslation(task) {
    queue.push(task);
    pumpQueue();
  }

  function pumpQueue() {
    while (activeRequests < MAX_CONCURRENT && queue.length > 0) {
      const task = queue.shift();
      activeRequests++;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          activeRequests--;
          pumpQueue();
        });
    }
  }

  async function loadStorage() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY, PANEL_OPEN_KEY], (data) => {
        allConfigs = data?.[STORAGE_KEY] || {};
        panelOpen = Boolean(data?.[PANEL_OPEN_KEY]);
        currentChannelKey = getChannelKey();
        config = {
          ...DEFAULT_CHANNEL_CONFIG,
          ...(allConfigs[currentChannelKey] || {})
        };
        resolve();
      });
    });
  }

  function saveChannelConfig(partial) {
    config = { ...config, ...partial };
    allConfigs[currentChannelKey] = { ...config };
    chrome.storage.local.set({ [STORAGE_KEY]: allConfigs });
    updateUI();
    reapplyTranslationsForCurrentChannel();
  }

  function showToast(text, duration = 2200) {
    if (!uiRoot) return;
    let toast = uiRoot.querySelector(".dat-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "dat-toast";
      uiRoot.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.add("dat-toast-visible");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.classList.remove("dat-toast-visible");
    }, duration);
  }

  // -------------------- Tradução de mensagens recebidas --------------------

  function clearAllInjectedTranslations() {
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

  function reapplyTranslationsForCurrentChannel() {
    clearAllInjectedTranslations();
    if (config.enabled && config.autoReceive) {
      scanVisibleMessages();
    }
  }

  function renderTranslationOnMessage(contentEl, result, originalText) {
    if (!contentEl.isConnected) return;

    // Remove tradução anterior deste elemento se existir
    const existing = contentEl.parentElement?.querySelector(
      `.dat-translation-box[data-for="${contentEl.id}"]`
    );
    if (existing) existing.remove();

    const detected = result.detectedSource || "";
    const translated = (result.translatedText || "").trim();

    // Não mostra nada se já estiver no idioma do usuário ou igual ao original
    if (
      !translated ||
      isSameLanguage(detected, config.myLang) ||
      translated.toLowerCase() === originalText.toLowerCase()
    ) {
      contentEl.dataset.datProcessed = "skipped";
      contentEl.dataset.datLang = config.myLang;
      return;
    }

    const box = document.createElement("div");
    box.className = "dat-translation-box";
    if (contentEl.id) box.dataset.for = contentEl.id;

    const badge = document.createElement("span");
    badge.className = "dat-translation-badge";
    const srcLabel = detected ? detected.toUpperCase() : "AUTO";
    badge.textContent = `${srcLabel} → ${config.myLang.toUpperCase()}`;

    const textSpan = document.createElement("span");
    textSpan.className = "dat-translation-text";
    textSpan.textContent = translated;

    box.appendChild(badge);
    box.appendChild(textSpan);

    if (config.displayMode === "replace") {
      contentEl.classList.add("dat-original-hidden");
      contentEl.dataset.datOriginalHidden = "1";

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "dat-toggle-original";
      toggleBtn.textContent = "Ver original";
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const hidden = contentEl.classList.toggle("dat-original-hidden");
        toggleBtn.textContent = hidden ? "Ver original" : "Ocultar original";
      });
      box.appendChild(toggleBtn);
    }

    contentEl.insertAdjacentElement("afterend", box);
    contentEl.dataset.datProcessed = "done";
    contentEl.dataset.datLang = config.myLang;
    contentEl.dataset.datMode = config.displayMode;
  }

  function processMessageElement(contentEl) {
    if (!config.enabled || !config.autoReceive) return;
    if (!contentEl || !contentEl.isConnected) return;
    if (processingNodes.has(contentEl)) return;

    // Se já foi processado para o mesmo canal/idioma/modo, ignora
    if (
      contentEl.dataset.datProcessed &&
      contentEl.dataset.datChannel === currentChannelKey &&
      contentEl.dataset.datLang === config.myLang &&
      contentEl.dataset.datMode === config.displayMode
    ) {
      return;
    }

    const text = extractCleanMessageText(contentEl);
    if (shouldSkipText(text)) {
      contentEl.dataset.datProcessed = "skipped";
      contentEl.dataset.datChannel = currentChannelKey;
      contentEl.dataset.datLang = config.myLang;
      return;
    }

    processingNodes.add(contentEl);
    contentEl.dataset.datChannel = currentChannelKey;
    const targetLang = config.myLang;
    const snapshotChannel = currentChannelKey;

    enqueueTranslation(async () => {
      try {
        if (!config.enabled || currentChannelKey !== snapshotChannel) return;
        const result = await requestTranslation(text, "auto", targetLang);
        if (!config.enabled || currentChannelKey !== snapshotChannel) return;
        renderTranslationOnMessage(contentEl, result, text);
      } catch (_err) {
        // Silencioso para não poluir o chat; permite tentar novamente depois
        delete contentEl.dataset.datProcessed;
      } finally {
        processingNodes.delete(contentEl);
      }
    });
  }

  function scanVisibleMessages() {
    if (!config.enabled || !config.autoReceive) return;
    const nodes = document.querySelectorAll('div[id^="message-content-"]');
    nodes.forEach((node) => processMessageElement(node));
  }

  function scheduleScan() {
    if (!config.enabled || !config.autoReceive) return;
    clearTimeout(scanTimeout);
    scanTimeout = setTimeout(scanVisibleMessages, 180);
  }

  // -------------------- Tradução de mensagens enviadas --------------------

  function findComposer() {
    return (
      document.querySelector('[role="textbox"][data-slate-editor="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]')
    );
  }

  function getComposerText(composer) {
    if (!composer) return "";
    return (composer.innerText || composer.textContent || "").replace(/\u200b/g, "").trim();
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  async function clearComposerText(composer) {
    composer.focus();
    for (let attempt = 0; attempt < 3; attempt++) {
      document.execCommand("selectAll", false, null);
      await nextFrame();
      await wait(25);

      const sel = window.getSelection();
      if (sel && sel.rangeCount === 0) {
        const range = document.createRange();
        range.selectNodeContents(composer);
        sel.removeAllRanges();
        sel.addRange(range);
        await nextFrame();
      }

      document.execCommand("delete", false, null);
      await nextFrame();
      await wait(30);

      if (getComposerText(composer).length === 0) {
        return true;
      }

      try {
        composer.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "deleteContentBackward",
            bubbles: true,
            cancelable: true
          })
        );
      } catch (_err) {}
      await nextFrame();
      await wait(30);

      if (getComposerText(composer).length === 0) {
        return true;
      }
    }
    return getComposerText(composer).length === 0;
  }

  async function replaceComposerText(composer, newText) {
    composer.focus();
    await clearComposerText(composer);

    // Garante que o Slate reconheça o texto via beforeinput/execCommand
    document.execCommand("insertText", false, newText);
    await nextFrame();
    await wait(60);

    // Se ainda não atualizou exatamente para o texto traduzido, tenta paste sintético
    if (getComposerText(composer) !== newText.trim()) {
      await clearComposerText(composer);
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", newText);
        composer.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          })
        );
      } catch (_err) {}
      await nextFrame();
      await wait(80);
    }

    return getComposerText(composer) === newText.trim();
  }

  function dispatchEnterToSend(composer) {
    bypassNextEnter = true;
    const enterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    composer.dispatchEvent(enterEvent);
    setTimeout(() => {
      bypassNextEnter = false;
    }, 100);
  }

  async function translateComposerNow({ sendAfter = false } = {}) {
    const composer = findComposer();
    if (!composer) return;

    const rawText = getComposerText(composer);
    if (!rawText) return;

    // Prefixo "//" ou "!raw " envia sem traduzir
    if (rawText.startsWith("//") || rawText.toLowerCase().startsWith("!raw ")) {
      const stripped = rawText.startsWith("//")
        ? rawText.slice(2).trimStart()
        : rawText.slice(5).trimStart();
      await replaceComposerText(composer, stripped);
      if (sendAfter) {
        await wait(40);
        dispatchEnterToSend(composer);
      }
      return;
    }

    if (shouldSkipText(rawText)) {
      if (sendAfter) dispatchEnterToSend(composer);
      return;
    }

    isTranslatingOutgoing = true;
    composer.classList.add("dat-composer-translating");
    showToast(`Traduzindo → ${config.theirLang.toUpperCase()}...`, 1600);

    try {
      const result = await requestTranslation(rawText, "auto", config.theirLang);
      const translated = (result.translatedText || "").trim();

      if (translated && !isSameLanguage(result.detectedSource, config.theirLang)) {
        const ok = await replaceComposerText(composer, translated);
        if (sendAfter) {
          if (ok) {
            await wait(120);
            // Segurança: nunca envia se ainda estiver igual ao texto original
            if (getComposerText(composer) !== rawText) {
              dispatchEnterToSend(composer);
            } else {
              showToast("Texto traduzido pronto — aperte Enter para enviar.", 2600);
            }
          } else {
            showToast("Não consegui substituir no editor. Confira e aperte Enter.", 2600);
          }
        } else {
          showToast(`Traduzido (${result.detectedSource?.toUpperCase() || "AUTO"} → ${config.theirLang.toUpperCase()})`);
        }
      } else if (sendAfter) {
        // Já está no idioma de destino, envia normalmente
        dispatchEnterToSend(composer);
      }
    } catch (err) {
      showToast("Erro ao traduzir. Enviando original?", 2600);
      console.error("[Discord Auto Translator]", err);
    } finally {
      isTranslatingOutgoing = false;
      composer.classList.remove("dat-composer-translating");
    }
  }

  function onKeyDownCapture(event) {
    // Atalho Alt+T: traduzir texto atual da caixa sem enviar (preview)
    if (event.altKey && (event.key === "t" || event.key === "T")) {
      const composer = findComposer();
      if (composer && (event.target === composer || composer.contains(event.target))) {
        event.preventDefault();
        event.stopPropagation();
        translateComposerNow({ sendAfter: false });
      }
      return;
    }

    if (bypassNextEnter) return;
    if (!config.enabled || !config.autoSend) return;
    if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    if (event.isComposing) return;

    const composer = findComposer();
    if (!composer || !(event.target === composer || composer.contains(event.target))) {
      return;
    }

    // Não interfere com menus de autocomplete do Discord (@menção, :emoji:, /comando)
    const autocompleteOpen = document.querySelector('[class*="autocomplete"]');
    if (autocompleteOpen) return;

    const text = getComposerText(composer);
    if (!text) return;

    if (isTranslatingOutgoing) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    // Intercepta o envio para traduzir antes
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    translateComposerNow({ sendAfter: true });
  }

  // -------------------- UI Flutuante dentro do Discord --------------------

  function createUI() {
    if (document.getElementById("dat-floating-root")) return;

    uiRoot = document.createElement("div");
    uiRoot.id = "dat-floating-root";

    // Botão compacto (chip)
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "dat-chip";
    toggleBtn.innerHTML = `<span class="dat-dot"></span><span class="dat-chip-label">Tradutor</span>`;
    toggleBtn.title = "Discord Auto Translator (clique para abrir configurações)";
    toggleBtn.addEventListener("click", () => {
      panelOpen = !panelOpen;
      chrome.storage.local.set({ [PANEL_OPEN_KEY]: panelOpen });
      updateUI();
    });

    // Painel de configurações por canal
    const panel = document.createElement("div");
    panel.className = "dat-panel";

    const langOptionsHtml = LANGUAGES.map(
      (l) => `<option value="${l.code}">${l.label}</option>`
    ).join("");

    panel.innerHTML = `
      <div class="dat-panel-header">
        <strong>Discord Translator</strong>
        <button type="button" class="dat-close-btn" title="Fechar">✕</button>
      </div>

      <label class="dat-row dat-switch-row">
        <span>Ativar neste chat</span>
        <input type="checkbox" class="dat-input-enabled" />
      </label>

      <div class="dat-row">
        <span class="dat-label">Meu idioma</span>
        <select class="dat-select dat-input-mylang">${langOptionsHtml}</select>
      </div>

      <div class="dat-row">
        <span class="dat-label">Idioma do contato</span>
        <select class="dat-select dat-input-theirlang">${langOptionsHtml}</select>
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

      <button type="button" class="dat-action-btn dat-btn-preview">
        Traduzir rascunho (Alt+T)
      </button>

      <div class="dat-hint">
        Dica: comece com <code>//</code> para enviar sem traduzir. Salvo por conversa.
      </div>
    `;

    panel.querySelector(".dat-close-btn").addEventListener("click", () => {
      panelOpen = false;
      chrome.storage.local.set({ [PANEL_OPEN_KEY]: false });
      updateUI();
    });

    panel.querySelector(".dat-input-enabled").addEventListener("change", (e) => {
      saveChannelConfig({ enabled: e.target.checked });
      showToast(e.target.checked ? "Tradutor ATIVADO neste chat" : "Tradutor DESATIVADO");
    });

    panel.querySelector(".dat-input-mylang").addEventListener("change", (e) => {
      saveChannelConfig({ myLang: e.target.value });
    });

    panel.querySelector(".dat-input-theirlang").addEventListener("change", (e) => {
      saveChannelConfig({ theirLang: e.target.value });
    });

    panel.querySelector(".dat-input-mode").addEventListener("change", (e) => {
      saveChannelConfig({ displayMode: e.target.value });
    });

    panel.querySelector(".dat-input-autosend").addEventListener("change", (e) => {
      saveChannelConfig({ autoSend: e.target.checked });
    });

    panel.querySelector(".dat-input-autoreceive").addEventListener("change", (e) => {
      saveChannelConfig({ autoReceive: e.target.checked });
    });

    panel.querySelector(".dat-btn-preview").addEventListener("click", () => {
      translateComposerNow({ sendAfter: false });
    });

    uiRoot.appendChild(toggleBtn);
    uiRoot.appendChild(panel);
    document.body.appendChild(uiRoot);
    updateUI();
  }

  function updateUI() {
    if (!uiRoot) return;
    const chip = uiRoot.querySelector(".dat-chip");
    const chipLabel = uiRoot.querySelector(".dat-chip-label");
    const panel = uiRoot.querySelector(".dat-panel");

    chip.classList.toggle("dat-active", config.enabled);
    chipLabel.textContent = config.enabled
      ? `${config.myLang.toUpperCase()} ⇄ ${config.theirLang.toUpperCase()}`
      : "Tradutor OFF";

    panel.classList.toggle("dat-open", panelOpen);

    panel.querySelector(".dat-input-enabled").checked = config.enabled;
    panel.querySelector(".dat-input-mylang").value = config.myLang;
    panel.querySelector(".dat-input-theirlang").value = config.theirLang;
    panel.querySelector(".dat-input-mode").value = config.displayMode;
    panel.querySelector(".dat-input-autosend").checked = config.autoSend;
    panel.querySelector(".dat-input-autoreceive").checked = config.autoReceive;
  }

  // -------------------- Monitoramento de troca de canal e novas mensagens --------------------

  function watchChannelChanges() {
    setInterval(() => {
      const nextKey = getChannelKey();
      if (nextKey !== currentChannelKey) {
        currentChannelKey = nextKey;
        config = {
          ...DEFAULT_CHANNEL_CONFIG,
          ...(allConfigs[currentChannelKey] || {})
        };
        updateUI();
        reapplyTranslationsForCurrentChannel();
      }
    }, 600);
  }

  function startObserver() {
    if (observer) observer.disconnect();
    observer = new MutationObserver(() => {
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  // Recebe comandos do popup da extensão
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;
    if (message.type === "GET_STATE") {
      sendResponse({ channelKey: currentChannelKey, config });
      return false;
    }
    if (message.type === "UPDATE_CONFIG") {
      saveChannelConfig(message.partial || {});
      sendResponse({ ok: true, config });
      return false;
    }
    return false;
  });

  async function init() {
    await loadStorage();
    createUI();
    document.addEventListener("keydown", onKeyDownCapture, true);
    startObserver();
    watchChannelChanges();
    if (config.enabled && config.autoReceive) {
      scanVisibleMessages();
    }
  }

  init();
})();
