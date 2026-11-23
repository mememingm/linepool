import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import '../core/sender.dart';
import '../core/theme.dart';
import 'ambient.dart';
import 'number_card.dart';
import 'paint/logo.dart';
import 'splash.dart';
import 'widgets.dart';

/// First screen for someone not signed in. A dark stage where the product explains itself without words:
/// a code arrives, the card flips to show it, the next card comes forward. Then: create an account, or sign in.
class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.state});
  final AppState state;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _Demo {
  const _Demo(this.national, this.area, this.skin, this.sender, this.body, this.code);
  final String national, area, sender, body, code;
  final Skin skin;
}

const _demos = [
  _Demo('2135550147', '213', Skin.crimson, 'OpenAI', 'Your OpenAI verification code is 384920', '384920'),
  _Demo('4155550199', '415', Skin.cloud, 'Telegram', 'Telegram code: 51820', '51820'),
  _Demo('3055550188', '305', Skin.street, 'Discord', 'Your Discord security code is 662190', '662190'),
];

enum _Beat { idle, notify, flip, settle }

class _LoginPageState extends State<LoginPage> with TickerProviderStateMixin {
  late final AnimationController _loop = AnimationController(vsync: this, duration: const Duration(milliseconds: 4600))..addListener(_tick);
  late final AnimationController _bob = AnimationController(vsync: this, duration: const Duration(seconds: 6))..repeat();
  int _front = 0;
  _Beat _beat = _Beat.idle;
  double _last = 0;

  final _logoKey = GlobalKey();

  @override
  void initState() {
    super.initState();
    // The splash tile shrinks into this logo.
    Handoff.target = () => Handoff.rectOf(_logoKey);
    Future.delayed(const Duration(milliseconds: 500), () {
      if (mounted) _loop.repeat();
    });
  }

  @override
  void dispose() {
    _loop.dispose();
    _bob.dispose();
    super.dispose();
  }

  void _tick() {
    final v = _loop.value;
    if (v < _last) {
      // One cycle done: the front card tucks behind, the next one comes forward.
      setState(() => _front = (_front + 1) % _demos.length);
      Ambient.set(_glow(_demos[_front].skin));
    }
    _last = v;
    final b = v < .14 ? _Beat.idle : v < .26 ? _Beat.notify : v < .78 ? _Beat.flip : _Beat.settle;
    if (b != _beat) {
      setState(() => _beat = b);
      if (b == _Beat.flip) HapticFeedback.selectionClick();
    }
  }

  List<Color> _glow(Skin s) => switch (s) {
        Skin.crimson => const [Color(0xFFC2412F), Color(0xFF1F4A52)],
        Skin.cloud => const [Color(0xFF4F7FD0), Color(0xFFB7CBE4)],
        Skin.street => const [Color(0xFFC8F04A), Color(0xFF6A4BE0)],
        _ => const [Color(0xFFFF5E7E), Color(0xFF7C5CFF)],
      };

