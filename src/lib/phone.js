export function normalizePhone(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim();
  if (!raw) return null;

  const hasLeadingPlus = raw.startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    throw new Error("Enter a valid phone number with 8 to 15 digits");
  }

  return `${hasLeadingPlus ? "+" : ""}${digits}`;
}

export function isValidPhone(value) {
  try {
    return Boolean(normalizePhone(value));
  } catch {
    return false;
  }
}

/**
 * A number with its country code, like +201001234567, or null when the country
 * can't be told. Egyptian mobiles may be typed the local way (010…); any other
 * local number is refused rather than guessed, so nobody messages a stranger.
 */
export function internationalPhone(value) {
  const raw = String(value ?? "").replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).trim();
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (/^01[0125]\d{8}$/.test(digits)) digits = `2${digits}`;
  return /^[1-9]\d{9,14}$/.test(digits) ? `+${digits}` : null;
}
