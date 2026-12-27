import { createClient } from "npm:@supabase/supabase-js@2.120.1";
import { handle } from "./handler.js";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
Deno.serve(req => handle(req, db));
