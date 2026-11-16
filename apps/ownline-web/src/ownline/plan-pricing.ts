export type PricedDuration = { days: number; points: number };

/** Round a duration's price to the equivalent for 30 days. */
export function monthlyEquivalent(points: number, days: number) {
  return Math.round(points * 30 / days);
}

/** Compare a duration with the configured 30-day price; null means no 30-day baseline. */
export function savingsPercent(plan: PricedDuration, monthlyPoints: number | null) {
  if (!monthlyPoints || monthlyPoints <= 0) return null;
  return Math.round((1 - (plan.points * 30 / plan.days) / monthlyPoints) * 100);
}

/** A duration costs more than buying 30-day plans for the same span. */
export function exceedsMonthlyTotal(plan: PricedDuration, monthlyPoints: number | null) {
  return plan.days > 30 && monthlyPoints !== null && plan.points * 30 > monthlyPoints * plan.days;
}
