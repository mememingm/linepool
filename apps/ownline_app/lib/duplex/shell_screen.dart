import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'assistant_screen.dart';
import 'auth_screen.dart';
import 'copilot_ui.dart';
import 'home_page.dart';
import 'i18n.dart';
import 'line_workspace_screen.dart';
import 'lines_screen.dart';
import 'motion.dart';
import 'sky.dart';
import 'sky_scrubber.dart';
import 'store.dart';
import 'tokens.dart';
import 'updater.dart';
import 'voice_engine.dart';

/// Root 3-Tab Floating Glass Pill Dock Shell sharing one global living sky.
class DxShellScreen extends StatefulWidget {
  const DxShellScreen({super.key, required this.store});
  final DxStore store;
  @override
  State<DxShellScreen> createState() => _DxShellScreenState();
}

class _DxShellScreenState extends State<DxShellScreen> {
  bool _skyDialOpen = false;
  Timer? _voiceRetry;
  final _seenOtpIds = <String>{};
  String? _syncedUserId;
  late final Widget _inboxTab, _assistantTab, _linesTab, _accountTab;

  @override
  void initState() {
    super.initState();
    _inboxTab = DxLineWorkspaceScreen(store: widget.store, onOpenSkyDial: _openSkyDial);
    _assistantTab = DxAssistantScreen(store: widget.store, onOpenSkyDial: _openSkyDial);
    _linesTab = DxLinesScreen(store: widget.store, onOpenSkyDial: _openSkyDial);
    _accountTab = DxHomePage(store: widget.store, onOpenSkyDial: _openSkyDial);
    _syncedUserId = widget.store.user?.id;
    for (final ln in widget.store.lines) {
      if (ln.otp != null) _seenOtpIds.add(ln.otp!.id);
    }
    widget.store.inboxVersion.addListener(_onStoreChanged);
    widget.store.linesVersion.addListener(_syncVoiceRegistration);
    widget.store.shellVersion.addListener(_onShellChanged);
    _voiceRetry = Timer.periodic(const Duration(minutes: 1), (_) => _syncVoiceRegistration());
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(DxUpdater.checkOnLaunch());
      unawaited(DxVoiceEngine.instance.refreshAccounts());
      unawaited(DxVoiceEngine.instance.autoRegisterIfActive(widget.store));
    });
  }

  void _onShellChanged() {
    final uid = widget.store.user?.id;
    if (uid != _syncedUserId) {
      _syncedUserId = uid;
      _syncVoiceRegistration();
    }
  }

  void _syncVoiceRegistration() {
    unawaited(DxVoiceEngine.instance.autoRegisterIfActive(widget.store));
  }

  void _onStoreChanged() {
    final store = widget.store;
    for (int i = 0; i < store.lines.length; i++) {
      final ln = store.lines[i];
      final otp = ln.otp;
      if (otp != null && _seenOtpIds.add(otp.id) && !otp.copied && mounted && (ModalRoute.of(context)?.isCurrent ?? true)) {
        DxToast.show(
          '${otp.sender} · ${otp.code}（·${ln.tail}）',
          hold: const Duration(seconds: 5),
          actionLabel: store.l.copy,
          onAction: () {
            HapticFeedback.heavyImpact();
            Clipboard.setData(ClipboardData(text: otp.code.replaceAll(' ', '')));
            store.switchLine(i);
            store.markOtpCopied();
            DxToast.show('${store.l.copied} ${otp.code}');
          },
        );
      }
    }
  }

  @override
  void dispose() {
    widget.store.inboxVersion.removeListener(_onStoreChanged);
    widget.store.linesVersion.removeListener(_syncVoiceRegistration);
    widget.store.shellVersion.removeListener(_onShellChanged);
    _voiceRetry?.cancel();
    widget.store.setSkyDialOpen(false);
    super.dispose();
  }

  void _openSkyDial() {
    HapticFeedback.mediumImpact();
    widget.store.setSkyDialOpen(true);
    setState(() => _skyDialOpen = true);
  }

  void _closeSkyDial() {
    final s = widget.store;
    s.persistSkyPrefs();
    s.setSkyDialOpen(false);
    setState(() => _skyDialOpen = false);
    DxToast.show(
      s.isFollowingLiveTime
          ? (s.zh ? '已恢复实时天色' : 'Restored live sky')
          : (s.zh ? '天色已定格 · ${s.skyMood} ${s.formattedSkyClock}' : 'Sky set · ${s.skyMood} ${s.formattedSkyClock}'),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store.shellVersion,
      builder: (context, _) {
        final s = widget.store;
        final c = DxColors.of(s.skyPalette.isLightUi);
        if (s.booting) {
          return const AnnotatedRegion<SystemUiOverlayStyle>(
            value: SystemUiOverlayStyle.light,
            child: Scaffold(backgroundColor: Colors.transparent, body: SizedBox.expand()),
          );
        }
        if (s.needsAuth) return DxAuthScreen(store: s);

        final activeTab = s.navTab.clamp(0, 3);
        final bot = MediaQuery.viewPaddingOf(context).bottom;
        final hasInboxBadge = s.lines.any((ln) => ln.threads.any((t) => t.unread) || (ln.otp != null && !ln.otp!.copied));
        final hasAssistantBadge = s.activeLineOrNull?.threads.any((t) => t.canReply && !t.stopped && t.unread) ?? false;
        final hasExpiring = s.lines.any((ln) => ln.isExpiring);

        final shellBody = Stack(children: [
          AnimatedOpacity(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOut,
            opacity: _skyDialOpen ? 0.0 : 1.0,
            child: AnimatedScale(
              duration: const Duration(milliseconds: 260),
              curve: DxM.smooth,
              scale: _skyDialOpen ? 0.94 : 1.0,
              child: IgnorePointer(
                ignoring: _skyDialOpen,
                child: Stack(children: [
                  _DxTabStage(
                    activeTab: activeTab,
                    tabs: [_inboxTab, _assistantTab, _linesTab, _accountTab],
                  ),
                  Positioned(
                    left: 0, right: 0, bottom: bot + DxSpace.dockBottomMargin,
                    child: Center(
                      child: _FloatingPillDock(
                        activeTab: activeTab, colors: c, l: s.l,
                        hasInboxBadge: hasInboxBadge, hasAssistantBadge: hasAssistantBadge, hasExpiringLine: hasExpiring,
                        onSelectTab: (idx) {
                          if (idx == activeTab) return;
                          HapticFeedback.selectionClick();
                          s.setNavTab(idx);
                        },
                      ),
                    ),
                  ),
                ]),
              ),
            ),
          ),
          DxSkyDialOverlay(
            active: _skyDialOpen,
            hourListenable: s.skyHourNotifier,
            isLiveTime: s.isFollowingLiveTime,
            zh: s.zh,
            colors: c,
            onHourChanged: (h) => s.setOverrideHour(h, persist: false),
            onRestoreLive: () => s.setOverrideHour(null, persist: true),
            onClose: _closeSkyDial,
          ),
          DxToastView(colors: c),
        ]);

        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: SystemUiOverlayStyle.light,
          child: PopScope(
            canPop: !_skyDialOpen && activeTab == 0,
            onPopInvokedWithResult: (didPop, _) {
              if (didPop) return;
              if (_skyDialOpen) {
                _closeSkyDial();
              } else if (activeTab != 0) {
                HapticFeedback.selectionClick();
                s.setNavTab(0);
              }
            },
            child: Scaffold(
              resizeToAvoidBottomInset: false,
              backgroundColor: Colors.transparent,
              body: RepaintBoundary(child: shellBody),
            ),
          ),
        );
      },
    );
  }

}

