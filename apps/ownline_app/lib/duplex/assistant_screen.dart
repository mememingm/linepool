import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import 'bulk_reply_screen.dart';
import 'chat_screen.dart';
import 'copilot_ui.dart';
import 'd3_motion.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'review_deck_screen.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';

// ============================================================================
// Lead Intent Triage Helper (High-Intent Priority & Low-Intent Auto-Exclusion)
// ============================================================================

final _kDeclineRe = RegExp(
  r"\b(not interested|no thanks|no thank you|wrong number|don'?t text|do not text|leave me alone|remove me|take me off|unsubscribe|stop texting)\b",
  caseSensitive: false,
);
final _kPositiveRe = RegExp(
  r'\b(interested|price|pricing|cost|how much|quote|details|more info|tell me more|yes|sure|sounds good|available|free|schedule|call|meet|demo|tomorrow|today|week|am|pm)\b|\?',
  caseSensitive: false,
);

/// Classifies a thread into `'HOT'` (high intent / active engagement), `'NORMAL'`, or `'LOW'` (declined / opt-out / risk / non-replyable).
String dxClassifyLead(DxStore s, DxThread th) {
  if (!th.canReply || th.stopped) return 'LOW';
  final summary = s.cachedCopilotSummary(th);
  if (summary != null && summary.model != 'l0-outbound-only') {
    if (const {'RISK_SUSPECT', 'OTP', 'MARKETING', 'SYSTEM_NOTICE'}.contains(summary.category)) {
      return 'LOW';
    }
  }
  final inboundTexts = [for (final m in th.messages) if (!m.isOut && m.text.trim().isNotEmpty) m.text.trim()];
  final latestIn = inboundTexts.isNotEmpty
      ? inboundTexts.last
      : (th.lastDirection == 'IN' ? th.preview(zh: false) : '');
  if (latestIn.isNotEmpty && _kDeclineRe.hasMatch(latestIn)) return 'LOW';

  final hasInbound = th.lastDirection == 'IN' || inboundTexts.isNotEmpty || (summary != null && summary.model != 'l0-outbound-only' && summary.category == 'HUMAN');
  if (!hasInbound) return 'NORMAL';
  final multiReply = inboundTexts.length >= 2;
  if (multiReply ||
      (summary != null && summary.category == 'HUMAN' && (summary.needsReply || summary.checkHints.isNotEmpty)) ||
      (latestIn.isNotEmpty && _kPositiveRe.hasMatch(latestIn))) {
    return 'HOT';
  }
  return 'NORMAL';
}

// ============================================================================
// Tab 1: Bird AI Assistant Hub — Clean Scannable Hub + Manus Full-Page Tools
// ============================================================================

class DxAssistantScreen extends StatefulWidget {
  const DxAssistantScreen({super.key, required this.store, this.onOpenSkyDial});
  final DxStore store;
  final VoidCallback? onOpenSkyDial;
  @override
  State<DxAssistantScreen> createState() => _DxAssistantScreenState();
}

class _DxAssistantScreenState extends State<DxAssistantScreen> {
  late final Listenable _merged = Listenable.merge([widget.store.inboxVersion, widget.store.activeThreadVersion, widget.store.linesVersion]);
  final _loadingThreads = <String>{};
  int _feedTab = 1; // 0=高意向, 1=待回复, 2=已发未回
  String? _expandedPeer;
  bool _showAllHot = false;
  bool _showAllWaiting = false;
  bool _showAllAwaiting = false;
  Timer? _jobPollTimer;
  String? _lastJobsLeaseId;

