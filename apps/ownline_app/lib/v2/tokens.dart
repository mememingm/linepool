import 'package:flutter/animation.dart';
import 'package:flutter/painting.dart';
import 'package:flutter/services.dart';

import 'lab.dart';

/// v2 design tokens (rules: D:/工作文档/ownline/app-v2/2026-11-24/设计规则-v1.html, direction A 纸墨).
/// Pages may only use these; a value that is not here is a rule change, not a local tweak.

/// Colours. 60% warm paper, 30% ink, 10% one accent. Each semantic colour means exactly one thing.
class V {
  static const bg = Color(0xFFF3F1EC);
  static const surface = Color(0xFFFBFAF7);
  static const ink = Color(0xFF1F1D1A);
  static const ink2 = Color(0xFF625E58);
  static const ink3 = Color(0xFF77726B);
  static const line = Color(0x141F1D1A);

  /// Selection and the brand moment only — never decoration.
  static const accent = Color(0xFF3A4E86);

  /// Online / receiving / success.
  static const green = Color(0xFF2E8656);

  /// Expiring soon / needs attention.
  static const amber = Color(0xFFA8681A);

  /// Errors and irreversible confirmations only.
  static const red = Color(0xFFB3261E);
  static const onInk = surface;

  // Structural tints (never carry meaning).
  /// A pressed thing darkens by this.
  static const pressTint = Color(0x0A1F1D1A);
  static const clear = Color(0x001F1D1A);

  /// Behind a bottom sheet; behind a full-screen stage (the hidden card face).
  static const scrim = Color(0x591F1D1A);
  static const scrimDeep = Color(0x991F1D1A);

  /// The furthest paper in a stack (further = a shade darker; closer things are lighter).
  static const paperFar = Color(0xFFE4E0D8);

  /// The envelope a new number comes in (pack opening), and its tear strip.
  static const envelope = Color(0xFFE8E2D6);
  static const envelopeStrip = Color(0xFFDED6C7);

  /// Receipt dashes; the hairline on a stacked sheet's top edge.
  static const rule = Color(0x2E1F1D1A);
  static const edge = Color(0x0D1F1D1A);
}

/// Depth: one soft shadow, only for things that float above the page (bottom sheets, the tab pill).
class Elev {
  static const float = [BoxShadow(color: Color(0x121F1D1A), blurRadius: 12, offset: Offset(0, 2))];
}

/// Typefaces (bundled, OFL): serif for titles and big numbers, sans for everything else.
class Ft {
  static const sans = 'NotoSansSCv2';
  static const serif = 'NotoSerifSCv2';
}

/// The only four sizes and two weights.
class T {
  static const _tab = [FontFeature.tabularFigures()];
  static const _fb = [Ft.sans];

  /// Code, balance — at most one per screen.
  static const num = TextStyle(fontFamily: Ft.serif, fontFamilyFallback: _fb, fontSize: 40, height: 1.1, fontWeight: FontWeight.w600, color: V.ink, letterSpacing: -.2, fontFeatures: _tab);
  static const title = TextStyle(fontFamily: Ft.serif, fontFamilyFallback: _fb, fontSize: 22, height: 1.3, fontWeight: FontWeight.w600, color: V.ink, fontFeatures: _tab);
  static const body = TextStyle(fontFamily: Ft.sans, fontSize: 16, height: 1.5, fontWeight: FontWeight.w400, color: V.ink, fontFeatures: _tab);
  static const cap = TextStyle(fontFamily: Ft.sans, fontSize: 13, height: 1.45, fontWeight: FontWeight.w400, color: V.ink2, letterSpacing: .1, fontFeatures: _tab);
}

extension TS on TextStyle {
  TextStyle get b => copyWith(fontWeight: FontWeight.w600);
  TextStyle c(Color color) => copyWith(color: color);
}

/// Spacing scale; screen side margin is [S.side].
class S {
  static const x1 = 4.0, x2 = 8.0, x3 = 12.0, x4 = 16.0, x6 = 24.0, x8 = 32.0, x12 = 48.0;
  static const side = 20.0;
}

/// Three radii only.
class R {
  static const sm = 8.0, md = 16.0, full = 999.0;
}

/// Motion: three durations, two curves.
class Mo {
  /// Finger down / up.
  static const press = Duration(milliseconds: 100);

  /// Ordinary transitions: switching, fading, a sheet, a snap.
  static const base = Duration(milliseconds: 250);

  /// Small flourishes answering a tap: a tab icon, the copy hop, a stage opening or closing.
  static const accent = Duration(milliseconds: 400);

  /// Numbers running to a new value (days after a renewal, the balance after a top-up).
  static const count = Duration(milliseconds: 650);

  /// A code landing in its slots — the peak moment (still being tuned in 细节实验室).
  static Duration get hero => Duration(milliseconds: Lab.arriveMs.value);

  /// Rituals: a receipt printing out of its slot.
  static const ritual = Duration(milliseconds: 950);

  /// Strength of every motion (see [Lab.amp]); magnitudes in the code are written at 1.0 and multiplied by this.
  static double get amp => Lab.amp.value;

  /// How long a confirmation (the copy tick) stays before it goes.
  static const hold = Duration(milliseconds: 1200);

  /// Things that appear or move to a place.
  static const out = Cubic(.2, .8, .2, 1);

  /// Physical things: sheets, drags, snaps.
  static const spring = Cubic(.3, 1.35, .5, 1);
}

/// Haptics: one kind per kind of event, nothing else vibrates.
class Hx {
  static void select() => HapticFeedback.selectionClick();
  static void copy() => switch (Lab.copyHaptic.value) {
        1 => HapticFeedback.lightImpact(),
        2 => HapticFeedback.mediumImpact(),
        _ => null,
      };
  static void arrive() => HapticFeedback.mediumImpact();
  static void snap() => HapticFeedback.lightImpact();
  static Future<void> error() async {
    await HapticFeedback.heavyImpact();
    await Future<void>.delayed(const Duration(milliseconds: 90));
    await HapticFeedback.heavyImpact();
  }
}
