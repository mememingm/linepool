import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../core/sender.dart';
import '../core/theme.dart';
import 'dot_matrix.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// matrix: the dot-matrix animation a code arrives with; pill: the same capsule showing sender and code. Both are
/// the size of the 已复制 capsule (2026-11-25: the user found a bigger screen too big).
enum IslandSize { hidden, mid, big, matrix, pill }

class IslandContent {
  const IslandContent(this.size, this.child, {this.onTap});
  final IslandSize size;
  final Widget child;
  final VoidCallback? onTap;
}

/// A black capsule that grows out of the top of the screen (where the camera sits) for arrivals and confirmations.
/// Open, it sits just below the status bar (2026-11-25: over it, the time and battery icons showed through).
class Island {
  static final notifier = ValueNotifier<IslandContent>(const IslandContent(IslandSize.hidden, SizedBox()));
  static Timer? _t;
  static Timer? _contentExpiry;

  static void show(IslandSize size, Widget child, {Duration? hold, VoidCallback? onTap, DateTime? contentExpiresAt}) {
    _t?.cancel();
    _contentExpiry?.cancel();
    final remaining = contentExpiresAt?.difference(DateTime.now());
    if (remaining != null) {
      if (remaining <= Duration.zero) {
        _hideExpiredContent();
        return;
      }
      _contentExpiry = Timer(remaining, _hideExpiredContent);
    }
    notifier.value = IslandContent(size, child, onTap: onTap);
    if (hold != null) _t = Timer(hold, hide);
  }

  static void _hideExpiredContent() {
    _t?.cancel();
    _contentExpiry?.cancel();
    _contentExpiry = null;
    notifier.value = const IslandContent(IslandSize.hidden, SizedBox());
  }

  /// A code arriving while the app is open (2026-11-25): the island opens into a dot-matrix screen where a little
  /// envelope stamps the digits in (~3 s), then folds into a pill with the sender and the code. A tap on the pill
  /// runs [onTap] (copy); untouched, it goes away after about 8 s in all.
  static void code(SenderLabel who, String code, {required VoidCallback onTap, bool demo = false, DateTime? contentExpiresAt}) {
    show(IslandSize.matrix, DotMatrixCode(key: UniqueKey(), code: code), contentExpiresAt: contentExpiresAt);
    if (notifier.value.size == IslandSize.hidden) return;
    _t = Timer(const Duration(milliseconds: 3000), () {
      final shown = code.length == 6 ? '${code.substring(0, 3)} ${code.substring(3)}' : code;
      show(
        IslandSize.pill,
        Row(children: [
          Ava.of(who, size: 22),
          const SizedBox(width: 9),
          Expanded(child: Text(demo ? L('${who.label} · 演示', '${who.label} · demo') : who.label, style: ts(12.5, w: FontWeight.w600, c: const Color(0xA8FFFFFF)), overflow: TextOverflow.ellipsis)),
          const SizedBox(width: 8),
          Text(shown, style: ts(16, f: F.mono, c: Colors.white, ls: .5)),
        ]),
        hold: const Duration(milliseconds: 5000),
        contentExpiresAt: contentExpiresAt,
        onTap: onTap,
      );
    });
  }

  static void hide() {
    _t?.cancel();
    notifier.value = IslandContent(IslandSize.hidden, notifier.value.child);
    if (_contentExpiry?.isActive ?? false) {
      _t = Timer(const Duration(milliseconds: 380), _hideExpiredContent);
    }
  }

  static void copied(String code, {DateTime? contentExpiresAt}) => show(
        IslandSize.mid,
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Container(width: 20, height: 20, decoration: const BoxDecoration(color: C.green, shape: BoxShape.circle), child: const Icon(Icons.check_rounded, size: 14, color: Colors.white)),
          const SizedBox(width: 8),
          Text(L('已复制 ', 'Copied '), style: ts(13, c: Colors.white)),
          Text(code, style: ts(13, f: F.mono, c: Colors.white)),
        ]),
        hold: const Duration(milliseconds: 1500),
        contentExpiresAt: contentExpiresAt,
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
          IslandSize.mid => (230.0, 42.0, top + 4),
          IslandSize.big => (w - 24, 80.0, top + 4),
          IslandSize.matrix => (math.min(250.0, w - 64), 42.0, top + 4),
          IslandSize.pill => (math.min(250.0, w - 64), 42.0, top + 4),
        };
        final bleed = v.size == IslandSize.matrix;
        final open = v.size != IslandSize.hidden;
        return Positioned(
          top: 0,
          left: 0,
          right: 0,
          child: IgnorePointer(
            ignoring: !open || v.onTap == null && v.size != IslandSize.matrix,
            child: Align(
              alignment: Alignment.topCenter,
              child: AnimatedPadding(
                duration: const Duration(milliseconds: 560),
                curve: M.spring,
                padding: EdgeInsets.only(top: y),
                child: GestureDetector(
                  onTap: v.onTap,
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
                      child: OverflowBox(maxWidth: w - 24, maxHeight: 112, child: SizedBox(width: width, height: height, child: Padding(padding: EdgeInsets.symmetric(horizontal: bleed ? 0 : 16), child: v.child))),
                    ),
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
