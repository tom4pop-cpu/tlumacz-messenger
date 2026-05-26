# Tłumacz Messenger — komunikator z auto-tłumaczeniem

## Cel
Mini-messenger typu WhatsApp z automatycznym tłumaczeniem AI każdej wiadomości:
- **Właściciel** loguje się (Supabase Auth, email+hasło), zarządza kontaktami.
- Każdy kontakt dostaje unikalny **invite link** (`invite.html?token=…`).
- **Znajomy** klika link → wpisuje imię → pisze do właściciela bez konta.
- Każdy pisze w swoim języku (PL/EN/ES). AI tłumaczy każdą wiadomość na wszystkie języki uczestników; UI pokazuje wersję w języku odbiorcy z możliwością podejrzenia oryginału.
- Trzy typy wiadomości: **tekst**, **głos** (Whisper → tłumaczenie → TTS, oryginał audio znika po 72 h), **obraz** (upload → on-demand OCR + tłumaczenie przez GPT-4o Vision).

## Stan
Projekt aktywny. Supabase projekt: `jyykyondlwuygymyavjq` (us-east-1).

**Stack:** vanilla JS (ESM z CDN, brak buildu) + Supabase (Postgres + Auth + Realtime + Edge Functions + Storage) + OpenAI (Whisper, GPT-4o-mini, GPT-4o Vision, TTS).
**Hosting frontu:** GitHub Pages (pliki statyczne, HTTPS).

---

## Struktura repo

### Frontend (statyczny, root repo)
- `index.html` + `js/index.js` — landing, login/signup właściciela. Po sesji redirect → `dashboard.html`.
- `dashboard.html` + `js/dashboard.js` — lista kontaktów z preview ostatniej wiadomości i licznikiem nieprzeczytanych, modal "Nowy rozmówca", modal "Ustawienia" (imię, język), generowanie invite linka, logout. Realtime: nasłuchuje INSERT na `messages` i odświeża listę.
- `chat.html` + `js/chat-owner.js` — widok rozmowy właściciela (`?contact=<uuid>`). Menu kontaktu: skopiuj link, blokuj/odblokuj, usuń kontakt.
- `invite.html` + `js/invite.js` — strona dołączenia znajomego (`?token=<invite_token>`). Weryfikuje token przez `join` Edge Function, pokazuje powitanie, prosi o imię, zapisuje info w `localStorage`, redirect → `c.html`.
- `c.html` + `js/chat-contact.js` — widok rozmowy znajomego (`?token=<invite_token>`). Identyczna logika UI jak chat właściciela (poprzez `ChatUI`), ale każde wywołanie idzie przez Edge Function z nagłówkiem `x-invite-token` (znajomy nie ma JWT).
- `js/chat-ui.js` — klasa `ChatUI` współdzielona przez `chat-owner.js` i `chat-contact.js`. Renderuje wiadomości (tekst/voice/image), composer (input + 🎙 push-to-talk + 📎 attach), optimistic UI (pending → confirmed/failed), lightbox, lazy-loading signed URLs dla obrazów, recorder (`MediaRecorder` z fallbackiem `audio/mp4` ↔ `audio/webm`).
- `js/image-compress.js` — `compressImage(file, {maxDim, quality})`: skaluje Canvas API i kompresuje do JPEG; pliki nie-obrazowe zwraca bez zmian.
- `js/config.js` — `SUPABASE_URL`, `SUPABASE_ANON_KEY`, mapa `LANGS` (pl/en/es: nazwa, flaga, prompt Whisper, kod TTS). **Anon key jest publiczny** — bezpieczeństwo egzekwowane przez RLS + walidację w Edge Functions.
- `js/supabase.js` — `supabase` client, `requireOwnerSession()` (redirect → `index.html` jeśli brak sesji), `callFunction()`/`callFunctionMultipart()` (POST do `/functions/v1/<name>` z JWT właściciela lub anon key).
- `css/common.css` — jeden globalny stylesheet, dark theme, iOS-safe areas. Wszystkie strony linkują z `?v=N` cache-busterem (`v=3`, `v=4` na widokach chat).

