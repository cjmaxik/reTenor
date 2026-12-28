// Firefox preloads gif-shape.js via background.scripts; Chrome's service worker imports it here.
if (typeof buildGifItem !== "function") importScripts("gif-shape.js");

const TENOR_API_URL = "https://api.tenor.com/v1";
const TENOR_API_KEY = "3Z0688EVWYKH";
const TENOR_PAGE_LIMIT = "50";
const TENOR_PAGES = 5;
const EMPTY_GIF = {
  url: "",
  width: 0,
  height: 0,
  byte_count: 0,
  size_limit_exceeded: false,
  still_image_url: "",
};

const FILE_SIZE_LIMIT = 15728640; // 15 MiB

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.product !== "chat" && msg?.product !== "timeline") return;
  if (msg.action !== "trending" && msg.action !== "search") return;

  fetchGifResponse(msg.product, msg.action, msg.query || "").then(sendResponse);
  return true;
});

async function fetchTenorSearch(query) {
  const items = [];
  let pos = "";

  for (let page = 0; page < TENOR_PAGES; page++) {
    const params = new URLSearchParams({
      key: TENOR_API_KEY,
      q: query || "",
      limit: TENOR_PAGE_LIMIT,
      media_filter: "default",
    });
    if (pos) params.set("pos", pos);

    let data;
    try {
      const res = await fetch(`${TENOR_API_URL}/search?${params}`);
      data = await res.json();
    } catch {
      break;
    }

    const results = data.results || [];

    items.push(...results);
    pos = data.next;

    if (!pos || !results.length) break;
  }

  return { results: items };
}

async function fetchGifResponse(product, action, query) {
  let items = [];

  try {
    const data = await fetchTenorSearch(query);
    items = transformGifItems(data, product === "chat");
  } catch {}

  const trending = action === "trending";
  const slice = trending ? "gif_enumerate_category_slice" : "gif_search_slice";
  const payload = { items };

  if (product === "chat") {
    payload.__typename = trending
      ? "GifEnumerateCategorySlice"
      : "GifSearchSlice";
  }

  return { data: { [slice]: payload } };
}

function transformGifItems(tenor, chat) {
  return (tenor.results || []).map((r) => {
    const { gif, thumbnails } = selectBestMediaForResult(r);

    return buildGifItem({
      id: `tenor_${r.id}`,
      url: gif.url,
      width: gif.width,
      height: gif.height,
      thumbs: thumbnails,
      chat,
    });
  });
}

function selectBestMediaForResult(r) {
  const m = r.media?.[0] || {};

  // see https://tenor.com/gifapi/documentation#responseobjects-gifformat for reference
  const variants = ["gif", "mediumgif", "tinygif", "nanogif"].map((key) =>
    mediaObj(m[key]),
  );

  const gif =
    variants.find(
      (variant) => variant.byte_count > 0 && !variant.size_limit_exceeded,
    ) || EMPTY_GIF;

  const thumbnails = variants.filter(
    (variant) => variant.byte_count > 0 && !variant.size_limit_exceeded,
  );

  return { gif, thumbnails };
}

function mediaObj(m) {
  if (!m?.url) return EMPTY_GIF;

  return {
    url: m.url,
    width: m.dims?.[0] || 0,
    height: m.dims?.[1] || 0,
    byte_count: m.size || 0,
    size_limit_exceeded: m.size > FILE_SIZE_LIMIT,
    still_image_url: m.preview || m.url,
  };
}
