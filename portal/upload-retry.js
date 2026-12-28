// Before asking the server for a slot, make sure this browser can send bytes.
// The digest identifies a retry. It never supplies permission to read or write.
export async function preparePortalUpload(file, student) {
  if (typeof window.tus?.Upload !== "function" || window.tus.isSupported === false) {
    throw Error("The PDF uploader didn't load. Refresh this page or try another connection. No upload was started.");
  }
  if (!student) return {};
  try {
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return {upload_key: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("")};
  } catch {
    throw Error("We couldn't check this PDF. Select it again in an up-to-date browser. No upload was started.");
  }
}

// A partial TUS upload can resume after a reload in the same tab. Remember
// only the server upload URL, scoped to this account's random reservation
// and exact PDF. Never store the file, filename, session or access token.
// If session storage is unavailable, retry from byte zero in the same slot.
export function uploadCheckpoint(endpoint, stagingPath, fileKey) {
  const key = fileKey ? "dtk.upload.v1:" + stagingPath + ":" + fileKey : "";
  function valid(url) {
    if (!url || typeof url !== "string" || !url.startsWith(endpoint + "/")) return false;
    try {
      const parsed = new URL(url);
      return parsed.href === url && !parsed.search && !parsed.hash &&
        parsed.origin === new URL(endpoint).origin && parsed.pathname.length > new URL(endpoint).pathname.length + 1;
    } catch { return false; }
  }
  return {
    read() {
      if (!key) return null;
      try {
        const url = window.sessionStorage.getItem(key);
        return valid(url) ? url : null;
      } catch { return null; }
    },
    remember(url) {
      if (key && valid(url)) {
        try { window.sessionStorage.setItem(key, url); } catch { /* optional */ }
      }
    },
    clear() {
      if (key) {
        try { window.sessionStorage.removeItem(key); } catch { /* optional */ }
      }
    },
  };
}

// A mobile connection can stall without reporting an XHR error to TUS.
// Time out inactivity only. A slow upload can legitimately take many minutes.
const IDLE_MS = 90_000;

export async function transferPdf({ endpoint, stagingPath, file, fileKey, headers, onProgress, alreadyStaged }) {
  const checkpoint = uploadCheckpoint(endpoint, stagingPath, fileKey);
  if (alreadyStaged) {
    checkpoint.clear();
    return;
  }
  onProgress(3);
  await new Promise((resolve, reject) => {
    let timer, settled = false, lastBytes = 0;
    function settle() {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      return true;
    }
    function watch() {
      if (settled) return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!settle()) return;
        reject(Error("The PDF transfer was interrupted."));
        // Keep the server reservation and local checkpoint for Retry upload.
        try { await upload.abort(false); } catch { /* already interrupted */ }
      }, IDLE_MS);
    }
    const upload = new window.tus.Upload(file, {
      endpoint,
      // The TUS client checks the offset first. If the old URL expired
      // it uses the endpoint to restart under the same server reservation.
      uploadUrl: checkpoint.read(),
      storeFingerprintForResuming: false,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      headers,
      uploadDataDuringCreation: true,
      chunkSize: 6 * 1024 * 1024,
      allowedMetaFields: ["bucketName", "objectName", "contentType", "cacheControl"],
      metadata: {
        bucketName: "portal-staging", objectName: stagingPath,
        contentType: "application/pdf", cacheControl: "0",
      },
      onBeforeRequest() {
        if (settled) throw Error("The PDF transfer was interrupted.");
        // TUS can retry the same chunk from an earlier offset.
        lastBytes = 0;
        watch();
      },
      onAfterResponse: watch,
      onUploadUrlAvailable() { if (!settled) checkpoint.remember(upload.url); },
      onError(error) {
        if (!settle()) return;
        const status = error?.originalResponse?.getStatus?.();
        if (status === 404 || status === 410) checkpoint.clear();
        // Don't send the raw upload URL or internal error text to the UI.
        reject(Error("The PDF transfer was interrupted."));
      },
      onProgress(uploaded, total) {
        if (settled) return;
        if (uploaded > lastBytes) {
          lastBytes = uploaded;
          watch();
        }
        onProgress(3 + Math.round((uploaded / total) * 69));
      },
      onSuccess() {
        if (!settle()) return;
        checkpoint.clear();
        onProgress(72);
        resolve();
      },
    });
    watch();
    try { upload.start(); } catch (error) {
      if (settle()) reject(error);
    }
  });
}
