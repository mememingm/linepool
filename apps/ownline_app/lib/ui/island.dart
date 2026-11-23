import 'dart:async';

import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import '../core/i18n.dart';

enum IslandSize { hidden, mid, big }

class IslandContent {
  const IslandContent(this.size, this.child);
  final IslandSize size;
  final Widget child;
}

/// A black capsule that grows out of the top of the screen (where the camera sits) for arrivals and confirmations.
class Island {
  static final notifier = ValueNotifier<IslandContent>(const IslandContent(IslandSize.hidden, SizedBox()));
  static Timer? _t;

  static void show(IslandSize size, Widget child, {Duration? hold}) {
    _t?.cancel();
    notifier.value = IslandContent(size, child);
    if (hold != null) _t = Timer(hold, hide);
  }

  static void hide() {
    _t?.cancel();
    notifier.value = IslandContent(IslandSize.hidden, notifier.value.child);
  }

  static void copied(String code) => show(
        IslandSize.mid,
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Container(width: 20, height: 20, decoration: const BoxDecoration(color: C.green, shape: BoxShape.circle), child: const Icon(Icons.check_rounded, size: 14, color: Colors.white)),
          const SizedBox(width: 8),
          Text(L('已复制 ', 'Copied '), style: ts(13, c: Colors.white)),
          Text(code, style: ts(13, f: F.mono, c: Colors.white)),
        ]),
        hold: const Duration(milliseconds: 1500),
      );

  /// A finished action that needs a line of explanation (e.g. password changed → other devices signed out).
  static void done(String title, String detail) => show(
        IslandSize.big,
        Row(children: [
          Container(width: 28, height: 28, decoration: const BoxDecoration(color: C.green, shape: BoxShape.circle), child: const Icon(Icons.check_rounded, size: 18, color: Colors.white)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: ts(14, c: Colors.white)),
              Text(detail, style: ts(11.5, w: FontWeight.w600, c: const Color(0xFF9A9A9A)), overflow: TextOverflow.ellipsis),
            ]),
          ),
        ]),
        hold: const Duration(milliseconds: 2600),
      );
}

class IslandView extends StatelessWidget {
  const IslandView({super.key});
  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final w = MediaQuery.sizeOf(context).width;
    return ValueListenableBuilder<IslandContent>(
      valueListenable: Island.notifier,
      builder: (context, v, _) {
        final (width, height, y) = switch (v.size) {
          IslandSize.hidden => (24.0, 24.0, top * .25),
          IslandSize.mid => (230.0, 42.0, top * .2 + 4),
          IslandSize.big => (w - 24, 80.0, top * .2 + 2),
        };
        final open = v.size != IslandSize.hidden;
        return Positioned(
          top: 0,
          left: 0,
          right: 0,
          child: IgnorePointer(
            ignoring: !open,
            child: Align(
              alignment: Alignment.topCenter,
              child: AnimatedPadding(
                duration: const Duration(milliseconds: 560),
                curve: M.spring,
                padding: EdgeInsets.only(top: y),
                child: AnimatedOpacity(
                  duration: Duration(milliseconds: open ? 120 : 380),
                  opacity: open ? 1 : 0,
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 560),
                    curve: M.spring,
                    width: width,
                    height: height,
                    decoration: BoxDecoration(color: const Color(0xFF050505), borderRadius: BorderRadius.circular(height / 2.4), boxShadow: const [BoxShadow(color: Color(0x33000000), blurRadius: 24, offset: Offset(0, 10))]),
                    clipBehavior: Clip.antiAlias,
                    child: AnimatedOpacity(
                      duration: Duration(milliseconds: open ? 300 : 120),
                      opacity: open ? 1 : 0,
                      curve: const Interval(.4, 1),
                      child: OverflowBox(maxWidth: w - 24, maxHeight: 80, child: SizedBox(width: width, height: height, child: Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: v.child))),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
