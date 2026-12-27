(function () {
  const pending = new Map();

  window.addEventListener("message", (e) => {
    const msg = e.data;
    if (e.source !== window || !msg || msg.__tenor !== "res") return;
    const resolve = pending.get(msg.id);
    if (!resolve) return;
    pending.delete(msg.id);
    resolve(msg.payload);
  });

  function requestTenor(req) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      pending.set(id, resolve);
      window.postMessage({ __tenor: "req", id, req }, location.origin);
    });
  }

  function matchUrl(url) {
    try {
      const parsed = new URL(url, location.origin);

      // Timeline
      if (url.includes("/gifPickerButtonQuery")) {
        const variables = JSON.parse(
          parsed.searchParams.get("variables") || "{}",
        );
        if (!variables.isSearch || !variables.query) {
          return { product: "timeline", action: "trending" };
        }

        return {
          product: "timeline",
          action: "search",
          query: variables.query || "",
        };
      }

      // Chat
      if (url.includes("/GifEnumerateCategoryQuery")) {
        // Only "trending" is here so far
        return { product: "chat", action: "trending" };
      }
      if (url.includes("/GifSearchQuery")) {
        const variables = JSON.parse(
          parsed.searchParams.get("variables") || "{}",
        );
        return {
          product: "chat",
          action: "search",
          query: variables.query || "",
        };
      }
    } catch {}
    return null;
  }

  function mergeGifs(orig, tenor, match) {
    let gifArray = "gif_search_slice";
    if (match.action === "trending") gifArray = "gif_enumerate_category_slice";

    const origSlice = orig?.data?.[gifArray];
    const tenorSlice = tenor?.data?.[gifArray];
    const origGifs = origSlice?.items;
    const tenorGifs = tenorSlice?.items;

    // Tenor gave us nothing usable — keep X's original response
    if (!tenorGifs?.length) return orig;

    if (origGifs?.length) {
      tenorSlice.items = Array.from(
        { length: Math.max(tenorGifs.length, origGifs.length) },
        (_, i) => [tenorGifs[i], origGifs[i]].filter(Boolean),
      ).flat();
    }

    return tenor;
  }

  // ---- Big-GIF upload fallback ----
  // X's backend fetches picker GIFs from source_url and fails on large ones.
  // Let X try natively; if its STATUS polls report failed, upload the bytes ourselves (chunked) and answer the polls with our status.
  const UPLOAD_HOST = "upload.x.com";
  // Twitter's public web bearer, retrieved from X's own authenticated requests.
  let bearerToken = null;

  function getBearer(url, headers) {
    if (bearerToken || !headers) return;
    try {
      const host = new URL(url, location.origin).hostname;
      if (!/(^|\.)x\.com$/.test(host) && !/(^|\.)twitter\.com$/.test(host))
        return;
      const value = new Headers(headers).get("authorization");
      if (value?.startsWith("Bearer ")) {
        bearerToken = value;
        console.debug("[reTenor] bearer cached");
      }
    } catch {}
  }

  const CHUNK_SIZE = 5 * 1024 * 1024;

  function csrfToken() {
    const m = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function uploadHeaders() {
    const h = {
      "x-twitter-active-user": "yes",
      "x-twitter-auth-type": "OAuth2Session",
    };
    if (bearerToken) h.authorization = bearerToken;
    const ct0 = csrfToken();
    if (ct0) h["x-csrf-token"] = ct0;
    return h;
  }

  function isUploadUrl(url) {
    try {
      return new URL(url, location.origin).host === UPLOAD_HOST;
    } catch {
      return false;
    }
  }

  function isTenorGif(u) {
    try {
      const host = new URL(u).host;
      return host.endsWith("tenor.com") && /\.gif($|\?)/i.test(u);
    } catch {
      return false;
    }
  }

  // Chunked upload; resolves with the FINALIZE JSON. onMediaId fires as soon as the media_id is known, so in-flight STATUS polls can be answered.
  async function uploadAsFile(sourceUrl, onMediaId) {
    const base = `https://${UPLOAD_HOST}/i/media/upload.json`;
    const headers = uploadHeaders();

    const gifResp = await _fetch(sourceUrl);
    if (!gifResp.ok) throw new Error(`gif fetch ${gifResp.status}`);
    const buf = await gifResp.arrayBuffer();
    const total = buf.byteLength;

    const initResp = await _fetch(
      `${base}?command=INIT&media_category=tweet_gif&media_type=image%2Fgif&total_bytes=${total}`,
      { method: "POST", headers, credentials: "include" },
    );
    const initJson = await initResp.json();
    const mediaId = initJson.media_id_string;
    if (!mediaId) throw new Error("INIT missing media_id");
    if (onMediaId) onMediaId(mediaId);

    let segment = 0;
    for (let offset = 0; offset < total; offset += CHUNK_SIZE) {
      const chunk = buf.slice(offset, Math.min(offset + CHUNK_SIZE, total));
      const fd = new FormData();
      fd.append("media", new Blob([chunk], { type: "image/gif" }), "file.gif");
      const r = await _fetch(
        `${base}?command=APPEND&media_id=${mediaId}&segment_index=${segment}`,
        { method: "POST", headers, credentials: "include", body: fd },
      );
      if (!r.ok) throw new Error(`APPEND ${r.status}`);
      segment++;
    }

    const finResp = await _fetch(
      `${base}?command=FINALIZE&media_id=${mediaId}`,
      { method: "POST", headers, credentials: "include" },
    );
    return finResp.json();
  }

  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      statusText: "OK",
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  // Toasts ride X's own Sonner Toaster: DFS the React tree once for the mounted Toaster (props.toastOptions) and push into its toasts state.
  let toasterDispatch = null;
  let toasterId = null;
  let toastSeq = 0;

  function findToaster() {
    const key = Object.keys(document.body).find((k) =>
      k.startsWith("__reactFiber$"),
    );
    if (!key) return null;
    let fiber = document.body[key];
    while (fiber && fiber.tag !== 3) fiber = fiber.return; // HostRoot
    if (!fiber) return null;
    const root = (fiber.stateNode && fiber.stateNode.current) || fiber;
    const stack = [root.child || root];
    while (stack.length) {
      const cur = stack.pop();
      if (!cur) continue;
      const p = cur.memoizedProps;
      const s = cur.memoizedState;
      if (
        p &&
        typeof p === "object" &&
        "toastOptions" in p &&
        s &&
        Array.isArray(s.memoizedState) &&
        s.queue &&
        typeof s.queue.dispatch === "function"
      ) {
        return { dispatch: s.queue.dispatch, id: p.id };
      }
      if (cur.child) stack.push(cur.child);
      if (cur.sibling) stack.push(cur.sibling);
    }
    return null;
  }

  function showToast(text, isError) {
    console.debug("[reTenor] toast:", text);
    if (!toasterDispatch) {
      const found = findToaster();
      console.debug(
        "[reTenor] findToaster:",
        found ? `id=${found.id}` : "NOT FOUND",
      );
      if (found) {
        toasterDispatch = found.dispatch;
        toasterId = found.id;
      } else {
        console.warn("[reTenor] Sonner Toaster not found, using fallback");
      }
    }
    if (toasterDispatch) {
      try {
        toasterDispatch((prev) => {
          const toast = {
            id: `retenor_${Date.now()}_${toastSeq++}`,
            toasterId,
            title: `reTenor: ${text}`,
            // X's own toasts pad/style via their jsx; mirror it on the li.
            className: "p-3 text-body font-medium",
            duration: 6000,
            dismissible: true,
          };
          if (isError) toast.style = { color: "#f4212e" };
          return [...(Array.isArray(prev) ? prev : []), toast];
        });
        console.debug("[reTenor] toast -> native");
        return;
      } catch (e) {
        console.debug("[reTenor] native dispatch threw:", e);
        toasterDispatch = null; // unmounted/remounted — rediscover next time
      }
    }
    console.debug("[reTenor] toast -> fallback DOM");
    fallbackToast(text, isError);
  }

  // Minimal toast for when X's Toaster can't be reached.
  function fallbackToast(text, isError) {
    const el = document.createElement("div");
    el.textContent = `reTenor: ${text}`;
    el.style.cssText = `position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;padding:12px 16px;border-radius:8px;font:500 14px/1.4 system-ui,sans-serif;color:#fff;background:${isError ? "#f4212e" : "#15202b"};box-shadow:0 2px 12px rgba(0,0,0,.3);`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  }

  function formatMB(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  // In-flight uploads: media_id -> state; removed once terminal.
  const nativeUploads = new Map();
  // Dead native media_id -> replacement media_id, for send-time swapping.
  const replacements = new Map();

  function pendingResponse(mediaId) {
    return jsonResponse({
      media_id_string: mediaId,
      processing_info: { state: "pending", progress_percent: 99 },
    });
  }

  function runFallback(entry, mediaId) {
    entry.mode = "fallback";
    console.debug("[reTenor] fallback start", entry.sourceUrl.slice(0, 70));
    showToast("X couldn't fetch this GIF — uploading as file…");
    uploadAsFile(entry.sourceUrl, (id) => {
      entry.fallbackMediaId = id;
      replacements.set(mediaId, id); // composer keeps INIT's id; swap at send
      console.debug("[reTenor] fallback media_id", id);
    })
      .then((fin) => {
        entry.fin = fin;
        console.debug(
          "[reTenor] fallback finalized",
          fin.media_id_string,
          fin.processing_info && fin.processing_info.state,
        );
        showToast(
          `file upload ${
            fin.processing_info?.state === "failed" ? "FAILED" : "done"
          } (${formatMB(fin.size || 0)})`,
        );
      })
      .catch((e) => {
        entry.error = e;
        console.warn("[reTenor] fallback upload failed", e);
        showToast(`fallback failed: ${e.message}`, true);
      });
  }

  const _fetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = input.url || input.href || String(input);
    getBearer(url, init?.headers ?? input?.headers);

    if (isUploadUrl(url)) {
      try {
        const parsed = new URL(url, location.origin);
        const command = parsed.searchParams.get("command");

        if (command === "INIT") {
          const sourceUrl = parsed.searchParams.get("source_url");
          console.debug(
            "[reTenor] INIT",
            sourceUrl ? sourceUrl.slice(0, 70) : "(no source_url)",
          );
          if (sourceUrl && isTenorGif(sourceUrl)) {
            // Register before returning so no STATUS poll can slip past it.
            const res = await _fetch.apply(this, arguments);
            try {
              const j = await res.clone().json();
              const id = j && j.media_id_string;
              console.debug(
                "[reTenor] INIT registered",
                id,
                sourceUrl.slice(0, 80),
              );
              if (id && !nativeUploads.has(id)) {
                nativeUploads.set(id, {
                  sourceUrl,
                  mode: "native",
                  fallbackMediaId: null,
                  originalFailure: null,
                });
              }
            } catch (e) {
              console.debug("[reTenor] INIT body unreadable:", e);
            }
            return res;
          }
        }

        if (command === "STATUS") {
          const mediaId = parsed.searchParams.get("media_id");
          const entry = mediaId && nativeUploads.get(mediaId);
          if (!entry) {
            console.debug(
              "[reTenor] STATUS",
              mediaId,
              "-> no entry, pass-through",
            );
          }
          if (entry) {
            if (entry.mode === "native") {
              const res = await _fetch.apply(this, arguments);
              let json = null;
              try {
                json = await res.clone().json();
              } catch {}
              const state =
                json && json.processing_info && json.processing_info.state;
              console.debug("[reTenor] STATUS", mediaId, "->", state);
              if (state === "failed") {
                // Take over; keep answering so the app never sees the failure.
                console.debug(
                  "[reTenor] STATUS",
                  mediaId,
                  "failed -> takeover",
                );
                entry.originalFailure = json;
                runFallback(entry, mediaId);
                return pendingResponse(mediaId);
              }
              if (state === "succeeded") nativeUploads.delete(mediaId);
              return res;
            }

            // While uploading, answer pending (STATUS on an unfinalized id 404s!);
            // after finalize, mirror our upload's status — its body carries our media_id, so the app adopts it.
            if (entry.error) {
              console.debug(
                "[reTenor] STATUS",
                mediaId,
                "-> fallback errored, surfacing original",
              );
              nativeUploads.delete(mediaId);
              return jsonResponse(
                entry.originalFailure || {
                  media_id_string: mediaId,
                  processing_info: { state: "failed" },
                },
              );
            }
            if (entry.fin && entry.fallbackMediaId) {
              const mirror = new URL(url, location.origin);
              mirror.searchParams.set("media_id", entry.fallbackMediaId);
              const r = await _fetch(mirror.toString(), {
                method: "GET",
                headers: uploadHeaders(),
                credentials: "include",
              });
              let state;
              let body = null;
              try {
                body = await r.clone().json();
                state = body.processing_info && body.processing_info.state;
              } catch {}
              console.debug(
                "[reTenor] mirror",
                mediaId,
                "->",
                entry.fallbackMediaId,
                "http",
                r.status,
                "state",
                state,
                body && body.media_id_string,
              );
              if (state === "succeeded" || state === "failed") {
                nativeUploads.delete(mediaId);
              }
              return r;
            }
            console.debug("[reTenor] STATUS", mediaId, "-> uploading, pending");
            return pendingResponse(mediaId);
          }
        }
      } catch (e) {
        console.warn("[reTenor] upload fallback failed, using original", e);
        showToast(`fallback failed: ${e.message}`, true);
      }
    }

    // The composer keeps the media id from INIT even after our takeover;
    // swap dead ids for their replacements in outgoing request bodies.
    if (typeof init?.body === "string" && replacements.size) {
      let next = init.body;
      for (const [dead, live] of replacements) {
        if (next.includes(dead)) next = next.replaceAll(dead, live);
      }
      if (next !== init.body) {
        console.debug("[reTenor] swapped dead media id in request body");
        init = { ...init, body: next };
      }
    }

    const match = matchUrl(url);
    if (!match) return _fetch(input, init);

    // Kick off the Tenor fetch in parallel with X's own request
    const tenorPromise = requestTenor(match);

    // X request failed (e.g. CF challenge) — keep Tenor-only results
    let origResponse = {};
    try {
      const origFetch = await _fetch(input, init);
      origResponse = await origFetch.json();
    } catch {}

    const tenorResponse = await tenorPromise;
    const result = mergeGifs(origResponse, tenorResponse, match);

    const text = JSON.stringify(result);
    return new Response(text, {
      status: 200,
      statusText: "OK",
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  };
})();