  @override
  void initState() {
    super.initState();
    final line = widget.store.activeLineOrNull;
    if (line != null && line.threads.any((t) => dxClassifyLead(widget.store, t) == 'HOT')) {
      _feedTab = 0;
    }
    _syncBatchJobsIfNeeded();
    _jobPollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      final line = widget.store.activeLineOrNull;
      if (!mounted || line == null) return;
      final jobs = widget.store.batchJobsForLease(line.id);
      if (jobs.any((j) => j.status == 'RUNNING')) {
        unawaited(widget.store.refreshBatchJobs(line.id));
      }
    });
  }

  @override
  void dispose() {
    _jobPollTimer?.cancel();
    super.dispose();
  }

  void _syncBatchJobsIfNeeded() {
    final line = widget.store.activeLineOrNull;
    if (line != null && _lastJobsLeaseId != line.id) {
      _lastJobsLeaseId = line.id;
      unawaited(widget.store.refreshBatchJobs(line.id));
    }
  }

  Future<void> _summarizeOne(DxThread th) async {
    if (_loadingThreads.contains(th.peer)) return;
    HapticFeedback.selectionClick();
    setState(() => _loadingThreads.add(th.peer));
    try {
      await widget.store.summarizeThread(th, force: true);
    } catch (e) {
      if (mounted) DxToast.show(dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _loadingThreads.remove(th.peer));
    }
  }

  void _openChat(DxThread th) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(context, DxZoomRoute<void>(backdropColor: widget.store.skyPalette.top, builder: (_) => DxChatScreen(store: widget.store, thread: th)));
  }

  void _sendQuickSuggested(DxThread th, String draftEn) {
    HapticFeedback.mediumImpact();
    final msg = widget.store.sendMessage(
      th,
      draftEn,
      onError: (err) {
        if (mounted) DxToast.show(err);
      },
    );
    if (msg != null) {
      widget.store.markThreadRead(th);
      DxToast.show(widget.store.zh ? '已提交至 PC 通道发送给 ${th.name(true)}' : 'Sending to ${th.name(false)}');
    }
  }

  void _openBatchWizard(DxStore s, DxColors c, {Iterable<String> initialPeers = const [], String? initialTemplateKey}) {
    final line = s.activeLineOrNull;
    if (line == null || !line.canSend) {
      HapticFeedback.selectionClick();
      DxToast.show(s.zh ? '请先开通或切换至支持发信的双向美国号码' : 'Switch to an active two-way line first');
      return;
    }
    HapticFeedback.selectionClick();
    dxPushRoute<void>(
      context,
      DxSlideRoute<void>(
        builder: (_) => _DxBatchWizardPage(
          store: s,
          colors: c,
          initialPeers: initialPeers,
          initialTemplateKey: initialTemplateKey,
        ),
      ),
    );
  }

  void _openBulkReply(DxStore s, DxColors c, List<DxThread> threads) {
    final sendable = [
      for (final th in threads)
        if (s.lineForLease(th.leaseId)?.canSend == true && th.canReply && !th.stopped) th,
    ];
    if (sendable.isEmpty) {
      HapticFeedback.selectionClick();
      DxToast.show(s.zh ? '请先切换至支持发信的有效线路且有可回复对话' : 'Switch to an active send-enabled line with replyable threads');
      return;
    }
    HapticFeedback.mediumImpact();
    dxPushRoute<void>(
      context,
      DxSlideRoute<void>(builder: (_) => DxBulkReplyScreen(store: s, colors: c, threads: sendable)),
    );
  }

  void _openReviewDeck(DxStore s, List<DxThread> threads) {
    final sendable = [
      for (final th in threads)
        if (s.lineForLease(th.leaseId)?.canSend == true && th.canReply && !th.stopped) th,
    ];
    if (sendable.isEmpty) {
      HapticFeedback.selectionClick();
      DxToast.show(s.zh ? '请先切换至支持发信的有效线路且有可回复对话' : 'Switch to an active send-enabled line with replyable threads');
      return;
    }
    HapticFeedback.mediumImpact();
    dxPushRoute<void>(
      context,
      DxSlideRoute<void>(transparentContent: true, builder: (_) => DxReviewDeckScreen(store: s, threads: sendable)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _merged,
      builder: (context, _) {
        final s = widget.store;
        final c = DxColors.of(s.skyPalette.isLightUi);
        final zh = s.zh;
        final line = s.activeLineOrNull;
        final bot = MediaQuery.viewPaddingOf(context).bottom;
        if (line != null && _lastJobsLeaseId != line.id) {
          _lastJobsLeaseId = line.id;
          unawaited(s.refreshBatchJobs(line.id));
        }
        final activeJobs = line == null
            ? const <DxBatchJobDto>[]
            : s.batchJobsForLease(line.id).where((j) => j.isActive).toList();

        final threads = line?.threads ?? const <DxThread>[];
        final tierByPeer = <String, String>{for (final t in threads) t.peer: dxClassifyLead(s, t)};
        int tierRank(DxThread t) => switch (tierByPeer[t.peer]) { 'HOT' => 0, 'NORMAL' => 1, _ => 2 };
        final hotLeads = threads.where((t) => tierByPeer[t.peer] == 'HOT').toList();
        final waiting = threads.where((t) => t.canReply && !t.stopped && (t.unread || t.lastDirection == 'IN')).toList()
          ..sort((a, b) => tierRank(a).compareTo(tierRank(b)));
        final awaitingReply = threads.where((t) => t.canReply && !t.stopped && !t.unread && t.lastDirection == 'OUT').toList()
          ..sort((a, b) => tierRank(a).compareTo(tierRank(b)));
        final now = DateTime.now();
        final stale24h = awaitingReply.where((t) => t.lastAt != null && now.difference(t.lastAt!).inHours >= 24).toList();
        final eligibleFollowUp = awaitingReply.where((t) => tierByPeer[t.peer] != 'LOW').toList();
        final excludedFollowUpCount = awaitingReply.length - eligibleFollowUp.length;

        return SafeArea(
          bottom: false,
          child: ListView(
            physics: const BouncingScrollPhysics(),
            padding: EdgeInsets.fromLTRB(16, 12, 16, DxSpace.dockScrollBottom(bot)),
            children: [
              // 顶部小鸟概况卡（触达漏斗仪表盘）
              Container(
                padding: const EdgeInsets.all(18),
                decoration: dxBox(c.glassStrong, r: 18),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
                    DxBirdAvatar(size: 42, borderColor: c.rimStrong, borderWidth: 1.0),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          Text(zh ? '小鸟助手' : 'Bird Assistant', style: DxType.title(c.ink)),
                          if (line != null) ...[
                            const SizedBox(width: 8),
                            Text('·${line.tail}', style: DxType.meta(c.inkMuted, mono: true)),
                          ],
                        ]),
                        const SizedBox(height: 2),
                        Text(
                          zh ? '主动群发触达 · AI 中译英 · 人工确认发出' : 'Group outreach · AI drafts · Human reviewed',
                          style: DxType.meta(c.inkMuted),
                        ),
                      ]),
                    ),
                    DxPress(
                      scale: 0.95,
                      onTap: () {
                        HapticFeedback.selectionClick();
                        s.setAiSemiAuto(!s.aiSemiAuto);
                        DxToast.show(s.aiSemiAuto
                            ? (zh ? '已开启 AI 自动模式' : 'AI Auto enabled')
                            : (zh ? '已切至手动模式' : 'Manual mode enabled'));
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: dxBox(s.aiSemiAuto ? c.focalBg : c.glassLight, r: DxRadius.pill),
                        child: Text(
                          s.aiSemiAuto ? (zh ? 'AI 自动' : 'AI Auto') : (zh ? '手动' : 'Manual'),
                          style: DxType.meta(s.aiSemiAuto ? c.focalInk : c.inkMuted, semi: true),
                        ),
                      ),
                    ),
                  ]),
                  const SizedBox(height: 16),
                  Container(height: 1, color: c.divider),
                  const SizedBox(height: 14),
                  Row(children: [
                    _metric(
                      c,
                      zh ? '高意向' : 'Hot Leads',
                      '${hotLeads.length}',
                      hotLeads.isNotEmpty ? c.green : c.ink,
                      onTap: () => setState(() => _feedTab = 0),
                    ),
                    _vDiv(c),
                    _metric(
                      c,
                      zh ? '待回复' : 'To Reply',
                      '${waiting.length}',
                      waiting.isNotEmpty ? c.amber : c.ink,
                      onTap: () => setState(() => _feedTab = 1),
                    ),
                    _vDiv(c),
                    _metric(
                      c,
                      zh ? '已发未回' : 'Awaiting',
                      '${awaitingReply.length}',
                      awaitingReply.isNotEmpty ? c.accent : c.ink,
                      onTap: () => setState(() => _feedTab = 2),
                    ),
                    _vDiv(c),
                    _metric(c, zh ? '剩额度' : 'Quota', line == null ? '—' : '${line.quotaRem}', c.green),
                  ]),
                ]),
              ),

              const SizedBox(height: 12),

              if (activeJobs.isNotEmpty) ...[
                for (final job in activeJobs) _buildActiveJobBanner(s, c, zh, job),
                const SizedBox(height: 2),
              ],

              // Manus 风格独立工具入口
              Container(
                decoration: dxBox(c.listSurface, r: 18),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _toolRow(
                    c,
                    icon: Icons.campaign_outlined,
                    title: zh ? '群发与批量触达' : 'Group Send & Outreach',
                    subtitle: zh ? '支持 1~1000 人云端队列锁屏自动发 · 统一文案或 AI 起草 · 可附彩信' : 'Cloud queue up to 1,000 recipients · Direct or AI drafts · MMS ready',
                    onTap: () => _openBatchWizard(s, c),
                  ),
                  if (waiting.isNotEmpty) ...[
                    DxHairline(color: c.divider, left: 54, right: 16),
                    _toolRow(
                      c,
                      icon: Icons.auto_awesome_outlined,
                      title: zh ? 'AI 群回复 (${waiting.length})' : 'AI Bulk Reply (${waiting.length})',
                      subtitle: zh ? '一句话定方针 · AI 按各自回复分桶起草 · 抽检后云端后台群发' : 'One strategy · AI triages & drafts tailored replies · Cloud dispatch',
                      onTap: () => _openBulkReply(s, c, waiting),
                    ),
                    DxHairline(color: c.divider, left: 54, right: 16),
                    _toolRow(
                      c,
                      icon: Icons.style_outlined,
                      title: zh ? '连刷批阅待回复 (${waiting.length})' : 'Swipe Review Deck (${waiting.length})',
                      subtitle: zh ? '全屏卡片堆 · 左右滑动切换 · 底部跳过 / 换句 / 发出' : 'Card stack · Swipe to browse · Skip, cycle or send below',
                      onTap: () => _openReviewDeck(s, waiting),
                    ),
                  ],
                ]),
              ),

              const SizedBox(height: 16),

              // 漏斗三标签：高意向线索（优先） vs 待回复 vs 已发未回
              dxSegmentedToggle(
                c,
                expand: true,
                labels: [
                  zh ? '高意向 (${hotLeads.length})' : 'Hot (${hotLeads.length})',
                  zh ? '待回复 (${waiting.length})' : 'Reply (${waiting.length})',
                  zh ? '已发未回 (${awaitingReply.length})' : 'Sent (${awaitingReply.length})',
                ],
                active: _feedTab,
                onChanged: (i) => setState(() {
                  _feedTab = i;
                  _expandedPeer = null;
                }),
              ),

              const SizedBox(height: 12),

              if (line == null)
                dxEmptyBox(
                  c,
                  zh ? '暂无可用美国号码' : 'No active US line',
                  subtitle: zh ? '请先在「号码」页开通或切换线路' : 'Activate or select a line in the Numbers tab',
                  icon: Icons.sim_card_outlined,
                )
              else
                RepaintBoundary(
                  child: AnimatedSwitcher(
                    duration: const Duration(milliseconds: 160),
                    switchInCurve: Curves.easeOutCubic,
                    switchOutCurve: Curves.easeInCubic,
                    layoutBuilder: (cur, prev) => Stack(
                      alignment: Alignment.topCenter,
                      children: [...prev, ?cur],
                    ),
                    child: KeyedSubtree(
                      key: ValueKey<int>(_feedTab),
                      child: switch (_feedTab) {
                        0 => _buildHotLeadsFeed(s, c, zh, line, hotLeads, waiting.length),
                        1 => _buildWaitingFeed(s, c, zh, line, waiting, awaitingReply.length, tierByPeer),
                        _ => _buildAwaitingFeed(s, c, zh, line, awaitingReply, stale24h, eligibleFollowUp, excludedFollowUpCount),
                      },
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildActiveJobBanner(DxStore s, DxColors c, bool zh, DxBatchJobDto job) {
    final paused = job.status == 'PAUSED';
    final col = paused ? c.amber : c.accent;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: dxBox(c.glassStrong, r: 16, border: col.withValues(alpha: 0.4)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: col, shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '${job.title.isNotEmpty ? job.title : (zh ? '云端群发任务' : 'Cloud Batch Job')} · ${paused ? (zh ? '已暂停' : 'Paused') : (zh ? '云端后台发送中' : 'Running')}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DxType.sub(c.ink, semi: true),
            ),
          ),
          const SizedBox(width: 8),
          Text('${job.doneCount}/${job.totalCount}', style: DxType.meta(col, semi: true, mono: true)),
        ]),
        const SizedBox(height: 8),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: job.progress,
            minHeight: 5,
            backgroundColor: c.glassLight,
            valueColor: AlwaysStoppedAnimation(col),
          ),
        ),
        const SizedBox(height: 8),
        Row(children: [
          Expanded(
            child: Text(
              zh
                  ? '已发 ${job.sentCount} · 待发 ${job.pendingCount}${job.skippedCount > 0 ? ' · 跳过 ${job.skippedCount}' : ''}${job.failedCount > 0 ? ' · 失败 ${job.failedCount}' : ''}'
                  : 'Sent ${job.sentCount} · Queued ${job.pendingCount}',
              style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
            ),
          ),
          DxPress(
            scale: 0.94,
            onTap: () async {
              HapticFeedback.selectionClick();
              try {
                if (paused) {
                  await s.resumeBatchJob(job.leaseId, job.id);
                } else {
                  await s.pauseBatchJob(job.leaseId, job.id);
                }
              } catch (e) {
                if (mounted) DxToast.show(dxErrorText(e, zh: zh));
              }
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: dxBox(c.glassLight, r: 8, border: c.rim),
              child: Text(paused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause'), style: DxType.meta(c.ink, semi: true).copyWith(fontSize: 11.5)),
            ),
          ),
          const SizedBox(width: 6),
          DxPress(
            scale: 0.94,
            onTap: () async {
              HapticFeedback.mediumImpact();
              try {
                await s.cancelBatchJob(job.leaseId, job.id);
              } catch (e) {
                if (mounted) DxToast.show(dxErrorText(e, zh: zh));
              }
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: dxBox(c.redBg, r: 8),
              child: Text(zh ? '终止' : 'Stop', style: DxType.meta(c.red, semi: true).copyWith(fontSize: 11.5)),
            ),
          ),
        ]),
      ]),
    );
  }

  Widget _buildHotLeadsFeed(DxStore s, DxColors c, bool zh, DxLine line, List<DxThread> hotLeads, int waitingCount) {
    if (hotLeads.isEmpty) {
      return Container(
        padding: const EdgeInsets.all(20),
        decoration: dxBox(c.listSurface, r: 18),
        child: Column(children: [
          Icon(Icons.local_fire_department_outlined, size: 28, color: c.inkMuted),
          const SizedBox(height: 10),
          Text(
            zh ? '暂未识别到高意向 / 高回复线索' : 'No high-intent leads yet',
            textAlign: TextAlign.center,
            style: DxType.sub(c.ink, semi: true),
          ),
          const SizedBox(height: 4),
          Text(
            zh ? '客户询价、约时间、主动提问或多次互动后会自动归集到这里并置顶优先处理' : 'Inquiries, scheduling requests, and multi-turn replies automatically surface here',
            textAlign: TextAlign.center,
            style: DxType.meta(c.inkMuted),
          ),
          if (waitingCount > 0) ...[
            const SizedBox(height: 14),
            DxPress(
              scale: 0.96,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() => _feedTab = 1);
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                decoration: dxBox(c.glassLight, r: DxRadius.pill, border: c.rim),
                child: Text(zh ? '查看全部待回复 ($waitingCount)' : 'View To Reply ($waitingCount)', style: DxType.meta(c.inkSoft, semi: true)),
              ),
            ),
          ],
        ]),
      );
    }

    final visibleCount = _showAllHot ? hotLeads.length : (hotLeads.length > 8 ? 8 : hotLeads.length);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: dxBox(c.listSurface, r: 16),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                zh ? '已收集 ${hotLeads.length} 位高意向 / 活跃回复线索' : '${hotLeads.length} high-intent leads collected',
                style: DxType.sub(c.ink, semi: true),
              ),
              const SizedBox(height: 2),
              Text(
                zh ? '优先跟进高转化人群 · 已自动剔除低意向与退订号码' : 'Prioritized for conversion · Declines & STOP excluded',
                style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
              ),
            ]),
          ),
          if (line.canSend) ...[
            const SizedBox(width: 8),
            DxPress(
              scale: 0.95,
              onTap: () => _openBulkReply(s, c, hotLeads),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: dxBox(c.focalBg, r: DxRadius.pill),
                child: Text(zh ? '群回高意向' : 'Bulk Reply', style: DxType.meta(c.focalInk, semi: true)),
              ),
            ),
          ],
        ]),
      ),
      const SizedBox(height: 10),
      Container(
        decoration: dxBox(c.listSurface, r: 18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (int i = 0; i < visibleCount; i++) ...[
            if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
            _buildCompactWaitingRow(s, c, zh, line, hotLeads[i], leadTier: 'HOT'),
          ],
        ]),
      ),
      if (hotLeads.length > 8) ...[
        const SizedBox(height: 10),
        DxPress(
          scale: 0.98,
          onTap: () {
            HapticFeedback.selectionClick();
            setState(() => _showAllHot = !_showAllHot);
          },
          child: Container(
            height: 40,
            alignment: Alignment.center,
            decoration: dxBox(c.listSurface, r: 12),
            child: Text(
              _showAllHot ? (zh ? '收起线索列表' : 'Show less') : (zh ? '展开全部 ${hotLeads.length} 位高意向线索' : 'Show all ${hotLeads.length} hot leads'),
              style: DxType.meta(c.inkSoft, semi: true),
            ),
          ),
        ),
      ],
    ]);
  }

  Widget _buildWaitingFeed(DxStore s, DxColors c, bool zh, DxLine line, List<DxThread> waiting, int awaitingCount, Map<String, String> tierByPeer) {
    if (waiting.isEmpty) {
      if (awaitingCount > 0) {
        return Container(
          padding: const EdgeInsets.all(20),
          decoration: dxBox(c.listSurface, r: 18),
          child: Column(children: [
            Icon(Icons.hourglass_top_rounded, size: 28, color: c.inkMuted),
            const SizedBox(height: 10),
            Text(
              zh ? '已触达 $awaitingCount 位联系人，等待对方回信' : 'Reached $awaitingCount contacts, awaiting replies',
              textAlign: TextAlign.center,
              style: DxType.sub(c.ink, semi: true),
            ),
            const SizedBox(height: 4),
            Text(
              zh ? '有人回复后会自动浮现到这里并附带 AI 建议' : 'New replies will appear here automatically with AI suggestions',
              textAlign: TextAlign.center,
              style: DxType.meta(c.inkMuted),
            ),
            const SizedBox(height: 14),
            DxPress(
              scale: 0.96,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() => _feedTab = 2);
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                decoration: dxBox(c.glassLight, r: DxRadius.pill, border: c.rim),
                child: Text(
                  zh ? '查看已发未回 ($awaitingCount)' : 'View Awaiting ($awaitingCount)',
                  style: DxType.meta(c.inkSoft, semi: true),
                ),
              ),
            ),
          ]),
        );
      }
      return dxEmptyBox(
        c,
        zh ? '暂无需要处理的待回复对话' : 'No pending replies right now',
        subtitle: zh ? '可直接点上方「群发与批量触达」主动联系新客户' : 'Use Group Send above to reach new contacts',
        icon: Icons.mark_chat_read_outlined,
      );
    }

    final visibleCount = _showAllWaiting ? waiting.length : (waiting.length > 8 ? 8 : waiting.length);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        decoration: dxBox(c.listSurface, r: 18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (int i = 0; i < visibleCount; i++) ...[
            if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
            _buildCompactWaitingRow(s, c, zh, line, waiting[i], leadTier: tierByPeer[waiting[i].peer] ?? 'NORMAL'),
          ],
        ]),
      ),
      if (waiting.length > 8) ...[
        const SizedBox(height: 10),
        DxPress(
          scale: 0.98,
          onTap: () {
            HapticFeedback.selectionClick();
            setState(() => _showAllWaiting = !_showAllWaiting);
          },
          child: Container(
            height: 40,
            alignment: Alignment.center,
            decoration: dxBox(c.listSurface, r: 12),
            child: Text(
              _showAllWaiting
                  ? (zh ? '收起列表' : 'Show less')
                  : (zh ? '展开全部 ${waiting.length} 条待回复' : 'Show all ${waiting.length} pending'),
              style: DxType.meta(c.inkSoft, semi: true),
            ),
          ),
        ),
      ],
    ]);
  }

  Widget _buildCompactWaitingRow(DxStore s, DxColors c, bool zh, DxLine line, DxThread th, {String leadTier = 'NORMAL'}) {
    final summary = s.cachedCopilotSummary(th);
    final loading = _loadingThreads.contains(th.peer);
    final suggested = (summary != null && summary.suggestedReplies.isNotEmpty) ? summary.suggestedReplies.first : null;
    final expanded = _expandedPeer == th.peer;
    final oneLine = (summary != null && summary.summaryZh.isNotEmpty)
        ? summary.summaryZh
        : (th.preview(zh: zh).isEmpty ? (zh ? '[彩信 / 附件]' : '[MMS]') : th.preview(zh: zh));

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      DxPress(
        scale: 0.99,
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _expandedPeer = expanded ? null : th.peer);
          if (!expanded && summary == null && !loading) unawaited(_summarizeOne(th));
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 13),
          child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Flexible(child: Text(th.name(zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true))),
                  if (leadTier == 'HOT') ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                      decoration: dxBox(c.green.withValues(alpha: 0.16), r: 6),
                      child: Text(zh ? '高意向' : 'Hot', style: DxType.meta(c.green, semi: true).copyWith(fontSize: 10)),
                    ),
                  ] else if (leadTier == 'LOW') ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                      decoration: dxBox(c.glassLight, r: 6),
                      child: Text(zh ? '低意向' : 'Low', style: DxType.meta(c.inkMuted, semi: true).copyWith(fontSize: 10)),
                    ),
                  ],
                  if (th.unread) ...[
                    const SizedBox(width: 6),
                    Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: c.accent, shape: BoxShape.circle)),
                  ],
                  const Spacer(),
                  Text(th.time(zh), style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                ]),
                const SizedBox(height: 4),
                Row(children: [
                  if (summary != null && summary.summaryZh.isNotEmpty) ...[
                    const DxBirdAvatar(size: 14),
                    const SizedBox(width: 5),
                  ],
                  Expanded(
                    child: Text(
                      oneLine,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DxType.meta(summary?.category == 'RISK_SUSPECT' ? c.red : c.inkSoft),
                    ),
                  ),
                ]),
              ]),
            ),
            const SizedBox(width: 8),
            Icon(
              expanded ? Icons.keyboard_arrow_up_rounded : Icons.keyboard_arrow_down_rounded,
              size: 19,
              color: c.inkMuted,
            ),
          ]),
        ),
      ),
      if (expanded)
        Padding(
          padding: const EdgeInsets.fromLTRB(15, 0, 15, 14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
              decoration: dxBox(c.glassLight, r: 12),
              child: Text(
                th.preview(zh: zh).isEmpty ? (zh ? '[彩信 / 附件]' : '[MMS]') : th.preview(zh: zh),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: DxType.meta(c.inkSoft),
              ),
            ),
            if (suggested != null) ...[
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
                decoration: dxBox(c.glassLight, r: 12),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(zh ? '建议回复' : 'Suggested reply', style: DxType.meta(c.inkMuted, semi: true).copyWith(fontSize: 11)),
                  const SizedBox(height: 3),
                  Text(suggested.draftEn, style: DxType.meta(c.ink, semi: true)),
                  if (suggested.backTranslationZh.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(suggested.backTranslationZh, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11)),
                  ],
                ]),
              ),
            ],
            const SizedBox(height: 10),
            Row(children: [
              DxPress(
                scale: 0.96,
                onTap: () => _openChat(th),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                  decoration: dxBox(c.glassLight, r: 10),
                  child: Text(zh ? '进对话' : 'Open Chat', style: DxType.meta(c.inkSoft, semi: true)),
                ),
              ),
              const Spacer(),
              if (suggested != null && line.canSend)
                DxPress(
                  scale: 0.96,
                  onTap: () => _sendQuickSuggested(th, suggested.draftEn),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
                    decoration: dxBox(c.focalBg, r: 10),
                    child: Text(zh ? '一键发送' : 'Send Now', style: DxType.meta(c.focalInk, semi: true)),
                  ),
                )
              else
                DxPress(
                  scale: 0.96,
                  onTap: loading ? null : () => _summarizeOne(th),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
                    decoration: dxBox(c.focalBg, r: 10),
                    child: loading
                        ? SizedBox(width: 13, height: 13, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.focalInk))
                        : Text(zh ? '让小鸟起草' : 'Draft Reply', style: DxType.meta(c.focalInk, semi: true)),
                  ),
                ),
            ]),
          ]),
        ),
    ]);
  }

  Widget _buildAwaitingFeed(
    DxStore s,
    DxColors c,
    bool zh,
    DxLine line,
    List<DxThread> awaitingReply,
    List<DxThread> stale24h,
    List<DxThread> eligibleFollowUp,
    int excludedLowCount,
  ) {
    if (awaitingReply.isEmpty) {
      return dxEmptyBox(
        c,
        zh ? '暂无已发未回的对话' : 'No threads awaiting reply',
        subtitle: zh ? '群发或主动联系客户后，暂未回复的名单会聚合在这里' : 'Sent outreach awaiting reply will be grouped here',
        icon: Icons.send_outlined,
      );
    }

    final visibleCount = _showAllAwaiting ? awaitingReply.length : (awaitingReply.length > 8 ? 8 : awaitingReply.length);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      // 批量聚合操作条：100 个未回复也能一键批量跟进（自动剔除低意向/不可回复）
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: dxBox(c.listSurface, r: 16),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                zh ? '共 ${awaitingReply.length} 位暂未回复（可跟进 ${eligibleFollowUp.length} 位）' : '${awaitingReply.length} awaiting (${eligibleFollowUp.length} eligible)',
                style: DxType.sub(c.ink, semi: true),
              ),
              const SizedBox(height: 2),
              Text(
                excludedLowCount > 0
                    ? (zh ? '已自动剔除 $excludedLowCount 位低意向/不可回复联系人' : 'Auto-excluded $excludedLowCount low-intent/blocked')
                    : (stale24h.isNotEmpty
                        ? (zh ? '其中 ${stale24h.length} 位已超 24 小时 · 可一键发起批量跟进' : '${stale24h.length} over 24h · Follow up in one batch')
                        : (zh ? '批量跟进默认跳过退订、风险与低意向人群' : 'Follow-up auto-skips opt-outs & low-intent leads')),
                style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
              ),
            ]),
          ),
          if (line.canSend && eligibleFollowUp.isNotEmpty) ...[
            const SizedBox(width: 10),
            DxPress(
              scale: 0.95,
              onTap: () => _openBatchWizard(
                s,
                c,
                initialPeers: eligibleFollowUp.map((t) => t.peer),
                initialTemplateKey: 'followup',
              ),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 8),
                decoration: dxBox(c.focalBg, r: DxRadius.pill),
                child: Text(zh ? '批量跟进' : 'Follow Up', style: DxType.meta(c.focalInk, semi: true)),
              ),
            ),
          ],
        ]),
      ),
      const SizedBox(height: 10),
      // 极紧凑单行列表
      Container(
        decoration: dxBox(c.listSurface, r: 18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (int i = 0; i < visibleCount; i++) ...[
            if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
            (() {
              final th = awaitingReply[i];
              final preview = th.preview(zh: zh);
              return DxPress(
                scale: 0.99,
                onTap: () => _openChat(th),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 11),
                  child: Row(children: [
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(th.name(zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true)),
                        const SizedBox(height: 2),
                        Text(
                          preview.isEmpty ? (zh ? '已发出 · 等待回复' : 'Sent · Awaiting reply') : preview,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                        ),
                      ]),
                    ),
                    const SizedBox(width: 10),
                    Text(th.time(zh), style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                    const SizedBox(width: 2),
                    Icon(Icons.chevron_right_rounded, size: 17, color: c.inkFaint),
                  ]),
                ),
              );
            })(),
          ],
        ]),
      ),
      if (awaitingReply.length > 8) ...[
        const SizedBox(height: 10),
        DxPress(
          scale: 0.98,
          onTap: () {
            HapticFeedback.selectionClick();
            setState(() => _showAllAwaiting = !_showAllAwaiting);
          },
          child: Container(
            height: 40,
            alignment: Alignment.center,
            decoration: dxBox(c.listSurface, r: 12),
            child: Text(
              _showAllAwaiting
                  ? (zh ? '收起名单' : 'Show less')
                  : (zh ? '展开全部 ${awaitingReply.length} 位已发未回' : 'Show all ${awaitingReply.length} awaiting'),
              style: DxType.meta(c.inkSoft, semi: true),
            ),
          ),
        ),
      ],
    ]);
  }

  Widget _metric(DxColors c, String label, String val, Color valColor, {VoidCallback? onTap}) {
    final child = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(val, style: DxType.title(valColor, mono: true)),
      const SizedBox(height: 2),
      Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11)),
    ]);
    return Expanded(
      child: onTap == null
          ? child
          : DxPress(
              scale: 0.96,
              onTap: () {
                HapticFeedback.selectionClick();
                onTap();
              },
              child: child,
            ),
    );
  }

  Widget _vDiv(DxColors c) => Container(width: 1, height: 26, margin: const EdgeInsets.symmetric(horizontal: 10), color: c.divider);

  Widget _toolRow(DxColors c, {required IconData icon, required String title, required String subtitle, required VoidCallback onTap}) => DxPress(
        scale: 0.99,
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
          child: Row(children: [
            Container(
              width: 34, height: 34, alignment: Alignment.center,
              decoration: dxBox(c.glassLight, r: 10),
              child: Icon(icon, size: 18, color: c.ink),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: DxType.body(c.ink, semi: true)),
                const SizedBox(height: 2),
                Text(subtitle, maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
              ]),
            ),
            const SizedBox(width: 6),
            Icon(Icons.chevron_right_rounded, size: 19, color: c.inkMuted),
          ]),
        ),
      );
}

