/**
 * NANP US Area Code -> IANA Timezone mapping + local send-window scheduler.
 * Ensures proactive outbound SMS strictly respects the recipient's local waking hours
 * (e.g. 09:00 - 20:30 local time) to protect carrier deliverability & TCPA hygiene.
 */

const PACIFIC = new Set([
  '206', '209', '213', '253', '279', '310', '323', '341', '360', '408', '415', '424', '425', '442', '458',
  '503', '509', '510', '530', '541', '559', '562', '564', '619', '626', '628', '650', '657', '661', '669',
  '702', '707', '714', '725', '747', '760', '775', '805', '818', '820', '831', '858', '909', '916', '925',
  '949', '951', '971',
]);

const ARIZONA = new Set(['480', '520', '602', '623', '928']);

const MOUNTAIN = new Set([
  '208', '303', '307', '385', '406', '435', '505', '575', '719', '720', '801', '915', '970', '983',
]);

const ALASKA = new Set(['907']);
const HAWAII = new Set(['808']);

const CENTRAL = new Set([
  '205', '210', '214', '217', '218', '224', '225', '228', '251', '254', '256', '262', '270', '281', '308',
  '309', '312', '314', '316', '318', '319', '320', '325', '331', '334', '337', '346', '361', '364', '402',
  '405', '409', '414', '417', '430', '432', '447', '469', '479', '501', '502', '504', '507', '512', '515',
  '531', '534', '539', '563', '573', '580', '601', '605', '608', '612', '615', '618', '620', '629', '630',
  '636', '641', '651', '660', '662', '682', '701', '708', '712', '713', '715', '726', '731', '737', '763',
  '769', '773', '779', '785', '806', '812', '815', '816', '817', '830', '832', '847', '850', '870', '901',
  '903', '913', '918', '920', '931', '936', '938', '940', '945', '952', '956', '972', '979', '985',
]);

/** Maps an E.164 US phone number (`+1AAABBBCCCC`) to its recipient IANA timezone. Defaults to America/New_York. */
export function resolveUsTimezone(peer: string): string {
  const match = /^\+1([2-9]\d{2})\d{7}$/.exec(peer.trim());
  if (!match) return 'America/New_York';
  const area = match[1]!;
  if (PACIFIC.has(area)) return 'America/Los_Angeles';
  if (ARIZONA.has(area)) return 'America/Phoenix';
  if (MOUNTAIN.has(area)) return 'America/Denver';
  if (CENTRAL.has(area)) return 'America/Chicago';
  if (ALASKA.has(area)) return 'America/Anchorage';
  if (HAWAII.has(area)) return 'Pacific/Honolulu';
  return 'America/New_York';
}

const hourFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getLocalHourAndMinute(timezone: string, date: Date): { hour: number; minute: number } {
  let fmt = hourFormatterCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    });
    hourFormatterCache.set(timezone, fmt);
  }
  const parts = fmt.formatToParts(date);
  const rawHour = Number(parts.find(p => p.type === 'hour')?.value ?? '12');
  const minute = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
  return { hour: rawHour === 24 ? 0 : rawHour, minute };
}

/**
 * Checks whether `now` falls inside `[startHour, endHour)` in the recipient's local timezone.
 * Supports normal daytime windows (e.g. 9..20) cleanly.
 */
export function isWithinLocalSendWindow(
  timezone: string,
  startHour: number,
  endHour: number,
  now = new Date(),
): boolean {
  const { hour } = getLocalHourAndMinute(timezone, now);
  if (startHour === endHour) return true;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

/**
 * Estimates the next UTC timestamp when the recipient's local window opens (with small random jitter),
 * so leads outside their waking window are deferred cleanly without busy-looping.
 */
export function nextLocalWindowOpenAt(
  timezone: string,
  startHour: number,
  endHour: number,
  now = new Date(),
): Date {
  if (isWithinLocalSendWindow(timezone, startHour, endHour, now)) return now;
  const { hour, minute } = getLocalHourAndMinute(timezone, now);
  let deltaHours = startHour - hour;
  if (deltaHours <= 0) deltaHours += 24;
  const deltaMinutes = Math.max(5, deltaHours * 60 - minute + Math.floor(Math.random() * 25));
  return new Date(now.getTime() + deltaMinutes * 60_000);
}
