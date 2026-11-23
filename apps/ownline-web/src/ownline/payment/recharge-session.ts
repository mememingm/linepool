const LAST_RECHARGE_ID = 'ownline:last-recharge-id';

export function readLastRechargeId() {
  try { return window.sessionStorage.getItem(LAST_RECHARGE_ID); }
  catch { return null; }
}

export function rememberRecharge(id: string) {
  try { window.sessionStorage.setItem(LAST_RECHARGE_ID, id); }
  catch { /* session storage may be unavailable */ }
}

export function forgetRecharge(id: string) {
  try {
    if (window.sessionStorage.getItem(LAST_RECHARGE_ID) === id) window.sessionStorage.removeItem(LAST_RECHARGE_ID);
  } catch { /* session storage may be unavailable */ }
}
