import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart' show PlatformException;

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

/// 我的, top to bottom in the order people need it: the money (and the two things done with it),
/// the invite, then records, then account and help. Sign-out sits apart so it is never hit on the way to something.
class MePage extends StatelessWidget {
  const MePage({super.key, required this.state});
  final AppState state;
  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final u = state.user;
    final cents = u?.pointsBalance ?? 0;
    return ListView(
      physics: const BouncingScrollPhysics(),
      padding: EdgeInsets.fromLTRB(20, top + 12, 20, 140),
      children: [
        // The money: how much, top up, and where it went.
        Container(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
          decoration: BoxDecoration(color: C.heroCard, borderRadius: BorderRadius.circular(26)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(L('余额', 'Balance'), style: ts(13, w: FontWeight.w500, c: C.onInkMuted)),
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
        Group(children: [
          ListRow(icon: Icons.shopping_bag_rounded, title: L('订单', 'Orders'), onTap: () => openOrders(context, state)),
          ListRow(icon: Icons.style_rounded, title: L('卡面图鉴', 'Card gallery'), onTap: () => openGallery(context, state)),
          if (Campaigns.giftCodes) ListRow(icon: Icons.confirmation_number_rounded, title: L('兑换码', 'Gift code'), onTap: () => showRedeemSheet(context, state)),
        ]),
        const SizedBox(height: 16),
        Group(children: [
          // Account basics (2026-11-25): the nickname to edit, the sign-in email to see.
          ListRow(icon: Icons.person_rounded, title: L('昵称', 'Nickname'), detail: u?.displayName ?? '', onTap: () => showNicknameSheet(context, state)),
          ListRow(icon: Icons.mail_rounded, title: L('邮箱', 'Email'), onTap: null, trailing: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 210), child: Text(u?.email ?? '', maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(13, w: FontWeight.w500, c: C.muted)))),
          // Language: the switch itself sits in the row, one tap, no sheet.
          ListRow(icon: Icons.translate_rounded, title: L('语言', 'Language'), onTap: null, trailing: const LangSwitch()),
          ListRow(icon: Icons.dark_mode_rounded, title: L('深色模式', 'Dark mode'), onTap: null, trailing: const LookSwitch()),
          ListRow(icon: Icons.key_rounded, title: L('修改密码', 'Change password'), onTap: () => showPasswordSheet(context, state)),
          ListRow(icon: Icons.rate_review_rounded, title: L('意见反馈', 'Feedback'), onTap: () => showFeedbackSheet(context, state, appVersion)),
          ListRow(icon: Icons.support_agent_rounded, title: L('Telegram 客服', 'Telegram support'), onTap: () => _openSupport(context), external: true),
          ListRow(icon: Icons.public_rounded, title: L('网页版', 'Website'), onTap: () => _web('/'), external: true),
          ListRow(icon: Icons.system_update_rounded, title: L('检查更新', 'Check for updates'), onTap: () => Updater.checkByHand(context), detail: 'v$appVersion'),
        ]),
        const SizedBox(height: 16),
        Group(children: [
          Press(
            scale: .98,
            onTap: () => _confirmLogout(context),
            child: SizedBox(height: 56, child: Center(child: Text(L('退出登录', 'Sign out'), style: ts(15, w: FontWeight.w500, c: C.red)))),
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
            Icon(icon, size: 18, color: primary ? C.black : Colors.white),
            const SizedBox(width: 6),
            Text(label, style: ts(14, w: FontWeight.w800, c: primary ? C.black : Colors.white)),
          ]),
        ),
      );

  void _web(String path) => launchUrl(Uri.parse('${Api.base}$path'), mode: LaunchMode.externalApplication);

  Future<void> _openSupport(BuildContext context) async {
    final support = Uri.https('t.me', '/ownlinekefubot');
    try {
      if (await launchUrl(support, mode: LaunchMode.externalApplication)) return;
    } on PlatformException {
      // Some devices report the absence of a URL handler as a platform error.
    }
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(L('无法打开 Telegram', 'Could not open Telegram')),
        content: SelectableText(support.toString()),
        actions: [TextButton(onPressed: () => Navigator.pop(dialogContext), child: Text(L('关闭', 'Close')))],
      ),
    );
  }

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
}
