import { corsHeaders, handleCors } from "../_shared/cors.ts";
import { resolveCaller, adminClient } from "../_shared/auth.ts";

const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;

const WHISPER_PROMPTS: Record<string, string> = {
  pl: "Rozmowa po polsku. Cześć, dzień dobry, jak się masz? Dziękuję bardzo. Proszę powtórzyć.",
  en: "English conversation. Hello, how are you? Thank you very much. Please repeat that.",
  es: "Conversación en español. Hola, ¿cómo estás? Muchas gracias. ¿Puedes repetir, por favor?",
};

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const caller = await resolveCaller(req);
    if (caller.kind === "anon") {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const form = await req.formData();
    const file = form.get("file") as File | null;
    const lang = (form.get("language") as string) || "pl";
    const contactId = form.get("contact_id") as string | null;

    if (!file) {
      return new Response(JSON.stringify({ error: "Missing file" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Upload to storage under contact_id/timestamp.ext
    let audioPath: string | null = null;
    if (contactId) {
      const admin = adminClient();
      const { data: contact } = await admin
        .from("contacts")
        .select("id, owner_id")
        .eq("id", contactId)
        .maybeSingle();
      if (contact) {
        const ext = file.name.split(".").pop() || "webm";
        audioPath = `${contact.id}/${crypto.randomUUID()}.${ext}`;
        const arrayBuf = await file.arrayBuffer();
        const { error: upErr } = await admin.storage
          .from("voice-messages")
          .upload(audioPath, new Uint8Array(arrayBuf), {
            contentType: file.type || "audio/webm",
            cacheControl: "3600",
            upsert: false,
          });
        if (upErr) audioPath = null;
      }
    }

    // Transcribe via Whisper
    const whisperForm = new FormData();
    whisperForm.append("file", file, file.name || "audio.webm");
    whisperForm.append("model", "whisper-1");
    whisperForm.append("language", lang);
    whisperForm.append("prompt", WHISPER_PROMPTS[lang] || "");
    whisperForm.append("response_format", "json");
    whisperForm.append("temperature", "0");

    const resp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: whisperForm,
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return new Response(JSON.stringify({ error: "Whisper failed", detail: errText }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await resp.json();
    return new Response(JSON.stringify({ text: data.text?.trim() || "", audio_path: audioPath }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
