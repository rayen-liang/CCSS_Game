const STORAGE_MAIN_URL_KEY = "ccss_game_main_url";
export const DEFAULT_CCSS_MAIN_URL = "https://ccss-learning.vercel.app";

export function resolveCcssMainUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get("main_url") || params.get("origin");
  if (fromQuery) {
    try {
      const parsed = new URL(fromQuery);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const clean = `${parsed.protocol}//${parsed.host}`;
        window.localStorage.setItem(STORAGE_MAIN_URL_KEY, clean);
        return clean;
      }
    } catch {
      // Ignore malformed query origin.
    }
  }
  const saved = window.localStorage.getItem(STORAGE_MAIN_URL_KEY);
  if (saved) return saved;
  return import.meta.env.VITE_CCSS_MAIN_URL || DEFAULT_CCSS_MAIN_URL;
}

export function buildMainSsoRelinkUrl(tab = "home"): string {
  const mainUrl = resolveCcssMainUrl();
  const safeTab = ["home", "battle", "grid", "city", "reorder", "worldboss", "shop", "mistakes", "wheel", "ranking", "unlocks"].includes(tab) ? tab : "home";
  const returnPath = safeTab === "city" ? "/word-city/" : "/";
  const returnUrl = `${window.location.origin}${returnPath}?tab=${safeTab}&main_url=${encodeURIComponent(mainUrl)}`;
  return `${mainUrl}/?game_sso=${encodeURIComponent(returnUrl)}`;
}

export function formatClockCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0
    ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, {
    credentials: "include",
    ...options,
    headers,
  });
  const text = await response.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { detail: text };
    }
  }
  if (!response.ok) {
    const message =
      data?.detail || data?.message || data?.error || `HTTP ${response.status}`;
    const error = new Error(message) as Error & { status?: number; payload?: any };
    error.status = response.status;
    error.payload = data;
    throw error;
  }
  return data as T;
}

export function uid(prefix = "req"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
