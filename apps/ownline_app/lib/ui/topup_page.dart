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
import '../core/i18n.dart';

Future<void> openTopUp(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(PageRouteBuilder<void>(
    transitionDuration: const Duration(milliseconds: 460),
    reverseTransitionDuration: const Duration(milliseconds: 320),
    pageBuilder: (_, _, _) => TopUpPage(state: s),
    transitionsBuilder: (_, a, _, child) => SlideTransition(
      position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(CurvedAnimation(parent: a, curve: M.ease)),
      child: FadeTransition(opacity: a, child: child),
    ),
  ));
}

/// USDT top-up: choose an amount → the server creates an order with an exact amount and an address → transfer →
/// the page checks every few seconds until the money is credited.
class TopUpPage extends StatefulWidget {
  const TopUpPage({super.key, required this.state});
  final AppState state;
  @override
  State<TopUpPage> createState() => _TopUpPageState();
}

class _TopUpPageState extends State<TopUpPage> {
  RechargeOverview? _ov;
  String? _err;
  int? _amount;
  final _custom = TextEditingController();
  bool _busy = false;
  bool _checking = false;
  RechargeOrder? _order;
  Timer? _poll, _clock;

  /// A top-up waiting for payment from an earlier visit (offered before creating a new one).
  RechargeOrder? _resume;

  /// The key of a create request whose answer was lost: retrying the same amount reuses it, so the server returns
  /// the order it may already have opened instead of a second one.
  ({int amount, String key})? _try;

  @override
  void initState() {
    super.initState();
    _load();
    _clock = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted && _order != null) setState(() {});
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _clock?.cancel();
    _custom.dispose();
    super.dispose();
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

  void _show(RechargeOrder o) {
    setState(() {
      _order = o;
      _resume = null;
    });
    _poll?.cancel();
    _poll = Timer.periodic(const Duration(seconds: 5), (_) => _check(silent: true));
  }

  int? get _chosen {
    final ov = _ov;
    if (ov == null) return null;
    final t = _custom.text.trim();
    if (t.isNotEmpty) {
      final v = double.tryParse(t);
      if (v == null) return null;
      return (v * math.pow(10, ov.digits)).round();
    }
    return _amount;
  }

