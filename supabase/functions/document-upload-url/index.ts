// Issues a one-time upload slot for an applicant document.
// Applicants have no accounts, so instead of letting the browser write straight
// into storage, the server picks the destination and validates the file first.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3.23.8";

const BUCKET = "applicant-documents";
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const EXTENSIONS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
};

const BodySchema = z.object({
  contentType: z.enum(["application/pdf", "image/jpeg", "image/jpg", "image/png"]),
  size: z.number().int().positive().max(MAX_FILE_SIZE),
  folder: z.enum(["documents", "ncpwd"]).default("documents"),
  label: z.string().max(80).optional(),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return json({ error: "Invalid file", details: parsed.error.flatten().fieldErrors }, 400);
  }
  const { contentType, folder, label } = parsed.data;

  const safeLabel = (label ?? "document").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase().slice(0, 60) || "document";
  const sub = folder === "ncpwd" ? "ncpwd/" : "";
  // The path is chosen here, never by the caller, and is unguessable.
  const path = `temp-${Date.now()}/${sub}${safeLabel}-${crypto.randomUUID()}.${EXTENSIONS[contentType]}`;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("[document-upload-url] could not create upload slot:", error?.message);
    return json({ error: "Could not prepare the upload. Please try again." }, 500);
  }

  return json({ path: data.path, token: data.token });
});
