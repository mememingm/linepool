import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'topup_page.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Renew a number: pick a length, see the new expiry, pay from the balance.
Future<void> showRenewSheet(BuildContext context, AppState s, Lease l) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      builder: (_) => _RenewSheet(s: s, lease: l),
    );

class _RenewSheet extends StatefulWidget {
  const _RenewSheet({required this.s, required this.lease});
  final AppState s;
  final Lease lease;
  @override
  State<_RenewSheet> createState() => _RenewSheetState();
}

class _RenewSheetState extends State<_RenewSheet> {
  List<RenewOption>? _opts;
  bool _renewable = true;
  int _sel = 0;
  bool _busy = false;
  String? _err;
  /// One key per quote: a retry of the same quote replays the order; a new quote gets a new key.
  String _key = uuid4();

  @override
  void initState() {
    super.initState();
    _loadOptions();
  }

  /// [note] replaces the error line after loading (used to explain a re-quote). Keeps the chosen length if it is still offered.
  Future<void> _loadOptions({String? note}) async {
    final keepDays = _opts == null || _opts!.isEmpty ? null : _opts![_sel].days;
    try {
      final r = await widget.s.api.renewalOptions(widget.lease.id);
      if (!mounted) return;
      setState(() {
        _renewable = r.$1;
        _opts = r.$2;
        final i = keepDays == null ? -1 : r.$2.indexWhere((x) => x.days == keepDays);
        _sel = i >= 0 ? i : 0;
        _key = uuid4();
        _err = note;
      });
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
    }
  }

  int get _balance => widget.s.user?.pointsBalance ?? 0;

  Future<void> _pay() async {
    final o = _opts?[_sel];
    if (o == null || _busy) return;
    if (o.points > _balance) {
      Navigator.pop(context);
      openTopUp(context, widget.s);
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final order = await widget.s.api.renew(widget.lease.id, o, _key);
      if (order.status == 'FAILED') throw ApiError(409, 'X', order.failureReason ?? L('续费没有成功，钱已退回余额', 'The renewal didn\'t go through; the money is back in your balance'));
      HapticFeedback.heavyImpact();
      final until = order.expiresAt ?? o.newExpiresAt;
      Island.show(IslandSize.mid, Center(child: Text(L('续费成功，到期延至 ${fullDate(until.toLocal())}', 'Renewed — now expires ${fullDate(until.toLocal())}'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 2200));
      widget.s.refreshUser();
      widget.s.refresh();
      if (mounted) Navigator.pop(context);
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (e is ApiError && (e.code == 'PRICE_CHANGED' || e.code == 'PLAN_UNAVAILABLE')) {
        // Nothing was charged: fetch today's price and let the buyer confirm it.
        await _loadOptions(note: L('价格刚更新，已换成最新价格，确认后再付一次', 'The price just changed; here is the new one — confirm to pay'));
      } else if (mounted) {
        setState(() => _err = errorText(e));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final opts = _opts;
    final o = opts == null || opts.isEmpty ? null : opts[_sel];
    final short = o != null && o.points > _balance;
    return Container(
      margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      padding: EdgeInsets.fromLTRB(22, 10, 22, 20 + MediaQuery.paddingOf(context).bottom),
      decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
      child: AnimatedSize(
        duration: M.mid,
        curve: M.ease,
        alignment: Alignment.topCenter,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: Container(width: 40, height: 5, margin: const EdgeInsets.only(bottom: 18), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
          Text(L('续费', 'Renew'), style: ts(24, w: FontWeight.w800)),
          const SizedBox(height: 2),
          Text(L('+1 ${formatNational(widget.lease.national)} · 现在 ${widget.lease.active ? '${widget.lease.daysLeft} 天后到期' : '已到期'}', '+1 ${formatNational(widget.lease.national)} · ${widget.lease.active ? 'expires in ${widget.lease.daysLeft} days' : 'expired'}'), style: ts(14, w: FontWeight.w500, c: C.muted)),
          const SizedBox(height: 18),
          if (opts == null && _err == null)
            const Padding(padding: EdgeInsets.all(30), child: Center(child: CircularProgressIndicator(strokeWidth: 2.4, color: C.ink)))
          else if (opts != null && (!_renewable || opts.isEmpty))
            Text(L('这个号码现在不能续费。', 'This number can\'t be renewed right now.'), style: ts(15, w: FontWeight.w600))
          else if (opts != null)
            for (var i = 0; i < opts.length; i++) ...[
              Press(
                scale: .98,
                onTap: () {
                  HapticFeedback.selectionClick();
                  setState(() => _sel = i);
                },
                child: AnimatedContainer(
                  duration: M.fast,
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: i == _sel ? Colors.white : const Color(0x08000000),
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: i == _sel ? C.ink : Colors.transparent, width: 2),
                  ),
                  child: Row(children: [
                    Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(L('${opts[i].days} 天', '${opts[i].days} days'), style: ts(17, w: FontWeight.w800)),
                      Text(L('到期延至 ${fullDate(opts[i].newExpiresAt.toLocal())}', 'Until ${fullDate(opts[i].newExpiresAt.toLocal())}'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                    ]),
                    const Spacer(),
                    Text(usd(opts[i].points), style: ts(18, w: FontWeight.w800)),
                  ]),
                ),
              ),
              const SizedBox(height: 10),
            ],
          if (_err != null) Padding(padding: const EdgeInsets.only(top: 4, bottom: 8), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red))),
          const SizedBox(height: 8),
          if (o != null) ...[
            Row(children: [
              Text(L('余额 ${usd(_balance)}', 'Balance ${usd(_balance)}'), style: ts(13.5, w: FontWeight.w600, c: short ? C.red : C.muted)),
              const Spacer(),
              if (short) Text(L('还差 ${usd(o.points - _balance)}', 'Short by ${usd(o.points - _balance)}'), style: ts(13.5, w: FontWeight.w700, c: C.red)),
            ]),
            const SizedBox(height: 12),
            Press(
              onTap: _pay,
              child: Container(
                height: 58,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                child: _busy
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                    : Text(short ? L('余额不足，去充值', 'Low balance — top up') : L('支付 ${usd(o.points)} 续费', 'Pay ${usd(o.points)} to renew'), style: ts(16, w: FontWeight.w800, c: Colors.white)),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}
