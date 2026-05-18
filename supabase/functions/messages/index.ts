import { corsHeaders, handleCors } from "../_shared/cors.ts";
import { adminClient, resolveCaller } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const caller = await resolveCaller(req);
    if (caller.kind !== "contact") {
      return new Response(JSON.stringify({ error: "Only contacts use this endpoint" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { action, message_id, audio_path, file_path } = await req.json().catch(() => ({}));
    const admin = adminClient();

    // Signed URL for image/file attachments
    if (action === "signed_file_url" && file_path) {
      if (!file_path.startsWith(`${caller.contactId}/`)) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data, error } = await admin.storage
        .from("chat-files")
        .createSignedUrl(file_path, 3600);
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ url: data.signedUrl }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "signed_audio_url" && audio_path) {
      // Verify this audio belongs to caller's conversation
      if (!audio_path.startsWith(`${caller.contactId}/`)) {
        return new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data, error } = await admin.storage
        .from("voice-messages")
        .createSignedUrl(audio_path, 3600);
      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ url: data.signedUrl }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "mark_read" && message_id) {
      await admin
        .from("messages")
        .update({ read_by_contact: true })
        .eq("id", message_id)
        .eq("contact_id", caller.contactId);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Default: list messages for this contact, newest last, limit 200
    const { data, error } = await admin
      .from("messages")
      .select("*")
      .eq("contact_id", caller.contactId)
      .order("created_at", { ascending: true })
      .limit(200);

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ messages: data || [] }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
