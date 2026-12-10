import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_screen.dart';
import 'copilot_fx.dart';
import 'copilot_ui.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'store.dart';
import 'tokens.dart';

// ============================================================================
// Bird AI Full-Screen Swipe-to-Approve Review Deck
// ============================================================================

/// Full-screen card stack for rapidly reviewing & approving AI-drafted replies:
/// - Swipe Left: view next thread.
/// - Swipe Right: view previous thread.
/// - Bottom buttons: Skip / Cycle reply / Approve & Send.
class DxReviewDeckScreen extends StatefulWidget {
  const DxReviewDeckScreen({super.key, required this.store, required this.threads});

  final DxStore store;
  final List<DxThread> threads;

  @override
  State<DxReviewDeckScreen> createState() => _DxReviewDeckScreenState();
}

class _DxReviewDeckScreenState extends State<DxReviewDeckScreen> {
  late final List<DxThread> _queue;
  int _cursor = 0;
  int _sentCount = 0;
  int _skippedCount = 0;
  final Map<String, int> _replyIdxByPeer = {};
  final Set<String> _loadingPeers = {};
  final Map<String, String> _errorByPeer = {};

  Offset _drag = Offset.zero;
  bool _dragging = false;

  @override
  void initState() {
    super.initState();
    _queue = List<DxThread>.of(widget.threads);
    _loadCurrent();
  }

  void _loadCurrent() {
    if (_cursor < _queue.length) {
      unawaited(_ensureSummary(_queue[_cursor]));
      if (_cursor + 1 < _queue.length) {
        unawaited(_ensureSummary(_queue[_cursor + 1]));
      }
    }
  }

  Future<void> _ensureSummary(DxThread th, {bool force = false}) async {
    if (_loadingPeers.contains(th.peer)) return;
    if (!force && widget.store.cachedCopilotSummary(th) != null) return;
    if (mounted) {
      setState(() {
        _loadingPeers.add(th.peer);
        _errorByPeer.remove(th.peer);
      });
    }
    try {
      await widget.store.summarizeThread(th, force: force);
    } catch (e) {
      final msg = dxErrorText(e, zh: widget.store.zh);
      if (mounted) {
        _errorByPeer[th.peer] = msg;
        if (force && widget.store.cachedCopilotSummary(th) != null) {
          DxToast.show(msg);
        }
      }
    } finally {
      if (mounted) setState(() => _loadingPeers.remove(th.peer));
    }
  }

  void _advance({required bool sent}) {
    setState(() {
      if (sent) {
        _sentCount++;
      } else {
        _skippedCount++;
      }
      _cursor++;
      _drag = Offset.zero;
      _dragging = false;
    });
    _loadCurrent();
  }

  void _approveAndSend(DxThread th, DxCopilotSuggestedReplyDto reply) {
    final liveLine = widget.store.lineForLease(th.leaseId);
    if (liveLine?.canSend != true || !th.canReply || th.stopped) {
      DxToast.show(widget.store.zh ? '该会话当前不可发信，已为您跳过' : 'This thread cannot be sent right now');
      _skipCurrent();
      return;
    }
    HapticFeedback.mediumImpact();
    final msg = widget.store.sendMessage(
      th,
      reply.draftEn,
      onError: (err) {
        if (mounted) DxToast.show(err);
      },
    );
    if (msg != null) {
      widget.store.markThreadRead(th);
      DxToast.show(widget.store.zh ? '已发出给 ${th.name(true)}' : 'Sent to ${th.name(false)}');
      _advance(sent: true);
    } else if (mounted) {
      setState(() {
        _dragging = false;
        _drag = Offset.zero;
      });
    }
  }

  void _cycleReply(DxThread th, int count) {
    if (count <= 1) {
      HapticFeedback.selectionClick();
      unawaited(_ensureSummary(th, force: true));
      return;
    }
    HapticFeedback.selectionClick();
    setState(() {
      _replyIdxByPeer[th.peer] = ((_replyIdxByPeer[th.peer] ?? 0) + 1) % count;
      _drag = Offset.zero;
      _dragging = false;
    });
  }

  void _skipCurrent() {
    HapticFeedback.selectionClick();
    _advance(sent: false);
  }

