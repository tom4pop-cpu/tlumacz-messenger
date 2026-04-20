import { supabase } from "./supabase.js";

let mode = "login";

const $ = (id) => document.getElementById(id);

function setStatus(msg, type = "") {
  const el = $("status");
  el.textContent = msg;
  el.className = "status" + (type ? " " + type : "");
}

function render() {
  $("mode-title").textContent = mode === "login" ? "Zaloguj się" : "Zarejestruj się";
  $("submit-btn").textContent = mode === "login" ? "Zaloguj" : "Zarejestruj";
  $("toggle-mode").textContent =
    mode === "login" ? "Nie mam konta — zarejestruj mnie" : "Mam konto — zaloguj mnie";
  $("name-field").style.display = mode === "signup" ? "" : "none";
  $("lang-field").style.display = mode === "signup" ? "" : "none";
  $("password").setAttribute("autocomplete", mode === "login" ? "current-password" : "new-password");
}

$("toggle-mode").onclick = () => {
  mode = mode === "login" ? "signup" : "login";
  setStatus("");
  render();
};

$("submit-btn").onclick = async () => {
  const email = $("email").value.trim();
  const password = $("password").value;
  if (!email || !password) {
    setStatus("Wpisz email i hasło", "error");
    return;
  }
  setStatus(mode === "login" ? "Logowanie..." : "Tworzenie konta...");

  if (mode === "signup") {
    const displayName = $("display-name").value.trim();
    const myLang = $("my-lang").value;
    if (!displayName) {
      setStatus("Wpisz swoje imię", "error");
      return;
    }
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName } },
    });
    if (error) {
      setStatus("Błąd: " + error.message, "error");
      return;
    }
    if (!data.session) {
      setStatus("Sprawdź email — wysłaliśmy link potwierdzający. Potwierdź i zaloguj się.", "success");
      mode = "login";
      render();
      return;
    }
    // Save language preference
    await supabase.from("owner_settings").upsert({
      owner_id: data.user.id,
      display_name: displayName,
      language: myLang,
    });
    location.href = "./dashboard.html";
    return;
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    setStatus("Błąd: " + error.message, "error");
    return;
  }
  location.href = "./dashboard.html";
};

(async () => {
  const { data } = await supabase.auth.getSession();
  if (data.session) location.href = "./dashboard.html";
})();

render();
