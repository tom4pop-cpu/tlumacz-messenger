# Tłumacz Messenger — komunikator z auto-tłumaczeniem

## Cel
Prawdziwy mini-messenger typu WhatsApp ale z automatycznym tłumaczeniem AI każdej wiadomości:
- Właściciel (Ty) loguje się, zarządza kontaktami, każdy kontakt ma unikalny link zapraszający
- Znajomy klika link → wpisuje imię → może pisać do Ciebie kiedykolwiek, bez konta
- Każdy pisze w swoim języku (PL/EN/ES), AI tłumaczy, odbiorca dostaje w swoim
- Wiadomości głosowe (Whisper → tłumaczenie → TTS), oryginał audio znika po 72h
- Historia rozmów trwała, blokowanie kontaktu jednym kliknięciem

## Stan
Utworzony 2026-04-20. Supabase projekt: `jyykyondlwuygymyavjq` (us-east-1).

**Stack:** vanilla JS + Supabase (Postgres + Auth + Realtime + Edge Functions + Storage) + OpenAI (Whisper + GPT-4o-mini + TTS).

**Hosting frontend:** GitHub Pages (darmowe, HTTPS).

## Architektura
- Frontend (statyczny, GitHub Pages):
  - `index.html` — landing + login/signup właściciela
  - `dashboard.html` — lista kontaktów, nowy kontakt, blokuj
  - `chat.html` — widok rozmowy właściciela (?contact=id)
  - `invite.html` — znajomy wchodzi z linkiem (?token=xxx), wpisuje imię
  - `c.html` — widok rozmowy znajomego (?token=xxx)
- Backend (Supabase):
  - `contacts` — lista zaproszonych osób, status, unikalny token
  - `messages` — tekst + translations JSONB + audio_url + expires_at
  - Storage bucket `voice-messages` z polityką 72h
  - Edge Functions: `translate`, `transcribe`, `tts`, `join`
  - Scheduled Edge Function: cleanup audio >72h

## Następne kroki
Po pierwszym MVP: push notifications (email lub webpush), wiadomości grupowe, reakcje, status "online/offline", ElevenLabs voice cloning.

## Notatki
- Klucz OpenAI trzymany tylko jako sekret w Supabase — nigdy w kodzie
- Właściciel: auth via Supabase (email+hasło)
- Znajomy: bez konta, session w localStorage + walidacja tokena przez Edge Functions
- RLS na messages tak, że właściciel widzi swoje rozmowy, znajomi tylko przez Edge Functions
