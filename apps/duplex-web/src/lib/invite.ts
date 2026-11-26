/**
 * Referral capture: any page opened with ?invite=CODE remembers the code for 30 days in a first-party cookie
 * (`ol_invite`, the shared lease-family name). The register endpoint reads that cookie to bind the new account.
 */
const COOKIE = 'ol_invite';
const VALID = /^[A-Z0-9]{4,16}$/;

export function captureInvite(search = typeof window === 'undefined' ? '' : window.location.search) {
  const code = new URLSearchParams(search).get('invite')?.trim().toUpperCase();
  if (!code || !VALID.test(code)) return;
  try { document.cookie = `${COOKIE}=${code}; Max-Age=${30 * 86400}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`; } catch { /* cookies may be blocked */ }
}