### Backend (Supabase)
- `supabase/migrations/001_init.sql` — tabele, RLS, realtime publication, storage bucket `voice-messages`, pg_cron job `cleanup_expired_audio` (co godzinę kasuje audio >72 h), trigger `handle_new_user` (tworzy `owner_settings` po signup). **Idempotentny — można uruchamiać wielokrotnie.**
- `supabase/migrations/002_image_support.sql` — `messages.message_type` rozszerzone o `'image'`, kolumna `file_path`, bucket `chat-files`.
- `supabase/functions/` — kanoniczna wersja Edge Functions z folderem `_shared/` (`cors.ts`, `auth.ts`). Tu są źródła do czytania / edycji.
- `supabase/functions-inline/` — **deployment-ready** wersja: każda funkcja w jednym pliku z inline'owanym kodem `_shared`. Powstała, bo dashboard Supabase nie obsługuje łatwego uploadu plików shared. **Po zmianie w `functions/<name>/index.ts` trzeba zsynchronizować odpowiadający plik w `functions-inline/<name>/index.ts` — inaczej deploy będzie miał stary kod.**

### Dokumentacja
- `README.md` — krótki opis i wskazanie SETUP.md.
- `SETUP.md` — krok-po-kroku setup w panelu Supabase (SQL Editor → secrets → deploy Edge Functions z `functions-inline/`, Verify JWT = OFF).
- `.gitignore` — `.DS_Store`, `*.log`, `.env*`, `node_modules/`, `.claude/`.

---

## Schemat bazy (Postgres)

```
contacts        — id, owner_id (→ auth.users), name, language (pl/en/es),
                  invite_token (unique, base64 18B), status (active/blocked),
                  joined_at, created_at
messages        — id, contact_id (→ contacts), sender (owner/contact),
                  message_type (text/voice/image), original_lang, original_text,
                  translations (jsonb {lang: text, …}),
                  audio_path, audio_expires_at (72 h dla voice),
                  file_path (dla image),
                  read_by_owner, read_by_contact, created_at
owner_settings  — owner_id (PK → auth.users), language, display_name
```

**RLS:**
- `contacts`, `messages`, `owner_settings` — owner widzi tylko swoje (`owner_id = auth.uid()`).
- Znajomy **nie używa RLS** — chodzi wyłącznie przez Edge Functions, które używają service role i same walidują invite token.

**Realtime publication** zawiera `public.messages` — INSERT-y wyzwalają subskrypcje na froncie.

**Storage buckety (oba private):**
- `voice-messages/<contact_id>/<uuid>.<ext>` — głosówki, auto-delete po 72 h (`cleanup_expired_audio` przez pg_cron).
- `chat-files/<contact_id>/<uuid>.<ext>` — obrazy/pliki, bez TTL.

---

## Edge Functions

Każda zwraca CORS headers (`Access-Control-Allow-Headers` zawiera `x-invite-token`). Wszystkie są deployowane z **Verify JWT = OFF** — autoryzację robi `resolveCaller()`.

`_shared/auth.ts` — `resolveCaller(req)` zwraca jedną z trzech wartości:
- `{ kind: "owner", userId, contactIds }` — jeśli `Authorization: Bearer <user_jwt>` weryfikuje się przez `auth.getUser()`.
- `{ kind: "contact", contactId, ownerId, language }` — jeśli nagłówek `x-invite-token` matchuje `contacts.invite_token` (status = active).
- `{ kind: "anon" }` — fallback.

