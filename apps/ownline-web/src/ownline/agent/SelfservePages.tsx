import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Globe2, History, ImagePlus, Store, Trash2, Users } from 'lucide-react';
import type { OwnlineAgentBuyer, OwnlineAgentDomain, OwnlineAgentPointsInput, OwnlineAgentOpenShopInput, OwnlineShopBrand, OwnlineShopProfileInput } from '@linepool/contracts/ownline';
import { api, idempotencyKey, OwnlineApiError } from '../api';
import { Button, CopyButton, ErrorBox, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { useSite } from '../site';
import { Empty, PageHead, Pager, Panel, Pill, SearchField, SkeletonRows } from '../console/kit';
import { L, LOCALE } from '../i18n';
import { centsFromInput, dollarsForInput, usd } from '../money';

type Shop = { slug: string; status: 'ACTIVE' | 'SUSPENDED'; kind: 'OFFICIAL' | 'AGENT'; profile: OwnlineShopProfileInput; brand: OwnlineShopBrand; primaryHost: string | null; shopHost: string | null };
type ShopState = { data?: Shop | null; error?: unknown; loading: boolean; reload: () => void };
type AreaSummary = { area: string; total: number; available: number };
type Domain = OwnlineAgentDomain;
type Profile = OwnlineAgentOpenShopInput['profile'];
type PointsOperation = { buyer: OwnlineAgentBuyer; input: OwnlineAgentPointsInput; key: string };
type DomainAction = { kind: 'activate' | 'disable'; domain: Domain };

const THEMES: [OwnlineShopProfileInput['theme'], string][] = [
  ['teal', L('墨绿', 'Ink green')], ['ink', L('墨黑', 'Ink black')], ['amber', L('琥珀', 'Amber')],
  ['rose', L('朱砂', 'Vermilion')], ['violet', L('紫藤', 'Wisteria')], ['slate', L('黛蓝', 'Indigo')],
];
const ASSETS = [
  { kind: 'LOGO' as const, label: L('店铺 Logo', 'Shop logo'), field: 'logoUrl' as const },
  { kind: 'FAVICON' as const, label: L('浏览器图标', 'Browser icon'), field: 'faviconUrl' as const },
];
const ASSET_TYPES: Record<string, true> = { 'image/png': true, 'image/jpeg': true, 'image/webp': true, 'image/x-icon': true };
/** Browsers disagree on the ICO media type (Firefox: image/vnd.microsoft.icon); the API accepts image/x-icon only. */
function normalizeAsset(file: File): File {
  const ico = file.type === 'image/vnd.microsoft.icon' || (!file.type && /\.ico$/i.test(file.name));
  return ico ? new File([file], file.name, { type: 'image/x-icon' }) : file;
}
const MAX_ASSET_BYTES = 512 * 1024;

function profileFor(name = ''): Profile {
  return { name, intro: '', contact: '', footer: '', theme: 'teal', brandColor: null };
}

function storefrontUrl(host: string) {
  const url = new URL(window.location.href);
  url.hostname = host;
  url.port = window.location.port;
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function StorefrontLink({ shop }: { shop: Shop }) {
  if (!shop.shopHost) return <Notice tone="warn"><span>{L('店铺还没有买家访问地址。添加并激活域名后，才能打开买家店铺。', 'The shop has no buyer address yet. Add and activate a domain before opening the buyer storefront.')}</span> <a href="/agent/domains">{L('去绑定域名', 'Bind a domain')}</a></Notice>;
  const url = storefrontUrl(shop.shopHost);
  return <div className="ol-row">
    <span className="ol-muted">{L('店铺地址', 'Shop address')}</span><strong className="ol-mono">{shop.shopHost}</strong>
    <CopyButton text={url} label={L('复制链接', 'Copy link')} />
    <a className="ol-btn ol-btn-ghost ol-btn-md" href={url} target="_blank" rel="noreferrer"><ExternalLink size={15} aria-hidden="true" />{L('打开店铺', 'Open storefront')}</a>
  </div>;
}

export function WhiteLabelPage({ shop, children }: { shop: ShopState; children: ReactNode }) {
  if (shop.data?.kind === 'OFFICIAL') return <Panel><Empty icon={Store} title={L('此入口适用于白标代理店', 'This page is for white-label shops')}
    action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent">{L('回到总览', 'Back to overview')}</a>} /></Panel>;
  if (shop.data === undefined) return shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} /> : <Panel><SkeletonRows rows={5} /></Panel>;
  return <>{children}</>;
}

function ShopGate({ shop, children }: { shop: ShopState; children: ReactNode }) {
  if (shop.error) return <ErrorBox error={shop.error} onRetry={shop.reload} />;
  if (shop.loading && !shop.data) return <Panel><SkeletonRows rows={5} /></Panel>;
  if (shop.data === null) return <Panel><Empty icon={Store} title={L('先开设你的店铺', 'Open your shop first')} desc={L('套餐、买家和域名管理会在店铺开设后开放。', 'Plans, buyers and domain management become available after your shop is open.')} action={<a className="ol-btn ol-btn-primary ol-btn-sm" href="/agent/settings">{L('前往开店', 'Open a shop')}</a>} /></Panel>;
  if (!shop.data) return <Panel><SkeletonRows rows={5} /></Panel>;
  return <>{children}</>;
}

export function SettingsPage({ shop, areas: areaSummary = [] }: { shop: ShopState; areas?: AreaSummary[] }) {
  useTitle(L('店铺与设置', 'Shop & settings'));
  const [form, setForm] = useState<OwnlineShopProfileInput | null>(null);
  const [slug, setSlug] = useState('');
  const [openForm, setOpenForm] = useState<Profile>(() => profileFor());
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  const [assetState, setAssetState] = useState<{ busy: string | null; error?: unknown }>({ busy: null });
  const [assetNotice, setAssetNotice] = useState<string | null>(null);
  const [assetValidation, setAssetValidation] = useState<string | null>(null);
  const [openRecovery, setOpenRecovery] = useState<unknown>(null);
  const [openBusy, setOpenBusy] = useState(false);
  useEffect(() => {
    if (shop.data) setForm({ ...shop.data.profile, brandColor: shop.data.profile.brandColor ?? null });
    else setForm(null);
  }, [shop.data]);

  const areas = useMemo(() => {
    return areaSummary
      .filter(row => row.available > 0 && row.area && row.area !== '—')
      .sort((a, b) => a.area.localeCompare(b.area))
      .slice(0, 8)
      .map(row => [row.area, row.available] as const);
  }, [areaSummary]);
  const dirty = !!form && !!shop.data && JSON.stringify(form) !== JSON.stringify({ ...shop.data.profile, brandColor: shop.data.profile.brandColor ?? null });
  const slugValid = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(slug);

  const openShop = async () => {
    if (openBusy || !slugValid || openForm.name.trim().length < 2) return;
    setOpenBusy(true);
    setOpenRecovery(null);
    setState({ busy: true });
    try {
      await api.openAgentShop({ slug, profile: { ...openForm, brandColor: openForm.brandColor ?? null } });
      setState({ busy: false, ok: true });
      shop.reload();
    } catch (error) {
      setState({ busy: false, error });
      setOpenRecovery(error);
    } finally { setOpenBusy(false); }
  };
  const save = async () => {
    if (!form || !shop.data || state.busy) return;
    setState({ busy: true });
    try {
      await api.updateAgentShop({ ...form, brandColor: form.brandColor ?? null });
      setState({ busy: false, ok: true });
      shop.reload();
      window.setTimeout(() => setState(current => ({ ...current, ok: false })), 3000);
    } catch (error) { setState({ busy: false, error }); }
  };
  const asset = async (kind: 'LOGO' | 'FAVICON', file?: File) => {
    if (assetState.busy) return;
    setAssetNotice(null); setAssetValidation(null);
    setAssetState({ busy: kind });
    try {
      if (file) await api.uploadShopAsset(kind, file);
      else await api.removeShopAsset(kind);
      shop.reload();
      setAssetNotice(file ? L(`${kind === 'LOGO' ? 'Logo' : 'Favicon'} 已上传。`, `${kind === 'LOGO' ? 'Logo' : 'Favicon'} uploaded.`) : L(`${kind === 'LOGO' ? 'Logo' : 'Favicon'} 已移除。`, `${kind === 'LOGO' ? 'Logo' : 'Favicon'} removed.`));
    } catch (error) { setAssetState({ busy: null, error }); return; }
    setAssetState({ busy: null });
  };

  return <>
    <PageHead eyebrow={L('店铺', 'Shop')} title={L('店铺与设置', 'Shop & settings')} lead={L('买家在你的店铺用余额租号；余额由你充值，你在站外收款，平台不经手。右侧为实时预览。', 'Buyers rent numbers in your shop from a balance. You top it up and collect payment off-site; the platform does not handle those payments. Live preview on the right.')}
      actions={shop.data ? <StorefrontLink shop={shop.data} /> : undefined} />
    {shop.error ? <ErrorBox error={shop.error} onRetry={shop.reload} /> : shop.loading && !shop.data ? <Panel><SkeletonRows rows={6} /></Panel>
      : !shop.data ? <OpenShopForm slug={slug} setSlug={setSlug} form={openForm} setForm={setOpenForm} slugValid={slugValid} busy={openBusy} state={state} recovery={openRecovery} onSubmit={() => void openShop()} onReload={() => { shop.reload(); setOpenRecovery(null); setState({ busy: false }); }} />
      : form && <div className="oc-grid">
        <Panel span={6} title={L('店铺资料', 'Shop profile')} action={shop.data.status === 'ACTIVE' ? <Pill tone="ok">{L('营业中', 'Open')}</Pill> : <Pill tone="bad">{L('已停用', 'Suspended')}</Pill>}>
          <div className="ol-stack">
            <label className="ol-field"><span>{L('店铺名称', 'Shop name')}</span><input className="ol-input" required minLength={2} maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /><small>{form.name.length}/30</small></label>
            <label className="ol-field"><span>{L('简介', 'Intro')}</span><textarea className="ol-textarea" maxLength={200} value={form.intro} onChange={event => setForm({ ...form, intro: event.target.value })} /><small>{form.intro.length}/200</small></label>
            <label className="ol-field"><span>{L('联系方式说明', 'Contact details')}</span><textarea className="ol-textarea" maxLength={500} value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} /><small>{L('纯文本，网址不会变成链接 ·', 'Plain text; URLs are not linked ·')} {form.contact.length}/500</small></label>
            <label className="ol-field"><span>{L('页脚文字', 'Footer text')}</span><input className="ol-input" maxLength={100} value={form.footer} onChange={event => setForm({ ...form, footer: event.target.value })} /></label>
            <div className="ol-field"><span>{L('主题色', 'Theme color')}</span><div className="oc-swatches">{THEMES.map(([value, label]) => <button key={value} type="button" className="oc-swatch ol-shop" data-theme-preset={value} aria-pressed={form.theme === value} onClick={() => setForm({ ...form, theme: value })}><i />{label}</button>)}</div></div>
            <label className="ol-field"><span>{L('自定义品牌色', 'Custom brand color')}</span><div className="ol-row"><input aria-label={L('自定义品牌色', 'Custom brand color')} type="color" value={form.brandColor ?? '#2563eb'} onChange={event => setForm({ ...form, brandColor: event.target.value.toLowerCase() })} /><Button size="sm" variant="ghost" disabled={form.brandColor === null} onClick={() => setForm({ ...form, brandColor: null })}>{L('使用主题色', 'Use theme color')}</Button></div><small>{L('选择颜色后会以小写十六进制保存。', 'Custom colors are saved as lowercase hexadecimal values.')}</small></label>
            <div className="ol-field"><span>{L('品牌图片', 'Brand images')}</span><div className="ol-stack">
              {ASSETS.map(item => <div key={item.kind} className="ol-row" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{item.label}</strong>
                {shop.data!.brand[item.field] ? <img src={shop.data!.brand[item.field]!} alt={item.label} style={{ width: item.kind === 'LOGO' ? 92 : 32, height: 32, objectFit: 'contain' }} /> : <span className="ol-muted">{L('尚未上传', 'Not uploaded')}</span>}
                <label className="ol-btn ol-btn-ghost ol-btn-sm"><ImagePlus size={14} aria-hidden="true" />{assetState.busy === item.kind ? L('处理中…', 'Working…') : L('上传', 'Upload')}<input hidden type="file" accept="image/png,image/jpeg,image/webp,image/x-icon,.ico" disabled={!!assetState.busy} onChange={event => {
                  const input = event.currentTarget;
                  const picked = input.files?.[0];
                  input.value = '';
                  const file = picked ? normalizeAsset(picked) : undefined;
                  if (!file) return;
                  if (ASSET_TYPES[file.type] !== true) { setAssetState({ busy: null }); setAssetValidation(L('只允许 PNG、JPEG、WebP 或 ICO 文件。', 'Only PNG, JPEG, WebP or ICO files are accepted.')); return; }
                  if (file.size > MAX_ASSET_BYTES) { setAssetState({ busy: null }); setAssetValidation(L('文件不能超过 512 KB。', 'The file must be no larger than 512 KB.')); return; }
                  setAssetState({ busy: null }); setAssetValidation(null); void asset(item.kind, file);
                }} /></label>
                {shop.data!.brand[item.field] && <Button size="sm" variant="quiet" disabled={!!assetState.busy} onClick={() => void asset(item.kind)}><Trash2 size={14} aria-hidden="true" />{L('移除', 'Remove')}</Button>}
              </div>)}
              <small>{L('支持 PNG、JPEG、WebP、ICO，单个文件最大 512 KB。', 'PNG, JPEG, WebP and ICO; up to 512 KB per file.')}</small>
            </div></div>
            {Boolean(assetState.error) && <ErrorBox error={assetState.error} />}{assetValidation && <Notice tone="bad">{assetValidation}</Notice>}{assetNotice && <Notice tone="good">{assetNotice}</Notice>}
            {state.ok && <Notice tone="good">{L('已保存', 'Saved')}</Notice>}{Boolean(state.error) && <ErrorBox error={state.error} />}
            <div className="ol-row"><Button disabled={state.busy || !dirty || form.name.trim().length < 2} onClick={() => void save()}>{state.busy ? L('正在保存…', 'Saving…') : L('保存资料', 'Save profile')}</Button>{dirty && <Button variant="ghost" onClick={() => setForm({ ...shop.data!.profile, brandColor: shop.data!.profile.brandColor ?? null })}>{L('撤销修改', 'Discard changes')}</Button>}</div>
          </div>
        </Panel>
        <Panel span={6} title={L('实时预览', 'Live preview')} desc={L('预览图片只读取服务端已保存的品牌素材。', 'Preview uses brand assets saved on the server.')}>
          <div className="oc-preview ol-shop" data-theme-preset={form.theme} style={{ '--agent-preview-color': form.brandColor ?? undefined } as CSSProperties}>
            <div className="oc-preview-bar"><i /><i /><i /><span>{shop.data.shopHost ?? L('尚无访问地址', 'No address yet')}</span>{shop.data.brand.faviconUrl && <img src={shop.data.brand.faviconUrl} alt={L('浏览器图标', 'Browser icon')} style={{ width: 16, height: 16, objectFit: 'contain' }} />}</div>
            <div className="oc-preview-body">
              {shop.data.brand.logoUrl && <img src={shop.data.brand.logoUrl} alt={L('店铺 Logo', 'Shop logo')} style={{ maxWidth: 150, maxHeight: 48, objectFit: 'contain', marginBottom: 12 }} />}
              <h3 style={{ color: form.brandColor ?? undefined }}>{form.name || L('店铺名称', 'Shop name')}</h3>
              {form.intro && <p>{form.intro}</p>}
              <p style={{ fontWeight: 600, color: form.brandColor ?? 'var(--ol-text)', marginTop: 18 }}>{L('可选号码', 'Available numbers')}</p>
              {areas.length ? <div className="oc-preview-areas">{areas.map(([area, count]) => <span key={area} style={{ borderColor: form.brandColor ?? undefined }}>{area}<small>{count} {L('个可选', 'available')}</small></span>)}</div> : <p>{L('暂时没有可选号码。', 'No numbers available right now.')}</p>}
              <p style={{ fontWeight: 600, color: form.brandColor ?? 'var(--ol-text)', marginTop: 18 }}>{L('联系店主', 'Contact the owner')}</p>
              <p>{form.contact || L('店主暂未填写联系方式。', 'The owner has not added contact details.')}</p>
              <p style={{ marginTop: 18, paddingTop: 12, borderTop: '1px dashed var(--ol-line)', textAlign: 'center', fontSize: 12 }}>{form.footer || form.name}</p>
            </div>
          </div>
        </Panel>
      </div>}
  </>;
}

