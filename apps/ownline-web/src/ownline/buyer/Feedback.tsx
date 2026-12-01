import { useState } from 'react';
import { Check, Send } from 'lucide-react';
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
      lead={L('用着哪里不顺手、想要什么功能，都可以写给我们。每一条都会有人看。', 'Something awkward, or a feature you want? Tell us. A person reads every message.')} />
    <Panel title={sent ? L('收到了，谢谢', 'Got it, thank you') : L('写下你的反馈', 'Write your feedback')}
      desc={sent ? undefined : L('急事（收不到码、扣费问题）请直接进「客服」页的售后群，回复更快。', 'For urgent issues (missing codes, charges), use the support groups on the Support page for a faster reply.')}>
      {sent ? <div className="ob-feedback-sent">
        <span><Check size={16} aria-hidden="true" /> {L('我们会尽快处理。需要回复时会用你留下的联系方式联系你。', 'We\'ll look at it soon, and use your contact if we need to reply.')}</span>
        <div className="ol-row"><Button size="sm" variant="ghost" onClick={() => setSent(false)}>{L('再写一条', 'Send another')}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/app/support">{L('去售后群', 'Support groups')}</a></div>
      </div> : <form className="ob-feedback" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Field label={L('反馈内容', 'Your feedback')} hint={`${body.length} / ${MAX}`}>
          <textarea className="ol-textarea" rows={6} maxLength={MAX} value={body} onChange={event => setBody(event.target.value)}
            placeholder={L('例如：哪个页面、做了什么、遇到了什么问题，或者你希望增加的功能', 'e.g. which page, what you did and what happened, or a feature you\'d like')} />
        </Field>
        <Field label={L('联系方式（选填）', 'Contact (optional)')} hint={L('Telegram、微信或邮箱，方便我们回复你', 'Telegram, WeChat or email, so we can reply')}>
          <input className="ol-input" maxLength={120} value={contact} onChange={event => setContact(event.target.value)} placeholder={L('例如 @yourname', 'e.g. @yourname')} />
        </Field>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="ob-feedback-foot">
          <small className="ob-small">{L('每天最多提交 10 条。', 'Up to 10 messages a day.')}</small>
          <Button type="submit" disabled={!text || busy}><Send size={15} aria-hidden="true" />{busy ? L('正在提交…', 'Sending…') : L('提交反馈', 'Send feedback')}</Button>
        </div>
      </form>}
    </Panel>
  </>;
}
