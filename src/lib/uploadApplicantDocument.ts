import { supabase } from "@/integrations/supabase/client";

const BUCKET = "applicant-documents";

/**
 * Uploads an applicant document. The backend picks where the file goes and
 * hands back a one-time upload slot, so the browser never chooses a storage path.
 */
export async function uploadApplicantDocument(
  file: File,
  opts: { folder?: "documents" | "ncpwd"; label?: string } = {},
): Promise<string> {
  const { data, error } = await supabase.functions.invoke("document-upload-url", {
    body: {
      contentType: file.type,
      size: file.size,
      folder: opts.folder ?? "documents",
      label: opts.label,
    },
  });
  if (error || !data?.path || !data?.token) {
    throw new Error(data?.error || error?.message || "Could not prepare the upload");
  }

  const { error: uploadError } = await supabase.storage
    .from(BUCKET)
    .uploadToSignedUrl(data.path, data.token, file, { contentType: file.type });
  if (uploadError) throw uploadError;

  return data.path as string;
}
