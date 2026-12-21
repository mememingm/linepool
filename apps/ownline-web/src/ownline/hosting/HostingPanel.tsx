import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, RefreshCw } from 'lucide-react';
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
  hideAccountHeader?: boolean;
  /** False when kept mounted inside an inactive console tab so background polling pauses cleanly. */
  active?: boolean;
};

type HostedAction =
  | { type: 'renew'; pricePoints: number; includeMms: boolean; includeVoice: boolean }
  | { type: 'release' }
  | { type: 'refresh' }
  | { type: 'buyAddon'; addon: HostingAddonKind; pricePoints: number }
  | { type: 'toggleAddonRenew'; addon: HostingAddonKind; enabled: boolean };

function formatUsPhone(raw: string) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `+1 (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return raw;
}

function formatShortDate(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysUntil(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return Math.ceil((ms - Date.now()) / 86_400_000);
}

function formatElapsed(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function WriteProgressCard({ claim, L, active = true }: { claim: ClaimView; L: Translate; active?: boolean }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);

  const createdMs = Date.parse(claim.createdAt);
  const elapsedMs = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;

  let activeStep = 1;
  let pct = 18;
  let headline = L('正在核验 USIMBox 授权并准备写卡…', 'Verifying USIMBox authorization…');
  let stageLabel = L('步骤 1 / 5 · 锁定订单与校验凭证', 'Step 1 / 5 · Locking order');

  if (claim.status === 'CONFIRMING' && claim.submitStartedAt) {
    activeStep = 2;
    pct = 32;
    headline = L('已换取 LPA，正在提交至云端卡槽…', 'Submitting LPA to cloud eSIM slot…');
    stageLabel = L('步骤 2 / 5 · 分配云端卡槽', 'Step 2 / 5 · Assigning cloud slot');
  } else if (claim.status === 'WRITING') {
    const stage = claim.pcWriteStage;
    if (stage === 'ACTIVATING') {
      activeStep = 4;
      pct = 82;
      headline = L('正在接入美国运营商网络并绑定号码…', 'Connecting to US carrier network…');
      stageLabel = L('步骤 4 / 5 · 驻网与回传号码（ACTIVATING）', 'Step 4 / 5 · Network activation (ACTIVATING)');
    } else if (stage === 'WRITING') {
      activeStep = 3;
      pct = 58;
      headline = L('正在写入 eSIM 档案到云端芯片…', 'Installing eSIM profile onto cloud slot…');
      stageLabel = L('步骤 3 / 5 · 写入 eSIM 档案（WRITING）', 'Step 3 / 5 · Writing eSIM profile (WRITING)');
    } else {
      activeStep = 2;
      pct = 36;
      headline = L('已进入云端写卡队列，准备写入…', 'Queued for cloud eSIM installation…');
      stageLabel = L('步骤 2 / 5 · 已提交云端队列（QUEUED）', 'Step 2 / 5 · Queued on cloud slot (QUEUED)');
    }
  }

  const steps = [
    {
      num: 1,
      title: L('核验 USIMBox 授权并锁定订单', 'Verify USIMBox authorization'),
      desc: claim.usimboxPrepaidPoints > 0
        ? L('USIMBox 首月代付已核验，原激活码进入托管保护', 'USIMBox prepay verified; LPA protected')
        : L('已确认托管订单并换取一次性 LPA 凭证', 'Order confirmed and LPA secured'),
      activeTag: L('校验中', 'Checking'),
    },
    {
      num: 2,
      title: L('分配美国云端专用卡槽', 'Allocate US cloud slot'),
      desc: claim.pcOrderId
        ? L(`写卡单号 ${claim.pcOrderId} 已进入云端托管池`, `Write order ${claim.pcOrderId} queued`)
        : L('正在为你的线路分配专属云端卡槽', 'Allocating dedicated cloud SIM slot'),
      activeTag: 'QUEUED',
    },
    {
      num: 3,
      title: L('写入 eSIM 档案到云端芯片', 'Write eSIM profile'),
      desc: L('正在下载运营商配置文件并校验 ICCID', 'Downloading carrier profile and validating ICCID'),
      activeTag: 'WRITING',
    },
    {
      num: 4,
      title: L('接入美国运营商网络并绑定号码', 'Attach to US carrier network'),
      desc: L('驻网完成后自动回传美国号码与彩信/语音硬件支持状态', 'Attaching to carrier and syncing capabilities'),
      activeTag: 'ACTIVATING',
    },
    {
      num: 5,
      title: L('交付至你的 NoonPing 工作台', 'Deliver to NoonPing workspace'),
      desc: L('立即可收发双向短信，并同步更新 USIMBox 状态', 'Ready for two-way messaging in your inbox'),
      activeTag: L('即将完成', 'Finishing'),
    },
  ];

  return (
    <div className="np-progress-card" role="status" aria-live="polite">
      <div className="np-progress-top">
        <div>
          <span className="np-host-kicker np-host-mono">
            {claim.pcOrderId ? L(`写卡单号 ${claim.pcOrderId} · 实时同步`, `Order ${claim.pcOrderId} · Live sync`) : L('云端写卡 · 实时同步', 'Cloud install · Live sync')}
          </span>
          <div className="np-progress-headline">{headline}</div>
        </div>
        <span className="np-timer-pill np-host-mono">
          <span className="np-pulse-dot" aria-hidden="true" />
          <span>{L('已用', 'Elapsed')} {formatElapsed(elapsedMs)}</span>
        </span>
      </div>

      <div className="np-progress-bar">
        <div className="np-progress-bar__meta">
          <span>{stageLabel}</span>
          <span className="np-host-mono">{pct}%</span>
        </div>
        <div className="np-progress-track">
          <div className="np-progress-fill" style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
      </div>

      <div className="np-stepper">
        {steps.map(step => {
          const cls = step.num < activeStep ? 'is-done' : step.num === activeStep ? 'is-active' : 'is-pending';
          return (
            <div key={step.num} className={`np-step ${cls}`}>
              <div className="np-step__dot">{step.num < activeStep ? '✓' : step.num}</div>
              <div>
                <div className="np-step__title">{step.title}</div>
                <div className="np-step__desc">{step.desc}</div>
              </div>
              <span className="np-step__tag np-host-mono">
                {step.num < activeStep ? L('已完成', 'Done') : step.num === activeStep ? step.activeTag : L('等待中', 'Pending')}
              </span>
            </div>
          );
        })}
      </div>

      <p className="np-host-note">
        {L('系统每 5 秒自动同步上游写卡阶段（通常需 1–3 分钟）。你可以安全离开此页，写卡完成后号码将自动出现在 NoonPing 工作台。', 'Syncing live every 5 seconds (typically 1–3 minutes). You can safely leave this page; your number will appear in NoonPing automatically once ready.')}
      </p>
    </div>
  );
}

function timestamp(value: string) {
  return new Date(value).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
}

function holdTerms(days: number, L: Translate) {
  return days === 0
    ? L('到期未续费即停止通信并进入释放流程。', 'Without renewal, service stops and release begins at expiry.')
    : L(`到期未续费将暂停通信，保留 ${days} 天后释放云槽。`, `If not renewed, service pauses at expiry and releases after a ${days}-day hold.`);
}

function pending(claim: ClaimView) {
  return claim.status === 'WRITING' || claim.status === 'RELEASE_REQUESTED'
    || (claim.status === 'CONFIRMING' && claim.failureCode !== 'PC_WRITE_UNCONFIRMED');
}

function lineStateInfo(c: ClaimView, L: Translate): { label: string; tone: 'ok' | 'warn' | 'alert' | 'muted' } {
  switch (c.status) {
    case 'DELIVERED':
      if (c.disputeFrozen) return { label: L('争议冻结', 'Frozen'), tone: 'alert' };
      if (c.revocationStatus === 'PENDING_NOTICE') return { label: L('撤回通知期', 'Revoking'), tone: 'warn' };
      if (c.paidUntil && Date.parse(c.paidUntil) <= Date.now()) {
        return { label: L('托管已到期', 'Expired'), tone: 'alert' };
      }
      if (c.nativeLineStatus !== 'active' || (c.nativePlanExpiresAt && Date.parse(c.nativePlanExpiresAt) <= Date.now())) {
        return { label: L('原生线路停机', 'Native inactive'), tone: 'alert' };
      }
      return { label: L('运行中', 'Active'), tone: 'ok' };
    case 'CONFIRMING':
      return c.failureCode === 'PC_WRITE_UNCONFIRMED'
        ? { label: L('待人工核实', 'Needs review'), tone: 'warn' }
        : { label: L('确认中', 'Confirming'), tone: 'warn' };
    case 'WRITING':
      return { label: L('写卡中', 'Installing'), tone: 'warn' };
    case 'RELEASE_REQUESTED':
      return { label: L('释放中', 'Releasing'), tone: 'warn' };
    case 'RELEASED':
      return { label: L('已退托管', 'Released'), tone: 'muted' };
    case 'FAILED':
      return { label: L('交付失败', 'Failed'), tone: 'alert' };
  }
}

function statusText(c: ClaimView, L: Translate) {
  switch (c.status) {
    case 'DELIVERED':
      if (c.paidUntil && Date.parse(c.paidUntil) <= Date.now()) {
        return L('托管已到期，请在宽限期内续费恢复通信。', 'Hosting expired. Renew during the grace period to resume.');
      }
      if (c.nativeLineStatus !== 'active' || (c.nativePlanExpiresAt && Date.parse(c.nativePlanExpiresAt) <= Date.now())) {
        return L('原生线路已到期或停机，请在 USIMBox 续费后恢复。', 'Native USIMBox line expired or inactive. Renew in USIMBox to resume.');
      }
      return L('运行中', 'Active');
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
      return L('需 100MB / 300MB / 1GB 美国本土流量套餐支持（当前原生套餐不含美国流量）', 'Requires a 100MB / 300MB / 1GB US local data plan');
    case 'US_DATA_EXHAUSTED':
      return L('美国本土流量已用尽，彩信已暂停；在 USIMBox 恢复流量后自动生效', 'US local data exhausted; MMS pauses until restored in USIMBox');
    case 'NATIVE_LINE_INACTIVE':
      return L('原生线路已过期或停机，请先在 USIMBox 续费恢复', 'Native USIMBox line is inactive; renew in USIMBox first');
    case 'UPSTREAM_SLOT_MMS_UNSUPPORTED':
      return L('当前云端卡槽不支持彩信能力', 'This cloud hosting slot does not support MMS');
    case 'UPSTREAM_SLOT_VOICE_UNSUPPORTED':
      return L('当前云端卡槽不支持 SIP 语音能力', 'This cloud hosting slot does not support SIP voice');
    case 'SNAPSHOT_STALE':
    case 'NATIVE_CAPABILITY_UNKNOWN':
    case 'PLAN_METADATA_MISSING':
    case 'US_DATA_QUOTA_UNKNOWN':
      return L('原生能力待同步，可点下方「同步 USIMBox 状态」刷新', 'Capability snapshot needs refresh; click Sync from USIMBox');
    case 'ADDON_SALES_DISABLED':
      return L('暂未开放加购', 'Currently unavailable');
    case 'HOSTING_EXPIRED':
      return L('托管已到期，请先续费基础托管', 'Hosting expired; renew base hosting first');
    case 'HOSTING_REVOCATION_PENDING':
      return L('原购买者撤回通知期内，暂不可加购或续费', 'Locked during buyer revocation notice');
    case 'HOSTING_DISPUTE_FROZEN':
      return L('争议冻结中，暂不可变更计费项', 'Frozen under dispute review');
    case 'PLAN_NO_VOICE':
    case 'VOICE_MINUTES_EXHAUSTED':
    case 'NATIVE_VOICE_UNSUPPORTED':
      return L('当前原生线路语音额度不可用或已耗尽', 'Native voice allowance unavailable or exhausted');
    default:
      return addon === 'MMS'
        ? L('当前暂不支持彩信', 'MMS currently unavailable')
        : L('当前暂不支持 SIP 语音', 'SIP voice currently unavailable');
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
      ? L('不支持（需 100MB/300MB/1GB 美国流量套餐）', 'Not supported (requires US data plan)')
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
    case 'HOSTING_PREPAY_DISABLED': return L('当前暂未启用 USIMBox 首月代付结算，请返回 USIMBox 取消代付后重试。', 'USIMBox prepaid first-month settlement is currently disabled. Cancel and retry from USIMBox.');
    case 'HOSTING_PREPAY_PRICE_MISMATCH': return L('USIMBox 代付金额与当前托管报价不一致，请返回 USIMBox 取消并自动退回余额后重试。', 'Prepaid amount does not match current hosting price. Cancel in USIMBox for an automatic refund and retry.');
    case 'PREPAY_VOUCHER_EXCLUSIVE': return L('USIMBox 代付首月与服务抵扣券不可叠加使用。', 'USIMBox prepaid first month cannot be stacked with a service voucher.');
    case 'USIMBOX_PREPAY_REF_MISSING': return L('USIMBox 代付凭证缺失，请返回 USIMBox 重试。', 'USIMBox prepay reference is missing. Please retry from USIMBox.');
    case 'USIMBOX_PREPAY_MISMATCH': return L('USIMBox 代付状态已变更，请返回 USIMBox 核对后重试。', 'USIMBox prepay state changed. Check USIMBox and retry.');
    default: return L('无法完成操作，请核对最新状态。如有疑问，请联系客服。', 'Check the latest status. If the problem persists, contact support.');
  }
}

function Order({ line, L }: { line: ClaimView | ClaimPreview; L: Translate }) {
  return <>
    <dt>{L('USIMBox 订单', 'USIMBox order')}</dt><dd className="np-host-mono">{line.usimboxOrderId}</dd>
    {line.iccidMasked && <><dt>ICCID</dt><dd className="np-host-mono">{line.iccidMasked}</dd></>}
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
          || reason === 'HOSTING_PREPAY_DISABLED'
          || reason === 'HOSTING_PREPAY_PRICE_MISMATCH'
          || reason === 'PREPAY_VOUCHER_EXCLUSIVE'
          || reason === 'USIMBOX_PREPAY_REF_MISSING'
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
  const isUsimboxPrepaid = Boolean(quote && quote.usimboxPrepaidPoints > 0);
  const insufficientBalance = quote ? walletBalance < quote.pricePoints : false;

  return <section className="np-host-block np-host-block--active">
    {quote ? <>
      <h2>{L('确认费用与托管期限', 'Review your hosting terms')}</h2>
      {isUsimboxPrepaid && (
        <div className="np-host-prepay-banner" role="status">
          <div>
            <div className="np-host-prepay-banner__title">
              {L(`首月基础托管已由 USIMBox 现金余额代付 ${usd(quote.usimboxPrepaidPoints)}`, `First month prepaid via USIMBox cash (${usd(quote.usimboxPrepaidPoints)})`)}
            </div>
            <div className="np-host-prepay-banner__sub">
              {L('30 天双向短信托管 · 无需再向 NoonPing 充值；写卡未交付自动退回 USIMBox', '30-day two-way SMS hosting · No NoonPing top-up needed; auto-refunded if install fails')}
            </div>
          </div>
          <div className="np-host-prepay-banner__amount">
            <div className="np-host-note">{L('本次 NoonPing 实付', 'Due on NoonPing')}</div>
            <div className="np-host-prepay-banner__zero np-host-mono">{usd(quote.pricePoints)}</div>
          </div>
        </div>
      )}
      <dl>
        <Order line={quote} L={L} />
        {quote.planLabel && <><dt>{L('原生套餐', 'Native plan')}</dt><dd>{quote.planLabel}</dd></>}
        <dt>{L('授权模式', 'Authorization mode')}</dt>
        <dd>
          {quote.claimMode === 'OFFICIAL_TEAM'
            ? L(`官方团队号池${quote.teamName ? `（${quote.teamName}）` : ''}`, `Official Team Pool${quote.teamName ? ` (${quote.teamName})` : ''}`)
            : quote.claimMode === 'THIRD_PARTY_DELEGATED'
              ? L('第三方代买托管（定向授权）', 'Third-party delegated hosting')
              : quote.claimMode === 'SELF_OTHER_EMAIL'
                ? L('本人异邮箱托管', 'Self hosting (other email)')
                : L('本人同邮箱托管', 'Self hosting (same email)')}
        </dd>
        <dt>{L('原购买账号', 'Original buyer')}</dt><dd>{quote.ownerEmailMasked}</dd>
        <dt>{L('原生套餐到期', 'Native plan ends')}</dt><dd className="np-host-mono">{formatShortDate(quote.nativePlanExpiresAt)}</dd>
        <dt>{L('彩信 / 语音资格', 'MMS / Voice')}</dt>
        <dd>
          {previewCapabilitySummary('MMS', quote.nativeMmsStatus, quote.nativeMmsReason, quote.mmsPricePoints, usd, L)}
          {' · '}
          {previewCapabilitySummary('VOICE', quote.nativeVoiceStatus, quote.nativeVoiceReason, quote.voicePricePoints, usd, L)}
        </dd>
        <dt>{L('接收与付款账号', 'Recipient & payer')}</dt><dd>{user.email}</dd>
        <dt>{L('NoonPing 钱包余额', 'Wallet balance')}</dt><dd className="np-host-mono"><strong>{usd(walletBalance)}</strong></dd>
        <dt>{L('基础托管（双向短信）', 'Base hosting (2-way SMS)')}</dt>
        <dd className="np-host-mono">
          <strong>{usd(quote.pricePoints)} / {L('30 天', '30d')}</strong>
          {isUsimboxPrepaid && (
            <span className="np-host-note" style={{ marginLeft: 8 }}>
              {L(`（原价 ${usd(quote.basePricePoints ?? quote.usimboxPrepaidPoints)}，USIMBox 已代付）`,
                `(Base ${usd(quote.basePricePoints ?? quote.usimboxPrepaidPoints)}, prepaid)`)}
            </span>
          )}
          {quote.voucherDiscountPoints > 0 && (
            <span className="np-host-note" style={{ marginLeft: 8 }}>
              {L(`（券 ${quote.voucherCode ?? ''} 减 ${usd(quote.voucherDiscountPoints)}）`,
                `(Voucher ${quote.voucherCode ?? ''} -${usd(quote.voucherDiscountPoints)})`)}
            </span>
          )}
        </dd>
        <dt>{L('认领链接有效至', 'Claim link expires')}</dt><dd className="np-host-mono">{timestamp(quote.expiresAt)}</dd>
      </dl>
      {!isUsimboxPrepaid && (
        <form onSubmit={applyVoucher} className="np-host-voucher-row">
          <input maxLength={32} value={voucherInput} disabled={!!busy} aria-label={L('服务抵扣券码（选填）', 'Service voucher code (optional)')} placeholder={L('服务抵扣券码（选填，例如 NP-XXXXXXXXXX）', 'Optional service voucher (e.g. NP-XXXXXXXXXX)')} onChange={e => setVoucherInput(e.target.value.toUpperCase())} />
          <button type="submit" className="np-host-secondary" disabled={!!busy}>{busy === 'preview' ? L('核验中…', 'Checking…') : L('应用抵扣券', 'Apply voucher')}</button>
          {quote.voucherCode && (
            <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => { setVoucherInput(''); void loadQuote(''); }}>{L('清除券码', 'Clear')}</button>
          )}
        </form>
      )}
      {insufficientBalance && (
        <div className="np-host-wallet-warn" role="status">
          <span>
            {L(`当前 NoonPing 钱包余额 ${usd(walletBalance)}，本次基础托管需 ${usd(quote.pricePoints)}。请先充值或使用上方抵扣券。`,
              `Wallet balance (${usd(walletBalance)}) is below the ${usd(quote.pricePoints)} hosting fee. Top up or apply a voucher.`)}
          </span>
          <div className="np-host-wallet-warn__actions">
            <a href="/app/points" target="_blank" rel="noopener noreferrer">{L('去充值（新窗口）', 'Top up wallet')}</a>
            <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => onChange()}>{L('我已充值，刷新余额', 'Refresh balance')}</button>
          </div>
        </div>
      )}
      <p className="np-host-note">
        {L('交付后起算 30 天（手动续费），含双向短信；原套餐续费与换发仍在 USIMBox。', '30 days from delivery (manual renewal), two-way SMS included; native plans stay in USIMBox.')}{' '}
        {holdTerms(quote.holdDays, L)}{' '}
        {L('退托管会停止云端通信，原激活码不可复用。', 'Releasing stops cloud service and the original LPA cannot be reused.')}
      </p>
      {quote.claimMode === 'OFFICIAL_TEAM' && (
        <div className="np-host-delegation-box">
          <strong>{L('官方团队号池交付说明', 'Official Team Pool Delivery')}</strong>
          <p>{L(
            `交付后将直接进入团队「${quote.teamName ?? quote.teamId ?? ''}」未分配号池，请在团队控制台（/team）派发给员工。`,
            `Delivered directly to the Unassigned Pool of team "${quote.teamName ?? quote.teamId ?? ''}". Assign to staff in /team.`,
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
          <span>{isUsimboxPrepaid
            ? L(`我同意上述条件，确认使用 USIMBox 已代付的 ${usd(quote.usimboxPrepaidPoints)} 立即开始云端写卡（本次 NoonPing 实付 ${usd(quote.pricePoints)}）。`, `I agree to these terms and confirm starting cloud installation using the ${usd(quote.usimboxPrepaidPoints)} USIMBox prepay (${usd(quote.pricePoints)} due on NoonPing).`)
            : L(`我同意上述条件，并授权从当前 NoonPing 钱包扣除 ${usd(quote.pricePoints)}。`, `I agree to these terms and authorize a ${usd(quote.pricePoints)} charge to this NoonPing wallet.`)}</span>
        </label>
        {quote.claimMode === 'THIRD_PARTY_DELEGATED' && (
          <label className="np-host-consent"><input type="checkbox" checked={delegationAgreed} disabled={!!busy} onChange={e => setDelegationAgreed(e.target.checked)} />
            <span>{L(`我已知悉并接受第三方代买托管的权责划分、${quote.delegationNoticeHours} 小时撤回通知期及号码连续性风险。`, `I acknowledge and accept the third-party delegation boundaries, ${quote.delegationNoticeHours}h revocation notice period, and number continuity risks.`)}</span>
          </label>
        )}
        <div className="np-host-actions">
          <button type="button" disabled={!agreed || (quote.claimMode === 'THIRD_PARTY_DELEGATED' && !delegationAgreed) || !!busy || insufficientBalance} onClick={() => void confirmClaim()}>
            {busy === 'confirm' ? L('提交中…', 'Submitting…') : isUsimboxPrepaid ? L('确认 0 元托管并开始写卡', 'Confirm & install ($0 due)') : L('确认付费托管并开始写卡', 'Pay and install')}
          </button>
          <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => done()}>{L('暂不认领', 'Dismiss')}</button>
        </div>
      </> : <>
        <p role="alert">{L('云端槽位暂满，请稍后从 USIMBox 重新发起。', 'No cloud slots are available. Start again from USIMBox later.')}</p>
        <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => done()}>{L('暂不认领', 'Dismiss')}</button>
      </>}
    </> : <>
      <h2>{L('正在核对托管订单', 'Loading hosting quote')}</h2>
      <p role="status">{busy === 'preview' ? L(`正在为 ${user.email} 核对 USIMBox 订单与报价…`, `Loading USIMBox order and quote for ${user.email}…`) : L('未能加载订单报价，请核对提示后重试。', 'Could not load the hosting quote. Review the error below and retry.')}</p>
      <div className="np-host-actions">
        {busy !== 'preview' && <button type="button" onClick={() => void loadQuote()}>{L('重新获取报价', 'Retry loading quote')}</button>}
        <button type="button" className="np-host-secondary" disabled={!!busy} onClick={() => done()}>{L('暂不认领', 'Dismiss')}</button>
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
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
    <div className="np-line-addon-row">
      <div className="np-line-addon-main">
        <div className="np-line-addon-title">
          <strong>{title}</strong>
          {monthlyPrice !== null && <span className="np-host-note np-host-mono">+{usd(monthlyPrice)}/{L('30天', '30d')}</span>}
        </div>
        {purchased ? (
          <p className="np-host-note">
            {!active
              ? addonReasonText(addon, blockReason, L)
              : endsEarlier && addonPaidUntil
                ? L(`已付至 ${formatShortDate(addonPaidUntil)}（早于基础托管截止日）`, `Paid until ${formatShortDate(addonPaidUntil)} (ends earlier than base)`)
                : renewEnabled
                  ? L('已开通 · 下期续费自动包含', 'Active · Included in next renewal')
                  : L('已开通 · 下期取消，本期截止前仍有效', 'Active · Cancelled for next renewal')}
          </p>
        ) : quotePoints !== null ? (
          <p className="np-host-note">
            {L(`按本期剩余 ${remainingDays ?? 1} 天折算，与基础托管同日到期`, `Prorated for ${remainingDays ?? 1} remaining days`)}
          </p>
        ) : (
          <p className="np-host-note">{addonReasonText(addon, blockReason, L)}</p>
        )}
      </div>

      <div className="np-line-addon-ctrl">
        {purchased ? (
          endsEarlier && quotePoints !== null ? (
            <button type="button" className="np-host-btn-sm" disabled={disabled} onClick={onStartBuy}>
              {L(`补齐 · ${usd(quotePoints)}`, `Extend · ${usd(quotePoints)}`)}
            </button>
          ) : renewEnabled ? (
            <button type="button" className="np-host-secondary np-host-btn-sm" disabled={disabled} onClick={() => onToggleRenew(false)}>
              {L('下期取消', 'Cancel next')}
            </button>
          ) : canReenableNext ? (
            <button type="button" className="np-host-secondary np-host-btn-sm" disabled={disabled} onClick={() => onToggleRenew(true)}>
              {L('恢复下期', 'Include next')}
            </button>
          ) : (
            <span className={`np-state-chip np-state-chip--${active ? 'ok' : 'warn'}`}>
              <span className="np-state-dot" aria-hidden="true" />
              <span>{active ? L('运行中', 'Active') : L('已暂停', 'Paused')}</span>
            </span>
          )
        ) : quotePoints !== null ? (
          <button type="button" className="np-host-btn-sm" disabled={disabled} onClick={onStartBuy}>
            {L(`加购 · ${usd(quotePoints)}`, `Add · ${usd(quotePoints)}`)}
          </button>
        ) : (
          <span className="np-state-chip np-state-chip--muted">{L('不可用', 'Unavailable')}</span>
        )}
      </div>
    </div>
  );
}

function HostedLine({ claim, L, usd, user, openLine, act, disabled, active = true }: Common & {
  claim: ClaimView;
  openLine: Props['openLine'];
  act: (action: HostedAction) => void;
  disabled: boolean;
  active?: boolean;
}) {
  const [review, setReview] = useState<'renew' | 'release' | 'addon-mms' | 'addon-voice' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [copyPhoneState, setCopyPhoneState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyPhoneTimerRef = useRef<number | null>(null);
  const detailsId = useId();

  useEffect(() => () => {
    if (copyPhoneTimerRef.current !== null) window.clearTimeout(copyPhoneTimerRef.current);
  }, []);

  const { pricePoints, paidUntil, holdDays } = claim;
  const isInstalling = claim.status === 'WRITING' || (claim.status === 'CONFIRMING' && claim.failureCode !== 'PC_WRITE_UNCONFIRMED');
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

  const stateBadge = lineStateInfo(claim, L);
  const hostDaysLeft = daysUntil(paidUntil);
  const nativeDaysLeft = daysUntil(claim.nativePlanExpiresAt);
  const hostSoon = hostDaysLeft !== null && hostDaysLeft <= 7;
  const nativeSoon = nativeDaysLeft !== null && nativeDaysLeft <= 7;
  const nativeEndsBeforeHost = Boolean(
    paidUntil && claim.nativePlanExpiresAt && Date.parse(claim.nativePlanExpiresAt) < Date.parse(paidUntil),
  );
  const isDeliveredActive = claim.status === 'DELIVERED' && stateBadge.tone === 'ok';
  const showHoldAlert = claim.status === 'DELIVERED' && (hostSoon || stateBadge.tone === 'alert');

  const mmsPillState = claim.mmsPurchased
    ? (claim.mmsActive ? 'ok' : 'warn')
    : claim.mmsAddonQuotePoints !== null ? 'buyable' : 'muted';
  const voicePillState = claim.voicePurchased
    ? (claim.voiceActive ? 'ok' : 'warn')
    : claim.voiceAddonQuotePoints !== null ? 'buyable' : 'muted';

  const handleCopyPhone = async () => {
    if (copyPhoneTimerRef.current !== null) window.clearTimeout(copyPhoneTimerRef.current);
    try {
      if (!navigator.clipboard?.writeText || !claim.phoneNumber) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(claim.phoneNumber);
      setCopyPhoneState('copied');
    } catch {
      setCopyPhoneState('failed');
    }
    copyPhoneTimerRef.current = window.setTimeout(() => setCopyPhoneState('idle'), 1800);
  };

  return (
    <article className={`np-line-card${claim.status === 'DELIVERED' || isInstalling ? ' np-line-card--active' : ''}`}>
      {/* Primary surface: Identity + Quiet Status + Single Primary CTA */}
      <div className="np-line-head">
        <div className="np-line-identity">
          <div className="np-line-title-row">
            <h3 className="np-line-phone np-host-mono">
              {claim.phoneNumber ? formatUsPhone(claim.phoneNumber) : (claim.planLabel ?? L('托管记录', 'Hosting record'))}
            </h3>
            <span className={`np-state-chip np-state-chip--${stateBadge.tone}`}>
              <span className={`np-state-dot${isInstalling ? ' np-state-dot--live' : ''}`} aria-hidden="true" />
              <span>{stateBadge.label}</span>
            </span>
            {claim.phoneNumber && (
              <button
                type="button"
                className="np-icon-copy-btn"
                aria-label={copyPhoneState === 'copied' ? L('已复制号码', 'Phone number copied') : L('复制号码', 'Copy phone number')}
                data-state={copyPhoneState}
                onClick={() => void handleCopyPhone()}
              >
                {copyPhoneState === 'copied' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>
                  {copyPhoneState === 'copied'
                    ? L('已复制', 'Copied')
                    : copyPhoneState === 'failed'
                      ? L('请手动复制', 'Select to copy')
                      : L('复制', 'Copy')}
                </span>
              </button>
            )}
          </div>
          <div className="np-line-sub">
            {claim.planLabel && <span>{claim.planLabel}</span>}
            {claim.claimMode === 'OFFICIAL_TEAM' && (
              <span>{L(`团队号池${claim.teamName ? ` · ${claim.teamName}` : ''}`, `Team Pool${claim.teamName ? ` · ${claim.teamName}` : ''}`)}</span>
            )}
            {claim.claimMode === 'THIRD_PARTY_DELEGATED' && (
              <span>{L(`代买托管${claim.ownerEmailMasked ? ` · ${claim.ownerEmailMasked}` : ''}`, `Delegated${claim.ownerEmailMasked ? ` · ${claim.ownerEmailMasked}` : ''}`)}</span>
            )}
            {claim.usimboxPrepaidPoints > 0 && (
              <span>{L(`首月 USIMBox 代付 ${usd(claim.usimboxPrepaidPoints)}`, `1st mo prepaid ${usd(claim.usimboxPrepaidPoints)}`)}</span>
            )}
          </div>
        </div>

        {/* Single primary CTA on the card */}
        {claim.status === 'DELIVERED' && (
          <div className="np-line-primary-cta">
            {openLine(claim)}
          </div>
        )}
      </div>

      {/* Urgent alerts only (Silent when healthy, loud when abnormal) */}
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
            `预计将于 ${claim.revocationEffectiveAt ? timestamp(claim.revocationEffectiveAt) : '通知期满后'} 自动停止云端通信并释放云槽${claim.revocationReason ? `（原因：${claim.revocationReason}）` : ''}。通知期内不可续费或加购，请及时备份消息或主动退托管。`,
            `Cloud service will automatically terminate at ${claim.revocationEffectiveAt ? timestamp(claim.revocationEffectiveAt) : 'notice end'}${claim.revocationReason ? ` (${claim.revocationReason})` : ''}. Renewals and add-ons are locked; back up messages or release early.`,
          )}</p>
        </div>
      )}
      {isInstalling && <WriteProgressCard claim={claim} L={L} active={active} />}
      {!isInstalling && claim.status !== 'DELIVERED' && <p role="status">{statusText(claim, L)}</p>}
      {claim.status === 'DELIVERED' && !isDeliveredActive && !claim.disputeFrozen && claim.revocationStatus !== 'PENDING_NOTICE' && (
        <p role="alert">{statusText(claim, L)}</p>
      )}
      {claim.failureMessage && <p role="alert">{claim.failureMessage}</p>}

      {/* Compact decision strip: Dates + Capabilities (1 glance, no 6-row table or 3 stacked cards) */}
      {claim.status === 'DELIVERED' && (
        <div className="np-line-summary">
          <div className="np-line-dates">
            {paidUntil && (
              <span className={`np-date-item${hostSoon ? ' np-date-item--warn' : ''}`}>
                <span className="np-date-label">{L('托管至', 'Hosted until')}</span>
                <strong className="np-host-mono">{formatShortDate(paidUntil)}</strong>
                {hostSoon && hostDaysLeft !== null && hostDaysLeft > 0 && (
                  <span className="np-date-tag">{L(`剩 ${hostDaysLeft} 天`, `${hostDaysLeft}d left`)}</span>
                )}
              </span>
            )}
            {claim.nativePlanExpiresAt && (
              <span className={`np-date-item${nativeSoon || nativeEndsBeforeHost ? ' np-date-item--warn' : ''}`}>
                <span className="np-date-label">{L('原生至', 'Native until')}</span>
                <strong className="np-host-mono">{formatShortDate(claim.nativePlanExpiresAt)}</strong>
                {nativeEndsBeforeHost && (
                  <span className="np-date-tag">{L('早于托管到期', 'Ends earlier')}</span>
                )}
              </span>
            )}
            {claim.hasUsDataPlan && claim.nativeDataRemainingMb !== null && (
              <span className={`np-date-item${claim.nativeDataRemainingMb <= 20 ? ' np-date-item--warn' : ''}`}>
                <span className="np-date-label">{L('美国流量', 'US data')}</span>
                <strong className="np-host-mono">{claim.nativeDataRemainingMb} MB</strong>
              </span>
            )}
          </div>

          <div className="np-line-caps" aria-label={L('线路能力状态', 'Line capabilities')}>
            <span className={`np-cap-chip np-cap-chip--${isDeliveredActive ? 'ok' : 'warn'}`}>
              <span className="np-state-dot" aria-hidden="true" />
              <span>{L('双向短信', '2-Way SMS')}</span>
            </span>

            {mmsPillState === 'buyable' ? (
              <button
                type="button"
                className="np-cap-chip np-cap-chip--buy"
                disabled={disabled}
                onClick={() => setReview('addon-mms')}
              >
                <span>{L(`彩信 MMS · +${usd(claim.mmsAddonQuotePoints!)}`, `MMS · +${usd(claim.mmsAddonQuotePoints!)}`)}</span>
              </button>
            ) : mmsPillState !== 'muted' ? (
              <button
                type="button"
                className={`np-cap-chip np-cap-chip--${mmsPillState}`}
                aria-expanded={expanded}
                onClick={() => setExpanded(v => !v)}
              >
                {mmsPillState === 'ok' && <span className="np-state-dot" aria-hidden="true" />}
                <span>
                  {mmsPillState === 'ok' ? L('彩信 MMS', 'MMS') : L('彩信暂停', 'MMS paused')}
                </span>
              </button>
            ) : null}

            {voicePillState === 'buyable' ? (
              <button
                type="button"
                className="np-cap-chip np-cap-chip--buy"
                disabled={disabled}
                onClick={() => setReview('addon-voice')}
              >
                <span>{L(`SIP 语音 · +${usd(claim.voiceAddonQuotePoints!)}`, `SIP Voice · +${usd(claim.voiceAddonQuotePoints!)}`)}</span>
              </button>
            ) : voicePillState !== 'muted' ? (
              <button
                type="button"
                className={`np-cap-chip np-cap-chip--${voicePillState}`}
                aria-expanded={expanded}
                onClick={() => setExpanded(v => !v)}
              >
                {voicePillState === 'ok' && <span className="np-state-dot" aria-hidden="true" />}
                <span>
                  {voicePillState === 'ok' ? L('SIP 语音', 'SIP Voice') : L('语音暂停', 'Voice paused')}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Hold notice shown on main surface ONLY when expiring soon / expired */}
      {showHoldAlert && holdDays !== null && (
        <p className="np-host-note">{holdTerms(holdDays, L)}</p>
      )}

      {/* Release retry action */}
      {claim.status === 'RELEASE_REQUESTED' && (
        <div className="np-host-actions">
          <button type="button" disabled={disabled} onClick={() => act({ type: 'release' })}>{L('重试释放', 'Retry release')}</button>
        </div>
      )}

      {/* Clean single-row footer: Secondary Renew + Progressive Disclosure Trigger */}
      <div className="np-line-footer">
        <div className="np-line-footer-left">
          {claim.status === 'DELIVERED' && renew && !claim.maxPrepaidReached && (
            <button
              type="button"
              className="np-host-secondary np-host-btn-sm"
              aria-expanded={review === 'renew'}
              disabled={disabled}
              onClick={() => setReview(current => current === 'renew' ? null : 'renew')}
            >
              {L(`续费 30 天 · ${usd(renewTotal)}`, `Renew 30d · ${usd(renewTotal)}`)}
            </button>
          )}
          {claim.status === 'DELIVERED' && renew && claim.maxPrepaidReached && (
            <span className="np-host-note">{L('已达 90 天最长预付上限', '90-day max prepaid reached')}</span>
          )}
          {claim.status === 'DELIVERED' && !renew && !billingLocked && (
            <span className="np-host-note">{L('暂不支持在线续费', 'Online renewal unavailable')}</span>
          )}
        </div>

        <button
          type="button"
          className="np-details-toggle"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded(v => !v)}
        >
          <span>{expanded ? L('收起详情', 'Hide details') : L('线路详情与管理', 'Details & manage')}</span>
          <ChevronDown size={15} className="np-details-chevron" data-open={expanded ? 'true' : 'false'} aria-hidden="true" />
        </button>
      </div>

      {/* Contextual confirmation drawers (Renew / Buy Addon / Release) — preserves all confirmation gates */}
      {claim.status === 'DELIVERED' && review === 'addon-mms' && claim.mmsAddonQuotePoints !== null && (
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
      )}

      {claim.status === 'DELIVERED' && review === 'addon-voice' && claim.voiceAddonQuotePoints !== null && (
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
      )}

      {claim.status === 'DELIVERED' && review === 'renew' && renew && (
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
          <p className="np-host-note">
            {L(
              `确认从 ${user.email} 的 NoonPing 钱包扣除 ${usd(renewTotal)}，续订 30 天云托管（USIMBox 原生套餐另计）。`,
              `Charge ${usd(renewTotal)} to ${user.email} for 30 days of cloud hosting (native USIMBox plan billed separately).`,
            )}{' '}
            {holdDays !== null ? holdTerms(holdDays, L) : ''}
          </p>
          <div className="np-host-actions">
            <button type="button" disabled={disabled || claim.maxPrepaidReached} onClick={() => {
              setReview(null);
              act({ type: 'renew', pricePoints: renewTotal, includeMms: effectiveRenewMms, includeVoice: effectiveRenewVoice });
            }}>{L(`确认付费续订 · ${usd(renewTotal)}`, `Pay and renew · ${usd(renewTotal)}`)}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      )}

      {claim.status === 'DELIVERED' && review === 'release' && !claim.disputeFrozen && (
        <div className="np-host-renew-box np-host-renew-box--danger">
          <p>{L('退托管会立即停止所有云端短信、彩信与语音服务并吊销 SIP 凭证。请先保存所需消息，释放后需原购买账号在 USIMBox 换发才能再次使用。', 'Release stops all cloud SMS, MMS, and voice services and revokes SIP credentials. Save needed messages first; the original buyer must request a replacement in USIMBox before reusing the line.')}</p>
          <div className="np-host-actions">
            <button type="button" className="np-host-danger-btn" disabled={disabled} onClick={() => { setReview(null); act({ type: 'release' }); }}>{L('确认退托管', 'Confirm release')}</button>
            <button type="button" className="np-host-secondary" disabled={disabled} onClick={() => setReview(null)}>{L('取消', 'Cancel')}</button>
          </div>
        </div>
      )}

      {/* Progressive Disclosure Drawer: Order ID, ICCID, exact timestamps, addon rules, Sync & Release */}
      <div
        id={detailsId}
        className="np-details-collapse"
        data-open={expanded ? 'true' : 'false'}
        aria-hidden={!expanded}
        inert={!expanded ? true : undefined}
      >
        <div className="np-details-body">
          <dl className="np-details-kv">
            <Order line={claim} L={L} />
            <dt>{L('申请时间', 'Requested')}</dt><dd className="np-host-mono">{timestamp(claim.createdAt)}</dd>
            {paidUntil && <><dt>{L('托管精确截止', 'Hosting exact end')}</dt><dd className="np-host-mono">{timestamp(paidUntil)}</dd></>}
            {claim.nativePlanExpiresAt && <><dt>{L('原生精确截止', 'Native exact end')}</dt><dd className="np-host-mono">{timestamp(claim.nativePlanExpiresAt)}</dd></>}
          </dl>

          {claim.status === 'DELIVERED' && (
            <div className="np-details-addons">
              <div className="np-details-section-label">{L('基础与附加能力', 'Base & Add-on Services')}</div>
              <div className="np-line-addon-row">
                <div className="np-line-addon-main">
                  <div className="np-line-addon-title">
                    <strong>{L('双向短信基础托管', 'Base Two-Way SMS')}</strong>
                    {pricePoints !== null && <span className="np-host-note np-host-mono">{usd(pricePoints)}/{L('30天', '30d')}</span>}
                  </div>
                </div>
                <div className="np-line-addon-ctrl">
                  <span className={`np-state-chip np-state-chip--${isDeliveredActive ? 'ok' : 'warn'}`}>
                    <span className="np-state-dot" aria-hidden="true" />
                    <span>{isDeliveredActive ? L('运行中', 'Active') : L('已暂停', 'Paused')}</span>
                  </span>
                </div>
              </div>
              <AddonRow
                addon="MMS"
                title={L('彩信 MMS', 'MMS')}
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
                title={L('SIP 语音', 'SIP Voice')}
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
          )}

          {claim.status === 'DELIVERED' && (
            <div className="np-details-manage">
              {holdDays !== null && <p className="np-host-note">{holdTerms(holdDays, L)}</p>}
              <div className="np-host-actions">
                <button type="button" className="np-host-secondary np-host-btn-sm" disabled={disabled} onClick={() => act({ type: 'refresh' })}>
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{L('同步 USIMBox 状态', 'Sync from USIMBox')}</span>
                </button>
                <button
                  type="button"
                  className="np-host-danger-ghost np-host-btn-sm"
                  disabled={disabled || claim.disputeFrozen}
                  onClick={() => setReview('release')}
                >
                  {L('退托管', 'Release hosting')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function HostingPanel(props: Props) {
  const { user, link, finish, api, L, onChange, hideAccountHeader = false, active = true } = props;
  const client = useQueryClient();
  const key = ['usimbox-claims', user.id];
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const prevActiveRef = useRef(active);
  const claims = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.usimboxClaims(signal),
    retry: false,
    staleTime: 10_000,
    gcTime: 5 * 60 * 1000,
    refetchInterval: query => (active && query.state.data?.some(pending) ? 3000 : false),
  });

  useEffect(() => {
    const becameActive = active && !prevActiveRef.current;
    prevActiveRef.current = active;
    if (!becameActive) return;
    const state = client.getQueryState(['usimbox-claims', user.id]);
    const isStale = !state || state.isInvalidated || Date.now() - state.dataUpdatedAt > 10_000;
    const hasPending = Array.isArray(state?.data) && (state.data as ClaimView[]).some(pending);
    if (isStale || hasPending) {
      void client.refetchQueries({ queryKey: ['usimbox-claims', user.id], exact: true });
    }
  }, [active, client, user.id]);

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
        setNotice(L('续费已确认，已更新托管截止日期与附加包。', 'Renewal confirmed. Updated hosting expiry and add-ons.'));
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
      const writingSync = (claims.data ?? []).filter(c => c.status === 'WRITING').slice(0, 3);
      const deliveredSync = (claims.data ?? []).filter(c =>
        c.status === 'DELIVERED'
        && (c.nativeMmsStatus === 'UNKNOWN' || c.nativeVoiceStatus === 'UNKNOWN'
          || c.mmsBlockReason === 'SNAPSHOT_STALE' || c.voiceBlockReason === 'SNAPSHOT_STALE'),
      ).slice(0, 5);
      for (const c of [...writingSync, ...deliveredSync]) {
        try { await api.usimboxClaimRefresh(c.id); } catch { /* Best-effort per claim; still refetch list below. */ }
      }
      await claims.refetch();
    } finally {
      setBusy(null);
    }
  }

  const refreshing = busy === 'refresh-all' || claims.isFetching;

  return <div className="np-host">
    {!hideAccountHeader && (
      <p className="np-host-note">{L('当前账号', 'Signed in as')} <strong style={{ color: 'var(--host-ink)' }}>{user.email}</strong></p>
    )}
    {link && <ClaimForm key={link.expiresAt} {...props} link={link} done={done} />}
    <div className="np-host-actions">
      <h2>
        {L('我的托管', 'My hosted lines')}
        {claims.data && claims.data.length > 0 && <span className="np-count-pill np-host-mono">{claims.data.length}</span>}
      </h2>
      <button type="button" className="np-host-secondary np-host-btn-sm" disabled={!!busy || claims.isFetching} onClick={() => void refreshAll()}>
        <RefreshCw size={13} className={refreshing ? 'np-icon-spin' : undefined} aria-hidden="true" />
        <span>{refreshing ? L('刷新中…', 'Refreshing…') : L('刷新状态', 'Refresh')}</span>
      </button>
    </div>
    {claims.isError && <p role="alert">{message(claims.error, L)}</p>}
    {notice && <p className="np-host-notice" role="status">{notice}</p>}
    {claims.isPending && !claims.data && (
      <div className="np-line-skeleton" aria-busy="true" role="status" aria-label={L('正在读取托管记录…', 'Loading hosted lines…')}>
        <div className="np-skel-bar np-skel-bar--lg" />
        <div className="np-skel-bar np-skel-bar--md" />
        <div className="np-skel-bar np-skel-bar--sm" />
      </div>
    )}
    {claims.data?.length === 0 && (
      <div className="np-line-empty">
        <p>{link ? L('暂无托管记录。', 'No hosted lines yet.') : L('暂无托管线路。在 USIMBox 订单页点击「托管到 NoonPing」即可一键接入。', 'No hosted lines yet. Click "Host on NoonPing" from your USIMBox order page to get started.')}</p>
      </div>
    )}
    {claims.data?.map(c => <div key={c.id}>
      {busy === c.id && <p className="np-host-notice" role="status">{L('正在处理…', 'Processing…')}</p>}
      <HostedLine {...props} active={active} key={`${c.status}-${c.pricePoints}-${c.paidUntil}-${c.mmsPurchased}-${c.voicePurchased}-${c.mmsRenewEnabled}-${c.voiceRenewEnabled}-${c.revocationStatus}-${c.disputeFrozen}`} claim={c} disabled={!!busy} act={action => void act(c, action)} />
    </div>)}
  </div>;
}
