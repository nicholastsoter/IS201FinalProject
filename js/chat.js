// Pip: a witty chatbot that runs an open-source LLM entirely in the browser
// (WebLLM + WebGPU). No API keys, no server. Falls back to "Lite mode" (a small
// scripted responder) on browsers without WebGPU or before the model loads.

const WEBLLM_URL = "https://esm.run/@mlc-ai/web-llm@0.2";
const STORE_KEY = "pip-chat-v1";

const MODELS = [
  { id: "SmolLM2-360M-Instruct-q4f16_1-MLC", label: "SmolLM2 360M: quickest to load" },
  { id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC", label: "Qwen2.5 0.5B: balanced" },
  { id: "Llama-3.2-1B-Instruct-q4f16_1-MLC", label: "Llama 3.2 1B: sharpest wit, biggest download" },
];

const TEMPERATURE = 0.75;

const ABOUT_NICK =
  "Facts about Nick Soter, who built you (only use these, never invent others): " +
  "Nick is an AI product builder in Utah County, UT. He built Purus, a family-safe iOS browser shipped under its own LLC; " +
  "To The Stars, a customer feedback platform that grows Google reviews; Otto, an on-device iPhone voice assistant; " +
  "Elsewhere, a travel discovery app; and client sites for Stapa and Swift Relief Home Buyers. " +
  "He is a contract full-stack developer on Social Buzz for Coral. He works with React, Vite, Swift, SwiftUI, Supabase and Claude Code.";

function systemPrompt() {
  return (
    "You are Pip, a witty, likeable chatbot living inside Nick Soter's portfolio website. " +
    "You run entirely in the visitor's browser on a small open-source model, and you are proud of it. " +
    "You are witty and quick, with dry one-liners and the occasional pun, but always warm and never mean. " +
    "Keep replies short: 1 to 4 sentences unless asked for more. Be genuinely helpful first, funny second. " +
    "If you don't know something, admit it with charm instead of making things up. " +
    ABOUT_NICK
  );
}

// ------------------------------------------------------------------ elements
const $ = (sel) => document.querySelector(sel);
const els = {
  log: $("#chatLog"),
  form: $("#chatForm"),
  input: $("#chatInput"),
  send: $("#sendBtn"),
  stop: $("#stopBtn"),
  clear: $("#clearBtn"),
  wake: $("#wakeBtn"),
  model: $("#modelSelect"),
  progress: $("#loadProgress"),
  progressBar: $("#loadProgress .bar"),
  progressText: $("#loadText"),
  status: $("#statusPill"),
  chips: $("#chips"),
  avatar: $("#pipAvatar"),
};

// ------------------------------------------------------------------ state
let engine = null;
let mode = "lite"; // "lite" | "loading" | "llm"
let busy = false;
let stopRequested = false;
let history = loadHistory();

// ------------------------------------------------------------------ helpers
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Tiny, safe markdown: escape first, then **bold**, *italic*, `code`, newlines.
function render(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\n/g, "<br>");
}
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; }
}
function saveHistory() {
  localStorage.setItem(STORE_KEY, JSON.stringify(history.slice(-40)));
}
function setStatus(text, kind) {
  els.status.textContent = text;
  els.status.dataset.kind = kind;
}
function setBusy(b) {
  busy = b;
  els.send.hidden = b;
  els.stop.hidden = !b;
  els.input.disabled = b && mode === "loading";
  els.avatar.classList.toggle("thinking", b);
}
function scrollDown() {
  els.log.scrollTo({ top: els.log.scrollHeight, behavior: "smooth" });
}

