import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/native.dart';
import '../core/theme.dart';
import 'island.dart';
import 'widgets.dart';
import '../core/i18n.dart';
import '../core/track.dart';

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
            ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
            : Text(label, style: ts(15.5, w: FontWeight.w800, c: C.onInk)),
      ),
    );

// ------------------------------------------------------------------ nickname

/// Change the account's display name (PATCH /account/profile field=displayName, same as the web).
Future<void> showNicknameSheet(BuildContext context, AppState s) => _sheet(context, _NicknameSheet(s: s));

class _NicknameSheet extends StatefulWidget {
  const _NicknameSheet({required this.s});
  final AppState s;
  @override
  State<_NicknameSheet> createState() => _NicknameSheetState();
}

class _NicknameSheetState extends State<_NicknameSheet> {
  late final _c = TextEditingController(text: widget.s.user?.displayName ?? '');
  bool _busy = false;
  String? _err;

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _c.text.trim();
    if (name.isEmpty) {
      setState(() => _err = L('昵称不能为空', "The nickname can't be empty"));
      return;
    }
    if (name == widget.s.user?.displayName) {
      Navigator.pop(context);
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      await widget.s.api.updateDisplayName(name);
      await widget.s.refreshUser();
      HapticFeedback.mediumImpact();
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _err = errorText(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => _frame(context, [
        Text(L('昵称', 'Nickname'), style: ts(22, w: FontWeight.w800)),
        const SizedBox(height: 14),
        TextField(
          controller: _c,
          autofocus: true,
          maxLength: 40,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _save(),
          style: ts(17, w: FontWeight.w600),
          decoration: InputDecoration(
            counterText: '',
            hintText: L('怎么称呼你', 'What should we call you'),
            hintStyle: ts(15, w: FontWeight.w500, c: C.muted),
            filled: true,
            fillColor: C.surface,
            contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(18), borderSide: BorderSide.none),
          ),
        ),
        if (_err != null) ...[
          const SizedBox(height: 10),
          Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red)),
        ],
        const SizedBox(height: 18),
        _primary(L('保存', 'Save'), onTap: _save, busy: _busy),
      ]);
}


/// 我的 → 意见反馈 (2026-11-25): a short text and an optional contact, sent with the app version and phone model.
Future<void> showFeedbackSheet(BuildContext context, AppState s, String appVersion) => _sheet(context, _FeedbackSheet(s: s, appVersion: appVersion));

class _FeedbackSheet extends StatefulWidget {
  const _FeedbackSheet({required this.s, required this.appVersion});
  final AppState s;
  final String appVersion;
  @override
  State<_FeedbackSheet> createState() => _FeedbackSheetState();
}

class _FeedbackSheetState extends State<_FeedbackSheet> {
  @override
  void initState() {
    super.initState();
    Track.screen('feedback');
  }

  final _body = TextEditingController();
  final _contact = TextEditingController();
  static final _nonWhitespace = RegExp(r'\S');
  bool _busy = false;
  String? _err, _bodyError, _contactError;

  @override
  void dispose() {
    _body.dispose();
    _contact.dispose();
    super.dispose();
  }

  // Dart RegExp uses ECMAScript whitespace, and String.length counts UTF-16 code units.
  static String _trim(String value) {
    final start = value.indexOf(_nonWhitespace);
    if (start < 0) return '';
    return value.substring(start, value.lastIndexOf(_nonWhitespace) + 1);
  }

  Future<void> _send() async {
    if (_busy) return;
    final body = _trim(_body.text);
    final contact = _trim(_contact.text);
    final bodyError = body.isEmpty
        ? L('请填写反馈内容', 'Enter your feedback')
        : body.length > 2000
            ? L('反馈内容最多 2000 个字符，部分表情占多个字符', 'Feedback can be up to 2,000 characters. Some emoji count as more than one.')
            : null;
    final contactError = contact.length > 120
        ? L('联系方式最多 120 个字符，部分表情占多个字符', 'Contact details can be up to 120 characters. Some emoji count as more than one.')
        : null;
    final valid = bodyError == null && contactError == null;
    setState(() {
      _bodyError = bodyError;
      _contactError = contactError;
      _err = null;
      _busy = valid;
    });
    if (!valid) return;
    try {
      await widget.s.api.sendFeedback(body: body, contact: contact, appVersion: widget.appVersion, device: await Native.device(), lang: Lang.en ? 'en' : 'zh');
      Track.event('feedback_send', {'contact': contact.isNotEmpty});
      HapticFeedback.mediumImpact();
      if (!mounted) return;
      Navigator.pop(context);
      Island.done(L('反馈已收到', 'Feedback sent'), L('谢谢你，我们会认真看每一条', 'Thank you, we read every one'));
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _err = errorText(e);
        });
      }
    }
  }

  InputDecoration _field(String hint, String? error) => InputDecoration(
        errorText: error,
        errorMaxLines: 3,
        errorStyle: ts(13.5, w: FontWeight.w600, c: C.red),
        hintText: hint,
        hintStyle: ts(15, w: FontWeight.w500, c: C.muted),
        filled: true,
        fillColor: C.surface,
        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(18), borderSide: BorderSide.none),
      );

  @override
  Widget build(BuildContext context) => _frame(context, [
        Text(L('意见反馈', 'Feedback'), style: ts(22, w: FontWeight.w800)),
        const SizedBox(height: 6),
        Text(L('哪里不好用、想要什么功能，都可以告诉我们。', 'Tell us what does not work well or what you would like to see.'), style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
        const SizedBox(height: 14),
        TextField(
          controller: _body,
          autofocus: true,
          minLines: 4,
          maxLines: 8,
          style: ts(16, w: FontWeight.w500, h: 1.45),
          decoration: _field(L('你的想法', 'Your thoughts'), _bodyError),
          onChanged: (_) {
            if (_bodyError != null) setState(() => _bodyError = null);
          },
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _contact,
          textInputAction: TextInputAction.done,
          style: ts(15, w: FontWeight.w500),
          decoration: _field(L('联系方式（选填，方便我们回复你）', 'Contact (optional, so we can reply)'), _contactError),
          onChanged: (_) {
            if (_contactError != null) setState(() => _contactError = null);
          },
        ),
        if (_err != null) ...[
          const SizedBox(height: 10),
          Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red)),
        ],
        const SizedBox(height: 18),
        _primary(L('发送', 'Send'), onTap: _send, busy: _busy),
      ]);
}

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
          child: Text(L('复制', 'Copy'), style: ts(15, w: FontWeight.w800, c: target == null ? C.onInk : C.blue)),
        ),
      ),
    ]);
  }
}
