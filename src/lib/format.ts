export function fmtNum(n: number): string {
  if (n >= 10_000_000) return `${Math.floor(n / 1_000_000)}M`;
  if (n >= 100_000) return `${Math.floor(n / 1000)}K`;
  return Math.floor(n).toLocaleString('en-US');
}

/** OSRS-style stack label colours: yellow < 100K, white < 10M, green beyond. */
export function stackColor(n: number): string {
  if (n >= 10_000_000) return '#3fdc5a';
  if (n >= 100_000) return '#ffffff';
  return '#f6e27a';
}