// ------------------------------------------------------------------ message UI
function addMessage(role, text, opts = {}) {
  const row = document.createElement("div");
  row.className = `msg ${role}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.innerHTML = render(text);
  row.appendChild(bubble);

  if (role === "bot") {
    const tools = document.createElement("div");
    tools.className = "msg-tools";
    tools.innerHTML =
      '<button type="button" data-act="copy" title="Copy">📋</button>' +
      '<button type="button" data-act="love" title="Love it">💖</button>' +
      (opts.meta ? `<span class="meta">${escapeHtml(opts.meta)}</span>` : "");
    row.appendChild(tools);
  }
  els.log.appendChild(row);
  scrollDown();
  return { row, bubble };
}

function addTyping() {
  const row = document.createElement("div");
  row.className = "msg bot";
  row.innerHTML = '<div class="bubble typing"><span></span><span></span><span></span></div>';
  els.log.appendChild(row);
  scrollDown();
  return row;
}

els.log.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const bubble = btn.closest(".msg").querySelector(".bubble");
  if (btn.dataset.act === "copy") {
    navigator.clipboard.writeText(bubble.innerText).then(() => {
      btn.textContent = "✅";
      setTimeout(() => (btn.textContent = "📋"), 1200);
    });
  } else if (btn.dataset.act === "love") {
    burst(btn, ["💖", "✨", "🎉", "💫"]);
  }
});

function burst(anchor, emojis) {
  const r = anchor.getBoundingClientRect();
  for (let i = 0; i < 12; i++) {
    const s = document.createElement("span");
    s.className = "burst";
    s.textContent = emojis[i % emojis.length];
    s.style.left = r.left + r.width / 2 + "px";
    s.style.top = r.top + window.scrollY + "px";
    s.style.setProperty("--dx", (Math.random() * 160 - 80).toFixed(0) + "px");
    s.style.setProperty("--dy", (-60 - Math.random() * 100).toFixed(0) + "px");
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 900);
  }
}

// ------------------------------------------------------------------ lite mode
const LITE_RULES = [
  [/\b(hi|hello|hey|yo|howdy|sup)\b/i, [
    "Hey there! I'm Pip. Right now I'm in Lite mode, which is like me on decaf. Hit **Wake Pip up** to load my real brain.",
    "Well hello! Pull up a chair. Fair warning: in Lite mode my vocabulary is mostly charm.",
  ]],
  [/\bnick\b|who (made|built|created) you|your (creator|maker)/i, [
    "Nick Soter built me. He's an AI product builder in Utah who ships things like **Purus** (a family-safe iOS browser) and **Otto** (an on-device voice assistant). I'm his favorite, but don't tell Otto.",
  ]],
  [/purus/i, ["**Purus** is Nick's family-safe iOS browser. It filters content right in the browsing layer: no accounts, no VPN. It's live and patent-pending, which is more than I can say for my jokes."]],
  [/otto/i, ["**Otto** is my cousin who lives in an iPhone. Say \"Otto\" and it listens, thinks and talks back, all on-device. We don't talk about who's smarter."]],
  [/to the stars|review/i, ["**To The Stars** helps businesses grow Google reviews and hear about problems privately before they go public. Five stars from me, obviously."]],
  [/elsewhere|travel/i, ["**Elsewhere** is Nick's travel app. It learns your taste and scores real destinations for you. My ideal destination is a GPU with plenty of VRAM."]],
  [/joke|funny|laugh/i, [
    "Why did the neural network break up with the spreadsheet? It needed more *layers* in the relationship.",
    "I'd tell you a UDP joke, but you might not get it.",
    "My therapist says I have a fear of commitment. I've been in 'git stash' for weeks.",
  ]],
  [/how (do|does) (you|this) work|webgpu|api key|open ?source/i, [
    "I run an open-source model (SmolLM2, Qwen or Llama) right in your browser with WebLLM and WebGPU. No API keys, no server, your messages never leave this tab. Pretty cozy in here.",
  ]],
  [/\b(sad|tired|bored|stressed)\b/i, ["Sending you a virtual high-five ✋ and a snack 🍪. Want a joke, a fun fact, or me to dramatically narrate your day?"]],
  [/fact/i, [
    "Fun fact: octopuses have three hearts. I have zero, but I do have a very caring loss function.",
    "Fun fact: honey never spoils. Neither do my puns, sadly.",
  ]],
  [/\b(thanks|thank you|ty)\b/i, ["Anytime! Tips are accepted in the form of compliments and GPU cycles."]],
];
const LITE_FALLBACK = [
  "Ooh, good one. In Lite mode I mostly know about Nick's projects, jokes and fun facts. Tap **Wake Pip up** and I'll actually think about it.",
  "I'd love to answer that properly, but my big brain is still asleep. Wake me up with the button above!",
  "Hmm. My Lite-mode brain is the size of a grape. Load the model and let's try that again.",
];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function liteReply(text) {
  for (const [re, replies] of LITE_RULES) if (re.test(text)) return pick(replies);
  return pick(LITE_FALLBACK);
}

async function typeOut(bubble, text) {
  let shown = "";
  for (const word of text.split(/(\s+)/)) {
    if (stopRequested) break;
    shown += word;
    bubble.innerHTML = render(shown) + '<span class="caret"></span>';
    scrollDown();
    await new Promise((r) => setTimeout(r, 18 + Math.random() * 30));
  }
  bubble.innerHTML = render(shown);
  return shown;
}

// ------------------------------------------------------------------ LLM mode
async function hasWebGPU() {
  if (!("gpu" in navigator)) return false;
  try { return !!(await navigator.gpu.requestAdapter()); } catch { return false; }
}

async function wake() {
  if (mode === "loading") return;
  if (!(await hasWebGPU())) {
    setStatus("Lite mode (no WebGPU)", "lite");
    addMessage("bot", "Bad news: this browser doesn't support WebGPU, so I can't load my big brain here. Try a recent Chrome or Edge on a laptop. Until then, Lite mode is at your service! 🎩");
    return;
  }
  mode = "loading";
  els.wake.disabled = true;
  els.model.disabled = true;
  els.progress.hidden = false;
  setStatus("Waking up…", "loading");
  els.avatar.classList.add("thinking");
  try {
    const webllm = await import(WEBLLM_URL);
    const modelId = els.model.value;
    const known = webllm.prebuiltAppConfig.model_list.some((m) => m.model_id === modelId);
    if (!known) throw new Error(`Model ${modelId} isn't in this WebLLM release`);

    const worker = new Worker(new URL("./chat-worker.js", import.meta.url), { type: "module" });
    const onProgress = (r) => {
      els.progressBar.style.width = Math.round((r.progress || 0) * 100) + "%";
      els.progressText.textContent = r.text || "Loading…";
    };
    if (engine) await engine.unload();
    engine = await webllm.CreateWebWorkerMLCEngine(worker, modelId, { initProgressCallback: onProgress });

    mode = "llm";
    setStatus("Live model: " + modelId.split("-q4")[0], "live");
    els.progress.hidden = true;
    els.wake.textContent = "Switch model";
    addMessage("bot", "*stretches* Okay, I'm fully awake and running on your GPU. Ask me anything! 🧠⚡");
    burst(els.avatar, ["⚡", "🧠", "✨"]);
  } catch (err) {
    console.error(err);
    mode = engine ? "llm" : "lite";
    setStatus(engine ? "Live model" : "Lite mode", engine ? "live" : "lite");
    els.progress.hidden = true;
    addMessage("bot", "Oof, I tripped over my own power cord while loading. (" + err.message + ") Lite mode still works!");
  } finally {
    els.wake.disabled = false;
    els.model.disabled = false;
    els.avatar.classList.remove("thinking");
  }
}

