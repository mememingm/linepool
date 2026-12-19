import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@linepool/contracts';
import type { ClaimPreview, ClaimView, HostingAddonKind, HostingApi } from './api';
import type { HostingLink } from './link';
import './hosting.css';

type Translate = (zh: string, en: string) => string;
type Common = {
  api: HostingApi;
  L: Translate;
  usd: (points: number) => string;
  user: User;
};
type Props = Common & {
  link: HostingLink | null;
  finish: (expired?: boolean) => void;
  onChange: () => void;
  openLine: (claim: ClaimView) => ReactNode;
};

type HostedAction =
  | { type: 'renew'; pricePoints: number; includeMms: boolean; includeVoice: boolean }
  | { type: 'release' }
  | { type: 'refresh' }
  | { type: 'buyAddon'; addon: HostingAddonKind; pricePoints: number }
  | { type: 'toggleAddonRenew'; addon: HostingAddonKind; enabled: boolean };

function timestamp(value: string) {
  return new Date(value).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'long' });
}

function holdTerms(days: number, L: Translate) {
  return days === 0
    ? L('到期未续费即停止通信并进入释放流程。', 'Without renewal, service stops and release begins at expiry.')
    : L(`到期未续费将暂停通信，保留 ${days} 天后开始释放云端槽位。`, `If you don’t renew, service stops at expiry. Release starts after a ${days}-day hold.`);
}

function pending(claim: ClaimView) {
  return claim.status === 'WRITING' || claim.status === 'RELEASE_REQUESTED'
    || (claim.status === 'CONFIRMING' && claim.failureCode !== 'PC_WRITE_UNCONFIRMED');
}

function statusText(c: ClaimView, L: Translate) {
  switch (c.status) {
    case 'DELIVERED':
      if (c.paidUntil && Date.parse(c.paidUntil) <= Date.now()) {
        return L('托管已到期', 'Hosting expired');
      }
      if (c.nativeLineStatus !== 'active' || (c.nativePlanExpiresAt && Date.parse(c.nativePlanExpiresAt) <= Date.now())) {
        return L('原生线路已到期或停机，请在 USIMBox 续费后恢复', 'Native USIMBox line expired or inactive. Renew in USIMBox to resume.');
      }
      return L('已交付 · 运行中', 'Delivered · Active');
    case 'CONFIRMING': return c.failureCode === 'PC_WRITE_UNCONFIRMED'
      ? L('写卡结果待人工核实。请勿重复提交，请凭订单号联系客服。', 'The write needs manual review. Contact support with your order number. Do not resubmit.')
      : L('正在确认认领，请勿重复提交。', 'Confirming hosting. Please do not resubmit.');
    case 'WRITING': return L('正在写入云端设备并连接网络。', 'Installing the eSIM and connecting to the network.');
    case 'RELEASE_REQUESTED': return L('退托管处理中，正在等待释放确认。完成前请勿换发或重新认领。', 'Release is pending confirmation. Wait for completion before requesting a replacement or hosting again.');
    case 'RELEASED': return L('退托管已完成。自用或再次托管前，请原购买账号在 USIMBox 换发新卡。', 'Released. The original buyer must get a replacement from USIMBox before using the eSIM again.');
    case 'FAILED':
      if (c.lpaConsumed === null) return L('写卡结果待核实。请勿重试，请凭订单号联系客服核对。', 'The installation result is unknown. Contact support with your order number. Do not retry.');
      if (c.lpaConsumed) return L('交付失败，原激活码已使用。请联系客服核对费用及换发。', 'Delivery failed and the activation code was used. Contact support about billing and replacement.');
      return L('未能交付，激活码未使用。请在 USIMBox 查看解锁状态和下一步操作。', 'Delivery failed. The activation code was unused. Check the unlock status and next steps in USIMBox.');
  }
}

function addonReasonText(addon: HostingAddonKind, reason: string | null | undefined, L: Translate) {
  switch (reason) {
    case 'PLAN_NO_US_LOCAL_DATA':
      return L('仅 100MB / 300MB / 1GB 美国本土流量套餐支持彩信（当前套餐不含美国本土流量，且无彩信叠加包）', 'MMS requires one of the 3 US local data plans (100MB / 300MB / 1GB). Current plan does not include US local data.');
    case 'US_DATA_EXHAUSTED':
      return L('美国本土流量已用尽；彩信已暂停且下期不再自动计入彩信费，在 USIMBox 恢复流量后本期自动生效（不超出本期截止日）', 'US local data exhausted. MMS is paused and excluded from next renewal; it auto-resumes within the current paid period once restored in USIMBox.');
    case 'NATIVE_LINE_INACTIVE':
      return L('原生线路已过期或停机，请先在 USIMBox 续费恢复', 'Native USIMBox line is inactive or expired. Renew in USIMBox first.');
    case 'UPSTREAM_SLOT_MMS_UNSUPPORTED':
      return L('当前云端卡槽不支持彩信能力', 'This cloud hosting slot does not support MMS.');
    case 'UPSTREAM_SLOT_VOICE_UNSUPPORTED':
      return L('当前云端卡槽不支持 SIP 语音能力', 'This cloud hosting slot does not support SIP voice.');
    case 'SNAPSHOT_STALE':
    case 'NATIVE_CAPABILITY_UNKNOWN':
    case 'PLAN_METADATA_MISSING':
    case 'US_DATA_QUOTA_UNKNOWN':
      return L('原生能力快照待核实，请点击“同步 USIMBox 状态”获取最新套餐信息', 'Native capability snapshot needs refresh. Click Sync from USIMBox to update.');
    case 'ADDON_SALES_DISABLED':
      return L('该附加包暂未开放购买', 'This add-on is currently unavailable for purchase.');
    case 'HOSTING_EXPIRED':
      return L('当前托管周期已到期，请先续费基础托管', 'Current hosting period expired. Renew base hosting first.');
    case 'HOSTING_REVOCATION_PENDING':
      return L('原购买者已发起托管撤回通知，通知期内暂不可加购或续费', 'Original buyer requested revocation; add-ons and renewals are locked during the notice period.');
    case 'HOSTING_DISPUTE_FROZEN':
      return L('该托管记录处于争议冻结中，暂不可变更计费项', 'This hosting record is frozen under dispute review; billing changes are paused.');
    case 'PLAN_NO_VOICE':
    case 'VOICE_MINUTES_EXHAUSTED':
    case 'NATIVE_VOICE_UNSUPPORTED':
      return L('当前原生线路语音额度不可用或已耗尽', 'Native voice allowance is unavailable or exhausted.');
    default:
      return addon === 'MMS'
        ? L('当前暂不可用彩信附加包', 'MMS add-on is currently unavailable.')
        : L('当前暂不可用 SIP 语音附加包', 'SIP voice add-on is currently unavailable.');
  }
}

