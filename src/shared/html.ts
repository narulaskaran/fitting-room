const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

export function formatNumber(n: number): string {
  return String(Math.round(n * 10) / 10);
}

export function normalizeKey(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/\s/g, '')
    .replaceAll('×', 'x');
}