function OpenShopForm({ slug, setSlug, form, setForm, slugValid, busy, state, recovery, onSubmit, onReload }: {
  slug: string; setSlug: (value: string) => void; form: Profile; setForm: (value: Profile) => void; slugValid: boolean; busy: boolean;
  state: { busy: boolean; ok?: boolean; error?: unknown }; recovery: unknown; onSubmit: () => void; onReload: () => void;
}) {
  const code = recovery instanceof OwnlineApiError ? recovery.code : '';
  const reconnect = ['AGENT_CONNECTION_REQUIRED', 'PC_CONNECTION_UNAVAILABLE', 'PC_CAPABILITY_UNAVAILABLE', 'PC_CAPABILITY_DISABLED'].includes(code);
  const alreadyOpen = code === 'SHOP_ALREADY_OPEN';
  const site = useSite();
  const base = site.kind === 'OFFICIAL' ? site.shopBaseDomain ?? null : null;
  return <Panel title={L('开设你的店铺', 'Open your shop')} desc={L('准备店铺地址与资料，提交后将创建你的买家店铺。', 'Choose a storefront address and profile. Submitting creates your buyer-facing shop.')}>
    <div className="ol-stack">
      <Notice>{L('买家在你的店铺用余额租号；余额由你充值，你在站外收款，平台不经手。', 'Buyers rent numbers in your shop from a balance. You top it up and collect payment off-site; the platform does not handle those payments.')}</Notice>
      <label className="ol-field"><span>{L('店铺 slug', 'Store slug')}</span><input className="ol-input" required minLength={3} maxLength={32} pattern="[a-z0-9](?:[a-z0-9\-]{1,30}[a-z0-9])" value={slug} onChange={event => setSlug(event.target.value)} autoCapitalize="none" autoCorrect="off" /><small>{L('3–32 位，仅用小写字母、数字和连字符；首尾必须是字母或数字。开店后不能修改。', '3–32 lowercase letters, digits or hyphens; start and end with a letter or digit. It cannot be changed after opening.')}</small>{base && <small>{L('开店后买家访问地址：', 'Buyer address after opening: ')}<strong className="ol-mono">{`${slugValid ? slug : 'your-shop'}.${base}`}</strong>{L('，无需自己准备域名。', ' — no domain of your own needed.')}</small>}</label>
      <ShopProfileFields form={form} setForm={setForm} />
      {Boolean(state.error) && <ErrorBox error={state.error} />}
      {reconnect && <Notice tone="warn">{L('当前 PC 连接无效、已过期或未启用整号租赁能力。请重新授权 PinClode，并确认“整号收码”已启用；完成后刷新本页再试。', 'The PC connection is invalid, expired or lacks whole-number rental capability. Re-authorize PinClode, make sure whole-number receiving is enabled, then refresh this page and try again.')} <a href="/agent/connection">{L('前往 PC 连接', 'Open PC connection')}</a></Notice>}
      {alreadyOpen && <Notice tone="warn">{L('服务端已有本店。请刷新本店资料；不要重复提交开店。', 'The server already has a shop for you. Refresh the shop details instead of submitting another shop.')} <Button size="sm" variant="ghost" onClick={onReload}>{L('刷新本店', 'Refresh shop')}</Button></Notice>}
      {state.ok && <Notice tone="good">{L('店铺已开设，正在读取本店资料。', 'Your shop is open. Loading its details now.')}</Notice>}
      <div className="ol-row"><Button disabled={busy || slug.length < 3 || !slugValid || form.name.trim().length < 2} onClick={onSubmit}>{busy ? L('正在开店…', 'Opening shop…') : L('开设店铺', 'Open shop')}</Button></div>
    </div>
  </Panel>;
}