// ============================================================================
// Manus Full-Page 3-Step Group Send & AI Outreach Wizard
// ============================================================================

class _BatchTarget {
  _BatchTarget({required this.peer, required this.label, this.existingThread});
  final String peer;
  final String label;
  final DxThread? existingThread;
}

class _BatchDraftItem {
  _BatchDraftItem({required this.target, required this.ctrl, this.backZh = '', this.approved = true});
  final _BatchTarget target;
  final TextEditingController ctrl;
  String backZh;
  bool approved;
  /// `review` | `queued` | `sending` | `submitted` | `failed`
  String status = 'review';
  String? error;
}

class _DxBatchWizardPage extends StatefulWidget {
  const _DxBatchWizardPage({
    required this.store,
    required this.colors,
    this.initialPeers = const [],
    this.initialTemplateKey,
  });
  final DxStore store;
  final DxColors colors;
  final Iterable<String> initialPeers;
  final String? initialTemplateKey;
  @override
  State<_DxBatchWizardPage> createState() => _DxBatchWizardPageState();
}

class _DxBatchWizardPageState extends State<_DxBatchWizardPage> {
  int _step = 0; // 0=收件人, 1=编写内容, 2=审核与发送
  int _contentMode = 0; // 0=AI 个性化起草, 1=统一文案直发

