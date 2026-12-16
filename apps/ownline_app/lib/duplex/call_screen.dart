import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'copilot_ui.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';
import 'voice_engine.dart';

/// Convenience entry point to place an in-app WebRTC SIP call from any screen.
Future<bool> startDxVoiceCall(BuildContext context, DxStore store, DxLine line, String target) async {
  HapticFeedback.mediumImpact();
  final err = await DxVoiceEngine.instance.dial(store, line, target);
  if (err != null && err.isNotEmpty) {
    DxToast.show(err, hold: const Duration(seconds: 3));
    return false;
  }
  return true;
}

/// Opens the Manus-style full-screen in-app dialpad for a NoonPing rented line.
Future<void> showDxDialpad(BuildContext context, DxStore store, DxLine line, {String initialNumber = ''}) =>
    Navigator.of(context).push<void>(
      DxSlideRoute<void>(builder: (_) => DxDialpadPage(store: store, line: line, initialNumber: initialNumber)),
    );

/// Opens the Manus-style full-screen in-app dialpad for a scanned external SIP account.
Future<void> showDxExternalDialpad(BuildContext context, DxStore store, DxExternalSipAccount account, {String initialNumber = ''}) =>
    Navigator.of(context).push<void>(
      DxSlideRoute<void>(builder: (_) => DxDialpadPage(store: store, externalAccount: account, initialNumber: initialNumber)),
    );

// ============================================================================
// Manus-Style Full-Screen Dialpad Page
// ============================================================================

class DxDialpadPage extends StatefulWidget {
  const DxDialpadPage({super.key, required this.store, this.line, this.externalAccount, this.initialNumber = ''})
      : assert(line != null || externalAccount != null);
  final DxStore store;
  final DxLine? line;
  final DxExternalSipAccount? externalAccount;
  final String initialNumber;

  @override
  State<DxDialpadPage> createState() => _DxDialpadPageState();
}

class _DxDialpadPageState extends State<DxDialpadPage> {
  String _digits = '';
  bool _dialing = false;

  static const _keys = [
    [('1', ''), ('2', 'ABC'), ('3', 'DEF')],
    [('4', 'GHI'), ('5', 'JKL'), ('6', 'MNO')],
    [('7', 'PQRS'), ('8', 'TUV'), ('9', 'WXYZ')],
    [('*', ''), ('0', '+'), ('#', '')],
  ];

  String get _accountKey => widget.line?.id ?? widget.externalAccount!.accountKey;

  @override
  void initState() {
    super.initState();
    _digits = widget.initialNumber.replaceAll(RegExp(r'[^0-9+*#]'), '');
    if (widget.line != null) {
      unawaited(DxVoiceEngine.instance.connect(widget.store, widget.line!, silent: true));
    } else if (widget.externalAccount != null) {
      unawaited(DxVoiceEngine.instance.refreshAccounts());
    }
  }

  void _tapKey(String key) {
    if (_digits.length >= 20) return;
    HapticFeedback.selectionClick();
    DxVoiceEngine.instance.dialKeyFeedback(key);
    setState(() => _digits += key);
  }

  void _longPressZero() {
    if (_digits.length >= 20) return;
    HapticFeedback.mediumImpact();
    setState(() => _digits += '+');
  }

  void _backspace() {
    if (_digits.isEmpty) return;
    HapticFeedback.selectionClick();
    setState(() => _digits = _digits.substring(0, _digits.length - 1));
  }