| Funkcja | Auth | Co robi |
|---|---|---|
| `join` | publiczna | Walidacja invite tokena. Zwraca `{contact_id, name, language, owner_name, owner_language}`. Pierwszy raz ustawia `joined_at`. Zablokowany kontakt → 403 z `{blocked: true}`. |
| `translate` | owner ∨ contact | GPT-4o-mini, `response_format: json_object`. Tłumaczy `text` z `source_lang` na wszystkie pozostałe języki uczestników + zawsze pl/en/es. Wstawia rekord do `messages`. Jeśli `message_type === "voice"` i jest `audio_path`, ustawia `audio_expires_at = now + 72h`. |
| `transcribe` | owner ∨ contact | Multipart: `file`, `language`, `contact_id`. Uploaduje plik do `voice-messages/<contact_id>/<uuid>.<ext>`, woła Whisper-1 z language hint + prompt z `WHISPER_PROMPTS`. Zwraca `{text, audio_path}`. Klient potem woła `translate` z tym tekstem. |
| `tts` | owner ∨ contact | OpenAI `tts-1` model, voice `nova`, output `mp3`. Zwraca surowe audio z `Content-Type: audio/mpeg`. |
| `upload-image` | owner ∨ contact | Multipart: `file` (max 5 MB), `contact_id`. Uploaduje do `chat-files/<contact_id>/<uuid>.<ext>`, wstawia rekord z `message_type: "image"`, `translations: {}` (pusty — OCR robi się on-demand). |
| `translate-image` | owner ∨ contact | Pobiera obraz z Storage (service role), base64 → GPT-4o Vision (`detail: "high"`), prosi o `{detected, original_text, original_lang, translations}`. Aktualizuje rekord. Jeśli wcześniej już przetłumaczone — zwraca z cache. |
| `messages` | **tylko contact** | Endpoint API dla znajomego (bez JWT). Akcje (przez `action` w body): `signed_audio_url`, `signed_file_url` (sprawdza prefix `<contactId>/`), `mark_read`. Brak akcji = lista 200 ostatnich wiadomości. Path traversal zablokowany przez prefix check. |

---

## Flowy danych

**Tekst (owner lub contact):**
`composer → ChatUI.onSendText → translate (Edge) → INSERT messages → Realtime → ChatUI.addMessage`

Optimistic UI: `addOptimisticMessage(text)` dodaje bubble z tempId; gdy realtime przynosi prawdziwy rekord, `addMessage` matchuje po (sender + text + ±30 s) i usuwa tempa. Błąd → `markPendingFailed`.

**Głos:**
`MediaRecorder → blob → transcribe (Whisper + upload audio) → translate (z message_type: "voice", audio_path) → INSERT → Realtime`

Po 72 h `cleanup_expired_audio()` kasuje obiekt w buckecie i zeruje `audio_path` w rekordzie. Tekst i tłumaczenia zostają.

**Obraz:**
`compressImage (Canvas, JPEG, max 1200 px) → upload-image (multipart) → INSERT z translations: {} → Realtime`

Tłumaczenie nie jest automatyczne. UI w `chat-ui.js` pokazuje przycisk **"Przetłumacz zdjęcie"**, kliknięcie → `translate-image` → GPT-4o Vision → UPDATE rekordu i re-render bubble. Powtórne kliknięcie zwraca z cache.

**Realtime:**
- Owner subskrybuje `postgres_changes` z filtrem `contact_id=eq.<id>` przez authenticated client (RLS pozwala bo `auth.uid()`).
- Contact próbuje subskrybować jako anon (`{config: {private: false}}`). Jeśli realtime jest zablokowany dla anon → fallback **polling co 3 s** przez `messages` Edge Function.

**Signed URLs dla obrazów/audio:**
- Owner: bezpośrednio przez `supabase.storage.createSignedUrl(...)` (RLS na bucketach pozwala).
- Contact: przez `messages` Edge Function (`action: "signed_file_url"` / `signed_audio_url`), która waliduje prefix `<contactId>/`.

`ChatUI._resolveFileUrl` cache'uje URL-e przez 50 min (signed URLs ważne 1 h).

---

## Deployment

**Frontend:** push na main → GitHub Pages serwuje statyki. Nie ma buildu.

**Backend:**
1. Zmiany SQL — wklej `supabase/migrations/00X_*.sql` do **SQL Editor** w dashboardzie (idempotentne).
2. Zmiany Edge Function:
   - Edytuj `supabase/functions/<name>/index.ts` (i `_shared/*` jeśli trzeba).
   - **Zsynchronizuj** `supabase/functions-inline/<name>/index.ts` — wklej całość w jednym pliku z inline'owanym `cors`/`auth`.
   - W Supabase Dashboard → Edge Functions → wybierz funkcję → wklej z `functions-inline/<name>/index.ts` → Deploy.
   - Verify JWT = OFF.
3. Sekret `OPENAI_API_KEY` musi być ustawiony w Project Settings → Edge Functions → Secrets.