function ShopProfileFields({ form, setForm }: { form: Profile; setForm: (value: Profile) => void }) {
  return <>
    <label className="ol-field"><span>{L('店铺名称', 'Shop name')}</span><input className="ol-input" required minLength={2} maxLength={30} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
    <label className="ol-field"><span>{L('简介', 'Intro')}</span><textarea className="ol-textarea" maxLength={200} value={form.intro} onChange={event => setForm({ ...form, intro: event.target.value })} /></label>
    <label className="ol-field"><span>{L('联系方式说明', 'Contact details')}</span><textarea className="ol-textarea" maxLength={500} value={form.contact} onChange={event => setForm({ ...form, contact: event.target.value })} /></label>
    <label className="ol-field"><span>{L('页脚文字', 'Footer text')}</span><input className="ol-input" maxLength={100} value={form.footer} onChange={event => setForm({ ...form, footer: event.target.value })} /></label>
    <div className="ol-field"><span>{L('主题色', 'Theme color')}</span><div className="oc-swatches">{THEMES.map(([value, label]) => <button key={value} type="button" className="oc-swatch ol-shop" data-theme-preset={value} aria-pressed={form.theme === value} onClick={() => setForm({ ...form, theme: value })}><i />{label}</button>)}</div></div>
  </>;
}

