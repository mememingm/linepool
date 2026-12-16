import { useMemo, useState } from 'react';
import {
  Activity, Ban, Bot, Flame, Pause, Play, Plus, RefreshCw,
  Rocket, Search, Send, ShieldCheck, Square, Trash2, Upload, UserCheck, Zap,
} from 'lucide-react';
import type {
  DuplexAutopilotBusinessMode,
  DuplexAutopilotCampaign,
  DuplexAutopilotCtaItem,
  DuplexAutopilotFaqItem,
  DuplexAutopilotLeadsImportResult,
  DuplexAutopilotLineConfig,
  DuplexAutopilotLineMode,
  DuplexAutopilotPlaybook,
  DuplexAutopilotPlaybookInput,
  DuplexAutopilotRiskProfile,
  DuplexAutopilotStage,
  DuplexAutopilotTone,
} from '@linepool/contracts/ownline';
import { api } from '../api';
import { L } from '../i18n';
import { Button, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Chips, Dot, Empty, Kpi, PageHead, Panel, Pill, Segmented, SkeletonRows, useQueryParam, type Tone } from '../console/kit';

type Tab = 'overview' | 'playbooks' | 'lines' | 'campaigns' | 'threads' | 'safety';

const STAGE_META: Record<DuplexAutopilotStage, { label: string; tone: Tone }> = {
  NEW: { label: L('新线索', 'New'), tone: 'mute' },
  ICEBREAK: { label: L('破冰已发', 'Icebreak'), tone: 'info' },
  FOLLOWUP_1: { label: L('追发 1', 'Follow-up 1'), tone: 'info' },
  FOLLOWUP_2: { label: L('追发 2', 'Follow-up 2'), tone: 'info' },
  ENGAGED: { label: L('对话中', 'Engaged'), tone: 'seal' },
  PITCH: { label: L('产品推介', 'Pitch'), tone: 'seal' },
  CLOSING: { label: L('引导转化', 'Closing'), tone: 'ok' },
  CONVERTED: { label: L('已转化', 'Converted'), tone: 'ok' },
  HANDOFF: { label: L('待人工接管', 'Handoff'), tone: 'warn' },
  OPT_OUT: { label: L('已退订', 'Opt-out'), tone: 'bad' },
  EXHAUSTED: { label: L('已止损', 'Exhausted'), tone: 'mute' },
};

const MODE_LABEL: Record<DuplexAutopilotBusinessMode, string> = {
  LEAD_GEN: L('推广打粉引流', 'Lead gen & CTA'),
  PRODUCT_SALES: L('产品推销转化', 'Product sales'),
  FOLLOWUP_NURTURE: L('老客唤醒跟进', 'Follow-up nurture'),
};

const RISK_LABEL: Record<DuplexAutopilotRiskProfile, { label: string; tone: Tone }> = {
  CONSERVATIVE: { label: L('保守稳号', 'Conservative'), tone: 'ok' },
  BALANCED: { label: L('均衡推荐', 'Balanced'), tone: 'info' },
  CUSTOM: { label: L('自定义', 'Custom'), tone: 'seal' },
};

const PRESET_TEMPLATES: Record<'leadgen' | 'sales', Partial<DuplexAutopilotPlaybookInput>> = {
  leadgen: {
    name: L('美区打粉引流标准剧本', 'US Lead-Gen Standard'),
    businessMode: 'LEAD_GEN',
    personaName: 'Mia',
    personaRole: 'Customer Outreach Specialist',
    tone: 'NATURAL',
    productSummary: '面向美国目标客群，先通过自然轻松的一句话破冰确认对方是否有兴趣，建立初步信任后引导对方添加 WhatsApp 或 Telegram 获取完整资料与专属优惠。',
    offerHighlights: ['首轮仅轻破冰，绝不带链接和敏感词', '客户回复有兴趣后再自然放出 WhatsApp / TG 联系方式', '1 对 1 免费答疑与样品/试用支持'],
    forbiddenClaims: ['100% guaranteed profit', 'free money', 'act now'],
    conversionGoal: '引导有意向客户添加轮换池中的 WhatsApp / Telegram 账号',
    ctaPool: [{ label: 'WhatsApp 客服1号', value: '+1-xxx-xxx-xxxx', weight: 1 }],
    icebreakIntentZh: '用自然像真人的美式口语向新客户轻打招呼，引出一个简单易回的开放式问题，严禁广告腔和链接。',
    followupScheduleHours: [24, 72],
    followupIntentZh: '客户尚未回复，换一个轻松不催促的角度简短跟进，不重复第一条话术。',
    handoffIntentThreshold: 80,
    handoffKeywords: ['call me', 'phone call', 'wholesale', 'contract', 'scam', 'lawyer'],
    sendWindowStartHour: 9,
    sendWindowEndHour: 20,
    antiRiskProfile: 'BALANCED',
  },
  sales: {
    name: L('产品推销与高意向转人工剧本', 'Product Sales Closer'),
    businessMode: 'PRODUCT_SALES',
    personaName: 'Alex',
    personaRole: 'Product Advisor',
    tone: 'POLITE',
    productSummary: '向潜在客户介绍核心产品方案与差异化优势，解答价格与交付周期疑问，遇到高意向或定制大单自动转交人工成交。',
    offerHighlights: ['支持 3 天试用体验', '美区本地仓直发 / 当天响应', '按量阶梯报价'],
    faqItems: [
      { q: 'How much does it cost?', a: 'Plans start from $49/mo depending on volume, and we offer a quick trial first.' },
      { q: 'Where are you based?', a: 'We serve US customers nationwide with fast local support.' },
    ],
    forbiddenClaims: ['free forever', 'guaranteed ROI'],
    conversionGoal: '挖掘客户需求并引导预约沟通或转人工报价成交',
    icebreakIntentZh: '礼貌简短介绍自己是负责对接的顾问，询问对方这周是否方便了解更省成本的新方案。',
    followupScheduleHours: [24, 72],
    followupIntentZh: '温和跟进上次消息，询问是否需要发一份简短报价或案例参考。',
    handoffIntentThreshold: 75,
    handoffKeywords: ['price list', 'invoice', 'call', 'demo', 'bulk'],
    sendWindowStartHour: 9,
    sendWindowEndHour: 20,
    antiRiskProfile: 'CONSERVATIVE',
  },
};

