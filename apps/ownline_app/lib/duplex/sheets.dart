import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/areas.dart';
import 'dx_api.dart';
import 'dx_track.dart';
import 'i18n.dart';
import 'motion.dart';
import 'renew_line_screen.dart';
import 'store.dart';
import 'tokens.dart';

// ============================================================================
// Shared Manus-Style Commerce Helpers & Form Primitives
// ============================================================================

String dxUsd(int cents) => '\$${(cents / 100.0).toStringAsFixed(2)}';

const List<DxCapabilityOfferDto> kDxDefaultCaps = [
  DxCapabilityOfferDto(code: 'RECEIVE', surchargePer30d: 0, purchasable: true),
  DxCapabilityOfferDto(code: 'SEND', surchargePer30d: 0, purchasable: true),
  DxCapabilityOfferDto(code: 'MMS', surchargePer30d: 0, purchasable: true),
  DxCapabilityOfferDto(code: 'MMS_VOICE', surchargePer30d: 0, purchasable: true),
  DxCapabilityOfferDto(code: 'VOICE', surchargePer30d: 0, purchasable: true),
];

BoxDecoration dxBox(Color? bg, {double r = 16, Color? border, double bw = 1, List<BoxShadow>? shadow, bool circle = false}) => BoxDecoration(
  color: bg, shape: circle ? BoxShape.circle : BoxShape.rectangle,
  borderRadius: circle ? null : BorderRadius.circular(r),
  border: border == null ? null : Border.all(color: border, width: bw),
  boxShadow: shadow,
);

/// Clean Manus-style radio / check indicator (neutral high-contrast, zero muddy blue).
Widget dxSelectionBadge(bool sel, DxColors c) => AnimatedContainer(
  duration: const Duration(milliseconds: 160),
  width: 20, height: 20, alignment: Alignment.center,
  decoration: dxBox(sel ? c.focalBg : Colors.transparent, circle: true, border: sel ? null : c.rimStrong, bw: 1.5),
  child: sel ? Container(width: 7, height: 7, decoration: BoxDecoration(color: c.focalInk, shape: BoxShape.circle)) : null,
);

Widget dxErrorBanner(DxColors c, String msg) => Container(
  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
  decoration: dxBox(c.redBg, r: 12),
  child: Row(children: [
    Icon(Icons.error_outline_rounded, size: 16, color: c.red),
    const SizedBox(width: 8),
    Expanded(child: Text(msg, style: DxType.meta(c.red, semi: true))),
  ]),
);

/// Flat, borderless Manus-style empty state sitting directly on the page canvas (zero box-inside-box).
Widget dxEmptyBox(DxColors c, String msg, {Color? bg, Color? textColor, Widget? action, IconData? icon, String? subtitle}) => Padding(
  padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 36),
  child: Column(mainAxisSize: MainAxisSize.min, children: [
    if (icon != null) ...[
      Icon(icon, size: 38, color: c.inkFaint),
      const SizedBox(height: 14),
    ],
    Text(msg, textAlign: TextAlign.center, style: DxType.body(textColor ?? c.inkMuted, semi: textColor != null)),
    if (subtitle != null && subtitle.isNotEmpty) ...[
      const SizedBox(height: 6),
      Text(subtitle, textAlign: TextAlign.center, style: DxType.meta(c.inkFaint)),
    ],
    if (action != null) ...[const SizedBox(height: 18), action],
  ]),
);

Widget dxPillBtn(
  DxColors c, {
  required String label, VoidCallback? onTap, Color? bg, Color? fg,
  double height = 48, double scale = 0.975, double opacity = 1.0, bool mono = false, EdgeInsetsGeometry? padding, Color? border,
}) {
  final s = DxType.sub(fg ?? c.focalInk, semi: true);
  return DxPress(
    scale: onTap == null ? 1.0 : scale, onTap: onTap,
    child: Opacity(
      opacity: opacity,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 160), height: height, padding: padding, alignment: Alignment.center,
        decoration: dxBox(bg ?? c.focalBg, r: 14, border: border),
        child: Text(label, style: mono ? s.copyWith(fontFamily: 'JetBrainsMono', fontFeatures: const [FontFeature.tabularFigures()]) : s),
      ),
    ),
  );
}

/// Manus-style segmented control (120Hz GPU-friendly sliding indicator pill, zero shadow-blur jank).
Widget dxSegmentedToggle(DxColors c, {required List<String> labels, required int active, required ValueChanged<int> onChanged, bool expand = false}) {
  final n = labels.length;
  final clamped = n <= 0 ? 0 : active.clamp(0, n - 1);
  if (!expand || n <= 1) {
    return RepaintBoundary(
      child: Container(
        padding: const EdgeInsets.all(3),
        decoration: dxBox(c.field, r: 12),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (int i = 0; i < n; i++)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () {
                  if (i == clamped) return;
                  HapticFeedback.selectionClick();
                  onChanged(i);
                },
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 180),
                  curve: Curves.easeOutCubic,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  alignment: Alignment.center,
                  decoration: dxBox(i == clamped ? c.card : Colors.transparent, r: 9.5),
                  child: Text(labels[i], style: DxType.meta(i == clamped ? c.ink : c.inkMuted, semi: i == clamped)),
                ),
              ),
          ],
        ),
      ),
    );
  }

  final alignX = -1.0 + (2.0 * clamped) / (n - 1);
  return RepaintBoundary(
    child: Container(
      height: 40,
      padding: const EdgeInsets.all(3),
      decoration: dxBox(c.field, r: 12),
      child: Stack(
        fit: StackFit.expand,
        children: [
          AnimatedAlign(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOutCubic,
            alignment: Alignment(alignX, 0),
            child: FractionallySizedBox(
              widthFactor: 1.0 / n,
              heightFactor: 1.0,
              child: DecoratedBox(
                decoration: dxBox(c.card, r: 9.5, border: c.rim, bw: 0.6),
              ),
            ),
          ),
          Row(
            children: [
              for (int i = 0; i < n; i++)
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      if (i == clamped) return;
                      HapticFeedback.selectionClick();
                      onChanged(i);
                    },
                    child: Center(
                      child: AnimatedDefaultTextStyle(
                        duration: const Duration(milliseconds: 180),
                        curve: Curves.easeOutCubic,
                        style: DxType.meta(i == clamped ? c.ink : c.inkMuted, semi: i == clamped),
                        child: Text(labels[i], maxLines: 1, overflow: TextOverflow.ellipsis),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    ),
  );
}

Widget dxTopupChip(BuildContext context, DxStore store, DxColors c, {required VoidCallback onReturned, bool amber = true}) => DxPress(
  onTap: () async {
    HapticFeedback.selectionClick();
    DxTrack.instance.log('topup_prompt', const {'source': 'balance_chip'});
    await showDxTopupMorph(context, store, c, const SizedBox.shrink());
    onReturned();
  },
  child: Container(
    padding: EdgeInsets.symmetric(horizontal: amber ? 12 : 10, vertical: amber ? 6 : 4),
    decoration: dxBox(amber ? c.amber.withValues(alpha: 0.14) : c.focalBg, r: DxRadius.pill),
    child: Text(store.l.goTopUp, style: DxType.meta(amber ? c.amber : c.focalInk, semi: true)),
  ),
);

Widget _tag(String text, Color fg, Color bg) => Container(
  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
  decoration: dxBox(bg, r: 6),
  child: Text(text, style: DxType.meta(fg, semi: true).copyWith(fontSize: 10.5)),
);

Widget _pairGrid(List<Widget> items, {Widget? oddTail}) {
  final rows = <Widget>[];
  for (int i = 0; i < items.length; i += 2) {
    if (i > 0) rows.add(const SizedBox(height: 10));
    rows.add(i + 1 < items.length
        ? IntrinsicHeight(child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [Expanded(child: items[i]), const SizedBox(width: 10), Expanded(child: items[i + 1])]))
        : items[i]);
  }
  if (oddTail != null) { if (rows.isNotEmpty) rows.add(const SizedBox(height: 10)); rows.add(oddTail); }
  return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows);
}

/// Manus-style selectable option card (flat clean surface, crisp ink outline when selected).
Widget _selectCard(DxColors c, {required bool sel, required double minH, required EdgeInsets pad, required VoidCallback onTap, required List<Widget> header, required Widget body}) => DxPress(
  scale: 0.98, onTap: () { HapticFeedback.selectionClick(); onTap(); },
  child: ConstrainedBox(
    constraints: BoxConstraints(minHeight: minH),
    child: AnimatedContainer(
      duration: const Duration(milliseconds: 150), padding: pad,
      decoration: dxBox(c.card, r: 16, border: sel ? c.ink : c.divider, bw: sel ? 1.6 : 0.8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Row(children: [Expanded(child: Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: header)), const SizedBox(width: 6), dxSelectionBadge(sel, c)]),
        body,
      ]),
    ),
  ),
);

/// Shared capability tier selector (purchasable tiers side-by-side + optional locked footnote).
Widget dxCapabilityGrid({
  required DxColors c, required DxL l, required List<DxCapabilityOfferDto> allCaps,
  required DxCapabilityOfferDto? selectedCap, required DxPlanOptionDto? selectedPlan,
  required ValueChanged<DxCapabilityOfferDto> onSelect, String? currentCode, bool showRecommended = false,
}) {
  final caps = allCaps.where((x) => x.purchasable).toList();
  if (caps.isEmpty) return const SizedBox.shrink();
  final recCode = caps.any((x) => x.code.toUpperCase() == 'VOICE')
      ? 'VOICE'
      : (caps.any((x) => x.code.toUpperCase() == 'MMS') ? 'MMS' : 'SEND');
  return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    _pairGrid([
      for (final cap in caps)
        (() {
          final code = cap.code.toUpperCase();
          final sel = selectedCap?.code == cap.code;
          final isCur = currentCode != null && currentCode == cap.code;
          final sur = cap.surchargeForDays(selectedPlan?.days ?? 30), total = (selectedPlan?.points ?? 0) + sur;
          return _selectCard(
            c, sel: sel, minH: 112, pad: const EdgeInsets.all(14), onTap: () => onSelect(cap),
            header: [
              Text(l.tierShort(code), style: DxType.sub(c.ink, semi: true)),
              if (isCur) _tag(l.currentTag, c.inkSoft, c.field)
              else if (showRecommended && code == recCode) _tag(l.zh ? '推荐' : 'Best', c.accent, c.accent.withValues(alpha: 0.14)),
            ],
            body: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const SizedBox(height: 6),
              Text(l.tierDesc(code), maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted)),
              const SizedBox(height: 10),
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                Text(dxUsd(total), style: DxType.title(c.ink, mono: true)),
                if (sur > 0) Text('+${dxUsd(sur)}', style: DxType.meta(c.inkMuted, mono: true)),
              ]),
            ]),
          );
        })(),
    ]),
    if (allCaps.any((x) => !x.purchasable)) ...[
      const SizedBox(height: 8),
      SizedBox(height: 18, child: Align(alignment: Alignment.centerLeft, child: Text(l.futureTiersNote, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkFaint)))),
    ],
  ]);
}

