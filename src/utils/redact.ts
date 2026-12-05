/** Keys whose values never go to the logs. */
const SECRET_KEYS =
  /^(password|currentPassword|newPassword|code|otp|token|accessToken|apiKey|razorpay_signature|signature|image|images|secret)$/i;
const PHONE_KEYS = /phone|mobile|^to$|^from$|recipient/i;

/** "9876543210" -> "******3210"; also masks phone-like digit runs inside text. */
export function maskPhone(v: string): string {
  return v.replace(/\+?\d[\d\s-]{8,}\d/g, (m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length < 10 ? m : `******${digits.slice(-4)}`;
  });
}

/** A copy of a request body that is safe to log: secrets redacted, phones masked, long strings cut. */
export function redactForLog(value: unknown, key = '', depth = 0): unknown {
  if (key && SECRET_KEYS.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    const masked =
      PHONE_KEYS.test(key) || /\d{10}/.test(value) ? maskPhone(value) : value;
    return masked.length > 200
      ? `${masked.slice(0, 80)}…(${masked.length} chars)`
      : masked;
  }
  if (
    typeof value === 'number' &&
    PHONE_KEYS.test(key) &&
    String(value).length >= 10
  )
    return maskPhone(String(value));
  if (!value || typeof value !== 'object') return value;
  if (depth > 4) return '[…]';
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 20)
      .map((v) => redactForLog(v, key, depth + 1));
    return value.length > 20 ? [...items, `…(${value.length} items)`] : items;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      redactForLog(v, k, depth + 1),
    ]),
  );
}

/** "ramesh.patel@gmail.com" -> "ra***@gmail.com" */
export function maskEmail(email: string): string {
  const [user, domain] = String(email ?? '').split('@');
  if (!domain) return '***';
  return `${user.slice(0, 2)}***@${domain}`;
}
