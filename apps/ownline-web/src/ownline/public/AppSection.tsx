import { Bell, Globe, Mail, Webhook } from 'lucide-react';
import { L } from '../i18n';

/** Homepage Cloud Workspace band: web inbox, email/webhook forwarding, and multi-device access. */
export function AppSection({ no }: { no: string }) {
  const features = [
    { icon: Globe, title: L('浏览器即开即用，跨端同步', 'Instant web console on any device'), text: L('支持桌面端与手机浏览器直接访问云端收件箱，无需额外安装非商店安装包。', 'Access your cloud message inbox directly in desktop or mobile browsers with no manual app installs.') },
    { icon: Mail, title: L('邮件与 Webhook 自动转发', 'Email & webhook forwarding'), text: L('将重要业务通知自动转发至团队邮箱、Slack 或内部业务系统，实现多人协作。', 'Route incoming business notifications to verified team emails or internal webhooks for seamless collaboration.') },
    { icon: Webhook, title: L('只读 API 与团队工作台', 'Read-only API & workspace tools'), text: L('提供清晰的订单账单、到期提醒与只读 API 集成，适配跨境电商与 SaaS 团队流程。', 'Includes clear billing history, renewal reminders, and read-only API access for cross-border teams.') },
    { icon: Bell, title: L('浏览器实时通知提醒', 'Real-time browser alerts'), text: L('开启浏览器通知后，新业务消息到达即时提醒，移动官方商店客户端正在上架筹备中。', 'Enable browser alerts for instant updates; official mobile store apps are currently in preparation.') },
  ];
  return <section className="ol-sec ol-appdl" id="app">
    <div className="ol-sec-head">
      <span className="ol-sec-no" aria-hidden="true">{no}</span>
      <div className="ol-sec-title"><h2>{L('跨端云端消息收件箱，团队协作更高效。', 'A cloud message inbox built for cross-border teams.')}</h2></div>
    </div>
    <div className="ol-sec-body ol-app-body">
      <ul className="ol-app-features">{features.map(item => <li key={item.title}><item.icon size={22} aria-hidden="true" /><div><b>{item.title}</b><p>{item.text}</p></div></li>)}</ul>
      <div className="ol-app-get">
        <div className="ol-app-dl">
          <a className="ol-btn ol-btn-primary ol-btn-lg" href="/buy">{L('浏览套餐并开始使用 →', 'Browse plans & get started →')}</a>
          <p className="ol-app-meta">{L('支持 Chrome / Safari / Edge 桌面与移动浏览器 · 客服邮箱 support@getownline.com', 'Works on Chrome, Safari & Edge (desktop & mobile) · Support: support@getownline.com')}</p>
        </div>
      </div>
    </div>
  </section>;
}
