import { useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { Check, Copy, ExternalLink, MessageCircle, Send } from 'lucide-react';
import type { User } from '@linepool/contracts';
import { useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { SUPPORT } from '../SupportLink';
import { useTelegramLinks } from '../TelegramEntry';
import { track } from '../analytics';
import { useCopy } from './parts';
import { L } from '../i18n';

/** QR as plain module rects, same approach as the homepage app band. */
function Qr({ text, label }: { text: string; label: string }) {
  const cells = useMemo(() => {
    const code = qrcode(0, 'M'); code.addData(text); code.make();
    const count = code.getModuleCount();
    const dark: [number, number][] = [];
    for (let row = 0; row < count; row += 1) for (let col = 0; col < count; col += 1) if (code.isDark(row, col)) dark.push([col, row]);
    return { count, dark };
  }, [text]);
  return <svg className="ob-support-qr" viewBox={`-2 -2 ${cells.count + 4} ${cells.count + 4}`} role="img" aria-label={label}>
    {cells.dark.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill="#111" />)}
  </svg>;
}

/** /app/support: after-sales groups (Telegram, WeCom) and the one-to-one Telegram bot. Official site only. */
export function SupportPage({ user }: { user: User }) {
  useTitle(L('联系客服', 'Support'));
  const { done, copy } = useCopy();
  const tg = useTelegramLinks();
  const uid = user.publicNo ? `U${user.publicNo}` : null;
  return <>
    <PageHead eyebrow={L('帮助', 'Help')} title={L('联系客服', 'Contact support')}
      lead={L(`官方客服邮箱：${SUPPORT.email}（${SUPPORT.hoursZh}）。账单核对、退款申请、人工/银行转账续费或消息接收排查请直接发邮件或进群联系。`, `Official email: ${SUPPORT.email} (${SUPPORT.hoursEn}). Reach us for billing, refunds, manual/bank transfer renewals, or troubleshooting.`)} />
    <Panel title={L('官方邮件客服与人工/银行转账续费', 'Official email support & manual/bank transfer renewal')}>
      <ul className="ob-support-tips">
        <li><MessageCircle size={14} aria-hidden="true" />{L('客服邮箱：', 'Support email: ')}<a href={`mailto:${SUPPORT.email}`}>{SUPPORT.email}</a></li>
        <li><MessageCircle size={14} aria-hidden="true" />{L(`工作时间：${SUPPORT.hoursZh}`, `Working hours: ${SUPPORT.hoursEn}`)}</li>
        <li><MessageCircle size={14} aria-hidden="true" />{L('老客户 / 企业人工或银行转账续费、退款申请（审核通过后 3–7 个工作日原路退回）请直接发送订单号与注册邮箱至此邮箱。', 'For returning/business bank transfer renewals or refund requests (3–7 business days back to original method once approved), email your order number and account email.')}</li>
      </ul>
    </Panel>
    <div className="oc-grid">
      <Panel span={6} title={L('Telegram 售后群', 'Telegram support group')} desc={L('手机扫码，或在电脑上直接点按钮加入', 'Scan with your phone, or tap the button to join')}>
        <div className="ob-support-card">
          <Qr text={SUPPORT.telegramGroup} label={L('Telegram 售后群二维码', 'Telegram support group QR code')} />
          <div className="ob-support-actions">
            {tg.botUrl && <a className="ol-btn ol-btn-primary ol-btn-md" href={tg.botUrl} target="_blank" rel="noopener noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'support' })}><Send size={15} aria-hidden="true" />{L('官方自助 Bot：查号段 / 联系人工', 'Official bot: stock & support')}</a>}
            {tg.supportUrl && <a className="ol-btn ol-btn-ghost ol-btn-sm" href={tg.supportUrl} target="_blank" rel="noopener noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'support' })}><ExternalLink size={14} aria-hidden="true" />{L('Telegram 在线客服', 'Telegram support')}</a>}
            {tg.channelUrl && <a className="ol-btn ol-btn-ghost ol-btn-sm" href={tg.channelUrl} target="_blank" rel="noopener noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'support' })}><ExternalLink size={14} aria-hidden="true" />{L('Telegram 官方频道', 'Telegram channel')}</a>}
            <a className="ol-btn ol-btn-ghost ol-btn-sm" href={SUPPORT.telegramGroup} target="_blank" rel="noopener noreferrer"><Send size={15} aria-hidden="true" />{L('打开 Telegram 加群', 'Join on Telegram')}</a>
            <a className="ol-btn ol-btn-ghost ol-btn-sm" href={tg.supportUrl || SUPPORT.telegramBot} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden="true" />{L('一对一找客服', 'Message support directly')}</a>
          </div>
        </div>
      </Panel>
      <Panel span={6} title={L('企业微信售后群', 'WeCom support group')} desc={L('用微信或企业微信扫码加入', 'Scan with WeChat or WeCom to join')}>
        <div className="ob-support-card">
          <Qr text={SUPPORT.wecomGroup} label={L('企业微信售后群二维码', 'WeCom support group QR code')} />
          <div className="ob-support-actions">
            <p className="ob-small">{L('在手机上看这页？截图后用微信「扫一扫」从相册识别，或复制链接发到微信里点开。', 'On your phone? Screenshot this and scan it from your photos in WeChat, or copy the link and open it inside WeChat.')}</p>
            <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" onClick={() => copy(SUPPORT.wecomGroup)}>
              {done === SUPPORT.wecomGroup ? <><Check size={14} aria-hidden="true" />{L('已复制', 'Copied')}</> : <><Copy size={14} aria-hidden="true" />{L('复制加群链接', 'Copy group link')}</>}</button>
          </div>
        </div>
      </Panel>
    </div>
    <Panel title={L('提问时带上这些，处理更快', 'Include these for a faster answer')}>
      <ul className="ob-support-tips">
        <li><MessageCircle size={14} aria-hidden="true" />{L('账号编号', 'Account ID')} {uid ? <button type="button" className="ob-support-uid" onClick={() => copy(uid)}>{uid}{done === uid ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}</button> : null}</li>
        <li><MessageCircle size={14} aria-hidden="true" />{L('号码尾号或订单号（在「订单」页可复制）', 'The number\'s last digits or the order number (copy it from Orders)')}</li>
        <li><MessageCircle size={14} aria-hidden="true" />{L('哪个平台收不到码、大概什么时间发的', 'Which platform didn\'t deliver and roughly when it was sent')}</li>
      </ul>
    </Panel>
    <Panel title={L('跨产品升级与人工冷迁移说明（OwnLine → NoonPing）', 'Cross-Product Upgrade & Manual Cold-Migration (OwnLine → NoonPing)')}>
      <ul className="ob-support-tips">
        <li><MessageCircle size={14} aria-hidden="true" />{L('常规升级：OwnLine 与 NoonPing 为独立官方站，不做跨库余额或短信迁移；建议前往 NoonPing 官方站选新号，并按活动规则单次核销目标站服务抵扣券。', 'Standard upgrade: OwnLine and NoonPing run independently with no cross-DB balance or SMS transfer. Pick a new line on NoonPing and redeem any eligible target-site service voucher.')}</li>
        <li><MessageCircle size={14} aria-hidden="true" />{L('特殊保号冷迁移工单：如确需核查原号码冷迁移至双向服务的可行性，请发邮件至官方客服邮箱并注明【冷迁移咨询】、账号编号、目标号码尾号与业务用途，客服将逐单核实上游条件并反馈。', 'Manual cold-migration inquiry: For special keep-number needs, email support with subject [Cold Migration], your Account ID, last 4 digits of the number, and intended use for manual upstream eligibility review.')}</li>
      </ul>
    </Panel>
  </>;
}
