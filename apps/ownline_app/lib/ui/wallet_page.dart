import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'topup_page.dart';
import 'widgets.dart';
import '../core/i18n.dart';

Future<void> openWallet(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(PageRouteBuilder<void>(
    transitionDuration: const Duration(milliseconds: 460),
    reverseTransitionDuration: const Duration(milliseconds: 320),
    pageBuilder: (_, _, _) => WalletPage(state: s),
    transitionsBuilder: (_, a, _, child) => SlideTransition(
      position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(CurvedAnimation(parent: a, curve: M.ease)),
      child: FadeTransition(opacity: a, child: child),
    ),
  ));
}

/// Where the money went: every top-up, purchase, renewal and refund, newest first, grouped by day.
class WalletPage extends StatefulWidget {
  const WalletPage({super.key, required this.state});
  final AppState state;
  @override
  State<WalletPage> createState() => _WalletPageState();
}

class _WalletPageState extends State<WalletPage> {
  final List<WalletEntry> _items = [];
  int? _balance, _bonus;
  String? _cursor, _err;
  bool _loading = false, _end = false;
  final _sc = ScrollController();

  @override
  void initState() {
    super.initState();
    _more();
    _sc.addListener(() {
      if (_sc.position.pixels > _sc.position.maxScrollExtent - 300) _more();
    });
  }

  @override
  void dispose() {
    _sc.dispose();
    super.dispose();
  }

  Future<void> _more() async {
    if (!mounted || _loading || _end) return;
    setState(() => _loading = true);
    try {
      final (bal, bonus, items, next) = await widget.state.api.wallet(cursor: _cursor);
      if (!mounted) return;
      setState(() {
        _balance ??= bal;
        _bonus ??= bonus;
        _items.addAll(items);
        _cursor = next;
        _end = next == null;
        _err = null;
      });
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final rows = <Object>[];
    String? day;
    for (final e in _items) {
      final d = dayLabel(e.createdAt.toLocal());
      if (d != day) rows.add(d);
      day = d;
      rows.add(e);
    }
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        ListView.builder(
          controller: _sc,
          physics: const BouncingScrollPhysics(),
          padding: EdgeInsets.fromLTRB(20, top + 8, 20, 40 + MediaQuery.paddingOf(context).bottom),
          itemCount: rows.length + 2,
          itemBuilder: (context, i) {
            if (i == 0) return _head();
            if (i == rows.length + 1) {
              return Padding(
                padding: const EdgeInsets.all(24),
                child: Center(
                  child: _err != null
                      ? Press(onTap: _more, child: Text(L('$_err · 点这里重试', '$_err · tap to retry'), style: ts(13.5, w: FontWeight.w600, c: C.red)))
                      : _loading
                          ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.ink))
                          : Text(_items.isEmpty ? L('还没有账单', 'Nothing here yet') : L('没有更早的记录了', 'No earlier records'), style: ts(13, w: FontWeight.w500, c: C.muted)),
                ),
              );
            }
            final r = rows[i - 1];
            if (r is String) return Padding(padding: const EdgeInsets.fromLTRB(4, 20, 4, 8), child: Text(r, style: ts(12.5, w: FontWeight.w700, c: C.muted)));
            return _row(r as WalletEntry);
          },
        ),
        const TopScrim(),
      ]),
    );
  }

  Widget _head() => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Press(
            onTap: () => Navigator.pop(context),
            child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
          ),
          const SizedBox(width: 14),
          Text(L('账单', 'History'), style: ts(24, w: FontWeight.w800, ls: -.4)),
        ]),
        const SizedBox(height: 20),
        Container(
          padding: const EdgeInsets.fromLTRB(20, 18, 16, 18),
          decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(24)),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(L('余额', 'Balance'), style: ts(13, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
                Text(usd(_balance ?? widget.state.user?.pointsBalance ?? 0), style: ts(30, w: FontWeight.w800, c: Colors.white, ls: -.6)),
                if ((_bonus ?? 0) > 0) Text(L('其中赠送 ${usd(_bonus!)}（不可提现）', 'Includes ${usd(_bonus!)} bonus (not withdrawable)'), style: ts(12, w: FontWeight.w500, c: const Color(0x99FFFFFF))),
              ]),
            ),
            Press(
              onTap: () => openTopUp(context, widget.state),
              child: Container(
                height: 42,
                padding: const EdgeInsets.symmetric(horizontal: 16),
                decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(99)),
                child: Row(children: [const Icon(Icons.add_rounded, size: 18), const SizedBox(width: 4), Text(L('充值', 'Top up'), style: ts(14, w: FontWeight.w800))]),
              ),
            ),
          ]),
        ),
      ]);

  /// The server writes "OwnLine rent +1…" / "OwnLine renewal +1…"; say it in the app's words.
  String _describe(WalletEntry e) {
    final m = RegExp(r'^OwnLine (rent|renewal) \+?1?(\d{10})').firstMatch(e.description);
    if (m != null) return '${m.group(1) == 'rent' ? '开卡' : '续费'} · ${formatNational(m.group(2)!)}';
    return e.description.isEmpty ? e.kind : e.description;
  }

  Widget _row(WalletEntry e) {
    final plus = e.points > 0;
    final (icon, tint) = switch (e.kind) {
      'RECHARGE' => (Icons.south_west_rounded, C.green),
      'REFUND' => (Icons.undo_rounded, C.green),
      'REFERRAL' || 'GRANT' => (Icons.card_giftcard_rounded, const Color(0xFFD97706)),
      _ when plus => (Icons.south_west_rounded, C.green),
      _ => (Icons.north_east_rounded, C.ink),
    };
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.fromLTRB(14, 12, 16, 12),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(18)),
      child: Row(children: [
        Container(width: 36, height: 36, decoration: BoxDecoration(color: tint.withValues(alpha: .12), shape: BoxShape.circle), child: Icon(icon, size: 18, color: tint)),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(_describe(e), style: ts(14.5, w: FontWeight.w700), maxLines: 1, overflow: TextOverflow.ellipsis),
            Text('${clock(e.createdAt.toLocal())}${e.orderNo != null ? ' · ${e.orderNo}' : ''}', style: ts(12, w: FontWeight.w500, c: C.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
          ]),
        ),
        const SizedBox(width: 10),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text('${plus ? '+' : '−'}${usd(e.points.abs())}', style: ts(15.5, w: FontWeight.w800, c: plus ? C.green : C.ink)),
          Text(L('余 ${usd(e.balanceAfter)}', 'Bal. ${usd(e.balanceAfter)}'), style: ts(11.5, w: FontWeight.w500, c: C.muted)),
        ]),
      ]),
    );
  }
}
