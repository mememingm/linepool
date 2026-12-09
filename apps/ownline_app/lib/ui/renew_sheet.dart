import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'topup_page.dart';
import 'widgets.dart';
import '../core/i18n.dart';
import '../core/track.dart';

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

typedef _PendingRenewal = ({String key, RenewOption option});

class _RenewSheetState extends State<_RenewSheet> {
  List<RenewOption>? _opts;
  bool _renewable = true;
  int _sel = 0;
  bool _busy = false;
  String? _err;
  bool _loading = false;
  bool _loadFailed = false;
  late final Object _session;
  late final String? _storageKey;
  final _prefs = SharedPreferencesAsync();
  _PendingRenewal? _pending;

  bool get _current => mounted && _session == widget.s.session;
  bool get _unknown => _pending != null;
  String get _unconfirmed => L(
    '暂时不确定是否已扣款。再点一次可确认这笔续费，不会重复扣款。',
    'We couldn’t confirm whether you were charged. Tap again to check this renewal without paying twice.',
  );

  @override
  void initState() {
    super.initState();
    Track.screen('renew');
    _session = widget.s.session;
    final account = widget.s.user?.raw['id'];
    _storageKey = account is String && account.isNotEmpty
        ? 'pending:renew:${Api.base}:$account:${widget.lease.id}'
        : null;
    _loadOptions();
  }

  Future<void> _loadOptions({String? note}) async {
    if (!_current || _loading) return;
    final keepDays = _opts?.elementAtOrNull(_sel)?.days;
    setState(() {
      _loading = true;
      _loadFailed = false;
      _err = null;
    });
    _PendingRenewal? pending;
    try {
      final key = _storageKey;
      if (key == null) throw StateError('Missing account ID');
      final saved = await _prefs.getString(key);
      if (!_current) return;
      if (saved != null) {
        final data = jsonDecode(saved) as Map<String, dynamic>;
        pending = (key: data['key'] as String, option: RenewOption.fromJson(data));
      }
      final (renewable, options) = await widget.s.api.renewalOptions(widget.lease.id);
      if (!_current) return;
      final attempt = pending;
      final i = options.indexWhere((o) => attempt == null
          ? o.days == keepDays
          : o.days == attempt.option.days && o.quoteVersion == attempt.option.quoteVersion);
      setState(() {
        _pending = attempt;
        _renewable = renewable;
        _opts = attempt != null && (!renewable || i < 0) ? [attempt.option] : options;
        _sel = i >= 0 && (attempt == null || renewable) ? i : 0;
        _err = attempt == null ? note : _unconfirmed;
      });
    } catch (e) {
      if (!_current) return;
      final attempt = pending;
      setState(() {
        _pending = attempt;
        _opts = attempt == null ? _opts : [attempt.option];
        if (attempt != null) _sel = 0;
        _loadFailed = attempt == null;
        _err = attempt == null ? errorText(e) : _unconfirmed;
      });
    } finally {
      if (_current) setState(() => _loading = false);
    }
  }

  int get _balance => widget.s.user?.pointsBalance ?? 0;

