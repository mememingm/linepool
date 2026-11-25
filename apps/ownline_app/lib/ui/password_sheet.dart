import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/theme.dart';
import 'island.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Change the password without leaving the app (2026-11-23: it used to open the website).
/// Forgot the current one: request a reset link from here, then open the link in the browser.
Future<void> showPasswordSheet(BuildContext context, AppState s) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      builder: (_) => _PasswordSheet(s: s),
    );

class _PasswordSheet extends StatefulWidget {
  const _PasswordSheet({required this.s});
  final AppState s;
  @override
  State<_PasswordSheet> createState() => _PasswordSheetState();
}

class _PasswordSheetState extends State<_PasswordSheet> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _again = TextEditingController();
  bool _show = false, _busy = false, _resetRequested = false;
  String? _err;

  @override
  void dispose() {
    for (final c in [_current, _next, _again]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    final next = _next.text;
    String? problem;
    if (_current.text.isEmpty) problem = L('请填写当前密码', 'Enter your current password');
    if (problem == null && next.length < 8) problem = L('新密码至少 8 位', 'The new password needs at least 8 characters');
    if (problem == null && next != _again.text) problem = L('两次输入的新密码不一样', 'The two new passwords don\'t match');
    if (problem == null && next == _current.text) problem = L('新密码和当前密码一样', 'The new password is the same as the current one');
    if (problem != null) return setState(() => _err = problem);
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      await widget.s.api.changePassword(_current.text, next);
      HapticFeedback.mediumImpact();
      if (!mounted) return;
      Navigator.pop(context);
      Island.done(L('密码已修改', 'Password changed'), L('其他设备上的登录已退出', 'Other devices were signed out'));
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _forgot() async {
    final email = widget.s.user?.email;
    if (email == null || _busy) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      await widget.s.api.forgotPassword(email);
      if (mounted) setState(() => _resetRequested = true);
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  InputDecoration _dec(String hint) => InputDecoration(
        hintText: hint,
        hintStyle: ts(15, w: FontWeight.w500, c: C.muted),
        filled: true,
        fillColor: const Color(0x0D000000),
        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 17),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: const BorderSide(color: C.ink, width: 1.6)),
      );

  Widget _field(TextEditingController c, String hint, {TextInputAction action = TextInputAction.next, bool eye = false}) => TextField(
        controller: c,
        obscureText: !_show,
        textInputAction: action,
        onSubmitted: action == TextInputAction.done ? (_) => _submit() : null,
        style: ts(15.5, w: FontWeight.w600),
        decoration: _dec(hint).copyWith(
          suffixIcon: eye ? IconButton(onPressed: () => setState(() => _show = !_show), icon: Icon(_show ? Icons.visibility_off_rounded : Icons.visibility_rounded, size: 20, color: C.muted)) : null,
        ),
      );

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final kb = mq.viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: kb),
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        padding: EdgeInsets.fromLTRB(22, 10, 22, 18 + (kb > 0 ? 0 : mq.padding.bottom)),
        constraints: BoxConstraints(maxHeight: mq.size.height - kb - mq.padding.top - 16),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
        child: SingleChildScrollView(
          physics: const ClampingScrollPhysics(),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Center(child: Container(width: 40, height: 5, margin: const EdgeInsets.only(bottom: 18), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
            Text(L('修改密码', 'Change password'), style: ts(26, w: FontWeight.w800, ls: -.5)),
            const SizedBox(height: 20),
            if (_resetRequested)
              _notice(L('已受理密码重置请求。如果该邮箱已注册且账号可用，请检查收件箱和垃圾邮件，查找重置邮件。链接 30 分钟内有效。',
                  'Reset request received. If this email belongs to an active account, check your inbox and spam folder for a reset email. The link is valid for 30 minutes.'))
            else ...[
              _field(_current, L('当前密码', 'Current password'), eye: true),
              const SizedBox(height: 10),
              _field(_next, L('新密码（至少 8 位）', 'New password (8+ characters)')),
              const SizedBox(height: 10),
              _field(_again, L('再输一次新密码', 'New password again'), action: TextInputAction.done),
            ],
            AnimatedSize(
              duration: M.mid,
              curve: M.ease,
              child: _err == null
                  ? const SizedBox(width: double.infinity)
                  : Padding(padding: const EdgeInsets.only(top: 12), child: Text(_err!, style: ts(13.5, w: FontWeight.w600, c: C.red, h: 1.5))),
            ),
            const SizedBox(height: 18),
            Press(
              onTap: _busy ? null : _resetRequested ? () => Navigator.pop(context) : _submit,
              child: Container(
                height: 56,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                child: _busy
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                    : Text(_resetRequested ? L('好的', 'OK') : L('确认修改', 'Change password'), style: ts(16, w: FontWeight.w800, c: Colors.white)),
              ),
            ),
            Center(
              child: TextButton(
                onPressed: _busy || widget.s.user?.email == null ? null : _forgot,
                child: Text(_resetRequested ? L('重新申请重置链接', 'Request another reset link') : L('忘记当前密码？申请重置链接', 'Forgot it? Request a reset link'),
                    style: ts(14, w: FontWeight.w700, c: C.muted)),
              ),
            ),
          ]),
        ),
      ),
    );
  }

  Widget _notice(String t) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: const Color(0x0D000000), borderRadius: BorderRadius.circular(16)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Icon(Icons.mark_email_read_rounded, size: 20, color: C.ink),
          const SizedBox(width: 10),
          Expanded(child: Text(t, style: ts(14, w: FontWeight.w600, h: 1.5))),
        ]),
      );
}
