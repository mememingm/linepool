import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/native.dart';
import '../core/theme.dart';
import 'number_card.dart';
import 'paint/logo.dart';
import 'splash.dart';
import 'widgets.dart';
import '../core/track.dart';

/// First screen for someone not signed in: the splash's stage stays (tunnel, holographic card), then one line,
/// create an account, or sign in.
class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.state});
  final AppState state;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> with TickerProviderStateMixin {
  late final AnimationController _bob = AnimationController(vsync: this, duration: const Duration(seconds: 6))..repeat();
  final _cardKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    Track.screen('login');
    // The splash card comes to rest on this card; the splash's paper fades onto the same paper (2026-11-24).
    Handoff.target = () => Handoff.rectOf(_cardKey);
  }

  @override
  void dispose() {
    _bob.dispose();
    super.dispose();
  }

  Future<void> _openAuth(bool register) async {
    HapticFeedback.mediumImpact();
    // The stage holds still behind the sheet: it is covered anyway, and its frames competed with the keyboard.
    _bob.stop();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x99000000),
      builder: (_) => AuthSheet(state: widget.state, register: register),
    );
    if (!mounted) return;
    _bob.repeat();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final pad = MediaQuery.paddingOf(context);
    final cardW = splashCardWidth(size);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: (Look.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark).copyWith(statusBarColor: Colors.transparent, systemNavigationBarColor: Colors.transparent),
      child: Scaffold(
        backgroundColor: C.bg,
        body: Stack(children: [
          Padding(
            padding: EdgeInsets.fromLTRB(28, pad.top + 18, 28, pad.bottom + 22),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const Logo(size: 30),
                const SizedBox(width: 10),
                Text('OwnLine', style: ts(17, f: F.disp)),
                const Spacer(),
                const LangSwitch(),
              ]),
              Expanded(
                child: Center(
                  child: AnimatedBuilder(
                    animation: _bob,
                    builder: (_, child) => Transform.translate(offset: Offset(0, math.sin(_bob.value * math.pi * 2) * 5), child: child),
                    child: ValueListenableBuilder<bool>(
                      valueListenable: Handoff.covering,
                      // Hidden while the splash card stands in for it, so it is not seen twice.
                      builder: (_, covering, child) => Opacity(opacity: covering ? 0 : 1, child: child),
                      child: SizedBox(key: _cardKey, width: cardW, height: cardW / cardRatio, child: NumberCard(width: cardW, face: splashFace)),
                    ),
                  ),
                ),
              ),
              Arrive(order: 1, child: Text(L('你的美国号码', 'Your US number'), style: ts(40, ls: -1, h: 1.12))),
              const SizedBox(height: 28),
              Arrive(order: 2, child: Press(
                onTap: () => _openAuth(true),
                child: Container(
                  height: 58,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                  child: Text(L('创建账号', 'Create account'), style: ts(15, c: C.onInk)),
                ),
              )),
              const SizedBox(height: 6),
              Press(
                onTap: () => _openAuth(false),
                child: SizedBox(
                  height: 50,
                  child: Center(
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: L('已有账号？', 'Have an account? '), style: ts(15, w: FontWeight.w500, c: C.muted)),
                      TextSpan(text: L('登录', 'Sign in'), style: ts(15)),
                    ])),
                  ),
                ),
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

enum AuthMode { login, emailCode, register, forgot }

/// Sign in, create an account (with the emailed 6-digit code) or ask for a reset link, in one sheet.
class AuthSheet extends StatefulWidget {
  const AuthSheet({super.key, required this.state, required this.register});
  final AppState state;
  final bool register;
  @override
  State<AuthSheet> createState() => _AuthSheetState();
}

class _AuthSheetState extends State<AuthSheet> {
  late AuthMode _mode = widget.register ? AuthMode.register : AuthMode.login;
  final _email = TextEditingController();
  final _pass = TextEditingController();
  final _code = TextEditingController();
  final _name = TextEditingController();
  final _invite = TextEditingController();
  bool _busy = false, _showPass = false, _sent = false, _resetSent = false, _showInvite = false, _inviteFromInstall = false, _checkedInstall = false;
  int _wait = 0;
  Timer? _timer;
  String? _err, _errCode, _info;

