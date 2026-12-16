import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'chat_screen.dart';
import 'codes_screen.dart';
import 'copilot_ui.dart';
import 'dx_api.dart';
import 'i18n.dart';
import 'motion.dart';
import 'new_message_screen.dart';
import 'renew_line_screen.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';

BoxDecoration _box(Color bg, double r, [Color? rim, double w = 1.0]) =>
    BoxDecoration(color: bg, borderRadius: BorderRadius.circular(r), border: rim == null ? null : Border.all(color: rim, width: w));

/// Tab 0: `消息 (Inbox)` — Full 10-digit US number header, 3-filter strip, fresh OTP & virtualized feed.
class DxLineWorkspaceScreen extends StatefulWidget {
  const DxLineWorkspaceScreen({super.key, required this.store, this.onOpenSkyDial});
  final DxStore store;
  final VoidCallback? onOpenSkyDial;
  @override
  State<DxLineWorkspaceScreen> createState() => _DxLineWorkspaceScreenState();
}

class _DxLineWorkspaceScreenState extends State<DxLineWorkspaceScreen> {
  bool _copiedLineFlash = false, _otpImpactFlash = false;
  String? _copiedInlineId;
  Timer? _copiedLineTimer, _copiedInlineTimer, _otpImpactTimer;
  final _composeBtnKey = GlobalKey();

  @override
  void dispose() {
    _copiedLineTimer?.cancel(); _copiedInlineTimer?.cancel(); _otpImpactTimer?.cancel();
    super.dispose();
  }

  void _copyLine(DxLine line) {
    HapticFeedback.mediumImpact();
    Clipboard.setData(ClipboardData(text: line.full));
    widget.store.trackNumberCopy();
    setState(() => _copiedLineFlash = true);
    DxToast.show('${widget.store.l.copied} ${line.full}');
    _copiedLineTimer?.cancel();
    _copiedLineTimer = Timer(const Duration(milliseconds: 1200), () { if (mounted) setState(() => _copiedLineFlash = false); });
  }

  void _copyOtp(String code) {
    HapticFeedback.heavyImpact();
    Clipboard.setData(ClipboardData(text: code.replaceAll(' ', '')));
    setState(() => _otpImpactFlash = true);
    _otpImpactTimer?.cancel();
    _otpImpactTimer = Timer(const Duration(milliseconds: 105), () {
      if (!mounted) return;
      HapticFeedback.selectionClick();
      setState(() => _otpImpactFlash = false);
      widget.store.markOtpCopied();
      DxToast.show('${widget.store.l.copied} $code');
    });
  }

  void _copyInlineCode(DxLine line, String id, String code) {
    HapticFeedback.heavyImpact();
    Clipboard.setData(ClipboardData(text: code.replaceAll(' ', '')));
    if (line.otp?.id == id) { widget.store.markOtpCopied(); } else { widget.store.trackCodeCopy(); }
    DxToast.show('${widget.store.l.copied} $code');
    setState(() => _copiedInlineId = id);
    _copiedInlineTimer?.cancel();
    _copiedInlineTimer = Timer(const Duration(milliseconds: 1100), () {
      if (mounted && _copiedInlineId == id) setState(() => _copiedInlineId = null);
    });
  }