/// Shared 2-column duration grid with exact capability surcharge parity & odd full-span tail.
Widget dxDurationGrid({
  required DxColors c, required DxL l, required List<DxPlanOptionDto> options,
  required DxPlanOptionDto? selectedPlan, required DxCapabilityOfferDto? selectedCap,
  required ValueChanged<DxPlanOptionDto> onSelect, bool showPlusPrefix = true,
}) {
  if (options.isEmpty) return const SizedBox.shrink();
  final base = options.where((o) => o.days == 30).firstOrNull ?? options.first;
  final basePer30d = ((base.points + (selectedCap?.surchargeForDays(base.days) ?? 0)) * 30 / math.max(1, base.days)).round();
  Widget card(DxPlanOptionDto opt, bool full) {
    final sel = selectedPlan?.days == opt.days, total = opt.points + (selectedCap?.surchargeForDays(opt.days) ?? 0);
    final per30d = (total * 30 / math.max(1, opt.days)).round();
    final save = (opt.days > base.days && basePer30d > 0 && per30d < basePer30d) ? (((basePer30d - per30d) / basePer30d) * 100).round() : 0;
    final p = showPlusPrefix ? '+' : '';
    return _selectCard(
      c, sel: sel, minH: 84, pad: const EdgeInsets.symmetric(horizontal: 14, vertical: 12), onTap: () => onSelect(opt),
      header: [
        Text(l.zh ? '$p${opt.days} 天' : '$p${opt.days}d', style: DxType.sub(c.ink, semi: true)),
        if (full && opt.days >= 360) _tag(l.annualDealTag, c.amber, c.amber.withValues(alpha: 0.14))
        else if (save >= 3) _tag(l.savePct(save), c.green, c.green.withValues(alpha: 0.14)),
      ],
      body: Padding(
        padding: const EdgeInsets.only(top: 8),
        child: full
            ? Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                Text(dxUsd(total), style: DxType.title(c.ink, mono: true)),
                Text(l.equivPer30d(dxUsd(per30d)), style: DxType.meta(c.inkMuted, mono: true)),
              ])
            : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(dxUsd(total), style: DxType.title(c.ink, mono: true)),
                const SizedBox(height: 2),
                Text(l.equivPer30d(dxUsd(per30d)), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted, mono: true)),
              ]),
      ),
    );
  }
  final pairs = options.length.isOdd ? options.length - 1 : options.length;
  return _pairGrid([for (int i = 0; i < pairs; i++) card(options[i], false)], oddTail: options.length.isOdd ? card(options.last, true) : null);
}

/// Shared Manus-style full-page scaffold: clean neutral canvas, `<` back + centered title, optional footer.
class DxManusPage extends StatelessWidget {
  const DxManusPage({
    super.key,
    required this.c,
    required this.title,
    required this.body,
    this.trailing,
    this.progress,
    this.bottomBar,
    this.onBack,
    this.canPop = true,
    this.resizeToAvoidBottomInset = true,
  });

  final DxColors c;
  final String title;
  final Widget body;
  final Widget? trailing;
  final double? progress;
  final Widget? bottomBar;
  final VoidCallback? onBack;
  final bool canPop;
  final bool resizeToAvoidBottomInset;

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: c.isLight ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
      child: PopScope(
        canPop: canPop,
        child: Scaffold(
          backgroundColor: c.pageBg,
          resizeToAvoidBottomInset: resizeToAvoidBottomInset,
          body: Stack(children: [
            SafeArea(
              bottom: false,
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                SizedBox(
                  height: 52,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    child: Stack(alignment: Alignment.center, children: [
                      Align(
                        alignment: Alignment.centerLeft,
                        child: DxPress(
                          scale: 0.90,
                          onTap: canPop ? (onBack ?? () { HapticFeedback.selectionClick(); Navigator.pop(context); }) : null,
                          child: Opacity(
                            opacity: canPop ? 1.0 : 0.35,
                            child: SizedBox(width: 44, height: 44, child: Center(child: Icon(Icons.chevron_left_rounded, size: 26, color: c.ink))),
                          ),
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 56),
                        child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: DxType.title(c.ink)),
                      ),
                      if (trailing != null)
                        Align(alignment: Alignment.centerRight, child: Padding(padding: const EdgeInsets.only(right: 10), child: trailing!)),
                    ]),
                  ),
                ),
                if (progress != null)
                  SizedBox(
                    height: 2,
                    child: Stack(fit: StackFit.expand, children: [
                      ColoredBox(color: c.divider),
                      AnimatedFractionallySizedBox(
                        duration: const Duration(milliseconds: 260), curve: DxM.decel,
                        alignment: Alignment.centerLeft, widthFactor: progress!.clamp(0.0, 1.0),
                        child: ColoredBox(color: c.ink),
                      ),
                    ]),
                  ),
                Expanded(child: body),
                if (bottomBar != null)
                  Container(
                    padding: EdgeInsets.fromLTRB(20, 12, 20, MediaQuery.viewPaddingOf(context).bottom + 14),
                    decoration: BoxDecoration(color: c.pageBg, border: Border(top: BorderSide(color: c.divider, width: 0.6))),
                    child: bottomBar!,
                  ),
              ]),
            ),
            DxToastView(colors: c, topOffset: 56),
          ]),
        ),
      ),
    );
  }
}

/// Clean Manus grouped card (zero outer border, subtle rounded surface).
Widget dxManusCard(DxColors c, Widget child, {EdgeInsetsGeometry? padding}) => Container(
  padding: padding,
  decoration: dxBox(c.card, r: 16),
  child: child,
);

/// Clean borderless Manus form text field sitting inside a single flat card.
Widget dxManusInput(
  DxColors c, {
  required TextEditingController controller,
  required String hint,
  int maxLength = 40,
  int minLines = 1,
  int maxLines = 1,
  bool autofocus = false,
  TextInputType? keyboardType,
  TextInputAction? textInputAction,
  ValueChanged<String>? onSubmitted,
  ValueChanged<String>? onChanged,
  Widget? suffix,
}) => dxManusCard(
  c,
  Padding(
    padding: EdgeInsets.symmetric(horizontal: 16, vertical: maxLines > 1 ? 12 : 6),
    child: Row(crossAxisAlignment: maxLines > 1 ? CrossAxisAlignment.start : CrossAxisAlignment.center, children: [
      Expanded(
        child: TextField(
          controller: controller,
          autofocus: autofocus,
          minLines: minLines,
          maxLines: maxLines,
          maxLength: maxLength,
          keyboardType: keyboardType,
          textInputAction: textInputAction,
          onSubmitted: onSubmitted,
          onChanged: onChanged,
          style: DxType.body(c.ink),
          decoration: InputDecoration(
            hintText: hint,
            hintStyle: DxType.body(c.inkFaint),
            border: InputBorder.none,
            counterText: '',
            isDense: maxLines == 1,
            contentPadding: EdgeInsets.symmetric(vertical: maxLines > 1 ? 2 : 10),
          ),
        ),
      ),
      ?suffix,
    ]),
  ),
);

// ============================================================================
// Line Switcher Anchored Popover (Manus Compact Dropdown Style)
// ============================================================================

Future<void> showDxLineSwitcherMorph(BuildContext context, DxStore store, DxColors c, Widget closedPill) {
  final l = store.l, n = store.lines.length;
  return showDxMorph<void>(
    context, colors: c, closed: closedPill, openBelow: true,
    size: Size(288, math.min(340.0, 16.0 + n * 48.0 + 9.0 + 46.0)),
    builder: (ctx) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 6),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Flexible(
          child: SingleChildScrollView(
            physics: const BouncingScrollPhysics(),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              for (int i = 0; i < n; i++)
                DxPress(
                  scale: 0.985,
                  onTap: () { HapticFeedback.selectionClick(); Navigator.pop(ctx); store.switchLine(i); },
                  child: Container(
                    height: 48, padding: const EdgeInsets.symmetric(horizontal: 12),
                    decoration: dxBox(i == store.activeLineIdx ? c.field : Colors.transparent, r: 12),
                    child: Row(children: [
                      SizedBox(
                        width: 18,
                        child: i == store.activeLineIdx
                            ? Icon(Icons.check_rounded, size: 16, color: c.ink)
                            : Center(child: Container(width: 6, height: 6, decoration: dxBox(store.lines[i].isExpiring ? c.amber : c.green, circle: true))),
                      ),
                      const SizedBox(width: 8),
                      Expanded(child: FittedBox(
                        fit: BoxFit.scaleDown, alignment: Alignment.centerLeft,
                        child: Text(store.lines[i].full, maxLines: 1, style: DxType.sub(i == store.activeLineIdx ? c.ink : c.inkSoft, semi: i == store.activeLineIdx).copyWith(fontFamily: 'JetBrainsMono')),
                      )),
                      const SizedBox(width: 8),
                      Text(l.tierShort(dxCodeFromTier(store.lines[i].tier)), style: DxType.meta(c.inkMuted)),
                    ]),
                  ),
                ),
            ]),
          ),
        ),
        if (!store.isTeamMember) ...[
          Container(height: 1, margin: const EdgeInsets.symmetric(vertical: 4, horizontal: 10), color: c.divider),
          DxPress(
            scale: 0.985,
            onTap: () { HapticFeedback.selectionClick(); Navigator.pop(ctx); showDxBuyLineSheet(context, store, c); },
            child: SizedBox(
              height: 44,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.add_rounded, size: 18, color: c.ink), const SizedBox(width: 8), Text(l.addNewLine, style: DxType.sub(c.ink, semi: true))]),
                  Text(l.fromPriceMonthly, style: DxType.meta(c.inkMuted, mono: true)),
                ]),
              ),
            ),
          ),
        ],
      ]),
    ),
  );
}

