import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/theme.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import 'account_sheets.dart';
import 'gallery_page.dart';
import 'invite_page.dart';
import 'orders_page.dart';
import 'password_sheet.dart';
import 'topup_page.dart';
import 'update_sheet.dart';
import 'wallet_page.dart';
import 'campaigns.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Shown in 我的; keep in step with pubspec.yaml.
String get appVersion => Updater.versionName;

/// 我的, top to bottom in the order people need it: who is signed in, the money (and the two things done with it),
/// the invite, then records, then account and help. Sign-out sits apart so it is never hit on the way to something.
class MePage extends StatefulWidget {
  const MePage({super.key, required this.state});
  final AppState state;
  @override
  State<MePage> createState() => _MePageState();
}

class _MePageState extends State<MePage> {
  AppState get state => widget.state;

  @override
  void initState() {
    super.initState();
    state.loadSupport();
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final u = state.user;
    final cents = u?.pointsBalance ?? 0;
    final name = (u?.displayName ?? '').trim();
    final email = u?.email ?? '';
    final contact = state.supportContact ?? '';
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(20, top + 12, 20, 140),
      children: [
        // Who is signed in. Tapping the name edits it; the email is the login and cannot change here.
        Press(
          scale: .98,
          onTap: () => showNameSheet(context, state),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(4, 4, 4, 18),
            child: Row(children: [
              Ava((name.isNotEmpty ? name : email).characters.first.toUpperCase(), C.ink, size: 52),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Flexible(child: Text(name.isNotEmpty ? name : L('设置昵称', 'Set a nickname'), style: ts(20, w: FontWeight.w800, c: name.isNotEmpty ? C.ink : C.muted), overflow: TextOverflow.ellipsis)),
                    const SizedBox(width: 6),
                    const Icon(Icons.edit_rounded, size: 16, color: C.muted),
                  ]),
                  const SizedBox(height: 2),
                  Text(email, style: ts(13, w: FontWeight.w500, c: C.muted), overflow: TextOverflow.ellipsis),
                ]),
              ),
            ]),
          ),
        ),
        // The money: how much, top up, and where it went.
        Container(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
          decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(26)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(L('余额', 'Balance'), style: ts(13, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
            const SizedBox(height: 2),
            TweenAnimationBuilder<double>(
              tween: Tween(begin: cents / 100, end: cents / 100),
              duration: const Duration(milliseconds: 700),
              curve: M.ease,
              builder: (_, v, _) => Text('\$${v.toStringAsFixed(2)}', style: ts(40, w: FontWeight.w800, ls: -1, c: Colors.white)),
            ),
            const SizedBox(height: 16),
            Row(children: [
              Expanded(child: _cardBtn(Icons.add_rounded, L('USDT 充值', 'Top up USDT'), primary: true, onTap: () => openTopUp(context, state))),
              const SizedBox(width: 10),
              Expanded(child: _cardBtn(Icons.receipt_long_rounded, L('账单', 'History'), primary: false, onTap: () => openWallet(context, state))),
            ]),
          ]),
        ),
        const SizedBox(height: 16),
        Press(scale: .98, onTap: () => openInvite(context, state), child: const InviteBanner()),
        const SizedBox(height: 16),
        _group([
          _row(Icons.shopping_bag_rounded, L('订单', 'Orders'), () => openOrders(context, state), detail: L('开卡和续费记录', 'Numbers and renewals')),
          _row(Icons.style_rounded, L('卡面图鉴', 'Card gallery'), () => openGallery(context, state)),
          if (Campaigns.giftCodes) _row(Icons.confirmation_number_rounded, L('兑换码', 'Gift code'), () => showRedeemSheet(context, state)),
        ]),
        const SizedBox(height: 16),
        _group([
          // Language: the switch itself sits in the row, one tap, no sheet.
          SizedBox(
            height: 56,
            child: Row(children: [
              const SizedBox(width: 18),
              const Icon(Icons.translate_rounded, size: 20, color: C.muted),
              const SizedBox(width: 20),
              Text(L('语言', 'Language'), style: ts(15, w: FontWeight.w600)),
              const Spacer(),
              const LangSwitch(),
              const SizedBox(width: 12),
            ]),
          ),
          _row(Icons.key_rounded, L('修改密码', 'Change password'), () => showPasswordSheet(context, state)),
          if (contact.isNotEmpty) _row(Icons.support_agent_rounded, L('联系客服', 'Contact support'), () => showSupportSheet(context, contact)),
          _row(Icons.public_rounded, L('网页版', 'Website'), () => _web('/'), external: true),
          _row(Icons.system_update_rounded, L('检查更新', 'Check for updates'), () => Updater.checkByHand(context), detail: 'v$appVersion'),
        ]),
        const SizedBox(height: 16),
        _group([
          Press(
            scale: .98,
            onTap: () => _confirmLogout(context),
            child: SizedBox(height: 56, child: Center(child: Text(L('退出登录', 'Sign out'), style: ts(15, w: FontWeight.w700, c: C.red)))),
          ),
        ]),
      ],
    );
  }

  Widget _cardBtn(IconData icon, String label, {required bool primary, required VoidCallback onTap}) => Press(
        onTap: onTap,
        child: Container(
          height: 46,
          decoration: BoxDecoration(
            color: primary ? Colors.white : const Color(0x1FFFFFFF),
            borderRadius: BorderRadius.circular(99),
          ),
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(icon, size: 18, color: primary ? C.ink : Colors.white),
            const SizedBox(width: 6),
            Text(label, style: ts(14, w: FontWeight.w800, c: primary ? C.ink : Colors.white)),
          ]),
        ),
      );

  Widget _group(List<Widget> rows) => Container(
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
        child: Column(children: [
          for (var i = 0; i < rows.length; i++) ...[
            if (i > 0) const Padding(padding: EdgeInsets.only(left: 58), child: Divider(height: 1, thickness: 1, color: Color(0x0F000000))),
            rows[i],
          ],
        ]),
      );

  void _web(String path) => launchUrl(Uri.parse('${Api.base}$path'), mode: LaunchMode.externalApplication);

  Future<void> _confirmLogout(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: C.sheet,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
        title: Text(L('退出登录？', 'Sign out?'), style: ts(18, w: FontWeight.w800)),
        content: Text(L('号码不会受影响，重新登录后都还在。', 'Your numbers stay; they\'ll all be here when you sign back in.'), style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(L('取消', 'Cancel'), style: ts(14, c: C.muted))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(L('退出', 'Sign out'), style: ts(14, w: FontWeight.w800, c: C.red))),
        ],
      ),
    );
    if (ok == true) state.logout();
  }

  /// One row: what it is, a short hint of what is behind it (so rows differ), and where it leads.
  Widget _row(IconData icon, String text, VoidCallback onTap, {String? detail, bool external = false}) => Press(
        scale: .98,
        onTap: onTap,
        child: SizedBox(
          height: 56,
          child: Row(children: [
            const SizedBox(width: 18),
            Icon(icon, size: 20, color: C.muted),
            const SizedBox(width: 20),
            Text(text, style: ts(15, w: FontWeight.w600)),
            const SizedBox(width: 12),
            Expanded(child: Text(detail ?? '', textAlign: TextAlign.right, style: ts(13, w: FontWeight.w500, c: C.muted), overflow: TextOverflow.ellipsis)),
            Padding(
              padding: const EdgeInsets.only(left: 4, right: 12),
              child: Icon(external ? Icons.open_in_new_rounded : Icons.chevron_right_rounded, size: external ? 17 : 22, color: C.muted),
            ),
          ]),
        ),
      );
}
