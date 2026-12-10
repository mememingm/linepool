import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'campaigns.dart';
import 'widgets.dart';
import 'zoom_route.dart';
import '../core/i18n.dart';
import '../core/track.dart';

Future<void> openTopUp(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(ZoomRoute<void>(builder: (_) => TopUpPage(state: s)));
}

/// Top-up: USDT (in-app address & QR), Stripe card, or Stripe WeChat Pay (external secure checkout + instant check on app resume).
class TopUpPage extends StatefulWidget {
  const TopUpPage({super.key, required this.state});
  final AppState state;
  @override
  State<TopUpPage> createState() => _TopUpPageState();
}

class _TopUpPageState extends State<TopUpPage> with WidgetsBindingObserver {
  RechargeOverview? _ov;
  String? _err;
  int? _amount;
  TopUpMethod _method = TopUpMethod.usdt;
  final _custom = TextEditingController();
  bool _busy = false;
  bool _checking = false;
  RechargeOrder? _order;
  bool _paymentSeen = false;
  Timer? _poll, _clock;

  /// A top-up waiting for payment from an earlier visit (offered before creating a new one).
  RechargeOrder? _resume;

  /// The key of a create request whose answer was lost: retrying the same amount & method reuses it.
  ({int amount, TopUpMethod method, String key})? _try;

  TopUpMethod get _payWith {
    final ov = _ov;
    if (_method == TopUpMethod.wechatPay && ov?.wechatPayAvailable == true) return TopUpMethod.wechatPay;
    if (_method == TopUpMethod.card && ov?.stripeAvailable == true) return TopUpMethod.card;
    return TopUpMethod.usdt;
  }

  static String _methodTag(TopUpMethod m) => switch (m) {
        TopUpMethod.usdt => 'usdt',
        TopUpMethod.card => 'stripe',
        TopUpMethod.wechatPay => 'wechat_pay',
      };