  Future<void> _pay() async {
    final o = _pending?.option ?? _opts?.elementAtOrNull(_sel);
    final storageKey = _storageKey;
    if (!_current || o == null || storageKey == null || _busy || _loading || _loadFailed) return;
    final s = widget.s;
    if (!_unknown && o.points > _balance) {
      Track.event('topup_prompt', {'from': 'renew'});
      Navigator.pop(context);
      openTopUp(context, s);
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
    });
    final retrying = _unknown;
    final attempt = _pending ?? (key: uuid4(), option: o);
    try {
      if (!retrying) {
        await _prefs.setString(storageKey, jsonEncode({
          'key': attempt.key,
          'days': o.days,
          'quoteVersion': o.quoteVersion,
          'points': o.points,
          'newExpiresAt': o.newExpiresAt.toIso8601String(),
        }));
      }
      _pending = attempt;
      if (!mounted || _session != s.session || ModalRoute.of(context)?.isCurrent != true) return;
      final order = await s.api.renew(widget.lease.id, o, attempt.key);
      if (_session != s.session) return;
      if (order.status == 'FAILED') throw ApiError(409, 'RENEWAL_FAILED', order.failureReason ?? L('续费没有成功，钱已退回余额', 'The renewal didn\'t go through; the money is back in your balance'));
      Track.event('renew_submit', {'lease_id': widget.lease.id, 'days': o.days, 'price': o.points});
      await _forgetPending(storageKey, attempt.key);
      if (_session != s.session) return;
      HapticFeedback.heavyImpact();
      final until = order.expiresAt ?? o.newExpiresAt;
      Island.show(IslandSize.mid, Center(child: Text(L('续费成功，到期延至 ${fullDate(until.toLocal())}', 'Renewed — now expires ${fullDate(until.toLocal())}'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 2200));
      s.refreshUser();
      s.refresh();
      if (mounted && ModalRoute.of(context)?.isCurrent == true) Navigator.pop(context);
    } catch (e) {
      Track.event('renew_fail', {'lease_id': widget.lease.id, 'days': o.days, 'reason': e is ApiError ? e.code : 'ERROR'});
      if (_session != s.session) return;
      // A gateway or rate limit can reject the replay before the server gets to look up the original order.
      final rejected = e is ApiError && (const {
        'RENEWAL_FAILED', 'PRICE_CHANGED', 'PLAN_UNAVAILABLE', 'INSUFFICIENT_POINTS',
        'LEASE_NOT_FOUND', 'LEASE_NOT_RENEWABLE', 'IDEMPOTENCY_CONFLICT',
      }.contains(e.code) || (!retrying && e.status >= 400 && e.status < 500 && e.status != 408 && e.code != 'REQUEST_FAILED'));
      if (_unknown && rejected) {
        try {
          await _forgetPending(storageKey, attempt.key);
        } catch (_) {
          if (_current) setState(() => _err = _unconfirmed);
          return;
        }
      }
      if (!_current) return;
      HapticFeedback.heavyImpact();
      if (e is ApiError && (e.code == 'PRICE_CHANGED' || e.code == 'PLAN_UNAVAILABLE')) {
        await _loadOptions(note: L('价格刚更新，已换成最新价格，确认后再付一次', 'The price just changed; here is the new one — confirm to pay'));
      } else if (retrying && rejected) {
        await _loadOptions(note: errorText(e));
      } else {
        setState(() => _err = _unknown ? _unconfirmed : errorText(e));
      }
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  Future<void> _forgetPending(String storageKey, String key) async {
    final saved = await _prefs.getString(storageKey);
    if (saved != null && (jsonDecode(saved) as Map)['key'] == key) {
      await _prefs.remove(storageKey);
    }
    _pending = null;
  }

  @override
  Widget build(BuildContext context) {
    final opts = _opts;
    final o = _pending?.option ?? opts?.elementAtOrNull(_sel);
    final short = !_unknown && o != null && o.points > _balance;
    final sheet = Container(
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
          if (_loading)
            Padding(padding: EdgeInsets.all(30), child: Center(child: CircularProgressIndicator(strokeWidth: 2.4, color: C.ink)))
          else if (!_loadFailed && opts != null && !_unknown && (!_renewable || opts.isEmpty))
            Text(L('这个号码现在不能续费。', 'This number can\'t be renewed right now.'), style: ts(15, w: FontWeight.w600))
          else if (!_loadFailed && opts != null)
            for (var i = 0; i < opts.length; i++) ...[
              Press(
                scale: .98,
                onTap: _busy || _unknown ? null : () {
                  HapticFeedback.selectionClick();
                  setState(() => _sel = i);
                },
                child: AnimatedContainer(
                  duration: M.fast,
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: i == _sel ? (Look.dark ? C.surface : Colors.white) : const Color(0x08000000),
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
          if (_loadFailed)
            TextButton(onPressed: _busy ? null : _loadOptions, child: Text(L('重试', 'Retry'))),
          const SizedBox(height: 8),
          if (o != null && !_loading && !_loadFailed && (_renewable || _unknown)) ...[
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
                    ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
                    : Text(_unknown ? L('确认这笔续费', 'Check this renewal') : short ? L('余额不足，去充值', 'Low balance — top up') : L('支付 ${usd(o.points)} 续费', 'Pay ${usd(o.points)} to renew'), style: ts(16, w: FontWeight.w800, c: C.onInk)),
              ),
            ),
          ],
        ]),
      ),
    );
    return PopScope(canPop: !_busy, child: sheet);
  }
}
