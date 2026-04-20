import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  realtime: { params: { eventsPerSecond: 10 } },
});

export async function requireOwnerSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) {
    location.href = "./index.html";
    return null;
  }
  return data.session;
}

export async function callFunction(name, body, extraHeaders = {}) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token || SUPABASE_ANON_KEY;
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`${name} failed: ${resp.status} ${text}`);
  }
  return resp.json();
}

export async function callFunctionMultipart(name, formData, extraHeaders = {}) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token || SUPABASE_ANON_KEY;
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      ...extraHeaders,
    },
    body: formData,
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`${name} failed: ${resp.status} ${text}`);
  }
  return resp.json();
}
