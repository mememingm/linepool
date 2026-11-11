import { useMemo, useState } from 'react';
import type { PcConnection, PcNumber } from '../../api/contracts';
import { regionName } from '../../admin/primitives';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import { CommandEmpty, CommandGroup, CommandItem } from '../../ui/command';
import { canReceive, numberState, numberStateLabels, type NumberState } from '../pc/shared';
import type { Tone } from './diagnosis';
import { PICKER_LIMIT, Picker, PickerItem, PickerMore } from './Picker';
import { Pill } from './primitives';

/** Phone digits for matching: `+`, spaces and `-` are ignored. */
export const phoneKey = (value: string) => value.replace(/[\s+-]/g, '');

/**
 * Matches anywhere in the number. From three characters on, numbers that end with the query come first,
 * so typing the last digits finds the number in one step. Input order is otherwise kept.
 */
export function matchNumbers<T extends { phoneNumber: string }>(numbers: T[], query: string): T[] {
  const term = phoneKey(query.trim());
  if (!term) return numbers;
  const tail: T[] = [], rest: T[] = [];
  for (const number of numbers) {
    const key = phoneKey(number.phoneNumber);
    if (!key.includes(term)) continue;
    (term.length >= 3 && key.endsWith(term) ? tail : rest).push(number);
  }
  return [...tail, ...rest];
}

const stateTones: Record<NumberState, Tone> = { AVAILABLE: 'ok', EXPIRED: 'warn', SOURCE_MISSING: 'bad', UNSUPPORTED: 'mute' };
type Scope = 'ok' | 'all' | 'off';
const scopes: Array<[Scope, string]> = [['ok', '可取码'], ['all', '全部'], ['off', '不可用']];

function NumberRow({ number, receivable, now }: { number: PcNumber; receivable: boolean; now: number }) {
  const p = useDisplayPreferences();
  const state = numberState(number, now);
  return <>
    <span className="lp-console-mono lp-console-picker-phone">{number.phoneNumber}</span>
    <span className="lp-console-picker-meta">{regionName(number.regionId)}</span>
    <Pill tone={receivable ? stateTones[state] : 'mute'} dot={false}>{p.t(numberStateLabels[state])}</Pill>
  </>;
}

/** Number picker for the code desk. Selection keeps the existing `?numberId=` navigation in the caller. */
export function NumberPicker({ numbers, connection, value, onChange, disabled, recentIds }: {
  numbers: PcNumber[]; connection: PcConnection; value: string; onChange: (id: string) => void; disabled?: boolean; recentIds: string[];
}) {
  const p = useDisplayPreferences();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const now = Date.now();
  // Sorted once per session; counts use the same shared states as the inventory page.
  const sorted = useMemo(() => {
    const at = Date.now();
    return [...numbers].sort((a, b) => phoneKey(a.phoneNumber).localeCompare(phoneKey(b.phoneNumber)))
      .map(number => ({ number, receivable: canReceive(number, connection, at), state: numberState(number, at) }));
  }, [numbers, connection]);
  const availableCount = sorted.filter(row => row.state === 'AVAILABLE').length;
  const stateCount = (state: NumberState) => sorted.filter(row => row.state === state).length;
  const offTitle = `${p.t('已到期')} ${p.n(stateCount('EXPIRED'))} · ${p.t('已从 PC 消失')} ${p.n(stateCount('SOURCE_MISSING'))} · ${p.t('本站不可用')} ${p.n(stateCount('UNSUPPORTED'))}`;
  const [scope, setScope] = useState<Scope>(() => availableCount ? 'ok' : 'all');
  const counts: Record<Scope, number> = { ok: availableCount, all: sorted.length, off: sorted.length - availableCount };
  const inScope = (row: { state: NumberState }, which: Scope) => which === 'all' || (which === 'ok' ? row.state === 'AVAILABLE' : row.state !== 'AVAILABLE');

  const term = query.trim();
  const byPhone = useMemo(() => matchNumbers(sorted.map(row => ({ ...row, phoneNumber: row.number.phoneNumber })), term), [sorted, term]);
  const recent = term ? [] : recentIds.map(id => sorted.find(row => row.number.id === id)).filter((row): row is (typeof sorted)[number] => Boolean(row)).slice(0, 5);
  const recentSet = new Set(recent.map(row => row.number.id));
  const results = byPhone.filter(row => inScope(row, scope) && !recentSet.has(row.number.id));
  const elsewhere = term && !results.length ? byPhone.length : 0;
  const selected = sorted.find(row => row.number.id === value);

  function pick(id: string) { setOpen(false); setQuery(''); if (id !== value) onChange(id); }

  const toolbar = <div className="lp-console-picker-scopes" role="group" aria-label={p.t('号码范围')}>
    {scopes.map(([key, label]) => <button key={key} type="button" className="lp-console-chip" aria-pressed={scope === key} title={key === 'off' ? offTitle : undefined} onClick={() => setScope(key)}>{p.t(label)}<b>{p.n(counts[key])}</b></button>)}
  </div>;

  return <Picker label={p.t('选择取码号码')} variant="board" disabled={disabled} open={open} onOpenChange={setOpen} query={query} onQuery={setQuery} placeholder={p.t('输入号码，后几位即可')} toolbar={toolbar}
    value={selected ? <NumberRow number={selected.number} receivable={selected.receivable} now={now} /> : <span>{p.t('全部号码')}</span>}>
    {!elsewhere && <CommandEmpty>{p.t('没有匹配的号码')}</CommandEmpty>}
    {!term && <PickerItem value="__all" selected={!value} onSelect={() => pick('')}><span>{p.t('全部号码')}</span></PickerItem>}
    {recent.length > 0 && <CommandGroup heading={p.t('最近收到短信')}>{recent.map(row => <PickerItem key={`r${row.number.id}`} value={`recent:${row.number.id}`} selected={row.number.id === value} onSelect={() => pick(row.number.id)}><NumberRow number={row.number} receivable={row.receivable} now={now} /></PickerItem>)}</CommandGroup>}
    {results.length > 0 && <CommandGroup heading={term ? p.t('匹配的号码') : p.t(scopes.find(([key]) => key === scope)![1])}>
      {results.slice(0, PICKER_LIMIT).map(row => <PickerItem key={row.number.id} value={row.number.id} selected={row.number.id === value} onSelect={() => pick(row.number.id)}><NumberRow number={row.number} receivable={row.receivable} now={now} /></PickerItem>)}
    </CommandGroup>}
    {elsewhere > 0 && <CommandItem value="__scope_all" className="lp-console-picker-item" onSelect={() => setScope('all')}><span className="lp-console-picker-hint">{p.t('当前分类没有匹配；在全部号码中查看 {count} 个匹配', { count: p.n(elsewhere) })}</span></CommandItem>}
    {results.length > PICKER_LIMIT && <PickerMore>{p.t('还有 {count} 个号码，输入更多数字缩小范围', { count: p.n(results.length - PICKER_LIMIT) })}</PickerMore>}
  </Picker>;
}
