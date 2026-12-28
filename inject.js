(function () {
  const FAV_LIMIT = 25;
  const FIBER_HOPS_RELAY = 400;
  const FIBER_HOPS_CHAT = 45;
  const STATE_HOOKS_CHAT = 35;
  const TILE_DEPTH = 8;
  const SCAN_DEBOUNCE_MS = 120;
  const ENV_PROBE_COOLDOWN_MS = 5000;
  const BUST_DEBOUNCE_MS = 300;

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

  function matchUrl(parsed) {
    try {
      const path = parsed.pathname;

      // Timeline
      if (path.includes("/gifPickerButtonQuery")) {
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
      if (path.includes("/GifEnumerateCategoryQuery")) {
        // Only "trending" is here so far
        return { product: "chat", action: "trending" };
      }
      if (path.includes("/GifSearchQuery")) {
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

  // ---- Favorites ----

  const FAV_KEY = "retenor_favorites";

  // url -> item, from intercepted picker responses
  const gifRegistry = new Map();

  // Ids from X's own trending feed (before we prepend favorites)
  const originalFeedIds = new Set();

  function loadFavorites() {
    try {
      const arr = JSON.parse(localStorage.getItem(FAV_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveFavorites(favs) {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(favs));
    } catch (e) {
      console.error("[reTenor] Failed to save favorites:", e);
      if (e.name === "QuotaExceededError" || e.code === 22) {
        if (typeof showToast === "function") {
          showToast("Storage full. Please remove some favorites.", true);
        }
      }
    }
  }

  function favoriteIds() {
    return new Set(
      loadFavorites()
        .map((f) => f && f.id)
        .filter(Boolean),
    );
  }

  function toggleFavorite(fav) {
    const favs = loadFavorites();
    const idx = favs.findIndex((f) => f && f.id === fav.id);
    if (idx >= 0) {
      favs.splice(idx, 1);
      saveFavorites(favs);
      return false;
    }
    if (favs.length >= FAV_LIMIT) {
      showToast(`Favorites are full (${FAV_LIMIT}). Remove one first.`, true);
      return null;
    }
    favs.unshift(fav);
    saveFavorites(favs);
    return true;
  }

  function favToItem(fav, chat) {
    const url = fav.url || "";
    const width = fav.width || 0;
    const height = fav.height || 0;
    return buildGifItem({
      id: fav.id,
      url,
      width,
      height,
      thumbs: [{ url: fav.thumb || url, width, height }],
      chat,
    });
  }

  async function favoritesPlusTrendingResponse(match, input, init) {
    const chat = match.product === "chat";
    const favItems = loadFavorites().map((f) => favToItem(f, chat));

    const tenorPromise = requestTenor(match);
    let origResponse = {};
    try {
      const origFetch = await _fetch(input, init);
      origResponse = await origFetch.json();
    } catch {}
    const tenorResponse = await tenorPromise;
    const merged = mergeGifs(origResponse, tenorResponse, match);

    const seen = new Set();
    for (const it of favItems) {
      if (it.id) seen.add(it.id);
      const u = it.full_image?.url;
      if (u) seen.add(u);
    }
    const slice = merged?.data?.gif_enumerate_category_slice;
    const mergedItems = Array.isArray(slice?.items) ? slice.items : [];
    for (const it of mergedItems)
      if (it && it.id) originalFeedIds.add(String(it.id));
    const extra = mergedItems.filter((it) => {
      const u = it?.full_image?.url;
      if (!it?.id || seen.has(it.id) || (u && seen.has(u))) return false;
      seen.add(it.id);
      if (u) seen.add(u);
      return true;
    });

    if (slice) {
      slice.items = [...favItems, ...extra];
      registerItems(slice.items);
      return jsonResponse(merged);
    }

    const payload = { items: favItems };
    if (chat) payload.__typename = "GifEnumerateCategorySlice";
    registerItems(favItems);
    return jsonResponse({ data: { gif_enumerate_category_slice: payload } });
  }

  function registerItems(items) {
    for (const item of items || []) {
      if (!item || typeof item !== "object") continue;
      const urls = [];
      if (item.full_image?.url) urls.push(item.full_image.url);
      if (item.preview_image?.url) urls.push(item.preview_image.url);
      for (const t of item.thumbnail_images || []) if (t?.url) urls.push(t.url);
      for (const u of urls) if (u) gifRegistry.set(u, item);
    }
  }

  function registerResultItems(result) {
    const d = result?.data;
    if (!d) return;
    for (const key of ["gif_enumerate_category_slice", "gif_search_slice"]) {
      const items = d[key]?.items;
      if (Array.isArray(items)) registerItems(items);
    }
  }

  // ---- Cache busting ----
  // X caches query results in Relay and never refetches when the picker reopens.
  // After favorites change we rewrite the cached slice via Relay's updater API.

  const SLICE_PREFIX = "client:root:gif_enumerate_category_slice";

  function recordExists(mutator, id) {
    try {
      const base = mutator._base;
      if (base && base._records && base._records.has(id)) return true;
      const sink = mutator._sink;
      if (sink && sink._records && sink._records.has(id)) return true;
    } catch {}
    return false;
  }

  function findRelayEnvironment() {
    const els = document.querySelectorAll("div");
    for (const el of els) {
      const fk = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
      if (!fk) continue;
      let fiber = el[fk];
      let hops = 0;
      while (fiber && hops < FIBER_HOPS_RELAY) {
        for (const obj of [
          fiber.memoizedProps,
          fiber.memoizedState,
          fiber.stateNode,
        ]) {
          if (!obj || typeof obj !== "object") continue;
          let keys;
          try {
            keys = Object.keys(obj);
          } catch {
            continue;
          }
          for (const k of keys) {
            let v;
            try {
              v = obj[k];
            } catch {
              continue;
            }
            if (
              v &&
              typeof v === "object" &&
              v._store &&
              v._network &&
              typeof v.getStore === "function"
            ) {
              return v;
            }
          }
        }
        fiber = fiber.return;
        hops++;
      }
    }
    return null;
  }

  let relayEnv = null;
  let relayShapeWarned = false;
  let mutatorWarned = false;
  let chatDispatchWarned = false;

  function warnShape(detail) {
    console.warn("[reTenor]", detail);
    showToast("X updated — some reTenor features may not work.", true);
  }

  function validateRelayEnv(env) {
    const missing = [];
    if (typeof env.getStore !== "function") missing.push("getStore");
    if (typeof env.commitUpdate !== "function") missing.push("commitUpdate");
    let records = null;
    try {
      records = env.getStore()._recordSource._records;
    } catch {}
    if (!records) missing.push("store._recordSource._records");
    if (missing.length && !relayShapeWarned) {
      relayShapeWarned = true;
      warnShape(
        "Relay store shape unrecognized; cache busting may break. Missing: " +
          missing.join(", "),
      );
      return false;
    }
    return true;
  }

  function getRelayEnv() {
    if (relayEnv && typeof relayEnv.getStore === "function") return relayEnv;
    relayEnv = findRelayEnvironment();
    if (relayEnv) validateRelayEnv(relayEnv);
    return relayEnv;
  }

  function bustTrendingCache(reason) {
    const env = getRelayEnv();
    if (!env) {
      console.debug("[reTenor] cache bust: no relay environment found");
      return;
    }
    let baseRefs = null;
    let field = null;
    try {
      const store = env.getStore();
      const records = store._recordSource._records;
      for (const id of records.keys()) {
        if (String(id).startsWith(SLICE_PREFIX)) {
          field = String(id);
          break;
        }
      }
      if (field) {
        const rec = records.get(field);
        baseRefs = (rec && rec.items && rec.items.__refs) || [];
      }
    } catch (e) {
      console.debug("[reTenor] cache bust: base read failed", e);
    }
    if (!field || !baseRefs || !baseRefs.length) {
      console.debug("[reTenor] cache bust: no trending slice in store", field);
      return;
    }
    try {
      env.commitUpdate(function (store) {
        const slice = store.get(field);
        if (!slice) {
          console.debug("[reTenor] cache bust: slice proxy missing", field);
          return;
        }
        const mutator = slice._mutator;
        if (typeof mutator?.setLinkedRecordIDs !== "function") {
          if (!mutatorWarned) {
            mutatorWarned = true;
            warnShape(
              "Relay mutator lacks setLinkedRecordIDs; X store internals may have changed",
            );
          }
          return;
        }
        const refs = baseRefs;
        const favs = loadFavorites();
        const existing = new Set();
        for (const id of refs) existing.add(String(id));
        const favIdSet = new Set();
        for (const f of favs) if (f && f.id) favIdSet.add(String(f.id));
        const haveFeed = originalFeedIds.size > 0;
        const keptRefs = refs.filter((id) => {
          const s = String(id);
          if (!haveFeed) return true;
          return originalFeedIds.has(s) || favIdSet.has(s);
        });
        const ordered = [];
        const placed = new Set();
        for (const f of favs) {
          if (!f || !f.id) continue;
          const id = String(f.id);
          if (placed.has(id)) continue;
          placed.add(id);
          if (!existing.has(id)) {
            const fullId = "client:" + id + ":full_image";
            const thumbId = "client:" + id + ":thumbnail_images:0";
            if (!recordExists(mutator, id)) {
              mutator.create(id, {
                __id: id,
                __typename: "GifItem",
                id,
                full_image: { __ref: fullId },
                thumbnail_images: { __refs: [thumbId] },
              });
              mutator.create(fullId, {
                __id: fullId,
                __typename: "GifImage",
                url: f.url || f.thumb || "",
                width: f.width || 0,
                height: f.height || 0,
              });
              mutator.create(thumbId, {
                __id: thumbId,
                __typename: "GifImage",
                url: f.thumb || f.url || "",
              });
            }
          }
          ordered.push(id);
        }
        const next = [
          ...ordered,
          ...keptRefs.filter((id) => !placed.has(String(id))),
        ];
        if (
          next.length === refs.length &&
          next.every((id, i) => id === refs[i])
        ) {
          console.debug("[reTenor] cache bust: nothing to change", reason);
          return;
        }
        mutator.setLinkedRecordIDs(field, "items", next);
        console.debug(
          "[reTenor] cache bust: reordered",
          ordered.length,
          "favorite(s) to front, slice now",
          next.length,
          "items",
          reason,
        );
      });
    } catch (e) {
      console.debug("[reTenor] cache bust failed", e);
    }
  }

  // ---- Chat cache busting ----
  // Chat picker holds gifs in a React state hook, not Relay. We reorder it via its dispatcher.

  // Chat gif items carry `originalUrl` (timeline items don't).
  function findChatGifsDispatch(el) {
    const fk = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    if (!fk) return null;
    let fiber = el[fk];
    let hops = 0;
    while (fiber && hops < FIBER_HOPS_CHAT) {
      let ms = fiber.memoizedState;
      let hi = 0;
      while (ms && hi < STATE_HOOKS_CHAT) {
        hi++;
        const q = ms.memoizedState;
        if (
          q &&
          typeof q === "object" &&
          !Array.isArray(q) &&
          Array.isArray(q.gifs) &&
          q.gifs.length > 0 &&
          q.gifs[0] &&
          typeof q.gifs[0] === "object" &&
          "originalUrl" in q.gifs[0] &&
          ms.queue &&
          typeof ms.queue.dispatch === "function"
        ) {
          return ms.queue.dispatch;
        }
        ms = ms.next;
      }
      fiber = fiber.return;
      hops++;
    }
    return null;
  }

  function findChatPickerDispatch() {
    let sawTile = false;
    for (const dialog of allDialogs()) {
      const tile = dialog.querySelector('button[aria-label="GIF"]');
      if (!tile) continue;
      sawTile = true;
      const dispatch = findChatGifsDispatch(tile);
      if (dispatch) return dispatch;
    }
    if (sawTile && !chatDispatchWarned) {
      chatDispatchWarned = true;
      warnShape(
        "chat picker found but no gifs state hook; chat cache busting may break",
      );
    }
    return null;
  }

  function chatSearchActive() {
    for (const dialog of allDialogs()) {
      const input = dialog.querySelector(
        'input[placeholder="Search for GIFs..."]',
      );
      if (input && input.value) return true;
    }
    return false;
  }

  function bustChatCache(reason) {
    if (chatSearchActive()) return;
    const favs = loadFavorites().filter((f) => f && f.id);
    const dispatch = findChatPickerDispatch();
    if (!dispatch) return;
    const haveFeed = originalFeedIds.size > 0;
    try {
      dispatch((prev) => {
        if (!prev || !Array.isArray(prev.gifs) || !prev.gifs.length)
          return prev;
        const favIdSet = new Set();
        for (const f of favs) favIdSet.add(f.id);
        const kept = haveFeed
          ? prev.gifs.filter(
              (it) => it && (originalFeedIds.has(it.id) || favIdSet.has(it.id)),
            )
          : prev.gifs;
        const placed = new Set();
        const ordered = [];
        for (const f of favs) {
          if (placed.has(f.id)) continue;
          placed.add(f.id);
          const g = kept.find((it) => it && it.id === f.id);
          if (g) ordered.push(g);
        }
        const next = ordered.concat(
          kept.filter((it) => !placed.has(it && it.id)),
        );
        if (
          next.length === prev.gifs.length &&
          next.every((it, i) => it === prev.gifs[i])
        ) {
          return prev;
        }
        console.debug(
          "[reTenor] chat cache bust: moved",
          ordered.length,
          "favorite(s) to front,",
          next.length,
          "kept,",
          reason,
        );
        return Object.assign({}, prev, { gifs: next });
      });
    } catch (e) {
      console.debug("[reTenor] chat cache bust failed", e);
    }
  }

  function debounce(fn, ms) {
    let timer = 0;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }
  bustTrendingCache = debounce(bustTrendingCache, BUST_DEBOUNCE_MS);
  bustChatCache = debounce(bustChatCache, BUST_DEBOUNCE_MS);

  // ---- Star overlay ----
  const STAR_ATTR = "data-retenor-star";
  const starredHosts = new WeakSet();

  function hasStar(host) {
    return Boolean(host && host.querySelector(`:scope > [${STAR_ATTR}]`));
  }

  function isGifUrl(u) {
    if (!u) return false;
    if (gifRegistry.has(u)) return true;
    return (
      /(^|\.)tenor\.com/i.test(u) ||
      /pbs\.twimg\.com\/(tweet_video|amplify_video)/.test(u) ||
      /\.gif(\?|#|$)/i.test(u)
    );
  }

  const STAR_CSS =
    "[data-retenor-star]{opacity:0;pointer-events:none;transition:opacity .12s ease;" +
    "animation:retenor-star-in .12s ease}" +
    "@keyframes retenor-star-in{from{opacity:0}to{opacity:1}}" +
    '[data-retenor-star][data-fav="1"]{opacity:1;pointer-events:auto}' +
    ".retenor-tile:hover>[data-retenor-star]," +
    ".retenor-tile:focus-within>[data-retenor-star]{opacity:1;pointer-events:auto}";
  const styledRoots = new WeakSet();
  function ensureStarStyles(node) {
    const root = node.getRootNode ? node.getRootNode() : document;
    if (styledRoots.has(root)) return;
    const target =
      root instanceof ShadowRoot ? root : root.head || root.documentElement;
    if (!target) return;
    const style = document.createElement("style");
    style.setAttribute("data-retenor-star-style", "1");
    style.textContent = STAR_CSS;
    target.appendChild(style);
    styledRoots.add(root);
  }

  function setStarState(star, isFav) {
    star.textContent = isFav ? "★" : "☆";
    star.style.color = isFav ? "#ffd54a" : "rgba(255,255,255,.9)";
    star.setAttribute("aria-pressed", isFav ? "true" : "false");
    star.setAttribute("data-fav", isFav ? "1" : "0");
    star.setAttribute(
      "aria-label",
      isFav ? "Remove from favorites" : "Add to favorites",
    );
  }

  function attachStar(img, host, favIds) {
    if (!host || hasStar(host)) return;
    ensureStarStyles(host);

    const star = document.createElement("div");
    star.setAttribute(STAR_ATTR, "1");
    star.setAttribute("role", "button");
    star.setAttribute("tabindex", "0");
    star.style.cssText =
      "position:absolute;top:4px;right:4px;z-index:10;width:22px;height:22px;" +
      "border-radius:50%;background:rgba(15,20,25,.55);display:flex;" +
      "align-items:center;justify-content:center;font-size:13px;line-height:1;" +
      "cursor:pointer;user-select:none;";

    const resolveImg = () => host.querySelector("img") || img;
    const resolveItem = () => {
      const current = resolveImg();
      const url = current?.currentSrc || current?.src || "";
      return { url, item: gifRegistry.get(url) || null, img: current };
    };

    const initial = resolveItem();
    const initialId = initial.item?.id || initial.url;
    setStarState(star, Boolean(initialId) && favIds.has(initialId));

    const toggle = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const { url, item, img: current } = resolveItem();
      let fav;
      if (item) {
        fav = {
          id: item.id || url,
          url: item.full_image?.url || url,
          width: item.full_image?.width || current?.naturalWidth || 0,
          height: item.full_image?.height || current?.naturalHeight || 0,
          thumb: item.thumbnail_images?.[0]?.url || url,
        };
      } else {
        fav = {
          id: url,
          url,
          width: current?.naturalWidth || 0,
          height: current?.naturalHeight || 0,
          thumb: url,
        };
      }
      if (!fav.url && !fav.id) return;
      const added = toggleFavorite(fav);
      if (added === null) return;
      setStarState(star, added);
      showToast(added ? "Added to favorites" : "Removed from favorites");
      bustTrendingCache(added ? "star add" : "star remove");
      bustChatCache(added ? "star add" : "star remove");
    };

    star.addEventListener("click", toggle);
    star.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(e);
      }
    });

    starredHosts.add(host);
    host.appendChild(star);
  }

  function prepareTile(host, img, favIds) {
    host.classList.add("retenor-tile");
    if (getComputedStyle(host).position === "static") {
      host.style.position = "relative";
    }
    attachStar(img, host, favIds);
  }

  function scanForTiles(root) {
    const favIds = favoriteIds();
    for (const img of root.querySelectorAll("img")) {
      const url = img.currentSrc || img.src;
      if (!isGifUrl(url)) continue;
      const host = img.parentElement;
      if (!host || starredHosts.has(host)) continue;
      if (hasStar(host)) {
        starredHosts.add(host);
        continue;
      }
      if (!favIds.has(gifRegistry.get(url)?.id || url)) continue;
      prepareTile(host, img, favIds);
    }
  }

  const boundDialogs = new WeakSet();

  function tileHostFromEvent(e) {
    for (
      let el = e.target, depth = 0;
      el && depth < TILE_DEPTH;
      el = el.parentElement, depth++
    ) {
      if (el.tagName === "IMG" && isGifUrl(el.currentSrc || el.src)) {
        return el.parentElement;
      }
      for (const child of el.children) {
        if (
          child.tagName === "IMG" &&
          isGifUrl(child.currentSrc || child.src)
        ) {
          return el;
        }
      }
    }
    return null;
  }

  function onTileHover(e) {
    const host = tileHostFromEvent(e);
    if (!host || starredHosts.has(host)) return;
    if (hasStar(host)) {
      starredHosts.add(host);
      return;
    }
    const img = host.querySelector("img");
    if (!img || !isGifUrl(img.currentSrc || img.src)) return;
    prepareTile(host, img, favoriteIds());
  }

  function bindDialog(dialog) {
    if (!dialog || boundDialogs.has(dialog)) return;
    boundDialogs.add(dialog);
    dialog.addEventListener("mouseover", onTileHover);
    dialog.addEventListener("focusin", onTileHover);
  }

  let lastEnvProbe = 0;
  function probeRelayEnv() {
    if (relayEnv && typeof relayEnv.getStore === "function") return;
    const now = Date.now();
    if (now - lastEnvProbe < ENV_PROBE_COOLDOWN_MS) return;
    lastEnvProbe = now;
    getRelayEnv();
  }

  let scanTimer = 0;
  function queueScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      const dialogs = allDialogs();
      if (dialogs.length) probeRelayEnv();
      for (const d of dialogs) {
        bindDialog(d);
        scanForTiles(d);
      }
      bustChatCache("display");
    }, SCAN_DEBOUNCE_MS);
  }

  const bodyObserver = new MutationObserver(queueScan);
  bodyObserver.observe(document.body, {
    childList: true,
    subtree: true,
  });

  const onLoad = (e) => {
    const t = e.target;
    if (t && t.tagName === "IMG" && t.closest('[role="dialog"]')) queueScan();
  };
  document.addEventListener("load", onLoad, true);

  // ---- Shadow DOM ----
  const shadowRoots = new Set();
  const shadowObserver = new MutationObserver(queueScan);

  function watchShadowRoot(sr) {
    if (!sr || shadowRoots.has(sr)) return;
    shadowRoots.add(sr);
    shadowObserver.observe(sr, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });
    queueScan();
  }

  function collectDialogs(root, out) {
    for (const d of root.querySelectorAll('[role="dialog"]')) out.push(d);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) collectDialogs(el.shadowRoot, out);
    }
  }

  function allDialogs() {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    for (const sr of shadowRoots) collectDialogs(sr, dialogs);
    return [...new Set(dialogs)];
  }

  function collectShadowRoots(root) {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) {
        watchShadowRoot(el.shadowRoot);
        collectShadowRoots(el.shadowRoot);
      }
    }
  }

  const origAttachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const sr = origAttachShadow.call(this, init);
    watchShadowRoot(sr);
    return sr;
  };
  collectShadowRoots(document);

  // ---- Cleanup ----
  window.addEventListener("beforeunload", () => {
    bodyObserver.disconnect();
    shadowObserver.disconnect();
    document.removeEventListener("load", onLoad, true);
  });

  // ---- Big-GIF upload fallback ----
  // X's backend fails on large GIFs; if native upload fails, we upload chunked.
  const UPLOAD_HOST = "upload.x.com";
  let bearerToken = null;

  function getBearer(parsed, headers) {
    if (bearerToken || !headers || !parsed) return;
    try {
      const host = parsed.hostname;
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

  function isTenorGif(u) {
    try {
      const host = new URL(u).host;
      return host.endsWith("tenor.com") && /\.gif($|\?)/i.test(u);
    } catch {
      return false;
    }
  }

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

  const nativeUploads = new Map();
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
    let parsed = null;
    try {
      parsed = new URL(url, location.origin);
    } catch {}
    getBearer(parsed, init?.headers ?? input?.headers);

    if (parsed && parsed.host === UPLOAD_HOST) {
      try {
        const command = parsed.searchParams.get("command");

        if (command === "INIT") {
          const sourceUrl = parsed.searchParams.get("source_url");
          console.debug(
            "[reTenor] INIT",
            sourceUrl ? sourceUrl.slice(0, 70) : "(no source_url)",
          );
          if (sourceUrl && isTenorGif(sourceUrl)) {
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
              const mirror = new URL(parsed);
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

    const match = parsed && matchUrl(parsed);
    if (!match) return _fetch(input, init);

    if (match.action === "trending") {
      return favoritesPlusTrendingResponse(match, input, init);
    }

    const tenorPromise = requestTenor(match);

    let origResponse = {};
    try {
      const origFetch = await _fetch(input, init);
      origResponse = await origFetch.json();
    } catch (e) {
      console.debug("[reTenor] search: X fetch threw", e);
    }

    const tenorResponse = await tenorPromise;
    const result = mergeGifs(origResponse, tenorResponse, match);
    registerResultItems(result);
    return jsonResponse(result);
  };
})();
