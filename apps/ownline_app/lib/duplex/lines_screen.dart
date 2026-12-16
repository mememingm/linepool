import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'call_screen.dart';
import 'dx_api.dart';
import 'external_sip_screen.dart';
import 'i18n.dart';
import 'motion.dart';
import 'renew_line_screen.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';
import 'voice_engine.dart';
import 'voice_screen.dart';

/// Tab 1: `号码 (Lines)` — Full 10-digit US line asset cards, single-turn quota refresh, dual actions.
class DxLinesScreen extends StatefulWidget {
  const DxLinesScreen({super.key, required this.store, this.onOpenSkyDial});
  final DxStore store;
  final VoidCallback? onOpenSkyDial;
  @override
  State<DxLinesScreen> createState() => _DxLinesScreenState();
}

class _DxLinesScreenState extends State<DxLinesScreen> {
  late final Listenable _merged = Listenable.merge([widget.store.linesVersion, DxVoiceEngine.instance]);
  String? _copiedLineId;
  Timer? _copiedTimer;
  final _refreshingIds = <String>{};

  @override
  void initState() {
    super.initState();
    unawaited(DxVoiceEngine.instance.refreshAccounts());
  }

  @override
  void dispose() { _copiedTimer?.cancel(); super.dispose(); }

  void _copyLine(DxLine line) {
    HapticFeedback.mediumImpact();
    Clipboard.setData(ClipboardData(text: line.full));
    widget.store.trackNumberCopy();
    setState(() => _copiedLineId = line.id);
    DxToast.show('${widget.store.l.copied} ${line.full}');
    _copiedTimer?.cancel();
    _copiedTimer = Timer(const Duration(milliseconds: 1200), () {
      if (mounted && _copiedLineId == line.id) setState(() => _copiedLineId = null);
    });
  }

  Future<void> _refreshQuota(DxLine line) async {
    if (_refreshingIds.contains(line.id)) return;
    HapticFeedback.selectionClick();
    setState(() => _refreshingIds.add(line.id));
    final l = widget.store.l;
    try {
      final res = await widget.store.refreshLineQuota(line);
      if (mounted) DxToast.show(res == 'TOO_SOON' ? l.quotaTooSoon : l.quotaSynced);
    } catch (e) {
      if (mounted) DxToast.show(e is DxApiError ? dxErrorText(e, zh: widget.store.zh) : l.quotaRefreshFail);
    } finally {
      if (mounted) setState(() => _refreshingIds.remove(line.id));
    }
  }