  static String _orderMethodTag(RechargeOrder o) => o.isWechatPay ? 'wechat_pay' : o.isStripe ? 'stripe' : 'usdt';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    Track.screen('topup');
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    _clock?.cancel();
    _custom.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Returning from Chrome / external browser after Stripe Checkout: verify right away without waiting 5s.
    if (state == AppLifecycleState.resumed && _order != null && !_order!.done && !_order!.failed) {
      unawaited(_check(silent: true, fromResume: true));
    }
  }

  Future<void> _load() async {
    try {
      final ov = await widget.state.api.rechargeOverview();
      if (!mounted) return;
      setState(() {
        _ov = ov;
        _amount = ov.presets.isNotEmpty ? ov.presets[ov.presets.length > 1 ? 1 : 0] : null;
      });
      if (!ov.enabled) return;
      final open = await widget.state.api.pendingRecharge();
      if (mounted && _order == null && open != null && !open.done && !open.failed && !open.timedOut) setState(() => _resume = open);
    } catch (e) {
      if (mounted && _ov == null) setState(() => _err = errorText(e));
    }
  }

  void _switchMethod(TopUpMethod next) {
    if (_busy || _method == next) return;
    HapticFeedback.selectionClick();
    Track.event('topup_method_select', {'method': _methodTag(next)});
    final ov = _ov;
    setState(() {
      _method = next;
      _err = null;
      if (next != TopUpMethod.usdt && ov != null) {
        final minMinor = ov.minMinorFor(next);
        final cur = _chosen;
        if (cur == null || cur < minMinor) {
          _custom.clear();
          final validPreset = ov.presets.where((p) => p >= minMinor);
          _amount = validPreset.isNotEmpty ? validPreset.first : minMinor;
        }
      }
    });
  }

  void _show(RechargeOrder? o, {bool paymentSeen = false}) {
    _poll?.cancel();
    _clock?.cancel();
    setState(() {
      // Keep the server's already-paid confirmation across stale or failed refreshes, unless the order failed.
      _paymentSeen = o != null && !o.failed && (paymentSeen || (_order?.id == o.id && _paymentSeen));
      _order = o;
      _resume = null;
    });
    if (o == null || o.failed) return;
    if (o.done) {
      HapticFeedback.heavyImpact();
      unawaited(widget.state.refreshUser());
      return;
    }
    // The payment window can close before the server settles the order.
    _poll = Timer.periodic(const Duration(seconds: 5), (_) => _check(silent: true));
    if (o.expiresAt == null || _paymentSeen || o.received || o.timedOut) return;
    _clock = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (o.timedOut) timer.cancel();
      setState(() {});
    });
  }

  int? get _chosen {
    final ov = _ov;
    if (ov == null) return null;
    final t = _custom.text.trim();
    if (t.isNotEmpty) {
      final v = double.tryParse(t);
      if (v == null || !v.isFinite || v <= 0) return null;
      final scaled = v * math.pow(10, ov.digits);
      if (!scaled.isFinite || scaled > 1e12) return null;
      final minor = scaled.round();
      return minor > 0 ? minor : null;
    }
    return _amount;
  }

  Future<void> _create() async {
    final ov = _ov, a = _chosen;
    final method = _payWith;
    final isStripeMethod = method != TopUpMethod.usdt;
    if (ov == null || a == null || _busy) return;
    final minMinor = ov.minMinorFor(method);
    final quote = ov.quoteFor(method, a);
    if (a < minMinor || a > ov.max || (isStripeMethod && (quote?.chargedMinor ?? a) < 50)) {
      if (a < minMinor) {
        Track.event('topup_min_blocked', {'method': _methodTag(method), 'amount': a, 'min': minMinor});
      }
      setState(() => _err = method == TopUpMethod.wechatPay && a < ov.wechatPayMinMinor
          ? L('微信支付最低充值 ${usd(ov.wechatPayMinMinor)}', 'WeChat Pay top-ups start at ${usd(ov.wechatPayMinMinor)}')
          : method == TopUpMethod.card && a < ov.stripeMinMinor
              ? L('银行卡最低充值 ${usd(ov.stripeMinMinor)}', 'Card top-ups start at ${usd(ov.stripeMinMinor)}')
              : L('金额要在 ${ov.amount(minMinor)} 到 ${ov.amount(ov.max)} 之间', 'Amount must be between ${ov.amount(minMinor)} and ${ov.amount(ov.max)}'));
      return;
    }
    // OwnLine accepts whole USD amounts and may also advertise a fractional test preset.
    if (a % 100 != 0 && !ov.presets.contains(a)) {
      setState(() => _err = L('请输入整数金额，或选择上方的充值档位。', 'Enter a whole dollar amount or pick one of the presets above.'));
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _err = null;
    });
    final key = (_try?.amount == a && _try?.method == method) ? _try!.key : uuid4();
    _try = (amount: a, method: method, key: key);
    Track.event('topup_submit', {'method': _methodTag(method), 'amount': a, 'preset': _custom.text.trim().isEmpty});
    try {
      final o = await widget.state.api.createRecharge(a, key, method: method);
      _try = null;
      if (!o.done) HapticFeedback.mediumImpact();
      if (!mounted) return;
      _show(o);
      if (o.address == null && o.redirectUrl != null) {
        Track.event('topup_external_open', {'method': _orderMethodTag(o), 'amount': a});
        await launchUrl(Uri.parse(o.redirectUrl!), mode: LaunchMode.externalApplication);
      }
    } catch (e) {
      Track.event('topup_fail', {'method': _methodTag(method), 'reason': e is ApiError ? e.code : 'ERROR'});
      // A refusal means no order was opened; a lost answer keeps the key for the retry.
      final lost = e is! ApiError || e.status == 0 || e.status >= 500;
      if (!lost) _try = null;
      if (mounted) {
        setState(() => _err = lost
            ? L('${errorText(e)}。再点一次会接着刚才那笔，不会重复下单', '${errorText(e)}. Tap again to continue the same order — no duplicate')
            : errorText(e));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Cancel the unpaid order shown (or the one offered to resume), after saying what that means for a transfer.
  Future<void> _cancel(RechargeOrder o) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        backgroundColor: C.sheet,
        title: Text(L('取消这笔充值？', 'Cancel this top-up?'), style: ts(18, w: FontWeight.w800)),
        content: Text(
          o.isWechatPay
              ? L('取消后这笔微信支付链接会立即关闭；如果刚刚已经付完，系统确认后仍会自动入账。', 'Cancelling closes this WeChat Pay link right away. If you just paid, it will still be credited once confirmed.')
              : o.isStripe
                  ? L('取消后这笔银行卡付款链接会立即关闭；如果刚刚已经付完，系统确认后仍会自动入账。', 'Cancelling closes this card payment link right away. If you just paid, it will still be credited once confirmed.')
                  : L('取消后请不要再往这个地址转账。万一已经转了，系统确认后仍会自动入账。', 'After cancelling, don\'t send to this address. If you already did, it will still be credited once confirmed.'),
          style: ts(14, w: FontWeight.w500, h: 1.6),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(L('再想想', 'Keep it'), style: ts(14, w: FontWeight.w700, c: C.muted))),
          TextButton(onPressed: () => Navigator.pop(c, true), child: Text(L('取消订单', 'Cancel order'), style: ts(14, w: FontWeight.w800, c: C.red))),
        ],
      ),
    );
    if (ok != true || !mounted || _busy) return;
    final current = _order ?? _resume;
    if (current == null || current.id != o.id || current.done || current.failed || current.received || _paymentSeen) return;
    setState(() => _busy = true);
    try {
      final n = await widget.state.api.cancelRecharge(o.id);
      if (!mounted || (_order ?? _resume)?.id != o.id || _order?.done == true) return;
      if (n.status != 'CANCELLED') {
        _show(n);
        return;
      }
      HapticFeedback.mediumImpact();
      Track.event('topup_cancel', {'method': _orderMethodTag(o), 'amount': o.points});
      _show(null);
      Island.show(IslandSize.mid, Center(child: Text(L('订单已取消', 'Order cancelled'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1600));
    } catch (e) {
      if (!mounted || (_order ?? _resume)?.id != o.id || _order?.done == true) return;
      if (e is ApiError && e.code == 'RECHARGE_ALREADY_PAID') {
        _show(_order ?? current, paymentSeen: true);
        await _check(silent: true);
      } else {
        setState(() => _err = errorText(e));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _cancelLink(RechargeOrder o) => Center(
        child: TextButton(
          onPressed: _busy ? null : () => _cancel(o),
          child: Text(L('取消订单', 'Cancel order'), style: ts(14, w: FontWeight.w700, c: C.muted)),
        ),
      );

  Future<void> _check({bool silent = false, bool fromResume = false}) async {
    final o = _order;
    if (_checking || o == null || o.done || o.failed) return;
    _checking = true;
    try {
      final n = await widget.state.api.refreshRecharge(o.id);
      if (!mounted || !identical(_order, o)) return;
      if (fromResume) {
        Track.event('topup_resume_check', {
          'method': _orderMethodTag(o),
          'status': n.done ? 'paid' : n.failed ? 'failed' : 'pending',
        });
      }
      _show(n);
      if (!n.done && !n.failed && !silent) {
        final msg = o.isStripe
            ? L('还没收到付款确认，如刚付完请稍等几秒再试', 'Payment not confirmed yet — if you just paid, wait a few seconds')
            : L('还没到账，区块确认通常要 1–3 分钟', 'Not arrived yet — confirmation usually takes 1–3 minutes');
        Island.show(IslandSize.mid, Center(child: Text(msg, style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1800));
      }
    } catch (e) {
      if (!silent && mounted) setState(() => _err = errorText(e));
    } finally {
      _checking = false;
    }
  }

  void _copy(String v, String label) {
    Clipboard.setData(ClipboardData(text: v));
    HapticFeedback.mediumImpact();
    Island.show(IslandSize.mid, Center(child: Text(L('已复制$label', 'Copied $label'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1400));
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final order = _order;
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        ListView(
          physics: const BouncingScrollPhysics(),
          padding: EdgeInsets.fromLTRB(20, top + 8, 20, 40 + MediaQuery.paddingOf(context).bottom),
          children: [
            Row(children: [
              Press(
                onTap: () => Navigator.pop(context),
                child: Container(width: 44, height: 44, decoration: BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
              ),
              const SizedBox(width: 14),
              Text(L('充值', 'Top up'), style: ts(24, w: FontWeight.w800, ls: -.4)),
            ]),
            const SizedBox(height: 20),
            if (_order == null) FirstTopupHint(state: widget.state),
            if (_paymentSeen && order != null)
              _pay(order)
            else
              AnimatedSwitcher(duration: M.mid, switchInCurve: M.ease, child: order == null ? _choose() : _pay(order)),
          ],
        ),
        const TopScrim(),
      ]),
    );
  }

  String _resumeSummary(RechargeOrder open) {
    if (open.isStripe) {
      final paid = open.cardFee != null ? usd(open.cardFee!.chargedMinor) : usd(open.points);
      final label = open.isWechatPay ? L('微信支付', 'WeChat Pay') : L('银行卡', 'Card');
      return '$label $paid（${L('到账', 'credited')} ${usd(open.points)}） · ${L('订单号', 'Order')} ${open.orderNumber}';
    }
    return '${open.amount != null ? '${open.amount} ${open.token ?? 'USDT'}' : usd(open.points)} · ${L('订单号', 'Order')} ${open.orderNumber}';
  }

  Widget _methodPill({required bool active, required IconData icon, Color? accent, required String title, required String sub, required VoidCallback onTap, bool compact = false}) {
    final iconColor = active ? C.onInk : (accent ?? C.ink);
    return Expanded(
      child: Press(
        onTap: onTap,
        child: AnimatedContainer(
          duration: M.fast,
          padding: EdgeInsets.symmetric(horizontal: compact ? 10 : 14, vertical: compact ? 12 : 12),
          decoration: BoxDecoration(
            color: active ? C.ink : C.surface,
            borderRadius: BorderRadius.circular(18),
          ),
          child: compact
              ? Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(icon, size: 20, color: iconColor),
                  const SizedBox(height: 6),
                  Text(title, style: ts(13.5, w: FontWeight.w800, c: active ? C.onInk : C.ink), maxLines: 1, overflow: TextOverflow.ellipsis),
                  const SizedBox(height: 1),
                  Text(sub, style: ts(10.5, w: FontWeight.w600, c: active ? C.onInkSecondary : C.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
                ])
              : Row(children: [
                  Icon(icon, size: 20, color: iconColor),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(title, style: ts(14.5, w: FontWeight.w800, c: active ? C.onInk : C.ink), maxLines: 1, overflow: TextOverflow.ellipsis),
                      Text(sub, style: ts(11, w: FontWeight.w600, c: active ? C.onInkSecondary : C.muted), maxLines: 1, overflow: TextOverflow.ellipsis),
                    ]),
                  ),
                ]),
        ),
      ),
    );
  }

  Widget _choose() {
    final ov = _ov;
    if (ov == null) {
      return Padding(
        key: const ValueKey('load'),
        padding: const EdgeInsets.only(top: 60),
        child: Center(child: _err == null ? CircularProgressIndicator(strokeWidth: 2.4, color: C.ink) : Text(_err!, style: ts(14, c: C.red))),
      );
    }
    if (!ov.enabled) {
      return Container(
        key: const ValueKey('off'),
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Text(L('充值暂未开放，请稍后再来。', 'Top-ups are not open yet, please check back later.'), style: ts(15, w: FontWeight.w600)),
      );
    }
    final open = _resume;
    final method = _payWith;
    final isStripeMethod = method != TopUpMethod.usdt;
    final isWechat = method == TopUpMethod.wechatPay;
    final digits = ov.digits;
    final amountPattern = digits == 0 ? RegExp(r'^\d*$') : RegExp('^\\d*(?:\\.\\d{0,$digits})?\$');
    final chosen = _chosen;
    final quote = isStripeMethod && chosen != null ? ov.quoteFor(method, chosen) : null;
    final methodMinMinor = isWechat ? ov.wechatPayMinMinor : ov.stripeMinMinor;
    final belowMethodMin = isStripeMethod && chosen != null && (chosen < methodMinMinor || (quote?.chargedMinor ?? chosen) < 50);
    final feeLabel = ov.feeLabelFor(method);
    final methodCount = 1 + (ov.stripeAvailable ? 1 : 0) + (ov.wechatPayAvailable ? 1 : 0);

    final String buttonText;
    if (chosen == null) {
      buttonText = L('选择金额', 'Choose an amount');
    } else if (isWechat) {
      final totalText = quote != null ? usd(quote.chargedMinor) : usd(chosen);
      buttonText = L('微信支付 $totalText', 'Pay $totalText with WeChat Pay');
    } else if (method == TopUpMethod.card) {
      final totalText = quote != null ? usd(quote.chargedMinor) : usd(chosen);
      buttonText = L('银行卡支付 $totalText', 'Pay $totalText by card');
    } else {
      buttonText = L('充值 ${ov.amount(chosen)} USDT', 'Top up ${ov.amount(chosen)} USDT');
    }

    return Column(key: const ValueKey('choose'), crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (open != null) ...[
        Press(
          scale: .98,
          onTap: () {
            if (!_busy) _show(open);
          },
          child: Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(L('有一笔充值还没付款', 'A top-up is waiting for payment'), style: ts(15, w: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text(_resumeSummary(open), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                ]),
              ),
              Text(L('继续付款', 'Continue'), style: ts(14, w: FontWeight.w800, c: C.blue)),
              const Icon(Icons.chevron_right_rounded, color: C.blue),
            ]),
          ),
        ),
        Align(alignment: Alignment.centerRight, child: TextButton(onPressed: _busy ? null : () => _cancel(open), child: Text(L('不付了，取消这笔', 'Not paying — cancel it'), style: ts(13, w: FontWeight.w700, c: C.muted)))),
        const SizedBox(height: 4),
      ],
      Container(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
        decoration: BoxDecoration(color: C.heroCard, borderRadius: BorderRadius.circular(24)),
        child: Row(children: [
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(L('当前余额', 'Balance'), style: ts(13, w: FontWeight.w500, c: C.onInkMuted)),
            Text(usd(widget.state.user?.pointsBalance ?? ov.balance), style: ts(30, w: FontWeight.w800, c: Colors.white, ls: -.6)),
          ]),
          const Spacer(),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(color: const Color(0x26FFFFFF), borderRadius: BorderRadius.circular(99)),
            child: Text(isStripeMethod ? L('到账 1:1 美元', '1:1 USD credit') : '1 USDT = \$1', style: ts(12, w: FontWeight.w700, c: Colors.white)),
          ),
        ]),
      ),
      if (methodCount > 1) ...[
        const SizedBox(height: 22),
        Padding(padding: const EdgeInsets.only(left: 4), child: Text(L('付款方式', 'Payment method'), style: ts(15, w: FontWeight.w800))),
        const SizedBox(height: 10),
        Row(children: [
          _methodPill(
            active: method == TopUpMethod.usdt,
            icon: Icons.currency_exchange_rounded,
            title: 'USDT',
            sub: L('无通道费', 'No fee'),
            compact: methodCount == 3,
            onTap: () => _switchMethod(TopUpMethod.usdt),
          ),
          if (ov.stripeAvailable) ...[
            const SizedBox(width: 8),
            _methodPill(
              active: method == TopUpMethod.card,
              icon: Icons.credit_card_rounded,
              title: L('银行卡', 'Card'),
              sub: 'Visa/Master',
              compact: methodCount == 3,
              onTap: () => _switchMethod(TopUpMethod.card),
            ),
          ],
          if (ov.wechatPayAvailable) ...[
            const SizedBox(width: 8),
            _methodPill(
              active: method == TopUpMethod.wechatPay,
              icon: Icons.qr_code_2_rounded,
              accent: C.green,
              title: L('微信支付', 'WeChat'),
              sub: L('${usd(ov.wechatPayMinMinor).replaceAll('.00', '')} 起充', '${usd(ov.wechatPayMinMinor).replaceAll('.00', '')}+'),
              compact: methodCount == 3,
              onTap: () => _switchMethod(TopUpMethod.wechatPay),
            ),
          ],
        ]),
      ],
      const SizedBox(height: 22),
      Padding(padding: const EdgeInsets.only(left: 4), child: Text(L('选择金额', 'Choose an amount'), style: ts(15, w: FontWeight.w800))),
      const SizedBox(height: 12),
      GridView.count(
        crossAxisCount: 3,
        shrinkWrap: true,
        padding: EdgeInsets.zero,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 10,
        crossAxisSpacing: 10,
        childAspectRatio: 1.7,
        children: [
          for (final p in ov.presets)
            Builder(builder: (_) {
              final disabled = isStripeMethod && p < methodMinMinor;
              final selected = !disabled && _amount == p && _custom.text.isEmpty;
              return Opacity(
                opacity: disabled ? 0.42 : 1,
                child: Press(
                  onTap: () {
                    if (disabled) return;
                    HapticFeedback.selectionClick();
                    _custom.clear();
                    setState(() {
                      _amount = p;
                      _err = null;
                    });
                  },
                  child: AnimatedContainer(
                    duration: M.fast,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: selected ? C.ink : C.surface,
                      borderRadius: BorderRadius.circular(18),
                    ),
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Text(
                        isStripeMethod ? '\$${ov.amount(p).replaceAll(RegExp(r'\.0+$'), '')}' : ov.amount(p).replaceAll(RegExp(r'\.0+$'), ''),
                        style: ts(22, w: FontWeight.w800, c: selected ? C.onInk : C.ink),
                      ),
                      Text(isStripeMethod ? L('到账', 'Credit') : 'USDT', style: ts(11, w: FontWeight.w700, c: selected ? C.onInkSecondary : C.muted)),
                    ]),
                  ),
                ),
              );
            }),
        ],
      ),
      const SizedBox(height: 12),
      TextField(
        controller: _custom,
        keyboardType: TextInputType.numberWithOptions(decimal: digits > 0),
        inputFormatters: [
          TextInputFormatter.withFunction((oldValue, newValue) =>
              amountPattern.hasMatch(newValue.text) ? newValue : oldValue),
        ],
        style: ts(16, w: FontWeight.w700),
        onChanged: (_) => setState(() => _err = null),
        decoration: InputDecoration(
          hintText: isStripeMethod
              ? L('输入整数美元（${usd(methodMinMinor)} 起充）', 'Enter whole USD (min ${usd(methodMinMinor)})')
              : L('输入整数金额', 'Enter a whole dollar amount'),
          hintStyle: ts(14.5, w: FontWeight.w500, c: C.muted),
          suffixText: isStripeMethod ? 'USD' : 'USDT',
          filled: true,
          fillColor: C.surface,
          contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: C.ink, width: 1.6)),
        ),
      ),
      if (isStripeMethod) ...[
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(15),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(18)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (quote != null && !belowMethodMin) ...[
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(L('到账余额', 'Credited'), style: ts(13, w: FontWeight.w600, c: C.muted)),
                Text(usd(quote.creditMinor), style: ts(14, w: FontWeight.w800)),
              ]),
              const SizedBox(height: 6),
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(
                  isWechat
                      ? L('微信支付通道费${feeLabel != null ? '（$feeLabel）' : ''}', 'WeChat Pay fee${feeLabel != null ? ' ($feeLabel)' : ''}')
                      : L('银行卡通道费${feeLabel != null ? '（$feeLabel）' : ''}', 'Card fee${feeLabel != null ? ' ($feeLabel)' : ''}'),
                  style: ts(13, w: FontWeight.w600, c: C.muted),
                ),
                Text(usd(quote.feeMinor), style: ts(14, w: FontWeight.w700, c: C.muted)),
              ]),
              Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Divider(height: 1, color: C.line)),
              Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Text(L('实际支付', 'You pay'), style: ts(14, w: FontWeight.w800)),
                Text(usd(quote.chargedMinor), style: ts(16, w: FontWeight.w800)),
              ]),
              const SizedBox(height: 8),
            ],
            Text(
              belowMethodMin
                  ? (isWechat
                      ? L('微信支付最低充值 ${usd(ov.wechatPayMinMinor)}，请选择或输入不低于 ${usd(ov.wechatPayMinMinor)} 的金额。', 'WeChat Pay top-ups start at ${usd(ov.wechatPayMinMinor)}.')
                      : L('银行卡最低充值 ${usd(ov.stripeMinMinor)}，请选择或输入不低于 ${usd(ov.stripeMinMinor)} 的金额。', 'Card top-ups start at ${usd(ov.stripeMinMinor)}.'))
                  : (isWechat
                      ? L('将在手机浏览器打开 Stripe 微信支付页，扫码付完切回 App 自动到账；微信将按实时汇率折算人民币扣款。', 'Opens Stripe WeChat Pay in your browser; switch back to the app after paying. WeChat converts USD to CNY at checkout.')
                      : L('将在手机浏览器打开 Stripe 安全收银台付款，付完切回 App 自动到账；USDT 付款无通道费。', 'Opens Stripe secure checkout in your browser; switch back to the app after paying to see your updated balance.')),
              style: ts(12.5, w: FontWeight.w500, c: belowMethodMin ? C.amber : C.muted, h: 1.5),
            ),
          ]),
        ),
      ],
      if (_err != null) Padding(padding: const EdgeInsets.only(top: 12, left: 4), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red))),
      const SizedBox(height: 22),
      Opacity(
        opacity: (chosen == null || belowMethodMin) ? 0.5 : 1,
        child: Press(
          onTap: (chosen == null || belowMethodMin) ? () {} : _create,
          child: Container(
            height: 58,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
            child: _busy
                ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
                : Text(buttonText, style: ts(16, w: FontWeight.w800, c: C.onInk)),
          ),
        ),
      ),
    ]);
  }

  Widget _pay(RechargeOrder o) {
    if (o.done) {
      return Column(key: const ValueKey('done'), children: [
        const SizedBox(height: 40),
        TweenAnimationBuilder<double>(
          tween: Tween(begin: 0, end: 1),
          duration: const Duration(milliseconds: 700),
          curve: M.spring,
          builder: (_, v, _) => Transform.scale(
            scale: v,
            child: Container(width: 84, height: 84, decoration: const BoxDecoration(color: C.green, shape: BoxShape.circle), child: const Icon(Icons.check_rounded, size: 48, color: Colors.white)),
          ),
        ),
        const SizedBox(height: 20),
        Text(L('到账了', 'Arrived'), style: ts(26, w: FontWeight.w800)),
        const SizedBox(height: 6),
        ListenableBuilder(
          listenable: widget.state,
          builder: (_, _) {
            final balance = usd(widget.state.user?.pointsBalance ?? 0);
            return Text(L('余额 +${usd(o.points)}，现在是 $balance', 'Balance +${usd(o.points)}, now $balance'), style: ts(15, w: FontWeight.w500, c: C.muted));
          },
        ),
        const SizedBox(height: 30),
        InkButton(L('完成', 'Done'), onTap: () => Navigator.pop(context)),
      ]);
    }
    if (o.failed) {
      return Column(key: const ValueKey('failed'), crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
          child: Text(
              o.status == 'EXPIRED'
                  ? L('这笔订单已过期。如果你已经付了款，请联系客服并提供订单号 ${o.orderNumber}。', 'This order expired. If you already paid, contact support with order ${o.orderNumber}.')
                  : o.status == 'CANCELLED'
                      ? L('这笔充值已取消。万一刚刚已经付了款，系统确认后仍会自动入账。订单号 ${o.orderNumber}。', 'This top-up was cancelled. If you already paid, it will still be credited once confirmed. Order ${o.orderNumber}.')
                      : L('这笔充值没有成功（${o.status}）。订单号 ${o.orderNumber}。', 'This top-up did not go through (${o.status}). Order ${o.orderNumber}.'),
              style: ts(15, w: FontWeight.w600, h: 1.6)),
        ),
        const SizedBox(height: 16),
        InkButton(L('重新充值', 'Start again'), onTap: () => _show(null)),
      ]);
    }
    final received = _paymentSeen || o.received;
    if (received || o.timedOut) {
      // Paid and waiting to be credited, or past the payment window: the address is no longer shown, so nobody pays twice.
      return Column(key: ValueKey(received ? 'received' : 'late'), crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              if (received) ...[const LiveDot(), const SizedBox(width: 10)],
              Expanded(child: Text(o.received
                  ? L('已收到付款，正在入账', 'Payment received, crediting')
                  : received
                      ? L('已检测到付款，正在核对', 'Payment detected, checking status')
                      : L('付款时间已过', 'Payment time is up'), style: ts(17, w: FontWeight.w800))),
            ]),
            const SizedBox(height: 8),
            Text(
                o.received
                    ? L('请勿重复付款，确认后自动入账。', 'No need to pay again; it is credited once confirmed.')
                    : received
                        ? L('请勿再次付款，可以在这里查看到账状态。', 'Do not pay again. You can check the payment status here.')
                        : L('如果还没付款，重新创建一笔即可。如果已经付了，系统确认后会自动入账；长时间没到账请联系客服，订单号 ${o.orderNumber}。', 'If you haven\'t paid, start a new top-up. If you did, it will be credited once confirmed; if it takes long, contact support with order ${o.orderNumber}.'),
                style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.6)),
          ]),
        ),
        const SizedBox(height: 16),
        InkButton(L('立即检查', 'Check now'), onTap: _check),
        if (!received) ...[
          const SizedBox(height: 6),
          Press(
            onTap: () {
              if (!_busy) _show(null);
            },
            child: Container(height: 52, alignment: Alignment.center, child: Text(L('重新充值', 'Start again'), style: ts(15, w: FontWeight.w800, c: C.blue))),
          ),
          _cancelLink(o),
        ],
        const SizedBox(height: 10),
        Center(child: Text(L('订单号 ${o.orderNumber}', 'Order ${o.orderNumber}'), style: ts(12, w: FontWeight.w500, c: C.muted))),
      ]);
    }
    if (o.address == null || o.amount == null) {
      return Column(
        key: const ValueKey('redirect'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(24)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const LiveDot(),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    o.isWechatPay
                        ? L('请在浏览器完成微信支付', 'Complete WeChat Pay in browser')
                        : o.isStripe
                            ? L('请在浏览器完成银行卡付款', 'Complete card payment in browser')
                            : L('已在浏览器打开付款页', 'Payment page opened in browser'),
                    style: ts(17, w: FontWeight.w800),
                  ),
                ),
              ]),
              const SizedBox(height: 8),
              Text(
                o.isWechatPay
                    ? L('在浏览器扫码完成微信支付后切回 App，余额会自动刷新。', 'Finish scanning WeChat Pay in your browser, then return here — your balance updates automatically.')
                    : L('在 Stripe 收银台付款后切回 App，余额会自动刷新。', 'Finish paying on Stripe Checkout, then return here — your balance updates automatically.'),
                style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.55),
              ),
              if (o.cardFee != null) ...[
                Padding(padding: const EdgeInsets.symmetric(vertical: 14), child: Divider(height: 1, color: C.line)),
                Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Text(L('实际支付', 'You pay'), style: ts(13.5, w: FontWeight.w600, c: C.muted)),
                  Text(usd(o.cardFee!.chargedMinor), style: ts(16, w: FontWeight.w800)),
                ]),
                const SizedBox(height: 6),
                Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                  Text(L('到账余额（通道费 ${usd(o.cardFee!.feeMinor)}）', 'Credited (${usd(o.cardFee!.feeMinor)} processing fee)'), style: ts(13, w: FontWeight.w500, c: C.muted)),
                  Text(usd(o.points), style: ts(14.5, w: FontWeight.w700)),
                ]),
              ],
              if (o.redirectUrl != null) ...[
                const SizedBox(height: 16),
                Press(
                  onTap: () => launchUrl(Uri.parse(o.redirectUrl!), mode: LaunchMode.externalApplication),
                  child: Row(children: [
                    const Icon(Icons.open_in_new_rounded, size: 17, color: C.blue),
                    const SizedBox(width: 6),
                    Text(L('再次打开 Stripe 付款页', 'Open Stripe checkout again'), style: ts(14, w: FontWeight.w800, c: C.blue)),
                  ]),
                ),
              ],
            ]),
          ),
          const SizedBox(height: 16),
          InkButton(L('我已付款，立即检查', 'I\'ve paid — check now'), onTap: _check),
          _cancelLink(o),
          Center(child: Text(L('订单号 ${o.orderNumber}', 'Order ${o.orderNumber}'), style: ts(12, w: FontWeight.w500, c: C.muted))),
        ],
      );
    }
    final left = o.expiresAt?.difference(DateTime.now());
    final mm = left == null || left.isNegative ? null : '${left.inMinutes.toString().padLeft(2, '0')}:${(left.inSeconds % 60).toString().padLeft(2, '0')}';
    return Column(key: const ValueKey('pay'), crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(26), boxShadow: const [BoxShadow(color: Color(0x12000000), blurRadius: 24, offset: Offset(0, 10))]),
        child: Column(children: [
          Row(children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(color: const Color(0xFF26A17B), borderRadius: BorderRadius.circular(8)),
              child: Text('${o.token ?? 'USDT'} · ${o.network ?? ''}', style: ts(12, w: FontWeight.w800, c: Colors.white)),
            ),
            const Spacer(),
            if (mm != null) ...[Icon(Icons.timer_outlined, size: 16, color: C.muted), const SizedBox(width: 4), Text(mm, style: ts(13, f: F.mono, c: C.muted))],
          ]),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
            child: QrImageView(data: o.address!, size: 196, padding: EdgeInsets.zero, eyeStyle: QrEyeStyle(eyeShape: QrEyeShape.circle, color: C.black), dataModuleStyle: QrDataModuleStyle(dataModuleShape: QrDataModuleShape.circle, color: C.black)),
          ),
          const SizedBox(height: 18),
          Text(L('转入金额', 'Amount'), style: ts(13, w: FontWeight.w500, c: C.muted)),
          const SizedBox(height: 4),
          Press(
            onTap: () => _copy(o.amount!, L('金额', 'amount')),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Text(o.amount!, style: ts(32, f: F.mono, ls: .5)),
              const SizedBox(width: 6),
              Text(o.token ?? 'USDT', style: ts(14, w: FontWeight.w800, c: C.muted)),
              const SizedBox(width: 8),
              Icon(Icons.content_copy_rounded, size: 18, color: C.muted),
            ]),
          ),
        ]),
      ),
      const SizedBox(height: 12),
      Press(
        scale: .98,
        onTap: () => _copy(o.address!, L('地址', 'address')),
        child: Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(L('收款地址', 'Address'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                const SizedBox(height: 4),
                Text(o.address!, style: ts(14, f: F.mono, h: 1.4)),
              ]),
            ),
            const SizedBox(width: 10),
            Icon(Icons.content_copy_rounded, size: 20, color: C.ink),
          ]),
        ),
      ),
      const SizedBox(height: 16),
      Row(children: [
        const LiveDot(),
        const SizedBox(width: 10),
        Expanded(child: Text(L('等待到账', 'Waiting for it to arrive'), style: ts(13.5, w: FontWeight.w600))),
      ]),
      const SizedBox(height: 16),
      InkButton(L('我已转账，立即检查', 'I\'ve sent it — check now'), onTap: _check),
      _cancelLink(o),
      Center(child: Text(L('订单号 ${o.orderNumber}', 'Order ${o.orderNumber}'), style: ts(12, w: FontWeight.w500, c: C.muted))),
    ]);
  }
}
