import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import 'island.dart';
import 'widgets.dart';
import '../core/track.dart';

/// Launch campaigns (server: services/core/src/ownline/campaigns.ts). Every part shows only while the admin console has
/// that offer switched on, so turning one off needs no new app version.
class Campaigns {
  static final notifier = ValueNotifier<Map<String, dynamic>?>(null);
  static DateTime? _at;
  static int _generation = 0;

  /// A new session (L04): forget the last account's offers and its throttle time, and ignore its in-flight load.
  static void reset() {
    _generation++;
    _at = null;
    notifier.value = null;
  }

  /// Fetches the offers (at most once a minute unless [force]); failures just leave the offers hidden.
  static Future<void> load(AppState s, {bool force = false}) async {
    if (!force && _at != null && DateTime.now().difference(_at!) < const Duration(minutes: 1)) return;
    final generation = _generation;
    try {
      final offers = await s.api.campaigns();
      if (generation != _generation) return;
      notifier.value = offers;
      _at = DateTime.now();
    } catch (_) {}
  }

  static Map<String, dynamic>? _part(String key) {
    final v = notifier.value?[key];
    return v is Map ? v.cast<String, dynamic>() : null;
  }
  static bool get giftCodes => _part('giftCodes')?['enabled'] == true;
  static Map<String, dynamic>? get trial {
    final t = _part('trial');
    return t != null && t['enabled'] == true && t['eligible'] == true ? t : null;
  }

  /// (minimum, bonus) cents of the first top-up offer, when this account can still get it.
  static (int, int)? get firstTopup {
    final t = _part('firstTopup');
    if (t == null || t['enabled'] != true || t['used'] == true || (t['bonusPoints'] as num? ?? 0) <= 0) return null;
    return ((t['minPoints'] as num?)?.toInt() ?? 0, (t['bonusPoints'] as num?)?.toInt() ?? 0);
  }

  /// (inviter, friend) bonus cents when the invite bonus is on.
  static (int, int)? get inviteBonus {
    final t = _part('invite');
    if (t == null || t['enabled'] != true) return null;
    return ((t['inviterPoints'] as num?)?.toInt() ?? 0, (t['inviteePoints'] as num?)?.toInt() ?? 0);
  }
}

String _usd(int cents) => '\$${(cents / 100).toStringAsFixed(cents % 100 == 0 ? 0 : 2)}';

/// The free trial number, offered where a new buyer has no number yet.
class TrialOffer extends StatefulWidget {
  const TrialOffer({super.key, required this.state});
  final AppState state;
  @override
  State<TrialOffer> createState() => _TrialOfferState();
}

class _TrialOfferState extends State<TrialOffer> {
  bool _busy = false;
  String? _err;

  @override
  void initState() {
    super.initState();
    Campaigns.load(widget.state);
  }

  Future<void> _claim() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final order = await widget.state.api.claimTrial();
      HapticFeedback.mediumImpact();
      await widget.state.refresh();
      await Campaigns.load(widget.state, force: true);
      Island.done(L('体验号已到手', 'Your trial number is here'), (order['number'] as String?) ?? '');
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
        valueListenable: Campaigns.notifier,
        builder: (context, _, _) {
          final t = Campaigns.trial;
          if (t == null) return const SizedBox.shrink();
          final rawDays = t['days'];
          final days = rawDays is Map ? rawDays.cast<String, dynamic>() : null;
          final left = (t['leftToday'] as num? ?? 0).toInt();
          return Container(
            margin: const EdgeInsets.only(top: 28),
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
            decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.redeem_rounded, size: 20, color: C.ink),
                const SizedBox(width: 8),
                Expanded(child: Text(L('新人免费领一个体验号', 'A free trial number for new accounts'), style: ts(15.5, w: FontWeight.w800))),
              ]),
              const SizedBox(height: 6),
              Text(
                days == null
                    ? ''
                    : L('剩 ${days['min']}–${days['max']} 天的美国号码，先收个验证码试试。今天还剩 $left 个。',
                        'A US number with ${days['min']}–${days['max']} days left, to try receiving a code. $left left today.'),
                style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5),
              ),
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: ts(13, w: FontWeight.w600, c: C.red))),
              const SizedBox(height: 12),
              Press(
                onTap: left > 0 && !_busy ? _claim : null,
                child: Container(
                  height: 48,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: left > 0 ? C.ink : C.line, borderRadius: BorderRadius.circular(99)),
                  child: _busy
                      ? SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.onInk))
                      : Text(left > 0 ? L('免费领取', 'Claim for free') : L('今天已领完，明天再来', 'Gone for today, come back tomorrow'),
                          style: ts(15, w: FontWeight.w800, c: left > 0 ? C.onInk : C.muted)),
                ),
              ),
            ]),
          );
        },
      );
}