// ============================================================================
// 57 US Area Cities Directory
// ============================================================================

const Map<String, (String zh, String en, String st)> _kUsAreaCities = {
  '201': ('新泽西', 'Jersey City', 'NJ'), '202': ('华盛顿', 'Washington', 'DC'), '206': ('西雅图', 'Seattle', 'WA'), '212': ('纽约 · 曼哈顿', 'New York', 'NY'),
  '213': ('洛杉矶', 'Los Angeles', 'CA'), '214': ('达拉斯', 'Dallas', 'TX'), '215': ('费城', 'Philadelphia', 'PA'), '267': ('费城', 'Philadelphia', 'PA'),
  '281': ('休斯顿', 'Houston', 'TX'), '303': ('丹佛', 'Denver', 'CO'), '305': ('迈阿密', 'Miami', 'FL'), '310': ('洛杉矶', 'Los Angeles', 'CA'),
  '312': ('芝加哥', 'Chicago', 'IL'), '313': ('底特律', 'Detroit', 'MI'), '314': ('圣路易斯', 'St. Louis', 'MO'), '323': ('洛杉矶', 'Los Angeles', 'CA'),
  '332': ('纽约', 'New York', 'NY'), '334': ('蒙哥马利', 'Montgomery', 'AL'), '347': ('纽约', 'New York', 'NY'), '404': ('亚特兰大', 'Atlanta', 'GA'),
  '407': ('奥兰多', 'Orlando', 'FL'), '408': ('圣何塞', 'San Jose', 'CA'), '412': ('匹兹堡', 'Pittsburgh', 'PA'), '415': ('旧金山', 'San Francisco', 'CA'),
  '424': ('洛杉矶', 'Los Angeles', 'CA'), '469': ('达拉斯', 'Dallas', 'TX'), '480': ('凤凰城', 'Phoenix', 'AZ'), '503': ('波特兰', 'Portland', 'OR'),
  '504': ('新奥尔良', 'New Orleans', 'LA'), '512': ('奥斯汀', 'Austin', 'TX'), '602': ('凤凰城', 'Phoenix', 'AZ'), '607': ('纽约上州', 'Upstate NY', 'NY'),
  '612': ('明尼阿波利斯', 'Minneapolis', 'MN'), '615': ('纳什维尔', 'Nashville', 'TN'), '617': ('波士顿', 'Boston', 'MA'), '619': ('圣地亚哥', 'San Diego', 'CA'),
  '626': ('洛杉矶', 'Los Angeles', 'CA'), '628': ('旧金山', 'San Francisco', 'CA'), '631': ('纽约 · 长岛', 'Long Island', 'NY'), '646': ('纽约', 'New York', 'NY'),
  '702': ('拉斯维加斯', 'Las Vegas', 'NV'), '703': ('北弗吉尼亚', 'Northern VA', 'VA'), '713': ('休斯顿', 'Houston', 'TX'), '718': ('纽约', 'New York', 'NY'),
  '747': ('洛杉矶', 'Los Angeles', 'CA'), '773': ('芝加哥', 'Chicago', 'IL'), '786': ('迈阿密', 'Miami', 'FL'), '801': ('盐湖城', 'Salt Lake City', 'UT'),
  '808': ('夏威夷', 'Hawaii', 'HI'), '813': ('坦帕', 'Tampa', 'FL'), '818': ('洛杉矶', 'Los Angeles', 'CA'), '872': ('芝加哥', 'Chicago', 'IL'),
  '917': ('纽约', 'New York', 'NY'), '919': ('罗利', 'Raleigh', 'NC'), '929': ('纽约', 'New York', 'NY'), '959': ('康涅狄格', 'Hartford', 'CT'),
  '973': ('纽瓦克', 'Newark', 'NJ'),
};

String _dxAreaLabel(DxAreaStockDto a, {required bool zh}) {
  final hit = _kUsAreaCities[a.code];
  if (hit != null) return zh ? '${hit.$1} · ${hit.$3}' : '${hit.$2}, ${hit.$3}';
  final info = areaInfo(a.code);
  if (zh) return info.zh;
  final city = (a.city != null && a.city!.isNotEmpty) ? a.city! : info.city;
  return '$city${(a.state != null && a.state!.isNotEmpty && a.state != 'US') ? ', ${a.state}' : ''}';
}

// ============================================================================
// 4-Step Real Number Purchase Flow (Manus Full-Page Slide Route)
// ============================================================================

Future<void> showDxBuyLineSheet(BuildContext context, DxStore store, DxColors c) {
  if (store.isTeamMember) {
    DxToast.show(store.zh ? '团队账号由管理员统一分配号码' : 'Lines are assigned by your team administrator');
    return Future.value();
  }
  return Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => _DxBuyLineWizard(store: store, colors: c)));
}

class _DxBuyLineWizard extends StatefulWidget {
  const _DxBuyLineWizard({required this.store, required this.colors});
  final DxStore store;
  final DxColors colors;

  @override
  State<_DxBuyLineWizard> createState() => _DxBuyLineWizardState();
}

class _DxBuyLineWizardState extends State<_DxBuyLineWizard> {
  int _step = 0, _stepDir = 1, _payStage = 0; // 0=idle, 1=submitting, 3=activated
  bool _loading = true, _holdPurchased = false, _mmsOnly = false;
  String? _error, _selectedArea, _pendingOrderKey;
  List<DxAreaStockDto> _areas = const [];
  List<DxCatalogNumberDto> _numbers = const [];
  DxCatalogNumberDto? _selectedNumber;
  final _digitsCtrl = TextEditingController();
  DxHoldDto? _hold;
  DxPlanOptionDto? _selectedPlan;
  DxCapabilityOfferDto? _selectedCap;

  @override
  void initState() {
    super.initState();
    DxTrack.instance.log('screen_view', const {'screen': 'pick', 'entry': 'buy'});
    final cached = widget.store.peekCachedAreas();
    if (cached != null) {
      final avail = cached.where((a) => a.available > 0).toList();
      _areas = avail;
      _selectedArea = avail.isNotEmpty ? avail.first.code : null;
      _loading = false;
      if (_selectedArea != null) widget.store.prefetchNumbersForArea(_selectedArea!);
      unawaited(_loadAreas(silent: true));
    } else {
      _loadAreas();
    }
  }

  @override
  void dispose() {
    if (_hold != null && !_holdPurchased) unawaited(widget.store.releaseHold(_hold!.id));
    _digitsCtrl.dispose();
    super.dispose();
  }

  int get _totalCents => (_selectedPlan == null || _selectedCap == null) ? 0 : _selectedPlan!.points + _selectedCap!.surchargeForDays(_selectedPlan!.days);

  Future<void> _loadAreas({bool silent = false}) async {
    if (!silent) setState(() { _loading = true; _error = null; });
    try {
      final avail = (await widget.store.loadAreas(force: silent)).where((a) => a.available > 0).toList();
      if (!mounted) return;
      final next = (_selectedArea != null && avail.any((a) => a.code == _selectedArea)) ? _selectedArea : (avail.isNotEmpty ? avail.first.code : null);
      setState(() { _areas = avail; _selectedArea = next; _loading = false; });
      if (next != null) widget.store.prefetchNumbersForArea(next);
    } catch (e) {
      if (mounted && !silent) setState(() { _error = dxErrorText(e, zh: widget.store.zh); _loading = false; });
    }
  }

  Future<void> _loadNumbers({String digits = '', bool? mmsOnly}) async {
    final area = _selectedArea;
    if (area == null) return;
    final clean = digits.trim();
    final onlyMms = mmsOnly ?? _mmsOnly;
    final cacheKey = onlyMms ? '$area|mms' : area;
    if (clean.isEmpty) {
      final cached = widget.store.peekCachedNumbers(cacheKey);
      if (cached != null) return setState(() { _numbers = cached; _selectedNumber = cached.isNotEmpty ? cached.first : null; _loading = false; _error = null; });
    }
    setState(() { _loading = true; _error = null; });
    try {
      final list = await widget.store.loadNumbersForArea(area, digits: clean, mmsOnly: onlyMms);
      if (mounted) setState(() { _numbers = list; _selectedNumber = list.isNotEmpty ? list.first : null; _loading = false; });
    } catch (e) {
      if (mounted) setState(() { _error = dxErrorText(e, zh: widget.store.zh); _loading = false; });
    }
  }

  Future<bool> _acquireHold() async {
    final num = _selectedNumber;
    if (num == null) return false;
    setState(() { _loading = true; _error = null; });
    try {
      final hold = await widget.store.holdCatalogNumber(num);
      if (!mounted) return false;
      DxTrack.instance.log('pick_hold', const {'success': true});
      final caps = hold.capabilities.isNotEmpty ? hold.capabilities : kDxDefaultCaps;
      final defCap = caps.where((c) => c.code == 'SEND' && c.purchasable).firstOrNull ?? caps.where((c) => c.purchasable).firstOrNull;
      final ready = hold.plans.isNotEmpty && defCap != null;
      if (!ready) unawaited(widget.store.releaseHold(hold.id));
      setState(() {
        _hold = ready ? hold : null;
        _selectedPlan = ready ? hold.plans.first : null;
        _selectedCap = ready ? defCap : null;
        _pendingOrderKey = null;
        _loading = false;
        if (!ready) {
          _error = widget.store.zh ? '该号码暂无可用套餐，请更换其他号码或稍后再试' : 'No plans available for this number right now';
        }
      });
      return ready;
    } catch (e) {
      DxTrack.instance.log('pick_hold', {'success': false, 'reason': dxTrackReason(e)});
      if (mounted) setState(() { _error = dxErrorText(e, zh: widget.store.zh); _loading = false; });
      return false;
    }
  }

