/**
 * Referral capture: any OwnLine page opened with ?invite=CODE remembers the code for 30 days in a first-party cookie
 * (`ol_invite`). The register endpoint reads that cookie to bind the new account to its inviter; the form is unchanged.
 */
const COOKIE = 'ol_invite';
const VALID = /^[A-Z0-9]{4,16}$/;

export function captureInvite(search = typeof window === 'undefined' ? '' : window.location.search) {
  const code = new URLSearchParams(search).get('invite')?.trim().toUpperCase();
  if (!code || !VALID.test(code)) return;
  try { document.cookie = `${COOKIE}=${code}; Max-Age=${30 * 86400}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`; } catch { /* cookies may be blocked */ }
}
export function pendingInvite() {
  if (typeof document === 'undefined') return null;
  const match = new RegExp(`(?:^|; )${COOKIE}=([A-Z0-9]{4,16})`).exec(document.cookie);
  return match?.[1] ?? null;
}
export function inviteLink(code: string) { return `${window.location.origin}/?invite=${encodeURIComponent(code)}`; }

captureInvite();
