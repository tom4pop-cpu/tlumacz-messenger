import { ChatUI, setHeader } from "./chat-ui.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY, LANGS } from "./config.js";
import { supabase } from "./supabase.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const token = params.get("token");

if (!token) {
  location.href = "./index.html";
  throw new Error();
}

async function call(name, body, isForm = false) {
  const headers = {
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
    apikey: SUPABASE_ANON_KEY,
    "x-invite-token": token,
  };
  if (!isForm) headers["Content-Type"] = "application/json";
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers,
    body: isForm ? body : JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`${name}: ${text}`);
  }
  return resp.json();
}

async function callRaw(name, body) {
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      apikey: SUPABASE_ANON_KEY,
      "x-invite-token": token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(await resp.text());
  return resp;
}

// Verify token and get info
let info;
try {
  info = await call("join", { token });
} catch (e) {
  alert("Ten link nie jest już aktywny. Poproś o nowy.");
  throw e;
}

const myLang = info.language;
const contactId = info.contact_id;

setHeader(info.owner_name, info.owner_language);
$("contact-lang").textContent = `Piszesz po: ${LANGS[myLang].flag} ${LANGS[myLang].name} · Tłumaczenie dla ${info.owner_name}: ${LANGS[info.owner_language].flag}`;

const ui = new ChatUI({
  myLang,
  myRole: "contact",
  onSendText: async (text) => {
    await call("translate", { contact_id: contactId, text, source_lang: myLang });
  },
  onSendImage: async (file) => {
    const form = new FormData();
    form.append("file", file);
    form.append("contact_id", contactId);
    await call("upload-image", form, true);
  },
  onTranslateImage: async (msg) => {
    return await call("translate-image", { message_id: msg.id });
  },
  onSendVoice: async (blob, mimeType) => {
    const ext = mimeType.includes("mp4") ? "m4a" : "webm";
    const form = new FormData();
    form.append("file", new File([blob], `voice.${ext}`, { type: mimeType }));
    form.append("language", myLang);
    form.append("contact_id", contactId);

    const tr = await call("transcribe", form, true);
    if (!tr.text) throw new Error("Nic nie usłyszałem");
    await call("translate", {
      contact_id: contactId,
      text: tr.text,
      source_lang: myLang,
      message_type: "voice",
      audio_path: tr.audio_path,
    });
  },
  onPlayTTS: async (text) => {
    const resp = await callRaw("tts", { text, voice: "nova" });
    const blob = await resp.blob();
    const audio = new Audio(URL.createObjectURL(blob));
    audio.play().catch(() => {});
  },
  onRequestAudioUrl: async (msg) => {
    if (!msg.audio_path) return null;
    const res = await call("messages", { action: "signed_audio_url", audio_path: msg.audio_path });
    return res.url || null;
  },
  onRequestFileUrl: async (msg) => {
    if (!msg.file_path) return null;
    const res = await call("messages", { action: "signed_file_url", file_path: msg.file_path });
    return res.url || null;
  },
});

async function loadMessages() {
  const { messages } = await call("messages", {});
  ui.setMessages(messages || []);
}

// Subscribe via anon to realtime (public channel keyed by contact id)
// Since contact doesn't have auth, we rely on Supabase Realtime being allowed
// without auth for our messages table. If blocked, we fall back to polling.
let subscribedOk = false;
try {
  const channel = supabase
    .channel(`contact-${contactId}`, { config: { private: false } })
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "messages", filter: `contact_id=eq.${contactId}` },
      (payload) => {
        ui.addMessage(payload.new);
      },
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") subscribedOk = true;
    });
} catch {
  subscribedOk = false;
}

// Fallback: poll every 3 seconds in case realtime is blocked for anon
setInterval(async () => {
  if (subscribedOk) return;
  try {
    const { messages } = await call("messages", {});
    ui.setMessages(messages || []);
  } catch {}
}, 3000);

await loadMessages();