  /// Whether registration needs the emailed code; the server decides (as on the website). Assumed until it answers.
  bool _codeRequired = true;

  @override
  void initState() {
    super.initState();
    widget.state.api.emailCodeRequired().then((v) {
      if (mounted) setState(() => _codeRequired = v);
    }).catchError((Object _) {/* keep asking for the code; the server still validates */});
    if (_mode == AuthMode.register) _readInstallInvite();
  }

  /// The invite code written into this app's own install package by the download link (/d/CODE); null for a plain install.
  Future<void> _readInstallInvite() async {
    if (_checkedInstall) return;
    _checkedInstall = true;
    final code = await Native.installInvite();
    if (!mounted || code == null || _invite.text.trim().isNotEmpty) return;
    setState(() {
      _invite.text = code;
      _showInvite = true;
      _inviteFromInstall = true;
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    for (final c in [_email, _pass, _code, _name, _invite]) {
      c.dispose();
    }
    super.dispose();
  }

  void _switch(AuthMode m) {
    HapticFeedback.selectionClick();
    setState(() {
      _mode = m;
      _err = null;
      _errCode = null;
      _info = null;
      if (m == AuthMode.emailCode || m == AuthMode.register) {
        _code.clear();
        _sent = false;
      }
    });
    if (m == AuthMode.register) _readInstallInvite();
  }

  Future<void> _run(Future<void> Function() job) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _err = null;
      _errCode = null;
      _info = null;
    });
    try {
      await job();
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) {
        setState(() {
          _err = errorText(e);
          _errCode = e is ApiError ? e.code : null;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool get _emailOk => RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(_email.text.trim());

  Future<void> _sendCode() => _run(() async {
        if (!_emailOk) throw ApiError(400, 'X', L('先填一个正确的邮箱', 'Enter a valid email first'));
        final email = _email.text.trim().toLowerCase();
        final wait = _mode == AuthMode.emailCode
            ? await widget.state.api.sendEmailSignInCode(email)
            : await widget.state.api.sendEmailCode(email);
        HapticFeedback.mediumImpact();
        setState(() {
          _sent = true;
          _wait = wait;
          _info = L('已发送，去邮箱查收（可能在垃圾邮件里）', 'Sent — check your inbox (and spam)');
        });
        _timer?.cancel();
        _timer = Timer.periodic(const Duration(seconds: 1), (t) {
          if (!mounted || _wait <= 1) {
            t.cancel();
            if (mounted) setState(() => _wait = 0);
            return;
          }
          setState(() => _wait--);
        });
      });

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    final email = _email.text.trim().toLowerCase();
    switch (_mode) {
      case AuthMode.login:
        await _run(() async {
          if (email.isEmpty || _pass.text.isEmpty) throw ApiError(400, 'X', L('请填写邮箱和密码', 'Enter your email and password'));
          await widget.state.login(email, _pass.text);
          HapticFeedback.mediumImpact();
          if (mounted) Navigator.pop(context);
        });
      case AuthMode.emailCode:
        await _run(() async {
          if (!_emailOk) throw ApiError(400, 'X', L('先填一个正确的邮箱', 'Enter a valid email first'));
          if (!RegExp(r'^\d{6}$').hasMatch(_code.text.trim())) throw ApiError(400, 'X', L('请填写邮件里的 6 位验证码', 'Enter the 6-digit code from the email'));
          await widget.state.emailSignIn(email: email, emailCode: _code.text.trim());
          HapticFeedback.mediumImpact();
          if (mounted) Navigator.pop(context);
        });
      case AuthMode.register:
        await _run(() async {
          if (!_emailOk) throw ApiError(400, 'X', L('先填一个正确的邮箱', 'Enter a valid email first'));
          if (_codeRequired && !RegExp(r'^\d{6}$').hasMatch(_code.text.trim())) throw ApiError(400, 'X', L('请填写邮件里的 6 位验证码', 'Enter the 6-digit code from the email'));
          if (_pass.text.length < 8) throw ApiError(400, 'X', L('密码至少 8 位', 'Password needs at least 8 characters'));
          final name = email.split('@').first; // changeable on the website; one less field here
          final inv = _invite.text.trim().toUpperCase();
          if (inv.isNotEmpty && !RegExp(r'^[A-Z0-9]{4,16}$').hasMatch(inv)) throw ApiError(400, 'X', L('邀请码是 4 到 16 位字母或数字', 'Invite codes are 4–16 letters or digits'));
          await widget.state.register(email: email, password: _pass.text, displayName: name, emailCode: _codeRequired ? _code.text.trim() : null, invite: inv.isEmpty ? null : inv);
          HapticFeedback.heavyImpact();
          if (mounted) Navigator.pop(context);
        });
      case AuthMode.forgot:
        await _run(() async {
          if (!_emailOk) throw ApiError(400, 'X', L('先填一个正确的邮箱', 'Enter a valid email first'));
          await widget.state.api.forgotPassword(email);
          setState(() => _resetSent = true);
        });
    }
  }

  InputDecoration _dec(String hint, {Widget? suffix, bool tight = false}) => InputDecoration(
        hintText: hint,
        hintStyle: ts(15, w: FontWeight.w500, c: C.muted, f: F.ui, ls: 0), // not the code field's wide mono spacing
        filled: true,
        fillColor: C.field,
        suffixIcon: suffix,
        contentPadding: EdgeInsets.symmetric(horizontal: 18, vertical: tight ? 14 : 17),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: C.ink, width: 1.6)),
      );

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final kb = mq.viewInsets.bottom;
    // With the keyboard up the room is short: tighter spacing, and the button stays pinned above the keyboard while
    // only the fields scroll (it used to sit below the fold, under a form that ran up into the status bar).
    final tight = kb > 0;
    final gap = tight ? 8.0 : 10.0;
    final title = switch (_mode) {
      AuthMode.login => L('登录', 'Sign in'),
      AuthMode.emailCode => L('邮箱验证码登录', 'Sign in with code'),
      AuthMode.register => L('创建账号', 'Create account'),
      AuthMode.forgot => L('找回密码', 'Reset password'),
    };
    final done = _mode == AuthMode.forgot && _resetSent;
    return Padding(
      padding: EdgeInsets.only(bottom: kb),
      child: Container(
        margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        padding: EdgeInsets.fromLTRB(22, 10, 22, tight ? 10 : 18 + mq.padding.bottom),
        decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
        // Never taller than the room between the status bar and the keyboard.
        constraints: BoxConstraints(maxHeight: mq.size.height - kb - mq.padding.top - 20),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: Container(width: 40, height: 5, margin: EdgeInsets.only(bottom: tight ? 12 : 18), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
          AnimatedSwitcher(
            duration: M.fast,
            child: Text(title, key: ValueKey(_mode), style: ts(tight ? 22 : 26, w: FontWeight.w800, ls: -.5)),
          ),
          SizedBox(height: tight ? 12 : 20),
          Flexible(
            child: SingleChildScrollView(
              physics: const ClampingScrollPhysics(),
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (done)
                  _notice(Icons.mark_email_read_rounded, L('如果这个邮箱注册过，重置链接已经发出。打开邮件里的链接设置新密码，然后回来登录。',
                      'If this email has an account, a reset link is on its way. Open it to set a new password, then sign in here.'))
                else ...[
                  if (_mode == AuthMode.emailCode) ...[
                    Padding(
                      padding: EdgeInsets.only(bottom: gap),
                      child: Text(
                        L('在网页用验证码登录过的账号可直接免密进入，新邮箱会自动开通账号。', 'Accounts created via web email code can sign in here without a password; new emails open an account automatically.'),
                        style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.45),
                      ),
                    ),
                  ],
                  TextField(
                    controller: _email,
                    keyboardType: TextInputType.emailAddress,
                    autofillHints: const [AutofillHints.email],
                    textInputAction: TextInputAction.next,
                    style: ts(15.5, w: FontWeight.w600),
                    decoration: _dec(L('邮箱', 'Email'), tight: tight),
                    onChanged: (_) => setState(() {}),
                  ),
                  if (_mode == AuthMode.emailCode || (_mode == AuthMode.register && _codeRequired)) ...[
                    SizedBox(height: gap),
                    Row(children: [
                      Expanded(
                        child: TextField(
                          controller: _code,
                          keyboardType: TextInputType.number,
                          maxLength: 6,
                          autofillHints: const [AutofillHints.oneTimeCode],
                          style: ts(17, f: F.mono, ls: 3),
                          decoration: _dec(L('邮箱验证码', 'Email code'), tight: tight).copyWith(counterText: ''),
                          onSubmitted: _mode == AuthMode.emailCode ? (_) => _submit() : null,
                        ),
                      ),
                      const SizedBox(width: 10),
                      Press(
                        onTap: _wait > 0 ? null : _sendCode,
                        child: AnimatedContainer(
                          duration: M.fast,
                          height: tight ? 50 : 56,
                          padding: const EdgeInsets.symmetric(horizontal: 16),
                          alignment: Alignment.center,
                          decoration: BoxDecoration(color: _wait > 0 || !_emailOk ? const Color(0x14000000) : C.ink, borderRadius: BorderRadius.circular(16)),
                          child: Text(_wait > 0 ? L('${_wait}s 后重发', 'Resend in ${_wait}s') : (_sent ? L('重新获取', 'Resend') : L('获取验证码', 'Get code')),
                              style: ts(14, w: FontWeight.w800, c: _wait > 0 || !_emailOk ? C.muted : C.onInk)),
                        ),
                      ),
                    ]),
                    // "Sent" is one quiet line under the code field, not a box that pushes the form down.
                    if (_info != null && _err == null)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                        child: Row(children: [
                          Icon(Icons.mark_email_unread_rounded, size: 15, color: C.muted),
                          const SizedBox(width: 6),
                          Expanded(child: Text(_info!, style: ts(12.5, w: FontWeight.w600, c: C.muted))),
                        ]),
                      ),
                  ],
                  if (_mode == AuthMode.login || _mode == AuthMode.register) ...[
                    SizedBox(height: gap),
                    TextField(
                      controller: _pass,
                      obscureText: !_showPass,
                      autofillHints: [_mode == AuthMode.register ? AutofillHints.newPassword : AutofillHints.password],
                      style: ts(15.5, w: FontWeight.w600),
                      decoration: _dec(_mode == AuthMode.register ? L('设置密码（至少 8 位）', 'Password (8+ characters)') : L('密码', 'Password'),
                          tight: tight,
                          suffix: IconButton(onPressed: () => setState(() => _showPass = !_showPass), icon: Icon(_showPass ? Icons.visibility_off_rounded : Icons.visibility_rounded, size: 20, color: C.muted))),
                      onSubmitted: (_) => _submit(),
                    ),
                  ],
                  // Optional, so folded: most people have no invite code, and the form must fit above the keyboard.
                  if (_mode == AuthMode.register)
                    _showInvite
                        ? Padding(
                            padding: EdgeInsets.only(top: gap),
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              TextField(controller: _invite, autofocus: !_inviteFromInstall, textCapitalization: TextCapitalization.characters, style: ts(15.5, w: FontWeight.w600, ls: 1.5), decoration: _dec(L('邀请码', 'Invite code'), tight: tight)),
                              if (_inviteFromInstall)
                                Padding(
                                  padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                                  child: Text(L('已带上邀请码', 'Invite code added'), style: ts(12.5, w: FontWeight.w600, c: C.muted)),
                                ),
                            ]),
                          )
                        : Align(alignment: Alignment.centerLeft, child: _link(L('有邀请码？', 'Have an invite code?'), () => setState(() => _showInvite = true))),
                ],
                AnimatedSize(
                  duration: M.mid,
                  curve: M.spring,
                  child: _err != null
                      ? Padding(
                          padding: EdgeInsets.only(top: gap),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            _notice(Icons.error_outline_rounded, _err!, bad: true),
                            if (_mode == AuthMode.login && _errCode == 'INVALID_CREDENTIALS') ...[
                              const SizedBox(height: 8),
                              Wrap(spacing: 8, runSpacing: 8, children: [
                                if (_codeRequired)
                                  _hintChip(L('改用邮箱验证码登录', 'Use email code'), () => _switch(AuthMode.emailCode)),
                                _hintChip(L('还没账号？去注册', 'Create account'), () => _switch(AuthMode.register)),
                                _hintChip(L('忘记密码', 'Reset password'), () => _switch(AuthMode.forgot)),
                              ]),
                            ] else if (_mode == AuthMode.emailCode && _errCode == 'PASSWORD_LOGIN_REQUIRED') ...[
                              const SizedBox(height: 8),
                              _hintChip(L('改用密码登录', 'Use password'), () => _switch(AuthMode.login)),
                            ],
                          ]),
                        )
                      : _info != null && _mode != AuthMode.register && _mode != AuthMode.emailCode
                          ? Padding(padding: EdgeInsets.only(top: gap), child: _notice(Icons.mark_email_unread_rounded, _info!))
                          : const SizedBox(width: double.infinity),
                ),
              ]),
            ),
          ),
          SizedBox(height: tight ? 12 : 18),
          if (!done)
            Press(
              onTap: _submit,
              child: Container(
                height: tight ? 52 : 58,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: C.ink, borderRadius: BorderRadius.circular(99)),
                child: _busy
                    ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: C.onInk))
                    : Text(switch (_mode) {
                        AuthMode.login => L('登录', 'Sign in'),
                        AuthMode.emailCode => L('验证并登录', 'Verify & sign in'),
                        AuthMode.register => L('注册并进入', 'Create account'),
                        AuthMode.forgot => L('发送重置链接', 'Send reset link'),
                      }, style: ts(16, w: FontWeight.w800, c: C.onInk)),
              ),
            ),
          // Switching mode is not needed mid-typing; hiding it while the keyboard is up gives the fields their room.
          if (!tight || done) ...[
            const SizedBox(height: 4),
            SizedBox(
              width: double.infinity,
              child: Wrap(alignment: WrapAlignment.center, crossAxisAlignment: WrapCrossAlignment.center, children: [
              if (_mode == AuthMode.login) ...[
                if (_codeRequired) ...[
                  _link(L('验证码登录', 'Email code'), () => _switch(AuthMode.emailCode)),
                  Text('  ·  ', style: ts(13, c: C.muted)),
                ],
                _link(L('忘记密码', 'Forgot password'), () => _switch(AuthMode.forgot)),
                Text('  ·  ', style: ts(13, c: C.muted)),
                _link(L('没有账号？注册', 'No account? Sign up'), () => _switch(AuthMode.register)),
              ] else if (_mode == AuthMode.emailCode) ...[
                _link(L('改用密码登录', 'Use password'), () => _switch(AuthMode.login)),
                Text('  ·  ', style: ts(13, c: C.muted)),
                _link(L('注册新账号', 'Sign up'), () => _switch(AuthMode.register)),
              ] else
                _link(_mode == AuthMode.register ? L('已有账号？登录', 'Have an account? Sign in') : L('返回登录', 'Back to sign in'), () => _switch(AuthMode.login)),
            ]),
            ),
          ],
        ]),
      ),
    );
  }

  Widget _link(String t, VoidCallback onTap) => GestureDetector(
        onTap: onTap,
        behavior: HitTestBehavior.opaque,
        child: Padding(padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4), child: Text(t, style: ts(14, w: FontWeight.w700, c: C.ink))),
      );

  Widget _hintChip(String t, VoidCallback onTap) => GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(color: C.field, borderRadius: BorderRadius.circular(99)),
          child: Text(t, style: ts(12.5, w: FontWeight.w700, c: C.ink)),
        ),
      );

  Widget _notice(IconData icon, String text, {bool bad = false}) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: bad ? const Color(0x14E5484D) : C.field, borderRadius: BorderRadius.circular(14)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(icon, size: 18, color: bad ? C.red : C.ink),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: ts(13.5, w: FontWeight.w600, c: bad ? C.red : C.ink, h: 1.5))),
        ]),
      );
}
