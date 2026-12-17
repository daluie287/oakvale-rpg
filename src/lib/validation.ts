export const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
export const PIN_RE = /^\d{4}$/;

export function validateCredentials(username: string, pin: string): string | null {
  if (!USERNAME_RE.test(username)) return 'Username must be 3\u201320 letters, numbers or underscores.';
  if (!PIN_RE.test(pin)) return 'PIN must be exactly 4 digits.';
  return null;
}