  void _openRenew(DxLine line) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: line)));
  }

  void _openThread(DxThread th) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(context, DxZoomRoute<void>(backdropColor: widget.store.skyPalette.top, builder: (_) => DxChatScreen(store: widget.store, thread: th)));
  }

  void _onTapCompose(DxStore s, DxColors c, DxLine line) {
    if (line.isRecvOnly || !line.canSend) {
      HapticFeedback.selectionClick();
      if (s.isTeamMember) {
        DxToast.show(
          s.zh ? '该号码尚未开通发信权限，请联系团队管理员在后台开通' : 'Sending is not enabled on this line — ask your team admin to activate a tier',
          hold: const Duration(seconds: 4),
        );
        return;
      }
      DxToast.show(
        line.isRecvOnly ? s.l.recvOnlyComposeTip : (s.zh ? '号码已到期或暂停，续租后即可发短信' : 'Line paused or expired · renew to send'),
        hold: const Duration(seconds: 4), actionLabel: line.isRecvOnly ? s.l.upgrade : s.l.renew,
        onAction: () { if (mounted) _openRenew(line); },
      );
      return;
    }
    HapticFeedback.lightImpact();
    final size = MediaQuery.sizeOf(context);
    var origin = Offset(size.width - 36, MediaQuery.paddingOf(context).top + 28);
    final box = _composeBtnKey.currentContext?.findRenderObject();
    if (box is RenderBox && box.hasSize) origin = box.localToGlobal(box.size.center(Offset.zero));
    dxPushRoute<void>(context, DxCreamFanRoute<void>(origin: origin, mistColor: s.skyPalette.sunColor, builder: (_) => DxNewMessageScreen(store: s, onThreadCreated: _openThread)));
  }

  void _quickRetry(DxStore s, DxThread th) {
    if (th.messages.isEmpty) return;
    HapticFeedback.mediumImpact();
    s.retryMessage(th.messages.last, thread: th, onError: DxToast.show);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store.inboxVersion,
      builder: (context, _) {
        final s = widget.store, c = DxColors.of(s.skyPalette.isLightUi), l = s.l, line = s.activeLineOrNull;
        final bot = MediaQuery.viewPaddingOf(context).bottom;
        if (line == null) return !s.leasesVerified ? _buildLoadingInbox(context, s, c, l, bot) : _buildNoLineInbox(context, s, c, l, bot);

        return SafeArea(
          bottom: false,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _buildTopBar(context, s, c, l, line),
            _buildFilterStrip(s, c, l, line),
            if (!s.isTeamMember && line.isExpiring && line.renewable) _buildExpiryPill(c, l, line),
            Expanded(
              child: DxDuplexRefresh(
                color: c.ink,
                onRefresh: () async { await s.refreshAll(); if (mounted) DxToast.show(s.lastError ?? (s.zh ? '消息已同步' : 'Inbox synced')); },
                child: GestureDetector(
                  behavior: HitTestBehavior.translucent, onLongPress: widget.onOpenSkyDial,
                  child: CustomScrollView(
                    physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                    slivers: [SliverPadding(padding: EdgeInsets.fromLTRB(16, 6, 16, DxSpace.dockScrollBottom(bot)), sliver: _buildFilteredSliver(s, c, l, line))],
                  ),
                ),
              ),
            ),
          ]),
        );
      },
    );
  }

  Widget _buildLoadingInbox(BuildContext context, DxStore s, DxColors c, DxL l, double bot) {
    final err = !s.syncing ? s.lastError : null;
    return SafeArea(
      bottom: false,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: SizedBox(height: 40, child: Row(children: [
            Text(l.navInbox, style: DxType.title(c.ink)),
          ])),
        ),
        Expanded(
          child: GestureDetector(
            behavior: HitTestBehavior.translucent, onLongPress: widget.onOpenSkyDial,
            child: Padding(
              padding: EdgeInsets.fromLTRB(16, 12, 16, DxSpace.dockScrollBottom(bot)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (err != null)
                  Container(
                    padding: const EdgeInsets.all(20), decoration: _box(c.listSurface, 18),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(s.zh ? '暂时无法同步号码' : 'Could not sync lines', style: DxType.title(c.ink)),
                      const SizedBox(height: 6),
                      Text(err, style: DxType.body(c.inkSoft)),
                      const SizedBox(height: 16),
                      DxPress(
                        scale: 0.97, onTap: () { HapticFeedback.selectionClick(); unawaited(s.refreshAll()); },
                        child: Container(
                          height: 46, padding: const EdgeInsets.symmetric(horizontal: 18), alignment: Alignment.center, decoration: _box(c.focalBg, 13),
                          child: Text(s.zh ? '重新加载' : 'Retry', style: DxType.title(c.focalInk)),
                        ),
                      ),
                    ]),
                  )
                else
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
                    decoration: _box(c.listSurface, 18),
                    child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: c.inkSoft)),
                      const SizedBox(width: 12),
                      Text(s.zh ? '正在同步号码与消息…' : 'Syncing lines & messages…', style: DxType.body(c.inkSoft)),
                    ]),
                  ),
              ]),
            ),
          ),
        ),
      ]),
    );
  }

  Widget _buildNoLineInbox(BuildContext context, DxStore s, DxColors c, DxL l, double bot) => SafeArea(
        bottom: false,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: SizedBox(height: 40, child: Row(children: [
              Text(l.navInbox, style: DxType.title(c.ink)), const Spacer(),
              if (!s.isTeamMember)
                DxPress(
                  onTap: () { HapticFeedback.selectionClick(); showDxBuyLineSheet(context, s, c); },
                  child: Container(
                    height: 36, padding: const EdgeInsets.symmetric(horizontal: 12), alignment: Alignment.center, decoration: _box(c.frost, DxRadius.pill),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.add_rounded, size: 17, color: c.ink), const SizedBox(width: 4), Text(l.addNewLine, style: DxType.meta(c.ink, semi: true))]),
                  ),
                ),
            ])),
          ),
          Expanded(
            child: GestureDetector(
              behavior: HitTestBehavior.translucent, onLongPress: widget.onOpenSkyDial,
              child: Padding(
                padding: EdgeInsets.fromLTRB(16, 12, 16, DxSpace.dockScrollBottom(bot)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Container(
                    padding: const EdgeInsets.all(20), decoration: _box(c.listSurface, 18),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(s.isTeamMember ? (s.zh ? '等待管理员分配号码' : 'Waiting for assigned lines') : (s.zh ? '还没有美国号码' : 'No US number yet'), style: DxType.title(c.ink)), const SizedBox(height: 6),
                      Text(
                        s.isTeamMember
                            ? (s.zh ? '当前团队账号尚未分配到号码，请联系老板在后台派号后点击刷新。' : 'No lines are assigned to your team account yet. Ask your admin to assign numbers, then refresh.')
                            : (s.zh ? '挑选一个专属美区云端工作号码，立刻开始双向收发业务短信与客户沟通。' : 'Pick a dedicated US cloud business number to send & receive business SMS.'),
                        style: DxType.body(c.inkSoft),
                      ),
                      const SizedBox(height: 16),
                      if (s.isTeamMember)
                        DxPress(
                          scale: 0.97, onTap: () { HapticFeedback.selectionClick(); unawaited(s.refreshAll()); },
                          child: Container(
                            height: 46, padding: const EdgeInsets.symmetric(horizontal: 18), alignment: Alignment.center, decoration: _box(c.focalBg, 13),
                            child: Text(s.zh ? '刷新号码列表' : 'Refresh Lines', style: DxType.title(c.focalInk)),
                          ),
                        )
                      else
                        DxPress(
                          scale: 0.97, onTap: () { HapticFeedback.selectionClick(); showDxBuyLineSheet(context, s, c); },
                          child: Container(
                            height: 46, padding: const EdgeInsets.symmetric(horizontal: 18), decoration: _box(c.focalBg, 13),
                            child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                              Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.add_rounded, size: 20, color: c.focalInk), const SizedBox(width: 8), Text(l.addNewLine, style: DxType.title(c.focalInk))]),
                              Text(l.fromPriceMonthly, style: DxType.meta(c.focalInk.withValues(alpha: 0.72), semi: true, mono: true)),
                            ]),
                          ),
                        ),
                    ]),
                  ),
                ]),
              ),
            ),
          ),
        ]),
      );

  Widget _buildTopBar(BuildContext context, DxStore s, DxColors c, DxL l, DxLine line) {
    final dot = Container(width: 7, height: 7, decoration: BoxDecoration(color: line.isExpiring ? c.amber : c.green, shape: BoxShape.circle));
    final phone = Flexible(child: FittedBox(
      fit: BoxFit.scaleDown, alignment: Alignment.centerLeft,
      child: Text(line.full, maxLines: 1, style: DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono', fontFeatures: const [FontFeature.tabularFigures()])),
    ));
    final switcherPill = Container(
      height: 40, padding: const EdgeInsets.fromLTRB(12, 0, 10, 0), decoration: _box(c.frost, DxRadius.pill, c.rim),
      child: Row(mainAxisSize: MainAxisSize.min, children: [dot, const SizedBox(width: 8), phone, const SizedBox(width: 4), Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: c.inkMuted)]),
    );

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 14, 6),
      child: SizedBox(height: 44, child: Row(children: [
        if (s.lines.length < 2)
          Expanded(child: Align(
            alignment: Alignment.centerLeft,
            child: DxPress(
              scale: 0.97, onTap: () => _copyLine(line),
              child: Container(
                height: 42, padding: const EdgeInsets.symmetric(horizontal: 13),
                decoration: _box(c.frost, DxRadius.pill, _copiedLineFlash ? c.green.withValues(alpha: 0.55) : c.rim),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  dot, const SizedBox(width: 8), phone, const SizedBox(width: 8),
                  Icon(_copiedLineFlash ? Icons.check_rounded : Icons.copy_rounded, size: 14, color: _copiedLineFlash ? c.green : c.inkMuted),
                  if (_copiedLineFlash) ...[const SizedBox(width: 4), Text(l.copied, style: DxType.meta(c.green, semi: true))],
                ]),
              ),
            ),
          ))
        else ...[
          Expanded(child: Align(alignment: Alignment.centerLeft, child: DxPress(scale: 0.97, onTap: () => showDxLineSwitcherMorph(context, s, c, switcherPill), child: switcherPill))),
          const SizedBox(width: 4),
          DxPress(
            scale: 0.93, onTap: () => _copyLine(line),
            child: SizedBox(
              width: 44, height: 44,
              child: Center(
                child: Container(
                  width: 38, height: 38, alignment: Alignment.center,
                  decoration: BoxDecoration(color: c.frost, shape: BoxShape.circle, border: Border.all(color: _copiedLineFlash ? c.green.withValues(alpha: 0.55) : c.rim)),
                  child: Icon(_copiedLineFlash ? Icons.check_rounded : Icons.copy_rounded, size: 15.5, color: _copiedLineFlash ? c.green : c.inkSoft),
                ),
              ),
            ),
          ),
        ],
        const SizedBox(width: 2),
        DxPress(
          scale: 0.93, onTap: () => _onTapCompose(s, c, line),
          child: SizedBox(
            width: 44, height: 44,
            child: Center(
              child: Container(
                key: _composeBtnKey, width: 40, height: 40, alignment: Alignment.center,
                decoration: BoxDecoration(color: c.frost, shape: BoxShape.circle, border: Border.all(color: c.rim)),
                child: Icon(Icons.edit_outlined, size: 19, color: c.ink),
              ),
            ),
          ),
        ),
      ])),
    );
  }

  Widget _buildFilterStrip(DxStore s, DxColors c, DxL l, DxLine line) {
    final unread = line.threads.where((t) => t.unread).length, codes = line.codes.length;
    final labels = [l.inboxAll, unread > 0 ? '${l.inboxWaiting} $unread' : l.inboxWaiting, codes > 0 ? '${l.inboxCodes} $codes' : l.inboxCodes];
    final cur = s.filterIdx.clamp(0, 2);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 2, 16, 8),
      child: Container(
        height: 38, padding: const EdgeInsets.all(3), decoration: _box(c.frostWhisper, DxRadius.pill, c.rim),
        child: Row(children: [
          for (int i = 0; i < 3; i++) Expanded(
            child: GestureDetector(
              behavior: HitTestBehavior.opaque, onTap: () { HapticFeedback.selectionClick(); s.setFilter(i); },
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 160), curve: DxM.smooth, alignment: Alignment.center,
                decoration: _box(cur == i ? c.glassStrong : Colors.transparent, DxRadius.pill, cur == i ? c.rimStrong : null, 0.8),
                child: Text(labels[i], maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(cur == i ? c.ink : c.inkMuted, semi: cur == i)),
              ),
            ),
          ),
        ]),
      ),
    );
  }

  Widget _buildExpiryPill(DxColors c, DxL l, DxLine line) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
        child: DxPress(
          scale: 0.985, onTap: () => _openRenew(line),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: _box(c.amber.withValues(alpha: 0.14), DxRadius.pill, c.amber.withValues(alpha: 0.48)),
            child: Row(children: [
              Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: c.amber, shape: BoxShape.circle)), const SizedBox(width: 8),
              Expanded(child: Text(l.expiringBanner(line.tail, line.daysLeft), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.amber, semi: true))),
              const SizedBox(width: 4), Icon(Icons.chevron_right_rounded, size: 16, color: c.amber),
            ]),
          ),
        ),
      );

  Widget _codeTile(DxColors c, DxL l, DxLine line, int i) => DxGroupedCodeTile(
        key: ValueKey(line.codes[i].id), item: line.codes[i], colors: c, l: l, copied: _copiedInlineId == line.codes[i].id,
        onCopy: () => _copyInlineCode(line, line.codes[i].id, line.codes[i].code!), isFirst: i == 0, isLast: i == line.codes.length - 1,
      );

  Widget _threadCard(DxStore s, DxColors c, DxL l, DxThread th) => _InboxThreadCard(
        key: ValueKey(th.id), thread: th, zh: s.zh, failedLabel: l.sendFailed, retryLabel: l.retry, colors: c,
        draftText: s.draftForThread(th),
        aiSummary: s.aiSemiAuto ? s.cachedCopilotSummary(th) : null,
        onTapDown: () => s.prefetchThreadDetail(th), onTap: () => _openThread(th), onQuickRetry: () => _quickRetry(s, th),
      );

  Widget _buildFilteredSliver(DxStore s, DxColors c, DxL l, DxLine line) {
    final filter = s.filterIdx.clamp(0, 2);
    if (filter == 1) {
      final waiting = line.threads.where((t) => t.unread).toList();
      if (waiting.isEmpty) return SliverToBoxAdapter(child: _emptyCard(c, l.inboxEmptyWaiting));
      return SliverList.builder(itemCount: waiting.length, itemBuilder: (_, i) => Padding(padding: EdgeInsets.only(top: i > 0 ? 8 : 0), child: _threadCard(s, c, l, waiting[i])));
    }
    if (filter == 2) {
      if (line.codes.isEmpty) return SliverToBoxAdapter(child: _emptyCard(c, l.inboxEmptyCodes));
      return SliverList.builder(itemCount: line.codes.length, itemBuilder: (_, i) => _codeTile(c, l, line, i));
    }
    final otp = line.otp, hasFreshOtp = otp != null && !otp.copied;
    if (line.isRecvOnly) {
      final header = <Widget>[
        if (hasFreshOtp) ...[_buildFreshOtpCard(s, c, l, otp), const SizedBox(height: 12)],
        _buildRecvOnlyBanner(c, l, line), const SizedBox(height: 10),
        if (line.codes.isEmpty && !hasFreshOtp) _emptyCard(c, l.inboxEmptyCodes),
      ];
      return SliverList.builder(itemCount: header.length + line.codes.length, itemBuilder: (_, idx) => idx < header.length ? header[idx] : _codeTile(c, l, line, idx - header.length));
    }
    if (line.threads.isEmpty) {
      final waitingSync = !s.isLineThreadsSynced(line.id);
      return SliverList.list(children: [
        if (hasFreshOtp) ...[_buildFreshOtpCard(s, c, l, otp), const SizedBox(height: 12)],
        waitingSync ? _syncingCard(c, s.zh) : _emptyCard(c, l.inboxEmptyChats),
      ]);
    }
    final offset = hasFreshOtp ? 1 : 0;
    return SliverList.builder(
      itemCount: offset + line.threads.length,
      itemBuilder: (_, idx) {
        if (hasFreshOtp && idx == 0) return Padding(padding: const EdgeInsets.only(bottom: 12), child: _buildFreshOtpCard(s, c, l, otp));
        final i = idx - offset;
        return i == 0 ? _buildFocalThreadCard(s, c, line.threads.first) : Padding(padding: const EdgeInsets.only(top: 8), child: _threadCard(s, c, l, line.threads[i]));
      },
    );
  }

  Widget _emptyCard(DxColors c, String msg) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 28), alignment: Alignment.center, decoration: _box(c.frost, DxRadius.md, c.rim),
        child: Text(msg, textAlign: TextAlign.center, style: DxType.body(c.inkMuted)),
      );

  Widget _syncingCard(DxColors c, bool zh) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 28),
        alignment: Alignment.center,
        decoration: _box(c.frost, DxRadius.md, c.rim),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.inkMuted)),
          const SizedBox(width: 10),
          Text(zh ? '正在同步消息…' : 'Syncing messages…', style: DxType.body(c.inkMuted)),
        ]),
      );

  Widget _hookHeader(DxColors c, List<Widget> children) => Padding(
        padding: const EdgeInsets.only(left: 6, bottom: 6),
        child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
          DxHookGlyph(color: c.inkSoft.withValues(alpha: 0.72)), const SizedBox(width: 6),
          Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3.5), decoration: _box(c.glassStrong, DxRadius.pill, c.rimStrong), child: Row(mainAxisSize: MainAxisSize.min, children: children)),
        ]),
      );

  Widget _buildFreshOtpCard(DxStore s, DxColors c, DxL l, DxLiveOtp otp) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        _hookHeader(c, [Icon(Icons.auto_awesome_rounded, size: 11, color: c.accent), const SizedBox(width: 4), Text('${otp.sender} · ${s.zh ? otp.agoZh : otp.agoEn}', style: DxType.meta(c.ink, semi: true))]),
        DxPress(
          scale: 0.985, onTap: () => s.setFilter(2),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 90), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
            decoration: _box(_otpImpactFlash ? c.focalBg.withValues(alpha: 0.92) : c.frost, DxRadius.md, _otpImpactFlash ? c.focalBg : c.rim, _otpImpactFlash ? 1.5 : 1.0),
            child: Row(children: [
              DxPress(
                scale: 0.94, onTap: () => _copyOtp(otp.code),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8), decoration: _box(c.focalBg, 12),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text('${l.copy} ', style: DxType.sub(c.focalInk, semi: true)),
                    DxRollingDigits(otp.code, style: DxType.sub(c.focalInk, semi: true).copyWith(fontFamily: 'JetBrainsMono', fontFeatures: const [FontFeature.tabularFigures()])),
                  ]),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(child: Text(l.otpValid10m, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(_otpImpactFlash ? c.focalInk : c.inkSoft))),
              const SizedBox(width: 4),
              Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5), decoration: _box(c.glassLight, DxRadius.pill), child: Text(l.allCodes, style: DxType.meta(_otpImpactFlash ? c.focalInk : c.inkSoft, semi: true))),
            ]),
          ),
        ),
      ]);

  Widget _buildFocalThreadCard(DxStore s, DxColors c, DxThread th) {
    final ai = s.aiSemiAuto ? s.cachedCopilotSummary(th) : null;
    final badge = ai != null ? dxCopilotBadge(ai, c, s.zh) : null;
    final draft = s.draftForThread(th)?.trim();
    final hasDraft = draft != null && draft.isNotEmpty;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      _hookHeader(c, [
        if (th.unread) ...[Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: c.accent, shape: BoxShape.circle)), const SizedBox(width: 5)],
        Text('${th.name(s.zh)} · ${th.time(s.zh)}', style: DxType.meta(c.ink, semi: true)),
      ]),
      DxPress(
        scale: 0.985, onTapDown: () => s.prefetchThreadDetail(th), onTap: () => _openThread(th),
        child: Container(
          padding: const EdgeInsets.all(15), decoration: _box(c.frost, DxRadius.md, c.rim),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (hasDraft)
              Text.rich(
                TextSpan(children: [
                  TextSpan(text: s.zh ? '[草稿] ' : '[Draft] ', style: DxType.body(c.amber, semi: true)),
                  TextSpan(text: draft, style: DxType.body(c.ink)),
                ]),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              )
            else
              Text(th.preview(zh: s.zh), maxLines: 3, overflow: TextOverflow.ellipsis, style: DxType.body(th.lastIsFailed ? c.red : c.ink)),
            if (ai != null && badge != null && ai.summaryZh.isNotEmpty) ...[
              const SizedBox(height: 8),
              Row(children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
                  decoration: _box(badge.$2.withValues(alpha: 0.16), DxRadius.pill),
                  child: Text(badge.$1, style: DxType.meta(badge.$2, semi: true).copyWith(fontSize: 10.5)),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    ai.summaryZh,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DxType.meta(c.inkSoft),
                  ),
                ),
              ]),
            ],
            const SizedBox(height: 10),
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(th.displayPeer, style: DxType.meta(c.inkMuted, mono: true)),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4), decoration: _box(c.glassLight, DxRadius.pill),
                child: Row(mainAxisSize: MainAxisSize.min, children: [Text(s.zh ? '回复' : 'Reply', style: DxType.meta(c.ink, semi: true)), const SizedBox(width: 2), Icon(Icons.chevron_right_rounded, size: 14, color: c.ink)]),
              ),
            ]),
          ]),
        ),
      ),
    ]);
  }

  Widget _buildRecvOnlyBanner(DxColors c, DxL l, DxLine line) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11), decoration: _box(c.frost, DxRadius.md, c.rim),
        child: Row(children: [
          Expanded(child: Text(l.recvBanner, style: DxType.meta(c.inkSoft))), const SizedBox(width: 10),
          DxPress(
            onTap: () => _openRenew(line),
            child: Container(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), decoration: _box(c.verbBg, DxRadius.pill, c.rimStrong), child: Text(l.upgrade, style: DxType.meta(c.verbInk, semi: true))),
          ),
        ]),
      );
}

