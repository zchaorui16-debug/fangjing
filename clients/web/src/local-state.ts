export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
  catch { return fallback; }
}
export function saveLocal(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
export function readValue(key: string, fallback = ''): string {
  try { return localStorage.getItem(key) ?? fallback; }
  catch { return fallback; }
}
export function saveValue(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true; }
  catch { return false; }
}
export function removeValue(key: string): boolean {
  try { localStorage.removeItem(key); return true; }
  catch { return false; }
}
export function readTextMap(key: string): Record<string, string> {
  const value = readLocal<unknown>(key, {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, text]) => typeof text === 'string' && text.length <= 2000)) as Record<string, string>;
}
export function readPositionMap(key: string): Record<string, number> {
  const value = readLocal<unknown>(key, {});
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, position]) => typeof position === 'number' && Number.isFinite(position) && position >= 0)) as Record<string, number>;
}
