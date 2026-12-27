import { corsHeaders } from "../_shared/http.ts";
import { requirePortalUser } from "../_shared/portal.ts";
import { googleAccessToken } from "../_shared/drive.ts";
import { createPdfHandler } from "./pdf.js";

Deno.serve(createPdfHandler({ requirePortalUser, googleAccessToken, corsHeaders }));