  Future<void> _goNext() async {
    if (_loading || _payStage > 0) return;
    HapticFeedback.selectionClick();
    if (_step == 0) {
      if (_selectedArea == null) return;
      final cached = widget.store.peekCachedNumbers(_selectedArea!);
      setState(() {
        _stepDir = 1; _step = 1; _error = null;
        if (cached != null) { _numbers = cached; _selectedNumber = cached.isNotEmpty ? cached.first : null; _loading = false; }
      });
      if (cached == null) await _loadNumbers();
    } else if (_step == 1) {
      if (_selectedNumber == null) return;
      FocusManager.instance.primaryFocus?.unfocus();
      if (await _acquireHold() && mounted) setState(() { _stepDir = 1; _step = 2; });
    } else if (_step == 2) {
      if (_selectedPlan != null && _selectedCap != null) {
        DxTrack.instance.log('screen_view', {
          'screen': 'pick',
          'step': 'checkout',
          'days': _selectedPlan!.days,
          'tier': _selectedCap!.code,
          'enough': widget.store.balanceTotal + 0.001 >= _totalCents / 100.0,
        });
        setState(() { _stepDir = 1; _error = null; _step = 3; });
      }
    } else {
      await _confirmPurchase();
    }
  }

  void _goBackOrClose() {
    if (_payStage > 0) return;
    HapticFeedback.selectionClick();
    FocusManager.instance.primaryFocus?.unfocus();
    if (_step == 0) {
      Navigator.pop(context);
      return;
    }
    if (_loading) return;
    if (_step == 2 && _hold != null) { unawaited(widget.store.releaseHold(_hold!.id)); _hold = null; }
    setState(() { _stepDir = -1; _error = null; _step--; });
  }

  Future<void> _confirmPurchase() async {
    final hold = _hold, plan = _selectedPlan, cap = _selectedCap;
    if (hold == null || plan == null || cap == null || _payStage > 0) return;
    final store = widget.store;
    if (store.balanceTotal + 0.001 < _totalCents / 100.0) { HapticFeedback.heavyImpact(); return setState(() => _error = store.l.insufficientBalance); }
    HapticFeedback.mediumImpact();
    final key = _pendingOrderKey ?? dxUuid4();
    _pendingOrderKey = key;
    setState(() { _error = null; _payStage = 1; });
    try {
      final order = await store.rentHeldNumber(hold: hold, plan: plan, capability: cap, idempotencyKey: key);
      if (!mounted) return;
      _holdPurchased = true;
      HapticFeedback.heavyImpact();
      setState(() => _payStage = 3);
      await Future<void>.delayed(const Duration(milliseconds: 420));
      if (!mounted) return;
      Navigator.pop(context);
      final fmt = dxFormatUsPhone(order.number.isNotEmpty ? order.number : hold.number);
      DxToast.show(store.zh ? '已开通 $fmt' : 'Activated $fmt');
    } catch (e) {
      if (!mounted) return;
      HapticFeedback.heavyImpact();
      if (e is DxApiError && e.code == 'PRICE_CHANGED') {
        _pendingOrderKey = null;
        setState(() { _payStage = 0; _error = dxErrorText(e, zh: store.zh); });
        await _acquireHold();
        return;
      }
      if (e is DxApiError && e.status != 0) _pendingOrderKey = null;
      setState(() { _payStage = 0; _error = dxErrorText(e, zh: store.zh); });
    }
  }

  Widget _optTile(DxColors c, {required bool sel, required VoidCallback onTap, required EdgeInsets pad, required List<Widget> children}) => DxPress(
    scale: 0.985, onTap: () { HapticFeedback.selectionClick(); onTap(); },
    child: AnimatedContainer(
      duration: const Duration(milliseconds: 150),
      padding: pad,
      decoration: dxBox(c.card, r: 16, border: sel ? c.ink : c.divider, bw: sel ? 1.5 : 0.7),
      child: Row(children: [...children, dxSelectionBadge(sel, c)]),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors, l = store.l;
    final titles = [l.stepArea, l.stepNumber, l.stepTier, l.stepConfirm];
    final canNext = switch (_step) {
      0 => !_loading && _selectedArea != null, 1 => !_loading && _selectedNumber != null,
      2 => !_loading && _selectedPlan != null && _selectedCap != null, _ => !_loading && _payStage == 0 && _hold != null,
    };

    return DxManusPage(
      c: c,
      title: titles[_step],
      canPop: _payStage == 0,
      onBack: _goBackOrClose,
      progress: (_step + 1) / 4.0,
      trailing: Text('${_step + 1} / 4', style: DxType.meta(c.inkMuted, mono: true)),
      body: RepaintBoundary(
        child: AnimatedSwitcher(
          duration: const Duration(milliseconds: 220),
          switchInCurve: DxM.decel, switchOutCurve: Curves.easeInCubic,
          transitionBuilder: (child, anim) {
            final dx = (child.key == ValueKey<String>('${_step}_$_loading') ? 0.08 : -0.08) * _stepDir;
            return FadeTransition(opacity: anim, child: SlideTransition(position: Tween<Offset>(begin: Offset(dx, 0), end: Offset.zero).animate(anim), child: child));
          },
          child: KeyedSubtree(
            key: ValueKey<String>('${_step}_$_loading'),
            child: _loading ? _buildSkeleton(store, c) : switch (_step) {
              0 => _buildAreaStep(store, c), 1 => _buildNumberStep(store, c),
              2 => _buildTierStep(store, c), _ => _buildConfirmStep(store, c),
            },
          ),
        ),
      ),
      bottomBar: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (_error != null) ...[dxErrorBanner(c, _error!), const SizedBox(height: 10)],
        dxPillBtn(
          c, onTap: canNext ? _goNext : null, bg: _payStage == 3 ? c.green : c.focalBg, height: 48, scale: 0.975,
          opacity: canNext || _payStage > 0 ? 1.0 : 0.36, mono: _step == 3 && _payStage == 0,
          label: switch (_payStage) { 1 => l.stageBalance, 3 => '✓ ${l.stageActivated}', _ => _step < 3 ? l.nextStep : '${l.payConfirm} · ${dxUsd(_totalCents)}' },
        ),
      ]),
    );
  }

  Widget _buildSkeleton(DxStore store, DxColors c) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 20, 20, 20),
    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (int i = 0; i < 4; i++) ...[
        if (i > 0) const SizedBox(height: 10),
        Container(
          height: 64, padding: const EdgeInsets.symmetric(horizontal: 16), decoration: dxBox(c.card, r: 16),
          child: Row(children: [
            Container(width: 48, height: 30, decoration: dxBox(c.field, r: 9)), const SizedBox(width: 14),
            Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Container(width: 118 + (i % 2) * 34, height: 12, decoration: dxBox(c.field, r: 6)), const SizedBox(height: 8),
              Container(width: 78, height: 9, decoration: dxBox(c.field, r: 5)),
            ]),
          ]),
        ),
      ],
      const SizedBox(height: 18),
      Center(child: Text(store.zh ? '正在获取实时库存与报价…' : 'Loading live availability…', style: DxType.meta(c.inkMuted))),
    ]),
  );

  Widget _buildAreaStep(DxStore store, DxColors c) => _areas.isEmpty
      ? Center(child: dxEmptyBox(
          c,
          store.zh ? '当前暂无在售美国号码' : 'No US numbers in stock',
          subtitle: store.zh ? '库存会不定时补充，请稍后再试' : 'Inventory restocks periodically — check back soon',
          icon: Icons.sim_card_outlined,
          action: dxPillBtn(
            c, label: store.l.retryLoad, bg: c.field, fg: c.ink, height: 40,
            padding: const EdgeInsets.symmetric(horizontal: 20),
            onTap: () => _loadAreas(),
          ),
        ))
      : ListView.separated(
          physics: const BouncingScrollPhysics(), padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
          itemCount: _areas.length, separatorBuilder: (_, _) => const SizedBox(height: 10),
          itemBuilder: (_, i) {
            final a = _areas[i], sel = _selectedArea == a.code;
            return _optTile(
              c, sel: sel, pad: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              onTap: () {
                DxTrack.instance.log('pick_area_filter', {'area': a.code});
                widget.store.prefetchNumbersForArea(a.code);
                setState(() => _selectedArea = a.code);
              },
              children: [
                Container(
                  width: 52, height: 34, alignment: Alignment.center,
                  decoration: dxBox(sel ? c.focalBg : c.field, r: 10),
                  child: Text(a.code, style: DxType.sub(sel ? c.focalInk : c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
                ),
                const SizedBox(width: 14),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(_dxAreaLabel(a, zh: store.zh), style: DxType.body(c.ink, semi: true)), const SizedBox(height: 2),
                  Text(store.zh ? '美国原生实卡号段' : 'US Real SIM Line', style: DxType.meta(c.inkMuted)),
                ])),
                _tag(store.zh ? '${a.available} 个可选' : '${a.available} left', c.green, c.green.withValues(alpha: 0.12)),
                const SizedBox(width: 10),
              ],
            );
          },
        );

  Widget _buildNumberStep(DxStore store, DxColors c) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    Padding(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        dxManusCard(
          c,
          SizedBox(
            height: 46,
            child: Padding(
              padding: const EdgeInsets.only(left: 14, right: 8),
              child: Row(children: [
                Icon(Icons.search_rounded, size: 18, color: c.inkMuted), const SizedBox(width: 10),
                Expanded(child: TextField(
                  controller: _digitsCtrl, keyboardType: TextInputType.number, style: DxType.body(c.ink).copyWith(fontFamily: 'JetBrainsMono'),
                  onSubmitted: (v) => _loadNumbers(digits: v),
                  decoration: InputDecoration(hintText: store.zh ? '搜尾号或数字（如 888）' : 'Filter digits (e.g. 888)', hintStyle: DxType.meta(c.inkFaint), border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero),
                )),
                DxPress(
                  onTap: () => _loadNumbers(digits: _digitsCtrl.text),
                  child: Container(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), decoration: dxBox(c.field, r: 9), child: Text(store.zh ? '筛选' : 'Search', style: DxType.meta(c.ink, semi: true))),
                ),
              ]),
            ),
          ),
        ),
        const SizedBox(height: 8),
        Row(children: [
          DxPress(
            onTap: () {
              final next = !_mmsOnly;
              setState(() => _mmsOnly = next);
              unawaited(_loadNumbers(digits: _digitsCtrl.text, mmsOnly: next));
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(
                color: _mmsOnly ? c.accent.withValues(alpha: 0.14) : c.field,
                borderRadius: BorderRadius.circular(999),
                border: Border.all(color: _mmsOnly ? c.accent.withValues(alpha: 0.45) : c.rim),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(_mmsOnly ? Icons.check_circle_rounded : Icons.mms_outlined, size: 14, color: _mmsOnly ? c.accent : c.inkMuted),
                const SizedBox(width: 6),
                Text(store.zh ? '仅看支持彩信 (MMS)' : 'MMS-capable only', style: DxType.meta(_mmsOnly ? c.accent : c.inkSoft, semi: _mmsOnly)),
              ]),
            ),
          ),
        ]),
      ]),
    ),
    Expanded(
      child: _numbers.isEmpty
          ? Center(child: dxEmptyBox(
              c,
              store.zh ? '该条件暂无剩余号码' : 'No matching numbers in this area',
              subtitle: store.zh ? '试试清空搜索条件或切换其他区号' : 'Clear filter or choose another area code',
              icon: Icons.search_off_rounded,
            ))
          : ListView.separated(
              physics: const BouncingScrollPhysics(), padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
              itemCount: _numbers.length, separatorBuilder: (_, _) => const SizedBox(height: 10),
              itemBuilder: (_, i) {
                final item = _numbers[i], sel = _selectedNumber?.id == item.id;
                return _optTile(
                  c, sel: sel, pad: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
                  onTap: () => setState(() => _selectedNumber = item),
                  children: [
                    Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(dxFormatUsPhone(item.number), style: DxType.title(c.ink, mono: true)),
                      if (item.fromPoints != null) ...[
                        const SizedBox(height: 3),
                        Text(store.zh ? '首期 ${item.firstDays ?? 30} 天 · ${dxUsd(item.fromPoints!)} 起' : '${item.firstDays ?? 30}d from ${dxUsd(item.fromPoints!)}', style: DxType.meta(c.inkMuted)),
                      ],
                    ])),
                    if (item.mmsSupported == true) ...[
                      _tag(store.zh ? '支持彩信' : 'MMS', c.accent, c.accent.withValues(alpha: 0.12)),
                      const SizedBox(width: 8),
                    ] else if (item.mmsSupported == false) ...[
                      _tag(store.zh ? '仅短信' : 'SMS only', c.inkMuted, c.field),
                      const SizedBox(width: 8),
                    ],
                  ],
                );
              },
            ),
    ),
  ]);

  Widget _buildTierStep(DxStore store, DxColors c) {
    final hold = _hold;
    if (hold == null) return const SizedBox.shrink();
    final l = store.l;
    return SingleChildScrollView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 24),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(l.selectTierTitle, style: DxType.meta(c.inkMuted, semi: true)),
        const SizedBox(height: 10),
        dxCapabilityGrid(c: c, l: l, allCaps: hold.capabilities.isNotEmpty ? hold.capabilities : kDxDefaultCaps, selectedCap: _selectedCap, selectedPlan: _selectedPlan, showRecommended: true, onSelect: (cap) => setState(() => _selectedCap = cap)),
        if (hold.plans.isNotEmpty) ...[
          const SizedBox(height: 22),
          Text(l.selectDurationTitle, style: DxType.meta(c.inkMuted, semi: true)),
          const SizedBox(height: 10),
          dxDurationGrid(c: c, l: l, options: hold.plans, selectedPlan: _selectedPlan, selectedCap: _selectedCap, showPlusPrefix: false, onSelect: (p) => setState(() => _selectedPlan = p)),
        ],
      ]),
    );
  }

  Widget _buildConfirmStep(DxStore store, DxColors c) {
    final hold = _hold, plan = _selectedPlan, cap = _selectedCap;
    if (hold == null || plan == null || cap == null) return const SizedBox.shrink();
    final l = store.l, act = _payStage == 3, costUsd = _totalCents / 100.0, enough = store.balanceTotal + 0.001 >= costUsd;
    final tierName = l.tierShort(cap.code);

    return SingleChildScrollView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        AnimatedContainer(
          duration: const Duration(milliseconds: 180), padding: const EdgeInsets.all(20),
          decoration: dxBox(act ? c.green.withValues(alpha: 0.12) : c.card, r: 18, border: act ? c.green : null, bw: act ? 1.5 : 0),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(store.zh ? '专属美国号码' : 'YOUR US NUMBER', style: DxType.meta(c.inkMuted)),
            const SizedBox(height: 6),
            Text(dxFormatUsPhone(hold.number), style: DxType.hero(c.ink).copyWith(fontSize: 25)),
            const SizedBox(height: 14),
            Row(children: [
              _tag('$tierName · ${store.zh ? '${plan.days} 天' : '${plan.days} days'}', c.inkSoft, c.field),
              const Spacer(), Text(dxUsd(_totalCents), style: DxType.title(c.ink, mono: true)),
            ]),
            const SizedBox(height: 16), Container(height: 1, color: c.divider), const SizedBox(height: 14),
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(l.wallet, style: DxType.sub(c.inkMuted)),
              Row(mainAxisSize: MainAxisSize.min, children: [
                Text('\$${store.balanceTotal.toStringAsFixed(2)}', style: DxType.sub(enough ? c.ink : c.red, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
                if (!enough) ...[const SizedBox(width: 8), dxTopupChip(context, store, c, amber: false, onReturned: () { if (mounted) setState(() => _error = null); })],
              ]),
            ]),
            if (enough) ...[
              const SizedBox(height: 10),
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(store.zh ? '支付后剩余' : 'Remaining after pay', style: DxType.sub(c.inkMuted)),
                Text('\$${math.max(0.0, store.balanceTotal - costUsd).toStringAsFixed(2)}', style: DxType.sub(c.green, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
              ]),
            ],
          ]),
        ),
        const SizedBox(height: 14),
        Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: Text(l.checkoutDesc, style: DxType.meta(c.inkMuted))),
      ]),
    );
  }
}

