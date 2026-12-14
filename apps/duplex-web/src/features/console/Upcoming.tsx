import type { ReactNode } from 'react';
import { L } from '../../lib/i18n';
import { ComingSoon } from '../../design/feedback';
import { IconContacts, IconTeam } from '../../design/icons';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

/* ---------------------------------------------------------------- contacts, teams, API (placeholders only) */
function Placeholder({ label, title, description, icon, points }: { label: string; title: string; description: string; icon: ReactNode; points: string[] }) {
  return (
    <ConsoleShell>
      {() => (
        <div className="dx-page dx-console__main" style={{ maxWidth: 960 }}>
          <PageHead label={label} title={title} description={description} />
          <ComingSoon />
          <section className="dx-panel">
            <div className="dx-panel__body" style={{ flexDirection: 'row', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <span className="dx-action__icon" style={{ width: 64, height: 64 }}>{icon}</span>
              <ul className="dx-checklist">{points.map(point => <li key={point}>{point}</li>)}</ul>
            </div>
          </section>
        </div>
      )}
    </ConsoleShell>
  );
}

export function Contacts() {
  return <Placeholder label={L('通讯录', 'Contacts')} title={L('给常联系的人起个名字', 'Name the people you text')} icon={<IconContacts size={32} />}
    description={L('发短信功能开放后，通讯录会和对话打通。', 'Contacts connect with conversations once sending opens.')}
    points={[L('把号码存成联系人，对话里显示名字而不是号码', 'Save numbers as contacts; conversations show names'), L('从对话一键保存对方号码', 'Save a sender straight from a conversation'), L('按联系人搜索往来短信', 'Search conversations by contact'), L('导入、导出 CSV', 'Import and export CSV')]} />;
}

export function Team() {
  return <Placeholder label={L('团队版', 'Teams')} title={L('几十个号码，一个团队一起管', 'Many numbers, one team')} icon={<IconTeam size={32} />}
    description={L('适合工作室和小团队：自己用号，不转卖。', 'For studios and small teams that use their own numbers.')}
    points={[L('子账号与权限：谁能看哪些号码', 'Sub-accounts and permissions per number'), L('批量续租、批量加购短信包', 'Bulk renewals and message packs'), L('统一的转发规则', 'Shared forwarding rules'), L('团队共用余额与用量报表', 'Shared team balance and usage reports')]} />;
}
