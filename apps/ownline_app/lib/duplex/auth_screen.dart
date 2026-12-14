import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'dx_api.dart';
import 'motion.dart';
import 'store.dart';
import 'tokens.dart';

enum _AuthMode { login, register, forgot }

/// Atmospheric Authentication Screen over the living sky (Login / Register / Email Code / Forgot Password).
class DxAuthScreen extends StatefulWidget {
  const DxAuthScreen({super.key, required this.store});
  final DxStore store;
  @override
  State<DxAuthScreen> createState() => _DxAuthScreenState();
}

class _DxAuthScreenState extends State<DxAuthScreen> {
  _AuthMode _mode = _AuthMode.login;
  final _emailCtrl = TextEditingController(), _passCtrl = TextEditingController();
  final _nameCtrl = TextEditingController(), _codeCtrl = TextEditingController();
  bool _obscure = true, _busy = false, _codeRequired = false, _codeChecked = false, _sendingCode = false;
  final _resendLeft = ValueNotifier<int>(0);
  Timer? _resendTimer;
  String? _error, _notice;

  @override
  void dispose() {
    _resendTimer?.cancel(); _resendLeft.dispose();
    _emailCtrl.dispose(); _passCtrl.dispose(); _nameCtrl.dispose(); _codeCtrl.dispose();
    super.dispose();
  }

  Future<void> _checkEmailCodeRequired() async {
    if (_codeChecked || !widget.store.api.isConfigured) return;
    try {
      final req = await widget.store.api.emailCodeRequired();
      if (mounted) setState(() { _codeRequired = req; _codeChecked = true; });
    } catch (_) {}
  }

  Future<void> _sendCode() async {
    if (_sendingCode || _resendLeft.value > 0) return;
    final email = _emailCtrl.text.trim();
    if (!email.contains('@')) { setState(() => _error = widget.store.zh ? '请先输入正确邮箱' : 'Enter a valid email first'); return; }
    setState(() { _sendingCode = true; _error = null; _notice = null; });
    try {
      final sec = await widget.store.api.sendEmailCode(email);
      if (!mounted) return;
      HapticFeedback.mediumImpact();
      _resendLeft.value = sec;
      setState(() => _notice = widget.store.zh ? '验证码已发至邮箱，请查收' : 'Verification code sent');
      _resendTimer?.cancel();
      _resendTimer = Timer.periodic(const Duration(seconds: 1), (t) {
        if (!mounted || _resendLeft.value <= 1) { t.cancel(); if (mounted) _resendLeft.value = 0; } else { _resendLeft.value--; }
      });
    } catch (e) {
      if (mounted) setState(() => _error = dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _sendingCode = false);
    }
  }

