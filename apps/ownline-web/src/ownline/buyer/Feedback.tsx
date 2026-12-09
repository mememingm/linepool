import { useState } from 'react';
import { ArrowRight, Check, Gift, Headset, Send } from 'lucide-react';
import { api, errorText, OwnlineApiError } from '../api';
import { Button, Field, Notice, useTitle } from '../ui';
import { PageHead, Panel } from '../console/kit';
import { L, LANG } from '../i18n';

const MAX = 2000;

/** /app/feedback: the web side of the app's 我的 → 意见反馈 (POST /ownline/feedback, source WEB); admins read it at /admin/feedback. */
export function FeedbackPage() {
  useTitle(L('意见反馈', 'Feedback'));
  const [body, setBody] = useState('');
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const text = body.trim();

  const submit = async () => {
    if (!text || busy) return;
    setBusy(true); setError(null);
    try {
      await api.sendFeedback({ body: text, contact: contact.trim() || undefined, source: 'WEB', lang: LANG });
      setSent(true); setBody(''); setContact('');
    } catch (err) {
      setError(err instanceof OwnlineApiError && err.code === 'FEEDBACK_TOO_MANY'
        ? L('今天提交的反馈已经很多了，明天再来，或者进售后群直接找我们。', 'You\'ve sent a lot of feedback today. Try again tomorrow, or reach us in the support group.')
        : errorText(err));
    } finally { setBusy(false); }
  };

  return <>
    <PageHead eyebrow={L('帮助', 'Help')} title={L('意见反馈', 'Feedback')}
      lead={L('用着哪里不顺手、想要什么功能，都可以写给我们。每一条都会有人看，采纳后发放 $1–$5 赠送金奖励。', 'Something awkward, or a feature you want? Tell us. A person reads every message, and adopted feedback earns a $1–$5 gift balance reward.')} />
    <div className="oc-grid">
      <Panel span={8} title={sent ? L('收到了，谢谢', 'Got it, thank you') : L('写下你的反馈', 'Write your feedback')}
        desc={sent ? undefined : L('请尽量写明所在页面和遇到的问题，方便我们快速排查。', 'Include the page and what happened so we can look into it faster.')}>
        {sent ? <div className="ob-feedback-sent">
          <span><Check size={16} aria-hidden="true" /> {L('我们会尽快处理。采纳后的赠送金会直接发放到当前账号余额；需要进一步沟通时会通过你留下的联系方式联系你。', 'We\'ll look at it soon. Any reward is credited straight to this account; we\'ll use your contact if we need to follow up.')}</span>
          <div className="ol-row"><Button size="sm" variant="ghost" onClick={() => setSent(false)}>{L('再写一条', 'Send another')}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/app/support">{L('去售后群', 'Support groups')}</a></div>
        </div> : <form className="ob-feedback" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <Field label={L('反馈内容', 'Your feedback')} hint={`${body.length} / ${MAX}`}>
            <textarea className="ol-textarea" rows={7} maxLength={MAX} value={body} onChange={event => setBody(event.target.value)}
              placeholder={L('例如：哪个页面、做了什么、遇到了什么问题，或者你希望增加的功能', 'e.g. which page, what you did and what happened, or a feature you\'d like')} />
          </Field>
          <Field label={L('联系方式（选填）', 'Contact (optional)')} hint={L('Telegram、微信或邮箱；仅方便回复你，不填也不影响领奖', 'Telegram, WeChat or email — only so we can reply; optional for rewards')}>
            <input className="ol-input" maxLength={120} value={contact} onChange={event => setContact(event.target.value)} placeholder={L('例如 @yourname', 'e.g. @yourname')} />
          </Field>
          {error && <Notice tone="bad">{error}</Notice>}
          <div className="ob-feedback-foot">
            <small className="ob-small">{!text ? L('填写反馈内容后即可提交 · 每天最多 10 条。', 'Enter your feedback above to submit · up to 10 messages a day.') : L('每天最多提交 10 条。', 'Up to 10 messages a day.')}</small>
            <Button type="submit" disabled={!text || busy}><Send size={15} aria-hidden="true" />{busy ? L('正在提交…', 'Sending…') : L('提交反馈', 'Send feedback')}</Button>
          </div>
        </form>}
      </Panel>
      <div className="ob-col" style={{ gridColumn: 'span 4' }}>
        <Panel title={L('赠送金奖励说明', 'Feedback rewards')}>
          <ul className="ob-feedback-guide">
            <li><Gift size={15} aria-hidden="true" /><span>{L('有效 Bug 报告、体验改进或实用功能建议，采纳后发放 $1–$5 赠送金。', 'Actionable bug reports, UX fixes or feature ideas earn $1–$5 in gift balance when adopted.')}</span></li>
            <li><Check size={15} aria-hidden="true" /><span>{L('奖励会直接发放到当前登录账号余额（消费时优先抵扣），不留联系方式也能正常到账。', 'Rewards are credited directly to your signed-in account balance (spent first), even without a contact.')}</span></li>
            <li><Check size={15} aria-hidden="true" /><span>{L('尽量写清所在页面、操作步骤和预期效果，方便我们快速复现和采纳。', 'Include the page, what you did and what you expected so we can reproduce and adopt it faster.')}</span></li>
          </ul>
        </Panel>
        <Panel title={L('急事走售后群', 'Need urgent help?')}>
          <div className="ob-feedback-help">
            <p>{L('收不到验证码、扣费异常、续费或退款问题，直接进客服页的售后群或联系客服机器人处理更快。', 'For missing codes, billing issues, renewals or refunds, reach our support groups or bot on the Support page for faster help.')}</p>
            <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/app/support">
              <Headset size={14} aria-hidden="true" />
              {L('前往客服页', 'Go to Support')}
              <ArrowRight size={14} aria-hidden="true" />
            </a>
          </div>
        </Panel>
      </div>
    </div>
  </>;
}
