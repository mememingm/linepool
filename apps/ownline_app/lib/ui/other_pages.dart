import 'update_sheet.dart';
import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/theme.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import 'gallery_page.dart';
import 'invite_page.dart';
import 'topup_page.dart';
import 'wallet_page.dart';
import 'widgets.dart';

/// Shown in 我的; keep in step with pubspec.yaml.
String get appVersion => Updater.versionName;

/// 我的: balance, a short summary of what the account has done, sign-out.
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
        // The account and its money in one place: whose account, how much, and the two things you do with it.
        Container(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
          decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(26)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(u?.email ?? '', style: ts(13, w: FontWeight.w600, c: const Color(0xB3FFFFFF)), overflow: TextOverflow.ellipsis),
            const SizedBox(height: 14),
            Text('余额', style: ts(13, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
            const SizedBox(height: 2),
            TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: cents / 100),
              duration: const Duration(milliseconds: 1100),
              curve: M.ease,
              builder: (_, v, _) => Text('\$${v.toStringAsFixed(2)}', style: ts(40, w: FontWeight.w800, ls: -1, c: Colors.white)),
            ),
            const SizedBox(height: 16),
            Row(children: [
              Expanded(child: _cardBtn(Icons.add_rounded, 'USDT 充值', primary: true, onTap: () => openTopUp(context, state))),
              const SizedBox(width: 10),
              Expanded(child: _cardBtn(Icons.receipt_long_rounded, '账单', primary: false, onTap: () => openWallet(context, state))),
            ]),
          ]),
        ),
        const SizedBox(height: 16),
        Press(scale: .98, onTap: () => openInvite(context, state), child: const InviteBanner()),
        const SizedBox(height: 16),
        _group(null, [
          _row(Icons.style_rounded, '卡面图鉴', C.ink, () => openGallery(context, state), chevron: true),
          _row(Icons.open_in_new_rounded, '在网页打开（短信转发、更多设置）', C.ink, () => _web('/'), chevron: true),
          _row(Icons.system_update_rounded, '检查更新', C.ink, () => Updater.checkByHand(context), chevron: true),
          _row(Icons.key_rounded, '修改密码', C.ink, () => _web('/forgot-password${u == null ? '' : '?email=${Uri.encodeQueryComponent(u.email)}'}'), chevron: true),
        ]),
        const SizedBox(height: 16),
        // Kept apart from everyday rows so it isn't hit on the way to something else.
        _group(null, [
          _row(Icons.logout_rounded, '退出登录', C.red, () => _confirmLogout(context)),
        ]),
        const SizedBox(height: 28),
        Center(child: Text('OwnLine $appVersion · 美国专属号码', style: ts(12, w: FontWeight.w500, c: C.muted))),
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

  Widget _group(String? title, List<Widget> rows) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (title != null) ...[
          Padding(padding: const EdgeInsets.only(left: 4), child: Text(title, style: ts(15, w: FontWeight.w800))),
          const SizedBox(height: 10),
        ],
        Container(
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
          child: Column(children: [
            for (var i = 0; i < rows.length; i++) ...[
              if (i > 0) const Padding(padding: EdgeInsets.only(left: 58), child: Divider(height: 1, thickness: 1, color: Color(0x0F000000))),
              rows[i],
            ],
          ]),
        ),
      ]);

  void _web(String path) => launchUrl(Uri.parse('${Api.base}$path'), mode: LaunchMode.externalApplication);

  Future<void> _confirmLogout(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: C.sheet,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
        title: Text('退出登录？', style: ts(18, w: FontWeight.w800)),
        content: Text('号码不会受影响，重新登录后都还在。', style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text('取消', style: ts(14, c: C.muted))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text('退出', style: ts(14, w: FontWeight.w800, c: C.red))),
        ],
      ),
    );
    if (ok == true) state.logout();
  }

  Widget _row(IconData icon, String text, Color c, VoidCallback? onTap, {bool chevron = false}) {
    final row = SizedBox(
      height: 58,
      child: Row(children: [
        const SizedBox(width: 18),
        Icon(icon, size: 20, color: c == C.ink ? C.muted : c),
        const SizedBox(width: 20),
        Expanded(child: Text(text, style: ts(15, w: FontWeight.w600, c: c), overflow: TextOverflow.ellipsis)),
        if (chevron) const Padding(padding: EdgeInsets.only(right: 12), child: Icon(Icons.chevron_right_rounded, size: 22, color: C.muted)),
      ]),
    );
    return onTap == null ? row : Press(scale: .98, onTap: onTap, child: row);
  }
}
