import { corsHeaders, handleCors } from "../_shared/cors.ts";
import { adminClient } from "../_shared/auth.ts";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  try {
    const url = new URL(req.url);
    const token = url.searchParams.get("token") || (await req.json().catch(() => ({})))?.token;

    if (!token) {
      return new Response(JSON.stringify({ error: "Missing token" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const admin = adminClient();
    const { data: contact, error } = await admin
      .from("contacts")
      .select("id, owner_id, name, language, status, joined_at")
      .eq("invite_token", token)
      .maybeSingle();

    if (error || !contact) {
      return new Response(JSON.stringify({ error: "Invalid token" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (contact.status === "blocked") {
      return new Response(JSON.stringify({ error: "Access revoked", blocked: true }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!contact.joined_at) {
      await admin.from("contacts").update({ joined_at: new Date().toISOString() }).eq("id", contact.id);
    }

    // Fetch owner display name
    const { data: settings } = await admin
      .from("owner_settings")
      .select("display_name, language")
      .eq("owner_id", contact.owner_id)
      .maybeSingle();

    return new Response(
      JSON.stringify({
        contact_id: contact.id,
        name: contact.name,
        language: contact.language,
        owner_name: settings?.display_name || "Użytkownik",
        owner_language: settings?.language || "pl",
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