  void _openRenew(DxLine line) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: line)));
  }

  void _openVoice(DxLine line) {
    HapticFeedback.selectionClick();
    dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxVoiceScreen(store: widget.store, line: line)));
  }

  int _resolveFocalIdx(DxStore s) {
    if (s.lines.isEmpty) return -1;
    final exp = s.lines.indexWhere((ln) => ln.isExpiring && ln.renewable);
    if (exp >= 0) return exp;
    final cur = s.activeLineIdx.clamp(0, s.lines.length - 1);
    return s.lines[cur].renewable ? cur : s.lines.indexWhere((ln) => ln.renewable);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _merged,
      builder: (context, _) {
        final s = widget.store, c = DxColors.of(s.skyPalette.isLightUi), l = s.l;
        final pad = EdgeInsets.fromLTRB(16, 6, 16, DxSpace.dockScrollBottom(MediaQuery.viewPaddingOf(context).bottom));
        final focalIdx = _resolveFocalIdx(s);
        final extAccounts = DxVoiceEngine.instance.externalAccounts;

        return SafeArea(
          bottom: false,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
              child: SizedBox(
                height: 40,
                child: Row(children: [
                  Text(l.myLines, style: DxType.title(c.ink)), const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(color: c.frost, borderRadius: BorderRadius.circular(DxRadius.pill)),
                    child: Text('${s.lines.length + extAccounts.length}', style: DxType.meta(c.inkSoft, semi: true, mono: true)),
                  ),
                  const Spacer(),
                  DxPress(
                    scale: 0.96,
                    onTap: () { HapticFeedback.selectionClick(); showDxExternalSipScreen(context, s); },
                    child: Container(
                      height: 36, padding: const EdgeInsets.symmetric(horizontal: 11), alignment: Alignment.center,
                      decoration: BoxDecoration(color: c.frost, borderRadius: BorderRadius.circular(DxRadius.pill)),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.qr_code_scanner_rounded, size: 15.5, color: c.ink),
                        const SizedBox(width: 4),
                        Text(s.zh ? '扫码 SIP' : 'Scan SIP', style: DxType.meta(c.ink, semi: true)),
                      ]),
                    ),
                  ),
                  if (!s.isTeamMember) ...[
                    const SizedBox(width: 8),
                    DxPress(
                      scale: 0.96, onTap: () { HapticFeedback.selectionClick(); showDxBuyLineSheet(context, s, c); },
                      child: Container(
                        height: 36, padding: const EdgeInsets.symmetric(horizontal: 13), alignment: Alignment.center,
                        decoration: BoxDecoration(color: c.frost, borderRadius: BorderRadius.circular(DxRadius.pill)),
                        child: Row(mainAxisSize: MainAxisSize.min, children: [
                          Icon(Icons.add_rounded, size: 17, color: c.ink), const SizedBox(width: 4), Text(l.addNewLine, style: DxType.meta(c.ink, semi: true)),
                        ]),
                      ),
                    ),
                  ],
                ]),
              ),
            ),
            Expanded(
              child: DxDuplexRefresh(
                color: c.ink,
                onRefresh: () async {
                  await Future.wait([s.refreshAll(), DxVoiceEngine.instance.refreshAccounts()]);
                  if (mounted) DxToast.show(s.lastError ?? (s.zh ? '号码状态已同步' : 'Lines synced'));
                },
                child: GestureDetector(
                  behavior: HitTestBehavior.translucent, onLongPress: widget.onOpenSkyDial,
                  child: ListView(
                    physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                    padding: pad,
                    children: [
                      if (s.lines.isEmpty)
                        (!s.leasesVerified ? _loadingCard(s, c) : _emptyCard(context, s, c, l))
                      else
                        for (int i = 0; i < s.lines.length; i++) ...[
                          if (i > 0) const SizedBox(height: 12),
                          _LineAssetCard(
                            key: ValueKey(s.lines[i].id), line: s.lines[i],
                            isCurrent: i == s.activeLineIdx, isFocalRenew: i == focalIdx, showRenew: !s.isTeamMember,
                            copied: _copiedLineId == s.lines[i].id, refreshing: _refreshingIds.contains(s.lines[i].id),
                            colors: c, l: l, onCopyNumber: () => _copyLine(s.lines[i]), onRefreshQuota: () => _refreshQuota(s.lines[i]),
                            onOpenInbox: () { HapticFeedback.selectionClick(); s.setFilter(0); s.switchLine(i); },
                            onOpenVoice: () => _openVoice(s.lines[i]),
                            onRenew: () => _openRenew(s.lines[i]),
                          ),
                        ],
                      if (extAccounts.isNotEmpty) ...[
                        const SizedBox(height: 18),
                        Row(children: [
                          Text(s.zh ? '外部 SIP 线路' : 'External SIP Lines', style: DxType.meta(c.inkSoft, semi: true)),
                          const Spacer(),
                          DxPress(
                            onTap: () => showDxExternalSipScreen(context, s),
                            child: Text(s.zh ? '+ 扫码添加' : '+ Scan / Manage', style: DxType.meta(c.accent, semi: true)),
                          ),
                        ]),
                        const SizedBox(height: 10),
                        for (final acc in extAccounts) ...[
                          DxExternalSipCard(
                            store: s,
                            account: acc,
                            colors: c,
                            onDial: () => showDxExternalDialpad(context, s, acc),
                            onToggle: () => unawaited(DxVoiceEngine.instance.setExternalEnabled(acc.accountKey, !acc.enabled)),
                            onRemove: () => unawaited(confirmRemoveExternalSip(context, s, acc)),
                          ),
                          const SizedBox(height: 10),
                        ],
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ]),
        );
      },
    );
  }

  Widget _loadingCard(DxStore s, DxColors c) {
    final err = !s.syncing ? s.lastError : null;
    if (err != null) {
      return Container(
        margin: const EdgeInsets.only(top: 12), padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(s.zh ? '暂时无法同步号码' : 'Could not sync lines', style: DxType.title(c.ink)),
          const SizedBox(height: 6),
          Text(err, style: DxType.body(c.inkSoft)),
          const SizedBox(height: 16),
          DxPress(
            scale: 0.97,
            onTap: () { HapticFeedback.selectionClick(); unawaited(s.refreshAll()); },
            child: Container(
              height: 46, padding: const EdgeInsets.symmetric(horizontal: 18), alignment: Alignment.center,
              decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(13)),
              child: Text(s.zh ? '重新加载' : 'Retry', style: DxType.title(c.focalInk)),
            ),
          ),
        ]),
      );
    }
    return Container(
      margin: const EdgeInsets.only(top: 12), padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
      decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18)),
      child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: c.inkSoft)),
        const SizedBox(width: 12),
        Text(s.zh ? '正在同步号码…' : 'Syncing lines…', style: DxType.body(c.inkSoft)),
      ]),
    );
  }

  Widget _emptyCard(BuildContext context, DxStore s, DxColors c, DxL l) => Container(
        margin: const EdgeInsets.only(top: 12), padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(s.isTeamMember ? (s.zh ? '暂未分配号码' : 'No assigned numbers yet') : (s.zh ? '还没有美国号码' : 'No active numbers yet'), style: DxType.title(c.ink)), const SizedBox(height: 6),
          Text(
            s.isTeamMember
                ? (s.zh ? '请联系团队管理员在后台为你分配号码；分配完成后点击下方按钮即可同步。' : 'Ask your team administrator to assign lines to your account, then tap refresh below.')
                : (s.zh ? '挑选一个专属美区云端工作号码，立刻开启业务通知接收与双向美国短信。' : 'Pick a dedicated US cloud business line for notifications and 2-way US SMS.'),
            style: DxType.body(c.inkSoft),
          ),
          const SizedBox(height: 16),
          if (s.isTeamMember)
            DxPress(
              scale: 0.97,
              onTap: () { HapticFeedback.selectionClick(); unawaited(s.refreshAll()); },
              child: Container(
                height: 46, padding: const EdgeInsets.symmetric(horizontal: 18), alignment: Alignment.center,
                decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(13)),
                child: Text(s.zh ? '刷新已分配号码' : 'Refresh Assigned Lines', style: DxType.title(c.focalInk)),
              ),
            )
          else
            DxPress(
              scale: 0.97, onTap: () { HapticFeedback.selectionClick(); showDxBuyLineSheet(context, s, c); },
              child: Container(
                height: 46, padding: const EdgeInsets.symmetric(horizontal: 18),
                decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(13)),
                child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.add_rounded, size: 20, color: c.focalInk), const SizedBox(width: 8), Text(l.addNewLine, style: DxType.title(c.focalInk))]),
                  Text(l.fromPriceMonthly, style: DxType.meta(c.focalInk.withValues(alpha: 0.72), semi: true, mono: true)),
                ]),
              ),
            ),
        ]),
      );
}