/// First top-up bonus line for the top-up page.
class FirstTopupHint extends StatelessWidget {
  const FirstTopupHint({super.key, required this.state});
  final AppState state;
  @override
  Widget build(BuildContext context) {
    Campaigns.load(state);
    return ValueListenableBuilder(
      valueListenable: Campaigns.notifier,
      builder: (context, _, _) {
        final offer = Campaigns.firstTopup;
        if (offer == null) return const SizedBox.shrink();
        return Container(
          margin: const EdgeInsets.only(bottom: 14),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          decoration: BoxDecoration(color: const Color(0x1A22C55E), borderRadius: BorderRadius.circular(14)),
          child: Row(children: [
            const Icon(Icons.card_giftcard_rounded, size: 18, color: Color(0xFF15803D)),
            const SizedBox(width: 8),
            Expanded(
              child: Text(L('首充满 ${_usd(offer.$1)} 送 ${_usd(offer.$2)} 赠送金，可直接开卡', 'First top-up of ${_usd(offer.$1)}+ gets ${_usd(offer.$2)} bonus to spend on numbers'),
                  style: ts(13.5, w: FontWeight.w700, c: const Color(0xFF15803D))),
            ),
          ]),
        );
      },
    );
  }
}

/// Gift code entry.
Future<void> showRedeemSheet(BuildContext context, AppState s) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      builder: (_) => _RedeemSheet(s: s),
    );

class _RedeemSheet extends StatefulWidget {
  const _RedeemSheet({required this.s});
  final AppState s;
  @override
  State<_RedeemSheet> createState() => _RedeemSheetState();
}

class _RedeemSheetState extends State<_RedeemSheet> {
  @override
  void initState() {
    super.initState();
    Track.screen('gift');
  }

  final _code = TextEditingController();
  bool _busy = false;
  String? _err;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final code = _code.text.trim();
    if (code.isEmpty || _busy) return;
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final points = await widget.s.api.redeemGift(code);
      HapticFeedback.mediumImpact();
      await widget.s.refreshUser();
      if (!mounted) return;
      Navigator.pop(context);
      Island.done(L('兑换成功', 'Redeemed'), L('${_usd(points)} 赠送金已到账，可直接开卡', '${_usd(points)} bonus added — spend it on a number'));
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    return Padding(
      padding: EdgeInsets.only(bottom: mq.viewInsets.bottom),
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        padding: EdgeInsets.fromLTRB(22, 14, 22, 20 + (mq.viewInsets.bottom > 0 ? 0 : mq.padding.bottom)),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: Container(width: 40, height: 5, decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
          const SizedBox(height: 18),
          Text(L('兑换码', 'Gift code'), style: ts(22, w: FontWeight.w800)),
          const SizedBox(height: 4),
          Text(L('兑换得到的是赠送金，开卡和续费时优先使用。', 'Codes add bonus, spent first on numbers and renewals.'), style: ts(13.5, w: FontWeight.w500, c: C.muted)),
          const SizedBox(height: 16),
          TextField(
            controller: _code,
            autofocus: true,
            maxLength: 32,
            textCapitalization: TextCapitalization.characters,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _submit(),
            style: ts(17, w: FontWeight.w700, f: F.mono, ls: 1.5),
            decoration: InputDecoration(
              counterText: '',
              hintText: L('输入兑换码', 'Enter the code'),
              hintStyle: ts(15, w: FontWeight.w500, c: C.muted),
              filled: true,
              fillColor: C.surface,
              contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
              focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: C.ink, width: 1.6)),
            ),
          ),
          if (_err != null) Padding(padding: const EdgeInsets.only(top: 10, left: 4), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red))),
          const SizedBox(height: 18),
          Press(
            onTap: _busy ? null : _submit,
            child: Container(
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
              child: _busy
                  ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
                  : Text(L('兑换', 'Redeem'), style: ts(15.5, w: FontWeight.w800, c: C.onInk)),
            ),
          ),
        ]),
      ),
    );
  }
}
