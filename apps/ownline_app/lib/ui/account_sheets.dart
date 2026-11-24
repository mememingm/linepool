import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/theme.dart';
import 'island.dart';
import 'widgets.dart';
import '../core/i18n.dart';

Future<void> _sheet(BuildContext context, Widget child) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      builder: (_) => child,
    );

Widget _frame(BuildContext context, List<Widget> children) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        padding: EdgeInsets.fromLTRB(22, 14, 22, 20 + MediaQuery.paddingOf(context).bottom),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: Container(width: 40, height: 5, decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
          const SizedBox(height: 18),
          ...children,
        ]),
      ),
    );

Widget _primary(String label, {required VoidCallback? onTap, bool busy = false}) => Press(
      onTap: busy ? null : onTap,
      child: Container(
        height: 56,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
        child: busy
            ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
            : Text(label, style: ts(15.5, w: FontWeight.w800, c: Colors.white)),
      ),
    );

// ------------------------------------------------------------------ nickname

/// What the official shop wrote as its contact (free text, e.g. "Telegram @ownline_help" or an email). Offers copy,
/// plus open when it holds a link, a Telegram handle or an email address.
Future<void> showSupportSheet(BuildContext context, String contact) => _sheet(context, _SupportSheet(contact: contact));

class _SupportSheet extends StatelessWidget {
  const _SupportSheet({required this.contact});
  final String contact;

  /// The first thing in the text that can be opened directly.
  Uri? get _target {
    final url = RegExp(r'https?://\S+').firstMatch(contact)?.group(0);
    if (url != null) return Uri.tryParse(url);
    final tme = RegExp(r't\.me/[A-Za-z0-9_]{4,}').firstMatch(contact)?.group(0);
    if (tme != null) return Uri.parse('https://$tme');
    final mail = RegExp(r'[\w.+-]+@[\w-]+\.[\w.-]+').firstMatch(contact)?.group(0);
    if (mail != null) return Uri(scheme: 'mailto', path: mail);
    final handle = RegExp(r'(?:^|\s)@([A-Za-z0-9_]{5,32})\b').firstMatch(contact)?.group(1);
    if (handle != null && contact.toLowerCase().contains('telegram')) return Uri.parse('https://t.me/$handle');
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final target = _target;
    return _frame(context, [
      Text(L('联系客服', 'Contact support'), style: ts(22, w: FontWeight.w800)),
      const SizedBox(height: 4),
      Text(L('遇到充值没到账、号码收不到短信，发号码或订单号给我们。', 'Top-up not arrived or no SMS on a number? Send us the number or order number.'), style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
      const SizedBox(height: 16),
      Container(
        width: double.infinity,
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(18)),
        child: SelectableText(contact, style: ts(15.5, w: FontWeight.w700, h: 1.5)),
      ),
      const SizedBox(height: 18),
      if (target != null) ...[
        _primary(target.scheme == 'mailto' ? L('写邮件', 'Write an email') : L('打开', 'Open'), onTap: () => launchUrl(target, mode: LaunchMode.externalApplication)),
        const SizedBox(height: 10),
      ],
      Press(
        onTap: () {
          Clipboard.setData(ClipboardData(text: contact));
          HapticFeedback.mediumImpact();
          Island.show(IslandSize.mid, Center(child: Text(L('已复制联系方式', 'Contact copied'), style: ts(13, c: Colors.white))), hold: const Duration(milliseconds: 1400));
        },
        child: Container(
          height: target == null ? 56 : 48,
          alignment: Alignment.center,
          decoration: target == null ? BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)) : null,
          child: Text(L('复制', 'Copy'), style: ts(15, w: FontWeight.w800, c: target == null ? Colors.white : C.blue)),
        ),
      ),
    ]);
  }
}
