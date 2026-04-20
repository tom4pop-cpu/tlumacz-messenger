# Tłumacz Messenger

Mini-komunikator z automatycznym tłumaczeniem AI (Whisper + GPT-4o-mini + TTS).

## Jak to działa

1. **Ty (właściciel):** rejestrujesz się, tworzysz kontakty, każdy dostaje unikalny link
2. **Znajomy:** klika link → wpisuje imię → pisze do Ciebie w swoim języku, dostaje Twoje wiadomości w swoim
3. **Ty:** widzisz wszystko w swoim języku. Możesz blokować kontakty jednym kliknięciem.

Głosówki: nagranie → Whisper (transkrypcja) → GPT (tłumaczenie) → TTS (głos w języku odbiorcy). Oryginalne nagranie znika po 72h.

## Stack

- **Frontend:** vanilla JS + Supabase SDK (ESM CDN), GitHub Pages
- **Backend:** Supabase (Postgres + Auth + Realtime + Edge Functions + Storage)
- **AI:** OpenAI (Whisper, GPT-4o-mini, TTS)

## Setup

Patrz `SETUP.md` — instrukcja krok po kroku.