export function BuyersPage({ shop }: { shop: ShopState }) {
  useTitle(L('我的买家', 'My buyers'));
  return <><PageHead eyebrow={L('店铺', 'Shop')} title={L('我的买家', 'My buyers')} lead={L('搜索店铺买家，并在确认后调整余额。', 'Search your shop buyers and adjust balances after confirmation.')} /><ShopGate shop={shop}><BuyersContent /></ShopGate></>;
}

function BuyersContent() {
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [term]);
  const buyers = useLoad(signal => api.agentBuyers({ search, page, pageSize: 50 }, signal), [search, page]);
  const [target, setTarget] = useState<OwnlineAgentBuyer | null>(null);
  const [ledgerBuyer, setLedgerBuyer] = useState<OwnlineAgentBuyer | null>(null);
  const [phase, setPhase] = useState<'form' | 'confirm' | null>(null);
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [operation, setOperation] = useState<PointsOperation | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const currentDelta = centsFromInput(delta) ?? 0;
  const validDelta = Number.isInteger(currentDelta) && currentDelta !== 0 && currentDelta >= -100000 && currentDelta <= 100000;
  const afterBalance = target ? target.balance + currentDelta : 0;
  const begin = (buyer: OwnlineAgentBuyer) => {
    setTarget(buyer); setDelta(''); setReason(''); setOperation(null); setError(null); setNotice(null); setPhase('form');
  };
  const review = () => {
    if (!target || !validDelta || reason.trim().length < 2) return;
    const input: OwnlineAgentPointsInput = { delta: currentDelta, reason: reason.trim() };
    const key = operation && operation.buyer.id === target.id && operation.input.delta === input.delta && operation.input.reason === input.reason ? operation.key : idempotencyKey();
    setOperation({ buyer: target, input, key });
    setError(null); setPhase('confirm');
  };
  const close = () => { if (busyRef.current) return; setPhase(null); setTarget(null); setOperation(null); setError(null); };
  const editOperation = () => {
    if (operation) { setTarget(operation.buyer); setDelta(dollarsForInput(operation.input.delta)); setReason(operation.input.reason); }
    setError(null); setPhase('form');
  };
  const execute = async () => {
    if (!operation || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null); setNotice(null);
    try {
      const result = await api.adjustAgentBuyerPoints(operation.buyer.id, operation.input, operation.key);
      setNotice(L(`余额已调整 ${usd(result.delta, { sign: true })}，新余额 ${usd(result.balance)}。`, `Balance adjusted by ${usd(result.delta, { sign: true })}; new balance ${usd(result.balance)}.`));
      buyers.reload();
      setTarget(null); setOperation(null); setPhase(null);
    } catch (failure) { setError(failure); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const visibleBuyers = buyers.data?.items ?? [];
  return <Panel title={L('店铺买家', 'Shop buyers')} desc={L('余额变动需要填写原因并再次确认。官方买家余额由官方管理。', 'Balance changes require a reason and a second confirmation. Official buyers are managed officially.')}>
    <div style={{ display: 'grid', gap: 14 }}>
      <SearchField value={term} onChange={setTerm} placeholder={L('搜索姓名、邮箱或编号', 'Search name, email or ID')} />
      {Boolean(error) && !phase ? <ErrorBox error={error} /> : null}{notice && <Notice tone="good">{notice}</Notice>}
      {buyers.error ? <ErrorBox error={buyers.error} onRetry={buyers.reload} /> : !buyers.data ? <SkeletonRows rows={5} /> : visibleBuyers.length ? <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('买家', 'Buyer')}</th><th>{L('邮箱', 'Email')}</th><th>{L('在租', 'Active leases')}</th><th>{L('余额', 'Balance')}</th><th>{L('加入时间', 'Joined')}</th><th /></tr></thead><tbody>{visibleBuyers.map(buyer => <tr key={buyer.id}>
        <td><span className="oc-cell-main">{buyer.displayName}</span>{buyer.publicNo ? <span className="oc-cell-sub oc-mono">{buyer.publicNo}</span> : null}</td>
        <td>{buyer.email}</td>
        <td className="oc-mono">{buyer.activeLeases ?? 0}</td>
        <td><strong>{usd(buyer.balance)}</strong></td>
        <td>{new Date(buyer.createdAt).toLocaleDateString(LOCALE)}</td>
        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
          <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <Button size="sm" variant="ghost" onClick={() => setLedgerBuyer(buyer)}><History size={13} aria-hidden="true" />{L('余额明细', 'History')}</Button>
            {buyer.canAdjustPoints ? <Button size="sm" onClick={() => begin(buyer)}><ArrowUp size={14} aria-hidden="true" /><ArrowDown size={14} aria-hidden="true" />{L('调整余额', 'Adjust balance')}</Button> : <span className="ol-muted">{L('只读', 'Read only')}</span>}
          </div>
        </td>
      </tr>)}</tbody></table></div> : <Empty icon={Users} title={search ? L('没有匹配的买家', 'No buyers match your search') : L('还没有买家', 'No buyers yet')} />}
      {buyers.data?.pagination && <Pager page={buyers.data.pagination.page} pages={buyers.data.pagination.totalPages} total={buyers.data.pagination.totalItems} unit={L('位买家', 'buyers')} onPage={setPage} />}
    </div>
    {ledgerBuyer && <BuyerLedgerModal buyer={ledgerBuyer} onClose={() => setLedgerBuyer(null)} />}
    {phase === 'form' && target && <Modal title={L('调整买家余额', 'Adjust buyer balance')} desc={`${target.displayName} · ${target.email}`} onClose={close} footer={<><Button variant="ghost" disabled={busy} onClick={close}>{L('取消', 'Cancel')}</Button><Button disabled={busy || !validDelta || reason.trim().length < 2} onClick={review}>{L('查看并确认', 'Review change')}</Button></>}>
      <div className="ol-stack"><Notice>{L('当前余额', 'Current balance')}: <strong>{usd(target.balance)}</strong></Notice>
        <label className="ol-field"><span>{L('金额变动，美元（正数增加，负数扣减，最多 ±$1,000）', 'Change in USD (positive adds, negative subtracts, up to ±$1,000)')}</span><input className="ol-input" inputMode="decimal" value={delta} onChange={event => setDelta(event.target.value)} /></label>
        <label className="ol-field"><span>{L('原因', 'Reason')}</span><textarea className="ol-textarea" minLength={2} maxLength={200} value={reason} onChange={event => setReason(event.target.value)} /></label>
        {validDelta && <Notice tone={afterBalance < 0 ? 'bad' : 'info'}>{L('确认后余额', 'Balance after confirmation')}: <strong>{usd(afterBalance)}</strong>{afterBalance < 0 && <span> · {L('余额不足，不能扣减到负数。', 'Insufficient balance; the balance cannot become negative.')}</span>}</Notice>}
      </div>
    </Modal>}
    {phase === 'confirm' && target && operation && <Modal title={L('二次确认余额变动', 'Confirm balance change')} desc={`${target.displayName} · ${target.email}`} onClose={close} footer={<><Button variant="ghost" disabled={busy} onClick={editOperation}>{L('返回修改', 'Edit details')}</Button><Button disabled={busy || target.balance + operation.input.delta < 0} onClick={() => void execute()}>{busy ? L('处理中…', 'Working…') : error ? L('使用同一请求重试', 'Retry same request') : L('确认调整', 'Confirm adjustment')}</Button></>}>
      {Boolean(error) && <ErrorBox error={error} />}
      {target.balance + operation.input.delta < 0 && <Notice tone="bad">{L('买家余额不足，无法完成本次扣减。', 'The buyer does not have enough balance for this deduction.')}</Notice>}
      <div className="ol-stack"><p>{L('本次调整', 'Adjustment')}: <strong>{usd(operation.input.delta, { sign: true })}</strong></p><p>{L('调整前余额', 'Balance before')}: <strong>{usd(target.balance)}</strong></p><p>{L('调整后余额', 'Balance after')}: <strong>{usd(target.balance + operation.input.delta)}</strong></p><p>{L('原因', 'Reason')}: {operation.input.reason}</p></div>
    </Modal>}
  </Panel>;
}

