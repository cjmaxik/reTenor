// X-shaped GIF item, shared by background.js and inject.js
function buildGifItem({ id, url, width, height, thumbs, chat }) {
  const item = {
    full_image: { url, width, height },
    id,
    thumbnail_images: thumbs.map((t) => ({ url: t.url })),
  };

  if (chat) {
    item.__typename = "GifItem";
    item.full_image.__typename = "GifImage";
    item.preview_image = { __typename: "GifImage", url, width, height };
    item.thumbnail_images = thumbs.map((t) => ({
      __typename: "GifImage",
      url: t.url,
      width: t.width || 0,
      height: t.height || 0,
    }));
  }

  return item;
}
