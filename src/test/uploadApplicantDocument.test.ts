import { beforeEach, describe, expect, it, vi } from "vitest";
import { uploadApplicantDocument } from "@/lib/uploadApplicantDocument";

const mocked = vi.hoisted(() => ({
  invoke: vi.fn(),
  from: vi.fn(),
  uploadToSignedUrl: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: mocked.invoke },
    storage: { from: mocked.from },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocked.from.mockReturnValue({ uploadToSignedUrl: mocked.uploadToSignedUrl });
  mocked.uploadToSignedUrl.mockResolvedValue({ error: null });
  mocked.invoke.mockResolvedValue({
    data: { path: "temp-1730000000000/server-selected.pdf", token: "test-upload-slot" },
    error: null,
  });
});

describe("applicant document upload slots", () => {
  it("asks the server for a destination rather than sending a caller-chosen path", async () => {
    const file = new File(["sample"], "untrusted-name.pdf", { type: "application/pdf" });
    const path = await uploadApplicantDocument(file, { label: "Fee structure" });
    expect(mocked.invoke).toHaveBeenCalledWith("document-upload-url", {
      body: { contentType: "application/pdf", size: 6, folder: "documents", label: "Fee structure" },
    });
    expect(path).toBe("temp-1730000000000/server-selected.pdf");
    expect(mocked.from).toHaveBeenCalledWith("applicant-documents");
    expect(mocked.uploadToSignedUrl).toHaveBeenCalledWith(path, "test-upload-slot", file, { contentType: "application/pdf" });
  });

  it("uses the same signed upload flow for disability cards", async () => {
    const file = new File(["card"], "card.png", { type: "image/png" });
    await uploadApplicantDocument(file, { folder: "ncpwd", label: "ncpwd_card" });
    expect(mocked.invoke.mock.calls[0][1].body.folder).toBe("ncpwd");
    expect(mocked.uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });

  it("does not upload when the server rejects the file", async () => {
    mocked.invoke.mockResolvedValue({ data: { error: "Invalid file" }, error: null });
    await expect(uploadApplicantDocument(new File(["x"], "x.exe"))).rejects.toThrow("Invalid file");
    expect(mocked.uploadToSignedUrl).not.toHaveBeenCalled();
  });

  it("does not upload when no one-time token was issued", async () => {
    mocked.invoke.mockResolvedValue({ data: { path: "path-with-no-permission" }, error: null });
    await expect(uploadApplicantDocument(new File(["x"], "x.pdf"))).rejects.toThrow();
    expect(mocked.uploadToSignedUrl).not.toHaveBeenCalled();
  });

  it("does not record a document when storage rejects the upload", async () => {
    mocked.uploadToSignedUrl.mockResolvedValue({ error: new Error("Upload expired") });
    await expect(uploadApplicantDocument(new File(["x"], "x.pdf"))).rejects.toThrow("Upload expired");
  });
});
