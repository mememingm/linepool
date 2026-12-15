import type { NumberPlan as OwnlinePlan } from '@westripa/storefront-sdk';

/** Saving of a plan against the shortest plan, per day, in whole percent (0 when none). */
export function savingPercent(plan: OwnlinePlan, plans: OwnlinePlan[]): number {
  const base = plans.slice().sort((a, b) => a.days - b.days)[0];
  if (!base || base.days === plan.days) return 0;
  const perDayBase = base.points / base.days;
  const perDay = plan.points / plan.days;
  return Math.max(0, Math.round((1 - perDay / perDayBase) * 100));
}

/** Points per 30 days, rounded, for the "折合每月" hint. */
export function perMonth(plan: OwnlinePlan): number {
  return Math.round((plan.points / plan.days) * 30);
}
