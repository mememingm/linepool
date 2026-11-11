/** Display-only user number (U100023). The UUID remains the internal identifier. */
export function publicUserNo(publicNo: number | null | undefined): string {
  return publicNo == null ? '—' : `U${publicNo}`;
}