// ============================================================================
// Renewal Route & Orders / Wallet Ledger Page (Manus Full-Page Slide Route)
// ============================================================================

Future<void> showDxRenewSheet(BuildContext context, DxStore store, DxColors c, DxLine line) {
  if (store.isTeamMember) {
    DxToast.show(store.zh ? '团队号码档位由管理员在后台统一配置' : 'Line tiers are managed by your team administrator');
    return Future.value();
  }
  return Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: store, line: line)));
}

Future<void> showDxOrdersMorph(BuildContext context, DxStore store, DxColors c, Widget closedButton) =>
    Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => _DxOrdersPage(store: store, colors: c)));

class _DxOrdersPage extends StatefulWidget {
  const _DxOrdersPage({required this.store, required this.colors});
  final DxStore store;
  final DxColors colors;
  @override State<_DxOrdersPage> createState() => _DxOrdersPageState();
}

class _DxOrdersPageState extends State<_DxOrdersPage> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors, l = store.l;
    final rows = store.orders, txs = store.walletHistory;

    Widget buildList(int count, IconData emptyIcon, String emptyMsg, IndexedWidgetBuilder item) {
      if (count == 0) {
        return Center(child: dxEmptyBox(c, emptyMsg, icon: emptyIcon));
      }
      return ListView(
        physics: const BouncingScrollPhysics(),
        padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.viewPaddingOf(context).bottom + 24),
        children: [
          dxManusCard(
            c,
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (int i = 0; i < count; i++) ...[
                if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
                Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: item(context, i)),
              ],
            ]),
          ),
        ],
      );
    }

    return DxManusPage(
      c: c,
      title: l.ordersAndBills,
      body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 10, 20, 14),
          child: dxSegmentedToggle(
            c, expand: true,
            labels: ['${l.orders} · ${rows.length}', store.zh ? '余额明细' : 'Ledger'],
            active: _tab, onChanged: (i) => setState(() => _tab = i),
          ),
        ),
        Expanded(
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 180),
            child: KeyedSubtree(
              key: ValueKey<int>(_tab),
              child: _tab == 0
                  ? buildList(rows.length, Icons.receipt_long_outlined, store.zh ? '暂无订单记录' : 'No orders yet', (_, i) {
                      final o = rows[i];
                      final kind = switch (o.kind) { 'RENEW' => store.zh ? '续租' : 'Renew', 'SMS_PACK' => store.zh ? '短信包' : 'SMS Pack', 'HOLD_EXTEND' => store.zh ? '保号' : 'Hold', _ => l.tierShort(dxCodeFromTier(o.tier)) };
                      return _ledgerRow(c, o.number, '${o.id} · $kind · ${store.zh ? o.timeZh : o.timeEn}', '\$${o.amountUsd.toStringAsFixed(2)}', titleMono: true);
                    })
                  : buildList(txs.length, Icons.account_balance_wallet_outlined, store.zh ? '暂无余额变动记录' : 'No wallet transactions yet', (_, i) {
                      final tx = txs[i], plus = tx.deltaUsd >= 0;
                      return _ledgerRow(c, store.zh ? tx.titleZh : tx.titleEn, '${tx.subtitle} · ${store.zh ? tx.timeZh : tx.timeEn}', '${plus ? '+' : '-'}\$${tx.deltaUsd.abs().toStringAsFixed(2)}', amountColor: plus ? c.green : c.inkSoft);
                    }),
            ),
          ),
        ),
      ]),
    );
  }
}

Widget _ledgerRow(DxColors c, String title, String sub, String amt, {bool titleMono = false, Color? amountColor}) => Padding(
  padding: const EdgeInsets.symmetric(vertical: 14),
  child: Row(children: [
    Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: titleMono ? DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono', fontFeatures: const [FontFeature.tabularFigures()]) : DxType.sub(c.ink, semi: true)),
      const SizedBox(height: 3),
      Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted)),
    ])),
    const SizedBox(width: 10),
    Text(amt, style: DxType.sub(amountColor ?? c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
  ]),
);