  // Step 1: Pasted/manual new US numbers + existing thread picks
  final _pasteCtrl = TextEditingController();
  final List<String> _manualPeers = [];
  final Set<String> _selectedExistingPeers = {};

  // Step 2: Content + optional MMS media (image_text [default priority] | audio [live record/file] | video)
  String? _templateKey;
  final _intentCtrl = TextEditingController();
  final _directCtrl = TextEditingController();
  bool _varyWording = true;
  bool _draftingBatch = false;
  bool _cancelDrafting = false;
  bool _polishingDirect = false;
  int _draftDoneCount = 0;
  int _draftTotalCount = 0;

  String _mediaKind = 'image_text'; // 'image_text' | 'audio' | 'video'
  Uint8List? _mediaBytes;
  String? _mediaName, _mediaType, _mediaBase64;
  int _mediaDurationSec = 0;
  bool _recordingVoice = false;
  bool _voiceRecBusy = false;
  bool _playingVoice = false;
  int _recordSec = 0;
  Timer? _recordTimer;
  void Function(String)? _voicePlayDoneCb;

  // Step 3: Review & server-side cloud send queue
  final List<_BatchDraftItem> _reviewItems = [];
  bool _sendingStarted = false;
  bool _uploadingMms = false;
  DxBatchJobDto? _serverJob;
  Timer? _queueTimer;

  static const _templates = [
    ('outreach', '破冰开场', 'Intro', '礼貌向新客户打招呼，简短介绍自己是负责对接的联系人，询问对方这周是否方便沟通。'),
    ('followup', '温和跟进', 'Follow-up', '礼貌跟进上次沟通的事项，询问对方这周是否方便确认下一步，不要显得催促。'),
    ('schedule', '时间确认', 'Schedule', '温馨提醒已预约的时间，询问是否需要调整，方便随时回复本号码。'),
    ('update', '进度同步', 'Update', '同步最新进展，并礼貌询问对方是否还有需要补充的信息或问题。'),
  ];

  late final String? _leaseId;
  DxLine? get _batchLine => _leaseId == null ? null : widget.store.lineForLease(_leaseId);

  @override
  void initState() {
    super.initState();
    _leaseId = widget.store.activeLineOrNull?.id;
    _selectedExistingPeers.addAll(widget.initialPeers);
    final tpl = _templates.where((t) => t.$1 == widget.initialTemplateKey).firstOrNull ?? _templates.first;
    _templateKey = tpl.$1;
    _intentCtrl.text = tpl.$4;
  }

  @override
  void dispose() {
    _cancelDrafting = true;
    _queueTimer?.cancel();
    _recordTimer?.cancel();
    if (_voicePlayDoneCb != null) {
      Native.removeVoicePlayDoneListener(_voicePlayDoneCb!);
      _voicePlayDoneCb = null;
    }
    if (_recordingVoice) unawaited(Native.cancelVoiceRecord());
    if (_playingVoice) unawaited(Native.stopVoicePlay());
    _pasteCtrl.dispose();
    _intentCtrl.dispose();
    _directCtrl.dispose();
    for (final it in _reviewItems) {
      it.ctrl.dispose();
    }
    super.dispose();
  }

  void _clearReviewItems() {
    _queueTimer?.cancel();
    _queueTimer = null;
    for (final it in _reviewItems) {
      it.ctrl.dispose();
    }
    _reviewItems.clear();
    _sendingStarted = false;
    _uploadingMms = false;
    _serverJob = null;
  }

