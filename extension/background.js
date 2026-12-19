// background.js - Service worker para tradução sem CORS + cache em memória

const translationCache = new Map();
const MAX_CACHE_SIZE = 1500;

function setCache(key, value) {
  if (translationCache.size >= MAX_CACHE_SIZE) {
    const firstKey = translationCache.keys().next().value;
    translationCache.delete(firstKey);
  }
  translationCache.set(key, value);
}

function normalizeLang(lang) {
  if (!lang) return "auto";
  const lower = String(lang).toLowerCase();
  if (lower === "pt-br" || lower === "pt_br") return "pt";
  return lower;
}

async function translateWithGoogle(text, sourceLang, targetLang) {
  const sl = sourceLang || "auto";
  const tl = targetLang || "en";
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx` +
    `&sl=${encodeURIComponent(sl)}` +
    `&tl=${encodeURIComponent(tl)}` +
    `&dt=t&q=${encodeURIComponent(text)}`;

  const response = await fetch(url, { method: "GET" });
  if (!response.ok) {
    throw new Error(`Google Translate HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Resposta inválida do Google Translate");
  }

  const translatedText = data[0]
    .map((segment) => (Array.isArray(segment) ? segment[0] : ""))
    .join("")
    .trim();

  const detectedSource = typeof data[2] === "string" ? data[2] : sl;
  return { translatedText, detectedSource, provider: "google" };
}

async function translateWithMyMemory(text, sourceLang, targetLang) {
  const sl = sourceLang && sourceLang !== "auto" ? sourceLang : "en";
  const tl = targetLang || "pt-BR";
  const pair = `${sl}|${tl}`;
  const url =
    `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}` +
    `&langpair=${encodeURIComponent(pair)}`;

  const response = await fetch(url, { method: "GET" });
  if (!response.ok) {
    throw new Error(`MyMemory HTTP ${response.status}`);
  }
  const data = await response.json();
  const translatedText = data?.responseData?.translatedText?.trim();
  if (!translatedText) {
    throw new Error("Resposta vazia do MyMemory");
  }
  return { translatedText, detectedSource: sl, provider: "mymemory" };
}

async function translateText(text, sourceLang, targetLang) {
  const cleanText = (text || "").trim();
  if (!cleanText) {
    return { translatedText: "", detectedSource: sourceLang || "auto", provider: "none" };
  }

  const cacheKey = `${sourceLang || "auto"}|${targetLang}|${cleanText}`;
  if (translationCache.has(cacheKey)) {
    return { ...translationCache.get(cacheKey), cached: true };
  }

  try {
    const result = await translateWithGoogle(cleanText, sourceLang, targetLang);
    setCache(cacheKey, result);
    return result;
  } catch (googleErr) {
    // Fallback para MyMemory caso o endpoint do Google falhe temporariamente
    try {
      const fallbackResult = await translateWithMyMemory(
        cleanText,
        normalizeLang(sourceLang),
        targetLang
      );
      setCache(cacheKey, fallbackResult);
      return fallbackResult;
    } catch (fallbackErr) {
      throw new Error(
        `Falha ao traduzir (Google: ${googleErr.message}; MyMemory: ${fallbackErr.message})`
      );
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "TRANSLATE_TEXT") {
    return false;
  }

  translateText(message.text, message.sourceLang, message.targetLang)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((err) => sendResponse({ ok: false, error: err.message }));

  return true; // Mantém o canal aberto para resposta assíncrona
});