**Cache-busting CSS/JS:** strony i moduły JS są linkowane z `?v=N`. Po zmianie w `css/common.css` lub `js/chat-ui.js` itp. bumpnij `v=` we wszystkich miejscach, gdzie plik jest ładowany, żeby wymusić reload na klientach.

---

## Konwencje kodu

- **Brak buildu**, brak `package.json`. Wszystkie zależności runtime przez `https://esm.sh/...` (frontend) lub Deno (`https://esm.sh/@supabase/supabase-js@2` w Edge Functions).
- **ESM modules**: `<script type="module">`, każdy `js/*.js` importuje swoje zależności.
- **`$ = id => document.getElementById(id)`** — wszędzie. Bez frameworka, bez templatingu — `innerHTML` z `escapeHtml()` lub `document.createElement`.
- **Język UI: polski** (komunikaty, labelki, błędy). Komentarze w kodzie też po polsku w nowszych partiach, mieszane.
- **Komunikacja z Edge Functions:** zawsze przez helper (`callFunction`/`callFunctionMultipart` dla ownera; lokalny `call`/`callRaw` w `chat-contact.js` dla znajomego z `x-invite-token`).
- **Service role** używana tylko w Edge Functions (`adminClient()` w `_shared/auth.ts`). Nigdy w `js/`.
- **OpenAI key** wyłącznie w secrets Supabase, nigdy w kodzie ani w repo.
- **Trzy języki na sztywno** (pl/en/es) — w SQL CHECK, w `LANGS` w `config.js`, w promptach. Dodanie kolejnego wymaga zmian w obu miejscach.
- **Brak testów, brak lintera, brak CI.** Smoke-test ręcznie: rejestracja → utwórz kontakt → otwórz invite link w drugiej przeglądarce → wymień tekst/głos/obraz w obie strony.

---

## Gotchas dla AI asystenta

- **Edytujesz Edge Function?** Zmień `supabase/functions/<name>/index.ts` **i** `supabase/functions-inline/<name>/index.ts`. Tylko ten drugi trafia na produkcję (deploy przez dashboard). Jeśli pominiesz sync — wdrożenie nie zadziała.
- **Edytujesz `css/common.css` albo wspólny moduł JS?** Bumpnij `?v=N` w `<link>` / `<script>` na **wszystkich** stronach, które go ładują. Inaczej użytkownicy zobaczą stare cache.
- **Dodajesz tabelę / kolumnę / RLS?** Wszystko w nowej migracji `supabase/migrations/00X_*.sql`, idempotentnej (`if not exists`, `drop policy if exists ... create policy ...`).
- **Tylko owner ma JWT.** Każda funkcja, która ma być dostępna dla znajomego, musi sprawdzać `caller.kind === "contact"` przez `x-invite-token` (`messages`, `translate`, `transcribe`, `tts`, `upload-image`, `translate-image`).
- **Trzy języki na sztywno** w SQL CHECK i w `LANGS`. Czwarty wymaga migracji + update'u config + promptów Whisper + UI selectów.
- **Realtime dla znajomego może nie działać** — kod ma fallback polling co 3 s, nie usuwaj go.
- **Wiadomości głosowe**: oryginał audio kasowany po 72 h przez pg_cron. Pole `audio_path` jest zerowane, więc UI musi tolerować null (już to robi: "Oryginał wygasł").
- **Obrazy nie są tłumaczone automatycznie** — wymaga kliknięcia "Przetłumacz zdjęcie" (drogi GPT-4o Vision call). Jeśli zmieniasz UI, zachowaj ten flow.
- **Brak walidacji `original_lang` z Vision** — model może zwrócić kod języka spoza pl/en/es. Aktualnie kod ufa modelowi (`messages.original_lang` ma CHECK ograniczony do pl/en/es, więc UPDATE może rzucić błąd jeśli model odpowie np. "de"). Jeśli widzisz bug — to tu.
- **Anon key w `config.js`** jest poprawnie publiczny (to publishable key), bezpieczeństwo jest na poziomie RLS + Edge Functions. Nie traktuj go jako sekret.

---

## Następne kroki (planowane)
Push notifications (email lub webpush), wiadomości grupowe, reakcje, status online/offline, ElevenLabs voice cloning, faktyczne kasowanie konta właściciela z całą historią.
