import { api } from '../api';
import { Card, LinkButton, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';

export default function Home() {
  useTitle('');
  const summary = useLoad(signal => api.summary(signal));
  const s = summary.data;
  const available = s?.countries.reduce((sum, country) => sum + country.available, 0) ?? 0;
  return <PublicLayout active="home">
    <main className="ol-main">
      <section className="ol-hero">
        <div>
          <h1>一个号码，<br /><em>只属于你</em>。</h1>
          <p className="ol-lead">挑一个美国专属号码，租期内这个号码收到的所有短信都只发给你。不分用途，不和别人共用，只收不发。</p>
          <div className="ol-row">
            <LinkButton href="/buy" size="lg">开始选号</LinkButton>
            <span className="ol-muted">{summary.loading && !s ? '正在读取在售号码…' : s && available > 0 ? `现有 ${available} 个号码可选${s.minPoints ? ` · ${s.minPoints} 积分起` : ''}` : '暂未开售'}</span>
          </div>
          <div className="ol-points">
            <div><strong>整号独占</strong><span className="ol-muted">租期内号码只属于你一个人</span></div>
            <div><strong>自己挑号</strong><span className="ol-muted">先选区号，再从列表里挑具体号码</span></div>
            <div><strong>可以续费</strong><span className="ol-muted">到期后还有保留期，同一个号码继续用</span></div>
          </div>
        </div>
        <div className="ol-phone-card" aria-hidden="true">
          <p className="ol-muted">示例 · 号码收到的短信</p>
          <p className="ol-number" style={{ marginTop: 8 }}>+1 (213) 555-01••</p>
          <div className="ol-sms">Your verification code is <b>••••••</b></div>
          <div className="ol-sms">银行卡尾号 •••• 的登录验证码 <b>••••••</b></div>
          <div className="ol-sms">Use code <b>••••••</b> to sign in</div>
        </div>
      </section>
      <section className="ol-grid ol-grid-2" id="plans" style={{ marginTop: 16 }}>
        <Card title="套餐">
          {s?.plans.length ? <table className="ol-table"><thead><tr><th>时长</th><th>积分</th></tr></thead><tbody>
            {s.plans.map(plan => <tr key={plan.days}><td>{plan.days} 天</td><td className="ol-mono">{plan.points}</td></tr>)}
          </tbody></table> : <p className="ol-muted">{summary.loading ? '正在读取…' : '暂未开售'}</p>}
          <p className="ol-muted" style={{ marginTop: 12 }}>号码卡上自带短信额度，用完后可以加购短信包。目前仅支持美国号码。</p>
        </Card>
        <Card title="怎么买">
          <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 6 }}>
            <li>选区号，再挑一个具体号码（不登录也能看）</li>
            <li>选 7 天或 30 天，点"去支付"时登录或注册</li>
            <li>确认后号码会为你锁定 10 分钟，用积分完成支付</li>
            <li>到"我的号码"里查看收到的短信</li>
          </ol>
        </Card>
      </section>
      <section id="faq" style={{ marginTop: 16 }}>
        <Card title="常见问题">
          <dl className="ol-kv">
            <dt>能发短信吗？</dt><dd>不能。专属号只接收短信。</dd>
            <dt>能看到以前的短信吗？</dt><dd>只能看到你租用期间收到的短信，之前和之后的都看不到。</dd>
            <dt>到期了怎么办？</dt><dd>到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。</dd>
            <dt>积分怎么来？</dt><dd>内测期间积分由官方发放。</dd>
          </dl>
        </Card>
      </section>
    </main>
  </PublicLayout>;
}