// ============================================================================
// Live USDT TRC-20 & Stripe Card Top-Up (Manus Full-Page Slide Route)
// ============================================================================

Future<void> showDxTopupMorph(BuildContext context, DxStore store, DxColors c, Widget closedButton) {
  if (store.isTeamMember) {
    DxToast.show(store.zh ? '团队账号无需个人充值' : 'Team accounts do not require personal top-ups');
    return Future.value();
  }
  return Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => _DxTopupSheet(store: store, colors: c)));
}

class _DxTopupSheet extends StatefulWidget {
  const _DxTopupSheet({required this.store, required this.colors});
  final DxStore store;
  final DxColors colors;

  @override
  State<_DxTopupSheet> createState() => _DxTopupSheetState();
}

class _DxTopupSheetState extends State<_DxTopupSheet> {
  bool _loading = true, _creating = false, _checking = false, _useStripe = false, _handledCredit = false;
  int _selectedMinor = 1000;
  String? _error;
  DxRechargeOverviewDto? _overview;
  DxRechargeOrderDto? _order;
  Timer? _pollTimer;

  @override
  void initState() {
    super.initState();
    widget.store.setTopupSheetOpen(true);
    widget.store.lastStripeCheckResult.addListener(_onStoreStripeCheck);
    DxTrack.instance.log('screen_view', const {'screen': 'topup'});
    _init();
  }

  @override
  void dispose() {
    widget.store.setTopupSheetOpen(false);
    widget.store.lastStripeCheckResult.removeListener(_onStoreStripeCheck);
    _pollTimer?.cancel();
    super.dispose();
  }

  int _stripeMin(DxRechargeOverviewDto ov) => math.max(1000, ov.stripeMinAmountMinor);

  List<int> _presetsForChannel(DxRechargeOverviewDto ov, bool stripe) {
    final base = ov.presetAmountsMinor;
    if (!stripe) return base;
    final min = _stripeMin(ov);
    if (base.any((m) => m >= min)) return base;
    final synth = <int>[
      for (final m in [min, min * 2, min * 5, min * 10])
        if (m >= min && m <= ov.maxAmountMinor) m,
    ];
    return synth.isNotEmpty ? synth : [min];
  }

  void _setChannel(bool stripe, DxRechargeOverviewDto ov) {
    if (_useStripe == stripe) return;
    final min = stripe ? _stripeMin(ov) : ov.minAmountMinor;
    final presets = _presetsForChannel(ov, stripe);
    final next = (_selectedMinor < min || !presets.contains(_selectedMinor))
        ? (presets.where((m) => m >= min).firstOrNull ?? min)
        : _selectedMinor;
    DxTrack.instance.log('topup_method_select', {'method': stripe ? 'stripe' : 'usdt'});
    setState(() { _useStripe = stripe; _selectedMinor = next; _error = null; });
  }

  void _onStoreStripeCheck() {
    final u = widget.store.lastStripeCheckResult.value;
    if (!mounted || u == null || _order == null || u.id != _order!.id) return;
    setState(() => _order = u);
    if (u.isCredited) {
      unawaited(_finishCredited(u));
    } else if (u.isClosed) {
      _pollTimer?.cancel();
    }
  }

  Future<void> _finishCredited(DxRechargeOrderDto u) async {
    if (_handledCredit || !mounted) return;
    _handledCredit = true;
    _pollTimer?.cancel();
    widget.store.clearPendingStripeOrder(u.id);
    HapticFeedback.heavyImpact();
    await widget.store.refreshAll(quiet: true, forceAccount: true);
    if (!mounted) return;
    Navigator.pop(context);
    DxToast.show(widget.store.zh ? '充值已到账 +${dxUsd(u.points)}' : 'Top-up credited +${dxUsd(u.points)}');
  }

  Future<void> _init() async {
    try {
      final res = await Future.wait<dynamic>([widget.store.api.rechargeOverview(), widget.store.api.pendingRecharge()]);
      if (!mounted) return;
      final ov = res[0] as DxRechargeOverviewDto, pending = res[1] as DxRechargeOrderDto?;
      final stripe = ov.stripeEnabled;
      final min = stripe ? _stripeMin(ov) : ov.minAmountMinor;
      final presets = _presetsForChannel(ov, stripe);
      final initialMinor = (presets.contains(1000) && 1000 >= min)
          ? 1000
          : (presets.where((m) => m >= min).firstOrNull ?? presets.first);
      setState(() {
        _overview = ov;
        _useStripe = stripe;
        _order = pending;
        _loading = false;
        _selectedMinor = initialMinor;
      });
      if (pending != null && !pending.isClosed && !pending.isCredited) {
        if (pending.isStripe) widget.store.trackPendingStripeOrder(pending.id);
        _startPolling(pending.id);
      }
    } catch (e) {
      if (mounted) setState(() { _error = dxErrorText(e, zh: widget.store.zh); _loading = false; });
    }
  }