class _InboxThreadCard extends StatelessWidget {
  const _InboxThreadCard({
    super.key, required this.thread, required this.zh, required this.failedLabel,
    required this.retryLabel, required this.colors, this.draftText, this.aiSummary, this.onTapDown, required this.onTap, required this.onQuickRetry,
  });
  final DxThread thread;
  final bool zh;
  final String failedLabel, retryLabel;
  final DxColors colors;
  final String? draftText;
  final DxCopilotSummaryDto? aiSummary;
  final VoidCallback? onTapDown;
  final VoidCallback onTap, onQuickRetry;

  @override
  Widget build(BuildContext context) {
    final c = colors, isFailed = thread.lastIsFailed, preview = thread.preview(zh: zh);
    final draft = draftText?.trim();
    final hasDraft = draft != null && draft.isNotEmpty;
    final ai = aiSummary;
    final badge = ai != null ? dxCopilotBadge(ai, c, zh) : null;
    return DxPress(
      scale: 0.985, onTapDown: onTapDown, onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12), decoration: _box(c.frostWhisper, 16, c.rim),
        child: Row(children: [
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              if (thread.unread) ...[Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: c.accent, shape: BoxShape.circle)), const SizedBox(width: 6)],
              Flexible(child: Text(thread.name(zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(thread.unread ? c.ink : c.inkSoft, semi: true))),
              if (thread.stopped) ...[
                const SizedBox(width: 6),
                Container(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5), decoration: _box(c.redBg, DxRadius.pill), child: Text('STOP', style: DxType.meta(c.red, semi: true))),
              ],
            ]),
            const SizedBox(height: 3),
            if (hasDraft)
              Text.rich(
                TextSpan(children: [
                  TextSpan(text: zh ? '[草稿] ' : '[Draft] ', style: DxType.meta(c.amber, semi: true)),
                  TextSpan(text: draft, style: DxType.meta(c.ink)),
                ]),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              )
            else
              Text(isFailed ? '$failedLabel · $preview' : preview, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(isFailed ? c.red : c.inkMuted)),
            if (ai != null && badge != null && ai.summaryZh.isNotEmpty) ...[
              const SizedBox(height: 5),
              Row(children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 5.5, vertical: 1),
                  decoration: _box(badge.$2.withValues(alpha: 0.16), DxRadius.pill),
                  child: Text(badge.$1, style: DxType.meta(badge.$2, semi: true).copyWith(fontSize: 10)),
                ),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    ai.summaryZh,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DxType.meta(c.inkSoft).copyWith(fontSize: 11.5),
                  ),
                ),
              ]),
            ],
          ])),
          const SizedBox(width: 10),
          if (isFailed)
            DxPress(
              scale: 0.92, onTap: onQuickRetry,
              child: Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5), decoration: _box(c.redBg, DxRadius.pill), child: Text(retryLabel, style: DxType.meta(c.red, semi: true))),
            )
          else
            Text(thread.time(zh), style: DxType.meta(c.inkFaint, mono: true)),
        ]),
      ),
    );
  }
}
