-- Tlumacz Messenger — image/file support (idempotentny)

-- ============================================================
-- 1. Rozszerzenie message_type o 'image'
-- ============================================================

ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_message_type_check;
ALTER TABLE public.messages ADD CONSTRAINT messages_message_type_check
  CHECK (message_type IN ('text', 'voice', 'image'));

-- ============================================================
-- 2. Nowa kolumna na sciezke pliku (obrazy, PDF, etc.)
-- ============================================================

ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS file_path text;

-- ============================================================
-- 3. Bucket na pliki czatu (bez auto-delete, w odroznieniu od voice-messages)
-- ============================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('chat-files', 'chat-files', false)
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- 4. RLS: wlasciciel czyta pliki swoich kontaktow
-- ============================================================

DROP POLICY IF EXISTS chat_files_read_owner ON storage.objects;
CREATE POLICY chat_files_read_owner ON storage.objects FOR SELECT USING (
  bucket_id = 'chat-files'
  AND split_part(name, '/', 1) IN (
    SELECT id::text FROM public.contacts WHERE owner_id = auth.uid()
  )
);
