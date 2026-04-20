# Setup Tłumacz Messenger — kroki w Supabase

Masz projekt Supabase utworzony (`jyykyondlwuygymyavjq`). Teraz musisz wkleić kod backendu w jego panel. **To robisz Ty, bo to Twój projekt i Twoje sekrety.**

---

## 1. Wrzuć schemat bazy danych (1 minuta)

1. Otwórz **Supabase Dashboard** → Twój projekt → **SQL Editor** (lewa kolumna, ikonka `</>`)
2. Kliknij **"New query"**
3. Otwórz plik: `/Users/sim/Claude terminal/tlumacz-messenger/supabase/migrations/001_init.sql`
4. Skopiuj **całą zawartość** pliku i wklej do SQL Editor
5. Kliknij **"Run"** (prawy dolny róg)
6. Powinieneś zobaczyć `Success. No rows returned.` — OK.

---

## 2. Dodaj klucz OpenAI jako sekret (1 minuta)

1. W Dashboard → **Project Settings** (zębatka, lewy dolny róg) → **Edge Functions** → **Secrets**
   - Jeśli nie widzisz Secrets w Edge Functions, jest to w: **Settings** → **Edge Functions** → zakładka **Environment variables** / **Secrets**
2. Dodaj nowy sekret:
   - **Name:** `OPENAI_API_KEY`
   - **Value:** Twój **nowy** klucz OpenAI (`sk-proj-...`) — **nie ten ze starego czatu**
3. Zapisz

---

## 3. Wdroż Edge Functions (5 minut)

Supabase CLI nie jest zainstalowane, więc wrzucimy funkcje **ręcznie przez dashboard**:

1. Dashboard → **Edge Functions** (lewa kolumna, ikonka bły­ska­wicy)
2. Kliknij **"Deploy a new function"** → **"Create from editor"**

Dla **każdej** z poniższych funkcji zrób to samo — **ważne: nazwa musi się zgadzać dokładnie**:

### Funkcja 1: `translate`
- Name: `translate`
- Skopiuj zawartość pliku: `supabase/functions/translate/index.ts`
- Wklej w edytor → **Deploy function**

### Funkcja 2: `transcribe`
- Name: `transcribe`
- Zawartość: `supabase/functions/transcribe/index.ts`

### Funkcja 3: `tts`
- Name: `tts`
- Zawartość: `supabase/functions/tts/index.ts`

### Funkcja 4: `join`
- Name: `join`
- Zawartość: `supabase/functions/join/index.ts`

### Funkcja 5: `messages`
- Name: `messages`
- Zawartość: `supabase/functions/messages/index.ts`

⚠️ **Uwaga:** przy każdej funkcji jeśli edytor pyta o JWT verification, **WYŁĄCZ** ("Verify JWT" = off) — funkcje same sprawdzają token (albo JWT właściciela, albo invite token rozmówcy).

Alternatywnie w zakładce **Settings** dla każdej funkcji: **Verify JWT** → **Disabled**.

---

## 4. Dodaj jeszcze pliki wspólne dla funkcji

Edge Functions używają dwóch plików pomocniczych (`_shared/cors.ts`, `_shared/auth.ts`). Supabase dashboard nie pozwala łatwo dodać plików shared przez UI — **najprościej wkleić ich zawartość bezpośrednio w każdą funkcję**.

Dlatego przygotuję drugą wersję setupu — **dam Ci 5 gotowych jednoplikowych funkcji** z inline'owanym kodem shared. Patrz `supabase/functions-inline/`. ← **użyj tych plików**, nie folderów z `_shared`.

(Zostanie dodane automatycznie w następnym kroku konfiguracji.)

---

## 5. Zarejestruj się w apce (1 minuta)

1. Po deploy frontendu (URL będę miał za chwilę):
2. Otwórz URL → **"Zarejestruj mnie"**
3. Email + hasło + Twoje imię + Twój język (PL)
4. Zapisz hasło w menedżerze
5. Potwierdź email (w Supabase domyślnie wymagane — możesz też wyłączyć w: Settings → Authentication → Email → Confirm email = OFF jeśli chcesz szybkiego testu)
6. Gotowe — zobaczysz dashboard

---

## 6. Test

1. Na dashboardzie: **+ Nowy rozmówca** → wpisz imię np. "Test" i język "Hiszpański"
2. Dostaniesz link — otwórz go w **innej przeglądarce** (np. Chrome, lub tryb prywatny Safari)
3. Dołącz jako Test, napisz `Hola`
4. Wróć do Twojej zakładki z dashboardem → powinieneś zobaczyć wiadomość przetłumaczoną na polski
5. Odpisz po polsku → Test zobaczy po hiszpańsku
