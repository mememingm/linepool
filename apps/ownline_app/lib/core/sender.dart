import 'i18n.dart';
// Port of packages/contracts/src/ownline-service.ts (2026-11-20).
// TODO(server-side): per the shared-backend plan the messages API should return `service` itself, so this
// duplicate can be deleted. Until then keep it in step with the TypeScript original.
import 'dart:ui' show Color;

const _known = <(String, String, bool)>[
  ('OpenAI', r'\b(chatgpt|openai)\b', true),
  ('Citi', r'\bciti\s+id\s+code\b', true),
  ('Google Gemini', r'\bgemini\b', true),
  ('Google', r'\bgoogle\b|^\s*G-\d{4,8}\b', true),
  ('WhatsApp', r'\bwhats\s?app\b', true),
  ('Telegram', r'\btelegram\b|t\.me/login', true),
  ('Instagram', r'\binstagram\b', true),
  ('Facebook', r'\bfacebook\b', true),
  ('Messenger', r'\bmessenger\b', true),
  ('TikTok', r'\btik\s?tok\b', true),
  ('X (Twitter)', r'\btwitter\b|\bX\s+App\b', true),
  ('Discord', r'\bdiscord\b', true),
  ('Snapchat', r'\bsnapchat\b', true),
  ('WeChat', r'\bwechat\b|微信', true),
  ('Microsoft', r'\bmicrosoft\b|\boutlook\b|\bhotmail\b', true),
  ('Apple', r'\bapple\b|\bicloud\b|apple\s?账户|苹果', true),
  ('Yahoo', r'\byahoo\b', true),
  ('AOL', r'\baol\b', true),
  ('Amazon', r'\bamazon\b|\baws\b', true),
  ('Shop', r'\bis your shop (?:verification )?code\b', true),
  ('Shopify', r'\bshopify\b', true),
  ('PayPal', r'\bpaypal\b', true),
  ('Temu', r'\btemu\b', true),
  ('Walmart', r'\bwalmart\b', true),
  ('Venmo', r'\bvenmo\b', true),
  ('Cash App', r'\bcash\s?app\b', true),
  ('Zelle', r'\bzelle\b', true),
  ('Chime', r'\bchime\b', true),
  ('Varo', r'\bvaro\b', true),
  ('OnePay', r'\bonepay\b', true),
  ('GO2bank', r'\bgo2bank\b', true),
  ('Wells Fargo', r'\bwells\s?fargo\b', true),
  ('Citi', r'\bciti\b', true),
  ('U.S. Bank', r'\bu\.?s\.? bank\b', true),
  ('Chase', r'\bchase\b', true),
  ('Bank of America', r'\bbank of america\b|\bbofa\b', true),
  ('Coinbase', r'\bcoinbase\b', true),
  ('Binance', r'\bbinance\b', true),
  ('Affirm', r'\baffirm\b', true),
  ('Uber', r'\buber\b', true),
  ('Lyft', r'\blyft\b', true),
  ('DoorDash', r'\bdoordash\b', true),
  ('Airbnb', r'\bairbnb\b', true),
  ('Tinder', r'\btinder\b', true),
  ('LinkedIn', r'\blinkedin\b', true),
  ('Reddit', r'\breddit\b', true),
  ('Signal', r'\bsignal\b', true),
  ('LINE', r'\bLINE\b', false),
  ('Viber', r'\bviber\b', true),
  ('Steam', r'\bsteam\b', true),
  ('GitHub', r'\bgithub\b', true),
  ('Netflix', r'\bnetflix\b', true),
  ('Spotify', r'\bspotify\b', true),
  ('Claude', r'\bclaude\b|\banthropic\b', true),
  ('eBay', r'\bebay\b', true),
  ('Stripe', r'\bstripe\b', true),
];

final _knownRe = [for (final k in _known) (k.$1, RegExp(k.$2, caseSensitive: !k.$3, unicode: true))];
const _name = r"([A-Z][A-Za-z0-9.&'’+ -]{1,24}?)";
final _generic = [
  RegExp('^\\s*(?:<#>\\s*)?\\[$_name\\]'),
  RegExp('^\\s*(?:<#>\\s*)?$_name\\s*[:：]\\s'),
  RegExp('\\bis your $_name (?:verification |security |login |sign[- ]in |phone verification |one[- ]time )?(?:code|otp|passcode|pin)\\b', caseSensitive: false),
  RegExp('\\byour $_name (?:verification|security|login|sign[- ]in|access) code\\b', caseSensitive: false),
  RegExp(r'(?:您的|你的)\s*([A-Za-z0-9][A-Za-z0-9 .&-]{0,24}?)\s*(?:账户|帐户|账号|帳號)?\s*(?:验证代码|验证码|注册码|驗證碼)'),
];
final _notAName = RegExp(
    r"^(your|the|this|a|an|use|code|verification|security|one|new|we|you|it|enter|do|don'?t|never|please|hi|hello|alert|reminder|notice|attention|atenci[oó]n|important|urgent|fraud alert)$",
    caseSensitive: false);
