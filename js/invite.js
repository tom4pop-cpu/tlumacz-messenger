import { SUPABASE_URL, SUPABASE_ANON_KEY, LANGS } from "./config.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const token = params.get("token");

if (!token) {
  showError("Brak tokenu", "Ten link jest niekompletny. Poproś właściciela o nowy link.");
  throw new Error();
}

async function verifyToken() {
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/join`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify({ token }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    if (err.blocked) {
      showError("Dostęp odebrany", "Właściciel zablokował ten link. Poproś o nowy.");
    } else {
      showError("Nieprawidłowy link", "Link nie jest już aktywny. Poproś o nowy.");
    }
    throw new Error();
  }
  return resp.json();
}

function showError(title, text) {
  $("welcome").textContent = "";
  $("join-card").classList.add("hidden");
  $("error-card").classList.remove("hidden");
  $("error-title").textContent = title;
  $("error-text").textContent = text;
}

const info = await verifyToken();

// Save token & info to localStorage so next visit skips this screen
localStorage.setItem(`invite_${token}_info`, JSON.stringify(info));

$("welcome").textContent = `Zaproszenie od ${info.owner_name}`;
$("greeting").textContent = `Cześć ${info.name}!`;
const ownerLangInfo = LANGS[info.owner_language];
const myLangInfo = LANGS[info.language];
$("intro").textContent = `${info.owner_name} zaprasza Cię do rozmowy. Ty piszesz po: ${myLangInfo.flag} ${myLangInfo.name}. ${info.owner_name} pisze po: ${ownerLangInfo.flag} ${ownerLangInfo.name}. Wiadomości będą tłumaczone automatycznie przez AI.`;
$("my-name").value = info.name;
$("join-card").classList.remove("hidden");

$("join-btn").onclick = () => {
  const name = $("my-name").value.trim();
  if (name && name !== info.name) {
    localStorage.setItem(`invite_${token}_name`, name);
  }
  location.href = `./c.html?token=${encodeURIComponent(token)}`;
};
