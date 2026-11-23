import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/app_state.dart';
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

Future<void> showNameSheet(BuildContext context, AppState s) => _sheet(context, _NameSheet(s: s));

class _NameSheet extends StatefulWidget {
  const _NameSheet({required this.s});
  final AppState s;
  @override
  State<_NameSheet> createState() => _NameSheetState();
}

class _NameSheetState extends State<_NameSheet> {
  late final _name = TextEditingController(text: widget.s.user?.displayName ?? '');
  bool _busy = false;
  String? _err;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final v = _name.text.trim();
    if (v.isEmpty) return setState(() => _err = L('昵称不能为空', 'The nickname can\'t be empty'));
    if (v == widget.s.user?.displayName) return Navigator.pop(context);
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      await widget.s.api.updateDisplayName(v);
      await widget.s.refreshUser();
      HapticFeedback.mediumImpact();
      if (!mounted) return;
      Navigator.pop(context);
      Island.done(L('昵称已更新', 'Nickname updated'), v);
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => _frame(context, [
        Text(L('昵称', 'Nickname'), style: ts(22, w: FontWeight.w800)),
        const SizedBox(height: 4),
        Text(L('只是给自己看的称呼，不影响登录。', 'Just what you\'re called here; it doesn\'t change how you sign in.'), style: ts(13.5, w: FontWeight.w500, c: C.muted)),
        const SizedBox(height: 16),
        TextField(
          controller: _name,
          autofocus: true,
          maxLength: 80,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _save(),
          style: ts(16, w: FontWeight.w700),
          decoration: InputDecoration(
            counterText: '',
            filled: true,
            fillColor: C.surface,
            contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: const BorderSide(color: C.ink, width: 1.6)),
          ),
        ),
        if (_err != null) Padding(padding: const EdgeInsets.only(top: 10, left: 4), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red))),
        const SizedBox(height: 18),
        _primary(L('保存', 'Save'), onTap: _save, busy: _busy),
      ]);
}

// ------------------------------------------------------------------ support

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
