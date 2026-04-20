import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-invite-token",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const WHISPER_PROMPTS: Record<string, string> = {
  pl: "Rozmowa po polsku. Cześć, dzień dobry, jak się masz? Dziękuję bardzo. Proszę powtórzyć.",
  en: "English conversation. Hello, how are you? Thank you very much. Please repeat that.",
  es: "Conversación en español. Hola, ¿cómo estás? Muchas gracias. ¿Puedes repetir, por favor?",
};

function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function resolveCaller(req: Request) {
  const authHeader = req.headers.get("Authorization");
  const inviteToken = req.headers.get("x-invite-token");

  if (inviteToken) {
    const admin = adminClient();
    const { data } = await admin.from("contacts").select("id, owner_id, language, status").eq("invite_token", inviteToken).maybeSingle();
    if (data && data.status === "active") {
      return { kind: "contact" as const, contactId: data.id, ownerId: data.owner_id, language: data.language };
    }
  }

  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    if (token !== ANON_KEY) {
      const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data: userData } = await userClient.auth.getUser();
      if (userData?.user) return { kind: "owner" as const, userId: userData.user.id };
    }
  }
  return { kind: "anon" as const };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const caller = await resolveCaller(req);
    if (caller.kind === "anon") {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const form = await req.formData();
    const file = form.get("file") as File | null;
    const lang = (form.get("language") as string) || "pl";
    const contactId = form.get("contact_id") as string | null;

    if (!file) {
      return new Response(JSON.stringify({ error: "Missing file" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    let audioPath: string | null = null;
    if (contactId) {
      const admin = adminClient();
      const { data: contact } = await admin.from("contacts").select("id, owner_id").eq("id", contactId).maybeSingle();
      if (contact) {
        const ext = (file.name.split(".").pop() || "webm").toLowerCase();
        audioPath = `${contact.id}/${crypto.randomUUID()}.${ext}`;
        const arrayBuf = await file.arrayBuffer();
        const { error: upErr } = await admin.storage.from("voice-messages").upload(audioPath, new Uint8Array(arrayBuf), {
          contentType: file.type || "audio/webm",
          cacheControl: "3600",
          upsert: false,
        });
        if (upErr) audioPath = null;
      }
    }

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
      return new Response(JSON.stringify({ error: "Whisper failed", detail: errText }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const data = await resp.json();
    return new Response(JSON.stringify({ text: data.text?.trim() || "", audio_path: audioPath }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
