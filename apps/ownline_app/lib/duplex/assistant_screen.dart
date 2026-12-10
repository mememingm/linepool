import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import 'chat_screen.dart';
import 'copilot_ui.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'review_deck_screen.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';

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
  int _feedTab = 0; // 0=待回复, 1=已发未回
  String? _expandedPeer;
  bool _showAllWaiting = false;
  bool _showAllAwaiting = false;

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

        final threads = line?.threads ?? const <DxThread>[];
        final waiting = threads.where((t) => t.canReply && !t.stopped && (t.unread || t.lastDirection == 'IN')).toList();
        final awaitingReply = threads.where((t) => t.canReply && !t.stopped && !t.unread && t.lastDirection == 'OUT').toList();
        final now = DateTime.now();
        final stale24h = awaitingReply.where((t) => t.lastAt != null && now.difference(t.lastAt!).inHours >= 24).toList();
        int outboundCount = 0;
        for (final t in threads) {
          outboundCount += t.messages.isNotEmpty
              ? t.messages.where((m) => m.isOut).length
              : (t.lastDirection == 'OUT' ? 1 : 0);
        }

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
                      zh ? '待回复' : 'To Reply',
                      '${waiting.length}',
                      waiting.isNotEmpty ? c.amber : c.ink,
                      onTap: () => setState(() => _feedTab = 0),
                    ),
                    _vDiv(c),
                    _metric(
                      c,
                      zh ? '已发未回' : 'Awaiting',
                      '${awaitingReply.length}',
                      awaitingReply.isNotEmpty ? c.accent : c.ink,
                      onTap: () => setState(() => _feedTab = 1),
                    ),
                    _vDiv(c),
                    _metric(c, zh ? '已发出' : 'Sent', '$outboundCount', c.ink),
                    _vDiv(c),
                    _metric(c, zh ? '剩额度' : 'Quota', line == null ? '—' : '${line.quotaRem}', c.green),
                  ]),
                ]),
              ),

              const SizedBox(height: 12),

              // Manus 风格独立工具入口
              Container(
                decoration: dxBox(c.listSurface, r: 18),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _toolRow(
                    c,
                    icon: Icons.campaign_outlined,
                    title: zh ? '群发与批量触达' : 'Group Send & Outreach',
                    subtitle: zh ? '支持单发或粘贴多个新客户号码 · 统一文案或 AI 起草 · 可附彩信' : 'Send to one or multiple numbers · Direct or AI drafts · MMS ready',
                    onTap: () => _openBatchWizard(s, c),
                  ),
                  if (waiting.isNotEmpty) ...[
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

              // 漏斗双标签：待回复（高优） vs 已发未回（批量聚合）
              dxSegmentedToggle(
                c,
                expand: true,
                labels: [
                  zh ? '待回复 (${waiting.length})' : 'To Reply (${waiting.length})',
                  zh ? '已发未回 (${awaitingReply.length})' : 'Awaiting (${awaitingReply.length})',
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
              else if (_feedTab == 0)
                _buildWaitingFeed(s, c, zh, line, waiting, awaitingReply.length)
              else
                _buildAwaitingFeed(s, c, zh, line, awaitingReply, stale24h),
            ],
          ),
        );
      },
    );
  }

  Widget _buildWaitingFeed(DxStore s, DxColors c, bool zh, DxLine line, List<DxThread> waiting, int awaitingCount) {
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
                setState(() => _feedTab = 1);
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
            _buildCompactWaitingRow(s, c, zh, line, waiting[i]),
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

  Widget _buildCompactWaitingRow(DxStore s, DxColors c, bool zh, DxLine line, DxThread th) {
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
      // 批量聚合操作条：100 个未回复也能一键批量跟进
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: dxBox(c.listSurface, r: 16),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(
                zh ? '共 ${awaitingReply.length} 位暂未回复' : '${awaitingReply.length} contacts awaiting reply',
                style: DxType.sub(c.ink, semi: true),
              ),
              const SizedBox(height: 2),
              Text(
                stale24h.isNotEmpty
                    ? (zh ? '其中 ${stale24h.length} 位已超 24 小时 · 可一键发起批量跟进' : '${stale24h.length} over 24h · Follow up in one batch')
                    : (zh ? '刚发出不久 · 需要二次触达时可点右侧批量跟进' : 'Recently sent · Use batch follow-up anytime'),
                style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
              ),
            ]),
          ),
          if (line.canSend) ...[
            const SizedBox(width: 10),
            DxPress(
              scale: 0.95,
              onTap: () => _openBatchWizard(
                s,
                c,
                initialPeers: awaitingReply.map((t) => t.peer),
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

  // Step 2: Content + optional MMS image
  String _templateKey = 'outreach';
  final _intentCtrl = TextEditingController();
  final _directCtrl = TextEditingController();
  bool _varyWording = true;
  bool _draftingBatch = false;
  bool _polishingDirect = false;
  int _draftDoneCount = 0;
  int _draftTotalCount = 0;

  Uint8List? _photoBytes;
  String? _photoName, _photoType, _photoBase64;

  // Step 3: Review & staggered send queue
  final List<_BatchDraftItem> _reviewItems = [];
  bool _sendingStarted = false;
  bool _uploadingMms = false;
  bool _queuePaused = false;
  int _queueCursor = 0;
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
    _queueTimer?.cancel();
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
    _queuePaused = false;
    _queueCursor = 0;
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

  Future<void> _pickPhoto() async {
    HapticFeedback.selectionClick();
    final res = await Native.pickImage();
    if (!mounted || res == null) return;
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    setState(() {
      _photoName = (res['fileName'] as String?) ?? 'photo.jpg';
      _photoType = (res['contentType'] as String?) ?? 'image/jpeg';
      _photoBase64 = b64;
      _photoBytes = base64Decode(b64);
    });
  }

  void _clearPhoto() => setState(() {
        _photoBytes = null;
        _photoName = null;
        _photoType = null;
        _photoBase64 = null;
      });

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
      if (msg.isEmpty && _photoBase64 == null) {
        DxToast.show(zh ? '请输入群发短信内容，或添加一张彩信图片' : 'Enter message text or attach a photo');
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
      _draftDoneCount = 0;
      _draftTotalCount = targets.length;
    });

    const tones = ['NATURAL', 'POLITE', 'BRIEF'];
    for (int i = 0; i < targets.length; i++) {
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
      if (!mounted) return;
      _reviewItems.add(_BatchDraftItem(target: target, ctrl: TextEditingController(text: draftText), backZh: backZh, approved: true));
      setState(() => _draftDoneCount = i + 1);
    }

    if (mounted) {
      setState(() {
        _draftingBatch = false;
        _step = 2;
      });
    }
  }

  Future<void> _startQueuedBatchSend() async {
    final hasPhoto = _photoBase64 != null;
    final line = _batchLine;
    if (line == null) {
      DxToast.show(widget.store.zh ? '原线路已移除' : 'The original line is unavailable');
      return;
    }
    final approved = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasPhoto)).toList();
    if (approved.isEmpty) {
      DxToast.show(widget.store.zh ? '请至少保留 1 条已勾选的待发消息' : 'Keep at least 1 approved message');
      return;
    }
    FocusScope.of(context).unfocus();
    HapticFeedback.mediumImpact();

    String? uploadedUrl;
    if (hasPhoto) {
      setState(() => _uploadingMms = true);
      try {
        final up = await widget.store.uploadMmsMedia(
          leaseId: line.id,
          fileName: _photoName ?? 'photo.jpg',
          contentType: _photoType ?? 'image/jpeg',
          dataBase64: _photoBase64!,
        );
        uploadedUrl = up.url;
        if (_photoBytes != null) widget.store.api.cacheMediaBytes(up.url, _photoBytes!);
      } catch (e) {
        if (mounted) {
          setState(() => _uploadingMms = false);
          DxToast.show(dxErrorText(e, zh: widget.store.zh));
        }
        return;
      }
      if (!mounted) return;
    }

    for (final it in approved) {
      it.status = 'queued';
      it.error = null;
    }
    setState(() {
      _uploadingMms = false;
      _sendingStarted = true;
      _queuePaused = false;
      _queueCursor = 0;
    });

    Future<void> dispatchNext() async {
      if (!mounted || _queuePaused) return;
      if (_queueCursor >= approved.length) {
        _queueTimer?.cancel();
        _queueTimer = null;
        DxToast.show(widget.store.zh ? '本批消息已全部提交至 PC 发送' : 'Batch submitted');
        setState(() {});
        return;
      }
      final item = approved[_queueCursor];
      _queueCursor++;
      setState(() => item.status = 'sending');
      String? errText;
      final th = item.target.existingThread ?? widget.store.ensureThread(item.target.peer, leaseId: line.id, onError: (e) => errText = e);
      if (th == null) {
        if (mounted) setState(() { item.status = 'failed'; item.error = errText ?? (widget.store.zh ? '号码无效' : 'Invalid number'); });
      } else {
        final text = item.ctrl.text.trim();
        if (uploadedUrl != null) {
          final m = await widget.store.sendMmsMessage(
            th,
            content: text,
            mediaType: 'image_text',
            mediaUrls: [uploadedUrl],
            mediaLabel: _photoName ?? 'photo.jpg',
            onError: (e) => errText = e,
          );
          if (mounted) {
            setState(() {
              if (m != null && m.status != DxMsgStatus.failed) {
                item.status = 'submitted';
              } else {
                item.status = 'failed';
                item.error = errText ?? m?.errorText ?? (widget.store.zh ? '发送失败' : 'Failed');
              }
            });
          }
        } else {
          final msg = widget.store.sendMessage(
            th,
            text,
            onError: (err) {
              if (mounted) setState(() { item.status = 'failed'; item.error = err; });
            },
          );
          if (mounted) {
            setState(() {
              if (msg != null) {
                item.status = 'submitted';
              } else {
                item.status = 'failed';
                item.error = widget.store.zh ? '当前线路不可发送' : 'Line cannot send';
              }
            });
          }
        }
      }
      if (_queueCursor >= approved.length) {
        _queueTimer?.cancel();
        _queueTimer = null;
        if (mounted) DxToast.show(widget.store.zh ? '本批消息已全部提交至 PC 发送' : 'Batch submitted');
      }
    }

    unawaited(dispatchNext());
    if (approved.length > 1) {
      _queueTimer?.cancel();
      _queueTimer = Timer.periodic(const Duration(seconds: 3), (_) => unawaited(dispatchNext()));
    }
  }

  void _onBack() {
    if (_draftingBatch || _uploadingMms) return;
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
        Text(zh ? '彩信图片附件（选填）' : 'MMS Image Attachment (Optional)', style: DxType.meta(c.inkMuted, semi: true)),
        const SizedBox(height: 8),
        dxManusCard(
          c,
          DxPress(
            scale: 0.99,
            onTap: _pickPhoto,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: _photoBytes != null
                  ? Row(children: [
                      ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(_photoBytes!, width: 48, height: 48, fit: BoxFit.cover)),
                      const SizedBox(width: 12),
                      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(_photoName ?? 'photo.jpg', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(c.ink, semi: true)),
                        const SizedBox(height: 2),
                        Text('${(_photoBytes!.length / 1024).toStringAsFixed(0)} KB · ${zh ? '将随本批消息以彩信发出' : 'Sent as MMS'}', style: DxType.meta(c.inkMuted)),
                      ])),
                      DxPress(scale: 0.88, onTap: _clearPhoto, child: Icon(Icons.close_rounded, size: 18, color: c.inkMuted)),
                    ])
                  : Row(children: [
                      Container(width: 36, height: 36, alignment: Alignment.center, decoration: dxBox(c.field, r: 10), child: Icon(Icons.add_photo_alternate_outlined, size: 19, color: c.ink)),
                      const SizedBox(width: 12),
                      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(zh ? '从相册附带一张彩信图片' : 'Attach a photo as MMS', style: DxType.sub(c.ink, semi: true)),
                        const SizedBox(height: 2),
                        Text(zh ? '群发图文并茂，支持产品图/名片/海报' : 'Send image + text to each recipient', style: DxType.meta(c.inkMuted)),
                      ])),
                      Icon(Icons.chevron_right_rounded, size: 18, color: c.inkMuted),
                    ]),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildStep3Review(DxColors c, bool zh) {
    final hasPhoto = _photoBase64 != null;
    final approvedCount = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasPhoto)).length;
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
      children: [
        Text(
          zh ? '共勾选 $approvedCount / ${_reviewItems.length} 位客户 · 确认后每 3 秒错峰发出，可逐条改字' : '$approvedCount / ${_reviewItems.length} selected · Sends every 3s',
          style: DxType.meta(c.inkMuted),
        ),
        if (_photoBytes != null) ...[
          const SizedBox(height: 10),
          dxManusCard(
            c,
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Row(children: [
                ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(_photoBytes!, width: 34, height: 34, fit: BoxFit.cover)),
                const SizedBox(width: 10),
                Expanded(child: Text(zh ? '已附带彩信图片：${_photoName ?? 'photo.jpg'}' : 'MMS attached: ${_photoName ?? 'photo.jpg'}', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkSoft, semi: true))),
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
    final hasPhoto = _photoBase64 != null;
    final active = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasPhoto)).toList();
    final done = active.where((x) => x.status == 'submitted' || x.status == 'failed').length;
    final ratio = active.isEmpty ? 0.0 : done / active.length;
    final running = _queueTimer != null;

    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
      children: [
        dxManusCard(
          c,
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Text(
                  done >= active.length
                      ? (zh ? '本批发送任务已完成 ($done/${active.length})' : 'Batch complete ($done/${active.length})')
                      : (zh ? 'PC 通道错峰发送中 ($done/${active.length})' : 'Sending ($done/${active.length})'),
                  style: DxType.body(c.ink, semi: true),
                )),
                if (running)
                  DxPress(
                    onTap: () { HapticFeedback.selectionClick(); setState(() => _queuePaused = !_queuePaused); },
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: dxBox(c.field, r: 9),
                      child: Text(_queuePaused ? (zh ? '继续' : 'Resume') : (zh ? '暂停' : 'Pause'), style: DxType.meta(c.ink, semi: true)),
                    ),
                  ),
              ]),
              const SizedBox(height: 12),
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: LinearProgressIndicator(value: ratio, minHeight: 5, backgroundColor: c.field, color: c.ink),
              ),
            ]),
          ),
        ),
        const SizedBox(height: 14),
        dxManusCard(
          c,
          Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (int i = 0; i < active.length; i++) ...[
              if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                child: Row(children: [
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(dxFormatUsPhone(active[i].target.peer), style: DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
                    const SizedBox(height: 2),
                    Text(active[i].ctrl.text.trim().isEmpty ? '[MMS]' : active[i].ctrl.text.trim(), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted)),
                    if (active[i].error != null) Text(active[i].error!, style: DxType.meta(c.red).copyWith(fontSize: 11)),
                  ])),
                  const SizedBox(width: 10),
                  _statusTag(c, zh, active[i].status),
                ]),
              ),
            ],
          ]),
        ),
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
      final label = _draftingBatch
          ? (zh ? '小鸟正在起草 ($_draftDoneCount/$_draftTotalCount)…' : 'Drafting ($_draftDoneCount/$_draftTotalCount)…')
          : (_contentMode == 0
              ? (zh ? '生成待审核清单 ($targetCount 人)' : 'Generate Drafts ($targetCount)')
              : (zh ? '下一步 · 核对发送 ($targetCount 人)' : 'Review Batch ($targetCount)'));
      return dxPillBtn(c, onTap: _draftingBatch ? null : _proceedFromStep2, opacity: _draftingBatch ? 0.65 : 1.0, label: label);
    }
    if (_sendingStarted) {
      final done = _queueTimer == null;
      return done ? dxPillBtn(c, label: zh ? '完成并返回' : 'Done', onTap: () => Navigator.pop(context)) : null;
    }
    final hasPhoto = _photoBase64 != null;
    final approvedCount = _reviewItems.where((x) => x.approved && (x.ctrl.text.trim().isNotEmpty || hasPhoto)).length;
    return dxPillBtn(
      c,
      onTap: (approvedCount == 0 || _uploadingMms) ? null : _startQueuedBatchSend,
      opacity: (approvedCount == 0 || _uploadingMms) ? 0.42 : 1.0,
      label: _uploadingMms
          ? (zh ? '正在上传彩信图片…' : 'Uploading MMS photo…')
          : (zh ? '确认并错峰发送 ($approvedCount 条)' : 'Approve & Send ($approvedCount)'),
    );
  }

  Widget _statusTag(DxColors c, bool zh, String status) {
    final (label, col) = switch (status) {
      'submitted' => (zh ? '已提交' : 'Sent', c.green),
      'sending' => (zh ? '发送中' : 'Sending', c.accent),
      'failed' => (zh ? '失败' : 'Failed', c.red),
      _ => (zh ? '排队中' : 'Queued', c.inkMuted),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: dxBox(col.withValues(alpha: 0.14), r: 7),
      child: Text(label, style: DxType.meta(col, semi: true).copyWith(fontSize: 11)),
    );
  }
}
