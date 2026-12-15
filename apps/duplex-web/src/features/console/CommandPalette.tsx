import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { L } from '../../lib/i18n';
import { listTime, phoneText } from '../../lib/format';
import { Dialog } from '../../design/feedback';
import { IconChevron, IconCode, IconPhone, IconSearch } from '../../design/icons';
import type { InboxMessage } from './data';

type Hit = { key: string; group: string; title: string; sub: string; to: string; icon: 'page' | 'number' | 'code' };

const PAGES = (): Hit[] => [
  ['/app', L('总览', 'Overview')], ['/app/codes', L('验证码', 'Codes')], ['/app/numbers', L('我的号码', 'My numbers')],
  ['/app/forwarding', L('验证码转发', 'Forwarding')], ['/app/orders', L('订单', 'Orders')], ['/app/points', L('余额与充值', 'Balance & top-up')],
  ['/app/account', L('账号设置', 'Settings')], ['/app/invite', L('邀请好友', 'Invite friends')], ['/buy', L('租新号码', 'Get a number')],
].map(([to, title]) => ({ key: `page-${to}`, group: L('页面', 'Pages'), title: title!, sub: to!, to: to!, icon: 'page' as const }));

export function CommandPalette({ open, onClose, leases, messages }: { open: boolean; onClose: () => void; leases: OwnlineLease[]; messages: InboxMessage[] }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQuery(''); setActive(0); window.setTimeout(() => input.current?.focus(), 0); } }, [open]);

  const hits = useMemo(() => {
    const text = query.trim().toLowerCase();
    const digits = text.replace(/\D/g, '');
    const pages = PAGES().filter(hit => !text || hit.title.toLowerCase().includes(text) || hit.sub.includes(text));
    const numbers: Hit[] = leases.filter(lease => lease.status !== 'RELEASED' && (!digits || lease.number.includes(digits))).slice(0, 5).map(lease => ({
      key: `n-${lease.id}`, group: L('号码', 'Numbers'), title: phoneText(lease.number), sub: lease.unread ? L(`${lease.unread} 条未读`, `${lease.unread} unread`) : L('打开对话', 'Open messages'),
      to: `/app/n/${lease.id}`, icon: 'number',
    }));
    const codes: Hit[] = messages.filter(message => message.code && (!text || message.code.includes(text) || message.sender.toLowerCase().includes(text) || message.body.toLowerCase().includes(text)))
      .slice(0, text ? 6 : 3).map(message => ({
        key: `c-${message.id}`, group: L('验证码', 'Codes'), title: message.code!, sub: `${message.sender} · ${listTime(message.receivedAt)}`,
        to: `/app/n/${message.leaseId}?with=${encodeURIComponent(message.sender)}`, icon: 'code',
      }));
    return [...numbers, ...codes, ...pages];
  }, [query, leases, messages]);

  function go(hit: Hit | undefined) { if (!hit) return; onClose(); navigate(hit.to); }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(hits.length - 1, index + 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
    if (event.key === 'Enter') { event.preventDefault(); go(hits[active]); }
  }

  let lastGroup = '';
  return (
    <Dialog open={open} onClose={onClose} title={L('搜索', 'Search')} wide>
      <div className="dx-search">
        <IconSearch size={18} />
        <input
          ref={input} type="search" value={query} onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={onKeyDown}
          placeholder={L('号码、验证码、页面…', 'Numbers, codes, pages…')} aria-label={L('搜索', 'Search')}
          role="combobox" aria-expanded="true" aria-controls="dx-palette-list" aria-activedescendant={hits[active] ? `dx-hit-${active}` : undefined}
        />
      </div>
      <ul id="dx-palette-list" className="dx-rows dx-palette" role="listbox" aria-label={L('结果', 'Results')}>
        {hits.length === 0 ? <li className="dx-muted" style={{ padding: 16 }}>{L('没有找到', 'Nothing found')}</li> : null}
        {hits.map((hit, index) => {
          const header = hit.group !== lastGroup ? hit.group : null;
          lastGroup = hit.group;
          return (
            <li key={hit.key} role="presentation">
              {header ? <span className="dx-label dx-palette__group">{header}</span> : null}
              <button
                id={`dx-hit-${index}`} type="button" role="option" aria-selected={index === active}
                className="dx-row dx-palette__hit" onMouseEnter={() => setActive(index)} onClick={() => go(hit)}
              >
                <span className="dx-palette__icon">{hit.icon === 'code' ? <IconCode size={18} /> : hit.icon === 'number' ? <IconPhone size={18} /> : <IconChevron size={18} />}</span>
                <span className="dx-row__main">
                  <span className={hit.icon === 'code' ? 'dx-row__title dx-mono' : 'dx-row__title'}>{hit.title}</span>
                  <span className="dx-row__sub">{hit.sub}</span>
                </span>
                <span className="dx-row__end"><span className="dx-kbd">Enter</span></span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
