import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'dx_api.dart';
import 'i18n.dart';
import 'motion.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';

/// Dedicated full-screen Level-2 Renewal & Capability Tier screen over global sky.
class DxRenewLineScreen extends StatefulWidget {
  const DxRenewLineScreen({super.key, required this.store, required this.line});

  final DxStore store;
  final DxLine line;

  @override
  State<DxRenewLineScreen> createState() => _DxRenewLineScreenState();
}

class _DxRenewLineScreenState extends State<DxRenewLineScreen> {
  bool _loading = true, _submitting = false;
  String? _loadError, _submitError, _pendingKey;
  DxRenewalOptionsDto? _data;
  DxPlanOptionDto? _selectedPlan;
  DxCapabilityOfferDto? _selectedCap;

  late final Listenable _renewListenable = Listenable.merge([
    widget.store.linesVersion,
    widget.store.walletVersion,
  ]);

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() { _loading = true; _loadError = null; _submitError = null; });
    try {
      final data = await widget.store.loadRenewalOptions(widget.line);
      if (!mounted) return;
      final caps = data.capabilities.isNotEmpty ? data.capabilities : kDxDefaultCaps;
      final cur = caps.where((x) => x.code == data.currentCapability && x.purchasable).firstOrNull ??
          caps.where((x) => x.purchasable).firstOrNull;
      setState(() {
        _data = data;
        _selectedPlan = data.options.isNotEmpty ? data.options.first : null;
        _selectedCap = cur;
        _pendingKey = null;
        _loading = false;
      });
    } catch (e) {
      if (mounted) setState(() { _loadError = dxErrorText(e, zh: widget.store.zh); _loading = false; });
    }
  }

  int get _totalCents => (_selectedPlan == null || _selectedCap == null)
      ? 0
      : _selectedPlan!.points + _selectedCap!.surchargeForDays(_selectedPlan!.days);

  Future<void> _submit() async {
    final plan = _selectedPlan, cap = _selectedCap;
    if (plan == null || cap == null || _submitting) return;
    final store = widget.store;
    if (store.balanceTotal + 0.001 < _totalCents / 100.0) {
      HapticFeedback.heavyImpact();
      return setState(() => _submitError = store.l.insufficientBalance);
    }
    final key = _pendingKey ?? dxUuid4();
    _pendingKey = key;
    setState(() { _submitting = true; _submitError = null; });
    try {
      await store.renewLine(line: widget.line, plan: plan, capability: cap, idempotencyKey: key);
      if (!mounted) return;
      HapticFeedback.heavyImpact();
      Navigator.pop(context);
      DxToast.show(store.zh ? '已续租 ${widget.line.tail}（+${plan.days} 天）' : 'Renewed ·${widget.line.tail} (+${plan.days}d)');
    } catch (e) {
      if (!mounted) return;
      if (e is DxApiError && e.code == 'PRICE_CHANGED') {
        _pendingKey = null;
        setState(() { _submitting = false; _submitError = dxErrorText(e, zh: store.zh); });
        await _load();
        return;
      }
      if (e is DxApiError && e.status != 0) _pendingKey = null;
      setState(() { _submitting = false; _submitError = dxErrorText(e, zh: store.zh); });
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _renewListenable,
    builder: (context, _) {
      final store = widget.store, c = DxColors.of(store.skyPalette.isLightUi), l = store.l;
      final line = store.lines.where((x) => x.id == widget.line.id).firstOrNull ?? widget.line;
      final bottomPad = MediaQuery.viewPaddingOf(context).bottom;

      return AnnotatedRegion<SystemUiOverlayStyle>(
        value: c.isLight ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
        child: PopScope(
          canPop: !_submitting,
          child: Scaffold(
            backgroundColor: c.pageBg,
            body: Stack(children: [
              SafeArea(
                bottom: false,
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  _buildTopBar(context, c, l, line),
                  Expanded(
                    child: AnimatedSwitcher(
                      duration: const Duration(milliseconds: 200),
                      switchInCurve: DxM.decel, switchOutCurve: Curves.easeInCubic,
                      child: _loading ? _buildLoadingSkeleton(c, bottomPad) : _buildLoadedContent(context, store, c, l, bottomPad),
                    ),
                  ),
                ]),
              ),
              DxToastView(colors: c, topOffset: 56),
            ]),
          ),
        ),
      );
    },
  );

  Widget _buildTopBar(BuildContext context, DxColors c, DxL l, DxLine line) => Padding(
    padding: const EdgeInsets.fromLTRB(8, 4, 16, 8),
    child: Row(children: [
      DxPress(
        scale: 0.90,
        onTap: _submitting ? null : () { HapticFeedback.selectionClick(); Navigator.pop(context); },
        child: Opacity(
          opacity: _submitting ? 0.35 : 1.0,
          child: SizedBox(width: 44, height: 44, child: Center(child: Icon(Icons.chevron_left_rounded, size: 26, color: c.ink))),
        ),
      ),
      const SizedBox(width: 4),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(l.renewPageTitle, style: DxType.title(c.ink)),
        const SizedBox(height: 1),
        FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(line.full, maxLines: 1, style: DxType.meta(c.inkMuted, mono: true))),
      ])),
      const SizedBox(width: 8),
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: dxBox(line.isExpiring ? c.amber.withValues(alpha: 0.14) : c.field, r: DxRadius.pill),
        child: Text(l.daysLeft(line.daysLeft), style: DxType.meta(line.isExpiring ? c.amber : c.inkSoft, semi: true)),
      ),
    ]),
  );

  /// Equal-height static skeleton matching capabilities + 2x2 durations + bottom bar (0px jump).
  Widget _buildLoadingSkeleton(DxColors c, double bottomPad) {
    Widget bar(double w, double h) => Container(width: w, height: h, decoration: dxBox(c.field, r: 6));
    Widget card(double h) => Container(
      height: h, padding: const EdgeInsets.all(14), decoration: dxBox(c.card, r: 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        bar(76, 14), bar(112, 11), bar(64, 14),
      ]),
    );
    Widget pair(double h) => Row(children: [Expanded(child: card(h)), const SizedBox(width: 10), Expanded(child: card(h))]);

    return Column(
      key: const ValueKey<String>('renew_loading'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            physics: const NeverScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Align(alignment: Alignment.centerLeft, child: bar(96, 14)),
              const SizedBox(height: 10), pair(112),
              const SizedBox(height: 8), SizedBox(height: 18, child: Align(alignment: Alignment.centerLeft, child: bar(150, 10))),
              const SizedBox(height: 20), Align(alignment: Alignment.centerLeft, child: bar(96, 14)),
              const SizedBox(height: 10), pair(84), const SizedBox(height: 10), pair(84),
            ]),
          ),
        ),
        Container(
          padding: EdgeInsets.fromLTRB(20, 12, 20, bottomPad + 14),
          decoration: BoxDecoration(color: c.pageBg, border: Border(top: BorderSide(color: c.divider, width: 0.6))),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [bar(132, 14), bar(112, 14)]),
            const SizedBox(height: 12),
            Container(height: 48, decoration: dxBox(c.field, r: 14)),
          ]),
        ),
      ],
    );
  }

  Widget _buildLoadedContent(BuildContext context, DxStore store, DxColors c, DxL l, double bottomPad) {
    if (_loadError != null) {
      return Center(
        key: const ValueKey<String>('renew_error'),
        child: dxEmptyBox(
          c, _loadError!, textColor: c.red, icon: Icons.error_outline_rounded,
          action: dxPillBtn(c, label: l.retryLoad, bg: c.field, fg: c.ink, onTap: _load, height: 42, padding: const EdgeInsets.symmetric(horizontal: 22)),
        ),
      );
    }
    final data = _data;
    if (data == null || !data.renewable || data.options.isEmpty) {
      return Center(
        key: const ValueKey<String>('renew_empty'),
        child: dxEmptyBox(c, l.noRenewPlans, icon: Icons.event_busy_outlined),
      );
    }

    final allCaps = data.capabilities.isNotEmpty ? data.capabilities : kDxDefaultCaps;
    return Column(
      key: const ValueKey<String>('renew_ready'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            physics: const BouncingScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (allCaps.any((x) => x.purchasable)) ...[
                Text(l.selectTierTitle, style: DxType.meta(c.inkMuted, semi: true)),
                const SizedBox(height: 10),
                dxCapabilityGrid(
                  c: c, l: l, allCaps: allCaps, selectedCap: _selectedCap, selectedPlan: _selectedPlan,
                  currentCode: data.currentCapability,
                  onSelect: (cap) => setState(() { _selectedCap = cap; _submitError = null; }),
                ),
                const SizedBox(height: 20),
              ],
              Text(l.selectDurationTitle, style: DxType.meta(c.inkMuted, semi: true)),
              const SizedBox(height: 10),
              dxDurationGrid(
                c: c, l: l, options: data.options, selectedPlan: _selectedPlan, selectedCap: _selectedCap,
                onSelect: (opt) => setState(() { _selectedPlan = opt; _submitError = null; }),
              ),
            ]),
          ),
        ),
        _buildBottomBar(context, store, c, l, bottomPad),
      ],
    );
  }

  Widget _buildBottomBar(BuildContext context, DxStore store, DxColors c, DxL l, double bottomPad) {
    final addDays = _selectedPlan?.addDays ?? _selectedPlan?.days ?? 0;
    final totalUsd = _totalCents / 100.0;
    final enough = store.balanceTotal + 0.001 >= totalUsd;
    final shortfall = math.max(0.0, totalUsd - store.balanceTotal);

    return Container(
      padding: EdgeInsets.fromLTRB(20, 12, 20, bottomPad + 14),
      decoration: BoxDecoration(color: c.pageBg, border: Border(top: BorderSide(color: c.divider, width: 0.6))),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text('${l.currentBalanceLabel} ', style: DxType.meta(c.inkMuted)),
              Text('\$${store.balanceTotal.toStringAsFixed(2)}', style: DxType.meta(enough ? c.inkSoft : c.red, semi: true, mono: true)),
              if (!enough) ...[
                const SizedBox(width: 6),
                Text(store.zh ? '· 差 \$${shortfall.toStringAsFixed(2)}' : '· -\$${shortfall.toStringAsFixed(2)}', style: DxType.meta(c.amber, semi: true, mono: true)),
              ],
            ]),
            if (addDays > 0) ...[const SizedBox(height: 2), Text(l.renewValidityAdd(addDays), style: DxType.meta(c.inkMuted))],
          ])),
          if (!enough) ...[
            const SizedBox(width: 10),
            dxTopupChip(context, store, c, onReturned: () { if (mounted) setState(() => _submitError = null); }),
          ],
        ]),
        if (_submitError != null) ...[const SizedBox(height: 8), dxErrorBanner(c, _submitError!)],
        const SizedBox(height: 12),
        dxPillBtn(
          c, label: _submitting ? l.renewing : '${l.confirmRenew} · ${dxUsd(_totalCents)}',
          onTap: _submitting ? null : _submit, height: 48, opacity: _submitting ? 0.78 : 1.0, mono: true,
        ),
      ]),
    );
  }
}