class _LineAssetCard extends StatelessWidget {
  const _LineAssetCard({
    super.key, required this.line, required this.isCurrent, required this.isFocalRenew, this.showRenew = true,
    required this.copied, required this.refreshing, required this.colors, required this.l,
    required this.onCopyNumber, required this.onRefreshQuota, required this.onOpenInbox, required this.onOpenVoice, required this.onRenew,
  });
  final DxLine line;
  final bool isCurrent, isFocalRenew, showRenew, copied, refreshing;
  final DxColors colors;
  final DxL l;
  final VoidCallback onCopyNumber, onRefreshQuota, onOpenInbox, onOpenVoice, onRenew;

  @override
  Widget build(BuildContext context) {
    final c = colors, dotCol = line.isExpiring ? c.amber : c.green;
    final daysRatio = (line.daysLeft / math.max(1, line.daysTotal)).clamp(0.0, 1.0);
    final quotaRatio = line.quotaTotal > 0 ? (line.quotaRem / line.quotaTotal).clamp(0.0, 1.0) : 0.0;
    final quotaCol = quotaRatio <= 0.01 ? c.red : (quotaRatio <= 0.20 ? c.amber : c.inkSoft);

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: c.listSurface, borderRadius: BorderRadius.circular(18),
        border: isCurrent ? Border.all(color: c.rimStrong, width: 0.8) : null,
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: DxPress(
              scale: 0.985, onTap: onCopyNumber,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(children: [
                  Container(width: 8, height: 8, decoration: BoxDecoration(color: dotCol, shape: BoxShape.circle)), const SizedBox(width: 8),
                  Expanded(child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(line.full, maxLines: 1, style: DxType.displayPhone(c.ink)))),
                  const SizedBox(width: 6),
                  Container(
                    width: 30, height: 30, alignment: Alignment.center,
                    decoration: BoxDecoration(color: copied ? c.green.withValues(alpha: 0.16) : c.glassLight, shape: BoxShape.circle),
                    child: Icon(copied ? Icons.check_rounded : Icons.copy_rounded, size: 14.5, color: copied ? c.green : c.inkSoft),
                  ),
                ]),
              ),
            ),
          ),
          const SizedBox(width: 6),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(color: line.isRecvOnly ? c.glassLight : c.accent.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(DxRadius.pill)),
            child: Text(l.tierShort(dxCodeFromTier(line.tier)), style: DxType.meta(line.isRecvOnly ? c.inkSoft : c.accent, semi: true)),
          ),
        ]),
        const SizedBox(height: 10),
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(height: 32, child: Align(
              alignment: Alignment.centerLeft,
              child: Text.rich(TextSpan(style: DxType.meta(c.inkMuted), children: [
                TextSpan(text: '${line.city} · '),
                TextSpan(text: l.daysLeft(line.daysLeft), style: line.isExpiring ? DxType.meta(c.amber, semi: true) : null),
              ]), maxLines: 1, overflow: TextOverflow.ellipsis),
            )),
            const SizedBox(height: 4), _slimBar(c.divider, dotCol, daysRatio),
          ])),
          const SizedBox(width: 14),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            DxPress(
              scale: 0.97, onTap: onRefreshQuota,
              child: SizedBox(height: 32, child: Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                Flexible(child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerRight,
                  child: Text('${l.quota} ${line.quotaRem}/${line.quotaTotal}', maxLines: 1, style: DxType.meta(quotaCol, semi: quotaRatio <= 0.20, mono: true)))),
                const SizedBox(width: 6), _QuotaRefreshOrb(colors: c, refreshing: refreshing, onTap: onRefreshQuota),
              ])),
            ),
            const SizedBox(height: 4), _slimBar(c.divider, quotaCol, quotaRatio),
          ])),
        ]),
        const SizedBox(height: 14),
        Row(children: [
          _actionPill(line.isRecvOnly ? (l.zh ? '收件箱' : 'Inbox') : (l.zh ? '发消息' : 'Messages'), showRenew ? c.glassLight : c.focalBg, showRenew ? c.inkSoft : c.focalInk, null, onOpenInbox),
          const SizedBox(width: 8),
          _actionPill(l.zh ? '语音 / SIP' : 'Voice / SIP', c.glassLight, c.ink, null, onOpenVoice),
          if (showRenew) ...[
            const SizedBox(width: 8),
            _actionPill(l.zh ? '续租 / 升级' : 'Renew / Plan', isFocalRenew ? c.focalBg : c.verbBg, isFocalRenew ? c.focalInk : c.verbInk, null, onRenew),
          ],
        ]),
      ]),
    );
  }

  Widget _actionPill(String label, Color bg, Color fg, Color? border, VoidCallback onTap) => Expanded(
        child: DxPress(
          scale: 0.975, onTap: onTap,
          child: Container(
            height: 40, padding: const EdgeInsets.symmetric(horizontal: 8), alignment: Alignment.center,
            decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(12), border: border == null ? null : Border.all(color: border)),
            child: FittedBox(fit: BoxFit.scaleDown, child: Text(label, maxLines: 1, style: DxType.meta(fg, semi: true))),
          ),
        ),
      );

  Widget _slimBar(Color track, Color fill, double ratio) => ClipRRect(
        borderRadius: BorderRadius.circular(DxRadius.pill),
        child: SizedBox(height: 2.5, child: Stack(fit: StackFit.expand, children: [
          ColoredBox(color: track), FractionallySizedBox(alignment: Alignment.centerLeft, widthFactor: ratio, child: ColoredBox(color: fill)),
        ])),
      );
}

