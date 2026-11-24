import 'campaigns.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/theme.dart';
import 'inbox_page.dart';
import 'numbers_page.dart';
import 'other_pages.dart';
import 'packs_page.dart';
import 'splash.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Four tabs kept alive in a stack; switching slides/fades between them.
/// The tab bar is always there, except while a pack is being opened (that flow ends with its own buttons).
class Shell extends StatefulWidget {
  const Shell({super.key, required this.state});
  final AppState state;
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  int _tab = 0;
  bool _immersive = false;

  @override
  void initState() {
    super.initState();
    // A new session: forget the last account's offers, then fetch this one's (the Me page's gift-code row follows).
    Campaigns.notifier.value = null;
    Campaigns.notifier.addListener(_offersChanged);
    Campaigns.load(widget.state, force: true);
  }

  void _offersChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    Campaigns.notifier.removeListener(_offersChanged);
    super.dispose();
  }
  static List<String> get _names => [L('收件箱', 'Inbox'), L('号码', 'Numbers'), L('开卡', 'Get'), L('我的', 'Me')];
  static const _icons = [Icons.inbox_rounded, Icons.credit_card_rounded, Icons.style_rounded, Icons.person_rounded];

  void _go(int i) {
    if (i == _tab) return;
    HapticFeedback.selectionClick();
    setState(() => _tab = i);
  }

  void _setImmersive(bool v) {
    if (v == _immersive) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && v != _immersive) setState(() => _immersive = v);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.state;
    final pages = [
      InboxPage(state: s, active: _tab == 0, onBuy: () => _go(2)),
      NumbersPage(
        state: s,
        onBuy: () => _go(2),
        onOpenInbox: (l) {
          _go(0);
          s.focusLease.value = l.id;
        },
      ),
      PacksPage(
        state: s,
        active: _tab == 2,
        onBack: () => _go(0),
        onImmersive: _setImmersive,
        onOpenLease: (id) {
          _go(0);
          s.focusLease.value = id;
        },
      ),
      MePage(state: s),
    ];
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.dark.copyWith(statusBarColor: Colors.transparent, systemNavigationBarColor: Colors.transparent),
      child: PopScope(
      // System back: from any tab go home first; never abandon a pack mid-opening.
      canPop: _tab == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop || _immersive) return;
        _go(0);
      },
      child: Stack(children: [
        for (var i = 0; i < pages.length; i++)
          IgnorePointer(
            ignoring: i != _tab,
            // The tab being left disappears at once and only the new one slides and fades in: cross-fading meant drawing
            // two whole pages off-screen on every frame of the switch, which is where the stutter came from.
            child: AnimatedOpacity(
              opacity: i == _tab ? 1 : 0,
              duration: i == _tab ? M.fast : Duration.zero,
              curve: M.ease,
              child: AnimatedSlide(
                offset: i == _tab ? Offset.zero : Offset(i < _tab ? -.04 : .04, 0),
                duration: i == _tab ? M.mid : Duration.zero,
                curve: M.spring,
                // Hidden tabs stay built (so switching back is instant) but their animations pause.
                child: TickerMode(enabled: i == _tab, child: RepaintBoundary(child: pages[i])),
              ),
            ),
          ),
        // Keeps scrolled content from running under the status bar icons.
        const TopScrim(),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: Arrive(order: 3, from: 40, child: AnimatedSlide(
            offset: _immersive ? const Offset(0, 1.6) : Offset.zero,
            duration: M.mid,
            curve: M.spring,
            child: SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Center(
                  child: Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      color: C.sheet, // opaque: rows scrolled underneath used to show through
                      borderRadius: BorderRadius.circular(99),
                      boxShadow: const [BoxShadow(color: Color(0x1F000000), blurRadius: 24, offset: Offset(0, 12)), BoxShadow(color: Color(0x0A000000), spreadRadius: 1)],
                    ),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [for (var i = 0; i < 4; i++) _tabBtn(i)]),
                  ),
                ),
              ),
            ),
          )),
        ),
      ]),
    ),
    );
  }

  /// Every tab shows its label (icons alone are guesswork); the current one sits on an ink pill.
  Widget _tabBtn(int i) {
    final on = i == _tab;
    return GestureDetector(
      onTap: () => _go(i),
      behavior: HitTestBehavior.opaque,
      child: AnimatedContainer(
        duration: M.mid,
        curve: M.spring,
        width: 74,
        height: 54,
        decoration: BoxDecoration(color: on ? C.ink : Colors.transparent, borderRadius: BorderRadius.circular(99)),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          TweenAnimationBuilder<double>(
            key: ValueKey('$i-$on'),
            tween: Tween(begin: on ? 1.25 : 1, end: 1),
            duration: M.mid,
            curve: M.spring,
            builder: (_, v, child) => Transform.scale(scale: v, child: child),
            child: Icon(_icons[i], size: 21, color: on ? Colors.white : C.muted),
          ),
          const SizedBox(height: 2),
          Text(_names[i], style: ts(11, w: FontWeight.w700, c: on ? Colors.white : C.muted)),
        ]),
      ),
    );
  }
}
