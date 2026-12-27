// NOTE (do not remove yet): dead code on Chrome MV3 — the manifest's MAIN-world
// entry loads inject.js. May be the only loader on Firefox; verify before deleting.
const s = document.createElement("script");
s.src = chrome.runtime.getURL("inject.js");
s.onload = () => s.remove();
(document.head || document.documentElement).appendChild(s);

window.addEventListener("message", async (e) => {
  const msg = e.data;
  if (e.source !== window || !msg || msg.__tenor !== "req") return;

  const hasItems = (p) =>
    Boolean(
      p?.data?.gif_enumerate_category_slice?.items?.length ||
      p?.data?.gif_search_slice?.items?.length,
    );

  let payload;
  try {
    payload = await chrome.runtime.sendMessage(msg.req);
  } catch {
    // sendMessage itself failed (e.g. SW restart race)
  }

  // No items = background died mid-flight; retry once before X-only results.
  if (!hasItems(payload)) {
    try {
      await new Promise((r) => setTimeout(r, 500));
      const retry = await chrome.runtime.sendMessage(msg.req);
      if (hasItems(retry)) payload = retry;
    } catch {}
  }

  if (!hasItems(payload)) {
    payload = { data: { items: [], groups: [] }, cursor: {} };
  }

  window.postMessage({ __tenor: "res", id: msg.id, payload }, location.origin);
});