function previewCapabilitySummary(
  addon: HostingAddonKind,
  status: ClaimPreview['nativeMmsStatus'],
  reason: string | null,
  pricePoints: number | null,
  usd: (points: number) => string,
  L: Translate,
) {
  if (status === 'SUPPORTED') {
    return pricePoints !== null
      ? L(`原生支持（交付后可加购 +${usd(pricePoints)}/30天）`, `Supported (optional +${usd(pricePoints)}/30d after delivery)`)
      : L('原生支持', 'Supported');
  }
  if (status === 'UNSUPPORTED') {
    return addon === 'MMS' && reason === 'PLAN_NO_US_LOCAL_DATA'
      ? L('不支持（仅 100MB/300MB/1GB 美国本土流量套餐支持）', 'Not supported (requires 100MB/300MB/1GB US data plan)')
      : L(`不支持（${addonReasonText(addon, reason, L)}）`, `Not supported (${addonReasonText(addon, reason, L)})`);
  }
  return L('待核实（交付后按实际线路确认）', 'Pending verification after delivery');
}

function failure(error: unknown) {
  return error as { status?: number; code?: string } | undefined;
}

function message(error: unknown, L: Translate) {
  const { status, code } = failure(error) ?? {};
  if (status === 401) return L('登录已过期，请重新登录。', 'Your session expired. Sign in again.');
  if (status === 429) return L('操作太频繁，请稍后再试。', 'Too many requests. Please wait a moment.');
  switch (code) {
    case 'CLAIM_TARGET_EMAIL_MISMATCH': return L('当前账号与指定接收邮箱不符，请切换到目标账号。', 'Sign in with the email selected in USIMBox.');
    case 'TEAM_NOT_FOUND': return L('目标官方团队不存在或不属于当前账号，请检查团队 ID。', 'Target official team not found or not owned by this account.');
    case 'TEAM_SUSPENDED': return L('该官方团队已冻结，请先解冻后再导入托管。', 'This official team is frozen. Unfreeze it before hosting.');
    case 'TEAM_NUMBER_LIMIT': return L('该官方团队托管号码数已达配额上限。', 'This official team has reached its hosted number quota.');
    case 'USIMBOX_HOSTING_DISABLED': return L('暂未开放云托管。', 'Hosting is currently unavailable.');
    case 'HOSTING_SALES_DISABLED': return L('托管暂未开放购买。', 'Hosting purchases are currently unavailable.');
    case 'ADDON_SALES_DISABLED': return L('附加包暂未开放购买。', 'Add-on purchases are currently unavailable.');
    case 'ADDON_ALREADY_PURCHASED': return L('当前托管周期已开通该附加包。', 'This add-on is already active for the current period.');
    case 'HOSTING_EXPIRED': return L('当前托管周期已到期，请先续费基础托管。', 'Your hosting period expired. Renew base hosting first.');
    case 'NATIVE_DATA_PLAN_REQUIRED_FOR_MMS': return L('美国本土流量已用尽，请先在 USIMBox 恢复流量后再使用彩信。', 'US local data is exhausted. Restore US data in USIMBox to use MMS.');
    case 'NATIVE_PLAN_MMS_UNSUPPORTED': return L('当前原生套餐不含美国本土流量，仅 100MB/300MB/1GB 美国本土流量套餐支持彩信。', 'Only the 100MB/300MB/1GB US local data plans support MMS.');
    case 'NATIVE_CAPABILITY_UNKNOWN': return L('原生套餐能力待核实或快照已过期，请刷新状态后重试。', 'Native capability could not be verified. Refresh status and try again.');
    case 'UPSTREAM_SLOT_MMS_UNSUPPORTED': return L('当前云端卡槽不支持彩信。', 'This cloud hosting slot does not support MMS.');
    case 'UPSTREAM_SLOT_VOICE_UNSUPPORTED': return L('当前云端卡槽不支持 SIP 语音。', 'This cloud hosting slot does not support SIP voice.');
    case 'NATIVE_VOICE_UNSUPPORTED': return L('当前原生线路语音能力不可用。', 'Native voice capability is unavailable on this line.');
    case 'TEAM_MANAGED_ACCOUNT': case 'LOCAL_ACCOUNT_REQUIRED': return L('请使用个人账号登录。', 'Sign in with a personal account.');
    case 'INSUFFICIENT_POINTS': return L('NoonPing 钱包余额不足，请先充值。', 'Top up your NoonPing wallet before continuing.');
    case 'NATIVE_TERM_TOO_SHORT': return L('原生套餐剩余有效期不足 7 天，请先在 USIMBox 续费后再试。', 'Your native plan has fewer than 7 days left. Renew it in USIMBox first.');
    case 'NATIVE_LINE_INACTIVE': return L('原生线路已过期或停机，请先在 USIMBox 续费后再试。', 'Your native USIMBox line is inactive or expired. Renew in USIMBox first.');
    case 'HOSTING_PREPAID_LIMIT_REACHED': return L('单卡托管预付有效期最长不超过 90 天，暂无需继续提前续费。', 'Prepaid hosting cannot exceed 90 days ahead.');
    case 'DELEGATION_TERMS_REQUIRED': return L('第三方代买托管须明确勾选同意权责、撤回通知期与号码连续性风险条款。', 'You must acknowledge the third-party delegation rights, revocation notice, and continuity risks.');
    case 'HOSTING_REVOCATION_PENDING': return L('原购买者已发起托管撤回通知，通知期内不可续费或加购。请及时备份消息或选择提前退出。', 'Revocation notice is active; renewals and add-ons are disabled. Back up messages or exit early.');
    case 'HOSTING_DISPUTE_FROZEN': return L('当前托管记录处于争议冻结中，请联系客服处理。', 'This hosting record is frozen under dispute review. Contact support.');
    case 'HOSTING_POOL_FULL': return L('云端槽位暂满，请稍后再试。', 'No cloud slots are available right now.');
    case 'HOSTING_PRICE_CHANGED': case 'PRICE_CHANGED': return L('报价已变，请重新核对金额。', 'The price changed. Review the new amount.');
    case 'HOSTING_VERIFICATION_REQUIRED': return L('邮箱验证已失效，请重新获取验证码验证。', 'Email verification expired. Request a new code and verify again.');
    case 'HOSTING_IN_PROGRESS': return L('该线路已有正在处理中的托管记录，请查看下方列表。', 'Hosting is already in progress for this line. Check the list below.');
    case 'HOSTING_TERM_CHANGED': case 'NOT_RENEWABLE': return L('当前托管周期状态已变化，请刷新后再试。', 'The hosting status or term changed. Refresh and try again.');
    case 'SLOT_TERM_TOO_SHORT': return L('云端槽位有效期不足，请联系客服处理。', 'Cloud slot validity is insufficient. Contact support.');
    case 'USIMBOX_NOT_ELIGIBLE': return L('线路或托管授权已失效，请返回 USIMBox 检查。', 'The line or hosting authorization is no longer eligible. Check USIMBox.');
    case 'USIMBOX_UNAVAILABLE': case 'USIMBOX_UNCONFIRMED': return L('暂时无法联系 USIMBox，请稍后重试。', 'Could not reach USIMBox. Please try again shortly.');
    case 'HOSTING_CHANNEL_REFRESHING': return L('云托管通道正在刷新凭证，请 10 秒后重试。', 'The hosting channel is refreshing credentials. Try again in 10 seconds.');
    case 'HOSTING_CONNECTION_UNAVAILABLE': case 'HOSTING_CONNECTION_NOT_ISOLATED': case 'HOSTING_CHANNEL_REAUTH_REQUIRED':
      return L('官方云托管通道暂未就绪，请联系客服。', 'The cloud hosting channel is currently unavailable. Contact support.');
    case 'VOUCHER_INVALID': case 'VOUCHER_DISABLED': case 'VOUCHER_EXPIRED': return L('服务抵扣券无效或已过期，请核对券码。', 'Service voucher is invalid or expired.');
    case 'VOUCHER_ALREADY_REDEEMED': case 'VOUCHER_DEVICE_ALREADY_REDEEMED': return L('该活动服务抵扣券已核销过，每个账号/设备仅限使用一次。', 'This service voucher campaign can only be redeemed once per account/device.');
    case 'VOUCHER_SERVICE_MISMATCH': case 'VOUCHER_MIN_ORDER_NOT_MET': case 'VOUCHER_EXHAUSTED': return L('该服务抵扣券不满足当前订单适用条件或已领完。', 'This voucher does not apply to this order or is exhausted.');
    default: return L('无法完成操作，请核对最新状态。如有疑问，请联系客服。', 'Check the latest status. If the problem persists, contact support.');
  }
}

