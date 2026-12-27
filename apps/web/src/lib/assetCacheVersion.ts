let activeCacheVersion: string | null = null;
const listeners = new Set<(version: string | null, changed: boolean) => void>();

export function normalizeAssetCacheVersion(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9._-]+/g, '-');
}

export function getActiveAssetCacheVersion(): string | null {
  return activeCacheVersion;
}

export function setActiveAssetCacheVersion(version: string | null | undefined): void {
  if (!version) return;
  const norm = normalizeAssetCacheVersion(version);
  if (!norm) return;
  const changed = activeCacheVersion !== null && activeCacheVersion !== norm;
  if (activeCacheVersion === norm) return;
  activeCacheVersion = norm;
  for (const listener of listeners) {
    try {
      listener(norm, changed);
    } catch {
      // ignore listener errors
    }
  }
}

export function resetActiveAssetCacheVersion(): void {
  activeCacheVersion = null;
}

export function onAssetCacheVersionChange(
  listener: (version: string | null, changed: boolean) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
