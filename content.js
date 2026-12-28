// Dead code on Chrome MV3. May be needed for Firefox.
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
  } catch (e) {
    console.debug("[reTenor] sendMessage failed:", e);
  }

  if (!hasItems(payload)) {
    try {
      await new Promise((r) => setTimeout(r, 500));
      const retry = await chrome.runtime.sendMessage(msg.req);
      if (hasItems(retry)) payload = retry;
    } catch (e) {
      console.debug("[reTenor] retry sendMessage failed:", e);
    }
  }

  if (!hasItems(payload)) {
    payload = { data: { items: [], groups: [] }, cursor: {} };
  }

  window.postMessage({ __tenor: "res", id: msg.id, payload }, location.origin);
});
