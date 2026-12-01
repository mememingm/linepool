import { useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { Check, Copy, ExternalLink, MessageCircle, Send } from 'lucide-react';
import type { User } from '@linepool/contracts';
import { useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { SUPPORT } from '../SupportLink';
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
  const uid = user.publicNo ? `U${user.publicNo}` : null;
  return <>
    <PageHead eyebrow={L('帮助', 'Help')} title={L('联系客服', 'Contact support')}
      lead={L('收不到码、续费、退款等售后问题，进群找我们最快；功能建议可以写在「意见反馈」。', 'For missing codes, renewals or refunds, our support groups are the fastest way to reach us. Ideas go to Feedback.')} />
    <div className="oc-grid">
      <Panel span={6} title={L('Telegram 售后群', 'Telegram support group')} desc={L('手机扫码，或在电脑上直接点按钮加入', 'Scan with your phone, or tap the button to join')}>
        <div className="ob-support-card">
          <Qr text={SUPPORT.telegramGroup} label={L('Telegram 售后群二维码', 'Telegram support group QR code')} />
          <div className="ob-support-actions">
            <a className="ol-btn ol-btn-primary ol-btn-md" href={SUPPORT.telegramGroup} target="_blank" rel="noreferrer"><Send size={15} aria-hidden="true" />{L('打开 Telegram 加群', 'Join on Telegram')}</a>
            <a className="ol-btn ol-btn-ghost ol-btn-sm" href={SUPPORT.telegramBot} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{L('一对一找客服 @ownlinekefubot', 'Message @ownlinekefubot directly')}</a>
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
  </>;
}
