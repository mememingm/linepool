import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/i18n.dart';
import 'inbox.dart';
import 'get_number.dart';
import 'kit.dart';
import 'me.dart';
import 'numbers.dart';
import 'tokens.dart';

/// Four tabs under a floating pill.
class ShellV2 extends StatefulWidget {
  const ShellV2({super.key, required this.state});
  final AppState state;
  @override
  State<ShellV2> createState() => _ShellV2State();
}

class _ShellV2State extends State<ShellV2> {
  int _tab = 0;

  void _go(int i) {
    if (i == _tab) return;
    Hx.select();
    setState(() => _tab = i);
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      InboxV2(state: widget.state, onGet: () => _go(2)),
      NumbersV2(state: widget.state, onGet: () => _go(2)),
      GetNumberV2(state: widget.state, active: _tab == 2),
      MeV2(state: widget.state),
    ];
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.dark.copyWith(statusBarColor: V.clear, systemNavigationBarColor: V.bg, systemNavigationBarContrastEnforced: false),
      child: PopScope(
        canPop: _tab == 0,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _go(0);
        },
        child: ColoredBox(
          color: V.bg,
          child: Stack(children: [
            for (var i = 0; i < pages.length; i++)
              IgnorePointer(
                ignoring: i != _tab,
                child: AnimatedOpacity(
                  opacity: i == _tab ? 1 : 0,
                  duration: i == _tab ? Mo.base : Duration.zero,
                  curve: Mo.out,
                  child: TickerMode(enabled: i == _tab, child: pages[i]),
                ),
              ),
            Positioned(left: S.side, right: S.side, bottom: MediaQuery.paddingOf(context).bottom + S.x3, child: _nav()),
          ]),
        ),
      ),
    );
  }

  Widget _nav() {
    final items = [(VI.inbox, L('收件箱', 'Inbox')), (VI.phone, L('号码', 'Numbers')), (VI.plus, L('获取', 'Get')), (VI.user, L('我的', 'Me'))];
    return Container(
      height: 60,
      decoration: BoxDecoration(
        color: V.surface,
        borderRadius: BorderRadius.circular(R.full),
        boxShadow: Elev.float,
      ),
      child: Row(children: [
        for (var i = 0; i < items.length; i++)
          Expanded(
            child: Pressable(
              radius: R.full,
              onTap: () => _go(i),
              child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                _NavIcon(items[i].$1, on: i == _tab),
                const SizedBox(height: 2),
                Text(items[i].$2, style: T.cap.copyWith(height: 1.2, color: i == _tab ? V.ink : V.ink3, fontWeight: i == _tab ? FontWeight.w600 : null)),
              ]),
            ),
          ),
      ]),
    );
  }
}

/// Each tab icon does one small thing when it becomes the current tab (reference: the user's tab-bar clip, toned
/// down): the tray dips, the phone wobbles, the plus turns a quarter, the person nods bigger. Selected = bolder line.
class _NavIcon extends StatefulWidget {
  const _NavIcon(this.icon, {required this.on});
  final VI icon;
  final bool on;
  @override
  State<_NavIcon> createState() => _NavIconState();
}

class _NavIconState extends State<_NavIcon> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: Mo.accent, value: 1);

  @override
  void didUpdateWidget(_NavIcon old) {
    super.didUpdateWidget(old);
    if (widget.on && !old.on) _c.forward(from: 0);
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, child) {
          final t = _c.value;
          final bump = math.sin(math.pi * t); // 0 → 1 → 0
          return switch (widget.icon) {
            VI.inbox => Transform.translate(offset: Offset(0, 2.5 * Mo.amp * bump), child: child),
            VI.phone => Transform.rotate(angle: .22 * Mo.amp * math.sin(3 * math.pi * t) * (1 - t), child: child),
            VI.plus => Transform.rotate(angle: math.pi / 2 * Mo.spring.transform(t), child: child),
            _ => Transform.scale(scale: 1 + .14 * Mo.amp * bump, child: child),
          };
        },
        child: VIcon(widget.icon, color: widget.on ? V.ink : V.ink3, bold: widget.on),
      );
}
