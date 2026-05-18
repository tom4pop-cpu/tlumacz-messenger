import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const LANG_FULL: Record<string, string> = { pl: "Polish", en: "English", es: "Spanish" };

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-invite-token",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function resolveCaller(req: Request) {
  const authHeader = req.headers.get("Authorization");
  const inviteToken = req.headers.get("x-invite-token");
  if (inviteToken) {
    const admin = adminClient();
    const { data, error } = await admin.from("contacts").select("id, owner_id, language, status").eq("invite_token", inviteToken).maybeSingle();
    if (!error && data && data.status === "active") {
      return { kind: "contact" as const, contactId: data.id, ownerId: data.owner_id, language: data.language };
    }
  }
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    if (token !== ANON_KEY) {
      const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data: userData } = await userClient.auth.getUser();
      if (userData?.user) {
        const admin = adminClient();
        const { data: contacts } = await admin.from("contacts").select("id").eq("owner_id", userData.user.id);
        return { kind: "owner" as const, userId: userData.user.id, contactIds: (contacts || []).map((c: any) => c.id) };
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

    const { message_id } = await req.json();
    if (!message_id) {
      return new Response(JSON.stringify({ error: "Missing message_id" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const admin = adminClient();

    const { data: msg, error: msgErr } = await admin.from("messages").select("*, contacts(owner_id, language)").eq("id", message_id).maybeSingle();
    if (msgErr || !msg || msg.message_type !== "image" || !msg.file_path) {
      return new Response(JSON.stringify({ error: "Image message not found" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (msg.translations && Object.keys(msg.translations).length > 0) {
      return new Response(JSON.stringify({ detected: true, original_text: msg.original_text, translations: msg.translations }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const contact = msg.contacts;
    if (caller.kind === "owner" && contact.owner_id !== caller.userId) {
      return new Response(JSON.stringify({ error: "Not your message" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if (caller.kind === "contact" && caller.contactId !== msg.contact_id) {
      return new Response(JSON.stringify({ error: "Not your message" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const { data: fileData, error: dlErr } = await admin.storage.from("chat-files").download(msg.file_path);
    if (dlErr || !fileData) {
      return new Response(JSON.stringify({ error: "Could not download image" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const arrayBuf = await fileData.arrayBuffer();
    const base64 = btoa(new Uint8Array(arrayBuf).reduce((data, byte) => data + String.fromCharCode(byte), ""));
    const ext = msg.file_path.split(".").pop()?.toLowerCase() || "jpg";
    const mimeTypes: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };
    const dataUrl = `data:${mimeTypes[ext] || "image/jpeg"};base64,${base64}`;

    const { data: settings } = await admin.from("owner_settings").select("language").eq("owner_id", contact.owner_id).maybeSingle();
    const ownerLang = settings?.language || "pl";
    const contactLang = contact.language;
    const allLangs = Array.from(new Set([ownerLang, contactLang, "pl", "en", "es"]));
    const targetLangsStr = allLangs.map((l) => LANG_FULL[l] || l).join(", ");

    const visionResp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `You analyze images for text content. If the image contains readable text (signs, documents, menus, labels, messages, screenshots, etc.), extract it and translate to: ${targetLangsStr}.\n\nReturn JSON:\n- "detected": boolean\n- "original_text": string\n- "original_lang": string (pl, en, or es)\n- "translations": object {${allLangs.join(", ")}}\n\nIf no text: {"detected":false,"original_text":"","original_lang":"","translations":{}}\n\nExtract ALL visible text with line breaks. Translate naturally. Keep proper nouns/numbers unchanged. Return ONLY JSON.` },
          { role: "user", content: [{ type: "text", text: "What text is in this image? Extract and translate it." }, { type: "image_url", image_url: { url: dataUrl, detail: "high" } }] },
        ],
        max_tokens: 2000,
        temperature: 0.2,
      }),
    });

    if (!visionResp.ok) {
      return new Response(JSON.stringify({ error: "Vision API failed" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const visionData = await visionResp.json();
    const parsed = JSON.parse(visionData.choices?.[0]?.message?.content || "{}");

    if (!parsed.detected || !parsed.original_text) {
      return new Response(JSON.stringify({ detected: false, original_text: "", translations: {} }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const translations = parsed.translations || {};
    if (parsed.original_lang && !translations[parsed.original_lang]) translations[parsed.original_lang] = parsed.original_text;

    await admin.from("messages").update({ original_text: parsed.original_text, original_lang: parsed.original_lang || msg.original_lang, translations }).eq("id", message_id);

    return new Response(JSON.stringify({ detected: true, original_text: parsed.original_text, original_lang: parsed.original_lang, translations }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
