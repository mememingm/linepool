import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import type { AdminPlatform } from '@linepool/contracts/admin';
import { queryClient, workspaceApi as api } from '../api/query-client';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { useDisplayPreferences } from '../preferences/useDisplayPreferences';
import { apiMessage } from '../workspace-reference/workspace-data';
import { ActionButton, Badge, DateText, Modal, State, Table } from './primitives';
import { CodeRuleModal } from './ReceivingControls';
import { useAdminQueryActivity } from './Presentation';

export const adminPlatformsKey = ['admin-platforms'] as const;
export function useAdminPlatforms(revision = 0) {
  const platforms = useQuery({ queryKey: [...adminPlatformsKey, revision], queryFn: async ({ signal }) => (await api.adminPlatforms({ signal })).data, staleTime: 0, placeholderData: keepPreviousData }, queryClient);
  useAdminQueryActivity(platforms.isFetching);
  return platforms;
}

function PlatformEditor({ platform, onClose, onSaved }: { platform: AdminPlatform | null; onClose: () => void; onSaved: () => void }) {
  const p = useDisplayPreferences();
  const [id, setId] = useState(platform?.id ?? '');
  const [name, setName] = useState(platform?.name ?? '');
  const [isActive, setActive] = useState(platform?.isActive ?? true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Turning an on-sale platform off stops every shop's new sales on it, so it is called out and confirmed explicitly.
  const disabling = Boolean(platform?.isActive) && !isActive;
  async function save() {
    if (busy) return;
    setBusy(true); setError('');
    try { await api.adminSavePlatform({ id: id.trim(), name, isActive, reason }, !platform); onSaved(); }
    catch (cause) { setError(apiMessage(cause)); }
    finally { setBusy(false); }
  }
  return <Modal title={p.t(platform ? '编辑平台' : '新增平台')} onClose={onClose} busy={busy}><form onSubmit={event => { event.preventDefault(); void save(); }}><div className="lp-admin-dialog-body"><fieldset className="lp-admin-form-grid" disabled={busy}>
    {platform ? <div className="lp-admin-field-note"><span>{p.t('平台 ID')}</span><strong className="lp-admin-mono">{platform.id}</strong><small>{p.t('平台 ID 创建后不能修改。')}</small></div>
      : <label>{p.t('平台 ID')}<Input required pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,39}" maxLength={40} value={id} onChange={event => setId(event.target.value)} />
        <small>{p.t('例如 Telegram、Discord。字母、数字、点、下划线或短横线，创建后不能修改。')}</small></label>}
    <label>{p.t('显示名称')}<Input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
    <label className="lp-admin-checkbox lp-admin-span"><Checkbox checked={isActive} onCheckedChange={value => setActive(value === true)} />{p.t('启用（用户可以看到并购买该平台的商品）')}</label>
    {disabling && <p className="lp-admin-warning lp-admin-span" role="alert">{p.t('停用后，所有店铺在这个平台上的商品都会停止新的销售；已经卖出的服务不受影响。确认要停用吗？')}</p>}
    <label className="lp-admin-span">{p.t('操作原因')}<Input required minLength={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /><small>{p.t('会写入操作记录（至少 3 个字）。')}</small></label>
    {error && <p className="lp-admin-error lp-admin-span" role="alert">{error}</p>}
  </fieldset></div><footer><ActionButton onClick={onClose} disabled={busy}>{p.t('取消')}</ActionButton><ActionButton type="submit" variant="accent" busy={busy} disabled={reason.trim().length < 3 || !name.trim() || (!platform && !id.trim())}>{p.t(disabling ? '确认停用并保存' : '保存平台')}</ActionButton></footer></form></Modal>;
}

/** Administrator-defined platforms, each with its own recognition rule opened from the row. */
export default function PlatformsPage({ revision, rulePlatform = '' }: { revision: number; rulePlatform?: string }) {
  const p = useDisplayPreferences();
  const platforms = useAdminPlatforms(revision);
  const [editor, setEditor] = useState<AdminPlatform | null | undefined>();
  const [rule, setRule] = useState<string>(rulePlatform);
  const [notice, setNotice] = useState('');
  const ruleTarget = platforms.data?.find(platform => platform.id === rule);
  return <>
    <div className="lp-admin-section-heading"><p className="lp-admin-context">{p.t('每个平台有自己的识别规则，决定哪些短信算这个平台、验证码怎么取。停用平台会停止新的销售，已售服务不受影响。')}</p>
      <ActionButton variant="accent" onClick={() => { setNotice(''); setEditor(null); }}><Plus size={16} />{p.t('新增平台')}</ActionButton></div>
    {notice && <p className="lp-pc-notice lp-pc-inline" role="status">{notice}</p>}
    <State loading={platforms.isPending} error={platforms.error ? apiMessage(platforms.error) : ''} data={platforms.data} retry={() => void platforms.refetch()} empty={platforms.data?.length === 0} columns={6} />
    {Boolean(platforms.data?.length) && <Table label={p.t('平台管理')} columns={[p.t('平台'), p.t('状态'), p.t('店铺在售商品'), p.t('未卖出的号码'), p.t('识别规则'), p.t('创建时间'), '']}>{platforms.data!.map(platform => <tr key={platform.id}>
      <td><strong>{platform.name}</strong>{platform.name !== platform.id && <small>{platform.id}</small>}</td>
      <td><Badge value={platform.isActive ? 'ACTIVE' : 'DISABLED'} /></td>
      <td className="lp-admin-numeric">{platform.shopProductsOnSale === undefined ? '—' : p.n(platform.shopProductsOnSale)}</td>
      <td className="lp-admin-numeric">{p.n(platform.availableSlots)}</td>
      <td><span className="lp-admin-status" data-tone={platform.codeRuleEnabled ? 'success' : 'warning'}>{p.t(platform.codeRuleEnabled ? '已启用' : '未启用')}</span></td>
      <td><DateText value={platform.createdAt} /></td>
      <td><div className="lp-admin-row-actions"><ActionButton size="sm" onClick={() => { setNotice(''); setRule(platform.id); }}>{p.t('识别规则')}</ActionButton><ActionButton size="sm" variant="ghost" onClick={() => { setNotice(''); setEditor(platform); }}>{p.t('改名 / 启停')}</ActionButton></div></td>
    </tr>)}</Table>}
    {Boolean(platforms.data?.length) && <p className="lp-admin-context">{p.t('“未卖出的号码”是这个平台上还没卖出的号码，不管有没有商品在卖；概览和号码管理里的“可售”只算已经有商品在卖的号码，所以通常更少。')}</p>}
    {editor !== undefined && <PlatformEditor key={editor?.id ?? 'new'} platform={editor} onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); setNotice(p.t('平台已保存，库存已按平台更新。')); void queryClient.invalidateQueries({ queryKey: adminPlatformsKey }); }} />}
    {ruleTarget && <CodeRuleModal platformId={ruleTarget.id} platformName={ruleTarget.name} onClose={() => setRule('')} onSaved={() => { setRule(''); void queryClient.invalidateQueries({ queryKey: adminPlatformsKey }); void queryClient.invalidateQueries({ queryKey: ['admin-platform-code-rule'] }); }} />}
  </>;
}
