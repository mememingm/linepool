import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import 'kit.dart';
import 'tokens.dart';

/// 我的: the balance is the one big number; everything else is quiet rows. Pages not yet rebuilt say so.
class MeV2 extends StatelessWidget {
  const MeV2({super.key, required this.state});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    return ListenableBuilder(
      listenable: Listenable.merge([state, Lang.notifier]),
      builder: (context, _) {
        final u = state.user;
        if (u == null) return const SizedBox.shrink();
        return ListView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          padding: EdgeInsets.fromLTRB(S.side, pad.top + S.x6, S.side, pad.bottom + 120),
          children: [
            Text(u.displayName.isEmpty ? L('我的', 'Me') : u.displayName, style: T.title),
            Text(u.email, style: T.cap),
            const SizedBox(height: S.x6),
            VCard(
              padding: const EdgeInsets.all(S.x4),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(L('余额', 'Balance'), style: T.cap.c(V.ink3)),
                const SizedBox(height: S.x1),
                _Money(u.pointsBalance),
              ]),
            ),
            const SizedBox(height: S.x6),
            VGroup(children: [
              VRow(title: Text(L('订单', 'Orders')), sub: Text(L('买号和续费记录', 'Purchases and renewals')), onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => _Orders(state: state)))),
              VRow(title: Text(L('充值', 'Top up')), trailing: Text(L('还在做', 'Not yet'))),
              VRow(title: Text(L('邀请好友', 'Invite friends')), trailing: Text(L('还在做', 'Not yet'))),
            ]),
            const SizedBox(height: S.x6),
            VGroup(children: [
              VRow(
                title: Text(L('语言', 'Language')),
                trailing: Text(Lang.en ? 'English' : '中文'),
                onTap: () {
                  Hx.select();
                  Lang.set(!Lang.en);
                },
              ),
            ]),
            const SizedBox(height: S.x6),
            Center(
              child: Pressable(
                radius: R.full,
                onTap: () => _logout(context),
                child: Padding(padding: const EdgeInsets.symmetric(horizontal: S.x6, vertical: S.x3), child: Text(L('退出登录', 'Sign out'), style: T.body.c(V.ink2))),
              ),
            ),
          ],
        );
      },
    );
  }

  void _logout(BuildContext context) {
    showVSheet<void>(
      context,
      title: L('退出登录？', 'Sign out?'),
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(L('号码和余额都在账号里，重新登录就回来。', 'Your numbers and balance stay with the account.'), style: T.cap),
          const SizedBox(height: S.x6),
          PrimaryButton(L('退出登录', 'Sign out'), onTap: () {
            Navigator.pop(ctx);
            state.logout();
          }),
        ]),
      ),
    );
  }
}

/// Money: the dollar sign and cents smaller and lighter, the whole dollars carry the weight.
class _Money extends StatelessWidget {
  const _Money(this.cents);
  final int cents;
  @override
  Widget build(BuildContext context) {
    final s = (cents / 100).toStringAsFixed(2).split('.');
    final small = T.title.c(V.ink3);
    return TweenAnimationBuilder<double>(
      tween: Tween(end: cents.toDouble()),
      duration: Mo.count,
      curve: Mo.out,
      builder: (_, v, _) {
        final p = (v / 100).toStringAsFixed(2).split('.');
        return Text.rich(TextSpan(children: [
          TextSpan(text: r'$', style: small),
          TextSpan(text: p[0], style: T.num),
          TextSpan(text: '.${p.length > 1 ? p[1] : s[1]}', style: small),
        ]));
      },
    );
  }
}

class _Orders extends StatefulWidget {
  const _Orders({required this.state});
  final AppState state;
  @override
  State<_Orders> createState() => _OrdersState();
}

class _OrdersState extends State<_Orders> {
  List<OrderItem>? _items;
  String? _err;

  @override
  void initState() {
    super.initState();
    widget.state.api.orders().then((r) {
      if (mounted) setState(() => _items = r.$1);
    }, onError: (Object e) {
      if (mounted) setState(() => _err = errorText(e));
    });
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    final items = _items;
    final days = <String, List<OrderItem>>{};
    for (final o in items ?? const <OrderItem>[]) {
      (days[dayLabel(o.createdAt.toLocal())] ??= []).add(o);
    }
    return Scaffold(
      backgroundColor: V.bg,
      body: ListView(
        padding: EdgeInsets.fromLTRB(S.side, pad.top + S.x3, S.side, pad.bottom + S.x12),
        children: [
          Align(
            alignment: Alignment.centerLeft,
            child: Pressable(
              radius: R.full,
              onTap: () => Navigator.pop(context),
              child: Container(width: 40, height: 40, alignment: Alignment.center, decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.full)), child: const VIcon(VI.back)),
            ),
          ),
          const SizedBox(height: S.x6),
          Text(L('订单', 'Orders'), style: T.title),
          const SizedBox(height: S.x4),
          if (_err != null) Text(_err!, style: T.cap.c(V.red)),
          if (items == null && _err == null) const Padding(padding: EdgeInsets.all(S.x8), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 1.5, color: V.ink3)))),
          if (items != null && items.isEmpty) Text(L('还没有订单', 'No orders yet'), style: T.cap),
          for (final e in days.entries) ...[
            Padding(padding: const EdgeInsets.fromLTRB(S.x1, S.x4, 0, S.x2), child: Text(e.key, style: T.cap.c(V.ink3))),
            VGroup(children: [
              for (final o in e.value)
                VRow(
                  title: Text(o.planDays == null ? o.label : L('${o.label} ${o.planDays} 天', '${o.label} · ${o.planDays} days')),
                  sub: Text('+1 ${formatNational(o.national)} · ${clock(o.createdAt.toLocal())}'),
                  trailing: Text(o.status == 'FAILED' ? L('已退回', 'Refunded') : '-${usd(o.points)}', style: T.body.c(o.status == 'FAILED' ? V.ink3 : V.ink)),
                ),
            ]),
          ],
        ],
      ),
    );
  }
}