  void _startPolling(String id) {
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 6), (_) => _refreshOrder(id, silent: true));
  }

  Future<void> _refreshOrder(String id, {bool silent = false, String trigger = 'manual'}) async {
    if (!mounted || (_checking && !silent)) return;
    if (!silent) setState(() { _checking = true; _error = null; });
    try {
      final u = await widget.store.api.refreshRecharge(id);
      if (!mounted) return;
      if (!silent) {
        DxTrack.instance.log('topup_resume_check', {
          'method': u.isStripe ? 'stripe' : 'usdt',
          'trigger': trigger,
          'status': u.status,
        });
      }
      setState(() => _order = u);
      if (u.isCredited) {
        await _finishCredited(u);
      } else if (u.isClosed) {
        _pollTimer?.cancel();
        widget.store.clearPendingStripeOrder(u.id);
      } else if (!silent) {
        DxToast.show(widget.store.zh ? '暂未收到付款确认，请稍后再试' : 'Payment not confirmed yet');
      }
    } catch (_) {
      if (!silent && mounted) DxToast.show(widget.store.zh ? '刷新失败，请稍后重试' : 'Refresh failed');
    } finally {
      if (!silent && mounted) setState(() => _checking = false);
    }
  }

  Future<bool> _openSafeStripeUrl(String? raw) async {
    final trimmed = raw?.trim() ?? '';
    final uri = Uri.tryParse(trimmed);
    if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) {
      DxTrack.instance.log('topup_external_open', const {'method': 'stripe', 'ok': false});
      if (mounted) setState(() => _error = widget.store.l.topupUnsafeUrl);
      return false;
    }
    var launched = false;
    try {
      launched = await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      launched = false;
    }
    DxTrack.instance.log('topup_external_open', {'method': 'stripe', 'ok': launched});
    if (!launched && mounted) setState(() => _error = widget.store.l.topupBrowserFail);
    return launched;
  }

  Future<void> _createOrder() async {
    final ov = _overview;
    if (_creating || ov == null) return;
    final method = _useStripe ? 'stripe' : 'usdt';
    if (_useStripe && _selectedMinor < _stripeMin(ov)) {
      final min = _stripeMin(ov);
      DxTrack.instance.log('topup_min_blocked', {'method': 'stripe', 'amount': _selectedMinor, 'min': min});
      return setState(() => _error = widget.store.l.topupCardMinHint(dxUsd(min)));
    }
    DxTrack.instance.log('topup_submit', {'method': method, 'amount': _selectedMinor});
    setState(() { _creating = true; _error = null; });
    try {
      final order = await widget.store.api.createRecharge(amountMinor: _selectedMinor, idempotencyKey: dxUuid4(), stripe: _useStripe);
      if (!mounted) return;
      if (order.isStripe) widget.store.trackPendingStripeOrder(order.id);
      setState(() { _order = order; _creating = false; });
      if (_useStripe) await _openSafeStripeUrl(order.redirectUrl);
      _startPolling(order.id);
    } catch (e) {
      DxTrack.instance.log('topup_fail', {'method': method, 'reason': dxTrackReason(e)});
      if (mounted) setState(() { _error = dxErrorText(e, zh: widget.store.zh); _creating = false; });
    }
  }

  Future<void> _cancelOrder() async {
    final order = _order;
    if (order == null) return;
    setState(() => _error = null);
    try {
      await widget.store.api.cancelRecharge(order.id);
      if (!mounted) return;
      DxTrack.instance.log('topup_cancel', {'method': order.isStripe ? 'stripe' : 'usdt'});
      _pollTimer?.cancel();
      widget.store.clearPendingStripeOrder(order.id);
      setState(() => _order = null);
      DxToast.show(widget.store.zh ? '已取消该笔充值单' : 'Top-up cancelled');
    } catch (e) {
      if (mounted) setState(() => _error = dxErrorText(e, zh: widget.store.zh));
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors, ov = _overview;
    final showCreateCta = !_loading && _order == null && ov != null && ov.enabled;
    final cardFee = (showCreateCta && _useStripe) ? ov.previewCardCharge(_selectedMinor) : null;
    final primaryLabel = _creating
        ? (store.zh ? '正在创建订单…' : 'Creating order…')
        : (_useStripe
            ? store.l.topupPayStripe(dxUsd(cardFee?.chargedMinor ?? _selectedMinor))
            : (store.zh ? '继续充值 ${dxUsd(_selectedMinor)}' : 'Top Up ${dxUsd(_selectedMinor)}'));

    return DxManusPage(
      c: c,
      title: store.l.topup,
      resizeToAvoidBottomInset: false,
      body: _loading
          ? Center(child: Text(store.zh ? '正在加载充值通道…' : 'Loading top-up options…', style: DxType.body(c.inkMuted)))
          : (_order != null
              ? SingleChildScrollView(
                  physics: const BouncingScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    _buildLiveOrder(store, c, _order!),
                    if (_error != null) ...[const SizedBox(height: 12), dxErrorBanner(c, _error!)],
                  ]),
                )
              : (ov == null || !ov.enabled)
                  ? Center(child: dxEmptyBox(
                      c,
                      store.zh ? '充值通道暂未开放' : 'Top-ups are currently closed',
                      subtitle: store.zh ? '如有充值需求，请联系客服协助处理' : 'Contact support if you need to add balance',
                      icon: Icons.account_balance_wallet_outlined,
                    ))
                  : SingleChildScrollView(
                      physics: const BouncingScrollPhysics(),
                      padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        _buildCreateForm(store, c, ov),
                        if (_error != null) ...[const SizedBox(height: 12), dxErrorBanner(c, _error!)],
                      ]),
                    )),
      bottomBar: showCreateCta
          ? dxPillBtn(c, scale: 0.975, mono: true, onTap: _creating ? null : _createOrder, label: primaryLabel)
          : null,
    );
  }

  Widget _cardFeeReceipt(DxColors c, DxL l, DxCardFeeDto fee) => dxManusCard(
    c,
    Padding(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
          Text(l.topupCreditAmount, style: DxType.sub(c.inkMuted)),
          Text(dxUsd(fee.creditMinor), style: DxType.sub(c.inkSoft, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
        ]),
        const SizedBox(height: 8),
        Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
          Text(l.topupCardFeeLabel, style: DxType.sub(c.inkMuted)),
          Text(fee.feeMinor > 0 ? '+${dxUsd(fee.feeMinor)}' : dxUsd(0), style: DxType.sub(c.inkSoft).copyWith(fontFamily: 'JetBrainsMono')),
        ]),
        const SizedBox(height: 12),
        Container(height: 1, color: c.divider),
        const SizedBox(height: 12),
        Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
          Text(l.topupTotalCharged, style: DxType.body(c.ink, semi: true)),
          Text(dxUsd(fee.chargedMinor), style: DxType.title(c.ink, mono: true)),
        ]),
      ]),
    ),
  );

  Widget _buildCreateForm(DxStore store, DxColors c, DxRechargeOverviewDto ov) {
    final l = store.l;
    final minMinor = _useStripe ? _stripeMin(ov) : ov.minAmountMinor;
    final presets = _presetsForChannel(ov, _useStripe);
    final cardFee = _useStripe ? ov.previewCardCharge(_selectedMinor) : null;

    Widget amountCard(int m) {
      final off = m < minMinor, sel = !off && _selectedMinor == m;
      return Opacity(
        opacity: off ? 0.36 : 1.0,
        child: DxPress(
          scale: 0.975,
          onTap: () {
            HapticFeedback.selectionClick();
            if (off) {
              if (_useStripe) DxTrack.instance.log('topup_min_blocked', {'method': 'stripe', 'amount': m, 'min': minMinor});
              setState(() => _error = _useStripe ? l.topupCardMinHint(dxUsd(minMinor)) : null);
              return;
            }
            setState(() { _selectedMinor = m; _error = null; });
          },
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            height: 54, alignment: Alignment.center,
            decoration: dxBox(c.card, r: 14, border: sel ? c.ink : c.divider, bw: sel ? 1.6 : 0.7),
            child: Text(dxUsd(m), style: DxType.title(c.ink, mono: true)),
          ),
        ),
      );
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (ov.usdtEnabled && ov.stripeEnabled) ...[
        dxSegmentedToggle(
          c,
          labels: [l.topupMethodCard, l.topupMethodUsdt],
          active: _useStripe ? 0 : 1,
          expand: true,
          onChanged: (i) => _setChannel(i == 0, ov),
        ),
        const SizedBox(height: 18),
      ],
      Text(store.zh ? '选择充值金额' : 'Select amount', style: DxType.meta(c.inkMuted, semi: true)),
      const SizedBox(height: 10),
      for (int i = 0; i < presets.length; i += 3) ...[
        if (i > 0) const SizedBox(height: 10),
        Row(children: [
          for (int j = 0; j < 3; j++) ...[
            if (j > 0) const SizedBox(width: 10),
            Expanded(child: i + j < presets.length ? amountCard(presets[i + j]) : const SizedBox.shrink()),
          ],
        ]),
      ],
      if (_useStripe) ...[
        const SizedBox(height: 16),
        if (cardFee != null)
          _cardFeeReceipt(c, l, cardFee)
        else
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Text(l.topupStripeFallbackFeeNote, style: DxType.meta(c.inkMuted)),
          ),
      ],
    ]);
  }

  Widget _buildLiveOrder(DxStore store, DxColors c, DxRechargeOrderDto order) {
    final l = store.l, pay = order.payment, isStripe = order.isStripe;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      dxManusCard(
        c,
        Padding(
          padding: const EdgeInsets.all(18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(pay != null ? '${pay.amount} USDT' : dxUsd(order.cardFee?.chargedMinor ?? order.amountMinor), style: DxType.hero(c.ink).copyWith(fontSize: 24)),
              _tag(
                order.isPaidAwaitingCredit ? l.stCb : (order.isClosed ? l.stExp : l.stWait),
                order.isPaidAwaitingCredit ? c.green : (order.isClosed ? c.red : c.amber),
                (order.isPaidAwaitingCredit ? c.green : (order.isClosed ? c.red : c.amber)).withValues(alpha: 0.14),
              ),
            ]),
            if (pay != null && order.isWaiting) ...[
              const SizedBox(height: 18),
              Center(child: Container(padding: const EdgeInsets.all(10), decoration: dxBox(Colors.white, r: 14), child: QrImageView(data: pay.address, size: 152, backgroundColor: Colors.white))),
              const SizedBox(height: 16),
              DxPress(
                scale: 0.98,
                onTap: () { HapticFeedback.mediumImpact(); Clipboard.setData(ClipboardData(text: pay.address)); DxToast.show(store.zh ? '已复制 TRC-20 地址' : 'Copied TRC-20 address'); },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10), decoration: dxBox(c.field, r: 12),
                  child: Row(children: [Expanded(child: Text(pay.address, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, mono: true))), const SizedBox(width: 8), Icon(Icons.copy_rounded, size: 15, color: c.inkMuted)]),
                ),
              ),
              const SizedBox(height: 10),
              Text(store.zh ? '请严格按上方精确金额转入 TRC-20，到账后自动刷新余额。' : 'Send the exact TRC-20 amount shown above; balance credits automatically.', style: DxType.meta(c.inkMuted)),
            ] else if (order.redirectUrl != null && order.isWaiting) ...[
              if (order.cardFee != null) ...[
                const SizedBox(height: 14),
                Container(height: 1, color: c.divider),
                const SizedBox(height: 12),
                Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Text(l.topupCreditAmount, style: DxType.meta(c.inkMuted)),
                  Text(dxUsd(order.cardFee!.creditMinor), style: DxType.meta(c.inkSoft, semi: true, mono: true)),
                ]),
                const SizedBox(height: 6),
                Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Text(l.topupCardFeeLabel, style: DxType.meta(c.inkMuted)),
                  Text('+${dxUsd(order.cardFee!.feeMinor)}', style: DxType.meta(c.inkSoft, mono: true)),
                ]),
              ],
              const SizedBox(height: 12),
              Text(l.topupStripeResumeHint, style: DxType.meta(c.inkMuted)),
              const SizedBox(height: 16),
              dxPillBtn(
                c, height: 48, mono: true,
                label: order.cardFee != null ? l.topupPayStripe(dxUsd(order.cardFee!.chargedMinor)) : l.topupReopenStripe,
                onTap: () => _openSafeStripeUrl(order.redirectUrl),
              ),
            ] else if (order.isPaidAwaitingCredit) ...[
              const SizedBox(height: 12),
              Text(isStripe ? l.topupConfirmingCard : (store.zh ? '已检测到链上付款，正在确认入账…' : 'Payment detected on-chain, confirming credit…'), style: DxType.sub(c.green, semi: true)),
            ],
          ]),
        ),
      ),
      if (order.isWaiting) ...[
        const SizedBox(height: 14),
        Row(children: [
          Expanded(child: dxPillBtn(c, label: store.zh ? '取消订单' : 'Cancel', height: 46, bg: c.card, fg: c.inkSoft, onTap: _cancelOrder)),
          const SizedBox(width: 10),
          Expanded(child: dxPillBtn(
            c,
            label: _checking ? (store.zh ? '核验中…' : 'Checking…') : (isStripe ? l.topupPaidRefresh : (store.zh ? '检查到账' : 'Check Status')),
            height: 46, bg: c.focalBg, fg: c.focalInk,
            onTap: _checking ? null : () { HapticFeedback.selectionClick(); _refreshOrder(order.id, trigger: 'manual'); },
          )),
        ]),
      ] else if (order.isClosed) ...[
        const SizedBox(height: 14),
        dxPillBtn(c, label: store.zh ? '重新发起充值' : 'Start New Top-Up', height: 48, onTap: () => setState(() => _order = null)),
      ],
    ]);
  }
}

// ============================================================================
// Account Forms (Nickname Edit, Feedback Submit, Support — Manus Full Pages)
// ============================================================================

Future<void> showDxNicknameSheet(BuildContext context, DxStore store, DxColors c) =>
    Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => _DxNicknamePage(store: store, colors: c)));

class _DxNicknamePage extends StatefulWidget {
  const _DxNicknamePage({required this.store, required this.colors});
  final DxStore store;
  final DxColors colors;

  @override
  State<_DxNicknamePage> createState() => _DxNicknamePageState();
}

class _DxNicknamePageState extends State<_DxNicknamePage> {
  late final _ctrl = TextEditingController(text: widget.store.userDisplayName);
  bool _saving = false;
  String? _error;

  @override
  void dispose() { _ctrl.dispose(); super.dispose(); }

