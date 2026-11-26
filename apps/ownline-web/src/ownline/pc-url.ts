/** PinClode site for agent-facing links; set VITE_OWNLINE_PC_URL per build (test vs production). */
export const PC_URL: string = (import.meta.env.VITE_OWNLINE_PC_URL as string | undefined)?.trim() || 'https://pinclode.net/';
