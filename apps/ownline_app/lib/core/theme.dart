import 'package:flutter/animation.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Light or dark (2026-11-26). The neutrals below read [Look.dark] each time they are used; the app root rebuilds every
/// element when it changes (the same way a language switch does, see main.dart).
class Look {
  /// null = follow the phone, true = dark, false = light.
  static final mode = ValueNotifier<bool?>(null);

  /// The resolved look; set by the app root from [mode] and the phone's brightness.
  static final notifier = ValueNotifier<bool>(false);
  static bool get dark => notifier.value;
  static const _key = 'look';

  static void resolve() => notifier.value = mode.value ?? PlatformDispatcher.instance.platformBrightness == Brightness.dark;

  static Future<void> load() async {
    try {
      final v = (await SharedPreferences.getInstance()).getString(_key);
      mode.value = v == 'dark' ? true : v == 'light' ? false : null;
    } catch (_) {}
    resolve();
  }

  static Future<void> set(bool? v) async {
    mode.value = v;
    resolve();
    try {
      await (await SharedPreferences.getInstance()).setString(_key, v == null ? 'system' : v ? 'dark' : 'light');
    } catch (_) {}
  }
}

/// Colours from the approved v2 prototype (warm grey paper, one ink, one blue), and their dark counterparts (warm
/// charcoal; ink turns into paper, so ink-filled buttons become light with dark text: see [onInk]).
class C {
  static Color get bg => Look.dark ? const Color(0xFF121110) : const Color(0xFFECEAE6);
  static Color get surface => Look.dark ? const Color(0xC7242220) : const Color(0xC7FAF9F7);
  static Color get sheet => Look.dark ? const Color(0xFF1D1C1A) : const Color(0xFFFAF9F7);
  static Color get ink => Look.dark ? const Color(0xFFEDEBE7) : const Color(0xFF141414);
  /// Near-black text on a white button over dark art (the reveal stage, the balance card): the same in both looks.
  static const black = Color(0xFF141414);
  /// The dark balance cards keep white text in both looks, so they stay dark (lifted a little off the dark page).
  static Color get heroCard => Look.dark ? const Color(0xFF2A2825) : const Color(0xFF141414);
  /// Text and icons on an ink fill (the black pills; light pills in dark).
  static Color get onInk => Look.dark ? const Color(0xFF141414) : const Color(0xFFFFFFFF);
  static Color get muted => Look.dark ? const Color(0xFF9E998F) : const Color(0xFF6B6762); // 4.7:1 on bg (was 8B8782, 3.0:1)
  static Color get line => Look.dark ? const Color(0xFF3A3733) : const Color(0xFFD8D4CE);
  static const blue = Color(0xFF2563EB);
  static const blueLight = Color(0xFF5B8CFF);
  static const blueDeep = Color(0xFF1D4ED8);
  static Color get red => Look.dark ? const Color(0xFFF2676C) : const Color(0xFFC2353B); // 4.5:1 on bg for small text (was E5484D, 3.3:1)
  static const green = Color(0xFF22C55E);
  static const live = Color(0xFF4ADE80);
  /// Expired-but-held, and other "look at this soon" states (never red: red is for errors and imminent expiry).
  static Color get amber => Look.dark ? const Color(0xFFF5A524) : const Color(0xFFD97706);
  /// Text-field fill.
  static Color get field => Look.dark ? const Color(0x14FFFFFF) : const Color(0x0D000000);
  /// Hairline dividers inside a card.
  static Color get hair => Look.dark ? const Color(0x17FFFFFF) : const Color(0x0F000000);
  /// Secondary text on a theme-dependent ink fill.
  static Color get onInkSecondary => Look.dark ? const Color(0xB3141414) : onInkMuted;

  /// Secondary text on a surface that stays dark.
  static const onInkMuted = Color(0xB3FFFFFF);
}

/// Bundled fonts (OFL): Manrope for UI, Unbounded for display numbers, JetBrains Mono for codes.
class F {
  static const ui = 'Manrope';
  static const disp = 'Unbounded';
  static const mono = 'JetBrainsMono';
}

const _cjk = ['PingFang SC', 'Noto Sans CJK SC', 'Noto Sans SC', 'sans-serif'];

/// The type scale (2026-11-24): eight sizes and two weights for the whole app. Every text style goes through [ts], so
/// the scale is enforced here rather than at ~400 call sites that had drifted to 27 sizes and five weights:
/// a size is snapped to its step, a weight to regular (500) or bold (700). Sizes outside the UI range — the tiny
/// print on card and pack art, and display numbers above 40 — are artwork and keep their exact value.
double _step(double s) => switch (s) {
      < 10.5 => s,
      < 12 => 11,
      < 14 => 13,
      < 16 => 15,
      < 19 => 17,
      < 23 => 20,
      < 28 => 24,
      < 37 => 32,
      <= 40 => 40,
      _ => s,
    };

FontWeight _weight(FontWeight w) => w.value >= 700 ? FontWeight.w700 : FontWeight.w500;

TextStyle ts(double size, {FontWeight w = FontWeight.w700, Color? c, String f = F.ui, double? ls, double? h}) =>
    TextStyle(fontFamily: f, fontFamilyFallback: _cjk, fontSize: _step(size), fontWeight: _weight(w), color: c ?? C.ink, letterSpacing: ls, height: h);

/// One motion language for the whole app: a slightly overshooting spring and a soft ease.
class M {
  static const spring = Cubic(.2, .95, .25, 1.15);
  static const ease = Cubic(.22, .8, .2, 1);
  static const fast = Duration(milliseconds: 280);
  static const mid = Duration(milliseconds: 480);
  static const slow = Duration(milliseconds: 820);
}
