import 'package:material_ui/material_ui.dart';

/// Strict Duplex design tokens (clean neutral Manus-grade light & dark palettes).
class DxColors {
  const DxColors({
    required this.isLight, required this.ink, required this.inkSoft, required this.inkMuted,
    required this.inkFaint, required this.glass, required this.glassStrong, required this.frost,
    required this.frostMid, required this.frostWhisper, required this.listSurface,
    required this.divider, required this.sheet, required this.pageBg, required this.card,
    required this.field, required this.glassLight, required this.rim,
    required this.rimStrong, required this.focalBg, required this.focalInk, required this.accent,
    required this.bubbleIn, required this.bubbleOut, required this.verbBg, required this.verbInk,
    required this.tray, required this.scrim, required this.green, required this.amber,
    required this.red, required this.redBg,
  });

  final bool isLight;
  final Color ink, inkSoft, inkMuted, inkFaint, glass, glassStrong, frost, frostMid, frostWhisper;
  final Color listSurface, divider, sheet, pageBg, card, field, glassLight, rim, rimStrong, focalBg, focalInk, accent;
  final Color bubbleIn, bubbleOut, verbBg, verbInk, tray, scrim, green, amber, red, redBg;

  static const DxColors dusk = DxColors(
    isLight: false, ink: Color(0xFFF5F5F5), inkSoft: Color(0xD9F5F5F5), inkMuted: Color(0x99EBEBEB),
    inkFaint: Color(0x66E0E0E0), glass: Color(0x78181818), glassStrong: Color(0xE0161616),
    frost: Color(0x661A1A1A), frostMid: Color(0x881A1A1A), frostWhisper: Color(0x471A1A1A),
    listSurface: Color(0xCC181818), divider: Color(0x16FFFFFF), sheet: Color(0xFF1C1C1C),
    pageBg: Color(0xFF111111), card: Color(0xFF1C1C1C), field: Color(0xFF252525),
    glassLight: Color(0x17FFFFFF), rim: Color(0x14FFFFFF), rimStrong: Color(0x24FFFFFF),
    focalBg: Color(0xFFF5F5F5), focalInk: Color(0xFF141414), accent: Color(0xFF60A5FA),
    bubbleIn: Color(0xD61C1C1C), bubbleOut: Color(0xF5F5F5F5), verbBg: Color(0x21FFFFFF),
    verbInk: Color(0xFFF5F5F5), tray: Color(0x99161616), scrim: Color(0x8F000000),
    green: Color(0xFF4ADE80), amber: Color(0xFFF5B352), red: Color(0xFFF87171), redBg: Color(0x22F87171),
  );

  static const DxColors dawn = DxColors(
    isLight: true, ink: Color(0xFF171717), inkSoft: Color(0xCC171717), inkMuted: Color(0x8C171717),
    inkFaint: Color(0x5E171717), glass: Color(0xB3FFFFFF), glassStrong: Color(0xEBFFFFFF),
    frost: Color(0x9EFFFFFF), frostMid: Color(0xBDFFFFFF), frostWhisper: Color(0x78FFFFFF),
    listSurface: Color(0xD9FFFFFF), divider: Color(0x12000000), sheet: Color(0xFFFFFFFF),
    pageBg: Color(0xFFF6F6F5), card: Color(0xFFFFFFFF), field: Color(0xFFEFEFEE),
    glassLight: Color(0x0D000000), rim: Color(0x12000000), rimStrong: Color(0x20000000),
    focalBg: Color(0xFF171717), focalInk: Color(0xFFFFFFFF), accent: Color(0xFF2563EB),
    bubbleIn: Color(0xF2FFFFFF), bubbleOut: Color(0xF2171717), verbBg: Color(0xEBFFFFFF),
    verbInk: Color(0xFF171717), tray: Color(0x8AFFFFFF), scrim: Color(0x66000000),
    green: Color(0xFF15803D), amber: Color(0xFFB45309), red: Color(0xFFDC2626), redBg: Color(0x1ADC2626),
  );

  static DxColors of(bool isLight) => isLight ? dawn : dusk;
}

/// Memoized 3-tier typographic scale (title / body / meta) + focal hero numeral.
class DxType {
  static final _cache = <int, TextStyle>{};
  static const _tab = [FontFeature.tabularFigures()];

  static TextStyle _s(int id, Color c, double sz, FontWeight w, double h, {bool mono = false, double? ls}) =>
      _cache[Object.hash(id, c.toARGB32(), w, mono)] ??= TextStyle(
        fontFamily: mono ? 'JetBrainsMono' : 'Manrope', fontSize: sz, fontWeight: w, height: h,
        letterSpacing: ls, color: c, fontFeatures: mono ? _tab : null,
      );

  static TextStyle hero(Color c) => _s(0, c, 30, FontWeight.w500, 1.15, mono: true, ls: -0.5);
  static TextStyle title(Color c, {bool mono = false}) =>
      _s(5, c, 16, FontWeight.w600, 1.32, mono: mono, ls: mono ? -0.3 : -0.1);
  static TextStyle displayPhone(Color c) => title(c, mono: true);
  static TextStyle body(Color c, {bool semi = false}) => _s(2, c, 14.5, semi ? FontWeight.w600 : FontWeight.w400, 1.45);
  static TextStyle sub(Color c, {bool semi = false}) => _s(3, c, 13.5, semi ? FontWeight.w600 : FontWeight.w400, 1.38);
  static TextStyle meta(Color c, {bool semi = false, bool mono = false}) =>
      _s(4, c, 12, semi ? FontWeight.w600 : FontWeight.w400, 1.3, mono: mono);
}

class DxRadius {
  static const double sm = 11, md = 20, pill = 999;
}

class DxSpace {
  static const double xs = 4, sm = 8, md = 12, lg = 16, xl = 24;
  static const double dockHeight = 56, dockBottomMargin = 12;
  static double dockScrollBottom(double viewPaddingBottom) =>
      viewPaddingBottom + dockHeight + dockBottomMargin + 24;
}

class DxHairline extends StatelessWidget {
  const DxHairline({super.key, required this.color, this.left = 16, this.right = 16});
  final Color color;
  final double left, right;
  @override
  Widget build(BuildContext context) =>
      Container(height: 1, margin: EdgeInsets.only(left: left, right: right), color: color);
}

/// Zero-shader, zero-saveLayer pass-through scroll container wrapper (120Hz fast path).
class DxFadeMask extends StatelessWidget {
  const DxFadeMask({super.key, required this.child, this.topFade = 0.055, this.bottomFade = 0.085});
  final Widget child;
  final double topFade, bottomFade;
  @override
  Widget build(BuildContext context) => child;
}

/// Delicate curved L-hook linking a context pill to the card below.
class DxHookGlyph extends StatelessWidget {
  const DxHookGlyph({super.key, required this.color});
  final Color color;
  @override
  Widget build(BuildContext context) => CustomPaint(size: const Size(12, 12), painter: _HookPainter(color));
}

class _HookPainter extends CustomPainter {
  _HookPainter(this.color);
  final Color color;
  static final _path = Path()..moveTo(2.5, 11.0)..lineTo(2.5, 6.5)..quadraticBezierTo(2.5, 2.5, 6.5, 2.5)..lineTo(11.0, 2.5);
  @override
  void paint(Canvas canvas, Size size) => canvas.drawPath(
        _path,
        Paint()..color = color..style = PaintingStyle.stroke..strokeWidth = 1.5..strokeCap = StrokeCap.round,
      );
  @override
  bool shouldRepaint(covariant _HookPainter old) => old.color != color;
}