  Future<void> _paste() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final raw = (data?.text ?? '').replaceAll(RegExp(r'[^0-9+*#]'), '');
    if (raw.isEmpty || !mounted) return;
    HapticFeedback.selectionClick();
    setState(() => _digits = raw.length > 20 ? raw.substring(0, 20) : raw);
  }

  Future<void> _call() async {
    if (_dialing || _digits.trim().isEmpty) return;
    setState(() => _dialing = true);
    try {
      widget.store.clearActiveCallBrief();
      if (widget.line != null) {
        await startDxVoiceCall(context, widget.store, widget.line!, _digits);
      } else if (widget.externalAccount != null) {
        final live = DxVoiceEngine.instance.externalAccounts
                .where((a) => a.accountKey == widget.externalAccount!.accountKey)
                .firstOrNull ??
            widget.externalAccount!;
        HapticFeedback.mediumImpact();
        final err = await DxVoiceEngine.instance.dialExternal(widget.store, live, _digits);
        if (err != null && err.isNotEmpty) DxToast.show(err, hold: const Duration(seconds: 3));
      }
    } finally {
      if (mounted) setState(() => _dialing = false);
    }
  }

  String _formatDisplay(String raw) {
    if (raw.isEmpty) return '';
    final us = dxNormalizeUsPhone(raw);
    if (us != null) return dxFormatUsPhone(us);
    return raw;
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store;
    final c = DxColors.of(s.skyPalette.isLightUi);
    final zh = s.zh;
    final bot = MediaQuery.viewPaddingOf(context).bottom;
    final recent = widget.line?.threads.where((t) => t.canReply && !t.stopped).take(4).toList() ?? const <DxThread>[];
    final extAcc = widget.externalAccount;

    return ListenableBuilder(
      listenable: DxVoiceEngine.instance,
      builder: (context, _) {
        final eng = DxVoiceEngine.instance;
        final isOnline = eng.regPhase(_accountKey) == DxSipRegPhase.registered;
        final isConn = eng.regPhase(_accountKey) == DxSipRegPhase.connecting;
        final statusCol = isOnline ? c.green : (isConn ? c.amber : c.inkMuted);
        final statusText = isOnline
            ? (zh ? '已在线' : 'Ready')
            : (isConn ? (zh ? '连接中…' : 'Connecting…') : (zh ? '点击上线' : 'Offline'));

        return DxManusPage(
          c: c,
          title: zh ? '拨号' : 'Dialpad',
          resizeToAvoidBottomInset: false,
          trailing: DxPress(
            scale: 0.94,
            onTap: () {
              HapticFeedback.selectionClick();
              if (widget.line != null) {
                unawaited(eng.connect(s, widget.line!));
              } else if (extAcc != null) {
                unawaited(eng.setExternalEnabled(extAcc.accountKey, true));
              }
            },
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: dxBox(c.field, r: DxRadius.pill),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: statusCol, shape: BoxShape.circle)),
                const SizedBox(width: 6),
                Text(statusText, style: DxType.meta(c.inkSoft, semi: true)),
              ]),
            ),
          ),
          body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 0),
              child: Center(
                child: Text(
                  widget.line != null
                      ? (zh ? '主叫号码 ${widget.line!.full}' : 'Calling from ${widget.line!.full}')
                      : (zh ? '外部 SIP · ${extAcc!.displayTitle} (${extAcc.transport.toUpperCase()})' : 'External SIP · ${extAcc!.displayTitle}'),
                  style: DxType.meta(c.inkMuted, mono: true),
                ),
              ),
            ),
            if (eng.regPhase(_accountKey) == DxSipRegPhase.failed && eng.regError(_accountKey, zh: zh) != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 10, 20, 0),
                child: dxErrorBanner(c, eng.regError(_accountKey, zh: zh)!),
              ),
            if (recent.isNotEmpty)
              SizedBox(
                height: 44,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  physics: const BouncingScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(20, 10, 20, 0),
                  itemCount: recent.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) {
                    final th = recent[i];
                    return DxPress(
                      scale: 0.96,
                      onTap: () {
                        HapticFeedback.selectionClick();
                        setState(() => _digits = th.peer);
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        alignment: Alignment.center,
                        decoration: dxBox(c.card, r: DxRadius.pill),
                        child: Text(th.name(zh), style: DxType.meta(c.inkSoft, semi: true)),
                      ),
                    );
                  },
                ),
              ),
            const Spacer(),
            // Number Display
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 24),
              child: DxPress(
                onTap: _digits.isEmpty ? _paste : null,
                child: SizedBox(
                  height: 54,
                  child: Center(
                    child: _digits.isEmpty
                        ? Text(
                            widget.line != null
                                ? (zh ? '输入美国号码（轻点粘贴）' : 'Enter US number (tap to paste)')
                                : (zh ? '输入号码或分机（轻点粘贴）' : 'Enter number or extension (tap to paste)'),
                            style: DxType.body(c.inkFaint),
                          )
                        : FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(_formatDisplay(_digits), style: DxType.hero(c.ink).copyWith(fontSize: 32)),
                          ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 18),
            // 3x4 Manus Keypad
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 30),
              child: Column(children: [
                for (int r = 0; r < _keys.length; r++) ...[
                  if (r > 0) const SizedBox(height: 14),
                  Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                    for (final item in _keys[r])
                      DxPress(
                        scale: 0.91,
                        onTap: () => _tapKey(item.$1),
                        onLongPress: item.$1 == '0' ? _longPressZero : null,
                        child: Container(
                          width: 74, height: 74,
                          alignment: Alignment.center,
                          decoration: dxBox(c.card, circle: true),
                          child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                            Text(item.$1, style: DxType.hero(c.ink).copyWith(fontSize: 26, height: 1.05)),
                            if (item.$2.isNotEmpty)
                              Text(item.$2, style: DxType.meta(c.inkFaint).copyWith(fontSize: 10, letterSpacing: 1.1)),
                          ]),
                        ),
                      ),
                  ]),
                ],
              ]),
            ),
            const SizedBox(height: 22),
            // Call + Backspace Row
            Padding(
              padding: EdgeInsets.fromLTRB(30, 0, 30, bot + 20),
              child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                const SizedBox(width: 74, height: 64),
                DxPress(
                  scale: 0.93,
                  onTap: (_dialing || _digits.isEmpty) ? null : _call,
                  child: Opacity(
                    opacity: _digits.isEmpty ? 0.35 : 1.0,
                    child: Container(
                      width: 74, height: 74,
                      alignment: Alignment.center,
                      decoration: dxBox(c.green, circle: true),
                      child: _dialing
                          ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                          : const Icon(Icons.call_rounded, size: 30, color: Colors.white),
                    ),
                  ),
                ),
                SizedBox(
                  width: 74, height: 64,
                  child: _digits.isEmpty
                      ? const SizedBox.shrink()
                      : DxPress(
                          scale: 0.90,
                          onTap: _backspace,
                          onLongPress: () { HapticFeedback.mediumImpact(); setState(() => _digits = ''); },
                          child: Center(child: Icon(Icons.backspace_outlined, size: 24, color: c.inkMuted)),
                        ),
                ),
              ]),
            ),
          ]),
        );
      },
    );
  }
}

