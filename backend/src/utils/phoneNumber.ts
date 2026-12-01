export const isValidPhoneNumber = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return true;
  const compact = trimmed.replace(/[\s().-]/g, '');
  return /^\+?\d{7,15}$/.test(compact);
};

export const normalizePhoneNumber = (value?: string): string | undefined => {
  if (!value?.trim()) return undefined;
  return value.trim().replace(/[\s().-]/g, '');
};

/**
 * Best-effort conversion to E.164 for providers that need it (Exotel).
 * "+919876543210" stays as is; "09876543210" and "9876543210" get DEFAULT_COUNTRY_CODE (default +91);
 * "919876543210" (12 digits starting with 91) becomes "+919876543210".
 * Returns undefined when it cannot be made into a plausible E.164 number.
 */
export const toE164 = (value?: string): string | undefined => {
  const compact = normalizePhoneNumber(value);
  if (!compact) return undefined;
  const cc = (process.env.DEFAULT_COUNTRY_CODE?.trim() || '+91').replace(/[^\d+]/g, '');
  let out: string;
  if (compact.startsWith('+')) out = compact;
  else if (compact.startsWith('00')) out = `+${compact.slice(2)}`;
  else if (/^0\d{10}$/.test(compact)) out = `${cc}${compact.slice(1)}`;
  else if (/^\d{10}$/.test(compact)) out = `${cc}${compact}`;
  else if (/^91\d{10}$/.test(compact) && cc === '+91') out = `+${compact}`;
  else return undefined;
  return /^\+\d{7,15}$/.test(out) ? out : undefined;
};
