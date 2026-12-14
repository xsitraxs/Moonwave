// Top-level login destinations only; asset domains are not navigation destinations.
const CHECK_HOSTS = new Set(["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com", "soundcloud.app", "accounts.google.com", "appleid.apple.com", "www.facebook.com", "facebook.com", "twitter.com", "x.com", "login.microsoftonline.com", "login.live.com"]);

export function checkMayNavigate(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && CHECK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