/// 120Hz GPU-composited directional cross-slide + fade stage for the 4 root tabs (0 idle overhead).
class _DxTabStage extends StatefulWidget {
  const _DxTabStage({required this.activeTab, required this.tabs});
  final int activeTab;
  final List<Widget> tabs;
  @override State<_DxTabStage> createState() => _DxTabStageState();
}

class _DxTabStageState extends State<_DxTabStage> with SingleTickerProviderStateMixin {
  static const _kZeroOffset = AlwaysStoppedAnimation<Offset>(Offset.zero);
  static final _fadeInTween = Tween<double>(begin: 0.0, end: 1.0)
      .chain(CurveTween(curve: const Interval(0.0, 0.85, curve: DxM.decel)));
  static final _fadeOutTween = Tween<double>(begin: 1.0, end: 0.0)
      .chain(CurveTween(curve: const Interval(0.0, 0.72, curve: Curves.easeOut)));

  late final AnimationController _ctrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 190))
    ..addStatusListener(_onStatus);
  late final Animation<double> _fadeIn = _ctrl.drive(_fadeInTween);
  late final Animation<double> _fadeOut = _ctrl.drive(_fadeOutTween);
  late Animation<Offset> _slideIn = _kZeroOffset;
  late Animation<Offset> _slideOut = _kZeroOffset;

  late int _current = widget.activeTab;
  int? _previous;
  int _dir = 1;
  bool _holdingSky = false;

  void _setSkyHold(bool hold) {
    if (_holdingSky == hold) return;
    _holdingSky = hold;
    hold ? DxSkyEngine.instance.beginTransition() : DxSkyEngine.instance.endTransition();
  }

  void _onStatus(AnimationStatus s) {
    if (s == AnimationStatus.completed || s == AnimationStatus.dismissed) {
      _setSkyHold(false);
      if (_previous != null && mounted) setState(() => _previous = null);
    }
  }

  @override
  void didUpdateWidget(_DxTabStage old) {
    super.didUpdateWidget(old);
    if (widget.activeTab != _current) {
      _previous = _current;
      _dir = widget.activeTab > _current ? 1 : -1;
      _current = widget.activeTab;
      _slideIn = _ctrl.drive(Tween<Offset>(begin: Offset(_dir * 0.032, 0), end: Offset.zero).chain(CurveTween(curve: DxM.decel)));
      _slideOut = _ctrl.drive(Tween<Offset>(begin: Offset.zero, end: Offset(-_dir * 0.032, 0)).chain(CurveTween(curve: DxM.decel)));
      _setSkyHold(true);
      _ctrl.forward(from: 0.0);
    }
  }

  @override
  void dispose() {
    _setSkyHold(false);
    _ctrl.removeStatusListener(_onStatus);
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final prev = _previous;
    final animating = prev != null && _ctrl.isAnimating;
    return Stack(fit: StackFit.expand, children: [
      for (int i = 0; i < widget.tabs.length; i++) _buildSlot(i, animating, prev),
    ]);
  }

  /// Constant widget skeleton across all states (hidden / entering / active / exiting):
  /// 0 subtree unmount/remount, 100% scroll & state preservation, 0 Dart rebuilds per frame.
  Widget _buildSlot(int i, bool animating, int? prev) {
    final isCur = i == _current;
    final isPrev = animating && i == prev;
    final visible = isCur || isPrev;
    final Animation<double> opacity = !animating
        ? (isCur ? kAlwaysCompleteAnimation : kAlwaysDismissedAnimation)
        : (isCur ? _fadeIn : (isPrev ? _fadeOut : kAlwaysDismissedAnimation));
    final Animation<Offset> slide = !animating
        ? _kZeroOffset
        : (isCur ? _slideIn : (isPrev ? _slideOut : _kZeroOffset));

    return Offstage(
      offstage: !visible,
      child: IgnorePointer(
        ignoring: !isCur,
        child: TickerMode(
          enabled: isCur,
          child: FadeTransition(
            opacity: opacity,
            child: SlideTransition(
              position: slide,
              child: RepaintBoundary(child: widget.tabs[i]),
            ),
          ),
        ),
      ),
    );
  }
}

