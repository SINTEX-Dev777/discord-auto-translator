// popup.js - Controle rápido da aba atual do Discord Web

const statusEl = document.getElementById("status");
const controlsEl = document.getElementById("controls");
const enabledEl = document.getElementById("enabled");
const myLangEl = document.getElementById("myLang");
const theirLangEl = document.getElementById("theirLang");
const autoSendEl = document.getElementById("autoSend");
const autoReceiveEl = document.getElementById("autoReceive");

let activeTabId = null;

function applyState(config) {
  enabledEl.checked = Boolean(config.enabled);
  myLangEl.value = config.myLang || "pt-BR";
  theirLangEl.value = config.theirLang || "en";
  autoSendEl.checked = config.autoSend !== false;
  autoReceiveEl.checked = config.autoReceive !== false;
}

function sendUpdate(partial) {
  if (!activeTabId) return;
  chrome.tabs.sendMessage(activeTabId, { type: "UPDATE_CONFIG", partial });
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs?.[0];
  if (!tab || !tab.url || !tab.url.includes("discord.com")) {
    statusEl.textContent = "Abra o Discord Web nesta aba para configurar.";
    return;
  }

  activeTabId = tab.id;
  chrome.tabs.sendMessage(activeTabId, { type: "GET_STATE" }, (res) => {
    if (chrome.runtime.lastError || !res?.config) {
      statusEl.textContent = "Recarregue a aba do Discord (F5) para ativar.";
      return;
    }
    statusEl.textContent = `Chat atual: ${res.channelKey}`;
    controlsEl.style.display = "block";
    applyState(res.config);
  });
});

enabledEl.addEventListener("change", () => sendUpdate({ enabled: enabledEl.checked }));
myLangEl.addEventListener("change", () => sendUpdate({ myLang: myLangEl.value }));
theirLangEl.addEventListener("change", () => sendUpdate({ theirLang: theirLangEl.value }));
autoSendEl.addEventListener("change", () => sendUpdate({ autoSend: autoSendEl.checked }));
autoReceiveEl.addEventListener("change", () => sendUpdate({ autoReceive: autoReceiveEl.checked }));
