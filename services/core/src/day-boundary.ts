/** Storefront calendar timezone. "Today" never depends on the database session timezone. */
export const SHOP_TIME_ZONE = 'Asia/Shanghai';
/** SQL timestamptz for the start of the current Asia/Shanghai day. */
export const shanghaiDayStart = `(date_trunc('day', now() AT TIME ZONE '${SHOP_TIME_ZONE}') AT TIME ZONE '${SHOP_TIME_ZONE}')`;
