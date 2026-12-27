// Keep only the service's short-lived Drive credential in this worker. Check
// portal identity, current version and ownership afresh for every byte range.
function driveCredentials(authorize) {
  let token, until = 0, pending;
  return async (rejected) => {
    if (rejected && token === rejected) until = 0;
    if (token && Date.now() < until) return token;
    if (!pending) {
      pending = bounded(authorize(), 12000).then(value => {
        if (!value) throw new Error("Drive unavailable");
        token = value;
        until = Date.now() + 300000;
        return token;
      }).finally(() => { pending = undefined; });
    }
    return pending;
  };
}

async function bounded(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new DOMException("Request timed out", "TimeoutError")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// The database holds the verified upload size. Normalize any single range
// before asking Drive, including probes like bytes=0- and bytes=-65536.
function rangeOf(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const a = Number(match[1]), b = Number(match[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
  const start = match[1] ? a : Math.max(0, size - b);
  const end = match[1] && match[2] ? Math.min(size - 1, b) : size - 1;
  return start <= end ? { start, end } : null;
}

function disposition(original) {
  const clean = (original || "workbook.pdf").replace(/[\x00-\x1f\x7f"\\/]/g, "_");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, s => "%" + s.charCodeAt(0).toString(16));
  return "inline; filename=\"" + ascii + "\"; filename*=UTF-8''" + encoded;
}

async function driveGet(http, fileId, token, range, signal) {
  const headers = { Authorization: "Bearer " + token, "Accept-Encoding": "identity" };
  if (range) headers.Range = "bytes=" + range.start + "-" + range.end;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Drive timed out", "TimeoutError")), 20000);
  try {
    return await http("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media", {
      headers, redirect: "error", signal: AbortSignal.any([signal, controller.signal]),
    });
  } finally {
    clearTimeout(timer);
  }
}

// Keep backpressure and cancellation connected to Drive. A stream that ends
// early must fail instead of returning a seemingly successful but broken PDF.
function checkedBody(body, length) {
  const reader = body.getReader();
  let remaining = length;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await bounded(reader.read(), 30000);
        if (done) {
          if (remaining !== 0) throw new Error("Incomplete PDF");
          return controller.close();
        }
        remaining -= value.byteLength;
        if (remaining < 0) throw new Error("Invalid PDF size");
        controller.enqueue(value);
      } catch {
        controller.error(new Error("PDF transfer interrupted"));
        await reader.cancel().catch(() => {});
      }
    },
    cancel() { return reader.cancel(); },
  });
}

export function createPdfHandler({ requirePortalUser, googleAccessToken, corsHeaders, http = fetch }) {
  const credential = driveCredentials(googleAccessToken);
  const base = {
    ...corsHeaders,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, range, x-supabase-api-version",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, Content-Disposition",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "private, no-store, no-transform",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin, Authorization, Range",
  };
  const fail = (status, error, headers = {}) => Response.json({ error }, {
    status, headers: { ...base, ...headers },
  });

  return async function handle(request) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: base });
    if (request.method !== "GET") return fail(405, "Method not allowed.", { Allow: "GET, OPTIONS" });
    const query = new URL(request.url).searchParams;
    const submission = query.get("submission_id");
    const workbook = query.get("workbook_version_id");
    if (!!submission === !!workbook) return fail(400, "Choose a single submission or workbook PDF.");

    let account;
    try {
      account = await bounded(requirePortalUser(request), 15000);
    } catch (e) {
      if (/sign.in/i.test(e?.message || "")) return fail(401, "Please sign in again to open your PDF.");
      return fail(503, "Your session could not be checked. Please retry.");
    }

    const { profile, admin } = account;
    if (!["student", "mentor", "admin"].includes(profile.role)) return fail(403, "You cannot open this PDF.");
    const student = profile.role === "student";
    const fields = "drive_file_id,original_filename,byte_size," + (submission ? "student_id" : "is_current");
    let row;
    try {
      // The service client bypasses row policies. Limit its lookup before reading file metadata.
      let lookup = admin.from(submission ? "submissions" : "workbook_versions")
        .select(fields).eq("id", submission || workbook);
      if (student) {
        lookup = submission ? lookup.eq("student_id", profile.id) : lookup.eq("is_current", true);
      }
      const { data, error } = await bounded(lookup.maybeSingle(), 12000);
      if (error) return fail(503, "The PDF record could not be checked. Please retry.");
      row = data;
    } catch {
      return fail(503, "The PDF record could not be checked. Please retry.");
    }
    // Recheck before contacting Drive, without revealing whether another user's PDF exists.
    if (!row || (student && (submission ? row.student_id !== profile.id : row.is_current !== true))) {
      return fail(404, "That PDF was not found.");
    }
    if (!row.drive_file_id) return fail(404, "This PDF has been withdrawn.");
    const size = Number(row.byte_size);
    if (!Number.isSafeInteger(size) || size < 1) return fail(502, "The PDF size could not be verified.");
    const rangeHeader = request.headers.get("Range");
    const range = rangeHeader === null ? null : rangeOf(rangeHeader, size);
    if (rangeHeader !== null && !range) return fail(416, "This PDF range is unavailable.", {
      "Content-Range": "bytes */" + size, "Accept-Ranges": "bytes",
    });

    try {
      const token = await credential();
      let upstream = await driveGet(http, row.drive_file_id, token, range, request.signal);
      if (upstream.status === 401) {
        await upstream.body?.cancel().catch(() => {});
        upstream = await driveGet(http, row.drive_file_id, await credential(token), range, request.signal);
      }

      const length = range ? range.end - range.start + 1 : size;
      const expected = range ? "bytes " + range.start + "-" + range.end + "/" + size : null;
      const declared = upstream.headers.get("Content-Length");
      const mime = upstream.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      const encoding = upstream.headers.get("Content-Encoding");
      if (!upstream.body || upstream.status !== (range ? 206 : 200) ||
          upstream.headers.get("Content-Range") !== expected ||
          (declared !== null && Number(declared) !== length) ||
          (encoding && encoding.toLowerCase() !== "identity") ||
          !["application/pdf", "application/octet-stream"].includes(mime)) {
        await upstream.body?.cancel().catch(() => {});
        if (upstream.status === 404) return fail(404, "The PDF is no longer available on Drive.");
        if (upstream.status === 429) return fail(503, "Drive is busy. Please retry shortly.");
        return fail(502, "The PDF could not be read from Drive. Please retry.");
      }

      const headers = new Headers(base);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Content-Type", "application/pdf");
      headers.set("Content-Disposition", disposition(row.original_filename));
      headers.set("Content-Length", String(length));
      if (expected) headers.set("Content-Range", expected);
      return new Response(checkedBody(upstream.body, length), { status: upstream.status, headers });
    } catch (e) {
      if (e?.name === "TimeoutError") return fail(504, "Drive took too long to respond. Please retry.");
      return fail(502, "The PDF could not be reached. Please retry.");
    }
  };
}
