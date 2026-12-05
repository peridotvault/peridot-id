/**
 * Allowed catalogue icon values: a raster image URL (https or same-origin path),
 * or one of our own generated asset URLs — the uploaded logo proxy and the
 * bundled brand icons. Never a third-party SVG or a data: URI.
 */
export const IMAGE_URL =
  /^((https?:\/\/[^\s?#]+)?\/v1\/(tokens\/logo\?key=public%2F[a-z0-9_-]+%2F[^\s?#]+\.(png|jpe?g|webp)|providers\/[a-z0-9_-]+\/icon\.svg)|(https:\/\/[^\s?#]+|\/(?!\/)[^\s?#]*)\.(png|jpe?g|webp|gif|avif)(\?[^\s]*)?)$/i;
