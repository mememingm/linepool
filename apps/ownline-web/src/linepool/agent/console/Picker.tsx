import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '../../ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { Sheet, SheetContent, SheetTitle } from '../../ui/sheet';

/** Rows rendered at most; the rest is reached by typing, so large lists never need virtualisation. */
export const PICKER_LIMIT = 50;
const MOBILE_QUERY = '(max-width: 640px)';

function useMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(MOBILE_QUERY);
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return mobile;
}

export type PickerVariant = 'board' | 'toolbar' | 'field';

/**
 * Searchable picker: a Popover on desktop and a bottom Sheet at ≤640px, both wrapping ui/command.
 * Filtering is done by the caller (`shouldFilter={false}`), so the order of the rows is exactly what the caller renders.
 */
export function Picker({ label, value, variant, disabled, open, onOpenChange, query, onQuery, placeholder, toolbar, children }: {
  label: string; value: ReactNode; variant: PickerVariant; disabled?: boolean; open: boolean; onOpenChange: (open: boolean) => void;
  query: string; onQuery: (value: string) => void; placeholder: string; toolbar?: ReactNode; children: ReactNode;
}) {
  const p = useDisplayPreferences();
  const mobile = useMobile();
  const theme = `lp-console lp-console-picker${p.theme === 'dark' ? ' lp-console-dark' : ''}`;
  const change = (next: boolean) => { onOpenChange(next); if (!next) onQuery(''); };
  const panel = <Command shouldFilter={false} label={label} className="lp-console-picker-cmd">
    <CommandInput autoFocus value={query} onValueChange={onQuery} placeholder={placeholder} aria-label={placeholder} />
    {toolbar}
    <CommandList>{children}</CommandList>
  </Command>;
  const trigger = <button type="button" className="lp-console-picker-trigger" data-variant={variant} disabled={disabled} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={mobile ? () => change(true) : undefined}>
    <span className="lp-console-picker-value">{value}</span><ChevronDown size={16} aria-hidden="true" className="lp-console-picker-caret" />
  </button>;
  if (mobile) return <>
    {trigger}
    <Sheet open={open} onOpenChange={change}>
      <SheetContent side="bottom" className={`${theme} lp-console-picker-sheet`} data-theme={p.theme} aria-describedby={undefined}>
        <SheetTitle className="lp-console-picker-title">{label}</SheetTitle>
        {panel}
      </SheetContent>
    </Sheet>
  </>;
  return <Popover open={open} onOpenChange={change}>
    <PopoverTrigger asChild>{trigger}</PopoverTrigger>
    <PopoverContent align="start" sideOffset={6} className={theme} data-theme={p.theme}>{panel}</PopoverContent>
  </Popover>;
}

/** One picker row: a check mark for the current value, then the caller's content. */
export function PickerItem({ value, selected, onSelect, children }: { value: string; selected?: boolean; onSelect: () => void; children: ReactNode }) {
  return <CommandItem value={value} onSelect={onSelect} className="lp-console-picker-item" data-current={selected || undefined}>
    <Check size={15} aria-hidden="true" className="lp-console-picker-check" />{children}
  </CommandItem>;
}

/** Footer shown when more rows matched than were rendered. */
export function PickerMore({ children }: { children: ReactNode }) {
  return <div className="lp-console-picker-more" role="note">{children}</div>;
}

/** Platform picker: platforms are admin-defined and may grow past 50, so it searches instead of listing everything. */
export function PlatformPicker({ platforms, value, onChange, allLabel, variant, disabled, label }: {
  platforms: Array<{ id: string; name: string }>; value: string; onChange: (id: string) => void; allLabel?: string; variant: PickerVariant; disabled?: boolean; label: string;
}) {
  const p = useDisplayPreferences();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!term) return platforms;
    const hits = platforms.filter(platform => platform.name.toLowerCase().includes(term) || platform.id.toLowerCase().includes(term));
    const starts = (platform: { name: string }) => platform.name.toLowerCase().startsWith(term) ? 0 : 1;
    return hits.sort((a, b) => starts(a) - starts(b));
  }, [platforms, term]);
  const current = platforms.find(platform => platform.id === value);
  function pick(id: string) { onChange(id); setOpen(false); setQuery(''); }
  return <Picker label={p.t(label)} variant={variant} disabled={disabled} open={open} onOpenChange={setOpen} query={query} onQuery={setQuery} placeholder={p.t('搜索平台')}
    value={current ? current.name : value ? value : <span className="lp-console-picker-placeholder">{p.t(allLabel ?? '选择平台')}</span>}>
    <CommandEmpty>{p.t('没有匹配的平台')}</CommandEmpty>
    {allLabel && !term && <PickerItem value="__all" selected={!value} onSelect={() => pick('')}><span>{p.t(allLabel)}</span></PickerItem>}
    {matches.slice(0, PICKER_LIMIT).map(platform => <PickerItem key={platform.id} value={platform.id} selected={platform.id === value} onSelect={() => pick(platform.id)}><span>{platform.name}</span></PickerItem>)}
    {matches.length > PICKER_LIMIT && <PickerMore>{p.t('还有 {count} 个平台，输入更多文字缩小范围', { count: p.n(matches.length - PICKER_LIMIT) })}</PickerMore>}
  </Picker>;
}