  void _parseAndAddManualNumbers({bool toastIfEmpty = true}) {
    final raw = _pasteCtrl.text.trim();
    if (raw.isEmpty) {
      if (toastIfEmpty) DxToast.show(widget.store.zh ? '请先输入或粘贴美国号码' : 'Enter or paste US numbers first');
      return;
    }
    final line = _batchLine;
    final parts = raw.split(RegExp(r'[\n,，;；\t]+|\s{2,}'));
    int added = 0, skipped = 0;
    for (final chunk in parts) {
      final token = chunk.trim();
      if (token.isEmpty) continue;
      final norm = dxNormalizeUsPhone(token);
      if (norm == null || (line != null && norm == line.e164)) {
        skipped++;
        continue;
      }
      if (!_manualPeers.contains(norm) && !_selectedExistingPeers.contains(norm)) {
        _manualPeers.add(norm);
        added++;
      }
    }
    if (added > 0) {
      HapticFeedback.selectionClick();
      _pasteCtrl.clear();
      setState(() {});
      DxToast.show(widget.store.zh
          ? '已添加 $added 个号码${skipped > 0 ? '（已忽略 $skipped 条无效号码）' : ''}'
          : 'Added $added numbers');
    } else if (toastIfEmpty) {
      DxToast.show(widget.store.zh ? '未识别到新的有效 10 位美国号码' : 'No new valid 10-digit US numbers found');
    }
  }

  List<_BatchTarget> _collectTargets(DxLine? line) {
    if (line == null) return [];
    final byPeer = <String, _BatchTarget>{};
    final existingMap = <String, DxThread>{
      for (final t in line.threads.where((x) => x.canReply && !x.stopped)) t.peer: t,
    };
    for (final p in _manualPeers) {
      final ex = existingMap[p];
      byPeer[p] = _BatchTarget(peer: p, label: ex?.name(widget.store.zh) ?? dxFormatUsPhone(p), existingThread: ex);
    }
    for (final p in _selectedExistingPeers) {
      final ex = existingMap[p];
      if (ex != null && !byPeer.containsKey(p)) {
        byPeer[p] = _BatchTarget(peer: p, label: ex.name(widget.store.zh), existingThread: ex);
      }
    }
    return byPeer.values.toList();
  }

  bool get _hasMedia => _mediaBase64 != null && _mediaBase64!.isNotEmpty;

  Future<void> _pickPhoto() async {
    final line = _batchLine;
    if (line != null && !line.canMms) {
      DxToast.show(widget.store.zh ? '当前档位暂不支持彩信图片，请先升级至彩信及以上档位' : 'Upgrade to MMS tier or above to attach images');
      return;
    }
    HapticFeedback.selectionClick();
    final res = await Native.pickImage();
    if (!mounted || res == null) return;
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    if (_playingVoice) unawaited(Native.stopVoicePlay());
    setState(() {
      _mediaKind = 'image_text';
      _mediaName = (res['fileName'] as String?) ?? 'photo.jpg';
      _mediaType = (res['contentType'] as String?) ?? 'image/jpeg';
      _mediaBase64 = b64;
      _mediaBytes = base64Decode(b64);
      _mediaDurationSec = 0;
      _playingVoice = false;
    });
  }

  Future<void> _pickAudio() async {
    final line = _batchLine;
    if (line != null && !line.canMmsVoice) {
      DxToast.show(widget.store.zh ? '当前档位暂不支持语音彩信，请先升级至语音彩信或全能档' : 'Upgrade to Voice MMS tier or above to attach audio');
      return;
    }
    HapticFeedback.selectionClick();
    final res = await Native.pickAudio();
    if (!mounted || res == null) return;
    final err = res['error'] as String?;
    if (err != null) {
      DxToast.show(err == 'TOO_LARGE'
          ? (widget.store.zh ? '音频文件不能超过 5 MB' : 'Audio file must be under 5 MB')
          : (widget.store.zh ? '仅支持 MP3 / M4A / OGG / WAV 格式音频' : 'Only MP3 / M4A / OGG / WAV supported'));
      return;
    }
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    if (_playingVoice) unawaited(Native.stopVoicePlay());
    setState(() {
      _mediaKind = 'audio';
      _mediaName = (res['fileName'] as String?) ?? 'audio.m4a';
      _mediaType = (res['contentType'] as String?) ?? 'audio/mp4';
      _mediaBase64 = b64;
      _mediaBytes = base64Decode(b64);
      _mediaDurationSec = (res['durationSec'] as num?)?.toInt() ?? 0;
      _playingVoice = false;
    });
  }

  Future<void> _toggleRecordVoice() async {
    if (_voiceRecBusy) return;
    _voiceRecBusy = true;
    final zh = widget.store.zh;
    final line = _batchLine;
    try {
      if (!_recordingVoice) {
        if (line != null && !line.canMmsVoice) {
          DxToast.show(zh ? '当前档位暂不支持语音彩信，请先升级至语音彩信或全能档' : 'Upgrade to Voice MMS tier or above to record voice');
          return;
        }
        final okMic = await Native.askMic();
        if (!mounted) return;
        if (!okMic) {
          DxToast.show(zh ? '请授予麦克风权限后再录制语音' : 'Microphone permission required');
          return;
        }
        if (_playingVoice) {
          unawaited(Native.stopVoicePlay());
          _playingVoice = false;
        }
        final started = await Native.startVoiceRecord();
        if (!mounted) {
          if (started) unawaited(Native.cancelVoiceRecord());
          return;
        }
        if (!started) {
          DxToast.show(zh ? '无法启动录音，请稍后重试' : 'Could not start recording');
          return;
        }
        HapticFeedback.mediumImpact();
        setState(() {
          _recordingVoice = true;
          _recordSec = 0;
        });
        _recordTimer?.cancel();
        _recordTimer = Timer.periodic(const Duration(seconds: 1), (_) {
          if (!mounted || !_recordingVoice) return;
          setState(() => _recordSec++);
          if (_recordSec >= 59) unawaited(_toggleRecordVoice());
        });
      } else {
        _recordTimer?.cancel();
        _recordTimer = null;
        final recordedSec = _recordSec;
        setState(() => _recordingVoice = false);
        final res = await Native.stopVoiceRecord();
        if (!mounted) return;
        if (res == null) {
          DxToast.show(zh ? '录音时间太短，已取消' : 'Recording too short');
          return;
        }
        final b64 = res['base64'] as String?;
        if (b64 == null || b64.isEmpty) return;
        HapticFeedback.lightImpact();
        setState(() {
          _mediaKind = 'audio';
          _mediaName = (res['fileName'] as String?) ?? 'voice_${DateTime.now().millisecondsSinceEpoch}.m4a';
          _mediaType = (res['contentType'] as String?) ?? 'audio/mp4';
          _mediaBase64 = b64;
          _mediaBytes = base64Decode(b64);
          _mediaDurationSec = ((res['durationSec'] as num?)?.toInt() ?? recordedSec).clamp(1, 60);
          _playingVoice = false;
        });
      }
    } finally {
      _voiceRecBusy = false;
    }
  }

  Future<void> _togglePreviewVoice() async {
    if (_mediaKind != 'audio' || _mediaBase64 == null) return;
    HapticFeedback.selectionClick();
    if (_playingVoice) {
      await Native.stopVoicePlay();
      if (mounted) setState(() => _playingVoice = false);
      return;
    }
    if (_voicePlayDoneCb != null) {
      Native.removeVoicePlayDoneListener(_voicePlayDoneCb!);
    }
    _voicePlayDoneCb = (id) {
      if (id == '__batch_voice__' && mounted) setState(() => _playingVoice = false);
    };
    Native.addVoicePlayDoneListener(_voicePlayDoneCb!);
    final ext = (_mediaName?.contains('.') == true) ? _mediaName!.split('.').last.toLowerCase() : 'm4a';
    final ok = await Native.playVoiceBase64(id: '__batch_voice__', base64: _mediaBase64!, ext: ext);
    if (!mounted) {
      if (ok) unawaited(Native.stopVoicePlay());
      return;
    }
    setState(() => _playingVoice = ok);
  }

  Future<void> _pickVideo() async {
    final line = _batchLine;
    if (line != null && !line.canMms) {
      DxToast.show(widget.store.zh ? '当前档位暂不支持彩信视频，请先升级至彩信及以上档位' : 'Upgrade to MMS tier or above to attach video');
      return;
    }
    HapticFeedback.selectionClick();
    final res = await Native.pickVideo();
    if (!mounted || res == null) return;
    final err = res['error'] as String?;
    if (err != null) {
      DxToast.show(err == 'TOO_LARGE'
          ? (widget.store.zh ? '视频文件不能超过 5 MB（建议发 15 秒内短视频）' : 'Video must be under 5 MB')
          : (widget.store.zh ? '仅支持 MP4 格式视频' : 'Only MP4 video is supported'));
      return;
    }
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    if (_playingVoice) unawaited(Native.stopVoicePlay());
    setState(() {
      _mediaKind = 'video';
      _mediaName = (res['fileName'] as String?) ?? 'video.mp4';
      _mediaType = (res['contentType'] as String?) ?? 'video/mp4';
      _mediaBase64 = b64;
      _mediaBytes = base64Decode(b64);
      _mediaDurationSec = (res['durationSec'] as num?)?.toInt() ?? 0;
      _playingVoice = false;
    });
  }

  void _clearMedia() {
    if (_playingVoice) unawaited(Native.stopVoicePlay());
    setState(() {
      _mediaKind = 'image_text';
      _mediaBytes = null;
      _mediaName = null;
      _mediaType = null;
      _mediaBase64 = null;
      _mediaDurationSec = 0;
      _playingVoice = false;
    });
  }

