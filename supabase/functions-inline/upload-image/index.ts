import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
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

    const form = await req.formData();
    const file = form.get("file") as File | null;
    const contactId = form.get("contact_id") as string | null;

    if (!file || !contactId) {
      return new Response(JSON.stringify({ error: "Missing file or contact_id" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (file.size > MAX_FILE_SIZE) {
      return new Response(JSON.stringify({ error: "File too large (max 5 MB)" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const admin = adminClient();
    const { data: contact, error: contactErr } = await admin.from("contacts").select("id, owner_id, language, status").eq("id", contactId).maybeSingle();
    if (contactErr || !contact || contact.status !== "active") {
      return new Response(JSON.stringify({ error: "Contact not available" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    let sender: "owner" | "contact";
    let senderLang: string;

    if (caller.kind === "owner") {
      if (contact.owner_id !== caller.userId) {
        return new Response(JSON.stringify({ error: "Not your contact" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      sender = "owner";
      const { data: settings } = await admin.from("owner_settings").select("language").eq("owner_id", caller.userId).maybeSingle();
      senderLang = settings?.language || "pl";
    } else {
      if (caller.contactId !== contact.id) {
        return new Response(JSON.stringify({ error: "Token mismatch" }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      sender = "contact";
      senderLang = caller.language;
    }

    const ext = (file.name?.split(".").pop() || "jpg").toLowerCase();
    const filePath = `${contact.id}/${crypto.randomUUID()}.${ext}`;
    const arrayBuf = await file.arrayBuffer();

    const { error: upErr } = await admin.storage.from("chat-files").upload(filePath, new Uint8Array(arrayBuf), {
      contentType: file.type || "application/octet-stream",
      cacheControl: "86400",
      upsert: false,
    });

    if (upErr) {
      return new Response(JSON.stringify({ error: "Upload failed", detail: upErr.message }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // --- GPT-4o Vision: OCR + translate text from image ---
    let extractedText = "";
    let translations: Record<string, string> = {};

    const isImage = file.type?.startsWith("image/");
    if (isImage && OPENAI_API_KEY) {
      try {
        const { data: ownerSettings } = await admin.from("owner_settings").select("language").eq("owner_id", contact.owner_id).maybeSingle();
        const ownerLang = ownerSettings?.language || "pl";
        const contactLang = contact.language;
        const allLangs = Array.from(new Set([ownerLang, contactLang, "pl", "en", "es"]));
        const targetLangsStr = allLangs.map((l) => LANG_FULL[l] || l).join(", ");

        const base64 = btoa(new Uint8Array(arrayBuf).reduce((data, byte) => data + String.fromCharCode(byte), ""));
        const dataUrl = `data:${file.type};base64,${base64}`;

        const visionResp = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: `You analyze images for text content. If the image contains readable text (signs, documents, menus, labels, messages, etc.), extract it and translate to all these languages: ${targetLangsStr}.\n\nReturn a JSON object with exactly these keys:\n- "detected": boolean\n- "original_text": string — the extracted text as-is\n- "original_lang": string — detected language code (pl, en, or es)\n- "translations": object — keys are language codes (${allLangs.join(", ")}), values are translations\n\nIf no meaningful text is found, return: {"detected": false, "original_text": "", "original_lang": "", "translations": {}}\n\nRules:\n- Extract ALL visible text, preserving structure (line breaks)\n- Translate naturally, preserving meaning and tone\n- Keep proper nouns, numbers, dates, URLs unchanged\n- Return ONLY valid JSON` },
              { role: "user", content: [{ type: "text", text: "Analyze this image for text and translate if found." }, { type: "image_url", image_url: { url: dataUrl, detail: "high" } }] },
            ],
            max_tokens: 2000,
            temperature: 0.2,
          }),
        });

        if (visionResp.ok) {
          const visionData = await visionResp.json();
          const raw = visionData.choices?.[0]?.message?.content || "{}";
          const parsed = JSON.parse(raw);
          if (parsed.detected && parsed.original_text) {
            extractedText = parsed.original_text;
            translations = parsed.translations || {};
            if (parsed.original_lang && !translations[parsed.original_lang]) {
              translations[parsed.original_lang] = extractedText;
            }
          }
        }
      } catch { /* Vision failed silently — image still sent without OCR */ }
    }

    const { data: inserted, error: insertErr } = await admin.from("messages").insert({
      contact_id: contact.id,
      sender,
      message_type: "image",
      original_lang: senderLang,
      original_text: extractedText || file.name || "[obraz]",
      translations,
      file_path: filePath,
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
