import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

export function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function resolveCaller(req: Request): Promise<
  | { kind: "owner"; userId: string; contactIds: string[] }
  | { kind: "contact"; contactId: string; ownerId: string; language: string }
  | { kind: "anon" }
> {
  const authHeader = req.headers.get("Authorization");
  const inviteToken = req.headers.get("x-invite-token");

  if (inviteToken) {
    const admin = adminClient();
    const { data, error } = await admin
      .from("contacts")
      .select("id, owner_id, language, status")
      .eq("invite_token", inviteToken)
      .maybeSingle();
    if (!error && data && data.status === "active") {
      return { kind: "contact", contactId: data.id, ownerId: data.owner_id, language: data.language };
    }
  }

  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    if (token !== ANON_KEY) {
      const userClient = createClient(SUPABASE_URL, ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data: userData } = await userClient.auth.getUser();
      if (userData?.user) {
        const admin = adminClient();
        const { data: contacts } = await admin
          .from("contacts")
          .select("id")
          .eq("owner_id", userData.user.id);
        return {
          kind: "owner",
          userId: userData.user.id,
          contactIds: (contacts || []).map((c: any) => c.id),
        };
      }
    }
  }

  return { kind: "anon" };
}
