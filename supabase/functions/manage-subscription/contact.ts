/** Canonical Kenyan phone numbers contain no query/filter punctuation. */
export function normalisePhone(value: string): string | null {
  let phone = value.trim().replace(/[\s-]/g, "");
  if (phone.startsWith("0")) phone = "+254" + phone.substring(1);
  else if (phone.startsWith("254")) phone = "+" + phone;
  else if (!phone.startsWith("+")) phone = "+254" + phone;
  return /^\+254\d{9}$/.test(phone) ? phone : null;
}

/** Values for a typed 'in' query, never interpolated into filter syntax. */
export function phoneSpellings(canonical: string): string[] {
  if (!/^\+254\d{9}$/.test(canonical)) throw new Error("Invalid canonical phone");
  return [canonical, canonical.slice(1), "0" + canonical.slice(4), canonical.slice(4)];
}
