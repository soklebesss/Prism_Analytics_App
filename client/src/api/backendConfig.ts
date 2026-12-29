const STORAGE_KEY_API_BASE = 'prism_api_base_url';

function normalizeBaseUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function getEnvApiBaseUrl(): string {
  const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_API_BASE_URL;
  return normalizeBaseUrl(envVal);
}

export function getStoredApiBaseUrl(): string {
  try {
    return normalizeBaseUrl(window.localStorage.getItem(STORAGE_KEY_API_BASE));
  } catch {
    return '';
  }
}

export function getApiBaseUrl(): string {
  return getStoredApiBaseUrl() || getEnvApiBaseUrl();
}

export function setApiBaseUrl(url: string | null): void {
  const normalized = normalizeBaseUrl(url);
  try {
    if (normalized) {
      window.localStorage.setItem(STORAGE_KEY_API_BASE, normalized);
    } else {
      window.localStorage.removeItem(STORAGE_KEY_API_BASE);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function isStaticHostingEnvironment(): boolean {
  const envFlag =
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_GITHUB_PAGES === 'true';
  if (envFlag) return true;
  if (typeof window !== 'undefined' && window.location?.hostname?.endsWith('.github.io')) {
    return true;
  }
  return false;
}

/**
 * Browser-Only Mode activates automatically on static hosting (GitHub Pages)
 * whenever no remote backend URL has been configured.
 */
export function isBrowserMode(): boolean {
  if (getApiBaseUrl()) return false;
  return isStaticHostingEnvironment();
}

export function resolveApiUrl(path: string): string {
  const base = getApiBaseUrl();
  if (!base) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}