  void _browsePrev() {
    HapticFeedback.selectionClick();
    if (_cursor <= 0) {
      DxToast.show(widget.store.zh ? '已是第一条' : 'Already at first thread');
      return;
    }
    setState(() {
      _cursor--;
      _drag = Offset.zero;
      _dragging = false;
    });
    _loadCurrent();
  }

  void _browseNext() {
    HapticFeedback.selectionClick();
    if (_cursor + 1 >= _queue.length) {
      DxToast.show(widget.store.zh ? '已是最后一条' : 'Already at last thread');
      return;
    }
    setState(() {
      _cursor++;
      _drag = Offset.zero;
      _dragging = false;
    });
    _loadCurrent();
  }

  void _openThreadChat(DxThread th) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(
      context,
      DxZoomRoute<void>(
        backdropColor: widget.store.skyPalette.top,
        builder: (_) => DxChatScreen(store: widget.store, thread: th),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([widget.store.activeThreadVersion, widget.store.inboxVersion]),
      builder: (context, _) {
        final s = widget.store;
        final c = DxColors.of(s.skyPalette.isLightUi);
        final zh = s.zh;
        final bot = MediaQuery.viewPaddingOf(context).bottom;
        final done = _cursor >= _queue.length;
        final current = done ? null : _queue[_cursor];
        final next = (_cursor + 1 < _queue.length) ? _queue[_cursor + 1] : null;

        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: s.skyPalette.isLightUi ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
          child: Scaffold(
            backgroundColor: Colors.transparent,
            body: Stack(children: [
              Positioned.fill(
                child: Container(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        s.skyPalette.zenith.withValues(alpha: 0.96),
                        s.skyPalette.midSky.withValues(alpha: 0.94),
                        s.skyPalette.horizon.withValues(alpha: 0.96),
                      ],
                    ),
                  ),
                ),
              ),
              SafeArea(
                bottom: false,
                child: Padding(
                  padding: EdgeInsets.fromLTRB(16, 8, 16, bot + 14),
                  child: Column(children: [
                    Row(children: [
                      DxPress(
                        scale: 0.92,
                        onTap: () {
                          HapticFeedback.selectionClick();
                          Navigator.pop(context);
                        },
                        child: Container(
                          width: 40,
                          height: 40,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: c.frost,
                            shape: BoxShape.circle,
                            border: Border.all(color: c.rim),
                          ),
                          child: Icon(Icons.close_rounded, size: 20, color: c.ink),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(zh ? '小鸟连刷批阅' : 'Bird Review Deck', style: DxType.title(c.ink)),
                          Text(
                            done
                                ? (zh ? '本轮待回复已全部处理完毕' : 'All caught up')
                                : (zh ? '左右滑动切换上下条 · 底部确认操作' : 'Swipe left/right to browse · Act below'),
                            style: DxType.meta(c.inkMuted),
                          ),
                        ]),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: BoxDecoration(
                          color: c.glassStrong,
                          borderRadius: BorderRadius.circular(DxRadius.pill),
                          border: Border.all(color: c.rimStrong),
                        ),
                        child: Text(
                          done ? '${_queue.length}/${_queue.length}' : '${_cursor + 1}/${_queue.length}',
                          style: DxType.meta(c.ink, semi: true, mono: true),
                        ),
                      ),
                    ]),
                    const SizedBox(height: 16),
                    Expanded(
                      child: done
                          ? _buildDoneState(c, zh)
                          : _buildDeckStage(s, c, zh, current!, next),
                    ),
                    if (!done) _buildBottomControls(s, c, zh, current!),
                  ]),
                ),
              ),
              DxToastView(colors: c, topOffset: 56),
            ]),
          ),
        );
      },
    );
  }

  Widget _buildDoneState(DxColors c, bool zh) {
    return Center(
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          color: c.glassStrong,
          borderRadius: BorderRadius.circular(24),
          border: Border.all(color: c.rimStrong),
        ),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          DxBirdAvatar(size: 64, borderColor: c.green.withValues(alpha: 0.7), borderWidth: 1.5),
          const SizedBox(height: 14),
          Text(zh ? '全部批阅完成' : 'Inbox Cleared!', style: DxType.title(c.ink).copyWith(fontSize: 20)),
          const SizedBox(height: 6),
          Text(
            zh
                ? '本轮共发出 $_sentCount 条回复，跳过 $_skippedCount 条'
                : 'Sent $_sentCount replies, skipped $_skippedCount threads',
            style: DxType.sub(c.inkMuted),
          ),
          const SizedBox(height: 20),
          DxPress(
            scale: 0.97,
            onTap: () => Navigator.pop(context),
            child: Container(
              height: 46,
              padding: const EdgeInsets.symmetric(horizontal: 28),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(DxRadius.pill)),
              child: Text(zh ? '返回小鸟助手' : 'Back to Assistant', style: DxType.sub(c.focalInk, semi: true)),
            ),
          ),
        ]),
      ),
    );
  }

  Widget _buildDeckStage(DxStore s, DxColors c, bool zh, DxThread th, DxThread? next) {
    final summary = s.cachedCopilotSummary(th);
    final loading = _loadingPeers.contains(th.peer);
    final err = _errorByPeer[th.peer];
    final replies = summary?.suggestedReplies ?? const <DxCopilotSuggestedReplyDto>[];
    final replyIdx = replies.isEmpty ? 0 : ((_replyIdxByPeer[th.peer] ?? 0) % replies.length);
    final reply = replies.isEmpty ? null : replies[replyIdx];
    final isRisk = summary?.category == 'RISK_SUSPECT';

    final rightRatio = (_drag.dx / 92).clamp(0.0, 1.0);
    final leftRatio = (-_drag.dx / 92).clamp(0.0, 1.0);
    final angle = (_drag.dx / 620).clamp(-0.08, 0.08);
    final hasPrev = _cursor > 0;
    final hasNext = _cursor + 1 < _queue.length;

    return Stack(
      alignment: Alignment.center,
      children: [
        if (next != null)
          Transform.translate(
            offset: const Offset(0, 14),
            child: Transform.scale(
              scale: 0.94,
              child: Opacity(
                opacity: 0.55,
                child: Container(
                  width: double.infinity,
                  height: double.infinity,
                  margin: const EdgeInsets.symmetric(vertical: 12),
                  decoration: BoxDecoration(
                    color: c.glassStrong,
                    borderRadius: BorderRadius.circular(24),
                    border: Border.all(color: c.rim),
                  ),
                ),
              ),
            ),
          ),
        GestureDetector(
          behavior: HitTestBehavior.translucent,
          onHorizontalDragUpdate: (d) => setState(() {
            _dragging = true;
            _drag = Offset(_drag.dx + d.delta.dx, 0);
          }),
          onHorizontalDragEnd: (_) {
            final dx = _drag.dx;
            setState(() {
              _dragging = false;
              _drag = Offset.zero;
            });
            if (dx > 72) {
              _browsePrev();
              return;
            }
            if (dx < -72) {
              _browseNext();
            }
          },
          onHorizontalDragCancel: () => setState(() {
            _dragging = false;
            _drag = Offset.zero;
          }),
          child: AnimatedContainer(
            duration: _dragging ? Duration.zero : const Duration(milliseconds: 260),
            curve: DxM.spring,
            transform: Matrix4.identity()
              ..translateByDouble(_drag.dx * 0.72, 0, 0, 1)
              ..rotateZ(angle),
            transformAlignment: Alignment.center,
            margin: const EdgeInsets.symmetric(vertical: 10),
            child: DxAiAuraBorder(
              active: loading || isRisk,
              danger: isRisk,
              colors: c,
              radius: 24,
              strokeWidth: 2.0,
              child: Container(
                width: double.infinity,
                height: double.infinity,
                padding: const EdgeInsets.all(18),
                decoration: BoxDecoration(
                  color: c.glassStrong,
                  borderRadius: BorderRadius.circular(24),
                  border: Border.all(
                    color: isRisk ? c.red : c.rimStrong,
                  ),
                ),
                child: Stack(children: [
                  SingleChildScrollView(
                    physics: const BouncingScrollPhysics(),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      // Contact header
                      Row(children: [
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(th.name(zh), style: DxType.title(c.ink).copyWith(fontSize: 18)),
                            const SizedBox(height: 2),
                            Text('${th.displayPeer} · ${th.time(zh)}', style: DxType.meta(c.inkMuted, mono: true)),
                          ]),
                        ),
                        DxPress(
                          scale: 0.94,
                          onTap: () => _openThreadChat(th),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                            decoration: BoxDecoration(
                              color: c.glassLight,
                              borderRadius: BorderRadius.circular(DxRadius.pill),
                              border: Border.all(color: c.rim),
                            ),
                            child: Text(zh ? '看原会话' : 'Open Chat', style: DxType.meta(c.inkSoft, semi: true)),
                          ),
                        ),
                      ]),
                      const SizedBox(height: 14),
                      // Latest inbound preview
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(13),
                        decoration: BoxDecoration(
                          color: c.field,
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: c.rim),
                        ),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(
                            th.lastDirection == 'OUT'
                                ? (zh ? '最近发出内容' : 'Latest Outbound')
                                : (zh ? '对方来信原文' : 'Latest Inbound'),
                            style: DxType.meta(c.inkMuted, semi: true).copyWith(fontSize: 11),
                          ),
                          const SizedBox(height: 5),
                          Text(
                            th.preview(zh: zh).isEmpty ? (zh ? '[彩信 / 附件]' : '[MMS]') : th.preview(zh: zh),
                            maxLines: 4,
                            overflow: TextOverflow.ellipsis,
                            style: DxType.body(c.ink),
                          ),
                        ]),
                      ),
                      const SizedBox(height: 14),
                      // AI Summary + Check Hints
                      if (loading && summary == null)
                        Row(children: [
                          DxBirdAvatar(size: 22, borderColor: c.accent.withValues(alpha: 0.6), borderWidth: 0.9),
                          const SizedBox(width: 9),
                          Text(zh ? '小鸟正在精读并起草回复…' : 'Bird AI is reading & drafting…', style: DxType.sub(c.inkSoft)),
                        ])
                      else if (err != null && summary == null)
                        Text(err, style: DxType.meta(c.red, semi: true))
                      else if (summary != null) ...[
                        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Padding(
                            padding: const EdgeInsets.only(top: 2),
                            child: DxBirdAvatar(size: 20, borderColor: (isRisk ? c.red : c.accent).withValues(alpha: 0.65), borderWidth: 0.9),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              summary.summaryZh,
                              style: DxType.sub(isRisk ? c.red : c.ink, semi: true),
                            ),
                          ),
                        ]),
                        if (summary.checkHints.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          Wrap(spacing: 6, runSpacing: 6, children: [
                            for (final h in summary.checkHints.take(5))
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: (h.kind == 'NEGATION' ? c.red : (h.kind == 'AMOUNT' ? c.amber : c.accent)).withValues(alpha: 0.16),
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Text(
                                  '${h.value} · ${h.noteZh}',
                                  style: DxType.meta(h.kind == 'NEGATION' ? c.red : (h.kind == 'AMOUNT' ? c.amber : c.accent), semi: true).copyWith(fontSize: 11.5),
                                ),
                              ),
                          ]),
                        ],
                        const SizedBox(height: 16),
                        Container(height: 1, color: c.divider),
                        const SizedBox(height: 14),
                        if (reply != null) ...[
                          Row(children: [
                            Text(zh ? '小鸟拟好回复' : 'Proposed Reply', style: DxType.meta(c.accent, semi: true)),
                            if (reply.labelZh.isNotEmpty) ...[
                              const SizedBox(width: 7),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                                decoration: BoxDecoration(
                                  color: c.accent.withValues(alpha: 0.16),
                                  borderRadius: BorderRadius.circular(DxRadius.pill),
                                ),
                                child: Text(reply.labelZh, style: DxType.meta(c.accent, semi: true).copyWith(fontSize: 11)),
                              ),
                            ],
                            const Spacer(),
                            if (replies.length > 1)
                              Text('${replyIdx + 1}/${replies.length}', style: DxType.meta(c.inkMuted, mono: true)),
                          ]),
                          const SizedBox(height: 8),
                          DxTypewriterReveal(
                            key: ValueKey('rev_${th.peer}_${replyIdx}_${reply.draftEn}'),
                            text: reply.draftEn,
                            style: DxType.body(c.ink, semi: true).copyWith(fontSize: 16),
                            accent: c.accent,
                          ),
                          if (reply.backTranslationZh.isNotEmpty) ...[
                            const SizedBox(height: 6),
                            Text(reply.backTranslationZh, style: DxType.sub(c.inkMuted)),
                          ],
                        ] else
                          Text(
                            isRisk
                                ? (zh ? '已拦截高风险来信，建议跳过不要回复。' : 'High-risk message blocked from quick reply.')
                                : (zh ? '该条消息无需回复，左右滑动切换或点底部跳过即可。' : 'No reply needed — swipe to browse or tap Skip.'),
                            style: DxType.sub(isRisk ? c.red : c.inkMuted),
                          ),
                      ],
                    ]),
                  ),
                  // Gesture status stamps
                  if (rightRatio > 0.25)
                    Positioned(
                      top: 8,
                      left: 8,
                      child: Opacity(
                        opacity: rightRatio,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                          decoration: BoxDecoration(
                            color: hasPrev ? c.accent : c.glassLight,
                            borderRadius: BorderRadius.circular(10),
                            border: hasPrev ? null : Border.all(color: c.rimStrong),
                          ),
                          child: Text(
                            hasPrev ? (zh ? '← 上一条' : '← PREV') : (zh ? '已是第一条' : 'FIRST'),
                            style: DxType.meta(hasPrev ? Colors.white : c.inkMuted, semi: true),
                          ),
                        ),
                      ),
                    ),
                  if (leftRatio > 0.25)
                    Positioned(
                      top: 8,
                      right: 8,
                      child: Opacity(
                        opacity: leftRatio,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                          decoration: BoxDecoration(
                            color: hasNext ? c.accent : c.glassLight,
                            borderRadius: BorderRadius.circular(10),
                            border: hasNext ? null : Border.all(color: c.rimStrong),
                          ),
                          child: Text(
                            hasNext ? (zh ? '下一条 →' : 'NEXT →') : (zh ? '已是最后一条' : 'LAST'),
                            style: DxType.meta(hasNext ? Colors.white : c.inkMuted, semi: true),
                          ),
                        ),
                      ),
                    ),
                ]),
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildBottomControls(DxStore s, DxColors c, bool zh, DxThread th) {
    final summary = s.cachedCopilotSummary(th);
    final replies = summary?.suggestedReplies ?? const <DxCopilotSuggestedReplyDto>[];
    final replyIdx = replies.isEmpty ? 0 : ((_replyIdxByPeer[th.peer] ?? 0) % replies.length);
    final reply = replies.isEmpty ? null : replies[replyIdx];
    final canApprove = reply != null &&
        summary?.category != 'RISK_SUSPECT' &&
        s.lineForLease(th.leaseId)?.canSend == true &&
        th.canReply &&
        !th.stopped;

    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
        _actionOrb(c, Icons.skip_next_rounded, zh ? '跳过' : 'Skip', c.glassStrong, c.inkSoft, _skipCurrent),
        _actionOrb(
          c,
          Icons.refresh_rounded,
          zh ? '换一句' : 'Cycle',
          c.glassStrong,
          c.accent,
          () => _cycleReply(th, replies.length),
        ),
        _actionOrb(
          c,
          Icons.send_rounded,
          zh ? '批准发出' : 'Send',
          canApprove ? c.green : c.glassLight,
          canApprove ? Colors.white : c.inkFaint,
          canApprove ? () => _approveAndSend(th, reply) : null,
          big: true,
        ),
      ]),
    );
  }

  Widget _actionOrb(DxColors c, IconData icon, String label, Color bg, Color fg, VoidCallback? onTap, {bool big = false}) {
    final sz = big ? 62.0 : 52.0;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      DxPress(
        scale: 0.92,
        onTap: onTap,
        child: Container(
          width: sz,
          height: sz,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: bg,
            shape: BoxShape.circle,
            border: Border.all(color: big ? bg : c.rimStrong),
            boxShadow: big ? [BoxShadow(color: bg.withValues(alpha: 0.35), blurRadius: 16)] : null,
          ),
          child: Icon(icon, size: big ? 24 : 20, color: fg),
        ),
      ),
      const SizedBox(height: 5),
      Text(label, style: DxType.meta(c.inkMuted, semi: big)),
    ]);
  }
}