function BuyerLedgerModal({ buyer, onClose }: { buyer: OwnlineAgentBuyer; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const ledger = useLoad(signal => api.agentBuyerLedger(buyer.id, { page, pageSize: 20 }, signal), [buyer.id, page]);
  const items = ledger.data?.items ?? [];
  const pagination = ledger.data?.pagination;
  return <Modal wide title={L(`余额变动明细 · ${buyer.displayName}`, `Balance history · ${buyer.displayName}`)} desc={`${buyer.publicNo ? `${buyer.publicNo} · ` : ''}${buyer.email} · ${L('当前余额', 'Current balance')} ${usd(buyer.balance)}`}
    onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>{L('关闭', 'Close')}</Button>}>
    {ledger.error ? <ErrorBox error={ledger.error} onRetry={ledger.reload} />
      : !ledger.data ? <SkeletonRows rows={5} />
      : !items.length ? <Empty icon={History} title={L('暂无余额变动记录', 'No balance history yet')} />
      : <>
        <div className="oc-table-wrap"><table className="ol-table">
          <thead><tr>
            <th>{L('时间', 'Time')}</th>
            <th>{L('类型', 'Type')}</th>
            <th style={{ textAlign: 'right' }}>{L('变动', 'Delta')}</th>
            <th style={{ textAlign: 'right' }}>{L('变动后余额', 'After')}</th>
            <th>{L('说明 / 原因', 'Description / Reason')}</th>
          </tr></thead>
          <tbody>{items.map(entry => <tr key={entry.id}>
            <td className="oc-mono" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatTime(entry.createdAt)}</td>
            <td><Pill tone={entry.delta >= 0 ? 'ok' : 'warn'}>{entry.type}</Pill></td>
            <td className="oc-mono" style={{ textAlign: 'right', color: entry.delta >= 0 ? 'var(--ol-good)' : 'var(--ol-bad)' }}><b>{usd(entry.delta, { sign: true })}</b></td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(entry.balanceAfter)}</td>
            <td style={{ fontSize: 12.5 }}>
              <div>{entry.description}</div>
              {entry.reason && <div className="ol-muted">{entry.reason}</div>}
            </td>
          </tr>)}</tbody>
        </table></div>
        {pagination && <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('条记录', 'entries')} onPage={setPage} />}
      </>}
  </Modal>;
}