export function AgentAutopilotPage() {
  useTitle(L('AI 全自动托管', 'AI Autopilot'));
  const initialTab = (useQueryParam('tab') as Tab | null) || 'overview';
  const [tab, setTab] = useState<Tab>(
    (['overview', 'playbooks', 'lines', 'campaigns', 'threads', 'safety'] as const).includes(initialTab) ? initialTab : 'overview',
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [errBanner, setErrBanner] = useState<unknown>(null);

  const overviewLoad = useLoad(signal => api.duplexAutopilotOverview(signal), [], 15000);
  const playbooksLoad = useLoad(signal => api.duplexAutopilotPlaybooks(signal), [], 30000);
  const linesLoad = useLoad(signal => api.duplexAutopilotLines(signal), [], 20000);
  const campaignsLoad = useLoad(signal => api.duplexAutopilotCampaigns(signal), [], 15000);
  const [threadFilter, setThreadFilter] = useState<'HANDOFF' | 'ALL' | 'ENGAGED'>('HANDOFF');
  const threadsLoad = useLoad(
    signal => api.duplexAutopilotThreads(
      threadFilter === 'HANDOFF' ? { handoffOnly: true } : threadFilter === 'ENGAGED' ? { stage: 'ENGAGED' } : undefined,
      signal,
    ),
    [threadFilter],
    15000,
  );
  const dncLoad = useLoad(signal => api.duplexAutopilotDnc(signal), [], 30000);
  const auditLoad = useLoad(signal => api.duplexAutopilotAuditLogs(signal), [], 20000);

  const reloadAll = () => {
    overviewLoad.reload();
    playbooksLoad.reload();
    linesLoad.reload();
    campaignsLoad.reload();
    threadsLoad.reload();
    dncLoad.reload();
    auditLoad.reload();
  };

  const o = overviewLoad.data;
  const playbooks = playbooksLoad.data ?? [];
  const lines = linesLoad.data ?? [];
  const campaigns = campaignsLoad.data ?? [];
  const threads = threadsLoad.data ?? [];

  // Modals
  const [editingPlaybook, setEditingPlaybook] = useState<{ existing?: DuplexAutopilotPlaybook; preset?: Partial<DuplexAutopilotPlaybookInput> } | null>(null);
  const [creatingCampaign, setCreatingCampaign] = useState(false);
  const [importForCampaign, setImportForCampaign] = useState<DuplexAutopilotCampaign | null>(null);
  const [addingDnc, setAddingDnc] = useState(false);

  // Settings form
  const [chatIdDraft, setChatIdDraft] = useState<string | null>(null);
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);

  // Line pool selection & search
  const [lineSearch, setLineSearch] = useState('');
  const [selectedLeaseIds, setSelectedLeaseIds] = useState<Set<string>>(() => new Set());
  const [batchLineMode, setBatchLineMode] = useState<DuplexAutopilotLineMode>('AUTOPILOT');
  const [batchPlaybookId, setBatchPlaybookId] = useState<string>('');
  const [lineBusy, setLineBusy] = useState(false);

  const filteredLines = useMemo(() => {
    const q = lineSearch.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter(l =>
      l.phoneNumber.toLowerCase().includes(q)
      || l.memberName.toLowerCase().includes(q)
      || l.memberLoginId.toLowerCase().includes(q)
      || (l.playbookName ?? '').toLowerCase().includes(q));
  }, [lines, lineSearch]);

  const toggleKillSwitch = async () => {
    if (!o) return;
    setSettingsBusy(true); setErrBanner(null); setNotice(null);
    try {
      const next = !o.killSwitch;
      await api.duplexAutopilotUpdateSettings({ killSwitch: next });
      setNotice(next ? L('已触发全局 AI 急停：所有云端自动外发与自动回复已立即暂停。', 'Global AI kill switch enabled.') : L('已恢复云端 AI 托管运行。', 'Cloud AI Autopilot resumed.'));
      reloadAll();
    } catch (e) { setErrBanner(e); }
    finally { setSettingsBusy(false); }
  };

  const saveSettings = async () => {
    if (!o) return;
    setSettingsBusy(true); setErrBanner(null); setNotice(null);
    try {
      const chatVal = (chatIdDraft ?? o.alertTelegramChatId ?? '').trim();
      const budgetVal = Number(budgetDraft ?? o.dailyAiBudgetCalls);
      await api.duplexAutopilotUpdateSettings({
        alertTelegramChatId: chatVal ? chatVal : null,
        ...(Number.isFinite(budgetVal) && budgetVal >= 10 ? { dailyAiBudgetCalls: Math.round(budgetVal) } : {}),
      });
      setChatIdDraft(null);
      setBudgetDraft(null);
      setNotice(L('AI 托管告警与预算设置已保存。', 'Autopilot alert & budget settings saved.'));
      overviewLoad.reload();
    } catch (e) { setErrBanner(e); }
    finally { setSettingsBusy(false); }
  };

  const testTelegram = async () => {
    setSettingsBusy(true); setErrBanner(null); setNotice(null);
    try {
      await api.duplexAutopilotTestTelegram();
      setNotice(L('测试通知已推送至绑定的 Telegram 会话，请查收！', 'Test alert sent to Telegram!'));
    } catch (e) { setErrBanner(e); }
    finally { setSettingsBusy(false); }
  };

  const applyBatchLines = async () => {
    const ids = [...selectedLeaseIds];
    if (!ids.length) return;
    const pbId = batchPlaybookId || playbooks[0]?.id || null;
    if (batchLineMode === 'AUTOPILOT' && !pbId) {
      setErrBanner(new Error(L('请先在「剧本库」创建一个剧本后再开启全自动托管。', 'Create a playbook first before enabling Autopilot.')));
      return;
    }
    setLineBusy(true); setErrBanner(null); setNotice(null);
    try {
      const res = await api.duplexAutopilotConfigureLines({
        leaseIds: ids,
        mode: batchLineMode,
        playbookId: batchLineMode === 'OFF' ? null : pbId,
      });
      setSelectedLeaseIds(new Set());
      setNotice(L(`已批量更新 ${res.updated} 个号码的 AI 托管状态。`, `Updated ${res.updated} lines.`));
      reloadAll();
    } catch (e) { setErrBanner(e); }
    finally { setLineBusy(false); }
  };

  const resetCircuit = async (leaseId: string, phone: string) => {
    setLineBusy(true); setErrBanner(null);
    try {
      await api.duplexAutopilotResetCircuit(leaseId);
      setNotice(L(`已解除 ${formatPhone(phone)} 的防风控熔断冷却。`, `Circuit breaker reset for ${phone}.`));
      reloadAll();
    } catch (e) { setErrBanner(e); }
    finally { setLineBusy(false); }
  };

  const runCampaignAction = async (camp: DuplexAutopilotCampaign, action: 'start' | 'pause' | 'stop') => {
    setErrBanner(null); setNotice(null);
    try {
      await api.duplexAutopilotCampaignAction(camp.id, action);
      setNotice(
        action === 'start' ? L(`任务「${camp.name}」已启动，云端将按美区时区与养号配额 7×24 自动错峰执行。`, 'Campaign started.')
          : action === 'pause' ? L(`任务「${camp.name}」已暂停。`, 'Campaign paused.')
            : L(`任务「${camp.name}」已终止。`, 'Campaign stopped.'),
      );
      reloadAll();
    } catch (e) { setErrBanner(e); }
  };

  const runThreadAction = async (leaseId: string, peer: string, action: 'takeover' | 'resume') => {
    setErrBanner(null);
    try {
      await api.duplexAutopilotThreadAction(leaseId, peer, action);
      setNotice(action === 'takeover' ? L(`已手动接管 ${formatPhone(peer)}，AI 已暂停回复。`, 'Taken over.') : L(`已将 ${formatPhone(peer)} 交回 AI 托管。`, 'Resumed AI.'));
      reloadAll();
    } catch (e) { setErrBanner(e); }
  };

  const replyRate = o && o.sentToday > 0 ? `${((o.repliesToday / o.sentToday) * 100).toFixed(1)}%` : '—';

  return <>
    <PageHead
      eyebrow={L('B2B 云端 7×24 驻守', 'B2B 7x24 Cloud Autopilot')}
      title={L('AI 全自动托管中心', 'AI Autopilot')}
      lead={L('无需打开 App，云端 Worker 7×24 小时自动驻守：支持推广打粉与产品推销剧本、万级名单多号轮询破冰、拟人延迟多轮回复、6 层运营商防风控熔断，以及高意向 Telegram 秒级转人工提醒。', 'Server-side 24/7 AI outreach & replies with 6-layer carrier anti-risk guardrails and instant Telegram handoff alerts.')}
      actions={<>
        <Button variant="ghost" onClick={reloadAll}><RefreshCw size={15} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
        <Button
          variant={o?.killSwitch ? 'primary' : 'danger'}
          disabled={!o || settingsBusy}
          onClick={() => void toggleKillSwitch()}
        >
          {o?.killSwitch
            ? <><Play size={14} aria-hidden="true" />{L('解除全局急停', 'Resume Autopilot')}</>
            : <><Square size={14} aria-hidden="true" />{L('一键全局急停', 'Emergency Kill Switch')}</>}
        </Button>
      </>}
    />

    {o?.killSwitch && (
      <Notice tone="bad">
        {L('全局 AI 急停开关已启用：所有云端自动打粉外发与自动回复均已暂停。排查完成后点击右上角「解除全局急停」即可恢复。', 'Global AI kill switch is ON. All cloud outbound & auto-replies are paused.')}
      </Notice>
    )}
    {Boolean(errBanner) && <ErrorBox error={errBanner} />}
    {notice && <Notice tone="good">{notice}</Notice>}

    <div style={{ marginBottom: 14 }}>
      <Chips<Tab>
        label={L('AI 全托管模块切换', 'Autopilot sections')}
        value={tab}
        onChange={setTab}
        items={[
          { value: 'overview', label: L('总览与告警', 'Overview') },
          { value: 'playbooks', label: L('剧本库', 'Playbooks'), count: playbooks.length },
          { value: 'lines', label: L('托管号池与健康', 'Line pool'), count: o?.autopilotLineCount },
          { value: 'campaigns', label: L('打粉任务', 'Campaigns'), count: campaigns.length },
          { value: 'threads', label: L('高意向与对话', 'Live threads'), count: o?.handoffWaitingCount, tone: o && o.handoffWaitingCount > 0 ? 'warn' : undefined },
          { value: 'safety', label: L('黑名单与审计', 'DNC & audit'), count: o?.dncCount },
        ]}
      />
    </div>

    {tab === 'overview' && (
      <>
        <div className="oc-kpis">
          <Kpi label={L('云端托管中号码', 'Autopilot lines')} icon={Bot} tone="seal"
            value={o?.autopilotLineCount}
            foot={<span>{o && o.circuitOpenLineCount > 0 ? L(`其中 ${o.circuitOpenLineCount} 个熔断保护中`, `${o.circuitOpenLineCount} circuit-broken`) : L('全部健康运行', 'All healthy')}</span>} />
          <Kpi label={L('今日 AI 发信 / 回复率', 'AI sent / reply rate')} icon={Send} tone="ok"
            value={o?.sentToday}
            foot={<span>{L(`今日回复 ${o?.repliesToday ?? 0} 条 · 回复率 ${replyRate}`, `${o?.repliesToday ?? 0} replies · ${replyRate}`)}</span>} />
          <Kpi label={L('待人工接管（高意向）', 'Handoff waiting')} icon={Flame} tone={o && o.handoffWaitingCount > 0 ? 'warn' : 'info'}
            value={o?.handoffWaitingCount}
            foot={<span>{L(`运行中打粉任务 ${o?.runningCampaignCount ?? 0} 个 · 队列 ${o?.pendingTaskCount ?? 0}`, `${o?.runningCampaignCount ?? 0} running campaigns · ${o?.pendingTaskCount ?? 0} queued`)}</span>} />
          <Kpi label={L('今日 AI 预算消耗', 'Daily AI budget')} icon={Activity} tone="info"
            value={o?.aiCallsToday}
            suffix={o ? `/${o.dailyAiBudgetCalls}` : undefined}
            foot={<span>{L(`今日消耗 ${o?.tokensToday?.toLocaleString() ?? 0} tokens · 全局黑名单 ${o?.dncCount ?? 0}`, `${o?.tokensToday?.toLocaleString() ?? 0} tokens · ${o?.dncCount ?? 0} DNC`)}</span>} />
        </div>

        <Panel
          title={L('Telegram 秒级告警与每日预算护栏', 'Telegram real-time alerts & budget guardrail')}
          desc={L('当 AI 聊出高意向客户、触发投诉转人工，或某张卡命中 6 层防风控自动熔断时，服务端立即通过官方 Bot 推送至下方绑定的 Telegram 个人或群组 Chat ID。', 'Receive instant Telegram push alerts when AI escalates a hot lead or trips a carrier anti-risk circuit breaker.')}
        >
          {overviewLoad.error ? <ErrorBox error={overviewLoad.error} onRetry={overviewLoad.reload} />
            : !o ? <SkeletonRows rows={3} />
              : <div className="ol-stack">
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: 12 }}>
                  <Field label={L('告警接收 Telegram Chat ID（填个人或群组数字 ID，如 -1001234567890）', 'Alert Telegram Chat ID')}>
                    <input
                      className="ol-input oc-mono"
                      value={chatIdDraft ?? o.alertTelegramChatId ?? ''}
                      onChange={e => setChatIdDraft(e.target.value)}
                      placeholder="例如：123456789 或群组 -100..."
                    />
                  </Field>
                  <Field label={L('团队每日最大 AI 推理次数（防刷爆硬顶）', 'Daily AI call budget cap')}>
                    <input
                      className="ol-input oc-mono"
                      type="number"
                      min={10}
                      max={100000}
                      value={budgetDraft ?? String(o.dailyAiBudgetCalls)}
                      onChange={e => setBudgetDraft(e.target.value)}
                    />
                  </Field>
                </div>
                <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Button disabled={settingsBusy} onClick={() => void saveSettings()}>{L('保存配置', 'Save settings')}</Button>
                  <Button variant="ghost" disabled={settingsBusy || !o.alertTelegramChatId} onClick={() => void testTelegram()}>
                    <Zap size={14} aria-hidden="true" />{L('发送 Telegram 测试推送', 'Send test Telegram alert')}
                  </Button>
                  <span className="ol-muted" style={{ fontSize: 12 }}>
                    {o.telegramBotConfigured
                      ? L('官方 Telegram Bot 通道在线（给 Bot 发任意消息即可获取你的 Chat ID）', 'Official Telegram bot channel is online.')
                      : L('服务器尚未配置 DUPLEX_TG_BOT_TOKEN，请联系平台管理员启用。', 'Server bot token not configured.')}
                  </span>
                </div>
              </div>}
        </Panel>

        <Panel
          title={L('6 层运营商防风控体系状态（默认全开）', '6-Layer Carrier Anti-Risk Guardrails')}
          desc={L('所有规则由云端代码硬性强制执行，不依赖 AI 自觉，最大化保护大批量号码资产。', 'Deterministic code-level guardrails enforced before and after every outbound message.')}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
            {[
              [L('L1 新号养号爬坡', 'L1 Warm-up ramp'), L('Day 1-2 限 20 条/天 → Day 3-4 40 条 → Day 5-7 65 条 → 成熟号自动保留 15% 回复余量', 'Gradual daily cap ramp with 15% reply reserve')],
              [L('L2 美区时区 + 拟人抖动', 'L2 US timezone & jitter'), L('内置北美 300+ 区号时区，只在客户当地白天发送，随机间隔 + 茶歇停顿 + 连发防抖合并', 'Local waking-hours filter, random intervals, tea breaks & burst debounce')],
              [L('L3 模板指纹查重', 'L3 Anti-fingerprint'), L('实时对比每张卡近 25 条发出记录的 3-gram 相似度，撞车自动升温重写', '3-gram shingle dedupe with automatic high-temp rewrite')],
              [L('L4 发前合规硬闸门', 'L4 Compliance gate'), L('首条破冰严禁 URL/短链/WhatsApp/TG，剔除 UCS-2 拆条符与垃圾词，拦截 Prompt 注入', 'Blocks cold links, shorteners, spam phrases & prompt injection')],
              [L('L5 健康分自动熔断', 'L5 Auto circuit breaker'), L('连错 3 次 / 退订率 > 5% / 连发零回复自动冷却保护并秒推 TG 告警', 'Auto-cooldown on carrier errors, high opt-out, or zero-reply streak')],
              [L('L6 团队全局退订黑名单', 'L6 Global team DNC'), L('任一号收到 STOP 或拒接，团队全部号码永久自动拉黑不误触', 'Shared DNC list across all team numbers')],
            ].map(([title, desc]) => (
              <div key={title} style={{ padding: '12px 14px', borderRadius: 10, border: '1px solid var(--oc-line)' }}>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>{title}</div>
                <div className="ol-muted" style={{ fontSize: 12, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
        </Panel>
      </>
    )}

    {tab === 'playbooks' && (
      <Panel
        title={L('推广打粉 & 产品推销剧本库', 'Autopilot playbooks')}
        desc={L('先创建业务剧本，配置人设、卖点、FAQ、引流号轮换池与防风控档位，再绑定到号码池或打粉任务。', 'Configure persona, offers, FAQ, rotated CTA pool and anti-risk profile.')}
        action={<div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Button size="sm" variant="ghost" onClick={() => setEditingPlaybook({ preset: PRESET_TEMPLATES.leadgen })}>
            <Flame size={14} aria-hidden="true" />{L('套用「打粉引流」模板', 'Lead-gen template')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditingPlaybook({ preset: PRESET_TEMPLATES.sales })}>
            <Rocket size={14} aria-hidden="true" />{L('套用「产品推销」模板', 'Product sales template')}
          </Button>
          <Button size="sm" onClick={() => setEditingPlaybook({})}>
            <Plus size={14} aria-hidden="true" />{L('新建剧本', 'New playbook')}
          </Button>
        </div>}
      >
        {playbooksLoad.error ? <ErrorBox error={playbooksLoad.error} onRetry={playbooksLoad.reload} />
          : !playbooksLoad.data ? <SkeletonRows rows={3} />
            : !playbooks.length ? (
              <Empty
                icon={Bot}
                title={L('还没有 AI 托管剧本', 'No playbooks yet')}
                desc={L('点击右上角「套用打粉引流模板」或「套用产品推销模板」，30 秒即可配好一套专业剧本。', 'Start from a Lead-Gen or Product Sales preset template.')}
                action={<Button size="sm" onClick={() => setEditingPlaybook({ preset: PRESET_TEMPLATES.leadgen })}>{L('一键创建打粉剧本', 'Create lead-gen playbook')}</Button>}
              />
            ) : (
              <div className="oc-table-wrap"><table className="ol-table">
                <thead><tr>
                  <th>{L('剧本名称 / 人设', 'Playbook / Persona')}</th>
                  <th>{L('业务模式', 'Mode')}</th>
                  <th>{L('引流号池 / 追发', 'CTA pool / Follow-ups')}</th>
                  <th>{L('风控档位 / 时窗', 'Anti-risk / Window')}</th>
                  <th>{L('已托管号码', 'Bound lines')}</th>
                  <th />
                </tr></thead>
                <tbody>{playbooks.map(pb => (
                  <tr key={pb.id}>
                    <td>
                      <span className="oc-cell-main">{pb.name}</span>
                      <span className="oc-cell-sub">{pb.personaName} · {pb.personaRole} · {L(`意向 ≥ ${pb.handoffIntentThreshold} 转人工`, `Handoff ≥ ${pb.handoffIntentThreshold}`)}</span>
                    </td>
                    <td><Pill tone="seal">{MODE_LABEL[pb.businessMode]}</Pill></td>
                    <td className="ol-muted" style={{ fontSize: 12 }}>
                      {L(`${pb.ctaPool.length} 个引流号 · 追发 ${pb.followupScheduleHours.join('/')}h`, `${pb.ctaPool.length} CTAs · ${pb.followupScheduleHours.join('/')}h`)}
                    </td>
                    <td>
                      <Pill tone={RISK_LABEL[pb.antiRiskProfile].tone}>{RISK_LABEL[pb.antiRiskProfile].label}</Pill>
                      <span className="ol-muted oc-mono" style={{ marginLeft: 6, fontSize: 11.5 }}>{pb.sendWindowStartHour}:00-{pb.sendWindowEndHour}:00</span>
                    </td>
                    <td className="oc-mono"><b>{pb.boundLineCount}</b></td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <Button size="sm" variant="ghost" onClick={() => setEditingPlaybook({ existing: pb })}>{L('编辑', 'Edit')}</Button>
                        <Button size="sm" variant="quiet" onClick={async () => {
                          if (!window.confirm(L(`确定删除剧本「${pb.name}」吗？`, `Delete playbook "${pb.name}"?`))) return;
                          try { await api.duplexAutopilotDeletePlaybook(pb.id); reloadAll(); }
                          catch (e) { setErrBanner(e); }
                        }}><Trash2 size={13} aria-hidden="true" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
      </Panel>
    )}

    {tab === 'lines' && (
      <Panel
        title={L('托管号池与号码健康大盘', 'Managed line pool & health')}
        desc={L('只有已派发给员工的活跃团队号码可开启 7×24 云端驻守。支持全选/勾选批量绑定剧本、查看养号阶段、今日配额与解除熔断。', 'Batch-enable 7x24 cloud Autopilot across assigned team numbers and monitor warm-up & circuit breakers.')}
        action={<div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="ol-row" style={{ position: 'relative' }}>
            <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, opacity: 0.55, pointerEvents: 'none' }} />
            <input className="ol-input" style={{ paddingLeft: 30, height: 32, width: 200 }} value={lineSearch} onChange={e => setLineSearch(e.target.value)} placeholder={L('搜索号码 / 员工 / 剧本…', 'Search line…')} />
          </div>
          <select className="ol-input" style={{ height: 32, width: 150 }} value={batchLineMode} onChange={e => setBatchLineMode(e.target.value as DuplexAutopilotLineMode)}>
            <option value="AUTOPILOT">{L('开启全自动托管', 'Enable Autopilot')}</option>
            <option value="OFF">{L('关闭托管 (人工)', 'Turn OFF')}</option>
          </select>
          {batchLineMode === 'AUTOPILOT' && (
            <select className="ol-input" style={{ height: 32, width: 180 }} value={batchPlaybookId || playbooks[0]?.id || ''} onChange={e => setBatchPlaybookId(e.target.value)}>
              {!playbooks.length && <option value="">{L('请先新建剧本', 'Create playbook first')}</option>}
              {playbooks.map(pb => <option key={pb.id} value={pb.id}>{pb.name}</option>)}
            </select>
          )}
          <Button size="sm" disabled={lineBusy || selectedLeaseIds.size === 0} onClick={() => void applyBatchLines()}>
            {L(`批量应用 (${selectedLeaseIds.size})`, `Apply (${selectedLeaseIds.size})`)}
          </Button>
        </div>}
      >
        {linesLoad.error ? <ErrorBox error={linesLoad.error} onRetry={linesLoad.reload} />
          : !linesLoad.data ? <SkeletonRows rows={5} />
            : !filteredLines.length ? (
              <Empty icon={Bot} title={L('暂无可托管的已派发号码', 'No assigned team lines yet')} desc={L('请先前往「号码池与派号」将号码派发给员工，即可在此一键开启 7×24 云端 AI 驻守。', 'Assign numbers to staff first, then enable Autopilot here.')} action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/inventory">{L('前往派号', 'Assign numbers')}</a>} />
            ) : (
              <div className="oc-table-wrap"><table className="ol-table">
                <thead><tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      checked={filteredLines.length > 0 && filteredLines.every(l => selectedLeaseIds.has(l.leaseId))}
                      onChange={e => setSelectedLeaseIds(e.target.checked ? new Set(filteredLines.map(l => l.leaseId)) : new Set())}
                    />
                  </th>
                  <th>{L('号码 / 归属员工', 'Number / Staff')}</th>
                  <th>{L('托管模式 / 绑定剧本', 'Mode / Playbook')}</th>
                  <th>{L('养号阶段 / 主动配额', 'Warm-up / Quota')}</th>
                  <th>{L('今日发信 / 回复 / 退订', 'Today sent / reply / opt-out')}</th>
                  <th>{L('健康分 / 熔断状态', 'Health / Circuit')}</th>
                  <th />
                </tr></thead>
                <tbody>{filteredLines.map(l => {
                  const sel = selectedLeaseIds.has(l.leaseId);
                  return (
                    <tr key={l.leaseId}>
                      <td>
                        <input
                          type="checkbox"
                          checked={sel}
                          onChange={e => {
                            const next = new Set(selectedLeaseIds);
                            if (e.target.checked) next.add(l.leaseId); else next.delete(l.leaseId);
                            setSelectedLeaseIds(next);
                          }}
                        />
                      </td>
                      <td>
                        <span className="oc-cell-main oc-mono">{formatPhone(l.phoneNumber)}</span>
                        <span className="oc-cell-sub">{l.memberName} ({l.memberLoginId}){!l.upstreamOnline ? ` · ${L('上游离线', 'Offline')}` : ''}</span>
                      </td>
                      <td>
                        <Dot tone={l.mode === 'AUTOPILOT' ? 'ok' : 'mute'}>{l.mode === 'AUTOPILOT' ? L('7×24 托管中', 'Autopilot ON') : L('已关闭', 'OFF')}</Dot>
                        {l.playbookName && <div className="oc-cell-sub">{l.playbookName}</div>}
                      </td>
                      <td className="oc-mono">
                        <div>Day {l.warmupDay}</div>
                        <span className="oc-cell-sub">{L(`主动 ${l.proactiveSentToday} / ${l.dailyProactiveCap}`, `${l.proactiveSentToday} / ${l.dailyProactiveCap}`)}</span>
                      </td>
                      <td className="oc-mono">
                        {l.sentToday} / <span style={{ color: 'var(--oc-ok)' }}>{l.repliesToday}</span> / <span style={{ color: l.optOutsToday > 0 ? 'var(--oc-bad)' : undefined }}>{l.optOutsToday}</span>
                      </td>
                      <td>
                        <Pill tone={l.circuitOpenUntil ? 'bad' : l.healthScore >= 80 ? 'ok' : 'warn'}>{l.healthScore}</Pill>
                        {l.circuitReason && <div className="oc-cell-sub" style={{ color: 'var(--oc-bad)', maxWidth: 240 }}>{l.circuitReason}</div>}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {l.circuitOpenUntil && (
                          <Button size="sm" variant="ghost" disabled={lineBusy} onClick={() => void resetCircuit(l.leaseId, l.phoneNumber)}>
                            <ShieldCheck size={13} aria-hidden="true" />{L('解除熔断', 'Reset')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
            )}
      </Panel>
    )}

    {tab === 'campaigns' && (
      <Panel
        title={L('主动打粉 & 产品推销任务（Campaigns）', 'Proactive outreach campaigns')}
        desc={L('支持导入万级美国客户名单（自动清洗去重、匹配美区时区、过滤团队全局黑名单），绑定多个托管号自动轮询错峰破冰与沉默多轮追发。', 'Import up to 10,000 US leads per batch with timezone windowing, sticky line rotation, and multi-touch follow-ups.')}
        action={<Button size="sm" disabled={!playbooks.length || !lines.length} onClick={() => setCreatingCampaign(true)}>
          <Plus size={14} aria-hidden="true" />{L('新建打粉任务', 'New campaign')}
        </Button>}
      >
        {campaignsLoad.error ? <ErrorBox error={campaignsLoad.error} onRetry={campaignsLoad.reload} />
          : !campaignsLoad.data ? <SkeletonRows rows={3} />
            : !campaigns.length ? (
              <Empty
                icon={Rocket}
                title={L('还没有主动打粉任务', 'No campaigns yet')}
                desc={L('先新建任务并绑定参与轮询的托管号码，再粘贴或导入目标美国号码名单即可 7×24 自动错峰打粉。', 'Create a campaign, bind rotating lines, and import your lead list.')}
                action={<Button size="sm" disabled={!playbooks.length || !lines.length} onClick={() => setCreatingCampaign(true)}>{L('创建第一个打粉任务', 'Create campaign')}</Button>}
              />
            ) : (
              <div className="oc-table-wrap"><table className="ol-table">
                <thead><tr>
                  <th>{L('任务名称 / 剧本', 'Campaign / Playbook')}</th>
                  <th>{L('状态', 'Status')}</th>
                  <th>{L('参与号数', 'Lines')}</th>
                  <th>{L('总名单 / 待触达', 'Leads / Pending')}</th>
                  <th>{L('已破冰 / 回复 / 转人工 / 退订', 'Sent / Replied / Handoff / Opt-out')}</th>
                  <th />
                </tr></thead>
                <tbody>{campaigns.map(c => (
                  <tr key={c.id}>
                    <td>
                      <span className="oc-cell-main">{c.name}</span>
                      <span className="oc-cell-sub">{c.playbookName} · {formatTime(c.createdAt).slice(0, 16)}</span>
                    </td>
                    <td>
                      <Dot tone={c.status === 'RUNNING' ? 'ok' : c.status === 'PAUSED' ? 'warn' : c.status === 'COMPLETED' ? 'info' : 'mute'}>
                        {c.status === 'RUNNING' ? L('运行中', 'Running') : c.status === 'PAUSED' ? L('已暂停', 'Paused') : c.status === 'COMPLETED' ? L('已完成', 'Completed') : L('已终止', 'Stopped')}
                      </Dot>
                    </td>
                    <td className="oc-mono">{c.leaseIds.length}</td>
                    <td className="oc-mono"><b>{c.totalLeads}</b> / {c.pendingLeads}</td>
                    <td className="oc-mono">
                      {c.sentCount} / <span style={{ color: 'var(--oc-ok)' }}>{c.repliedCount}</span> / <span style={{ color: 'var(--oc-warn)' }}>{c.handoffCount}</span> / <span style={{ color: 'var(--oc-bad)' }}>{c.optOutCount}</span>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <Button size="sm" variant="ghost" onClick={() => setImportForCampaign(c)}>
                          <Upload size={13} aria-hidden="true" />{L('导入名单', 'Import')}
                        </Button>
                        {c.status === 'RUNNING' ? (
                          <Button size="sm" variant="ghost" onClick={() => void runCampaignAction(c, 'pause')}>
                            <Pause size={13} aria-hidden="true" />{L('暂停', 'Pause')}
                          </Button>
                        ) : c.status !== 'STOPPED' && (
                          <Button size="sm" onClick={() => void runCampaignAction(c, 'start')}>
                            <Play size={13} aria-hidden="true" />{L('启动', 'Start')}
                          </Button>
                        )}
                        {c.status !== 'STOPPED' && c.status !== 'COMPLETED' && (
                          <Button size="sm" variant="quiet" onClick={() => void runCampaignAction(c, 'stop')}>{L('终止', 'Stop')}</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
      </Panel>
    )}

    {tab === 'threads' && (
      <Panel
        title={L('实时 AI 对话与高意向接管', 'Live AI threads & handoffs')}
        desc={L('按意向分与待接管优先级排序；员工在 App 手动回复会自动接管，也可在此一键切换人工接管或交回 AI。', 'Monitor AI stage, intent score, Chinese decision rationale, and toggle human takeover.')}
        action={<Segmented<'HANDOFF' | 'ALL' | 'ENGAGED'>
          label={L('对话筛选', 'Filter threads')}
          value={threadFilter}
          onChange={setThreadFilter}
          options={[
            { value: 'HANDOFF', label: L('待人工接管', 'Handoff / Takeover') },
            { value: 'ENGAGED', label: L('AI 正在聊', 'AI Engaged') },
            { value: 'ALL', label: L('全部对话', 'All') },
          ]}
        />}
      >
        {threadsLoad.error ? <ErrorBox error={threadsLoad.error} onRetry={threadsLoad.reload} />
          : !threadsLoad.data ? <SkeletonRows rows={4} />
            : !threads.length ? <Empty icon={UserCheck} title={L('当前筛选暂无对话', 'No threads in this filter')} desc={L('开启托管或启动打粉任务后，所有 AI 对话与高意向转人工线索会实时出现在这里。', 'AI conversations and escalated hot leads will appear here.')} />
              : <div className="oc-table-wrap"><table className="ol-table">
                <thead><tr>
                  <th>{L('客户号码 / 托管号', 'Prospect / Line')}</th>
                  <th>{L('阶段 / 意向分', 'Stage / Intent')}</th>
                  <th>{L('AI 中文决策与最新回译', 'AI rationale & translation')}</th>
                  <th>{L('更新时间', 'Updated')}</th>
                  <th />
                </tr></thead>
                <tbody>{threads.map(t => (
                  <tr key={`${t.leaseId}:${t.peer}`}>
                    <td>
                      <span className="oc-cell-main oc-mono">{formatPhone(t.peer)}</span>
                      <span className="oc-cell-sub">{formatPhone(t.phoneNumber)} · {t.memberName}{t.playbookName ? ` · ${t.playbookName}` : ''}</span>
                    </td>
                    <td>
                      <Pill tone={STAGE_META[t.stage].tone}>{STAGE_META[t.stage].label}</Pill>
                      <span className="oc-mono" style={{ marginLeft: 6, fontWeight: 600 }}>{t.intentScore}分</span>
                      {t.humanTakeover && <div className="oc-cell-sub" style={{ color: 'var(--oc-warn)' }}>{L('人工接管中', 'Human takeover')}</div>}
                    </td>
                    <td style={{ maxWidth: 360 }}>
                      {t.handoffReason && <div style={{ color: 'var(--oc-warn)', fontSize: 12, fontWeight: 600 }}>{t.handoffReason}</div>}
                      {t.lastAiReasonZh && <div style={{ fontSize: 12 }}>{t.lastAiReasonZh}</div>}
                      {t.lastReplyZh && <div className="ol-muted" style={{ fontSize: 11.5 }}>{L('最近 AI 回复：', 'Last AI: ')}{t.lastReplyZh}</div>}
                      {t.deliveredCta && <div className="ol-muted oc-mono" style={{ fontSize: 11 }}>{L('已放引流号：', 'CTA sent: ')}{t.deliveredCta}</div>}
                    </td>
                    <td className="ol-muted" style={{ whiteSpace: 'nowrap' }}>{formatTime(t.updatedAt).slice(5, 16)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {t.humanTakeover ? (
                        <Button size="sm" variant="ghost" onClick={() => void runThreadAction(t.leaseId, t.peer, 'resume')}>
                          <Bot size={13} aria-hidden="true" />{L('交回 AI', 'Resume AI')}
                        </Button>
                      ) : t.stage !== 'OPT_OUT' && (
                        <Button size="sm" variant="ghost" onClick={() => void runThreadAction(t.leaseId, t.peer, 'takeover')}>
                          <UserCheck size={13} aria-hidden="true" />{L('人工接管', 'Take over')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table></div>}
      </Panel>
    )}

    {tab === 'safety' && (
      <div className="ol-stack">
        <Panel
          title={L('团队全局退订黑名单（DNC Suppression）', 'Team-wide Global DNC List')}
          desc={L('任何退订、拒接或手动拉黑的客户号码均在全团队所有号码间共享，永久阻止再次触发。', 'Opt-outs are shared across every number in your team.')}
          action={<Button size="sm" variant="ghost" onClick={() => setAddingDnc(true)}><Ban size={14} aria-hidden="true" />{L('批量添加黑名单', 'Add DNC numbers')}</Button>}
        >
          {dncLoad.error ? <ErrorBox error={dncLoad.error} onRetry={dncLoad.reload} />
            : !dncLoad.data ? <SkeletonRows rows={3} />
              : !dncLoad.data.length ? <Empty icon={ShieldCheck} title={L('黑名单为空', 'No DNC numbers')} desc={L('当客户回复 STOP 或拒接时会自动写入此处。', 'Numbers that opt out are recorded automatically here.')} />
                : <div className="oc-table-wrap"><table className="ol-table">
                  <thead><tr>
                    <th>{L('客户号码', 'Number')}</th>
                    <th>{L('拉黑来源', 'Reason')}</th>
                    <th>{L('触发原文', 'Source message')}</th>
                    <th>{L('加入时间', 'Added')}</th>
                    <th />
                  </tr></thead>
                  <tbody>{dncLoad.data.map(d => (
                    <tr key={d.peer}>
                      <td className="oc-mono">{formatPhone(d.peer)}</td>
                      <td><Pill tone="bad">{d.reason}</Pill></td>
                      <td className="ol-muted" style={{ maxWidth: 320, fontSize: 12 }}>{d.sourceText ?? '—'}</td>
                      <td className="ol-muted">{formatTime(d.createdAt).slice(0, 16)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <Button size="sm" variant="quiet" onClick={async () => {
                          await api.duplexAutopilotRemoveDnc(d.peer);
                          dncLoad.reload(); overviewLoad.reload();
                        }}>{L('移除', 'Remove')}</Button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table></div>}
        </Panel>

        <Panel
          title={L('AI 决策、风控拦截与熔断审计日志', 'AI decision & anti-risk audit log')}
          desc={L('完整记录每轮模型推理、Token 消耗、L3 查重重试、L4 禁词拦截与 L5 熔断事件。', 'Full audit trail of LLM routing, token usage, compliance blocks, and circuit breakers.')}
        >
          {auditLoad.error ? <ErrorBox error={auditLoad.error} onRetry={auditLoad.reload} />
            : !auditLoad.data ? <SkeletonRows rows={4} />
              : !auditLoad.data.length ? <Empty icon={Activity} title={L('暂无审计记录', 'No audit logs yet')} />
                : <div className="oc-table-wrap"><table className="ol-table">
                  <thead><tr>
                    <th>{L('时间', 'Time')}</th>
                    <th>{L('事件', 'Event')}</th>
                    <th>{L('号码 / 客户', 'Line / Peer')}</th>
                    <th>{L('决策摘要 / 回复预览', 'Summary / Reply')}</th>
                    <th>{L('模型 / Tokens / 风控标记', 'Model / Tokens / Flags')}</th>
                  </tr></thead>
                  <tbody>{auditLoad.data.map(a => (
                    <tr key={a.id}>
                      <td className="ol-muted" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatTime(a.createdAt).slice(5, 16)}</td>
                      <td><Pill tone={a.eventType.includes('CIRCUIT') || a.eventType.includes('BLOCKED') ? 'bad' : a.eventType.includes('HANDOFF') ? 'warn' : 'info'}>{a.eventType}</Pill></td>
                      <td className="oc-mono" style={{ fontSize: 12 }}>
                        <div>{a.phoneNumber ? formatPhone(a.phoneNumber) : '—'}</div>
                        <div className="oc-cell-sub">{a.peer ? formatPhone(a.peer) : ''}</div>
                      </td>
                      <td style={{ maxWidth: 340, fontSize: 12 }}>
                        <div>{a.decisionSummaryZh ?? '—'}</div>
                        {a.replyPreview && <div className="ol-muted">{a.replyPreview}</div>}
                      </td>
                      <td className="oc-mono" style={{ fontSize: 11.5 }}>
                        <div>{a.modelUsed ?? '—'}{a.promptTokens + a.completionTokens > 0 ? ` · ${a.promptTokens + a.completionTokens} tok` : ''}</div>
                        {a.riskFlags.length > 0 && <div style={{ color: 'var(--oc-warn)' }}>{a.riskFlags.join(', ')}</div>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table></div>}
        </Panel>
      </div>
    )}

    {editingPlaybook && (
      <PlaybookEditorModal
        existing={editingPlaybook.existing}
        preset={editingPlaybook.preset}
        onClose={() => setEditingPlaybook(null)}
        onSaved={() => {
          setEditingPlaybook(null);
          setNotice(L('剧本已保存。', 'Playbook saved.'));
          reloadAll();
        }}
      />
    )}

    {creatingCampaign && (
      <CreateCampaignModal
        playbooks={playbooks}
        lines={lines}
        onClose={() => setCreatingCampaign(false)}
        onCreated={camp => {
          setCreatingCampaign(false);
          setNotice(L(`任务「${camp.name}」已创建，下一步请导入客户名单。`, 'Campaign created — import leads next.'));
          setImportForCampaign(camp);
          reloadAll();
        }}
      />
    )}

    {importForCampaign && (
      <ImportLeadsModal
        campaign={importForCampaign}
        onClose={() => setImportForCampaign(null)}
        onImported={res => {
          setImportForCampaign(null);
          setNotice(L(
            `名单导入完成：成功入库 ${res.imported} 条（过滤黑名单 ${res.skippedDnc}、重复 ${res.skippedDuplicate}、无效 ${res.skippedInvalid}）。`,
            `Imported ${res.imported} leads (DNC: ${res.skippedDnc}, dup: ${res.skippedDuplicate}, invalid: ${res.skippedInvalid}).`,
          ));
          reloadAll();
        }}
      />
    )}

    {addingDnc && (
      <AddDncModal
        onClose={() => setAddingDnc(false)}
        onAdded={cnt => {
          setAddingDnc(false);
          setNotice(L(`已向团队全局黑名单添加 ${cnt} 个号码。`, `Added ${cnt} numbers to DNC.`));
          dncLoad.reload(); overviewLoad.reload();
        }}
      />
    )}
  </>;
}

// ---------------------------------------------------------------- Modals

function PlaybookEditorModal({ existing, preset, onClose, onSaved }: {
  existing?: DuplexAutopilotPlaybook;
  preset?: Partial<DuplexAutopilotPlaybookInput>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const init = existing ?? preset ?? {};
  const [name, setName] = useState(init.name ?? '');
  const [businessMode, setBusinessMode] = useState<DuplexAutopilotBusinessMode>(init.businessMode ?? 'LEAD_GEN');
  const [personaName, setPersonaName] = useState(init.personaName ?? 'Mia');
  const [personaRole, setPersonaRole] = useState(init.personaRole ?? 'Account Specialist');
  const [tone, setTone] = useState<DuplexAutopilotTone>(init.tone ?? 'NATURAL');
  const [productSummary, setProductSummary] = useState(init.productSummary ?? '');
  const [highlightsText, setHighlightsText] = useState((init.offerHighlights ?? []).join('\n'));
  const [faqText, setFaqText] = useState((init.faqItems ?? []).map(f => `${f.q} || ${f.a}`).join('\n'));
  const [forbiddenText, setForbiddenText] = useState((init.forbiddenClaims ?? []).join('\n'));
  const [conversionGoal, setConversionGoal] = useState(init.conversionGoal ?? '');
  const [ctaText, setCtaText] = useState((init.ctaPool ?? []).map(c => `${c.label} | ${c.value} | ${c.weight}`).join('\n'));
  const [icebreakIntentZh, setIcebreakIntentZh] = useState(init.icebreakIntentZh ?? '');
  const [followupHoursText, setFollowupHoursText] = useState((init.followupScheduleHours ?? [24, 72]).join(', '));
  const [followupIntentZh, setFollowupIntentZh] = useState(init.followupIntentZh ?? '');
  const [handoffThreshold, setHandoffThreshold] = useState(init.handoffIntentThreshold ?? 80);
  const [handoffKwText, setHandoffKwText] = useState((init.handoffKeywords ?? []).join(', '));
  const [startHour, setStartHour] = useState(init.sendWindowStartHour ?? 9);
  const [endHour, setEndHour] = useState(init.sendWindowEndHour ?? 20);
  const [riskProfile, setRiskProfile] = useState<DuplexAutopilotRiskProfile>(init.antiRiskProfile ?? 'BALANCED');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const offerHighlights = highlightsText.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 10);
      const faqItems: DuplexAutopilotFaqItem[] = faqText.split(/\r?\n/).map(line => {
        const [q, a] = line.split('||').map(s => s.trim());
        return q && a ? { q, a } : null;
      }).filter((x): x is DuplexAutopilotFaqItem => Boolean(x)).slice(0, 15);
      const forbiddenClaims = forbiddenText.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 15);
      const ctaPool: DuplexAutopilotCtaItem[] = ctaText.split(/\r?\n/).map(line => {
        const parts = line.split('|').map(s => s.trim());
        if (!parts[0] || !parts[1]) return null;
        return { label: parts[0], value: parts[1], weight: Math.max(1, Math.min(100, Number(parts[2]) || 1)) };
      }).filter((x): x is DuplexAutopilotCtaItem => Boolean(x)).slice(0, 30);
      const followupScheduleHours = followupHoursText.split(/[,，\s]+/).map(s => Number(s)).filter(n => Number.isFinite(n) && n >= 4 && n <= 336).slice(0, 4);
      const handoffKeywords = handoffKwText.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean).slice(0, 20);

      const payload: DuplexAutopilotPlaybookInput = {
        name: name.trim(),
        businessMode,
        personaName: personaName.trim() || 'Alex',
        personaRole: personaRole.trim() || 'Specialist',
        tone,
        productSummary: productSummary.trim(),
        offerHighlights,
        faqItems,
        forbiddenClaims,
        conversionGoal: conversionGoal.trim(),
        ctaPool,
        icebreakIntentZh: icebreakIntentZh.trim(),
        followupScheduleHours,
        followupIntentZh: followupIntentZh.trim(),
        handoffIntentThreshold: Math.max(30, Math.min(100, Math.round(handoffThreshold))),
        handoffKeywords,
        sendWindowStartHour: Math.max(0, Math.min(23, Math.round(startHour))),
        sendWindowEndHour: Math.max(1, Math.min(24, Math.round(endHour))),
        antiRiskProfile: riskProfile,
        enabled: true,
      };
      if (existing) await api.duplexAutopilotUpdatePlaybook(existing.id, payload);
      else await api.duplexAutopilotCreatePlaybook(payload);
      onSaved();
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={existing ? L('编辑 AI 剧本', 'Edit playbook') : L('新建 AI 剧本', 'Create playbook')}
      desc={L('定义业务人设、知识库、分阶段引流号轮换池与运营商防风控档位。', 'Define persona, knowledge base, rotated CTA pool, and anti-risk profile.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !name.trim()} onClick={() => void submit()}>{busy ? L('保存中…', 'Saving…') : L('保存剧本', 'Save playbook')}</Button>
      </>}
    >
      <div className="ol-stack" style={{ maxHeight: '68vh', overflowY: 'auto', paddingRight: 4 }}>
        {Boolean(error) && <ErrorBox error={error} />}
        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.8fr', gap: 8 }}>
          <Field label={L('剧本名称', 'Playbook name')}>
            <input className="ol-input" value={name} onChange={e => setName(e.target.value)} placeholder={L('例如：美区打粉引流一组', 'e.g. US Lead Gen A')} />
          </Field>
          <Field label={L('业务模式', 'Business mode')}>
            <select className="ol-input" value={businessMode} onChange={e => setBusinessMode(e.target.value as DuplexAutopilotBusinessMode)}>
              <option value="LEAD_GEN">{L('推广打粉引流', 'Lead gen & CTA')}</option>
              <option value="PRODUCT_SALES">{L('产品推销转化', 'Product sales')}</option>
              <option value="FOLLOWUP_NURTURE">{L('老客唤醒跟进', 'Follow-up nurture')}</option>
            </select>
          </Field>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          <Field label={L('AI 英文名', 'Persona name')}><input className="ol-input" value={personaName} onChange={e => setPersonaName(e.target.value)} /></Field>
          <Field label={L('对外身份', 'Persona role')}><input className="ol-input" value={personaRole} onChange={e => setPersonaRole(e.target.value)} /></Field>
          <Field label={L('语气风格', 'Tone')}>
            <select className="ol-input" value={tone} onChange={e => setTone(e.target.value as DuplexAutopilotTone)}>
              <option value="NATURAL">{L('地道美式口语', 'Natural US')}</option>
              <option value="POLITE">{L('礼貌顾问风', 'Polite')}</option>
              <option value="BRIEF">{L('极简直接', 'Brief')}</option>
            </select>
          </Field>
        </div>

        <Field label={L('产品 / 推广业务说明（中文即可，AI 会自动转地道美式英文表达）', 'Offer / business summary')}>
          <textarea className="ol-input" rows={3} value={productSummary} onChange={e => setProductSummary(e.target.value)} />
        </Field>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <Field label={L('核心卖点（每行一条）', 'Highlights (one per line)')}>
            <textarea className="ol-input" rows={3} value={highlightsText} onChange={e => setHighlightsText(e.target.value)} />
          </Field>
          <Field label={L('绝对禁说红线（每行一条，命中自动拦截）', 'Forbidden claims (one per line)')}>
            <textarea className="ol-input" rows={3} value={forbiddenText} onChange={e => setForbiddenText(e.target.value)} />
          </Field>
        </div>

        <Field label={L('引流落地号轮换池（每行：标签 | 联系方式或链接 | 权重；仅在客户回复有意向后按权重分流释放，首条破冰绝不发送）', 'CTA rotation pool (label | value | weight)')}>
          <textarea className="ol-input oc-mono" rows={3} value={ctaText} onChange={e => setCtaText(e.target.value)} placeholder={'WhatsApp 1 | +1-415-555-0101 | 1\nTelegram 1 | @sales_team_1 | 1'} />
        </Field>

        <Field label={L('常见问答 FAQ（每行：问题 || 标准回答）', 'FAQ (question || answer per line)')}>
          <textarea className="ol-input" rows={3} value={faqText} onChange={e => setFaqText(e.target.value)} placeholder="How much is it? || Starts at $49/mo with a quick free trial." />
        </Field>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <Field label={L('首轮破冰意图（中文）', 'Icebreak intent')}>
            <textarea className="ol-input" rows={2} value={icebreakIntentZh} onChange={e => setIcebreakIntentZh(e.target.value)} />
          </Field>
          <Field label={L('沉默追发意图（中文）', 'Follow-up intent')}>
            <textarea className="ol-input" rows={2} value={followupIntentZh} onChange={e => setFollowupIntentZh(e.target.value)} />
          </Field>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 0.8fr 0.7fr 0.7fr 0.9fr', gap: 8 }}>
          <Field label={L('追发间隔（小时，逗号分隔）', 'Follow-up hours')}>
            <input className="ol-input oc-mono" value={followupHoursText} onChange={e => setFollowupHoursText(e.target.value)} placeholder="24, 72" />
          </Field>
          <Field label={L('转人工意向分', 'Handoff ≥')}>
            <input className="ol-input oc-mono" type="number" min={30} max={100} value={handoffThreshold} onChange={e => setHandoffThreshold(Number(e.target.value) || 80)} />
          </Field>
          <Field label={L('美区起始时', 'Start hr')}>
            <input className="ol-input oc-mono" type="number" min={0} max={23} value={startHour} onChange={e => setStartHour(Number(e.target.value) || 9)} />
          </Field>
          <Field label={L('美区截止时', 'End hr')}>
            <input className="ol-input oc-mono" type="number" min={1} max={24} value={endHour} onChange={e => setEndHour(Number(e.target.value) || 20)} />
          </Field>
          <Field label={L('防风控档位', 'Anti-risk')}>
            <select className="ol-input" value={riskProfile} onChange={e => setRiskProfile(e.target.value as DuplexAutopilotRiskProfile)}>
              <option value="CONSERVATIVE">{L('保守稳号', 'Conservative')}</option>
              <option value="BALANCED">{L('均衡推荐', 'Balanced')}</option>
            </select>
          </Field>
        </div>

        <Field label={L('转人工关键词（逗号分隔，命中立即转人工并推送 TG）', 'Handoff keywords')}>
          <input className="ol-input" value={handoffKwText} onChange={e => setHandoffKwText(e.target.value)} placeholder="call me, invoice, wholesale, scam, lawyer" />
        </Field>
        <Field label={L('最终转化目标描述', 'Conversion goal')}>
          <input className="ol-input" value={conversionGoal} onChange={e => setConversionGoal(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function CreateCampaignModal({ playbooks, lines, onClose, onCreated }: {
  playbooks: DuplexAutopilotPlaybook[];
  lines: DuplexAutopilotLineConfig[];
  onClose: () => void;
  onCreated: (c: DuplexAutopilotCampaign) => void;
}) {
  const [name, setName] = useState('');
  const [playbookId, setPlaybookId] = useState(playbooks[0]?.id ?? '');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(lines.filter(l => l.upstreamOnline).slice(0, 20).map(l => l.leaseId)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const created = await api.duplexAutopilotCreateCampaign({
        name: name.trim(),
        playbookId,
        leaseIds: [...picked],
        startImmediately: false,
      });
      onCreated(created);
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L('新建主动打粉 / 推销任务', 'New outreach campaign')}
      desc={L('所选号码将自动切换为 7×24 全自动托管模式并绑定该剧本；创建完成后即可导入客户名单并启动。', 'Selected lines will automatically enter 7x24 Autopilot mode.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !name.trim() || !playbookId || picked.size === 0} onClick={() => void submit()}>
          {busy ? L('创建中…', 'Creating…') : L(`创建任务（绑定 ${picked.size} 个号）`, `Create (${picked.size} lines)`)}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('任务名称', 'Campaign name')}>
          <input className="ol-input" value={name} onChange={e => setName(e.target.value)} placeholder={L('例如：12月美西打粉第一批', 'e.g. Dec West Coast Batch 1')} autoFocus />
        </Field>
        <Field label={L('选用剧本', 'Playbook')}>
          <select className="ol-input" value={playbookId} onChange={e => setPlaybookId(e.target.value)}>
            {playbooks.map(pb => <option key={pb.id} value={pb.id}>{pb.name} ({MODE_LABEL[pb.businessMode]})</option>)}
          </select>
        </Field>
        <Field label={L(`参与轮询发信的号码池（已选 ${picked.size} / ${lines.length}）`, `Rotating line pool (${picked.size} / ${lines.length})`)}>
          <div className="ol-row" style={{ gap: 8, marginBottom: 6 }}>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set(lines.filter(l => l.upstreamOnline).map(l => l.leaseId)))}>{L('全选在线号', 'All online')}</Button>
            <Button size="sm" variant="quiet" onClick={() => setPicked(new Set())}>{L('清空', 'Clear')}</Button>
          </div>
          <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--oc-line)', borderRadius: 8, padding: 8 }}>
            {lines.map(l => (
              <label key={l.leaseId} className="ol-row" style={{ gap: 8, padding: '4px 2px', cursor: 'pointer', fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={picked.has(l.leaseId)}
                  onChange={e => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(l.leaseId); else next.delete(l.leaseId);
                    setPicked(next);
                  }}
                />
                <span className="oc-mono">{formatPhone(l.phoneNumber)}</span>
                <span className="ol-muted">{l.memberName}{!l.upstreamOnline ? ' (离线)' : ''}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  );
}

function ImportLeadsModal({ campaign, onClose, onImported }: {
  campaign: DuplexAutopilotCampaign;
  onClose: () => void;
  onImported: (res: DuplexAutopilotLeadsImportResult) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const parsed = useMemo(() => {
    const out: Array<{ peer: string; leadName?: string; leadNote?: string }> = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(/[\t,，;；]+/).map(s => s.trim());
      if (!parts[0]) continue;
      out.push({
        peer: parts[0],
        ...(parts[1] ? { leadName: parts[1] } : {}),
        ...(parts[2] ? { leadNote: parts[2] } : {}),
      });
    }
    return out.slice(0, 10000);
  }, [text]);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.duplexAutopilotImportLeads(campaign.id, { leads: parsed });
      onImported(res);
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L(`导入名单 → ${campaign.name}`, `Import leads → ${campaign.name}`)}
      desc={L('单次支持最多 10,000 条美国号码（每行：号码,姓名,备注，后两项选填）。入库时自动去重、识别美区时区并过滤团队全局退订黑名单。', 'Paste up to 10,000 US numbers (phone, name, note). Auto-dedupes, tags US timezones, and filters DNC.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !parsed.length} onClick={() => void submit()}>
          {busy ? L('正在导入…', 'Importing…') : L(`确认导入 ${parsed.length} 条`, `Import ${parsed.length}`)}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('粘贴客户名单（支持直接从 Excel 复制）', 'Paste lead list')}>
          <textarea
            className="ol-input oc-mono"
            rows={8}
            value={text}
            onChange={e => setText(e.target.value)}
            placeholder={'+14155550101,John,Shopify seller\n2065550199,Sarah\n3105550142'}
            autoFocus
          />
        </Field>
      </div>
    </Modal>
  );
}

function AddDncModal({ onClose, onAdded }: { onClose: () => void; onAdded: (cnt: number) => void }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState('MANUAL_DNC');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const peers = text.split(/[\r\n,，;；\t]+/).map(s => s.trim()).filter(Boolean).slice(0, 1000);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.duplexAutopilotAddDnc(peers, reason);
      onAdded(res.added);
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L('批量添加团队全局黑名单', 'Add team DNC numbers')}
      desc={L('加入后，团队下全部号码将永久禁止向这些客户自动发送任何消息。', 'Blocks all team numbers from contacting these numbers.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !peers.length} onClick={() => void submit()}>{L(`加入黑名单 (${peers.length})`, `Add (${peers.length})`)}</Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('美国号码列表（换行或逗号分隔）', 'US numbers')}>
          <textarea className="ol-input oc-mono" rows={5} value={text} onChange={e => setText(e.target.value)} placeholder="+14155550101" autoFocus />
        </Field>
        <Field label={L('备注原因', 'Reason')}>
          <input className="ol-input" value={reason} onChange={e => setReason(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