final _codeWords = RegExp(r'\b(code|codes|your|is|verification|password|pin|otp|digit)\b', caseSensitive: false);

String? smsService(String body) {
  for (final (label, re) in _knownRe) {
    if (re.hasMatch(body)) return label;
  }
  for (final re in _generic) {
    final m = re.firstMatch(body);
    final found = m?.group(1)?.trim().replaceAll(RegExp(r'[.:]+$'), '');
    if (found != null && found.length >= 2 && !_notAName.hasMatch(found) && !RegExp(r'^\d+$').hasMatch(found) && !_codeWords.hasMatch(found)) {
      return found;
    }
  }
  return null;
}

class SenderLabel {
  const SenderLabel(this.label, this.service, this.detail);
  final String label;
  final String? service;
  final String detail;

  String get initial => label.isEmpty ? '#' : String.fromCharCode(label.runes.first).toUpperCase();

  /// Stable colour per service so the same sender always looks the same.
  Color get color {
    const brand = {
      'OpenAI': Color(0xFF10A37F), 'WeChat': Color(0xFF07C160), 'Telegram': Color(0xFF2AABEE), 'Discord': Color(0xFF5865F2), 'Google': Color(0xFFEA4335),
      'WhatsApp': Color(0xFF25D366), 'Tinder': Color(0xFFFD5068), 'Apple': Color(0xFF1C1C1E), 'Microsoft': Color(0xFF0078D4),
      'Facebook': Color(0xFF1877F2), 'Instagram': Color(0xFFE1306C), 'TikTok': Color(0xFF111111), 'Amazon': Color(0xFFFF9900),
      'PayPal': Color(0xFF003087), 'Claude': Color(0xFFD97757), 'X (Twitter)': Color(0xFF111111), 'Uber': Color(0xFF111111),
    };
    final b = brand[service];
    if (b != null) return b;
    if (service == null) return const Color(0xFF8B8782);
    const palette = [Color(0xFF6D5BFF), Color(0xFF0EA5E9), Color(0xFFF97316), Color(0xFF14B8A6), Color(0xFFEC4899), Color(0xFF84CC16)];
    return palette[label.codeUnits.fold<int>(0, (a, b) => a + b) % palette.length];
  }
}

SenderLabel senderLabel(String sender, String body) {
  final service = smsService(body);
  final digits = sender.replaceAll(RegExp(r'\D'), '');
  final isNumber = digits.isNotEmpty && RegExp(r'^[\d\s+()-]+$').hasMatch(sender);
  final us = digits.length == 11 && digits.startsWith('1') ? digits.substring(1) : (digits.length == 10 ? digits : null);
  final detail = !isNumber
      ? sender.trim()
      : digits.length <= 6
          ? L('短号码 $digits', 'Short code $digits')
          : us != null
              ? '+1 (${us.substring(0, 3)}) ${us.substring(3, 6)}-${us.substring(6)}'
              : '+$digits';
  return SenderLabel(service ?? detail, service, detail);
}

// Port of packages/contracts/src/ownline-code.ts: a number only counts when the phrase around it says it is a code.
const _digits = r'(\d{3}[ -]\d{3}|\d{4,8})(?![\w/-]|[.,]\d|[ -]\d)';
const _en = r'\b(?:(?:verification|security|log[ -]?in|sign[ -]in|authentication|forwarding)\s+code|one[ -]time\s+(?:code|passcode|password|pin)|otp)\b';
const _zh = '(?:验证代码|验证码|驗證碼|注册码|註冊碼|动态码|動態碼|动态密码|動態密碼)';
final _codePhrases = [
  RegExp(_en + r'(?:\s+is)?\s*[:：]?\s*' + _digits, caseSensitive: false),
  RegExp(_zh + r'\s*(?:为|為|是)?\s*[:：]?\s*' + _digits),
  // e.g. "704947 是您的验证码 X App。" / "123456 是你的登录验证码"
  RegExp(r'(?<![\w/+.#-])' + _digits + r'\s*(?:是|为|為)\s*(?:您的|你的|您|你)?\s*[\w .&-]{0,20}?\s*' + _zh),
  RegExp(r'(?<![\w/+.#-])(?:G-)?' + _digits + r'\s+is\s+your\s+(?:[a-z][\w.-]*\s+)?' + _en, caseSensitive: false),
  RegExp(r'(?<![\w/+.#-])' + _digits + r"\s+is\s+your\s+(?:[\w.&'-]+\s+){0,3}(?:code|passcode|pin)\b", caseSensitive: false),
  RegExp(r'\b(?:\d-digit\s+)?(?:code|passcode)\s+is\s*[:：]\s*' + _digits, caseSensitive: false),
  RegExp(r"^\s*(?:<#>\s*)?[A-Z][\w .&'-]{1,24}\s+code\s*[:：]\s*" + _digits),
  RegExp(r'\(' + _digits + r'\)\s+code\b', caseSensitive: false),
  RegExp(r'\buse\s+' + _digits + r'\s+to\s+(?:verify\s+your\s+(?:account|identity)|sign[ -]in|log[ -]in)\b', caseSensitive: false),
  RegExp(r'\bconfirm your new device\s*:\s*' + _digits, caseSensitive: false),
];

