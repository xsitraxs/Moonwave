let fetcher = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
let troubleReports = 0;

export function setFetch(next) {
  fetcher = next;
}

export function reset() {
  fetcher = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
  troubleReports = 0;
}

export function troubleCount() {
  return troubleReports;
}

export const API_V2 = "https://api-v2.soundcloud.com";
export const API_HOST = "api-v2.soundcloud.com";
export const scSession = () => ({ fetch: (...args) => fetcher(...args) });
export const chromeUserAgent = () => "Moonwave test agent";
export const log = () => {};
export const reportNetTrouble = async () => {
  troubleReports++;
  return false;
};