function Order({ line, L }: { line: ClaimView | ClaimPreview; L: Translate }) {
  return <>
    <dt>{L('USIMBox 订单', 'USIMBox order')}</dt><dd>{line.usimboxOrderId}</dd>
    {line.iccidMasked && <><dt>ICCID</dt><dd>{line.iccidMasked}</dd></>}
    {line.planLabel && <><dt>{L('原生套餐', 'Native plan')}</dt><dd>{line.planLabel}</dd></>}
  </>;
}

function ClaimForm({ api, L, usd, user, link, onChange, done }: Common & {
  link: HostingLink;
  onChange: () => void;
  done: (result?: ClaimView, notice?: string, expired?: boolean) => void;
}) {
  const [voucherInput, setVoucherInput] = useState('');
  const [quote, setQuote] = useState<ClaimPreview | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [delegationAgreed, setDelegationAgreed] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null);
  const [error, setError] = useState('');
  const doneRef = useRef(done);
  doneRef.current = done;
  const expires = quote ? Math.min(link.expiresAt, Date.parse(quote.expiresAt)) : link.expiresAt;
  useEffect(() => {
    const timer = window.setTimeout(() => doneRef.current(undefined, undefined, true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expires]);

  async function loadQuote(voucherOverride?: string) {
    if (Date.now() >= expires) return doneRef.current(undefined, undefined, true);
    const trimmedVoucher = (voucherOverride ?? voucherInput).trim();
    if (trimmedVoucher && (trimmedVoucher.length < 6 || !/^[A-Za-z0-9-]+$/.test(trimmedVoucher))) {
      setError(L('抵扣券码格式无效（应为 6–32 位字母、数字或短横线），若不使用请清空后重试。', 'Voucher code must be 6–32 letters, numbers, or hyphens. Clear it to continue without a voucher.'));
      return;
    }
    setBusy('preview');
    setError('');
    try {
      const preview = await api.usimboxClaimPreview(link.token, undefined, trimmedVoucher || undefined);
      if (preview.alreadyClaimed || preview.existingClaimId) {
        doneRef.current(undefined, L('这条线路已有托管记录，请查看下方状态。', 'This line has a hosting record. Check its status below.'));
      } else if (Date.parse(preview.expiresAt) <= Date.now()) {
        doneRef.current(undefined, undefined, true);
      } else {
        setQuote(preview);
      }
    } catch (err) {
      const { status, code: reason } = failure(err) ?? {};
      const isVoucherError = Boolean(reason?.startsWith('VOUCHER_'));
      if ((status === 410 && !isVoucherError) || reason === 'CLAIM_TOKEN_INVALID' || reason === 'CLAIM_TOKEN_EXPIRED' || reason === 'CLAIM_TOKEN_REPLAYED') {
        doneRef.current(undefined, undefined, true);
      } else {
        setError(message(err, L));
      }
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    let active = true;
    setBusy('preview');
    setError('');
    api.usimboxClaimPreview(link.token)
      .then(preview => {
        if (!active) return;
        if (preview.alreadyClaimed || preview.existingClaimId) {
          doneRef.current(undefined, L('这条线路已有托管记录，请查看下方状态。', 'This line has a hosting record. Check its status below.'));
        } else if (Date.parse(preview.expiresAt) <= Date.now()) {
          doneRef.current(undefined, undefined, true);
        } else {
          setQuote(preview);
        }
      })
      .catch(err => {
        if (!active) return;
        const { status, code: reason } = failure(err) ?? {};
        const isVoucherError = Boolean(reason?.startsWith('VOUCHER_'));
        if ((status === 410 && !isVoucherError) || reason === 'CLAIM_TOKEN_INVALID' || reason === 'CLAIM_TOKEN_EXPIRED' || reason === 'CLAIM_TOKEN_REPLAYED') {
          doneRef.current(undefined, undefined, true);
        } else {
          setError(message(err, L));
        }
      })
      .finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
    // Auto-preview once per claim token; L and done are read via closure/ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, link.token]);

  async function confirmClaim() {
    if (busy || !quote || !agreed || (quote.claimMode === 'THIRD_PARTY_DELEGATED' && !delegationAgreed) || !quote.slotAvailable) return;
    if (Date.now() >= expires) return done(undefined, undefined, true);
    setBusy('confirm');
    setError('');
    try {
      done(await api.usimboxClaimConfirm(link.token, quote, quote.claimMode === 'THIRD_PARTY_DELEGATED' ? delegationAgreed : undefined));
    } catch (err) {
      const { status, code: reason } = failure(err) ?? {};
      const isVoucherError = Boolean(reason?.startsWith('VOUCHER_'));
      if ((status === 410 && !isVoucherError) || reason === 'CLAIM_TOKEN_INVALID' || reason === 'CLAIM_TOKEN_EXPIRED' || reason === 'CLAIM_TOKEN_REPLAYED') {
        done(undefined, undefined, true);
      } else {
        const recoverable = reason === 'INSUFFICIENT_POINTS'
          || reason === 'HOSTING_PRICE_CHANGED'
          || reason === 'PRICE_CHANGED'
          || reason === 'HOSTING_VERIFICATION_REQUIRED'
          || reason === 'DELEGATION_TERMS_REQUIRED'
          || reason === 'NATIVE_TERM_TOO_SHORT'
          || reason === 'HOSTING_POOL_FULL'
          || reason === 'HOSTING_SALES_DISABLED'
          || reason === 'USIMBOX_NOT_ELIGIBLE'
          || isVoucherError;
        if (status && status >= 400 && status < 500 && recoverable) {
          setAgreed(false);
          setDelegationAgreed(false);
          if (reason === 'HOSTING_PRICE_CHANGED' || reason === 'PRICE_CHANGED' || reason === 'HOSTING_VERIFICATION_REQUIRED' || isVoucherError) {
            if (isVoucherError) setVoucherInput('');
            setError(message(err, L));
            void loadQuote('');
          } else {
            setError(message(err, L));
          }
        } else {
          done(undefined, L('未能确认提交结果。请查看托管记录，结果未核实前请勿重新提交。', 'We could not confirm the result. Check your hosting records and do not resubmit while the outcome is unknown.'));
        }
      }
    } finally {
      setBusy(null);
    }
  }

  function applyVoucher(e: FormEvent) {
    e.preventDefault();
    void loadQuote(voucherInput);
  }

  const walletBalance = user.pointsBalance ?? 0;
  const insufficientBalance = quote ? walletBalance < quote.pricePoints : false;

  return <section className="np-host-block">
    {quote ? <>
      <h2>{L('确认费用与托管期限', 'Review your hosting terms')}</h2>
      <dl>
        <Order line={quote} L={L} />
        <dt>{L('授权模式', 'Authorization mode')}</dt>
        <dd>
          {quote.claimMode === 'OFFICIAL_TEAM'
            ? L(`官方团队号池托管${quote.teamName ? `（${quote.teamName}）` : ''}`, `Official Team Pool${quote.teamName ? ` (${quote.teamName})` : ''}`)
            : quote.claimMode === 'THIRD_PARTY_DELEGATED'
              ? L('第三方代买托管（定向授权）', 'Third-party delegated hosting')
              : quote.claimMode === 'SELF_OTHER_EMAIL'
                ? L('本人异邮箱托管', 'Self hosting (other email)')
                : L('本人同邮箱托管', 'Self hosting (same email)')}
        </dd>
        <dt>{L('原购买账号', 'Original buyer')}</dt><dd>{quote.ownerEmailMasked}</dd>
        <dt>{L('原生套餐到期', 'Native plan ends')}</dt><dd>{timestamp(quote.nativePlanExpiresAt)}</dd>
        <dt>{L('原生彩信资格', 'Native MMS eligibility')}</dt>
        <dd>{previewCapabilitySummary('MMS', quote.nativeMmsStatus, quote.nativeMmsReason, quote.mmsPricePoints, usd, L)}</dd>
        <dt>{L('原生语音资格', 'Native voice eligibility')}</dt>
        <dd>{previewCapabilitySummary('VOICE', quote.nativeVoiceStatus, quote.nativeVoiceReason, quote.voicePricePoints, usd, L)}</dd>
        <dt>{L('接收与付款账号', 'Recipient and payer')}</dt><dd>{user.email}</dd>
        <dt>{L('NoonPing 钱包余额', 'NoonPing wallet balance')}</dt><dd><strong>{usd(walletBalance)}</strong></dd>
        <dt>{L('基础托管扣款（双向短信）', 'Base hosting (2-way SMS)')}</dt>
        <dd>
          <strong>{usd(quote.pricePoints)} / {L('30 天', '30 days')}</strong>
          {quote.voucherDiscountPoints > 0 && (
            <span style={{ marginLeft: 8, fontSize: 12 }}>
              {L(`（原价 ${usd(quote.basePricePoints ?? (quote.pricePoints + quote.voucherDiscountPoints))}，抵扣券 ${quote.voucherCode ?? ''} 减 ${usd(quote.voucherDiscountPoints)}；不可提现/不转余额/退款不折现）`,
                `(Base ${usd(quote.basePricePoints ?? (quote.pricePoints + quote.voucherDiscountPoints))}, voucher ${quote.voucherCode ?? ''} -${usd(quote.voucherDiscountPoints)}; non-cash, single-use)`)}
            </span>
          )}
        </dd>
        <dt>{L('认领链接到期', 'Claim link expires')}</dt><dd>{timestamp(quote.expiresAt)}</dd>
      </dl>
      <form onSubmit={applyVoucher} className="np-host-voucher-row">
        <input maxLength={32} value={voucherInput} disabled={!!busy} aria-label={L('服务抵扣券码（选填）', 'Service voucher code (optional)')} placeholder={L('服务抵扣券码（选填，例如 NP-XXXXXXXXXX）', 'Optional service voucher (e.g. NP-XXXXXXXXXX)')} onChange={e => setVoucherInput(e.target.value.toUpperCase())} />
        <button type="submit" className="np-host-secondary" disabled={!!busy}>{busy === 'preview' ? L('核验中…', 'Checking…') : L('应用抵扣券', 'Apply voucher')}</button>
        {quote.voucherCode && (
          <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => { setVoucherInput(''); void loadQuote(''); }}>{L('清除券码', 'Clear')}</button>
        )}
      </form>
      {insufficientBalance && (
        <div className="np-host-wallet-warn" role="status">
          <span>
            {L(`当前 NoonPing 钱包余额 ${usd(walletBalance)}，本次基础托管需 ${usd(quote.pricePoints)}。请先充值或使用上方服务抵扣券后再确认。`,
              `Your NoonPing wallet balance (${usd(walletBalance)}) is below the ${usd(quote.pricePoints)} hosting fee. Top up or apply a service voucher to continue.`)}
          </span>
          <div className="np-host-wallet-warn__actions">
            <a href="/app/points" target="_blank" rel="noopener noreferrer">{L('去充值（新窗口）', 'Top up wallet')}</a>
            <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => onChange()}>{L('我已充值，刷新余额', 'Refresh balance')}</button>
          </div>
        </div>
      )}
      <p>{L('交付成功后起算 30 天，手动续费。基础托管含双向短信；交付后可按剩余天数折算独立加购彩信（仅 100MB/300MB/1GB 美国本土流量套餐支持）或 SIP 语音，二者互不绑定。原购买账号在 USIMBox 单独续费原生套餐并管理换发。', 'Hosting runs for 30 days from delivery with manual renewal. Base hosting covers two-way SMS; after delivery you can add MMS (100MB/300MB/1GB US data plans only) or SIP voice independently, prorated to the current period. Native plans and replacements stay in USIMBox.')}</p>
      <p>{holdTerms(quote.holdDays, L)}</p>
      <p>{L('退托管会停止所有云端通信。原激活码无法复用，需由原购买账号换发后才能自用或再次托管。', 'Releasing stops all cloud messaging and voice. The activation code cannot be reused; the original buyer must obtain a replacement in USIMBox.')}</p>
      {quote.claimMode === 'OFFICIAL_TEAM' && (
        <div className="np-host-delegation-box">
          <strong>{L('官方团队号池交付说明', 'Official Team Pool Delivery')}</strong>
          <p>{L(
            `交付成功后，该号码将直接进入团队「${quote.teamName ?? quote.teamId ?? ''}」的未分配号池（不会创建个人租约）。请在团队控制台（/team）向员工派发号码、管理彩信/语音附加包及处理员工换人交接。`,
            `Upon delivery, this line goes directly into the Unassigned Pool of team "${quote.teamName ?? quote.teamId ?? ''}" (no personal lease is created). Assign to staff, manage MMS/Voice add-ons, and handle reassignments in the Team Console (/team).`,
          )}</p>
        </div>
      )}
      {quote.claimMode === 'THIRD_PARTY_DELEGATED' && (
        <div className="np-host-delegation-box">
          <strong>{L('第三方代买托管权责与风险告知', 'Third-party delegated hosting terms & continuity risks')}</strong>
          <ul>
            <li>{L(`原生线路控制权：USIMBox 原购买账号（${quote.ownerEmailMasked}）保留原生套餐续费与换发权，本认领不构成订单过户。`, `Native control: USIMBox buyer (${quote.ownerEmailMasked}) keeps native renewal and reissue rights; this is not an ownership transfer.`)}</li>
            <li>{L('隐私与通信隔离：原购买账号无法查看你在 NoonPing 的短信、彩信、通话记录或账号内容；双方更改邮箱不影响绑定归属。', 'Privacy isolation: The buyer cannot view your NoonPing SMS, MMS, call logs, or account data. Email changes do not alter account binding.')}</li>
            <li>{L('费用与退出权：NoonPing 云托管及附加包费用由你当前账号独立承担，你可随时在 NoonPing 主动退托管。', 'Billing & exit: Your NoonPing wallet pays cloud hosting and add-on fees independently, and you may release hosting anytime.')}</li>
            <li>{L(`撤回与连续性风险：原购买者可按 ${quote.delegationNoticeHours} 小时通知期发起撤回授权；原生停机或撤回生效后服务将停止且无法由你向 USIMBox 申请换发。`, `Revocation & continuity risk: The buyer may initiate revocation with ${quote.delegationNoticeHours}h notice. If native service expires or revocation completes, cloud service stops and only the buyer can request reissue.`)}</li>
          </ul>
        </div>
      )}
      {quote.mode === 'mock' && <p role="status">{L('模拟环境，不会实际写卡。', 'Simulation mode. No eSIM will be installed.')}</p>}
      {quote.slotAvailable ? <>
        <label className="np-host-consent"><input type="checkbox" checked={agreed} disabled={!!busy} onChange={e => setAgreed(e.target.checked)} />
          <span>{L(`我同意上述条件，并授权从当前 NoonPing 钱包扣除 ${usd(quote.pricePoints)}。`, `I agree to these terms and authorize a ${usd(quote.pricePoints)} charge to this NoonPing wallet.`)}</span>
        </label>
        {quote.claimMode === 'THIRD_PARTY_DELEGATED' && (
          <label className="np-host-consent"><input type="checkbox" checked={delegationAgreed} disabled={!!busy} onChange={e => setDelegationAgreed(e.target.checked)} />
            <span>{L(`我已知悉并接受第三方代买托管的权责划分、${quote.delegationNoticeHours} 小时撤回通知期及号码连续性风险。`, `I acknowledge and accept the third-party delegation boundaries, ${quote.delegationNoticeHours}h revocation notice period, and number continuity risks.`)}</span>
          </label>
        )}
        <button type="button" disabled={!agreed || (quote.claimMode === 'THIRD_PARTY_DELEGATED' && !delegationAgreed) || !!busy || insufficientBalance} onClick={() => void confirmClaim()}>{busy === 'confirm' ? L('提交中…', 'Submitting…') : L('确认付费托管', 'Pay and host')}</button>
      </> : <p role="alert">{L('云端槽位暂满，请稍后从 USIMBox 重新发起。', 'No cloud slots are available. Start again from USIMBox later.')}</p>}
    </> : <>
      <h2>{L('正在核对托管订单', 'Loading hosting quote')}</h2>
      <p role="status">{busy === 'preview' ? L(`正在为 ${user.email} 核对 USIMBox 订单、套餐资格与报价…`, `Loading USIMBox order and hosting quote for ${user.email}…`) : L('未能加载订单报价，请核对提示后重试。', 'Could not load the hosting quote. Review the error below and retry.')}</p>
      {busy !== 'preview' && (
        <button type="button" onClick={() => void loadQuote()}>{L('重新获取报价', 'Retry loading quote')}</button>
      )}
    </>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => done()}>{L('暂不认领', 'Dismiss claim')}</button>
  </section>;
}

function AddonRow({
  addon,
  title,
  monthlyPrice,
  purchased,
  paidUntil: addonPaidUntil,
  basePaidUntil,
  active,
  renewEnabled,
  quotePoints,
  remainingDays,
  blockReason,
  disabled,
  usd,
  L,
  onStartBuy,
  onToggleRenew,
}: {
  addon: HostingAddonKind;
  title: string;
  monthlyPrice: number | null;
  purchased: boolean;
  paidUntil: string | null;
  basePaidUntil: string | null;
  active: boolean;
  renewEnabled: boolean;
  quotePoints: number | null;
  remainingDays: number | null;
  blockReason: string | null;
  disabled: boolean;
  usd: (points: number) => string;
  L: Translate;
  onStartBuy: () => void;
  onToggleRenew: (enabled: boolean) => void;
}) {
  const canReenableNext = !renewEnabled && !blockReason;
  const endsEarlier = Boolean(addonPaidUntil && basePaidUntil && Date.parse(addonPaidUntil) < Date.parse(basePaidUntil));
  return (
    <div className="np-host-addon">
      <div className="np-host-addon__head">
        <div>
          <strong>{title}</strong>
          {monthlyPrice !== null && <span className="np-host-note"> · +{usd(monthlyPrice)} / {L('30 天', '30d')}</span>}
        </div>
        {purchased ? (
          <span className={`np-host-badge ${active ? 'np-host-badge--ok' : 'np-host-badge--warn'}`}>
            {active ? L('已开通 · 运行中', 'Active') : L('已开通 · 已暂停', 'Paused')}
          </span>
        ) : (
          <span className="np-host-badge np-host-badge--muted">
            {quotePoints !== null ? L('可独立加购', 'Available') : L('未开通', 'Not active')}
          </span>
        )}
      </div>

      {purchased ? (
        <>
          {!active && (
            <p className="np-host-note">{addonReasonText(addon, blockReason, L)}</p>
          )}
          <div className="np-host-addon__foot">
            <span className="np-host-note">
              {endsEarlier && addonPaidUntil
                ? L(`已付至 ${timestamp(addonPaidUntil)}（期满后自动停用，也可补齐至基础托管截止日）`, `Paid until ${timestamp(addonPaidUntil)} (ends earlier than base hosting)`)
                : renewEnabled
                  ? L('下期续费默认包含此附加包', 'Included in next renewal')
                  : L('已设为下期取消，本期截止前仍有效', 'Cancelled for next renewal (stays active until current expiry)')}
            </span>
            {endsEarlier && quotePoints !== null ? (
              <button type="button" className="np-host-btn-sm" disabled={disabled} onClick={onStartBuy}>
                {L(`补齐至本期截止 · ${usd(quotePoints)}`, `Extend to period end · ${usd(quotePoints)}`)}
              </button>
            ) : renewEnabled ? (
              <button type="button" className="np-host-secondary np-host-btn-sm" disabled={disabled} onClick={() => onToggleRenew(false)}>
                {L('下期取消', 'Cancel next period')}
              </button>
            ) : canReenableNext ? (
              <button type="button" className="np-host-secondary np-host-btn-sm" disabled={disabled} onClick={() => onToggleRenew(true)}>
                {L('恢复下期包含', 'Include next period')}
              </button>
            ) : null}
          </div>
        </>
      ) : quotePoints !== null ? (
        <div className="np-host-addon__foot">
          <span className="np-host-note">
            {L(`按本期剩余 ${remainingDays ?? 1} 天折算，与基础托管同日到期`, `Prorated for ${remainingDays ?? 1} remaining days; ends with base hosting`)}
          </span>
          <button type="button" className="np-host-btn-sm" disabled={disabled} onClick={onStartBuy}>
            {L(`加购 · ${usd(quotePoints)}`, `Add · ${usd(quotePoints)}`)}
          </button>
        </div>
      ) : (
        <p className="np-host-note">{addonReasonText(addon, blockReason, L)}</p>
      )}
    </div>
  );
}

function HostedLine({ claim, L, usd, user, openLine, act, disabled }: Common & {
  claim: ClaimView;
  openLine: Props['openLine'];
  act: (action: HostedAction) => void;
  disabled: boolean;
}) {
  const [review, setReview] = useState<'renew' | 'release' | 'addon-mms' | 'addon-voice' | null>(null);
  const { pricePoints, paidUntil, holdDays } = claim;
  const billingLocked = claim.disputeFrozen || claim.revocationStatus === 'PENDING_NOTICE';
  const renew = pricePoints !== null && paidUntil !== null && !billingLocked;

  const mmsRenewable = claim.mmsPricePoints !== null
    && claim.nativeMmsStatus === 'SUPPORTED'
    && claim.pcMmsSupported === true;
  const voiceRenewable = claim.voicePricePoints !== null
    && claim.nativeVoiceStatus === 'SUPPORTED'
    && claim.pcVoiceSupported === true;

  const [renewMms, setRenewMms] = useState(() => claim.mmsRenewEnabled && mmsRenewable);
  const [renewVoice, setRenewVoice] = useState(() => claim.voiceRenewEnabled && voiceRenewable);

  useEffect(() => {
    setRenewMms(claim.mmsRenewEnabled && mmsRenewable);
    setRenewVoice(claim.voiceRenewEnabled && voiceRenewable);
  }, [claim.mmsRenewEnabled, claim.voiceRenewEnabled, mmsRenewable, voiceRenewable]);

  const effectiveRenewMms = renewMms && mmsRenewable;
  const effectiveRenewVoice = renewVoice && voiceRenewable;
  const mmsCatchup = effectiveRenewMms ? claim.renewalMmsCatchupPoints : 0;
  const voiceCatchup = effectiveRenewVoice ? claim.renewalVoiceCatchupPoints : 0;
  const catchupTotal = mmsCatchup + voiceCatchup;
  const renewTotal = renew
    ? pricePoints
      + (effectiveRenewMms ? claim.mmsPricePoints! : 0)
      + (effectiveRenewVoice ? claim.voicePricePoints! : 0)
      + catchupTotal
    : 0;

  return <article className="np-host-block">
    <div className="np-host-addon__head">
      <h3>{claim.phoneNumber ?? claim.planLabel ?? L('托管记录', 'Hosting record')}</h3>
      <span className="np-host-badge np-host-badge--muted">
        {claim.claimMode === 'OFFICIAL_TEAM'
          ? L(`官方团队号池${claim.teamName ? ` · ${claim.teamName}` : ''}`, `Team Pool${claim.teamName ? ` · ${claim.teamName}` : ''}`)
          : claim.claimMode === 'THIRD_PARTY_DELEGATED'
            ? L(`第三方代买托管${claim.ownerEmailMasked ? ` · 原卡主 ${claim.ownerEmailMasked}` : ''}`, `Delegated${claim.ownerEmailMasked ? ` · Buyer ${claim.ownerEmailMasked}` : ''}`)
            : claim.claimMode === 'SELF_OTHER_EMAIL'
              ? L('本人异邮箱托管', 'Self (other email)')
              : L('本人同邮箱托管', 'Self (same email)')}
      </span>
    </div>
    {claim.disputeFrozen && (
      <p role="alert">
        {L(
          `争议冻结中${claim.disputeReason ? `（${claim.disputeReason}）` : ''}：自动撤回、退托管、续费与加购均已暂停，请联系客服核处。`,
          `Dispute freeze active${claim.disputeReason ? ` (${claim.disputeReason})` : ''}: automated revocation, release, renewals, and add-ons are paused pending review.`,
        )}
      </p>
    )}
    {claim.status === 'DELIVERED' && claim.revocationStatus === 'PENDING_NOTICE' && (
      <div className="np-host-delegation-box" role="status">
        <strong>{L('原购买者已发起撤回授权通知', 'Buyer-initiated revocation notice active')}</strong>
        <p>{L(
          `预计将于 ${claim.revocationEffectiveAt ? timestamp(claim.revocationEffectiveAt) : '通知期满后'} 自动停止云端通信、吊销 SIP 并释放云槽${claim.revocationReason ? `（原因：${claim.revocationReason}）` : ''}。通知期内不可续费或加购，请尽快备份重要消息，或点击下方“退托管”提前主动退出。`,
          `Cloud service and SIP will automatically terminate and release at ${claim.revocationEffectiveAt ? timestamp(claim.revocationEffectiveAt) : 'the end of the notice period'}${claim.revocationReason ? ` (Reason: ${claim.revocationReason})` : ''}. Renewals and add-ons are locked; back up your messages or click Release hosting to exit early.`,
        )}</p>
      </div>
    )}
    <p role="status">{statusText(claim, L)}</p>
    {claim.failureMessage && <p>{claim.failureMessage}</p>}
    <dl>
      <Order line={claim} L={L} />
      <dt>{L('申请时间', 'Requested')}</dt><dd>{timestamp(claim.createdAt)}</dd>
      {paidUntil && <><dt>{L('托管已付至', 'Hosting paid until')}</dt><dd>{timestamp(paidUntil)}</dd></>}
      {claim.nativePlanExpiresAt && <><dt>{L('原生套餐到期', 'Native plan ends')}</dt><dd>{timestamp(claim.nativePlanExpiresAt)}</dd></>}
      {claim.hasUsDataPlan && claim.nativeDataRemainingMb !== null && (
        <>
          <dt>{L('美国本土剩余流量', 'Remaining US data')}</dt>
          <dd>{claim.nativeDataRemainingMb} MB</dd>
        </>
      )}
    </dl>
    {claim.status === 'RELEASE_REQUESTED' && <div className="np-host-actions">
      <button type="button" disabled={disabled} onClick={() => act({ type: 'release' })}>{L('重试释放', 'Retry release')}</button>
    </div>}
    {claim.status === 'DELIVERED' && <>
      <div className="np-host-addons">
        <div className="np-host-addon">
          <div className="np-host-addon__head">
            <div>
              <strong>{L('双向短信基础托管', 'Base Two-Way SMS')}</strong>
              {pricePoints !== null && <span className="np-host-note"> · {usd(pricePoints)} / {L('30 天', '30d')}</span>}
            </div>
            <span className={`np-host-badge ${paidUntil && Date.parse(paidUntil) > Date.now() && claim.nativeLineStatus === 'active' ? 'np-host-badge--ok' : 'np-host-badge--warn'}`}>
              {paidUntil && Date.parse(paidUntil) > Date.now() && claim.nativeLineStatus === 'active'
                ? L('运行中', 'Active')
                : L('已暂停', 'Paused')}
            </span>
          </div>
        </div>
        <AddonRow
          addon="MMS"
          title={L('彩信 MMS（图文/语音消息）', 'MMS (Photo & Audio Messages)')}
          monthlyPrice={claim.mmsPricePoints}
          purchased={claim.mmsPurchased}
          paidUntil={claim.mmsPaidUntil}
          basePaidUntil={claim.paidUntil}
          active={claim.mmsActive}
          renewEnabled={claim.mmsRenewEnabled}
          quotePoints={claim.mmsAddonQuotePoints}
          remainingDays={claim.remainingDays}
          blockReason={claim.mmsBlockReason ?? (claim.nativeMmsStatus !== 'SUPPORTED' ? claim.nativeMmsReason : null)}
          disabled={disabled}
          usd={usd}
          L={L}
          onStartBuy={() => setReview('addon-mms')}
          onToggleRenew={enabled => act({ type: 'toggleAddonRenew', addon: 'MMS', enabled })}
        />
        <AddonRow
          addon="VOICE"
          title={L('SIP 语音通话（独立开通，不绑定彩信）', 'SIP Voice Calling (Independent of MMS)')}
          monthlyPrice={claim.voicePricePoints}
          purchased={claim.voicePurchased}
          paidUntil={claim.voicePaidUntil}
          basePaidUntil={claim.paidUntil}
          active={claim.voiceActive}
          renewEnabled={claim.voiceRenewEnabled}
          quotePoints={claim.voiceAddonQuotePoints}
          remainingDays={claim.remainingDays}
          blockReason={claim.voiceBlockReason ?? (claim.nativeVoiceStatus !== 'SUPPORTED' ? claim.nativeVoiceReason : null)}
          disabled={disabled}
          usd={usd}
          L={L}
          onStartBuy={() => setReview('addon-voice')}
          onToggleRenew={enabled => act({ type: 'toggleAddonRenew', addon: 'VOICE', enabled })}
        />
      </div>

      {holdDays !== null && <p className="np-host-note">{holdTerms(holdDays, L)}</p>}
      {!renew && !billingLocked && <p>{L('此记录暂不支持在线续费。', 'Online renewal is unavailable for this record.')}</p>}

      {review === 'addon-mms' && claim.mmsAddonQuotePoints !== null ? (
        <div className="np-host-renew-box">
          <p>{L(
            `确认从 ${user.email} 的 NoonPing 钱包扣除 ${usd(claim.mmsAddonQuotePoints)}（按剩余 ${claim.remainingDays ?? 1} 天折算）开通彩信 MMS？与当前托管周期同时到期，下期续费默认包含彩信（可随时设下期取消）。`,
            `Charge ${usd(claim.mmsAddonQuotePoints)} (prorated for ${claim.remainingDays ?? 1} days) to ${user.email} for MMS? It ends with the current hosting period and can be cancelled for the next period anytime.`,
          )}</p>
          <div className="np-host-actions">
            <button type="button" disabled={disabled} onClick={() => {
              const pts = claim.mmsAddonQuotePoints!;
              setReview(null);
              act({ type: 'buyAddon', addon: 'MMS', pricePoints: pts });
            }}>{L(`确认开通彩信 · ${usd(claim.mmsAddonQuotePoints)}`, `Confirm MMS · ${usd(claim.mmsAddonQuotePoints)}`)}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      ) : review === 'addon-voice' && claim.voiceAddonQuotePoints !== null ? (
        <div className="np-host-renew-box">
          <p>{L(
            `确认从 ${user.email} 的 NoonPing 钱包扣除 ${usd(claim.voiceAddonQuotePoints)}（按剩余 ${claim.remainingDays ?? 1} 天折算）开通 SIP 语音通话？与当前托管周期同时到期，无需购买彩信，下期可随时取消。`,
            `Charge ${usd(claim.voiceAddonQuotePoints)} (prorated for ${claim.remainingDays ?? 1} days) to ${user.email} for SIP voice calling? It ends with the current period and does not require MMS.`,
          )}</p>
          <div className="np-host-actions">
            <button type="button" disabled={disabled} onClick={() => {
              const pts = claim.voiceAddonQuotePoints!;
              setReview(null);
              act({ type: 'buyAddon', addon: 'VOICE', pricePoints: pts });
            }}>{L(`确认开通语音 · ${usd(claim.voiceAddonQuotePoints)}`, `Confirm SIP Voice · ${usd(claim.voiceAddonQuotePoints)}`)}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      ) : review === 'renew' && renew ? (
        <div className="np-host-renew-box">
          <p><strong>{L('选择下期 30 天托管组合', 'Choose your next 30-day hosting bundle')}</strong></p>
          <div className="np-host-renew-options">
            <label className="np-host-consent">
              <input type="checkbox" checked disabled />
              <span>{L(`基础双向短信托管（必选）· ${usd(pricePoints)}`, `Base two-way SMS hosting (required) · ${usd(pricePoints)}`)}</span>
            </label>
            {claim.mmsPricePoints !== null && (
              <label className="np-host-consent">
                <input
                  type="checkbox"
                  checked={effectiveRenewMms}
                  disabled={disabled || !mmsRenewable}
                  onChange={e => setRenewMms(e.target.checked)}
                />
                <span>
                  {L(`彩信 MMS · +${usd(claim.mmsPricePoints)}`, `MMS · +${usd(claim.mmsPricePoints)}`)}
                  {!mmsRenewable && <span className="np-host-note"> — {addonReasonText('MMS', claim.mmsBlockReason ?? claim.nativeMmsReason, L)}</span>}
                </span>
              </label>
            )}
            {claim.voicePricePoints !== null && (
              <label className="np-host-consent">
                <input
                  type="checkbox"
                  checked={effectiveRenewVoice}
                  disabled={disabled || !voiceRenewable}
                  onChange={e => setRenewVoice(e.target.checked)}
                />
                <span>
                  {L(`SIP 语音通话 · +${usd(claim.voicePricePoints)}`, `SIP Voice · +${usd(claim.voicePricePoints)}`)}
                  {!voiceRenewable && <span className="np-host-note"> — {addonReasonText('VOICE', claim.voiceBlockReason ?? claim.nativeVoiceReason, L)}</span>}
                </span>
              </label>
            )}
          </div>
          {catchupTotal > 0 && (
            <p className="np-host-note">{L(
              `含当前周期未覆盖天数的附加包折算差额 ${usd(catchupTotal)}（付款后即刻生效，与下期 30 天合并结算）。`,
              `Includes ${usd(catchupTotal)} prorated catch-up for uncovered days in your current period so add-ons stay active immediately.`,
            )}</p>
          )}
          {claim.voicePurchased && !effectiveRenewVoice && (
            <p className="np-host-note">{L('提示：未勾选 SIP 语音，下期将不再包含语音（当前已付期内仍有效至期满后自动吊销 SIP 凭证；若当前已到期则立即吊销）。', 'Note: SIP voice is unchecked for the next period (any already-paid voice window remains active until it ends, then SIP credentials are revoked).')}</p>
          )}
          <p>{L(
            `确认从 ${user.email} 的 NoonPing 钱包扣除 ${usd(renewTotal)}，续订 30 天云托管？USIMBox 原生套餐另计。`,
            `Charge ${usd(renewTotal)} to ${user.email} for 30 days of cloud hosting? Native USIMBox plan billing is separate.`,
          )}</p>
          <div className="np-host-actions">
            <button type="button" disabled={disabled || claim.maxPrepaidReached} onClick={() => {
              setReview(null);
              act({ type: 'renew', pricePoints: renewTotal, includeMms: effectiveRenewMms, includeVoice: effectiveRenewVoice });
            }}>{L(`确认付费续订 · ${usd(renewTotal)}`, `Pay and renew · ${usd(renewTotal)}`)}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      ) : review === 'release' && !claim.disputeFrozen ? (
        <div className="np-host-renew-box">
          <p>{L('退托管会停止所有云端短信、彩信与语音服务并吊销 SIP 凭证。请先保存所需消息，释放后需原购买账号在 USIMBox 换发才能再次使用。', 'Release stops all cloud SMS, MMS, and voice services and revokes SIP credentials. Save needed messages first; the original buyer must request a replacement in USIMBox before reusing the line.')}</p>
          <div className="np-host-actions">
            <button type="button" disabled={disabled} onClick={() => { setReview(null); act({ type: 'release' }); }}>{L('确认退托管', 'Confirm release')}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      ) : (
        <div className="np-host-actions">
          {renew && !claim.maxPrepaidReached && <button type="button" disabled={disabled} onClick={() => setReview('renew')}>{L(`续费 30 天 · ${usd(renewTotal)}`, `Renew 30 days · ${usd(renewTotal)}`)}</button>}
          {renew && claim.maxPrepaidReached && <span className="np-host-note">{L('已达 90 天最长预付上限', '90-day max prepaid reached')}</span>}
          <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => act({ type: 'refresh' })}>{L('同步 USIMBox 状态', 'Sync from USIMBox')}</button>
          {openLine(claim)}
          <button type="button" className="np-host-secondary" disabled={disabled || claim.disputeFrozen} onClick={() => setReview('release')}>{L('退托管', 'Release hosting')}</button>
        </div>
      )}
    </>}
  </article>;
}

