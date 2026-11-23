import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// App language: Chinese or English, chosen on the sign-in screen (and in 我的). Every visible string goes through
/// [L]; the app root listens to [Lang.notifier] and rebuilds the whole tree when it changes.
class Lang {
  static final notifier = ValueNotifier<bool>(false);
  static const _key = 'lang';

  static bool get en => notifier.value;

  /// The saved choice, else the phone's language (Chinese phones start in Chinese, everything else in English).
  static Future<void> load() async {
    try {
      final saved = (await SharedPreferences.getInstance()).getString(_key);
      if (saved != null) {
        notifier.value = saved == 'en';
        return;
      }
    } catch (_) {}
    notifier.value = PlatformDispatcher.instance.locale.languageCode != 'zh';
  }

  static Future<void> set(bool english) async {
    notifier.value = english;
    try {
      await (await SharedPreferences.getInstance()).setString(_key, english ? 'en' : 'zh');
    } catch (_) {}
  }
}

/// The string for the current language.
String L(String zh, String en) => Lang.en ? en : zh;

const _months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// Short English month name (1 = Jan).
String monthName(int month) => _months[(month - 1).clamp(0, 11)];
