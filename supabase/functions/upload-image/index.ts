import { corsHeaders, handleCors } from "../_shared/cors.ts";
import { resolveCaller, adminClient } from "../_shared/auth.ts";

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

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
    const contactId = form.get("contact_id") as string | null;

    if (!file || !contactId) {
      return new Response(JSON.stringify({ error: "Missing file or contact_id" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (file.size > MAX_FILE_SIZE) {
      return new Response(JSON.stringify({ error: "File too large (max 5 MB)" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const admin = adminClient();

    // Verify contact exists and is active
    const { data: contact, error: contactErr } = await admin
      .from("contacts")
      .select("id, owner_id, language, status")
      .eq("id", contactId)
      .maybeSingle();

    if (contactErr || !contact || contact.status !== "active") {
      return new Response(JSON.stringify({ error: "Contact not available" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Determine sender and validate access
    let sender: "owner" | "contact";
    let senderLang: string;

    if (caller.kind === "owner") {
      if (contact.owner_id !== caller.userId) {
        return new Response(JSON.stringify({ error: "Not your contact" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      sender = "owner";
      const { data: settings } = await admin
        .from("owner_settings")
        .select("language")
        .eq("owner_id", caller.userId)
        .maybeSingle();
      senderLang = settings?.language || "pl";
    } else {
      if (caller.contactId !== contact.id) {
        return new Response(JSON.stringify({ error: "Token mismatch" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      sender = "contact";
      senderLang = caller.language;
    }

    // Upload file to storage
    const ext = (file.name?.split(".").pop() || "jpg").toLowerCase();
    const filePath = `${contact.id}/${crypto.randomUUID()}.${ext}`;
    const arrayBuf = await file.arrayBuffer();

    const { error: upErr } = await admin.storage
      .from("chat-files")
      .upload(filePath, new Uint8Array(arrayBuf), {
        contentType: file.type || "application/octet-stream",
        cacheControl: "86400",
        upsert: false,
      });

    if (upErr) {
      return new Response(JSON.stringify({ error: "Upload failed", detail: upErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Insert message record
    const { data: inserted, error: insertErr } = await admin
      .from("messages")
      .insert({
        contact_id: contact.id,
        sender,
        message_type: "image",
        original_lang: senderLang,
        original_text: file.name || "[obraz]",
        translations: {},
        file_path: filePath,
        read_by_owner: sender === "owner",
        read_by_contact: sender === "contact",
      })
      .select()
      .single();

    if (insertErr) {
      return new Response(JSON.stringify({ error: "Insert failed", detail: insertErr.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ message: inserted }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
