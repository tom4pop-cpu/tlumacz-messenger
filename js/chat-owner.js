import { supabase, requireOwnerSession, callFunction, callFunctionMultipart } from "./supabase.js";
import { ChatUI, setHeader } from "./chat-ui.js";
import { LANGS, SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const contactId = params.get("contact");
if (!contactId) location.href = "./dashboard.html";

const session = await requireOwnerSession();
if (!session) throw new Error();

const { data: settings } = await supabase
  .from("owner_settings")
  .select("language, display_name")
  .eq("owner_id", session.user.id)
  .maybeSingle();

const myLang = settings?.language || "pl";

const { data: contact, error: contactErr } = await supabase
  .from("contacts")
  .select("*")
  .eq("id", contactId)
  .maybeSingle();

if (contactErr || !contact) {
  alert("Kontakt nie znaleziony");
  location.href = "./dashboard.html";
  throw new Error();
}

setHeader(contact.name, contact.language);
$("menu-name").textContent = contact.name;

const ui = new ChatUI({
  myLang,
  myRole: "owner",
  onSendText: async (text) => {
    const result = await callFunction("translate", {
      contact_id: contact.id,
      text,
      source_lang: myLang,
    });
    return result;
  },
  onSendImage: async (file) => {
    const form = new FormData();
    form.append("file", file);
    form.append("contact_id", contact.id);
    await callFunctionMultipart("upload-image", form);
  },
  onTranslateImage: async (msg) => {
    return await callFunction("translate-image", { message_id: msg.id });
  },
  onSendVoice: async (blob, mimeType) => {
    const ext = mimeType.includes("mp4") ? "m4a" : "webm";
    const form = new FormData();
    form.append("file", new File([blob], `voice.${ext}`, { type: mimeType }));
    form.append("language", myLang);
    form.append("contact_id", contact.id);

    const tr = await callFunctionMultipart("transcribe", form);
    if (!tr.text) throw new Error("Nic nie usłyszałem");
    await callFunction("translate", {
      contact_id: contact.id,
      text: tr.text,
      source_lang: myLang,
      message_type: "voice",
      audio_path: tr.audio_path,
    });
  },
  onPlayTTS: async (text) => {
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/tts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text, voice: "nova" }),
    });
    if (!resp.ok) throw new Error("TTS failed");
    const blob = await resp.blob();
    const audio = new Audio(URL.createObjectURL(blob));
    audio.play().catch(() => {});
  },
  onRequestAudioUrl: async (msg) => {
    if (!msg.audio_path) return null;
    const { data } = await supabase.storage.from("voice-messages").createSignedUrl(msg.audio_path, 3600);
    return data?.signedUrl || null;
  },
  onRequestFileUrl: async (msg) => {
    if (!msg.file_path) return null;
    const { data } = await supabase.storage.from("chat-files").createSignedUrl(msg.file_path, 3600);
    return data?.signedUrl || null;
  },
});

async function loadMessages() {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .eq("contact_id", contact.id)
    .order("created_at", { ascending: true });
  if (error) { ui.setStatus("Błąd: " + error.message, "error"); return; }
  ui.setMessages(data || []);
  // Mark all incoming as read
  await supabase
    .from("messages")
    .update({ read_by_owner: true })
    .eq("contact_id", contact.id)
    .eq("sender", "contact")
    .eq("read_by_owner", false);
}

// Realtime
supabase
  .channel(`chat-${contact.id}`)
  .on(
    "postgres_changes",
    { event: "INSERT", schema: "public", table: "messages", filter: `contact_id=eq.${contact.id}` },
    (payload) => {
      ui.addMessage(payload.new);
      if (payload.new.sender === "contact") {
        supabase.from("messages").update({ read_by_owner: true }).eq("id", payload.new.id);
      }
    },
  )
  .subscribe();

// Menu
$("menu-btn").onclick = () => $("menu-modal").classList.remove("hidden");
$("close-menu").onclick = () => $("menu-modal").classList.add("hidden");

$("copy-link-btn").onclick = async () => {
  const base = location.href.replace(/\/chat\.html.*$/, "");
  const url = `${base}/invite.html?token=${encodeURIComponent(contact.invite_token)}`;
  try {
    await navigator.clipboard.writeText(url);
    $("copy-link-btn").textContent = "✓ Skopiowano";
    setTimeout(() => { $("copy-link-btn").textContent = "📋 Skopiuj link zapraszający"; }, 1500);
  } catch {
    alert(url);
  }
};

$("block-btn").onclick = async () => {
  const next = contact.status === "blocked" ? "active" : "blocked";
  const msg = next === "blocked" ? "Zablokować? Link przestanie działać." : "Odblokować?";
  if (!confirm(msg)) return;
  await supabase.from("contacts").update({ status: next }).eq("id", contact.id);
  location.href = "./dashboard.html";
};

$("delete-btn").onclick = async () => {
  if (!confirm("Usunąć kontakt i całą rozmowę? Tej operacji nie da się cofnąć.")) return;
  await supabase.from("contacts").delete().eq("id", contact.id);
  location.href = "./dashboard.html";
};

if (contact.status === "blocked") $("block-btn").textContent = "Odblokuj kontakt";

await loadMessages();