export function DomainsPage({ shop }: { shop: ShopState }) {
  useTitle(L('店铺域名', 'Shop domains'));
  return <><PageHead eyebrow={L('店铺', 'Shop')} title={L('店铺域名', 'Shop domains')} lead={L('可选。店铺开设后已有默认地址，可以直接给买家使用；想用自己的品牌域名时再在这里绑定，激活后默认地址会自动跳转到你的域名。', 'Optional. Your shop already has a default address buyers can use. Bind your own brand domain here if you want one; once it is active, the default address forwards to it.')} /><WhiteLabelPage shop={shop}><ShopGate shop={shop}><DomainsContent /></ShopGate></WhiteLabelPage></>;
}

function DomainsContent() {
  const domains = useLoad(signal => api.agentDomains(signal), []);
  const [hostname, setHostname] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, setPending] = useState<DomainAction | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [redirectUntil, setRedirectUntil] = useState<string[]>([]);
  const add = async () => {
    const value = hostname.trim().toLowerCase();
    if (!value || adding) return;
    setAdding(true); setError(null); setNotice(null);
    try { await api.addAgentDomain(value); setHostname(''); setNotice(L('域名已添加。请按记录配置 DNS 后验证。', 'Domain added. Configure the DNS record shown below, then verify it.')); domains.reload(); }
    catch (failure) { setError(failure); }
    finally { setAdding(false); }
  };
  const perform = async () => {
    if (!pending || busyId) return;
    const action = pending; setBusyId(action.domain.id); setError(null); setNotice(null); setRedirectUntil([]);
    try {
      const result = action.kind === 'activate' ? await api.activateAgentDomain(action.domain.id) : await api.disableAgentDomain(action.domain.id);
      if (action.kind === 'activate') {
        const until = result.items.filter(item => item.status === 'REDIRECTING' && item.redirectUntil).map(item => item.redirectUntil!);
        setRedirectUntil(until);
        setNotice(L('主域名已切换。', 'Primary domain switched.'));
      } else setNotice(L('域名已停用。', 'Domain disabled.'));
      domains.reload(); setPending(null);
    } catch (failure) { setError(failure); }
    finally { setBusyId(null); }
  };
  const verify = async (domain: Domain) => {
    if (busyId) return;
    setBusyId(domain.id); setError(null); setNotice(null);
    try { await api.verifyAgentDomain(domain.id); setNotice(L(`${domain.hostname} 已验证。`, `${domain.hostname} verified.`)); domains.reload(); }
    catch (failure) { setError(failure); }
    finally { setBusyId(null); }
  };
  const status = (domain: Domain) => {
    if (domain.isPrimary) return { label: L('主域名', 'Primary'), tone: 'ok' as const };
    if (domain.status === 'PENDING') return { label: L('待验证', 'Pending verification'), tone: 'warn' as const };
    if (domain.status === 'VERIFIED') return { label: L('已验证', 'Verified'), tone: 'info' as const };
    if (domain.status === 'REDIRECTING') return { label: L('跳转中', 'Redirecting'), tone: 'info' as const };
    if (domain.status === 'DISABLED') return { label: L('已停用', 'Disabled'), tone: 'mute' as const };
    return { label: L('已启用', 'Active'), tone: 'ok' as const };
  };
  const addable = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname.trim().toLowerCase());
  return <div style={{ display: 'grid', gap: 16 }}>
    <Panel title={L('添加域名', 'Add a domain')} desc={L('输入不带协议和路径的域名。', 'Enter a domain without a protocol or path.')}>
      <div className="ol-row"><input className="ol-input" aria-label={L('域名', 'Domain')} placeholder="shop.example.com" value={hostname} onChange={event => setHostname(event.target.value)} maxLength={253} autoCapitalize="none" autoCorrect="off" /><Button disabled={!addable || adding} onClick={() => void add()}>{adding ? L('添加中…', 'Adding…') : L('添加域名', 'Add domain')}</Button></div>
      {Boolean(error) && !pending && <div style={{ marginTop: 12 }}><ErrorBox error={error} /></div>}{notice && <div style={{ marginTop: 12 }}><Notice tone="good">{notice}</Notice></div>}
      {redirectUntil.length > 0 && <div style={{ marginTop: 12 }}><Notice tone="info">{L('服务端返回的旧主域跳转期限：', 'Redirect deadline returned by the server:')} {redirectUntil.map((value, index) => <time key={`${value}-${index}`} dateTime={value}>{new Date(value).toLocaleString()}</time>)}</Notice></div>}
    </Panel>
    <Panel title={L('已绑定域名', 'Connected domains')} desc={domains.data?.dnsTarget ? L(`DNS 目标：${domains.data.dnsTarget}`, `DNS target: ${domains.data.dnsTarget}`) : undefined}>
      {domains.error ? <ErrorBox error={domains.error} onRetry={domains.reload} /> : !domains.data ? <SkeletonRows rows={4} /> : domains.data.items.length === 0 ? <Empty icon={Globe2} title={L('还没有绑定域名', 'No domains connected')} desc={L('添加域名后，DNS 验证记录会显示在这里。', 'Add a domain to see its DNS verification record here.')} /> : <div className="ol-stack">
        {domains.data.items.map(domain => { const badge = status(domain); return <article key={domain.id} className="oc-panel" style={{ padding: 16 }}>
          <div className="ol-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}><div><strong>{domain.hostname}</strong> <Pill tone={badge.tone}>{badge.label}</Pill></div><div className="ol-row">
            {domain.status === 'PENDING' && <Button size="sm" disabled={busyId === domain.id} onClick={() => void verify(domain)}>{busyId === domain.id ? L('处理中…', 'Working…') : L('验证 DNS', 'Verify DNS')}</Button>}
            {domain.status === 'VERIFIED' && !domain.isPrimary && <Button size="sm" disabled={busyId === domain.id} onClick={() => setPending({ kind: 'activate', domain })}>{L('设为主域名', 'Make primary')}</Button>}
            {domain.status !== 'DISABLED' && <Button size="sm" variant="danger" disabled={busyId === domain.id} onClick={() => setPending({ kind: 'disable', domain })}>{L('停用', 'Disable')}</Button>}
          </div></div>
          {domain.verification && <div className="ol-stack" style={{ marginTop: 12 }}><div><small>{L('TXT 记录名称', 'TXT record name')}</small><div className="ol-row"><code style={{ overflowWrap: 'anywhere' }}>{domain.verification.recordName}</code><CopyButton text={domain.verification.recordName} /></div></div><div><small>{L('TXT 记录值', 'TXT record value')}</small><div className="ol-row"><code style={{ overflowWrap: 'anywhere' }}>{domain.verification.recordValue}</code><CopyButton text={domain.verification.recordValue} /></div></div></div>}
          {domain.redirectUntil && <p className="ol-muted" style={{ marginTop: 10 }}>{L('跳转期限：', 'Redirect until:')} <time dateTime={domain.redirectUntil}>{new Date(domain.redirectUntil).toLocaleString()}</time></p>}
        </article>; })}
      </div>}
    </Panel>
    {pending && <Modal title={pending.kind === 'activate' ? L('确认切换主域名', 'Confirm primary domain change') : L('确认永久停用域名', 'Confirm permanent domain disable')} onClose={() => busyId === null && setPending(null)} footer={<><Button variant="ghost" disabled={busyId !== null} onClick={() => setPending(null)}>{L('取消', 'Cancel')}</Button><Button variant={pending.kind === 'disable' ? 'danger' : 'primary'} disabled={busyId !== null} onClick={() => void perform()}>{busyId ? L('处理中…', 'Working…') : L('确认', 'Confirm')}</Button></>}>
      {pending.kind === 'activate' ? <Notice tone="warn">{L('旧主域名会按服务端配置的期限跳转到新主域名。', 'The previous primary domain will redirect to the new primary domain for the duration configured by the server.')}</Notice> : <Notice tone="bad">{L('停用后，这个域名永久不能再绑定到其他店铺。', 'After disabling it, this domain can never be bound to another shop.')}</Notice>}
      {Boolean(error) && <div style={{ marginTop: 12 }}><ErrorBox error={error} /></div>}
    </Modal>}
  </div>;
}
