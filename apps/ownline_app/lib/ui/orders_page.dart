import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'widgets.dart';
import '../core/i18n.dart';

Future<void> openOrders(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(PageRouteBuilder<void>(
    transitionDuration: const Duration(milliseconds: 460),
    reverseTransitionDuration: const Duration(milliseconds: 320),
    pageBuilder: (_, _, _) => OrdersPage(state: s),
    transitionsBuilder: (_, a, _, child) => SlideTransition(
      position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(CurvedAnimation(parent: a, curve: M.ease)),
      child: FadeTransition(opacity: a, child: child),
    ),
  ));
}

/// Every purchase: what was bought for which number, for how much, and whether it went through. The ledger (账单)
/// answers "where did the money go"; this answers "did my order work" — a PENDING one can be checked again here.
class OrdersPage extends StatefulWidget {
  const OrdersPage({super.key, required this.state});
  final AppState state;
  @override
  State<OrdersPage> createState() => _OrdersPageState();
}

class _OrdersPageState extends State<OrdersPage> {
  final List<OrderItem> _items = [];
  String? _cursor, _err;
  bool _loading = false, _end = false;
  String? _open;
  final Set<String> _checking = {};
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
      final (items, next) = await widget.state.api.orders(cursor: _cursor);
      if (!mounted) return;
      setState(() {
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

  Future<void> _check(OrderItem o) async {
    if (!_checking.add(o.id)) return;
    setState(() {});
    try {
      final n = await widget.state.api.orderItem(o.id);
      if (!mounted) return;
      final i = _items.indexWhere((x) => x.id == o.id);
      setState(() {
        if (i >= 0) _items[i] = n;
      });
      if (n.status == 'PENDING') {
        Island.show(IslandSize.mid, Center(child: Text(L('还在处理，稍后再看看', 'Still processing, check again shortly'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1600));
      } else {
        HapticFeedback.mediumImpact();
        widget.state.refreshUser();
        widget.state.refresh();
      }
    } catch (e) {
      if (mounted) Island.show(IslandSize.mid, Center(child: Text(errorText(e), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1800));
    } finally {
      _checking.remove(o.id);
      if (mounted) setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final rows = <Object>[];
    String? day;
    for (final o in _items) {
      final d = dayLabel(o.createdAt.toLocal());
      if (d != day) rows.add(d);
      day = d;
      rows.add(o);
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
                          : Text(_items.isEmpty ? L('还没有订单，开一张卡试试', 'No orders yet — open a pack to start') : L('没有更早的订单了', 'No earlier orders'), style: ts(13, w: FontWeight.w500, c: C.muted)),
                ),
              );
            }
            final r = rows[i - 1];
            if (r is String) return Padding(padding: const EdgeInsets.fromLTRB(4, 20, 4, 8), child: Text(r, style: ts(12.5, w: FontWeight.w700, c: C.muted)));
            return _row(r as OrderItem);
          },
        ),
        const TopScrim(),
      ]),
    );
  }

  Widget _head() {
    final pending = _items.where((o) => o.status == 'PENDING').length;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Press(
          onTap: () => Navigator.pop(context),
          child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
        ),
        const SizedBox(width: 14),
        Text(L('订单', 'Orders'), style: ts(24, w: FontWeight.w800, ls: -.4)),
      ]),
      if (pending > 0) ...[
        const SizedBox(height: 16),
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(color: const Color(0x1FD97706), borderRadius: BorderRadius.circular(16)),
          child: Text(L('有 $pending 笔还在处理。点开那一笔可以重新查询，不会重复扣款。', '$pending still processing. Open one to check it again — no second charge.'), style: ts(13.5, w: FontWeight.w600, h: 1.5)),
        ),
      ],
    ]);
  }

  Widget _row(OrderItem o) {
    final open = _open == o.id;
    final (statusText, statusColor) = switch (o.status) {
      'PENDING' => (L('处理中', 'Processing'), const Color(0xFFD97706)),
      'FAILED' => (L('没成功 · 已退回', 'Failed · refunded'), C.red),
      _ => (null, C.ink),
    };
    final what = switch (o.kind) {
      'RENT' || 'RENEW' => o.planDays == null ? o.label : L('${o.label} ${o.planDays} 天', '${o.label} · ${o.planDays} days'),
      'SMS_PACK' => o.packSize == null ? o.label : L('${o.label} ${o.packSize} 条', '${o.label} · ${o.packSize} SMS'),
      _ => o.label,
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Press(
        scale: .98,
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _open = open ? null : o.id);
        },
        child: AnimatedContainer(
          duration: M.fast,
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(what, style: ts(15, w: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text('${formatNational(o.national)} · ${clock(o.createdAt.toLocal())}', style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                ]),
              ),
              Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                Text(o.status == 'FAILED' ? usd(o.points) : '-${usd(o.points)}',
                    style: ts(15.5, w: FontWeight.w800, c: o.status == 'FAILED' ? C.muted : C.ink).copyWith(decoration: o.status == 'FAILED' ? TextDecoration.lineThrough : null)),
                if (statusText != null) Text(statusText, style: ts(12, w: FontWeight.w700, c: statusColor)),
              ]),
            ]),
            if (open) ...[
              const SizedBox(height: 12),
              const Divider(height: 1, thickness: 1, color: Color(0x0F000000)),
              const SizedBox(height: 10),
              _kv(L('订单号', 'Order no.'), o.orderNo),
              if (o.expiresAt != null) _kv(o.kind == 'HOLD_EXTEND' ? L('保留到', 'Held until') : L('到期', 'Expires'), fullDate(o.expiresAt!.toLocal())),
              if (o.status == 'FAILED' && (o.failureReason ?? '').isNotEmpty) _kv(L('原因', 'Reason'), o.failureReason!),
              if (o.status == 'PENDING') ...[
                const SizedBox(height: 8),
                Press(
                  onTap: () => _check(o),
                  child: Container(
                    height: 44,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                    child: _checking.contains(o.id)
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white))
                        : Text(L('重新查询', 'Check again'), style: ts(14, w: FontWeight.w800, c: Colors.white)),
                  ),
                ),
              ],
            ],
          ]),
        ),
      ),
    );
  }

  Widget _kv(String k, String v) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 64, child: Text(k, style: ts(12.5, w: FontWeight.w500, c: C.muted))),
          Expanded(child: SelectableText(v, style: ts(13, w: FontWeight.w600, f: k == L('订单号', 'Order no.') ? F.mono : F.ui))),
        ]),
      );
}
