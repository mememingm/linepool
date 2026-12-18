import { ArrowUpRight, Cpu, MessageSquareMore, ShieldCheck } from 'lucide-react';
import { Panel } from '../console/kit';
import { L } from '../i18n';
import { useSiteBrand } from '../site';
import { track } from '../analytics';

const NOONPING_UPGRADE_URL = 'https://noonping.com/?utm_source=ownline&utm_medium=console&utm_campaign=upgrade_2way';
const USIMBOX_NATIVE_URL = 'https://usimbox.com/?utm_source=ownline&utm_medium=console&utm_campaign=native_esim';

/**
 * Phase 3 Official-Store Scenario Guidance (OwnLine -> NoonPing / USIMBox).
 *
 * Hard isolation boundaries (§1, §7.2):
 * - Rendered ONLY on the OwnLine official store (`!isShop`), never on white-label agent shops.
 * - Pure scenario guidance links with independent accounts, domains, billing, and data boundaries.
 * - NEVER transfers OwnLine balances, phone numbers, or SMS history across sites; special keep-number
 *   needs go through the manual cold-migration support workflow (`/app/support?topic=cold-migration`).
 */
export function EcosystemGuide({ position, compact = false }: { position: 'buyer_home' | 'buyer_numbers'; compact?: boolean }) {
  const { isShop } = useSiteBrand();
  if (isShop) return null;

  if (compact) {
    return (
      <Panel
        title={L('需要发短信、通话或原生 eSIM？', 'Need 2-way SMS, voice, or native eSIM?')}
        desc={L('OwnLine 专注只收不发；升级场景请使用独立官方站', 'OwnLine is receive-only; use our dedicated official sites for 2-way or native SIM')}
      >
        <div style={{ display: 'grid', gap: 10 }}>
          <a
            className="ol-btn ol-btn-ghost ol-btn-sm"
            style={{ justifyContent: 'space-between' }}
            href={NOONPING_UPGRADE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => track('cta_click', { button: 'ecosystem_noonping', position })}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <MessageSquareMore size={14} aria-hidden="true" />
              {L('NoonPing · 双向短信 / 彩信 / SIP 通话 / 团队协作', 'NoonPing · 2-Way SMS / MMS / SIP Voice / Team')}
            </span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <a
            className="ol-btn ol-btn-ghost ol-btn-sm"
            style={{ justifyContent: 'space-between' }}
            href={USIMBOX_NATIVE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => track('cta_click', { button: 'ecosystem_usimbox', position })}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Cpu size={14} aria-hidden="true" />
              {L('USIMBox · 美国原生 SIM / eSIM（支持一键云托管）', 'USIMBox · Native US SIM / eSIM (Cloud Hosting Ready)')}
            </span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
          <p className="ob-small" style={{ margin: 0 }}>
            {L(
              '三站账号、钱包与数据完全独立，不跨站转移余额或短信记录。常规升级可在目标站使用活动抵扣券选新号；特殊保号需求请',
              'Accounts, billing, and data stay strictly isolated per site (no cross-site balance or SMS transfer). For special keep-number requests, ',
            )}
            <a href="/app/support?topic=cold-migration">{L('提交人工冷迁移咨询', 'contact support for cold-migration review')}</a>
            {L('。', '.')}
          </p>
        </div>
      </Panel>
    );
  }

  return (
    <div className="oc-grid" style={{ marginTop: 18 }}>
      <Panel
        span={12}
        title={L('业务升级指引（独立官方站）', 'Upgrade Scenarios (Independent Official Sites)')}
        desc={L('OwnLine 专注美国实体号只收不发；需要双向通信或原生美卡时，可按场景前往对应官方站', 'OwnLine is dedicated to receive-only numbers; visit our dedicated official sites for 2-way messaging or native US SIMs')}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
          <div style={{ border: '1px solid var(--oc-line, #e5e7eb)', borderRadius: 12, padding: 14, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <MessageSquareMore size={17} aria-hidden="true" />
              <b>{L('NoonPing · 双向通信与团队工作台', 'NoonPing · 2-Way Messaging & Teams')}</b>
            </div>
            <p className="ob-small" style={{ margin: 0 }}>
              {L(
                '适合需要美国号码主动回复客户、发彩信（MMS）、接打 SIP 语音电话或多人团队号池管理的业务。目标站独立注册结算，支持单次活动服务抵扣券（不转余额、不可提现）。',
                'For 2-way US SMS, MMS, SIP voice calls, and team number pools. Separate account and billing; target-site single-use service vouchers supported (non-cash, non-transferable).',
              )}
            </p>
            <div>
              <a
                className="ol-btn ol-btn-primary ol-btn-sm"
                href={NOONPING_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track('cta_click', { button: 'ecosystem_noonping', position })}
              >
                {L('前往 NoonPing 官方店', 'Visit NoonPing Official')}
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          </div>

          <div style={{ border: '1px solid var(--oc-line, #e5e7eb)', borderRadius: 12, padding: 14, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Cpu size={17} aria-hidden="true" />
              <b>{L('USIMBox · 美国原生 SIM / eSIM 开卡', 'USIMBox · Native US SIM & eSIM')}</b>
            </div>
            <p className="ob-small" style={{ margin: 0 }}>
              {L(
                '适合需要自行持卡激活、选美国州区或批量采购原生 eSIM 卡的用户；购买后既可扫码自用，也可一键托管至 NoonPing 云端（2U/月起）。',
                'Buy native US SIM/eSIM lines with US state selection; activate on your own device or one-click cloud host into NoonPing.',
              )}
            </p>
            <div>
              <a
                className="ol-btn ol-btn-ghost ol-btn-sm"
                href={USIMBOX_NATIVE_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => track('cta_click', { button: 'ecosystem_usimbox', position })}
              >
                {L('前往 USIMBox 官方店', 'Visit USIMBox Official')}
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
        <p className="ob-small" style={{ margin: '12px 0 0', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <ShieldCheck size={14} aria-hidden="true" />
          <span>
            {L(
              '独立运营边界：OwnLine 与 NoonPing / USIMBox 保持域名、账号、收款与通信数据完全隔离，不做跨库热迁移。如有特殊原号保号升级需求，请',
              'Strict isolation: OwnLine, NoonPing, and USIMBox keep separate domains, accounts, billing, and message storage (no hot cross-DB migration). For special keep-number needs, ',
            )}
            <a href="/app/support?topic=cold-migration">{L('通过客服提交人工冷迁移工单', 'submit a manual cold-migration inquiry via Support')}</a>
            {L('。', '.')}
          </span>
        </p>
      </Panel>
    </div>
  );
}