class _QuotaRefreshOrb extends StatefulWidget {
  const _QuotaRefreshOrb({required this.colors, required this.refreshing, required this.onTap});
  final DxColors colors;
  final bool refreshing;
  final VoidCallback onTap;
  @override
  State<_QuotaRefreshOrb> createState() => _QuotaRefreshOrbState();
}

class _QuotaRefreshOrbState extends State<_QuotaRefreshOrb> with SingleTickerProviderStateMixin {
  late final _spin = AnimationController(vsync: this, duration: const Duration(milliseconds: 680));
  late final _curved = CurvedAnimation(parent: _spin, curve: Curves.easeOutCubic);
  @override void didUpdateWidget(_QuotaRefreshOrb old) { super.didUpdateWidget(old); if (!old.refreshing && widget.refreshing) _spin.forward(from: 0.0); }
  @override void dispose() { _spin.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, r = widget.refreshing;
    return DxPress(
      scale: 0.88, onTap: r ? null : () { _spin.forward(from: 0.0); widget.onTap(); },
      child: Container(
        width: 24, height: 24, alignment: Alignment.center,
        decoration: BoxDecoration(color: r ? c.glassLight.withValues(alpha: c.glassLight.a * 0.6) : c.glassLight, shape: BoxShape.circle),
        child: RotationTransition(turns: _curved, child: Icon(Icons.refresh_rounded, size: 14, color: r ? c.inkSoft.withValues(alpha: c.inkSoft.a * 0.6) : c.inkSoft)),
      ),
    );
  }
}
