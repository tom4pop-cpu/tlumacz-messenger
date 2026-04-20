import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-invite-token",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false, autoRefreshToken: false } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const url = new URL(req.url);
    const bodyJson = await req.json().catch(() => ({}));
    const token = url.searchParams.get("token") || bodyJson?.token;

    if (!token) {
      return new Response(JSON.stringify({ error: "Missing token" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const admin = adminClient();
    const { data: contact } = await admin.from("contacts").select("id, owner_id, name, language, status, joined_at").eq("invite_token", token).maybeSingle();

    if (!contact) {
      return new Response(JSON.stringify({ error: "Invalid token" }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (contact.status === "blocked") {
      return new Response(JSON.stringify({ error: "Access revoked", blocked: true }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (!contact.joined_at) {
      await admin.from("contacts").update({ joined_at: new Date().toISOString() }).eq("id", contact.id);
    }

    const { data: settings } = await admin.from("owner_settings").select("display_name, language").eq("owner_id", contact.owner_id).maybeSingle();

    return new Response(JSON.stringify({
      contact_id: contact.id,
      name: contact.name,
      language: contact.language,
      owner_name: settings?.display_name || "Użytkownik",
      owner_language: settings?.language || "pl",
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
