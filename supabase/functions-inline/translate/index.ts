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

const LANG_FULL: Record<string, string> = { pl: "Polish", en: "English", es: "Spanish" };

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
      if (userData?.user) {
        return { kind: "owner" as const, userId: userData.user.id };
      }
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

    const { contact_id, text, source_lang, message_type = "text", audio_path = null } = await req.json();
    if (!contact_id || !text || !source_lang) {
      return new Response(JSON.stringify({ error: "Missing fields" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const admin = adminClient();
    const { data: contact } = await admin.from("contacts").select("id, owner_id, language, status").eq("id", contact_id).maybeSingle();
    if (!contact || contact.status !== "active") {
      return new Response(JSON.stringify({ error: "Contact not available" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    let sender: "owner" | "contact";
    if (caller.kind === "owner") {
      if (contact.owner_id !== caller.userId) {
        return new Response(JSON.stringify({ error: "Not your contact" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      sender = "owner";
    } else {
      if (caller.contactId !== contact.id) {
        return new Response(JSON.stringify({ error: "Token mismatch" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      sender = "contact";
    }

    const { data: settings } = await admin.from("owner_settings").select("language").eq("owner_id", contact.owner_id).maybeSingle();
    const ownerLang = settings?.language || "pl";
    const contactLang = contact.language;

    const targetLangs = Array.from(new Set([ownerLang, contactLang, "pl", "en", "es"])).filter((l) => l !== source_lang);

    const translations: Record<string, string> = { [source_lang]: text };
    if (targetLangs.length > 0 && text.trim()) {
      const systemPrompt = `You are a professional translator.
Translate the user's message from ${LANG_FULL[source_lang]} to these languages: ${targetLangs.map((l) => LANG_FULL[l]).join(", ")}.

Return a JSON object with exactly these keys: ${JSON.stringify(targetLangs)}. Each value is the translation in that language.

Rules:
- Translate naturally, the way a native speaker would actually say it.
- Preserve meaning, tone, register (casual stays casual, formal stays formal).
- Keep proper nouns, numbers, dates, URLs unchanged.
- No explanations, no notes, no alternatives — just the translation strings.
- Return ONLY valid JSON, no prose.`;

      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: text },
          ],
          temperature: 0.2,
        }),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        return new Response(JSON.stringify({ error: "Translation failed", detail: errText }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      const data = await resp.json();
      const raw = data.choices?.[0]?.message?.content || "{}";
      try {
        const parsed = JSON.parse(raw);
        for (const lang of targetLangs) {
          if (typeof parsed[lang] === "string") translations[lang] = parsed[lang];
        }
      } catch { /* ignore */ }
    }

    const audioExpires = message_type === "voice" && audio_path ? new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString() : null;

    const { data: inserted, error: insertErr } = await admin.from("messages").insert({
      contact_id: contact.id,
      sender,
      message_type,
      original_lang: source_lang,
      original_text: text,
      translations,
      audio_path,
      audio_expires_at: audioExpires,
      read_by_owner: sender === "owner",
      read_by_contact: sender === "contact",
    }).select().single();

    if (insertErr) {
      return new Response(JSON.stringify({ error: "Insert failed", detail: insertErr.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ message: inserted }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