  Future<void> _openAuth(bool register) async {
    HapticFeedback.mediumImpact();
    // The demo behind the sheet holds still while the user types: it is covered anyway, and its frames
    // competed with the keyboard and the text fields.
    _loop.stop();
    _bob.stop();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x99000000),
      builder: (_) => AuthSheet(state: widget.state, register: register),
    );
    if (!mounted) return;
    _loop.repeat();
    _bob.repeat();
  }

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context);
    final pad = MediaQuery.paddingOf(context);
    final cardW = math.min(size.width - 72, 380.0);
    final d = _demos[_front];
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light.copyWith(statusBarColor: Colors.transparent, systemNavigationBarColor: Colors.transparent),
      child: Scaffold(
        backgroundColor: const Color(0xFF09090B),
        body: Stack(children: [
          // Stage light: two coloured fields that follow the front card.
          // Soft gradients, not a blurred layer: the blur was redrawn on every frame, which is what made typing in the
          // sign-in sheet stutter.
          Positioned.fill(
            child: IgnorePointer(
              child: RepaintBoundary(
                child: ValueListenableBuilder<List<Color>>(
                  valueListenable: Ambient.notifier,
                  builder: (_, c, _) => Stack(children: [
                    AnimatedPositioned(
                      duration: const Duration(milliseconds: 1600),
                      curve: M.ease,
                      left: -size.width * .2,
                      top: size.height * (.08 + (_front % 2) * .04),
                      child: _blob(c[0].withValues(alpha: .55), size.width * .8, size.height * .32),
                    ),
                    AnimatedPositioned(
                      duration: const Duration(milliseconds: 1600),
                      curve: M.ease,
                      right: -size.width * .25,
                      top: size.height * (.2 - (_front % 2) * .04),
                      child: _blob(c[1].withValues(alpha: .5), size.width * .75, size.height * .3),
                    ),
                  ]),
                ),
              ),
            ),
          ),
          Padding(
            padding: EdgeInsets.fromLTRB(28, pad.top + 18, 28, pad.bottom + 22),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Logo(key: _logoKey, size: 30, mono: true),
                const SizedBox(width: 10),
                Text('OwnLine', style: ts(18, f: F.disp, w: FontWeight.w700, c: Colors.white)),
                const Spacer(),
                const LangSwitch(dark: true),
              ]),
              Expanded(
                child: Center(
                  child: SizedBox(
                    width: cardW,
                    height: cardW / cardRatio + 130,
                    child: Stack(clipBehavior: Clip.none, alignment: Alignment.bottomCenter, children: [
                      ..._stack(cardW),
                      _notification(d, cardW),
                    ]),
                  ),
                ),
              ),
              // The stage above already shows what it does; one line is enough.
              Arrive(order: 1, child: Text(L('你的美国号码', 'Your US number'), style: ts(38, w: FontWeight.w800, c: Colors.white, ls: -1, h: 1.12))),
              const SizedBox(height: 28),
              Arrive(order: 2, child: Press(
                onTap: () => _openAuth(true),
                child: Container(
                  height: 58,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(99)),
                  child: Text(L('创建账号', 'Create account'), style: ts(16, w: FontWeight.w800)),
                ),
              )),
              const SizedBox(height: 6),
              Press(
                onTap: () => _openAuth(false),
                child: SizedBox(
                  height: 50,
                  child: Center(
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: L('已有账号？', 'Have an account? '), style: ts(14.5, w: FontWeight.w500, c: const Color(0x99FFFFFF))),
                      TextSpan(text: L('登录', 'Sign in'), style: ts(14.5, w: FontWeight.w800, c: Colors.white)),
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

  /// A [w]x[h] ellipse with edges as soft as the 70 px blur it replaces (it overflows its slot by that much).
  Widget _blob(Color c, double w, double h) {
    const sp = 140.0;
    final rw = w / 2 + sp, rh = h / 2 + sp;
    return Transform.translate(
      offset: const Offset(-sp, -sp),
      child: SizedBox(
        width: rw * 2,
        height: rh * 2,
        child: OverflowBox(
          alignment: Alignment.topLeft,
          maxHeight: rw * 2,
          child: Transform(
            transform: Matrix4.diagonal3Values(1, rh / rw, 1),
            child: SizedBox.square(
              dimension: rw * 2,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [c, c, c.withValues(alpha: c.a * .5), c.withValues(alpha: 0)],
                    stops: [0, ((w / 2 - sp) / rw).clamp(0.0, .6), (w / 2) / rw, 1],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// Three cards in depth. Slot 0 is the front; the others sit behind, higher and smaller.
  List<Widget> _stack(double w) {
    final slots = [for (var i = 0; i < _demos.length; i++) (i - _front + _demos.length) % _demos.length];
    final order = List.generate(_demos.length, (i) => i)..sort((a, b) => slots[b].compareTo(slots[a]));
    return [
      for (final i in order)
        AnimatedContainer(
          key: ValueKey(i),
          duration: const Duration(milliseconds: 900),
          curve: M.spring,
          transformAlignment: Alignment.center,
          transform: Matrix4.translationValues(0, -slots[i] * 34.0, 0)..multiply(Matrix4.diagonal3Values(1 - slots[i] * .07, 1 - slots[i] * .07, 1)),
          // Cards behind are dimmed, not made see-through (overlapping translucent cards look muddy).
          child: TweenAnimationBuilder<double>(
            tween: Tween(end: slots[i] == 0 ? 0 : (slots[i] == 1 ? .38 : .62)),
            duration: M.mid,
            builder: (_, dim, child) => ColorFiltered(colorFilter: ColorFilter.mode(Color.fromRGBO(9, 9, 11, dim), BlendMode.srcATop), child: child),
            child: AnimatedBuilder(
              animation: _bob,
              builder: (_, child) => Transform.translate(offset: Offset(0, math.sin(_bob.value * math.pi * 2 + i) * 5), child: child),
              child: ValueListenableBuilder<Offset>(
                valueListenable: Tilt.notifier,
                builder: (_, t, _) => _card(i, w, slots[i] == 0 ? t : Offset.zero, slots[i] == 0 && (_beat == _Beat.flip)),
              ),
            ),
          ),
        ),
    ];
  }

  Widget _card(int i, double w, Offset tilt, bool flipped) {
    final d = _demos[i];
    final lease = Lease(
      id: 'demo-$i', number: '+1${d.national}', area: d.area, status: 'ACTIVE', startedAt: DateTime.now(), expiresAt: DateTime.now().add(const Duration(days: 30)),
      holdUntil: DateTime.now(), renewable: true, unread: 0,
    );
    final msg = Msg(id: 'w$i', sender: '22395', body: d.body, code: d.code, receivedAt: DateTime.now(), readAt: null);
    return NumberCard(
      width: w,
      tilt: tilt,
      flipped: flipped,
      back: CodeBack(msg: msg, lease: lease),
      face: CardFace(national: d.national, area: d.area, skin: d.skin, name: 'OwnLine', days: 30),
    );
  }

  /// The code arriving: drops in above the stack just before the card flips.
  Widget _notification(_Demo d, double w) {
    final show = _beat == _Beat.notify || _beat == _Beat.flip;
    final who = senderLabel('22395', d.body);
    return AnimatedPositioned(
      duration: const Duration(milliseconds: 650),
      curve: M.spring,
      top: show ? 0 : -30,
      left: 8,
      right: 8,
      child: AnimatedOpacity(
        duration: M.fast,
        opacity: show ? 1 : 0,
        child: Container(
          padding: const EdgeInsets.fromLTRB(10, 10, 16, 10),
          decoration: BoxDecoration(
            color: const Color(0xE61C1C20),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: const Color(0x1AFFFFFF)),
            boxShadow: const [BoxShadow(color: Color(0x66000000), blurRadius: 30, offset: Offset(0, 14))],
          ),
          child: Row(children: [
            Ava.of(who, size: 34),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(who.label, style: ts(13.5, w: FontWeight.w800, c: Colors.white)),
                Text(L('发至 +1 ${formatNational(d.national)}', 'To +1 ${formatNational(d.national)}'), style: ts(11.5, w: FontWeight.w500, c: const Color(0x99FFFFFF))),
              ]),
            ),
            Text(d.code, style: ts(20, f: F.mono, c: Colors.white, ls: 1.5)),
          ]),
        ),
      ),
    );
  }
}

enum AuthMode { login, register, forgot }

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
  bool _busy = false, _showPass = false, _sent = false, _resetSent = false, _showInvite = false;
  int _wait = 0;
  Timer? _timer;
  String? _err, _info;

  /// Whether registration needs the emailed code; the server decides (as on the website). Assumed until it answers.
  bool _codeRequired = true;

  @override
  void initState() {
    super.initState();
    widget.state.api.emailCodeRequired().then((v) {
      if (mounted) setState(() => _codeRequired = v);
    }).catchError((Object _) {/* keep asking for the code; the server still validates */});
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
      _info = null;
    });
  }

  Future<void> _run(Future<void> Function() job) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _err = null;
      _info = null;
    });
    try {
      await job();
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _err = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool get _emailOk => RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(_email.text.trim());

  Future<void> _sendCode() => _run(() async {
        if (!_emailOk) throw ApiError(400, 'X', L('先填一个正确的邮箱', 'Enter a valid email first'));
        final wait = await widget.state.api.sendEmailCode(_email.text.trim().toLowerCase());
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
        fillColor: const Color(0x0D000000),
        suffixIcon: suffix,
        contentPadding: EdgeInsets.symmetric(horizontal: 18, vertical: tight ? 14 : 17),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide.none),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: const BorderSide(color: C.ink, width: 1.6)),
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
                  TextField(
                    controller: _email,
                    keyboardType: TextInputType.emailAddress,
                    autofillHints: const [AutofillHints.email],
                    textInputAction: TextInputAction.next,
                    style: ts(15.5, w: FontWeight.w600),
                    decoration: _dec(L('邮箱', 'Email'), tight: tight),
                    onChanged: (_) => setState(() {}),
                  ),
                  if (_mode == AuthMode.register && _codeRequired) ...[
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
                              style: ts(14, w: FontWeight.w800, c: _wait > 0 || !_emailOk ? C.muted : Colors.white)),
                        ),
                      ),
                    ]),
                    // "Sent" is one quiet line under the code field, not a box that pushes the form down.
                    if (_info != null && _err == null)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                        child: Row(children: [
                          const Icon(Icons.mark_email_unread_rounded, size: 15, color: C.muted),
                          const SizedBox(width: 6),
                          Expanded(child: Text(_info!, style: ts(12.5, w: FontWeight.w600, c: C.muted))),
                        ]),
                      ),
                  ],
                  if (_mode != AuthMode.forgot) ...[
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
                            child: TextField(controller: _invite, autofocus: true, textCapitalization: TextCapitalization.characters, style: ts(15.5, w: FontWeight.w600, ls: 1.5), decoration: _dec(L('邀请码', 'Invite code'), tight: tight)),
                          )
                        : Align(alignment: Alignment.centerLeft, child: _link(L('有邀请码？', 'Have an invite code?'), () => setState(() => _showInvite = true))),
                ],
                AnimatedSize(
                  duration: M.mid,
                  curve: M.spring,
                  child: _err != null
                      ? Padding(padding: EdgeInsets.only(top: gap), child: _notice(Icons.error_outline_rounded, _err!, bad: true))
                      : _info != null && _mode != AuthMode.register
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
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                    : Text(switch (_mode) {
                        AuthMode.login => L('登录', 'Sign in'),
                        AuthMode.register => L('注册并进入', 'Create account'),
                        AuthMode.forgot => L('发送重置链接', 'Send reset link'),
                      }, style: ts(16, w: FontWeight.w800, c: Colors.white)),
              ),
            ),
          // Switching mode is not needed mid-typing; hiding it while the keyboard is up gives the fields their room.
          if (!tight || done) ...[
            const SizedBox(height: 4),
            Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              if (_mode == AuthMode.login) ...[
                _link(L('忘记密码', 'Forgot password'), () => _switch(AuthMode.forgot)),
                Text('  ·  ', style: ts(13, c: C.muted)),
                _link(L('没有账号？注册', 'No account? Sign up'), () => _switch(AuthMode.register)),
              ] else
                _link(_mode == AuthMode.register ? L('已有账号？登录', 'Have an account? Sign in') : L('返回登录', 'Back to sign in'), () => _switch(AuthMode.login)),
            ]),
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

  Widget _notice(IconData icon, String text, {bool bad = false}) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: bad ? const Color(0x14E5484D) : const Color(0x0D000000), borderRadius: BorderRadius.circular(14)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(icon, size: 18, color: bad ? C.red : C.ink),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: ts(13.5, w: FontWeight.w600, c: bad ? C.red : C.ink, h: 1.5))),
        ]),
      );
}