export function HostingPanel(props: Props) {
  const { user, link, finish, api, L, onChange } = props;
  const client = useQueryClient();
  const key = ['usimbox-claims', user.id];
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const claims = useQuery({
    queryKey: key, queryFn: ({ signal }) => api.usimboxClaims(signal), retry: false, gcTime: 0,
    refetchInterval: query => query.state.data?.some(pending) ? 4000 : false,
  });

  async function update(result?: ClaimView) {
    if (result) {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<ClaimView[]>(key, current => [result, ...(current ?? []).filter(c => c.id !== result.id)]);
    }
    onChange();
    await claims.refetch();
  }

  function done(result?: ClaimView, text = '', expired = false) {
    finish(expired);
    setNotice(text);
    if (result || text) void update(result);
  }

  async function act(c: ClaimView, action: HostedAction) {
    if (busy) return;
    if (action.type === 'release' ? (c.status !== 'DELIVERED' && c.status !== 'RELEASE_REQUESTED') || (c.status === 'DELIVERED' && c.disputeFrozen) : c.status !== 'DELIVERED') return;
    setBusy(c.id);
    setNotice('');
    try {
      if (action.type === 'release') {
        await update(await api.usimboxClaimRelease(c.id));
      } else if (action.type === 'refresh') {
        const result = await api.usimboxClaimRefresh(c.id);
        await update(result);
        setNotice(L('已从 USIMBox 同步最新原生套餐与流量状态。', 'Synced latest native plan and capability status from USIMBox.'));
      } else if (action.type === 'renew' && c.paidUntil !== null) {
        const result = await api.usimboxClaimRenew(c.id, action.pricePoints, c.paidUntil, {
          includeMms: action.includeMms,
          includeVoice: action.includeVoice,
        });
        await update(result);
        setNotice(L('续费已确认，请查看最新已付截止时间与已生效附加包。', 'Renewal confirmed. Check the updated paid-through date and active add-ons.'));
      } else if (action.type === 'buyAddon' && c.paidUntil !== null) {
        const result = await api.usimboxClaimBuyAddon(c.id, action.addon, action.pricePoints, c.paidUntil);
        await update(result);
        setNotice(action.addon === 'MMS'
          ? L('彩信 MMS 附加包已开通，即刻生效至当前托管周期结束。', 'MMS add-on activated through the end of your current hosting period.')
          : L('SIP 语音附加包已开通，可在 NoonPing App 中绑定 SIP 凭证。', 'SIP voice add-on activated. You can now bind SIP credentials in the NoonPing App.'));
      } else if (action.type === 'toggleAddonRenew') {
        const result = await api.usimboxClaimSetAddonRenewal(c.id, action.addon, action.enabled);
        await update(result);
        setNotice(action.enabled
          ? L('已恢复下期续费包含该附加包。', 'Add-on will be included in the next renewal.')
          : L('已设为下期取消，本期截止前仍可继续使用。', 'Add-on cancelled for next renewal; current period stays active until expiry.'));
      }
    } catch (error) {
      setNotice(message(error, L));
      await update();
    } finally {
      setBusy(null);
    }
  }

  async function refreshAll() {
    if (busy) return;
    setBusy('refresh-all');
    setNotice('');
    try {
      const toSync = (claims.data ?? []).filter(c =>
        c.status === 'DELIVERED'
        && (c.nativeMmsStatus === 'UNKNOWN' || c.nativeVoiceStatus === 'UNKNOWN'
          || c.mmsBlockReason === 'SNAPSHOT_STALE' || c.voiceBlockReason === 'SNAPSHOT_STALE'),
      ).slice(0, 5);
      for (const c of toSync) {
        try { await api.usimboxClaimRefresh(c.id); } catch { /* Best-effort per claim; still refetch list below. */ }
      }
      await claims.refetch();
    } finally {
      setBusy(null);
    }
  }

  return <div className="np-host">
    <p>{L('当前账号', 'Signed in as')} <strong>{user.email}</strong></p>
    {link && <ClaimForm key={link.expiresAt} {...props} link={link} done={done} />}
    <div className="np-host-actions">
      <h2>{L('我的托管', 'My hosting')}</h2>
      <button type="button" className="np-host-secondary" disabled={!!busy || claims.isFetching} onClick={() => void refreshAll()}>{busy === 'refresh-all' || claims.isFetching ? L('刷新中…', 'Refreshing…') : L('刷新状态', 'Refresh status')}</button>
    </div>
    {claims.isError && <p role="alert">{message(claims.error, L)}</p>}
    {notice && <p role="status">{notice}</p>}
    {claims.isPending && <p role="status">{L('正在读取托管记录…', 'Loading hosting records…')}</p>}
    {claims.data?.length === 0 && <p>{link ? L('暂无托管记录。', 'No hosting records yet.') : L('暂无托管记录。如需新增，请从 USIMBox 订单页发起云托管。', 'No hosting records yet. Start hosting from your USIMBox order page.')}</p>}
    {claims.data?.map(c => <div key={c.id}>
      {busy === c.id && <p role="status">{L('正在处理…', 'Processing…')}</p>}
      <HostedLine {...props} key={`${c.status}-${c.pricePoints}-${c.paidUntil}-${c.mmsPurchased}-${c.voicePurchased}-${c.mmsRenewEnabled}-${c.voiceRenewEnabled}-${c.revocationStatus}-${c.disputeFrozen}`} claim={c} disabled={!!busy} act={action => void act(c, action)} />
    </div>)}
  </div>;
}