  Future<void> _polishDirectWithAi() async {
    final text = _directCtrl.text.trim();
    if (text.isEmpty || _polishingDirect) {
      DxToast.show(widget.store.zh ? '请先输入想表达的中文或英文草稿' : 'Enter text to polish first');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.selectionClick();
    setState(() => _polishingDirect = true);
    try {
      final res = await widget.store.draftForPeer('+10000000000', leaseId: _leaseId, intentZh: text, tone: 'NATURAL');
      if (!mounted) return;
      _directCtrl.text = res.draftEn;
      HapticFeedback.lightImpact();
      DxToast.show(widget.store.zh ? '已润色为地道美式英文' : 'Polished to natural English');
    } catch (e) {
      if (mounted) DxToast.show(dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _polishingDirect = false);
    }
  }

  Future<void> _proceedFromStep1() async {
    if (_pasteCtrl.text.trim().isNotEmpty) {
      _parseAndAddManualNumbers(toastIfEmpty: false);
    }
    final targets = _collectTargets(_batchLine);
    if (targets.isEmpty) {
      DxToast.show(widget.store.zh ? '请至少添加或勾选 1 位客户号码' : 'Add or select at least 1 recipient');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.selectionClick();
    setState(() => _step = 1);
  }

  Future<void> _proceedFromStep2() async {
    final zh = widget.store.zh;
    final targets = _collectTargets(_batchLine);
    if (targets.isEmpty) return;
    FocusScope.of(context).unfocus();

    if (_contentMode == 1) {
      final msg = _directCtrl.text.trim();
      if (msg.isEmpty && !_hasMedia) {
        DxToast.show(zh ? '请输入群发内容，或附带图片 / 语音 / 视频附件' : 'Enter message text or attach media');
        return;
      }
      HapticFeedback.selectionClick();
      _clearReviewItems();
      for (final t in targets) {
        _reviewItems.add(_BatchDraftItem(target: t, ctrl: TextEditingController(text: msg), approved: true));
      }
      setState(() => _step = 2);
      return;
    }

    final intent = _intentCtrl.text.trim();
    if (intent.isEmpty) {
      DxToast.show(zh ? '请输入发送意图或选择模板' : 'Enter your message intent');
      return;
    }
    HapticFeedback.selectionClick();
    _clearReviewItems();
    setState(() {
      _draftingBatch = true;
      _cancelDrafting = false;
      _draftDoneCount = 0;
      _draftTotalCount = targets.length;
    });

    const tones = ['NATURAL', 'POLITE', 'BRIEF'];
    for (int i = 0; i < targets.length; i++) {
      if (!mounted || _cancelDrafting) break;
      final target = targets[i];
      final tone = _varyWording ? tones[i % tones.length] : 'NATURAL';
      String draftText = intent;
      String backZh = '';
      try {
        final res = await widget.store.draftForPeer(target.peer, leaseId: _leaseId, intentZh: intent, tone: tone);
        draftText = res.draftEn;
        backZh = res.backTranslationZh;
      } catch (_) {
        backZh = zh ? 'AI 生成暂忙，请手动核对或修改正文' : 'AI busy — edit message manually';
      }
      if (!mounted || _cancelDrafting) break;
      _reviewItems.add(_BatchDraftItem(target: target, ctrl: TextEditingController(text: draftText), backZh: backZh, approved: true));
      setState(() => _draftDoneCount = i + 1);
    }

    if (mounted) {
      if (_cancelDrafting) {
        _clearReviewItems();
        setState(() {
          _draftingBatch = false;
          _cancelDrafting = false;
        });
      } else {
        // Brief spring settle so the user sees the progress bar reach 100% cleanly before advancing.
        await Future<void>.delayed(const Duration(milliseconds: 220));
        if (!mounted) return;
        HapticFeedback.lightImpact();
        setState(() {
          _draftingBatch = false;
          _step = 2;
        });
      }
    }
  }

  Future<void> _startQueuedBatchSend() async {
    final hasMedia = _hasMedia;
    final line = _batchLine;
    if (line == null) {
      DxToast.show(widget.store.zh ? '原线路已移除' : 'The original line is unavailable');
      return;
    }
    final approved = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasMedia)).toList();
    if (approved.isEmpty) {
      DxToast.show(widget.store.zh ? '请至少保留 1 条已勾选的待发消息' : 'Keep at least 1 approved message');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.mediumImpact();

    String? uploadedUrl;
    if (hasMedia) {
      setState(() => _uploadingMms = true);
      try {
        final up = await widget.store.uploadMmsMedia(
          leaseId: line.id,
          fileName: _mediaName ?? (_mediaKind == 'audio' ? 'voice.m4a' : (_mediaKind == 'video' ? 'video.mp4' : 'photo.jpg')),
          contentType: _mediaType ?? (_mediaKind == 'audio' ? 'audio/mp4' : (_mediaKind == 'video' ? 'video/mp4' : 'image/jpeg')),
          dataBase64: _mediaBase64!,
        );
        uploadedUrl = up.url;
        if (_mediaBytes != null) widget.store.api.cacheMediaBytes(up.url, _mediaBytes!);
      } catch (e) {
        if (mounted) {
          setState(() => _uploadingMms = false);
          DxToast.show(dxErrorText(e, zh: widget.store.zh));
        }
        return;
      }
      if (!mounted) return;
    }

    setState(() => _uploadingMms = true);
    try {
      final job = await widget.store.createBatchJob(
        leaseId: line.id,
        kind: 'BROADCAST',
        title: widget.store.zh ? '批量触达 (${approved.length} 人)' : 'Group Send (${approved.length})',
        intervalSec: 3,
        items: [
          for (final it in approved)
            {
              'to': it.target.peer,
              'content': it.ctrl.text.trim(),
              if (uploadedUrl != null) ...{
                'messageKind': 'MMS',
                'mediaType': _mediaKind,
                'mediaUrls': [uploadedUrl],
              },
            },
        ],
      );
      if (!mounted) return;
      setState(() {
        _uploadingMms = false;
        _sendingStarted = true;
        _serverJob = job;
      });
      _startServerJobPoll();
    } catch (e) {
      if (mounted) {
        setState(() => _uploadingMms = false);
        DxToast.show(dxErrorText(e, zh: widget.store.zh));
      }
    }
  }

  void _startServerJobPoll() {
    _queueTimer?.cancel();
    _queueTimer = Timer.periodic(const Duration(seconds: 3), (_) async {
      final line = _batchLine, cur = _serverJob;
      if (!mounted || line == null || cur == null) return;
      final list = await widget.store.refreshBatchJobs(line.id);
      if (!mounted) return;
      final updated = list.where((j) => j.id == cur.id).firstOrNull;
      if (updated != null) {
        setState(() => _serverJob = updated);
        if (!updated.isActive) {
          _queueTimer?.cancel();
          _queueTimer = null;
          unawaited(widget.store.refreshAll(quiet: true));
        }
      }
    });
  }

  void _onBack() {
    if (_uploadingMms) return;
    if (_draftingBatch) {
      HapticFeedback.selectionClick();
      setState(() => _cancelDrafting = true);
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.selectionClick();
    if (_step == 0 || _sendingStarted) {
      Navigator.pop(context);
      return;
    }
    setState(() => _step--);
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store, c = widget.colors, zh = s.zh, line = _batchLine;
    final replyable = (line?.threads ?? const <DxThread>[]).where((t) => t.canReply && !t.stopped).toList();
    final targets = _collectTargets(line);
    final titles = [
      zh ? '选择收件人' : 'Select Recipients',
      zh ? '编写群发内容' : 'Compose Message',
      _sendingStarted ? (zh ? '错峰发送中' : 'Sending Batch') : (zh ? '审核待发清单' : 'Review & Send'),
    ];

    return DxManusPage(
      c: c,
      title: titles[_step],
      canPop: !_draftingBatch && !_uploadingMms,
      onBack: _onBack,
      progress: (_step + 1) / 3.0,
      trailing: Text('${_step + 1} / 3', style: DxType.meta(c.inkMuted, mono: true)),
      body: switch (_step) {
        0 => _buildStep1(c, zh, replyable),
        1 => _buildStep2(c, zh),
        _ => _sendingStarted ? _buildStep3Progress(c, zh) : _buildStep3Review(c, zh),
      },
      bottomBar: _buildBottomBar(c, zh, targets.length),
    );
  }

  Widget _buildStep1(DxColors c, bool zh, List<DxThread> replyable) {
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
      children: [
        Row(children: [
          Text(zh ? '输入或粘贴新客户号码' : 'Paste or enter US numbers', style: DxType.meta(c.inkMuted, semi: true)),
          const Spacer(),
          DxPress(
            onTap: _parseAndAddManualNumbers,
            child: Text(zh ? '识别并加入' : 'Add Numbers', style: DxType.meta(c.accent, semi: true)),
          ),
        ]),
        const SizedBox(height: 8),
        dxManusInput(
          c,
          controller: _pasteCtrl,
          minLines: 2, maxLines: 5, maxLength: 1000,
          keyboardType: TextInputType.multiline,
          onChanged: (_) => setState(() {}),
          hint: zh ? '支持一次粘贴多个美国号码，用换行或逗号分隔\n例：+1 415 555 0100, 2062259901' : 'Paste one or more US numbers separated by commas or new lines',
        ),
        if (_manualPeers.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final peer in _manualPeers)
              Container(
                padding: const EdgeInsets.fromLTRB(12, 6, 8, 6),
                decoration: dxBox(c.card, r: 10),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Text(dxFormatUsPhone(peer), style: DxType.meta(c.ink, semi: true, mono: true)),
                  const SizedBox(width: 6),
                  DxPress(
                    scale: 0.88,
                    onTap: () => setState(() => _manualPeers.remove(peer)),
                    child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted),
                  ),
                ]),
              ),
          ]),
        ],
        const SizedBox(height: 22),
        Row(children: [
          Text(zh ? '已有联系人 (${_selectedExistingPeers.length}/${replyable.length})' : 'Existing Contacts (${_selectedExistingPeers.length})', style: DxType.meta(c.inkMuted, semi: true)),
          const Spacer(),
          if (replyable.isNotEmpty)
            DxPress(
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() {
                  if (_selectedExistingPeers.length == replyable.length) {
                    _selectedExistingPeers.clear();
                  } else {
                    _selectedExistingPeers
                      ..clear()
                      ..addAll(replyable.map((t) => t.peer));
                  }
                });
              },
              child: Text(_selectedExistingPeers.length == replyable.length ? (zh ? '清空' : 'Clear') : (zh ? '全选' : 'Select All'), style: DxType.meta(c.accent, semi: true)),
            ),
        ]),
        const SizedBox(height: 8),
        if (replyable.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 4),
            child: Text(zh ? '暂无历史联系人，可直接在上方粘贴任意美国号码发起群发。' : 'No existing contacts yet — paste any US numbers above.', style: DxType.meta(c.inkFaint)),
          )
        else
          dxManusCard(
            c,
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (int i = 0; i < replyable.length && i < 200; i++) ...[
                if (i > 0) DxHairline(color: c.divider, left: 48, right: 16),
                (() {
                  final th = replyable[i];
                  final sel = _selectedExistingPeers.contains(th.peer);
                  return DxPress(
                    scale: 0.99,
                    onTap: () {
                      HapticFeedback.selectionClick();
                      setState(() {
                        if (!sel) {
                          _selectedExistingPeers.add(th.peer);
                        } else {
                          _selectedExistingPeers.remove(th.peer);
                        }
                      });
                    },
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                      child: Row(children: [
                        dxSelectionBadge(sel, c),
                        const SizedBox(width: 12),
                        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(th.name(zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.body(c.ink, semi: true)),
                          const SizedBox(height: 1),
                          Text(th.displayPeer, style: DxType.meta(c.inkMuted, mono: true)),
                        ])),
                      ]),
                    ),
                  );
                })(),
              ],
            ]),
          ),
      ],
    );
  }

  Widget _buildStep2(DxColors c, bool zh) {
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
      children: [
        dxSegmentedToggle(
          c, expand: true,
          labels: [zh ? 'AI 个性化起草' : 'AI Personalized', zh ? '统一文案群发' : 'Direct Broadcast'],
          active: _contentMode,
          onChanged: (i) => setState(() => _contentMode = i),
        ),
        const SizedBox(height: 18),
        if (_contentMode == 0) ...[
          Text(zh ? '快捷场景模板' : 'Templates', style: DxType.meta(c.inkMuted, semi: true)),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final t in _templates)
              DxPress(
                scale: 0.96,
                onTap: () { HapticFeedback.selectionClick(); setState(() { _templateKey = t.$1; _intentCtrl.text = t.$4; }); },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
                  decoration: dxBox(_templateKey == t.$1 ? c.focalBg : c.card, r: 10),
                  child: Text(zh ? t.$2 : t.$3, style: DxType.meta(_templateKey == t.$1 ? c.focalInk : c.inkSoft, semi: true)),
                ),
              ),
          ]),
          const SizedBox(height: 16),
          Text(zh ? '输入你的中文发送意图' : 'Message intent (Chinese or English)', style: DxType.meta(c.inkMuted, semi: true)),
          const SizedBox(height: 8),
          dxManusInput(
            c,
            controller: _intentCtrl,
            minLines: 4, maxLines: 8, maxLength: 600,
            onChanged: (v) {
              final hit = _templates.where((t) => t.$4 == v.trim()).firstOrNull?.$1;
              if (hit != _templateKey) setState(() => _templateKey = hit);
            },
            hint: zh ? '用中文写下想传达给客户的意思，AI 会为每位客户生成自然英文草稿…' : 'Describe what you want to say…',
          ),
          const SizedBox(height: 14),
          dxManusCard(
            c,
            DxPress(
              scale: 0.99,
              onTap: () { HapticFeedback.selectionClick(); setState(() => _varyWording = !_varyWording); },
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                child: Row(children: [
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(zh ? 'AI 微调语气防雷同' : 'Vary phrasing per recipient', style: DxType.body(c.ink, semi: true)),
                    const SizedBox(height: 2),
                    Text(zh ? '每人措辞略有不同，更像真人沟通且降低风控' : 'Reduces duplicate-content spam risk', style: DxType.meta(c.inkMuted)),
                  ])),
                  const SizedBox(width: 12),
                  dxSelectionBadge(_varyWording, c),
                ]),
              ),
            ),
          ),
        ] else ...[
          Row(children: [
            Text(zh ? '直接输入群发正文' : 'Message text', style: DxType.meta(c.inkMuted, semi: true)),
            const Spacer(),
            DxPress(
              onTap: _polishingDirect ? null : _polishDirectWithAi,
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.auto_awesome_rounded, size: 14, color: c.accent),
                const SizedBox(width: 4),
                Text(_polishingDirect ? (zh ? '润色中…' : 'Polishing…') : (zh ? 'AI 转地道英文' : 'Polish to EN'), style: DxType.meta(c.accent, semi: true)),
              ]),
            ),
          ]),
          const SizedBox(height: 8),
          dxManusInput(
            c,
            controller: _directCtrl,
            minLines: 5, maxLines: 9, maxLength: 800,
            hint: zh ? '输入要群发的英文短信正文（或先写中文再点右上角「AI 转地道英文」）…' : 'Type the message to send to everyone…',
          ),
        ],
        const SizedBox(height: 18),
        Text(zh ? '多媒体附件（选填 · 彩信图片优先，亦支持语音 / 视频）' : 'Media Attachment (Optional · Image, Voice, Video)', style: DxType.meta(c.inkMuted, semi: true)),
        const SizedBox(height: 8),
        if (_recordingVoice)
          dxManusCard(
            c,
            Padding(
              padding: const EdgeInsets.all(14),
              child: Row(children: [
                Container(
                  width: 36, height: 36, alignment: Alignment.center,
                  decoration: BoxDecoration(color: c.redBg, shape: BoxShape.circle),
                  child: Icon(Icons.mic_rounded, size: 19, color: c.red),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(zh ? '正在录制群发语音…' : 'Recording voice note…', style: DxType.sub(c.ink, semi: true)),
                    const SizedBox(height: 2),
                    Text(
                      '00:${_recordSec.toString().padLeft(2, '0')} · ${zh ? '最长 60 秒，录完将群发给本批所有联系人' : 'Max 60s · Sent to all recipients'}',
                      style: DxType.meta(c.red, mono: true),
                    ),
                  ]),
                ),
                DxPress(
                  scale: 0.94,
                  onTap: _toggleRecordVoice,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                    decoration: dxBox(c.focalBg, r: DxRadius.pill),
                    child: Text(zh ? '完成录音' : 'Stop', style: DxType.meta(c.focalInk, semi: true)),
                  ),
                ),
              ]),
            ),
          )
        else if (_hasMedia)
          dxManusCard(
            c,
            Padding(
              padding: const EdgeInsets.all(14),
              child: Row(children: [
                if (_mediaKind == 'image_text' && _mediaBytes != null)
                  ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(_mediaBytes!, width: 48, height: 48, fit: BoxFit.cover))
                else if (_mediaKind == 'audio')
                  DxPress(
                    scale: 0.92,
                    onTap: _togglePreviewVoice,
                    child: Container(
                      width: 44, height: 44, alignment: Alignment.center,
                      decoration: BoxDecoration(color: c.focalBg, shape: BoxShape.circle),
                      child: Icon(_playingVoice ? Icons.stop_rounded : Icons.play_arrow_rounded, size: 22, color: c.focalInk),
                    ),
                  )
                else
                  Container(
                    width: 44, height: 44, alignment: Alignment.center,
                    decoration: dxBox(c.field, r: 10),
                    child: Icon(Icons.videocam_rounded, size: 22, color: c.accent),
                  ),
                const SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(_mediaName ?? 'attachment', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true)),
                  const SizedBox(height: 2),
                  Text(
                    '${((_mediaBytes?.length ?? 0) / 1024).toStringAsFixed(0)} KB'
                    '${_mediaDurationSec > 0 ? ' · ${_mediaDurationSec}s' : ''}'
                    ' · ${switch (_mediaKind) { 'audio' => (zh ? '彩信语音 · 点左侧试听' : 'Voice MMS'), 'video' => (zh ? '彩信视频' : 'Video MMS'), _ => (zh ? '彩信图片' : 'Image MMS') }}',
                    style: DxType.meta(c.inkMuted),
                  ),
                ])),
                DxPress(scale: 0.88, onTap: _clearMedia, child: Icon(Icons.close_rounded, size: 18, color: c.inkMuted)),
              ]),
            ),
          )
        else ...[
          // 1. 彩信图片优先（主入口）
          dxManusCard(
            c,
            DxPress(
              scale: 0.99,
              onTap: _pickPhoto,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Row(children: [
                  Container(width: 36, height: 36, alignment: Alignment.center, decoration: dxBox(c.field, r: 10), child: Icon(Icons.add_photo_alternate_outlined, size: 19, color: c.ink)),
                  const SizedBox(width: 12),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(zh ? '彩信图片（推荐优先）' : 'Attach Photo (Recommended)', style: DxType.sub(c.ink, semi: true)),
                    const SizedBox(height: 2),
                    Text(zh ? '图文并茂，支持产品图 / 名片 / 海报，到达率最高' : 'Best carrier delivery · Product card or flyer', style: DxType.meta(c.inkMuted)),
                  ])),
                  Icon(Icons.chevron_right_rounded, size: 18, color: c.inkMuted),
                ]),
              ),
            ),
          ),
          const SizedBox(height: 8),
          // 2. 语音（现场录制 / 上传音频）与视频（MP4）
          Row(children: [
            Expanded(
              child: dxManusCard(
                c,
                DxPress(
                  scale: 0.97,
                  onTap: _toggleRecordVoice,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
                    child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(Icons.mic_none_rounded, size: 17, color: c.accent),
                      const SizedBox(width: 5),
                      Flexible(child: Text(zh ? '现场录音' : 'Record', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, semi: true))),
                    ]),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: dxManusCard(
                c,
                DxPress(
                  scale: 0.97,
                  onTap: _pickAudio,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
                    child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(Icons.audio_file_outlined, size: 17, color: c.inkSoft),
                      const SizedBox(width: 5),
                      Flexible(child: Text(zh ? '传音频' : 'Audio', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, semi: true))),
                    ]),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: dxManusCard(
                c,
                DxPress(
                  scale: 0.97,
                  onTap: _pickVideo,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 11),
                    child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(Icons.videocam_outlined, size: 17, color: c.inkSoft),
                      const SizedBox(width: 5),
                      Flexible(child: Text(zh ? '传视频' : 'Video', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, semi: true))),
                    ]),
                  ),
                ),
              ),
            ),
          ]),
        ],
      ],
    );
  }

  Widget _buildStep3Review(DxColors c, bool zh) {
    final hasMedia = _hasMedia;
    final approvedCount = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasMedia)).length;
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
      children: [
        Text(
          zh ? '共勾选 $approvedCount / ${_reviewItems.length} 位客户 · 确认后提交云端队列每 3 秒错峰发出，可逐条改字' : '$approvedCount / ${_reviewItems.length} selected · Cloud queue sends every 3s',
          style: DxType.meta(c.inkMuted),
        ),
        if (hasMedia) ...[
          const SizedBox(height: 10),
          dxManusCard(
            c,
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Row(children: [
                if (_mediaKind == 'image_text' && _mediaBytes != null)
                  ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(_mediaBytes!, width: 34, height: 34, fit: BoxFit.cover))
                else
                  Container(
                    width: 34, height: 34, alignment: Alignment.center,
                    decoration: dxBox(c.field, r: 8),
                    child: Icon(_mediaKind == 'audio' ? Icons.graphic_eq_rounded : Icons.videocam_rounded, size: 18, color: c.accent),
                  ),
                const SizedBox(width: 10),
                Expanded(child: Text(
                  '${switch (_mediaKind) { 'audio' => (zh ? '已附带群发语音：' : 'Voice MMS: '), 'video' => (zh ? '已附带群发视频：' : 'Video MMS: '), _ => (zh ? '已附带彩信图片：' : 'MMS attached: ') }}${_mediaName ?? 'media'}',
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkSoft, semi: true),
                )),
              ]),
            ),
          ),
        ],
        const SizedBox(height: 12),
        for (final item in _reviewItems)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Opacity(
              opacity: item.approved ? 1.0 : 0.45,
              child: dxManusCard(
                c,
                Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    DxPress(
                      scale: 0.99,
                      onTap: () => setState(() => item.approved = !item.approved),
                      child: Row(children: [
                        dxSelectionBadge(item.approved, c),
                        const SizedBox(width: 10),
                        Expanded(child: Text(
                          item.target.label == dxFormatUsPhone(item.target.peer)
                              ? dxFormatUsPhone(item.target.peer)
                              : '${item.target.label} · ${dxFormatUsPhone(item.target.peer)}',
                          maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true),
                        )),
                      ]),
                    ),
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      decoration: dxBox(c.field, r: 12),
                      child: TextField(
                        controller: item.ctrl, minLines: 2, maxLines: 5,
                        onChanged: (_) => setState(() {}),
                        style: DxType.sub(c.ink),
                        decoration: InputDecoration(
                          hintText: zh ? '短信正文…' : 'Message text…', hintStyle: DxType.meta(c.inkFaint),
                          border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero,
                        ),
                      ),
                    ),
                    if (item.backZh.isNotEmpty) ...[
                      const SizedBox(height: 7),
                      Text(zh ? '回译：${item.backZh}' : item.backZh, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                    ],
                  ]),
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildStep3Progress(DxColors c, bool zh) {
    final job = _serverJob;
    if (job == null) return const SizedBox.shrink();
    final paused = job.status == 'PAUSED';
    final col = !job.isActive ? (job.status == 'CANCELLED' ? c.inkMuted : c.green) : (paused ? c.amber : c.accent);
    final line = _batchLine;

    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
      children: [
        dxManusCard(
          c,
          Padding(
            padding: const EdgeInsets.all(18),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Container(width: 9, height: 9, decoration: BoxDecoration(color: col, shape: BoxShape.circle)),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    switch (job.status) {
                      'RUNNING' => zh ? '云端队列错峰发送中' : 'Dispatching in Cloud',
                      'PAUSED' => zh ? '已暂停发送' : 'Paused',
                      'CANCELLED' => zh ? '已手动终止' : 'Cancelled',
                      _ => zh ? '本批发送任务已完成' : 'Batch Complete',
                    },
                    style: DxType.title(c.ink),
                  ),
                ),
                Text('${job.doneCount}/${job.totalCount}', style: DxType.title(col, mono: true)),
              ]),
              const SizedBox(height: 14),
              DxMotionProgressBar(
                value: job.progress,
                color: col,
                trackColor: c.field,
                height: 6,
                shimmer: job.isActive && !paused,
              ),
              const SizedBox(height: 14),
              Text(
                zh
                    ? '已发出 ${job.sentCount} · 待发 ${job.pendingCount} · 退订跳过 ${job.skippedCount} · 失败 ${job.failedCount}'
                    : 'Sent ${job.sentCount} · Queued ${job.pendingCount} · Skipped ${job.skippedCount} · Failed ${job.failedCount}',
                style: DxType.meta(c.inkMuted),
              ),
              if (job.lastError != null && job.lastError!.isNotEmpty) ...[
                const SizedBox(height: 10),
                dxErrorBanner(c, job.lastError!),
              ],
              const SizedBox(height: 14),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: dxBox(c.field, r: 12),
                child: Text(
                  zh
                      ? '任务已托管至服务端后台队列（每 ${job.intervalSec} 秒自动发出 1 条，锁屏或关闭 App 不会中断）。'
                      : 'Running on cloud worker (${job.intervalSec}s pacing). Safe to lock your screen or leave.',
                  style: DxType.meta(c.inkMuted).copyWith(fontSize: 12),
                ),
              ),
            ]),
          ),
        ),
        if (job.isActive && line != null) ...[
          const SizedBox(height: 14),
          Row(children: [
            Expanded(
              child: dxPillBtn(
                c,
                bg: c.card,
                fg: c.ink,
                height: 44,
                label: paused ? (zh ? '继续发送' : 'Resume') : (zh ? '暂停队列' : 'Pause'),
                onTap: () async {
                  HapticFeedback.selectionClick();
                  try {
                    final updated = paused
                        ? await widget.store.resumeBatchJob(line.id, job.id)
                        : await widget.store.pauseBatchJob(line.id, job.id);
                    if (mounted) {
                      setState(() => _serverJob = updated);
                      if (updated.isActive) _startServerJobPoll();
                    }
                  } catch (e) {
                    if (mounted) DxToast.show(dxErrorText(e, zh: zh));
                  }
                },
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: dxPillBtn(
                c,
                bg: c.redBg,
                fg: c.red,
                height: 44,
                label: zh ? '终止剩余' : 'Cancel Job',
                onTap: () async {
                  HapticFeedback.mediumImpact();
                  try {
                    final updated = await widget.store.cancelBatchJob(line.id, job.id);
                    if (mounted) {
                      _queueTimer?.cancel();
                      _queueTimer = null;
                      setState(() => _serverJob = updated);
                    }
                  } catch (e) {
                    if (mounted) DxToast.show(dxErrorText(e, zh: zh));
                  }
                },
              ),
            ),
          ]),
        ],
      ],
    );
  }

  Widget? _buildBottomBar(DxColors c, bool zh, int targetCount) {
    if (_step == 0) {
      final hasPendingPaste = _pasteCtrl.text.trim().isNotEmpty;
      final canNext = targetCount > 0 || hasPendingPaste;
      return dxPillBtn(
        c,
        onTap: canNext ? _proceedFromStep1 : null,
        opacity: canNext ? 1.0 : 0.36,
        label: targetCount > 0 ? (zh ? '下一步 · 已选 $targetCount 位客户' : 'Next · $targetCount Selected') : (zh ? '下一步' : 'Next'),
      );
    }
    if (_step == 1) {
      final idleLabel = _contentMode == 0
          ? (zh ? '生成待审核清单 ($targetCount 人)' : 'Generate Drafts ($targetCount)')
          : (zh ? '下一步 · 核对发送 ($targetCount 人)' : 'Review Batch ($targetCount)');
      return DxMotionDraftButton(
        colors: c,
        active: _draftingBatch,
        done: _draftDoneCount,
        total: _draftTotalCount > 0 ? _draftTotalCount : targetCount,
        idleLabel: idleLabel,
        activeLabel: zh ? 'AI 正在逐人起草…' : 'AI drafting…',
        stopLabel: zh ? '停止' : 'Stop',
        cancelling: _cancelDrafting,
        cancellingLabel: zh ? '正在停止…' : 'Stopping…',
        onStart: _proceedFromStep2,
        onStop: () {
          HapticFeedback.selectionClick();
          setState(() => _cancelDrafting = true);
        },
      );
    }
    if (_sendingStarted) {
      return dxPillBtn(
        c,
        label: (_serverJob?.isActive == true) ? (zh ? '后台继续发送 · 返回助手' : 'Run in Background · Done') : (zh ? '完成并返回' : 'Done'),
        onTap: () => Navigator.pop(context),
      );
    }
    final hasMedia = _hasMedia;
    final approvedCount = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasMedia)).length;
    return dxPillBtn(
      c,
      onTap: (approvedCount == 0 || _uploadingMms) ? null : _startQueuedBatchSend,
      opacity: (approvedCount == 0 || _uploadingMms) ? 0.42 : 1.0,
      label: _uploadingMms
          ? (zh ? '正在提交云端队列…' : 'Submitting to cloud queue…')
          : (zh ? '提交云端后台发送 ($approvedCount 条)' : 'Dispatch via Cloud Queue ($approvedCount)'),
    );
  }
}
