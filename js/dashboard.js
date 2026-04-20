import { supabase, requireOwnerSession } from "./supabase.js";
import { LANGS } from "./config.js";

const $ = (id) => document.getElementById(id);

let settings = { display_name: "", language: "pl" };
let contacts = [];

const session = await requireOwnerSession();
if (!session) throw new Error("no session");

function timeFormat(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString("pl-PL", { hour: "2-digit", minute: "2-digit" });
  const diff = (now - d) / (1000 * 60 * 60 * 24);
  if (diff < 7) return d.toLocaleDateString("pl-PL", { weekday: "short" });
  return d.toLocaleDateString("pl-PL", { day: "2-digit", month: "2-digit" });
}

function initials(name) {
  return (name || "?").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

async function loadSettings() {
  const { data } = await supabase
    .from("owner_settings")
    .select("display_name, language")
    .eq("owner_id", session.user.id)
    .maybeSingle();
  if (data) {
    settings = data;
    $("hello").textContent = `Cześć ${data.display_name || ""}`.trim() || "Kontakty";
    $("my-info").textContent = `Twój język: ${LANGS[data.language].flag} ${LANGS[data.language].name}`;
  }
}

async function loadContacts() {
  const { data, error } = await supabase
    .from("contacts")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) { console.error(error); return; }
  contacts = data || [];

  // Load last message per contact
  const lastMessages = {};
  if (contacts.length > 0) {
    const { data: msgs } = await supabase
      .from("messages")
      .select("contact_id, original_text, translations, original_lang, created_at, read_by_owner, sender")
      .in("contact_id", contacts.map((c) => c.id))
      .order("created_at", { ascending: false })
      .limit(500);
    for (const m of msgs || []) {
      if (!lastMessages[m.contact_id]) lastMessages[m.contact_id] = { latest: m, unread: 0 };
      if (m.sender === "contact" && !m.read_by_owner) lastMessages[m.contact_id].unread++;
    }
  }

  renderContacts(lastMessages);
}

function renderContacts(lastMessages) {
  const container = $("contacts-container");
  if (contacts.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h2>Brak kontaktów</h2>
        <p>Kliknij "+ Nowy rozmówca" aby dodać pierwszą osobę</p>
      </div>`;
    return;
  }

  container.innerHTML = `<div class="contact-list">
    ${contacts.map((c) => {
      const last = lastMessages[c.id]?.latest;
      const unread = lastMessages[c.id]?.unread || 0;
      const langInfo = LANGS[c.language];
      const preview = last
        ? (last.translations?.[settings.language] || last.original_text || "")
        : (c.joined_at ? "Brak wiadomości" : "Oczekuje na dołączenie");
      return `
        <div class="contact-row ${c.status === "blocked" ? "blocked" : ""}" data-id="${c.id}">
          <div class="contact-avatar">${initials(c.name)}</div>
          <div class="contact-info">
            <div class="name">${escapeHtml(c.name)} ${c.status === "blocked" ? "🚫" : ""}</div>
            <div class="lang">${langInfo.flag} ${langInfo.name}${c.joined_at ? "" : " · jeszcze nie dołączył"}</div>
            <div class="last-msg">${escapeHtml(preview.slice(0, 80))}</div>
          </div>
          <div class="contact-meta">
            ${last ? `<div class="contact-time">${timeFormat(last.created_at)}</div>` : ""}
            ${unread ? `<div class="badge">${unread}</div>` : ""}
          </div>
        </div>`;
    }).join("")}
  </div>`;

  container.querySelectorAll(".contact-row").forEach((el) => {
    el.onclick = () => {
      location.href = `./chat.html?contact=${el.dataset.id}`;
    };
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// New contact flow
$("new-contact-btn").onclick = () => {
  $("contact-name").value = "";
  $("contact-lang").value = "es";
  $("new-contact-status").textContent = "";
  $("new-contact-modal").classList.remove("hidden");
};

$("cancel-new-contact").onclick = () => $("new-contact-modal").classList.add("hidden");

$("create-contact").onclick = async () => {
  const name = $("contact-name").value.trim();
  const language = $("contact-lang").value;
  if (!name) { $("new-contact-status").textContent = "Wpisz imię"; $("new-contact-status").className = "status error"; return; }
  $("new-contact-status").textContent = "Tworzenie...";
  $("new-contact-status").className = "status";
  const { data, error } = await supabase
    .from("contacts")
    .insert({ owner_id: session.user.id, name, language })
    .select()
    .single();
  if (error) {
    $("new-contact-status").textContent = "Błąd: " + error.message;
    $("new-contact-status").className = "status error";
    return;
  }
  $("new-contact-modal").classList.add("hidden");
  showInviteLink(data.invite_token);
  loadContacts();
};

function showInviteLink(token) {
  const base = location.href.replace(/\/dashboard\.html.*$/, "");
  const url = `${base}/invite.html?token=${encodeURIComponent(token)}`;
  $("invite-link").textContent = url;
  $("invite-modal").classList.remove("hidden");
}

$("close-invite").onclick = () => $("invite-modal").classList.add("hidden");

$("copy-link").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("invite-link").textContent);
    $("copy-link").textContent = "✓ Skopiowano";
    setTimeout(() => { $("copy-link").textContent = "📋 Skopiuj link"; }, 1500);
  } catch {
    alert("Skopiuj ręcznie: " + $("invite-link").textContent);
  }
};

$("logout-btn").onclick = async () => {
  if (!confirm("Wylogować?")) return;
  await supabase.auth.signOut();
  location.href = "./index.html";
};

$("settings-btn").onclick = () => {
  $("set-name").value = settings.display_name || "";
  $("set-lang").value = settings.language || "pl";
  $("settings-modal").classList.remove("hidden");
};

$("close-settings").onclick = () => $("settings-modal").classList.add("hidden");

$("save-settings").onclick = async () => {
  const display_name = $("set-name").value.trim();
  const language = $("set-lang").value;
  const { error } = await supabase
    .from("owner_settings")
    .upsert({ owner_id: session.user.id, display_name, language });
  if (error) { alert("Błąd: " + error.message); return; }
  settings = { display_name, language };
  $("settings-modal").classList.add("hidden");
  loadSettings();
  loadContacts();
};

// Realtime: refresh on new message
supabase
  .channel("dashboard-messages")
  .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, () => {
    loadContacts();
  })
  .subscribe();

await loadSettings();
await loadContacts();