  Future<void> _create() async {
    final ov = _ov, a = _chosen;
    if (ov == null || a == null || _busy) return;
    if (a < ov.min || a > ov.max) {
      setState(() => _err = L('金额要在 ${ov.amount(ov.min)} 到 ${ov.amount(ov.max)} 之间', 'Amount must be between ${ov.amount(ov.min)} and ${ov.amount(ov.max)}'));
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _err = null;
    });
    final key = _try?.amount == a ? _try!.key : uuid4();
    _try = (amount: a, key: key);
    try {
      final o = await widget.state.api.createRecharge(a, key);
      _try = null;
      HapticFeedback.mediumImpact();
      if (!mounted) return;
      _show(o);
      if (o.address == null && o.redirectUrl != null) {
        await launchUrl(Uri.parse(o.redirectUrl!), mode: LaunchMode.externalApplication);
      }
    } catch (e) {
      // A refusal means no order was opened; a lost answer keeps the key for the retry.
      final lost = e is! ApiError || e.status == 0 || e.status >= 500;
      if (!lost) _try = null;
      if (mounted) setState(() => _err = lost ? L('${errorText(e)}。再点一次会接着刚才那笔，不会重复下单', '${errorText(e)}. Tap again to continue the same order — no duplicate') : errorText(e));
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
        content: Text(L('取消后请不要再往这个地址转账。万一已经转了，系统确认后仍会自动入账。', 'After cancelling, don\'t send to this address. If you already did, it will still be credited once confirmed.'), style: ts(14, w: FontWeight.w500, h: 1.6)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(L('再想想', 'Keep it'), style: ts(14, w: FontWeight.w700, c: C.muted))),
          TextButton(onPressed: () => Navigator.pop(c, true), child: Text(L('取消订单', 'Cancel order'), style: ts(14, w: FontWeight.w800, c: C.red))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    try {
      final n = await widget.state.api.cancelRecharge(o.id);
      if (!mounted) return;
      if (!n.failed) {
        // Already paid (or the gateway saw the transfer meanwhile): keep showing it so it can be credited.
        if (_order?.id == n.id) setState(() => _order = n);
        return;
      }
      _poll?.cancel();
      HapticFeedback.mediumImpact();
      setState(() {
        if (_order?.id == n.id) _order = null;
        if (_resume?.id == n.id) _resume = null;
      });
      Island.show(IslandSize.mid, Center(child: Text(L('订单已取消', 'Order cancelled'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1600));
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
      if (e is ApiError && e.code == 'RECHARGE_ALREADY_PAID') _check(silent: true);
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

  Future<void> _check({bool silent = false}) async {
    final o = _order;
    if (_checking || o == null || o.done || o.failed) return;
    _checking = true;
    try {
      final n = await widget.state.api.refreshRecharge(o.id);
      if (!mounted) return;
      final cur = _order;
      if (cur == null || cur.id != o.id || cur.done || cur.failed) return;
      setState(() => _order = n);
      if (n.done) {
        _poll?.cancel();
        HapticFeedback.heavyImpact();
        widget.state.refreshUser();
      } else if (n.failed) {
        _poll?.cancel();
      } else if (!silent) {
        Island.show(IslandSize.mid, Center(child: Text(L('还没到账，区块确认通常要 1–3 分钟', 'Not arrived yet — confirmation usually takes 1–3 minutes'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1800));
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
                child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
              ),
              const SizedBox(width: 14),
              Text(L('充值', 'Top up'), style: ts(24, w: FontWeight.w800, ls: -.4)),
            ]),
            const SizedBox(height: 20),
            if (_order == null) FirstTopupHint(state: widget.state),
            AnimatedSwitcher(duration: M.mid, switchInCurve: M.ease, child: _order == null ? _choose() : _pay(_order!)),
          ],
        ),
        const TopScrim(),
      ]),
    );
  }

  Widget _choose() {
    final ov = _ov;
    if (ov == null) {
      return Padding(
        key: const ValueKey('load'),
        padding: const EdgeInsets.only(top: 60),
        child: Center(child: _err == null ? const CircularProgressIndicator(strokeWidth: 2.4, color: C.ink) : Text(_err!, style: ts(14, c: C.red))),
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
    return Column(key: const ValueKey('choose'), crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (open != null) ...[
        Press(
          scale: .98,
          onTap: () => _show(open),
          child: Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(20)),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(L('有一笔充值还没付款', 'A top-up is waiting for payment'), style: ts(15, w: FontWeight.w800)),
                  const SizedBox(height: 2),
                  Text('${open.amount != null ? '${open.amount} ${open.token ?? 'USDT'}' : usd(open.points)} · ${L('订单号', 'Order')} ${open.orderNumber}', style: ts(12.5, w: FontWeight.w500, c: C.muted)),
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
        decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(24)),
        child: Row(children: [
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(L('当前余额', 'Balance'), style: ts(13, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
            Text(usd(widget.state.user?.pointsBalance ?? ov.balance), style: ts(30, w: FontWeight.w800, c: Colors.white, ls: -.6)),
          ]),
          const Spacer(),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(color: const Color(0x26FFFFFF), borderRadius: BorderRadius.circular(99)),
            child: Text('1 USDT = \$1', style: ts(12, w: FontWeight.w700, c: Colors.white)),
          ),
        ]),
      ),
      const SizedBox(height: 26),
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
            Press(
              onTap: () {
                HapticFeedback.selectionClick();
                _custom.clear();
                setState(() => _amount = p);
              },
              child: AnimatedContainer(
                duration: M.fast,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: _amount == p && _custom.text.isEmpty ? C.ink : C.surface,
                  borderRadius: BorderRadius.circular(18),
                ),
                child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                  Text(ov.amount(p).replaceAll(RegExp(r'\.0+$'), ''), style: ts(22, w: FontWeight.w800, c: _amount == p && _custom.text.isEmpty ? Colors.white : C.ink)),
                  Text('USDT', style: ts(11, w: FontWeight.w700, c: _amount == p && _custom.text.isEmpty ? const Color(0xB3FFFFFF) : C.muted)),
                ]),
              ),
            ),
        ],
      ),
      const SizedBox(height: 12),
      TextField(
        controller: _custom,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        style: ts(16, w: FontWeight.w700),
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          hintText: L('其他金额（${ov.amount(ov.min)} – ${ov.amount(ov.max)}）', 'Other amount (${ov.amount(ov.min)} – ${ov.amount(ov.max)})'),
          hintStyle: ts(14.5, w: FontWeight.w500, c: C.muted),
          suffixText: 'USDT',
          filled: true,
          fillColor: C.surface,
          contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: const BorderSide(color: C.ink, width: 1.6)),
        ),
      ),
      if (_err != null) Padding(padding: const EdgeInsets.only(top: 12, left: 4), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red))),
      const SizedBox(height: 22),
      Press(
        onTap: _create,
        child: Container(
          height: 58,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
          child: _busy
              ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
              : Text(_chosen == null ? L('选择金额', 'Choose an amount') : L('充值 ${ov.amount(_chosen!)} USDT', 'Top up ${ov.amount(_chosen!)} USDT'), style: ts(16, w: FontWeight.w800, c: Colors.white)),
        ),
      ),
      const SizedBox(height: 14),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Text(L('下一步会给你一个收款地址和精确金额。用钱包或交易所转账，到账后余额自动增加。', 'Next you get an address and an exact amount. Send it from a wallet or exchange; your balance updates when it arrives.'), style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.6)),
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
        Text(L('余额 +${usd(o.points)}，现在是 ${usd(widget.state.user?.pointsBalance ?? 0)}', 'Balance +${usd(o.points)}, now ${usd(widget.state.user?.pointsBalance ?? 0)}'), style: ts(15, w: FontWeight.w500, c: C.muted)),
        const SizedBox(height: 30),
        Press(
          onTap: () => Navigator.pop(context),
          child: Container(height: 58, alignment: Alignment.center, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('完成', 'Done'), style: ts(16, w: FontWeight.w800, c: Colors.white))),
        ),
      ]);
    }
    if (o.failed) {
      return Column(key: const ValueKey('failed'), crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
          child: Text(
              o.status == 'EXPIRED'
                  ? L('这笔订单已过期。如果你已经转了账，请联系客服并提供订单号 ${o.orderNumber}。', 'This order expired. If you already sent funds, contact support with order ${o.orderNumber}.')
                  : o.status == 'CANCELLED'
                      ? L('这笔充值已取消。万一已经转了账，系统确认后仍会自动入账。订单号 ${o.orderNumber}。', 'This top-up was cancelled. If you already sent funds, they will still be credited once confirmed. Order ${o.orderNumber}.')
                      : L('这笔充值没有成功（${o.status}）。订单号 ${o.orderNumber}。', 'This top-up did not go through (${o.status}). Order ${o.orderNumber}.'),
              style: ts(15, w: FontWeight.w600, h: 1.6)),
        ),
        const SizedBox(height: 16),
        Press(
          onTap: () => setState(() => _order = null),
          child: Container(height: 56, alignment: Alignment.center, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('重新充值', 'Start again'), style: ts(15, w: FontWeight.w800, c: Colors.white))),
        ),
      ]);
    }
    if (o.received || o.timedOut) {
      // Paid and waiting to be credited, or past the payment window: the address is no longer shown, so nobody pays twice.
      return Column(key: ValueKey(o.received ? 'received' : 'late'), crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              if (o.received) ...[const LiveDot(), const SizedBox(width: 10)],
              Expanded(child: Text(o.received ? L('已收到转账，正在入账', 'Transfer received, crediting') : L('付款时间已过', 'Payment time is up'), style: ts(17, w: FontWeight.w800))),
            ]),
            const SizedBox(height: 8),
            Text(
                o.received
                    ? L('不用再转账。确认完成后余额会自动增加，这里每 5 秒检查一次。', 'No need to send again. Your balance updates once confirmed; this page checks every 5 seconds.')
                    : L('还没转账的话，请不要再转到这个地址，重新充值即可。如果已经转了，系统确认后会自动入账；长时间没到账请联系客服，订单号 ${o.orderNumber}。', 'If you haven\'t sent anything, don\'t send to this address — start a new top-up. If you did, it will be credited once confirmed; if it takes long, contact support with order ${o.orderNumber}.'),
                style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.6)),
          ]),
        ),
        const SizedBox(height: 16),
        Press(
          onTap: _check,
          child: Container(height: 56, alignment: Alignment.center, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('立即检查', 'Check now'), style: ts(15, w: FontWeight.w800, c: Colors.white))),
        ),
        if (o.timedOut) ...[
          const SizedBox(height: 6),
          Press(
            onTap: () => setState(() => _order = null),
            child: Container(height: 52, alignment: Alignment.center, child: Text(L('重新充值', 'Start again'), style: ts(15, w: FontWeight.w800, c: C.blue))),
          ),
          _cancelLink(o),
        ],
        const SizedBox(height: 10),
        Center(child: Text(L('订单号 ${o.orderNumber}', 'Order ${o.orderNumber}'), style: ts(12, w: FontWeight.w500, c: C.muted))),
      ]);
    }
    if (o.address == null || o.amount == null) {
      return Container(
        key: const ValueKey('redirect'),
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(L('已在浏览器打开付款页', 'Payment page opened in the browser'), style: ts(17, w: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(L('付完回到这里，到账后会自动显示。', 'Come back after paying; it shows here once it arrives.'), style: ts(14, w: FontWeight.w500, c: C.muted)),
          if (o.redirectUrl != null) ...[
            const SizedBox(height: 14),
            Press(
              onTap: () => launchUrl(Uri.parse(o.redirectUrl!), mode: LaunchMode.externalApplication),
              child: Text(L('再次打开付款页', 'Open the payment page again'), style: ts(14, w: FontWeight.w800, c: C.blue)),
            ),
          ],
          Align(alignment: Alignment.centerLeft, child: _cancelLink(o)),
        ]),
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
            if (mm != null) ...[const Icon(Icons.timer_outlined, size: 16, color: C.muted), const SizedBox(width: 4), Text(mm, style: ts(13, f: F.mono, c: C.muted))],
          ]),
          const SizedBox(height: 16),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18)),
            child: QrImageView(data: o.address!, size: 196, padding: EdgeInsets.zero, eyeStyle: const QrEyeStyle(eyeShape: QrEyeShape.circle, color: C.ink), dataModuleStyle: const QrDataModuleStyle(dataModuleShape: QrDataModuleShape.circle, color: C.ink)),
          ),
          const SizedBox(height: 18),
          Text(L('请转入这个精确金额', 'Send exactly this amount'), style: ts(13, w: FontWeight.w500, c: C.muted)),
          const SizedBox(height: 4),
          Press(
            onTap: () => _copy(o.amount!, L('金额', 'amount')),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Text(o.amount!, style: ts(32, f: F.mono, ls: .5)),
              const SizedBox(width: 6),
              Text(o.token ?? 'USDT', style: ts(14, w: FontWeight.w800, c: C.muted)),
              const SizedBox(width: 8),
              const Icon(Icons.content_copy_rounded, size: 18, color: C.muted),
            ]),
          ),
          Text(L('金额要一分不差，系统按金额认领这笔转账', 'It must match to the last digit — the amount is how we find your transfer'), style: ts(12, w: FontWeight.w600, c: const Color(0xFFD97706))),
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
                Text(L('收款地址（${o.network ?? ''}）', 'Address (${o.network ?? ''})'), style: ts(12.5, w: FontWeight.w500, c: C.muted)),
                const SizedBox(height: 4),
                Text(o.address!, style: ts(14, f: F.mono, h: 1.4)),
              ]),
            ),
            const SizedBox(width: 10),
            const Icon(Icons.content_copy_rounded, size: 20),
          ]),
        ),
      ),
      const SizedBox(height: 16),
      Row(children: [
        const LiveDot(),
        const SizedBox(width: 10),
        Expanded(child: Text(L('等待到账，每 5 秒自动检查一次', 'Waiting for it to arrive, checking every 5 seconds'), style: ts(13.5, w: FontWeight.w600))),
      ]),
      const SizedBox(height: 16),
      Press(
        onTap: _check,
        child: Container(height: 56, alignment: Alignment.center, decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)), child: Text(L('我已转账，立即检查', 'I\'ve sent it — check now'), style: ts(15, w: FontWeight.w800, c: Colors.white))),
      ),
      _cancelLink(o),
      Center(child: Text(L('订单号 ${o.orderNumber}', 'Order ${o.orderNumber}'), style: ts(12, w: FontWeight.w500, c: C.muted))),
    ]);
  }
}