  Future<void> _submit() async {
    if (_busy) return;
    final s = widget.store, zh = s.zh;
    if (!s.api.isConfigured) { setState(() => _error = zh ? '服务暂未就绪，请稍后重试' : 'Service unavailable, please try again'); return; }
    final email = _emailCtrl.text.trim(), pass = _passCtrl.text;
    if (_mode == _AuthMode.login) {
      if (email.length < 3 || email.contains(' ')) {
        setState(() => _error = zh ? '请输入邮箱或团队工号' : 'Enter your email or team username');
        return;
      }
    } else if (email.isEmpty || !email.contains('@')) {
      setState(() => _error = zh ? '请输入有效的邮箱地址' : 'Enter a valid email');
      return;
    }
    setState(() { _busy = true; _error = null; _notice = null; });
    try {
      if (_mode == _AuthMode.forgot) {
        await s.api.forgotPassword(email);
        if (!mounted) return;
        HapticFeedback.mediumImpact();
        setState(() => _notice = zh ? '如果该邮箱已注册，重置邮件已发出，请查收' : 'If registered, a reset link has been sent to your email');
        return;
      }
      if (pass.length < 8) { setState(() => _error = zh ? '密码至少 8 位' : 'Password must be at least 8 characters'); return; }
      if (_mode == _AuthMode.login) {
        await s.login(email, pass);
      } else {
        final name = _nameCtrl.text.trim().isEmpty ? email.split('@').first : _nameCtrl.text.trim();
        await s.register(email: email, password: pass, displayName: name, emailCode: _codeRequired ? _codeCtrl.text.trim() : null);
      }
      if (mounted) HapticFeedback.heavyImpact();
    } catch (e) {
      if (!mounted) return;
      if (e is DxApiError && e.code == 'EMAIL_CODE_REQUIRED') {
        setState(() { _codeRequired = true; _codeChecked = true; _error = dxErrorText(e, zh: zh); });
      } else {
        setState(() => _error = dxErrorText(e, zh: zh));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store, c = DxColors.of(s.skyPalette.isLightUi), zh = s.zh;
    final bot = MediaQuery.viewPaddingOf(context).bottom, needsRegCode = _mode == _AuthMode.register && _codeRequired;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        resizeToAvoidBottomInset: false, backgroundColor: Colors.transparent,
        body: Stack(children: [
          SafeArea(
            bottom: false,
            child: LayoutBuilder(
              builder: (_, constraints) => SingleChildScrollView(
                physics: const BouncingScrollPhysics(), padding: EdgeInsets.fromLTRB(20, 12, 20, bot + 24),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: constraints.maxHeight - 36),
                  child: Column(mainAxisAlignment: MainAxisAlignment.spaceBetween, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                      Row(mainAxisSize: MainAxisSize.min, children: [
                        const SizedBox(width: 22, height: 22, child: CustomPaint(painter: _NoonPingMarkPainter())),
                        const SizedBox(width: 8), Text('NOONPING', style: DxType.meta(c.ink, semi: true, mono: true)),
                      ]),
                      DxPress(
                        onTap: () { HapticFeedback.selectionClick(); s.toggleLang(); },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                          decoration: BoxDecoration(color: c.frost, borderRadius: BorderRadius.circular(DxRadius.pill), border: Border.all(color: c.rim)),
                          child: Text(zh ? 'EN' : '中文', style: DxType.meta(c.inkSoft, semi: true)),
                        ),
                      ),
                    ]),
                    Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      const SizedBox(height: 36),
                      Text(
                        switch (_mode) {
                          _AuthMode.login => zh ? '你的美国双向号码' : 'Your US Two-Way Line',
                          _AuthMode.register => zh ? '创建 NoonPing 账号' : 'Create NoonPing Account',
                          _AuthMode.forgot => zh ? '重置登录密码' : 'Reset Password',
                        },
                        style: DxType.hero(c.ink).copyWith(fontSize: 26, shadows: c.isLight ? null : const [Shadow(color: Color(0x550B0E17), blurRadius: 12, offset: Offset(0, 2))]),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        switch (_mode) {
                          _AuthMode.login => zh ? '登录以同步你的号码、短信往来与验证码' : 'Sign in to sync lines, SMS threads, and codes',
                          _AuthMode.register => zh ? '注册后即可选号开通，支持发短信与收验证码' : 'Sign up to pick a US number for SMS & codes',
                          _AuthMode.forgot => zh ? '输入注册邮箱，我们将发送密码重置链接' : 'We will send a password reset link to your email',
                        },
                        style: DxType.body(c.inkSoft).copyWith(shadows: c.isLight ? null : const [Shadow(color: Color(0x4D0B0E17), blurRadius: 8, offset: Offset(0, 1))]),
                      ),
                      const SizedBox(height: 22),
                      _frostField(c, _emailCtrl, _mode == _AuthMode.login ? (zh ? '邮箱或团队工号' : 'Email or team username') : (zh ? '邮箱地址' : 'Email address'),
                          keyboard: _mode == _AuthMode.login ? TextInputType.text : TextInputType.emailAddress,
                          action: _mode == _AuthMode.forgot ? TextInputAction.done : TextInputAction.next, onSubmitted: _mode == _AuthMode.forgot ? (_) => _submit() : null),
                      if (_mode == _AuthMode.register) ...[
                        const SizedBox(height: 10), _frostField(c, _nameCtrl, zh ? '昵称（选填）' : 'Display name (optional)', action: TextInputAction.next),
                      ],
                      if (_mode != _AuthMode.forgot) ...[
                        const SizedBox(height: 10),
                        _frostField(c, _passCtrl, zh ? '密码（至少 8 位）' : 'Password (8+ chars)',
                            obscure: _obscure, action: needsRegCode ? TextInputAction.next : TextInputAction.done, onSubmitted: needsRegCode ? null : (_) => _submit(),
                            trailing: DxPress(
                              onTap: () => setState(() => _obscure = !_obscure),
                              child: Padding(padding: const EdgeInsets.all(6), child: Icon(_obscure ? Icons.visibility_off_outlined : Icons.visibility_outlined, size: 18, color: c.inkMuted)),
                            )),
                      ],
                      if (needsRegCode) ...[
                        const SizedBox(height: 10),
                        _frostField(c, _codeCtrl, zh ? '6 位邮箱验证码' : '6-digit email code',
                            keyboard: TextInputType.number, action: TextInputAction.done, onSubmitted: (_) => _submit(),
                            trailing: ValueListenableBuilder<int>(
                              valueListenable: _resendLeft,
                              builder: (_, left, _) => DxPress(
                                onTap: left > 0 || _sendingCode ? null : _sendCode,
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                                  decoration: BoxDecoration(color: c.glassLight, borderRadius: BorderRadius.circular(DxRadius.pill)),
                                  child: Text(left > 0 ? '${left}s' : (_sendingCode ? '…' : (zh ? '获取验证码' : 'Send code')), style: DxType.meta(c.ink, semi: true)),
                                ),
                              ),
                            )),
                      ],
                      if (_error != null) ...[const SizedBox(height: 10), Text(_error!, style: DxType.meta(c.red, semi: true))],
                      if (_notice != null) ...[const SizedBox(height: 10), Text(_notice!, style: DxType.meta(c.green, semi: true))],
                      const SizedBox(height: 18),
                      DxPress(
                        scale: _busy ? 1.0 : 0.97, onTap: _busy ? null : _submit,
                        child: Container(
                          height: 50, alignment: Alignment.center,
                          decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(DxRadius.pill)),
                          child: Text(_busy ? (zh ? '请稍候…' : 'Please wait…') : switch (_mode) {
                            _AuthMode.login => zh ? '登录' : 'Sign In',
                            _AuthMode.register => zh ? '注册并进入' : 'Create Account',
                            _AuthMode.forgot => zh ? '发送重置邮件' : 'Send Reset Link',
                          }, style: DxType.title(c.focalInk)),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                        _modePill(c, _mode == _AuthMode.login ? (zh ? '没有账号？注册' : 'Create account') : (zh ? '已有账号？登录' : 'Back to sign in'), () {
                          HapticFeedback.selectionClick();
                          setState(() { _error = null; _notice = null; _mode = _mode == _AuthMode.login ? _AuthMode.register : _AuthMode.login; });
                          if (_mode == _AuthMode.register) unawaited(_checkEmailCodeRequired());
                        }),
                        if (_mode == _AuthMode.login)
                          _modePill(c, zh ? '忘记密码？' : 'Forgot password?', () {
                            HapticFeedback.selectionClick(); setState(() { _error = null; _notice = null; _mode = _AuthMode.forgot; });
                          }),
                      ]),
                      const DxKeyboardSpacer(),
                    ]),
                  ]),
                ),
              ),
            ),
          ),
          DxToastView(colors: c),
        ]),
      ),
    );
  }

  Widget _modePill(DxColors c, String label, VoidCallback onTap) => DxPress(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          decoration: BoxDecoration(color: c.frostMid, borderRadius: BorderRadius.circular(DxRadius.pill), border: Border.all(color: c.rimStrong)),
          child: Text(label, style: DxType.sub(c.ink, semi: true)),
        ),
      );

  Widget _frostField(DxColors c, TextEditingController ctrl, String hint, {
    bool obscure = false, TextInputType? keyboard, TextInputAction? action, ValueChanged<String>? onSubmitted, Widget? trailing,
  }) => Container(
        height: 50, padding: const EdgeInsets.fromLTRB(16, 0, 10, 0),
        decoration: BoxDecoration(color: c.frostMid, borderRadius: BorderRadius.circular(DxRadius.md), border: Border.all(color: c.rim)),
        child: Row(children: [
          Expanded(child: TextField(
            controller: ctrl, obscureText: obscure, keyboardType: keyboard, textInputAction: action, onSubmitted: onSubmitted,
            style: DxType.body(c.ink),
            decoration: InputDecoration(hintText: hint, hintStyle: DxType.body(c.inkMuted), border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero),
          )),
          if (trailing != null) ...[const SizedBox(width: 8), trailing],
        ]),
      );
}

