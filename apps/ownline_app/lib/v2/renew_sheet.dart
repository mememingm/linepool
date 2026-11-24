import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import 'kit.dart';
import 'tokens.dart';

/// Renew: choose a length, see the new expiry, pay from the balance. Same server rules as the real app
/// (one idempotency key per quote; a changed price re-quotes and asks again, nothing charged).
Future<void> showRenewV2(BuildContext context, AppState s, Lease l) =>
    showVSheet<void>(context, title: L('续费', 'Renew'), builder: (_) => _Renew(s: s, lease: l));

class _Renew extends StatefulWidget {
  const _Renew({required this.s, required this.lease});
  final AppState s;
  final Lease lease;
  @override
  State<_Renew> createState() => _RenewState();
}

class _RenewState extends State<_Renew> {
  List<RenewOption>? _opts;
  bool _renewable = true;
  int _sel = 0;
  bool _busy = false;
  String? _err;
  String _key = uuid4();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({String? note}) async {
    final keep = _opts == null || _opts!.isEmpty ? null : _opts![_sel].days;
    try {
      final r = await widget.s.api.renewalOptions(widget.lease.id);
      if (!mounted) return;
      setState(() {
        _renewable = r.$1;
        _opts = r.$2;
        final i = keep == null ? -1 : r.$2.indexWhere((x) => x.days == keep);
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
    if (o == null || _busy || o.points > _balance) return;
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final order = await widget.s.api.renew(widget.lease.id, o, _key);
      if (order.status == 'FAILED') throw ApiError(409, 'X', order.failureReason ?? L('续费没有成功，钱已退回余额', 'The renewal didn\'t go through; the money is back in your balance'));
      Hx.arrive();
      widget.s.refreshUser();
      await widget.s.refresh();
      if (mounted) Navigator.pop(context);
    } catch (e) {
      Hx.error();
      if (e is ApiError && (e.code == 'PRICE_CHANGED' || e.code == 'PLAN_UNAVAILABLE')) {
        await _load(note: L('价格刚更新，已换成最新价格，确认后再付一次', 'The price just changed; here is the new one — confirm to pay'));
      } else if (mounted) {
        setState(() => _err = errorText(e));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = widget.lease;
    final opts = _opts;
    final o = opts == null || opts.isEmpty ? null : opts[_sel];
    final short = o != null && o.points > _balance;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(
          L('+1 ${formatNational(l.national)} · ${l.active ? '${l.daysLeft} 天后到期' : '已过期'}', '+1 ${formatNational(l.national)} · ${l.active ? 'expires in ${l.daysLeft} days' : 'expired'}'),
          style: T.cap,
        ),
        const SizedBox(height: S.x4),
        if (opts == null && _err == null)
          const Padding(padding: EdgeInsets.all(S.x8), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 1.5, color: V.ink3))))
        else if (opts != null && (!_renewable || opts.isEmpty))
          Text(L('这个号码现在不能续费。', 'This number can\'t be renewed right now.'), style: T.body)
        else if (opts != null)
          VGroup(children: [
            for (var i = 0; i < opts.length; i++)
              Pressable(
                onTap: () {
                  Hx.select();
                  setState(() => _sel = i);
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: S.x4, vertical: 14),
                  child: Row(children: [
                    _Radio(on: i == _sel),
                    const SizedBox(width: S.x3),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(L('${opts[i].days} 天', '${opts[i].days} days'), style: i == _sel ? T.body.b : T.body),
                        Text(L('到期延至 ${fullDate(opts[i].newExpiresAt.toLocal())}', 'Until ${fullDate(opts[i].newExpiresAt.toLocal())}'), style: T.cap),
                      ]),
                    ),
                    Text(usd(opts[i].points), style: i == _sel ? T.body.b : T.body),
                  ]),
                ),
              ),
          ]),
        if (_err != null) Padding(padding: const EdgeInsets.only(top: S.x3), child: Text(_err!, style: T.cap.c(V.red))),
        if (o != null) ...[
          const SizedBox(height: S.x6),
          Text(
            short ? L('余额 ${usd(_balance)}，还差 ${usd(o.points - _balance)}。充值页还在按新规则做，先在原来的 App 里充值。', 'Balance ${usd(_balance)}, short by ${usd(o.points - _balance)}. Top up in the current app for now.') : L('余额 ${usd(_balance)}', 'Balance ${usd(_balance)}'),
            textAlign: TextAlign.center,
            style: T.cap.c(short ? V.amber : V.ink2),
          ),
          const SizedBox(height: S.x3),
          _busy
              ? Container(
                  height: 52,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: V.ink, borderRadius: BorderRadius.circular(R.full)),
                  child: const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 1.5, color: V.onInk)),
                )
              : PrimaryButton(L('支付 ${usd(o.points)} 续费', 'Pay ${usd(o.points)} to renew'), onTap: short ? null : _pay),
        ],
      ]),
    );
  }
}

class _Radio extends StatelessWidget {
  const _Radio({required this.on});
  final bool on;
  @override
  Widget build(BuildContext context) => AnimatedContainer(
        duration: Mo.base,
        curve: Mo.spring,
        width: 18,
        height: 18,
        decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: on ? V.accent : V.ink3, width: on ? 5 : 1.5)),
      );
}
