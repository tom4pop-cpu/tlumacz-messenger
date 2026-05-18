import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const MAX_FILE_SIZE = 5 * 1024 * 1024;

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

    const { data: inserted, error: insertErr } = await admin.from("messages").insert({
      contact_id: contact.id,
      sender,
      message_type: "image",
      original_lang: senderLang,
      original_text: file.name || "[obraz]",
      translations: {},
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