  Future<void> _submit() async {
    if (_saving) return;
    final store = widget.store, name = _ctrl.text.trim();
    if (name.isEmpty) return setState(() => _error = store.zh ? '请输入昵称' : 'Please enter a nickname');
    if (name == store.userDisplayName.trim()) return Navigator.pop(context);
    HapticFeedback.selectionClick();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() { _saving = true; _error = null; });
    try {
      await store.updateDisplayName(name);
      if (!mounted) return;
      HapticFeedback.mediumImpact();
      Navigator.pop(context);
      DxToast.show(store.zh ? '昵称已更新' : 'Nickname updated');
    } catch (e) {
      if (mounted) setState(() { _saving = false; _error = dxErrorText(e, zh: store.zh); });
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors;
    return DxManusPage(
      c: c,
      title: store.zh ? '修改昵称' : 'Edit Nickname',
      canPop: !_saving,
      body: SingleChildScrollView(
        physics: const BouncingScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          dxManusInput(
            c, controller: _ctrl, autofocus: true, maxLength: 40,
            hint: store.zh ? '输入新昵称' : 'Enter display name',
            textInputAction: TextInputAction.done, onSubmitted: (_) => _submit(),
            suffix: ValueListenableBuilder<TextEditingValue>(
              valueListenable: _ctrl,
              builder: (_, val, _) => val.text.isEmpty
                  ? const SizedBox.shrink()
                  : DxPress(
                      scale: 0.88,
                      onTap: () { _ctrl.clear(); setState(() => _error = null); },
                      child: Padding(padding: const EdgeInsets.all(6), child: Icon(Icons.cancel_rounded, size: 18, color: c.inkFaint)),
                    ),
            ),
          ),
          const SizedBox(height: 10),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Text(store.zh ? '昵称用于账户展示，最多 40 个字符。' : 'Displayed on your profile, up to 40 characters.', style: DxType.meta(c.inkMuted)),
          ),
          if (_error != null) ...[const SizedBox(height: 12), dxErrorBanner(c, _error!)],
          const SizedBox(height: 24),
          dxPillBtn(
            c, onTap: _saving ? null : _submit, opacity: _saving ? 0.65 : 1.0,
            label: _saving ? (store.zh ? '保存中…' : 'Saving…') : (store.zh ? '保存' : 'Save'),
          ),
        ]),
      ),
    );
  }
}

Future<void> showDxFeedbackSheet(
  BuildContext context, DxStore store, DxColors c, {required String appVersion}
) => Navigator.of(context).push<void>(
  DxSlideRoute<void>(builder: (_) => _DxFeedbackPage(store: store, colors: c, appVersion: appVersion)),
);

class _DxFeedbackPage extends StatefulWidget {
  const _DxFeedbackPage({required this.store, required this.colors, required this.appVersion});
  final DxStore store;
  final DxColors colors;
  final String appVersion;

  @override
  State<_DxFeedbackPage> createState() => _DxFeedbackPageState();
}

class _DxFeedbackPageState extends State<_DxFeedbackPage> {
  final _bodyCtrl = TextEditingController(), _contactCtrl = TextEditingController();
  bool _sending = false;
  String? _error;

  @override
  void dispose() { _bodyCtrl.dispose(); _contactCtrl.dispose(); super.dispose(); }

  Future<void> _submit() async {
    if (_sending) return;
    final store = widget.store, body = _bodyCtrl.text.trim(), contact = _contactCtrl.text.trim();
    if (body.isEmpty) return setState(() => _error = store.zh ? '请填写你的问题或建议' : 'Please enter your feedback');
    HapticFeedback.selectionClick();
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() { _sending = true; _error = null; });
    try {
      await store.sendFeedback(body: body, contact: contact.isEmpty ? null : contact, appVersion: widget.appVersion);
      if (!mounted) return;
      HapticFeedback.mediumImpact();
      Navigator.pop(context);
      DxToast.show(store.zh ? '反馈已收到，感谢你的建议' : 'Feedback sent — thank you');
    } catch (e) {
      if (mounted) setState(() { _sending = false; _error = dxErrorText(e, zh: store.zh); });
    }
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors;
    return DxManusPage(
      c: c,
      title: store.zh ? '意见反馈' : 'Feedback',
      canPop: !_sending,
      body: SingleChildScrollView(
        physics: const BouncingScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.only(left: 4, bottom: 8), child: Text(store.zh ? '问题或建议' : 'Your message', style: DxType.meta(c.inkMuted, semi: true))),
          dxManusInput(
            c, controller: _bodyCtrl, autofocus: true, minLines: 4, maxLines: 8, maxLength: 2000,
            hint: store.zh ? '描述遇到的问题、功能建议或体验细节…' : 'Describe an issue, idea, or experience…',
          ),
          const SizedBox(height: 18),
          Padding(padding: const EdgeInsets.only(left: 4, bottom: 8), child: Text(store.zh ? '联系方式（选填）' : 'Contact (optional)', style: DxType.meta(c.inkMuted, semi: true))),
          dxManusInput(
            c, controller: _contactCtrl, maxLength: 120,
            hint: store.zh ? 'Telegram 或邮箱，方便我们回复你' : 'Telegram or email for follow-up',
            textInputAction: TextInputAction.done, onSubmitted: (_) => _submit(),
          ),
          if (_error != null) ...[const SizedBox(height: 12), dxErrorBanner(c, _error!)],
          const SizedBox(height: 24),
          dxPillBtn(
            c, onTap: _sending ? null : _submit, opacity: _sending ? 0.65 : 1.0,
            label: _sending ? (store.zh ? '提交中…' : 'Sending…') : (store.zh ? '提交反馈' : 'Submit Feedback'),
          ),
        ]),
      ),
    );
  }
}

Future<void> showDxSupportSheet(BuildContext context, DxStore store, DxColors c) =>
    Navigator.of(context).push<void>(DxSlideRoute<void>(builder: (_) => _DxSupportPage(store: store, colors: c)));

Uri? _parseSupportUri(String contact) {
  final s = contact.trim();
  if (s.isEmpty) return null;
  final url = RegExp(r'https?://[^\s,;)>\]]+', caseSensitive: false).firstMatch(s)?.group(0);
  if (url != null) return Uri.tryParse(url);
  final tg = RegExp(r't\.me/[A-Za-z0-9_]{4,}', caseSensitive: false).firstMatch(s)?.group(0);
  if (tg != null) return Uri.tryParse('https://$tg');
  final mail = RegExp(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}').firstMatch(s)?.group(0);
  if (mail != null) return Uri.tryParse('mailto:$mail');
  final at = RegExp(r'(?:^|[\s(:：])@([A-Za-z0-9_]{5,32})').firstMatch(s)?.group(1);
  return at != null ? Uri.tryParse('https://t.me/$at') : null;
}

class _DxSupportPage extends StatefulWidget {
  const _DxSupportPage({required this.store, required this.colors});
  final DxStore store;
  final DxColors colors;

  @override
  State<_DxSupportPage> createState() => _DxSupportPageState();
}

class _DxSupportPageState extends State<_DxSupportPage> {
  bool _loading = false;

  @override
  void initState() {
    super.initState();
    if (widget.store.supportContact == null) _reload();
  }

  Future<void> _reload() async {
    if (_loading) return;
    setState(() => _loading = true);
    try {
      await widget.store.loadSupport(force: true);
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _copy(String text, String toast) {
    HapticFeedback.mediumImpact();
    Clipboard.setData(ClipboardData(text: text));
    DxToast.show(toast);
  }

  @override
  Widget build(BuildContext context) {
    final store = widget.store, c = widget.colors, zh = store.zh;
    final contact = (store.supportContact ?? '').trim();
    final target = _parseSupportUri(contact);
    final isTg = target != null && (target.host == 't.me' || target.host.endsWith('.t.me'));
    final openLabel = isTg
        ? (zh ? '打开 Telegram' : 'Open Telegram')
        : (target?.scheme == 'mailto' ? (zh ? '写邮件' : 'Email') : (zh ? '打开' : 'Open'));

    return DxManusPage(
      c: c,
      title: zh ? 'TG 客服' : 'Telegram Support',
      resizeToAvoidBottomInset: false,
      body: _loading
          ? Center(child: Text(zh ? '正在获取客服信息…' : 'Loading support info…', style: DxType.body(c.inkMuted)))
          : SingleChildScrollView(
              physics: const BouncingScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 28),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (store.userPublicNo.isNotEmpty) ...[
                  dxManusCard(
                    c,
                    DxPress(
                      scale: 0.99,
                      onTap: () => _copy(store.userPublicNo, '${store.l.copied} ${store.userPublicNo}'),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
                        child: Row(children: [
                          Text(store.l.accountIdRow, style: DxType.body(c.inkSoft)),
                          const Spacer(),
                          Text(store.userPublicNo, style: DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono')),
                          const SizedBox(width: 8),
                          Icon(Icons.copy_rounded, size: 15, color: c.inkMuted),
                        ]),
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    child: Text(
                      zh ? '充值未到账或收不到短信？联系客服时请附上账号 ID 或订单号。' : 'Top-up or SMS issue? Include your Account ID or order number.',
                      style: DxType.meta(c.inkMuted),
                    ),
                  ),
                  const SizedBox(height: 18),
                ],
                if (contact.isEmpty)
                  dxEmptyBox(
                    c,
                    zh ? '暂未配置在线客服' : 'Support channel not configured',
                    subtitle: zh ? '可通过「意见反馈」留言，我们会尽快回复' : 'Send us a message via Feedback and we will reply soon',
                    icon: Icons.support_agent_rounded,
                    action: dxPillBtn(c, label: store.l.retryLoad, bg: c.field, fg: c.ink, height: 42, padding: const EdgeInsets.symmetric(horizontal: 22), onTap: _reload),
                  )
                else ...[
                  dxManusCard(
                    c,
                    Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(zh ? '官方客服联系方式' : 'Support Contact', style: DxType.meta(c.inkMuted)),
                        const SizedBox(height: 6),
                        SelectableText(contact, style: DxType.title(c.ink)),
                      ]),
                    ),
                  ),
                  const SizedBox(height: 18),
                  if (target != null)
                    Row(children: [
                      Expanded(
                        child: dxPillBtn(
                          c, height: 48, bg: c.card, fg: c.ink,
                          label: zh ? '复制联系方式' : 'Copy Contact',
                          onTap: () => _copy(contact, zh ? '已复制联系方式' : 'Contact copied'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: dxPillBtn(
                          c, height: 48, label: openLabel,
                          onTap: () => launchUrl(target, mode: LaunchMode.externalApplication),
                        ),
                      ),
                    ])
                  else
                    dxPillBtn(
                      c, label: zh ? '复制联系方式' : 'Copy Contact',
                      onTap: () => _copy(contact, zh ? '已复制联系方式' : 'Contact copied'),
                    ),
                ],
              ]),
            ),
    );
  }
}