// ============================================================================
// Global In-App Active / Incoming Call Overlay (Mounted Above Navigator)
// ============================================================================

class DxCallOverlay extends StatefulWidget {
  const DxCallOverlay({super.key, required this.store});
  final DxStore store;
  @override
  State<DxCallOverlay> createState() => _DxCallOverlayState();
}

class _DxCallOverlayState extends State<DxCallOverlay> {
  bool _minimized = false;
  bool _keypadOpen = false;
  bool _audioRoutesOpen = false;
  bool _cheatSheetOpen = true;
  final Set<int> _checkedBriefLines = <int>{};
  String _dtmfHistory = '';
  DxCallPhase _lastPhase = DxCallPhase.none;

  String _resolvePeerName(String rawPeer) {
    final norm = dxNormalizeUsPhone(rawPeer) ?? rawPeer;
    final leaseId = DxVoiceEngine.instance.callLeaseId;
    final line = leaseId == null ? null : widget.store.lineForLease(leaseId);
    if (line != null) {
      for (final th in line.threads) {
        if (th.peer == norm || th.peer == rawPeer) {
          final n = th.name(widget.store.zh);
          if (n.isNotEmpty && n != th.displayPeer) return n;
        }
      }
    }
    return '';
  }

  String _formatPeer(String raw) {
    if (raw.isEmpty) return widget.store.zh ? '未知号码' : 'Unknown';
    final norm = dxNormalizeUsPhone(raw);
    return norm != null ? dxFormatUsPhone(norm) : raw;
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([DxVoiceEngine.instance, widget.store.shellVersion]),
      builder: (context, _) {
        final eng = DxVoiceEngine.instance;
        final phase = eng.callPhase;
        final briefLease = widget.store.activeCallBriefLeaseId;
        final briefPeer = widget.store.activeCallBriefPeer ?? '';
        final briefNorm = briefPeer.isNotEmpty ? dxNormalizeUsPhone(briefPeer) : null;
        final engNorm = eng.peerNumber.isNotEmpty ? dxNormalizeUsPhone(eng.peerNumber) : null;
        final peerMatched = (briefNorm != null && engNorm != null && briefNorm == engNorm) ||
            (briefPeer.isNotEmpty && eng.peerNumber.isNotEmpty && briefPeer == eng.peerNumber);

        if (phase != _lastPhase) {
          final prevPhase = _lastPhase;
          if (phase == DxCallPhase.incoming || phase == DxCallPhase.dialing) {
            _minimized = false;
            _keypadOpen = false;
            _audioRoutesOpen = false;
            _cheatSheetOpen = true;
            _checkedBriefLines.clear();
            _dtmfHistory = '';
          } else if (phase == DxCallPhase.ended &&
              (prevPhase == DxCallPhase.active || prevPhase == DxCallPhase.dialing || prevPhase == DxCallPhase.ringing)) {
            if (briefLease != null && briefLease == eng.callLeaseId && peerMatched) {
              WidgetsBinding.instance.addPostFrameCallback((_) {
                widget.store.armPostCallFollowUp(leaseId: briefLease, peer: briefPeer);
              });
            }
          } else if (phase == DxCallPhase.none) {
            _minimized = false;
            _keypadOpen = false;
            _audioRoutesOpen = false;
            _cheatSheetOpen = false;
            _checkedBriefLines.clear();
            _dtmfHistory = '';
            WidgetsBinding.instance.addPostFrameCallback((_) {
              widget.store.clearActiveCallBrief();
            });
          }
          _lastPhase = phase;
        }

        if (phase == DxCallPhase.none || widget.store.user == null) return const SizedBox.shrink();

        final activeBrief = (widget.store.activeCallBrief != null &&
                briefLease != null &&
                briefLease == eng.callLeaseId &&
                peerMatched)
            ? widget.store.activeCallBrief
            : null;

        final zh = widget.store.zh;
        final peerFmt = _formatPeer(eng.peerNumber);
        final contactName = _resolvePeerName(eng.peerNumber);
        final statusLine = switch (phase) {
          DxCallPhase.incoming => zh ? '语音来电…' : 'Incoming call…',
          DxCallPhase.dialing => zh ? '正在呼叫…' : 'Calling…',
          DxCallPhase.ringing => zh ? '对方振铃中…' : 'Ringing…',
          DxCallPhase.active => eng.formattedDuration,
          DxCallPhase.ended => eng.endReasonText(zh: zh) ?? (zh ? '通话已结束' : 'Call ended'),
          DxCallPhase.none => '',
        };

        // Minimized top floating pill so user can read SMS/OTP during an active call
        if (_minimized && phase != DxCallPhase.incoming && phase != DxCallPhase.ended) {
          final top = MediaQuery.paddingOf(context).top;
          return Positioned(
            top: top + 8, left: 16, right: 16,
            child: Material(
              type: MaterialType.transparency,
              child: DxPress(
                scale: 0.98,
                onTap: () { HapticFeedback.selectionClick(); setState(() => _minimized = false); },
                child: Container(
                  height: 44, padding: const EdgeInsets.symmetric(horizontal: 14),
                  decoration: dxBox(const Color(0xFF16A34A), r: DxRadius.pill, shadow: const [BoxShadow(color: Color(0x40000000), blurRadius: 14, offset: Offset(0, 4))]),
                  child: Row(children: [
                    const Icon(Icons.call_rounded, size: 17, color: Colors.white),
                    const SizedBox(width: 8),
                    Expanded(child: Text(contactName.isNotEmpty ? contactName : peerFmt, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.sub(Colors.white, semi: true))),
                    const SizedBox(width: 8),
                    Text(statusLine, style: DxType.meta(Colors.white, semi: true, mono: true)),
                    const SizedBox(width: 6),
                    Text(zh ? '返回' : 'Open', style: DxType.meta(Colors.white.withValues(alpha: 0.85))),
                  ]),
                ),
              ),
            ),
          );
        }

        // Full-Screen Obsidian Manus Call UI
        const bg = Color(0xFF0E0E0E);
        const cardBg = Color(0xFF1E1E1E);
        const ink = Color(0xFFF5F5F5);
        const muted = Color(0x99F5F5F5);
        const green = Color(0xFF22C55E);
        const red = Color(0xFFEF4444);
        final top = MediaQuery.paddingOf(context).top;
        final bot = MediaQuery.viewPaddingOf(context).bottom;

        return Positioned.fill(
          child: AnnotatedRegion<SystemUiOverlayStyle>(
            value: SystemUiOverlayStyle.light,
            child: Material(
              color: bg,
              child: Padding(
                padding: EdgeInsets.fromLTRB(24, top + 12, 24, bot + 28),
                child: Column(children: [
                  Row(children: [
                    if (phase != DxCallPhase.incoming && phase != DxCallPhase.ended)
                      DxPress(
                        scale: 0.90,
                        onTap: () { HapticFeedback.selectionClick(); setState(() => _minimized = true); },
                        child: Container(
                          width: 40, height: 40, alignment: Alignment.center,
                          decoration: dxBox(cardBg, circle: true),
                          child: const Icon(Icons.keyboard_arrow_down_rounded, size: 24, color: ink),
                        ),
                      )
                    else
                      const SizedBox(width: 40, height: 40),
                    const Spacer(),
                    if (activeBrief != null && phase != DxCallPhase.ended) ...[
                      DxPress(
                        scale: 0.94,
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() {
                            _cheatSheetOpen = !_cheatSheetOpen;
                            if (_cheatSheetOpen) _keypadOpen = false;
                          });
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                          decoration: BoxDecoration(
                            color: _cheatSheetOpen ? const Color(0xFF2563EB) : cardBg,
                            borderRadius: BorderRadius.circular(DxRadius.pill),
                          ),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            const DxBirdAvatar(size: 16),
                            const SizedBox(width: 5),
                            Text(zh ? '小抄' : 'Brief', style: DxType.meta(Colors.white, semi: true)),
                          ]),
                        ),
                      ),
                      const SizedBox(width: 8),
                    ],
                    if (eng.ownNumber != null && eng.ownNumber!.isNotEmpty)
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
                        decoration: dxBox(cardBg, r: DxRadius.pill),
                        child: Text(eng.ownNumber!, style: DxType.meta(muted, mono: true)),
                      ),
                  ]),
                  const SizedBox(height: 36),
                  Text(
                    contactName.isNotEmpty ? contactName : peerFmt,
                    textAlign: TextAlign.center,
                    style: DxType.hero(ink).copyWith(fontSize: 28),
                  ),
                  if (contactName.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(peerFmt, style: DxType.sub(muted).copyWith(fontFamily: 'JetBrainsMono')),
                  ],
                  const SizedBox(height: 10),
                  Text(
                    statusLine,
                    style: DxType.body(phase == DxCallPhase.active ? green : muted, semi: phase == DxCallPhase.active)
                        .copyWith(fontFamily: phase == DxCallPhase.active ? 'JetBrainsMono' : null),
                  ),
                  const Spacer(),
                  if (_keypadOpen && phase == DxCallPhase.active) ...[
                    if (_dtmfHistory.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 12),
                        child: Text(_dtmfHistory, style: DxType.title(ink, mono: true)),
                      ),
                    _buildInCallKeypad(eng, cardBg, ink),
                    const SizedBox(height: 22),
                  ] else if (_cheatSheetOpen && activeBrief != null && phase != DxCallPhase.ended) ...[
                    Expanded(
                      flex: 4,
                      child: Container(
                        width: double.infinity,
                        margin: const EdgeInsets.symmetric(vertical: 14),
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: cardBg,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(color: const Color(0x3360A5FA)),
                        ),
                        child: SingleChildScrollView(
                          physics: const BouncingScrollPhysics(),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Row(children: [
                              const DxBirdAvatar(size: 18),
                              const SizedBox(width: 7),
                              Expanded(
                                child: Text(
                                  activeBrief.scenarioZh,
                                  style: DxType.meta(const Color(0xFF60A5FA), semi: true),
                                ),
                              ),
                            ]),
                            const SizedBox(height: 8),
                            Text(activeBrief.openingEn, style: DxType.body(ink, semi: true)),
                            const SizedBox(height: 2),
                            Text(activeBrief.openingZh, style: DxType.meta(muted)),
                            const SizedBox(height: 10),
                            Container(height: 1, color: const Color(0x1FFFFFFF)),
                            const SizedBox(height: 8),
                            for (int i = 0; i < activeBrief.keyLines.length; i++)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: GestureDetector(
                                  behavior: HitTestBehavior.opaque,
                                  onTap: () {
                                    HapticFeedback.selectionClick();
                                    setState(() {
                                      if (!_checkedBriefLines.remove(i)) _checkedBriefLines.add(i);
                                    });
                                  },
                                  child: Opacity(
                                    opacity: _checkedBriefLines.contains(i) ? 0.48 : 1.0,
                                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                      Padding(
                                        padding: const EdgeInsets.only(top: 2),
                                        child: Icon(
                                          _checkedBriefLines.contains(i) ? Icons.check_circle_rounded : Icons.circle_outlined,
                                          size: 15,
                                          color: _checkedBriefLines.contains(i) ? green : const Color(0xFF60A5FA),
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                          Text(activeBrief.keyLines[i].sayEn, style: DxType.sub(ink, semi: true)),
                                          Text('${activeBrief.keyLines[i].labelZh} · ${activeBrief.keyLines[i].meaningZh}', style: DxType.meta(muted)),
                                        ]),
                                      ),
                                    ]),
                                  ),
                                ),
                              ),
                          ]),
                        ),
                      ),
                    ),
                  ] else ...[
                    Container(
                      width: 96, height: 96,
                      alignment: Alignment.center,
                      decoration: dxBox(cardBg, circle: true),
                      child: Icon(
                        phase == DxCallPhase.incoming ? Icons.ring_volume_rounded : Icons.person_rounded,
                        size: 42,
                        color: phase == DxCallPhase.incoming ? green : muted,
                      ),
                    ),
                    const Spacer(),
                  ],
                  if (phase == DxCallPhase.incoming)
                    Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                      _callActionBtn(
                        bg: red, fg: Colors.white, icon: Icons.call_end_rounded,
                        label: zh ? '拒接' : 'Decline', size: 68,
                        onTap: () { HapticFeedback.mediumImpact(); eng.hangup(); },
                      ),
                      _callActionBtn(
                        bg: green, fg: Colors.white, icon: Icons.call_rounded,
                        label: eng.answering ? (zh ? '接听中' : 'Answering') : (zh ? '接听' : 'Accept'), size: 68,
                        onTap: () async {
                          HapticFeedback.mediumImpact();
                          final err = await eng.answer(zh: zh);
                          if (err != null) DxToast.show(err);
                        },
                      ),
                    ])
                  else if (phase != DxCallPhase.ended) ...[
                    Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                      _callActionBtn(
                        bg: eng.muted ? ink : cardBg, fg: eng.muted ? bg : ink,
                        icon: eng.muted ? Icons.mic_off_rounded : Icons.mic_none_rounded,
                        label: zh ? '静音' : 'Mute', size: 60,
                        onTap: eng.toggleMute,
                      ),
                      _callActionBtn(
                        bg: _keypadOpen ? ink : cardBg, fg: _keypadOpen ? bg : ink,
                        icon: Icons.dialpad_rounded,
                        label: zh ? '按键' : 'Keypad', size: 60,
                        onTap: () { HapticFeedback.selectionClick(); setState(() => _keypadOpen = !_keypadOpen); },
                      ),
                      _callActionBtn(
                        bg: eng.speakerOn ? ink : cardBg, fg: eng.speakerOn ? bg : ink,
                        icon: eng.speakerOn ? Icons.volume_up_rounded : Icons.volume_down_rounded,
                        label: zh ? '音频' : 'Audio', size: 60,
                        onTap: () => setState(() => _audioRoutesOpen = !_audioRoutesOpen),
                      ),
                    ]),
                    if (_audioRoutesOpen && phase == DxCallPhase.active) _audioOptions(eng, zh, ink),
                    if (phase == DxCallPhase.active)
                      TextButton.icon(
                        onPressed: eng.toggleHold,
                        icon: Icon(eng.held ? Icons.play_arrow_rounded : Icons.pause_rounded, color: muted),
                        label: Text(eng.held ? (zh ? '继续通话' : 'Resume') : (zh ? '保持通话' : 'Hold'),
                          style: DxType.meta(muted)),
                      ),
                    const SizedBox(height: 28),
                    _callActionBtn(
                      bg: red, fg: Colors.white, icon: Icons.call_end_rounded,
                      label: zh ? '挂断' : 'End', size: 68,
                      onTap: () { HapticFeedback.heavyImpact(); eng.hangup(); },
                    ),
                  ],
                ]),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _audioOptions(DxVoiceEngine eng, bool zh, Color ink) => FutureBuilder(
    future: eng.audioRoutes(),
    builder: (_, snapshot) {
      final routes = [...?snapshot.data];
      if (!routes.any((route) => route['route'] == 'bluetooth')) {
        routes.add({'route': 'bluetooth'});
      }
      return Wrap(alignment: WrapAlignment.center, spacing: 8, children: [
        for (final option in routes)
          if (option['route'] case final String route)
            TextButton(
              onPressed: () {
                setState(() => _audioRoutesOpen = false);
                unawaited(eng.setAudioRoute(route, (option['device_id'] as num?)?.toInt()));
              },
              child: Text(switch (route) {
                'earpiece' => zh ? '听筒' : 'Earpiece',
                'speaker' => zh ? '免提' : 'Speaker',
                'bluetooth' => option['label'] as String? ?? (zh ? '蓝牙' : 'Bluetooth'),
                _ => zh ? '有线耳机' : 'Wired headset',
              }, style: DxType.meta(ink, semi: route == eng.audioRoute)),
            ),
      ]);
    },
  );

  Widget _buildInCallKeypad(DxVoiceEngine eng, Color cardBg, Color ink) {
    const rows = [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['*', '0', '#'],
    ];
    return Column(children: [
      for (int r = 0; r < rows.length; r++) ...[
        if (r > 0) const SizedBox(height: 10),
        Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
          for (final d in rows[r])
            DxPress(
              scale: 0.90,
              onTap: () {
                eng.sendDtmf(d);
                setState(() => _dtmfHistory = (_dtmfHistory + d).length > 20 ? (_dtmfHistory + d).substring((_dtmfHistory + d).length - 20) : _dtmfHistory + d);
              },
              child: Container(
                width: 64, height: 52, alignment: Alignment.center,
                decoration: dxBox(cardBg, r: 14),
                child: Text(d, style: DxType.title(ink, mono: true).copyWith(fontSize: 22)),
              ),
            ),
        ]),
      ],
    ]);
  }

  Widget _callActionBtn({
    required Color bg, required Color fg, required IconData icon, required String label,
    required double size, required VoidCallback onTap,
  }) => Column(mainAxisSize: MainAxisSize.min, children: [
    DxPress(
      scale: 0.92, onTap: onTap,
      child: Container(width: size, height: size, alignment: Alignment.center, decoration: dxBox(bg, circle: true), child: Icon(icon, size: size * 0.44, color: fg)),
    ),
    const SizedBox(height: 8),
    Text(label, style: DxType.meta(const Color(0xB3F5F5F5))),
  ]);
}