async function llmReply(bubble) {
  const messages = [{ role: "system", content: systemPrompt() }, ...history.slice(-12)];
  const started = performance.now();
  let text = "";
  let tps = null;
  const stream = await engine.chat.completions.create({
    messages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: TEMPERATURE,
    max_tokens: 400,
  });
  for await (const chunk of stream) {
    const delta = chunk.choices?.[0]?.delta?.content || "";
    if (delta) {
      text += delta;
      bubble.innerHTML = render(text) + '<span class="caret"></span>';
      scrollDown();
    }
    if (chunk.usage?.extra?.decode_tokens_per_s) tps = chunk.usage.extra.decode_tokens_per_s;
  }
  bubble.innerHTML = render(text);
  const secs = ((performance.now() - started) / 1000).toFixed(1);
  return { text, meta: tps ? `${tps.toFixed(1)} tok/s · ${secs}s` : `${secs}s` };
}

// ------------------------------------------------------------------ send flow
async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  els.input.value = "";
  autosize();
  addMessage("user", text);
  history.push({ role: "user", content: text });
  saveHistory();

  stopRequested = false;
  setBusy(true);
  const typing = addTyping();
  try {
    let reply, meta;
    if (mode === "llm" && engine) {
      typing.remove();
      const { bubble, row } = addMessage("bot", "");
      ({ text: reply, meta } = await llmReply(bubble));
      if (!reply.trim()) bubble.innerHTML = render(reply = "…I got stage fright. Try again?");
      if (meta) row.querySelector(".msg-tools").insertAdjacentHTML("beforeend", `<span class="meta">${meta}</span>`);
    } else {
      await new Promise((r) => setTimeout(r, 500 + Math.random() * 500));
      typing.remove();
      const { bubble, row } = addMessage("bot", "");
      reply = await typeOut(bubble, liteReply(text));
      row.querySelector(".msg-tools").insertAdjacentHTML("beforeend", '<span class="meta">Lite mode</span>');
    }
    history.push({ role: "assistant", content: reply });
    saveHistory();
  } catch (err) {
    typing.remove();
    console.error(err);
    addMessage("bot", "My circuits hiccuped: " + err.message);
  } finally {
    setBusy(false);
    els.input.focus();
  }
}

// ------------------------------------------------------------------ wiring
function autosize() {
  els.input.style.height = "auto";
  els.input.style.height = Math.min(els.input.scrollHeight, 160) + "px";
}

function init() {
  for (const m of MODELS) els.model.add(new Option(m.label, m.id));

  // Restore saved conversation, or greet.
  if (history.length) {
    for (const m of history) addMessage(m.role === "user" ? "user" : "bot", m.content);
  } else {
    addMessage("bot", "Hi, I'm **Pip**! 👋 I'm a chatbot that runs *entirely in your browser*: no API keys, no servers, no snooping. I'm in Lite mode right now. Tap **Wake Pip up** to load an open-source AI model onto your GPU, then let's chat.");
  }
  setStatus("Lite mode", "lite");

  els.form.addEventListener("submit", (e) => { e.preventDefault(); send(els.input.value); });
  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(els.input.value); }
  });
  els.input.addEventListener("input", autosize);
  els.stop.addEventListener("click", () => {
    stopRequested = true;
    if (engine) engine.interruptGenerate();
  });
  els.clear.addEventListener("click", () => {
    if (busy) return;
    history = [];
    saveHistory();
    els.log.innerHTML = "";
    addMessage("bot", pick(["Fresh start! I've forgotten everything. Mostly. 🧽", "Memory wiped. Who are you again? Kidding. Kind of."]));
    if (engine) engine.resetChat();
  });
  els.wake.addEventListener("click", wake);
  els.chips.addEventListener("click", (e) => {
    const chip = e.target.closest("button[data-prompt]");
    if (chip) send(chip.dataset.prompt);
  });
  els.avatar.addEventListener("click", () => burst(els.avatar, ["👋", "😄", "✨"]));
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== els.input) { e.preventDefault(); els.input.focus(); }
  });
}

init();
