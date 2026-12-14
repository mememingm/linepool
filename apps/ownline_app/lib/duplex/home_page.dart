import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'i18n.dart';
import 'motion.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';
import 'updater.dart';

/// Tab 2: `账户 (Account)` — Wallet hero card, concise battery banner, Account/Orders & Preferences/Support cards.
class DxHomePage extends StatefulWidget {
  const DxHomePage({super.key, required this.store, this.colors, this.onOpenSkyDial});
  final DxStore store;
  final DxColors? colors;
  final VoidCallback? onOpenSkyDial;
  @override
  State<DxHomePage> createState() => _DxHomePageState();
}

class _DxHomePageState extends State<DxHomePage> {
  final _scrollCtrl = ScrollController();
  bool _skyExpanded = false;

  @override
  void initState() {
    super.initState();
    unawaited(widget.store.loadSupport());
  }

  @override
  void dispose() {
    _scrollCtrl.dispose();
    super.dispose();
  }

  void _copy(String value, DxL l) {
    if (value.isEmpty) return;
    HapticFeedback.selectionClick();
    Clipboard.setData(ClipboardData(text: value));
    DxToast.show('${l.copied} $value');
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store.walletVersion,
      builder: (context, _) {
        final s = widget.store;
        final c = widget.colors ?? DxColors.of(s.skyPalette.isLightUi);
        final l = s.l;
        final bot = MediaQuery.viewPaddingOf(context).bottom;
        final topupPill = _walletPill(c.focalBg, l.topup, c.focalInk);
        final ordersPill = _walletPill(c.glassLight, '${l.ordersAndBills} · ${s.orderCount}', c.inkSoft);
        final support = (s.supportContact ?? '').trim();

        return SafeArea(
          bottom: false,
          child: ListView(
            controller: _scrollCtrl,
            physics: const BouncingScrollPhysics(),
            padding: EdgeInsets.fromLTRB(16, 12, 16, DxSpace.dockScrollBottom(bot) + 24),
            children: [
                  if (s.isTeamMember)
                    Container(
                      padding: const EdgeInsets.all(18),
                      decoration: BoxDecoration(color: c.glassStrong, borderRadius: BorderRadius.circular(18)),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          Icon(Icons.groups_rounded, size: 16, color: c.accent),
                          const SizedBox(width: 6),
                          Text(s.zh ? '团队工作账号' : 'Team Workspace Account', style: DxType.meta(c.accent, semi: true)),
                        ]),
                        const SizedBox(height: 6),
                        Text(s.teamName.isNotEmpty ? s.teamName : (s.zh ? '团队号池' : 'Team Workspace'), style: DxType.hero(c.ink).copyWith(fontSize: 22)),
                        const SizedBox(height: 10),
                        Container(height: 1, color: c.divider),
                        const SizedBox(height: 10),
                        Text(
                          s.zh
                              ? '当前已分配 ${s.lines.length} 个号码 · 号码与发信权限由团队管理员统一配置，无需个人充值或续费。'
                              : '${s.lines.length} assigned line(s) · Lines and messaging tiers are managed by your team administrator.',
                          style: DxType.meta(c.inkSoft),
                        ),
                      ]),
                    )
                  else
                    Container(
                      padding: const EdgeInsets.all(18),
                      decoration: BoxDecoration(color: c.glassStrong, borderRadius: BorderRadius.circular(18)),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(l.wallet, style: DxType.meta(c.inkMuted, semi: true)),
                        const SizedBox(height: 4),
                        Text('\$${s.balanceTotal.toStringAsFixed(2)}', style: DxType.hero(c.ink)),
                        const SizedBox(height: 12),
                        Container(height: 1, color: c.divider),
                        const SizedBox(height: 12),
                        Row(children: [
                          Text('${l.cash} \$${s.balanceCash.toStringAsFixed(2)}', style: DxType.meta(c.inkSoft, mono: true)),
                          Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Text('·', style: DxType.meta(c.inkMuted))),
                          Text('${l.bonus} \$${s.balanceBonus.toStringAsFixed(2)}', style: DxType.meta(c.inkSoft, mono: true)),
                        ]),
                        const SizedBox(height: 16),
                        Row(children: [
                          Expanded(child: DxPress(onTap: () => showDxTopupMorph(context, s, c, topupPill), child: topupPill)),
                          const SizedBox(width: 10),
                          Expanded(child: DxPress(onTap: () => showDxOrdersMorph(context, s, c, ordersPill), child: ordersPill)),
                        ]),
                      ]),
                    ),
                  if (!s.batteryExempt) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                      decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18)),
                      child: Row(children: [
                        Icon(Icons.notifications_active_outlined, size: 18, color: c.amber),
                        const SizedBox(width: 10),
                        Expanded(child: Text(l.bgOff, style: DxType.sub(c.inkSoft))),
                        const SizedBox(width: 10),
                        DxPress(
                          onTap: () { HapticFeedback.mediumImpact(); s.enableBatteryExempt(); DxToast.show(l.bgOn); },
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                            decoration: BoxDecoration(color: c.glassLight, borderRadius: BorderRadius.circular(DxRadius.pill)),
                            child: Text(l.enable, style: DxType.meta(c.ink, semi: true)),
                          ),
                        ),
                      ]),
                    ),
                  ],
                  const SizedBox(height: 12),
                  _glassCard(c, [
                    if (!s.isTeamMember) ...[
                      _row(Icons.receipt_long_rounded, c.inkSoft, l.ordersRow, DxType.body(c.inkSoft),
                          _chevronValue(c, s.orderCount > 0 ? '${s.orderCount}' : null, mono: true),
                          () { HapticFeedback.selectionClick(); showDxOrdersMorph(context, s, c, const SizedBox.shrink()); }),
                      DxHairline(color: c.divider, left: 44, right: 16),
                    ],
                    _row(Icons.person_outline_rounded, c.inkSoft, l.nicknameRow, DxType.body(c.inkSoft),
                        _chevronValue(c, s.userDisplayName.isNotEmpty ? s.userDisplayName : l.notSet, maxWidth: 160),
                        () { HapticFeedback.selectionClick(); showDxNicknameSheet(context, s, c); }),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.mail_outline_rounded, c.inkSoft, s.isTeamMember ? (s.zh ? '登录账号' : 'Login ID') : l.emailRow, DxType.body(c.inkSoft),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 190),
                          child: Text(s.userEmail, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.right, style: DxType.meta(c.inkMuted, mono: true)),
                        ),
                        () => _copy(s.userEmail, l)),
                    if (s.userPublicNo.isNotEmpty) ...[
                      DxHairline(color: c.divider, left: 44, right: 16),
                      _row(Icons.badge_outlined, c.inkSoft, l.accountIdRow, DxType.body(c.inkSoft),
                          Text(s.userPublicNo, style: DxType.meta(c.inkMuted, mono: true)),
                          () => _copy(s.userPublicNo, l)),
                    ],
                  ]),
                  const SizedBox(height: 14),
                  _glassCard(c, [
                    _skyHeaderRow(s, c, l),
                    AnimatedSize(
                      duration: const Duration(milliseconds: 220), curve: DxM.smooth, alignment: Alignment.topCenter,
                      child: _skyExpanded ? _skyExpandedBody(s, c, l) : const SizedBox.shrink(),
                    ),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.translate_rounded, c.inkSoft, l.langFullRow, DxType.body(c.inkSoft),
                        Text(l.langVal, style: DxType.body(c.ink, semi: true)), () { HapticFeedback.selectionClick(); s.toggleLang(); }),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.rate_review_outlined, c.inkSoft, l.feedbackRow, DxType.body(c.inkSoft),
                        _chevronValue(c, null),
                        () { HapticFeedback.selectionClick(); showDxFeedbackSheet(context, s, c, appVersion: DxUpdater.displayVersion); }),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.support_agent_rounded, c.inkSoft, l.tgSupportRow, DxType.body(c.inkSoft),
                        _chevronValue(c, support.isNotEmpty ? support : null, maxWidth: 130),
                        () { HapticFeedback.selectionClick(); showDxSupportSheet(context, s, c); }),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.system_update_rounded, c.accent, l.versionUpdateRow, DxType.body(c.inkSoft),
                        Text(DxUpdater.displayVersion, style: DxType.meta(c.inkMuted, mono: true)),
                        () { HapticFeedback.selectionClick(); DxUpdater.checkByHand(context, zh: s.zh); }),
                    DxHairline(color: c.divider, left: 44, right: 16),
                    _row(Icons.logout_rounded, c.red, l.signOutRow, DxType.body(c.red, semi: true), null,
                        () { HapticFeedback.mediumImpact(); s.logout(); }),
                  ]),
                ],
              ),
        );
      },
    );
  }

  Widget _glassCard(DxColors c, List<Widget> children) => Container(
        decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
      );

  Widget _chevronValue(DxColors c, String? val, {bool mono = false, double maxWidth = 140}) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (val != null && val.isNotEmpty) ...[
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: maxWidth),
              child: Text(val, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.right, style: DxType.meta(c.inkMuted, mono: mono)),
            ),
            const SizedBox(width: 4),
          ],
          Icon(Icons.chevron_right_rounded, size: 18, color: c.inkMuted),
        ],
      );

  Widget _walletPill(Color bg, String label, Color fg) => Container(
        height: 44, alignment: Alignment.center,
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(13)),
        child: Text(label, style: DxType.sub(fg, semi: true)),
      );

  Widget _row(IconData icon, Color iconCol, String label, TextStyle style, Widget? trailing, VoidCallback onTap) => DxPress(
        scale: 0.99, onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(children: [
            Icon(icon, size: 18, color: iconCol), const SizedBox(width: 10),
            Expanded(child: Text(label, style: style)), ?trailing,
          ]),
        ),
      );

  Widget _skyHeaderRow(DxStore s, DxColors c, DxL l) => DxPress(
        scale: 0.99,
        onTap: () {
          HapticFeedback.selectionClick();
          final next = !_skyExpanded;
          setState(() => _skyExpanded = next);
          if (next) {
            Future<void>.delayed(const Duration(milliseconds: 240), () {
              if (!mounted || !_scrollCtrl.hasClients) return;
              final pos = _scrollCtrl.position;
              final target = (pos.pixels + 170).clamp(0.0, pos.maxScrollExtent);
              _scrollCtrl.animateTo(target, duration: const Duration(milliseconds: 240), curve: DxM.decel);
            });
          }
        },
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(children: [
            Icon(Icons.wb_twilight_rounded, size: 18, color: c.inkSoft), const SizedBox(width: 10),
            Text(l.skyThemeSection, style: DxType.body(c.inkSoft)), const SizedBox(width: 10),
            Expanded(
              child: Text('${s.skyMood} · ${l.skyStyleName(s.skyStyle)}',
                  maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.right, style: DxType.meta(c.inkMuted)),
            ),
            const SizedBox(width: 4),
            AnimatedRotation(
              turns: _skyExpanded ? 0.5 : 0.0, duration: const Duration(milliseconds: 220), curve: DxM.smooth,
              child: Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: c.inkMuted),
            ),
          ]),
        ),
      );

  Widget _skyExpandedBody(DxStore s, DxColors c, DxL l) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        DxHairline(color: c.divider, left: 44, right: 16),
        _skySubRow(c, l.skyStyleRow, l.skyStyleName(s.skyStyle), s.toggleSkyStyle),
        DxHairline(color: c.divider, left: 44, right: 16),
        Padding(
          padding: const EdgeInsets.fromLTRB(44, 12, 16, 12),
          child: DxPress(
            scale: 0.99, onTap: () { HapticFeedback.selectionClick(); s.toggleLockDusk(); },
            child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(l.skyLockDusk, style: DxType.sub(c.inkSoft)),
              AnimatedContainer(
                duration: const Duration(milliseconds: 200), width: 44, height: 24, padding: const EdgeInsets.all(2),
                decoration: BoxDecoration(color: s.lockDusk ? c.accent : c.glassLight, borderRadius: BorderRadius.circular(DxRadius.pill)),
                child: AnimatedAlign(
                  duration: const Duration(milliseconds: 200), curve: DxM.spring,
                  alignment: s.lockDusk ? Alignment.centerRight : Alignment.centerLeft,
                  child: Container(width: 20, height: 20, decoration: BoxDecoration(color: s.lockDusk ? c.ink : c.inkSoft, shape: BoxShape.circle)),
                ),
              ),
            ]),
          ),
        ),
        if (widget.onOpenSkyDial != null) ...[
          DxHairline(color: c.divider, left: 44, right: 16),
          DxPress(
            scale: 0.99, onTap: () { HapticFeedback.selectionClick(); widget.onOpenSkyDial!(); },
            child: Padding(
              padding: const EdgeInsets.fromLTRB(44, 12, 16, 14),
              child: Row(children: [
                Icon(Icons.schedule_rounded, size: 16, color: c.accent), const SizedBox(width: 8),
                Expanded(child: Text(l.openSkyDial, style: DxType.sub(c.accent, semi: true))),
                Icon(Icons.chevron_right_rounded, size: 17, color: c.accent),
              ]),
            ),
          ),
        ],
      ]);

  Widget _skySubRow(DxColors c, String label, String val, VoidCallback onTap) => DxPress(
        scale: 0.99, onTap: () { HapticFeedback.selectionClick(); onTap(); },
        child: Padding(
          padding: const EdgeInsets.fromLTRB(44, 12, 16, 12),
          child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            Text(label, style: DxType.sub(c.inkSoft)), const SizedBox(width: 12), Text(val, style: DxType.sub(c.ink, semi: true)),
          ]),
        ),
      );
}