class _FloatingPillDock extends StatelessWidget {
  const _FloatingPillDock({
    required this.activeTab, required this.colors, required this.l,
    required this.hasInboxBadge, required this.hasAssistantBadge, required this.hasExpiringLine, required this.onSelectTab,
  });

  final int activeTab;
  final DxColors colors;
  final DxL l;
  final bool hasInboxBadge, hasAssistantBadge, hasExpiringLine;
  final ValueChanged<int> onSelectTab;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    final dockW = math.min(344.0, math.max(276.0, MediaQuery.sizeOf(context).width - 36.0));
    final items = [
      (Icons.chat_bubble_rounded, Icons.chat_bubble_outline_rounded, l.navInbox, hasInboxBadge ? c.accent : null, false),
      (Icons.auto_awesome_rounded, Icons.auto_awesome_outlined, l.navAssistant, hasAssistantBadge ? c.accent : null, true),
      (Icons.sim_card_rounded, Icons.sim_card_outlined, l.navLines, hasExpiringLine ? c.amber : null, false),
      (Icons.account_balance_wallet_rounded, Icons.account_balance_wallet_outlined, l.navAccount, null, false),
    ];

    return RepaintBoundary(
      child: Container(
        width: dockW, height: DxSpace.dockHeight, padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: c.glassStrong, borderRadius: BorderRadius.circular(DxRadius.pill),
          border: Border.all(color: c.rim, width: 0.7),
          boxShadow: const [BoxShadow(color: Color(0x30000000), blurRadius: 16, offset: Offset(0, 6))],
        ),
        child: Stack(children: [
          AnimatedAlign(
            alignment: Alignment(-1.0 + activeTab * (2.0 / 3.0), 0.0),
            duration: const Duration(milliseconds: 190), curve: DxM.decel,
            child: FractionallySizedBox(
              widthFactor: 1 / 4, heightFactor: 1.0,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: c.glassLight, borderRadius: BorderRadius.circular(DxRadius.pill),
                ),
              ),
            ),
          ),
          Row(children: [
            for (int i = 0; i < 4; i++) Expanded(
              child: DxPress(
                scale: 0.94, onTap: () => onSelectTab(i),
                child: SizedBox.expand(
                  child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                    Stack(clipBehavior: Clip.none, children: [
                      if (items[i].$5)
                        DxBirdAvatar(
                          size: 21,
                          borderColor: activeTab == i ? c.accent : c.rim,
                          borderWidth: activeTab == i ? 1.2 : 0.7,
                        )
                      else
                        Icon(activeTab == i ? items[i].$1 : items[i].$2, size: 19, color: activeTab == i ? c.ink : c.inkMuted),
                      if (items[i].$4 != null)
                        Positioned(
                          top: -1.5, right: -4.5,
                          child: Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: items[i].$4, shape: BoxShape.circle)),
                        ),
                    ]),
                    const SizedBox(height: 2),
                    Text(
                      items[i].$3, maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: DxType.meta(activeTab == i ? c.ink : c.inkMuted, semi: activeTab == i).copyWith(fontSize: 10.5, height: 1.15),
                    ),
                  ]),
                ),
              ),
            ),
          ]),
        ]),
      ),
    );
  }
}