class _NoonPingMarkPainter extends CustomPainter {
  const _NoonPingMarkPainter();
  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 1024.0;
    canvas.drawRRect(RRect.fromRectAndRadius(Offset.zero & size, Radius.circular(size.width * 0.225)), Paint()..color = const Color(0xFFF3EFE7));
    canvas.save(); canvas.scale(s, s);
    final nPath = Path()
      ..moveTo(230, 244)..quadraticBezierTo(230, 216, 258, 216)..lineTo(340, 216)..quadraticBezierTo(364, 216, 378.4, 235.2)
      ..lineTo(648, 594)..lineTo(648, 432)..quadraticBezierTo(648, 404, 676, 404)..lineTo(766, 404)..quadraticBezierTo(794, 404, 794, 432)
      ..lineTo(794, 780)..quadraticBezierTo(794, 808, 766, 808)..lineTo(678, 808)..quadraticBezierTo(654, 808, 639.6, 788.8)
      ..lineTo(374, 434)..lineTo(374, 780)..quadraticBezierTo(374, 808, 346, 808)..lineTo(258, 808)..quadraticBezierTo(230, 808, 230, 780)..close();
    canvas.drawPath(nPath, Paint()..color = const Color(0xFF101012));
    canvas.drawCircle(const Offset(721, 290), 74, Paint()..color = const Color(0xFFFF4D15));
    canvas.restore();
  }
  @override bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