// Use the detected service before applying templates like "Code:" that carry no brand next to the code.
final _servicePhrases = <String, List<RegExp>>{
  'OpenAI': [
    RegExp(r'(?:\b(?:openai|chatgpt)\s+verification\s+code(?:\s+is)?\s*[:：]?\s*|(?:验证代码|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*)([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Instagram': [
    RegExp(r'(?<![\w/+.#-])([0-9]{3}[ -]?[0-9]{3})\s+is\s+your\s+instagram\s+code\b', caseSensitive: false, unicode: true),
  ],
  'OnePay': [
    RegExp(r'\byour\s+onepay\s+verification\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Yahoo': [
    RegExp(r'\byour\s+6[ -]digit\s+code\s+is\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Telegram': [
    RegExp(r'\btelegram\s+code\s*[:：]\s*([0-9]{5})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Amazon': [
    RegExp(r'(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+(?:amazon\s+otp|sign[ -]in\s+code)\b', caseSensitive: false, unicode: true),
  ],
  'Venmo': [
    RegExp(r'(?<![\w/+.#-])([0-9]{4})\s+is\s+your\s+venmo\s+phone\s+verification\s+code\b', caseSensitive: false, unicode: true),
    RegExp(r'(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+code\s+for\s+login\b', caseSensitive: false, unicode: true),
  ],
  'Wells Fargo': [
    RegExp(r'\benter\b[^\d\r\n]{0,32}\bcode[ \t]*[:：]?[ \t]*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Apple': [
    RegExp(r'(?:\b(?:apple\s+account\s+code|your\s+verification\s+code)\s+is\s*[:：]?\s*|(?:验证代码|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*)([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'WeChat': [
    RegExp(r'\bwechat\s+verification\s+code\s*\(\s*([0-9]{6})\s*\)', caseSensitive: false, unicode: true),
    RegExp(r'\(\s*([0-9]{6})\s*\)\s+code\b', caseSensitive: false, unicode: true),
    RegExp(r'(?:验证代码|验证码|驗證碼)\s*(?:为|為|是)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'WhatsApp': [
    RegExp(r'(?:\bwhats\s?app\s+(?:verification\s+)?code\b|\bc[oó]digo\s+de\s+whats\s?app\s+es\b|(?:验证代码|验证码|驗證碼)(?:\s*(?:为|為|是))?)\s*[:：]?\s*([0-9]{3}-[0-9]{3})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'PayPal': [
    RegExp(r'(?<![\w/+.#-])([0-9]{6})\s+is\s+your\s+(?:(?:password\s+)?recovery|login|security|verification)\s+code\b', caseSensitive: false, unicode: true),
    RegExp(r'\byour\s+security\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Cash App': [
    RegExp(r'(?<![\w/+.#-])([0-9]{3}-[0-9]{3})\s+is\s+your\s+code\b', caseSensitive: false, unicode: true),
    RegExp(r'\bcode\s*[:：]\s*([0-9]{3}-[0-9]{3})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Google': [
    RegExp(r'^\s*G-([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)(?=\s+is\s+your\s+google\s+verification\s+code\b)', caseSensitive: false, unicode: true),
  ],
  'Facebook': [
    RegExp(r'(?<![\w/+.#-])(?:FB-)?([0-9]{5,6})\s+is\s+your\s+(?:facebook(?:\s+[\w-]+){0,2}\s+code|password\s+reset\s+code\s+for\s+facebook)\b', caseSensitive: false, unicode: true),
    RegExp(r'\byour\s+code\s+is\s*[:：]?\s*(?:FB-)?([0-9]{5,6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Citi': [
    RegExp(r'\bciti\s+(?:id|verification|security|access|one[ -]time)\s+code(?:\s+is)?\s*[:：]?\s*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
  'Chime': [
    RegExp(r'\bcode(?:[ \t]+[a-z]+){0,5}[ \t]+requested[ \t]+is[ \t]*[:：]?[ \t]*([0-9]{6})(?![\w/-]|[.,]\d|[ -]\d)', caseSensitive: false, unicode: true),
  ],
};

/// The verification code in [body], or null when none (or two different ones) are found.
String? matchCode(String body) {
  String? found;
  final service = smsService(body);
  final specific = service != null ? _servicePhrases[service] : null;
  final phrases = specific != null ? [..._codePhrases, ...specific] : _codePhrases;
  for (final p in phrases) {
    for (final m in p.allMatches(body)) {
      final code = m.group(1)!.replaceAll(RegExp(r'[ -]'), '');
      if (found != null && found != code) return null;
      found ??= code;
    }
  }
  return found;
}
