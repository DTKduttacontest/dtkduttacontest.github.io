const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

// Keep the active portal session and authenticated transport for every handoff.
export function studioClient(supabase, profileId, supabaseUrl) {
  const storageOrigin = new URL(supabaseUrl).origin;

  async function activeToken() {
    const { data, error } = await supabase.auth.getSession();
    const session = data?.session;
    if (error || !session?.access_token || session.user?.id !== profileId) {
      throw new Error("Please sign in again to continue working on this workbook.");
    }
    return session.access_token;
  }

  async function request(action, payload = {}) {
    const { file, ...fields } = payload;
    let body = { ...fields, action };
    if (file != null) {
      if (!["submit", "peerFeedback"].includes(action) || !(file instanceof File) || !file.size || file.size > MAX_DOCUMENT_BYTES) {
        throw new Error("Choose a non-empty document up to 15 MB.");
      }
      const form = new FormData();
      form.set("payload", JSON.stringify(body));
      form.set("file", file, file.name);
      body = form;
    }
    const token = await activeToken();
    const { data, error } = await supabase.functions.invoke("workbook-studio", {
      headers: { Authorization: `Bearer ${token}` },
      body,
    });
    if (error) {
      let reason;
      try {
        const response = await error.context?.json();
        reason = response?.error || response?.message;
      } catch {
        // Gateway failures may have an empty or non-JSON body.
      }
      throw new Error(typeof reason === "string" && reason.trim()
        ? reason : "The workbook request failed. Refresh the page and check the current status.");
    }
    if (data?.error) throw new Error(String(data.error));
    return data;
  }

  async function download(workbookId, index, note) {
    const info = note ? await request("feedbackDownload", { id: workbookId, note })
      : await request("download", { id: workbookId, index });
    const url = new URL(info.url);
    if (url.origin !== storageOrigin || url.protocol !== "https:" ||
        !url.pathname.startsWith("/storage/v1/object/sign/") || url.username || url.password) {
      throw new Error("The link to this document is invalid. Request a new download.");
    }
    // Keep the short-lived signed link out of the document, history and referrers.
    const response = await fetch(url, {
      referrerPolicy: "no-referrer", credentials: "omit", cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new Error("The download link expired or the file is unavailable. Please try again.");
    const bytes = await response.arrayBuffer();
    if (!bytes.byteLength) throw new Error("This file is empty. Please contact the super mentor.");
    await activeToken();
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = String(info.name || "workbook").replace(/[\\/\u0000-\u001f]/g, "_");
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
  }

  return { request, download };
}
