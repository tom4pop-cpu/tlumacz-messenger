import { corsHeaders, handleCors } from "../_shared/cors.ts";
import { resolveCaller, adminClient } from "../_shared/auth.ts";

const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const LANG_FULL: Record<string, string> = { pl: "Polish", en: "English", es: "Spanish" };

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

    const { message_id } = await req.json();
    if (!message_id) {
      return new Response(JSON.stringify({ error: "Missing message_id" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const admin = adminClient();

    // Get the message
    const { data: msg, error: msgErr } = await admin
      .from("messages")
      .select("*, contacts(owner_id, language)")
      .eq("id", message_id)
      .maybeSingle();

    if (msgErr || !msg || msg.message_type !== "image" || !msg.file_path) {
      return new Response(JSON.stringify({ error: "Image message not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // If already translated, return existing
    if (msg.translations && Object.keys(msg.translations).length > 0) {
      return new Response(JSON.stringify({
        original_text: msg.original_text,
        translations: msg.translations,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify access
    const contact = msg.contacts;
    if (caller.kind === "owner" && contact.owner_id !== caller.userId) {
      return new Response(JSON.stringify({ error: "Not your message" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (caller.kind === "contact" && caller.contactId !== msg.contact_id) {
      return new Response(JSON.stringify({ error: "Not your message" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Download image from Storage
    const { data: fileData, error: dlErr } = await admin.storage
      .from("chat-files")
      .download(msg.file_path);

    if (dlErr || !fileData) {
      return new Response(JSON.stringify({ error: "Could not download image" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Convert to base64
    const arrayBuf = await fileData.arrayBuffer();
    const base64 = btoa(
      new Uint8Array(arrayBuf).reduce((data, byte) => data + String.fromCharCode(byte), ""),
    );

    // Determine content type from file extension
    const ext = msg.file_path.split(".").pop()?.toLowerCase() || "jpg";
    const mimeTypes: Record<string, string> = {
      jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
      gif: "image/gif", webp: "image/webp", heic: "image/heic",
    };
    const mimeType = mimeTypes[ext] || "image/jpeg";
    const dataUrl = `data:${mimeType};base64,${base64}`;

    // Get translation target languages
    const { data: settings } = await admin
      .from("owner_settings")
      .select("language")
      .eq("owner_id", contact.owner_id)
      .maybeSingle();
    const ownerLang = settings?.language || "pl";
    const contactLang = contact.language;
    const allLangs = Array.from(new Set([ownerLang, contactLang, "pl", "en", "es"]));
    const targetLangsStr = allLangs.map((l) => LANG_FULL[l] || l).join(", ");

    // Call GPT-4o Vision
    const visionResp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: `You analyze images for text content. If the image contains readable text (signs, documents, menus, labels, messages, screenshots, etc.), extract it and translate to all these languages: ${targetLangsStr}.

Return a JSON object:
- "detected": boolean — true if readable text found
- "original_text": string — extracted text as-is (original language)
- "original_lang": string — detected language code (pl, en, or es)
- "translations": object — keys are language codes (${allLangs.join(", ")}), values are translations

If no meaningful text found: {"detected": false, "original_text": "", "original_lang": "", "translations": {}}

Rules:
- Extract ALL visible text, preserving structure with line breaks
- Translate naturally, preserving meaning and tone
- Keep proper nouns, numbers, dates, URLs unchanged
- Return ONLY valid JSON`,
          },
          {
            role: "user",
            content: [
              { type: "text", text: "What text is in this image? Extract and translate it." },
              { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
            ],
          },
        ],
        max_tokens: 2000,
        temperature: 0.2,
      }),
    });

    if (!visionResp.ok) {
      const errText = await visionResp.text();
      return new Response(JSON.stringify({ error: "Vision API failed", detail: errText }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const visionData = await visionResp.json();
    const raw = visionData.choices?.[0]?.message?.content || "{}";
    const parsed = JSON.parse(raw);

    if (!parsed.detected || !parsed.original_text) {
      return new Response(JSON.stringify({
        detected: false,
        original_text: "",
        translations: {},
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Ensure original is in translations
    const translations = parsed.translations || {};
    if (parsed.original_lang && !translations[parsed.original_lang]) {
      translations[parsed.original_lang] = parsed.original_text;
    }

    // Update message record with OCR results
    await admin
      .from("messages")
      .update({
        original_text: parsed.original_text,
        original_lang: parsed.original_lang || msg.original_lang,
        translations,
      })
      .eq("id", message_id);

    return new Response(JSON.stringify({
      detected: true,
      original_text: parsed.original_text,
      original_lang: parsed.original_lang,
      translations,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
