const TENOR_API_URL = "https://api.tenor.com/v1";
const TENOR_API_KEY = "3Z0688EVWYKH";
const TENOR_PAGE_LIMIT = "50"; // Tenor caps pages at 50 results
const TENOR_PAGES = 5; // pages to preload per request; X's picker never paginates on its own
const EMPTY_GIF = {
  url: "",
  width: 0,
  height: 0,
  byte_count: 0,
  size_limit_exceeded: false,
  still_image_url: "",
};

// X rejects GIF uploads over 15 MiB (maxFileSizeExceeded on INIT).
const FILE_SIZE_LIMIT = 15728640;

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
      break; // keep whatever pages we already have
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

  // Chat slices carry __typename; timeline slices don't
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

    const item = {
      full_image: {
        url: gif.url,
        width: gif.width,
        height: gif.height,
      },
      id: `tenor_${r.id}`,
      thumbnail_images: thumbnails.map((t) => ({ url: t.url })),
    };

    if (chat) {
      item.__typename = "GifItem";
      item.full_image = { __typename: "GifImage", ...item.full_image };
      // Same GIF as full_image — the exact one uploaded when picked.
      item.preview_image = {
        __typename: "GifImage",
        url: gif.url,
        width: gif.width,
        height: gif.height,
      };
      item.thumbnail_images = thumbnails.map((t) => ({
        __typename: "GifImage",
        url: t.url,
        width: t.width,
        height: t.height,
      }));
    }

    return item;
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

  // Largest-first so thumbnail_images[0] (what tiles show) is the picked GIF.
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
