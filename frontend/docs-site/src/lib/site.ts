export const BASE_PATH = "/docs";
export const SITE_URL = "https://np.rhzy.ai/docs";
export const APP_URL = "https://np.rhzy.ai";

/** Native anchors/assets need the prefix; Next Link/router add it themselves. */
export function sitePath(path: string): string {
  return path.startsWith("/") &&
    !path.startsWith("//") &&
    path !== BASE_PATH &&
    !path.startsWith(`${BASE_PATH}/`)
    ? `${BASE_PATH}${path}`
    : path;
}

export function withoutBase(path: string): string {
  return path === BASE_PATH
    ? "/"
    : path.startsWith(`${BASE_PATH}/`)
      ? path.slice(BASE_PATH.length)
      : path;
}
