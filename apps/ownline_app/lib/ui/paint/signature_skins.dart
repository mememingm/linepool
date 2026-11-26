import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';

import '../../core/areas.dart';
import '../../core/digest.dart';
import '../../core/i18n.dart';

/// The "alive" card faces: each is drawn from the number's own data instead of being a fixed picture.
///   print     — a fingerprint computed from the ten digits (no two numbers alike)
///   stars     — every service that sent a code is a star; brighter with use, joined in the order they came
///   passport  — one ink stamp per service, on guilloche security paper
///   sky       — the sky over the number's area code right now (local time, sun/moon, city lights)
///   titanium  — brushed metal with a light band that follows the phone's tilt

int _hash(String s) {
  var h = 2166136261;
  for (final c in s.codeUnits) {
    h = ((h ^ c) * 16777619) & 0x7fffffff;
  }
  return h;
}

List<int> _digits(String national) {
  final d = national.replaceAll(RegExp(r'\D'), '').split('').map(int.parse).toList();
  while (d.length < 10) {
    d.add(7);
  }
  return d;
}

void _label(Canvas c, String text, Offset at, {double size = 7.5, Color color = const Color(0xCCFFFFFF), double ls = .6, bool right = false, FontWeight w = FontWeight.w700}) {
  final tp = TextPainter(
    text: TextSpan(text: text, style: TextStyle(fontFamily: 'Manrope', fontFamilyFallback: const ['Noto Sans SC', 'sans-serif'], fontSize: size, fontWeight: w, color: color, letterSpacing: ls)),
    textDirection: TextDirection.ltr,
  )..layout();
  tp.paint(c, right ? at - Offset(tp.width, 0) : at);
}

// ---------------------------------------------------------------- 指纹
void paintPrint(Canvas c, Size s, String national, String area, Offset tilt) {
  final d = _digits(national);
  final hue = (int.tryParse(area) ?? 213) * 37 % 360 * 1.0;
  final rect = Offset.zero & s;
  c.drawRect(
      rect,
      Paint()
        ..shader = LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [
          HSLColor.fromAHSL(1, hue, .45, .13).toColor(),
          HSLColor.fromAHSL(1, (hue + 40) % 360, .5, .07).toColor(),
        ]).createShader(rect));
  final center = Offset(s.width * (.7 + tilt.dx * .02), s.height * (.42 + tilt.dy * .02));
  final p = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = 1.05
    ..strokeCap = StrokeCap.round;
  const rings = 30;
  for (var i = 0; i < rings; i++) {
    final r0 = 5.0 + i * s.width * .019;
    final t = i / rings;
    final path = Path();
    var drawing = false;
    for (var a = 0.0; a <= math.pi * 2 + .001; a += .035) {
      var r = r0;
      for (var k = 2; k <= 5; k++) {
        r += (d[k] + 1) * .42 * t * math.sin(k * a + d[k + 4] * .7 + i * .05);
      }
      // Ridge endings and splits, like a real fingerprint, placed by the digits.
      final gap = math.sin(a * (d[i % 10] + 2) + i * 1.7) > .93;
      final pt = center + Offset(math.cos(a) * r * 1.18, math.sin(a) * r * .9);
      if (gap) {
        drawing = false;
        continue;
      }
      if (!drawing) {
        path.moveTo(pt.dx, pt.dy);
        drawing = true;
      } else {
        path.lineTo(pt.dx, pt.dy);
      }
    }
    final h = (hue + i * 4 + tilt.dx * 60) % 360;
    p.color = HSLColor.fromAHSL(.15 + .55 * (1 - t), h < 0 ? h + 360 : h, .75, .72).toColor();
    c.drawPath(path, p);
  }
  if (s.width >= 200) _label(c, 'ID ${d.join()}', Offset(s.width * .94, s.height * .26), right: true, size: 7, color: const Color(0x99FFFFFF), ls: 1.6);
}

// ---------------------------------------------------------------- 星图
void paintStars(Canvas c, Size s, String national, List<ServiceStat> services, Offset tilt) {
  final rect = Offset.zero & s;
  c.drawRect(rect, Paint()..shader = const RadialGradient(center: Alignment(.6, -.4), radius: 1.3, colors: [Color(0xFF16204A), Color(0xFF070A18)]).createShader(rect));
  // Celestial grid.
  final grid = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .5
    ..color = const Color(0x1AFFFFFF);
  final pole = Offset(s.width * 1.05, -s.height * .2);
  for (var r = s.width * .3; r < s.width * 1.6; r += s.width * .16) {
    c.drawCircle(pole, r, grid);
  }
  for (var a = 1.6; a < 3.2; a += .22) {
    c.drawLine(pole, pole + Offset(math.cos(a), math.sin(a)) * s.width * 1.7, grid);
  }
  // Dust, seeded by the number, drifting slightly with tilt.
  var seed = _hash(national);
  double rnd() => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  final dust = Paint();
  for (var i = 0; i < 90; i++) {
    final x = rnd() * s.width + tilt.dx * 3, y = rnd() * s.height + tilt.dy * 3;
    dust.color = Color.fromRGBO(255, 255, 255, .15 + rnd() * .45);
    c.drawCircle(Offset(x, y), .3 + rnd() * .8, dust);
  }
  // Services as stars, in the open sky above the number.
  final chron = services.toList()..sort((a, b) => a.msgs.last.receivedAt.compareTo(b.msgs.last.receivedAt));
  Offset place(ServiceStat sv) {
    final h = _hash(sv.who.label);
    return Offset(s.width * (.36 + (h % 1000) / 1000 * .5), s.height * (.24 + ((h ~/ 1000) % 1000) / 1000 * .26));
  }

  if (chron.isEmpty) {
    final at = Offset(s.width * .72, s.height * .3);
    c.drawCircle(at, 6, Paint()..color = const Color(0x40FFFFFF)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5));
    c.drawCircle(at, 1.6, Paint()..color = const Color(0x99FFFFFF));
    if (s.width >= 200) _label(c, L('等待第一颗星', 'Waiting for the first star'), at + const Offset(6, -4), size: 7.5, color: const Color(0x80FFFFFF), ls: .4);
    return;
  }
  final line = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .7
    ..color = const Color(0x59FFFFFF);
  for (var i = 1; i < chron.length; i++) {
    c.drawLine(place(chron[i - 1]), place(chron[i]), line);
  }
  for (final sv in chron) {
    final at = place(sv);
    final n = sv.msgs.length;
    final r = 1.6 + math.min(n, 12) * .32;
    final col = Color.lerp(sv.who.color, const Color(0xFFFFFFFF), .45)!;
    c.drawCircle(at, r * 4.2, Paint()..color = col.withValues(alpha: .35)..maskFilter = MaskFilter.blur(BlurStyle.normal, r * 2.4));
    final spike = Paint()
      ..color = col.withValues(alpha: .6)
      ..strokeWidth = .6;
    c.drawLine(at - Offset(r * 3.2, 0), at + Offset(r * 3.2, 0), spike);
    c.drawLine(at - Offset(0, r * 3.2), at + Offset(0, r * 3.2), spike);
    c.drawCircle(at, r, Paint()..color = const Color(0xFFFFFFFF));
    if (s.width >= 200) _label(c, sv.who.label.toUpperCase(), at + Offset(r + 4, -4), size: 6.8, color: const Color(0xB3FFFFFF), ls: 1);
  }
}

// ---------------------------------------------------------------- 护照
void paintPassport(Canvas c, Size s, String national, DateTime? issued, List<ServiceStat> services) {
  final rect = Offset.zero & s;
  c.drawRect(rect, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFEDE6D3), Color(0xFFDCD3BC)]).createShader(rect));
  // Guilloche: interleaved fine waves, the pattern on banknotes and passports.
  final g = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .5;
  for (var i = 0; i < 26; i++) {
    final path = Path();
    for (var x = 0.0; x <= s.width; x += 2) {
      final y = s.height * (i / 26) + math.sin(x / s.width * math.pi * 4 + i * .55) * 9 + math.sin(x / s.width * math.pi * 11 + i) * 2.5;
      x == 0 ? path.moveTo(x, y) : path.lineTo(x, y);
    }
    g.color = (i.isEven ? const Color(0xFF3C7A74) : const Color(0xFF9C6B3A)).withValues(alpha: .16);
    c.drawPath(path, g);
  }
  // Rosette: a hypotrochoid family drawn in hairlines, the classic security-print flower.
  final rc = Offset(s.width * .74, s.height * .4);
  final rosette = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .45;
  final rr = s.height * .26;
  for (var k = 0; k < 3; k++) {
    final path = Path();
    final big = rr, small = rr * (.28 + k * .05), off = rr * (.55 - k * .08);
    for (var a = 0.0; a <= math.pi * 2 * 7 + .01; a += .02) {
      final x = (big - small) * math.cos(a) + off * math.cos((big - small) / small * a);
      final y = (big - small) * math.sin(a) - off * math.sin((big - small) / small * a);
      final pt = rc + Offset(x, y) * .62;
      a == 0 ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
    }
    c.drawPath(path, rosette..color = (k == 1 ? const Color(0xFF9C6B3A) : const Color(0xFF2E6B66)).withValues(alpha: .22));
  }
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  String date(DateTime t) => '${t.day.toString().padLeft(2, '0')} ${months[t.month - 1]} ${t.year % 100}';
  final stamps = <(String, Color, DateTime?)>[
    ('OWNLINE', const Color(0xFF8C2F2F), issued),
    for (final sv in (services.toList()..sort((a, b) => a.msgs.last.receivedAt.compareTo(b.msgs.last.receivedAt))).take(6))
      (sv.who.label.toUpperCase(), sv.who.color, sv.msgs.last.receivedAt.toLocal()),
  ];
  // Stamp slots across the right side, away from the chip and the number.
  const slots = [Offset(.43, .31), Offset(.61, .29), Offset(.79, .31), Offset(.52, .49), Offset(.71, .48), Offset(.89, .5), Offset(.95, .27)];
  for (var i = 0; i < stamps.length && i < slots.length; i++) {
    final (name, color, at0) = stamps[i];
    final h = _hash(name);
    final ink = Color.lerp(color, const Color(0xFF1B1B30), .35)!.withValues(alpha: .78);
    final at = Offset(s.width * slots[i].dx, s.height * slots[i].dy);
    c.save();
    c.translate(at.dx, at.dy);
    c.rotate(((h % 60) - 30) / 100);
    final pen = Paint()
      ..style = PaintingStyle.stroke
      ..color = ink;
    final w = s.width * .16;
    switch (h % 3) {
      case 0:
        c.drawCircle(Offset.zero, w * .5, pen..strokeWidth = 1.6);
        c.drawCircle(Offset.zero, w * .42, pen..strokeWidth = .7);
        _centered(c, name, -5, ink, w * .74);
        if (at0 != null) _centered(c, date(at0), 3.5, ink, w * .7, size: 5.6);
      case 1:
        final r = RRect.fromRectAndRadius(Rect.fromCenter(center: Offset.zero, width: w * 1.1, height: w * .55), const Radius.circular(4));
        c.drawRRect(r, pen..strokeWidth = 1.6);
        c.drawRRect(r.deflate(2.5), pen..strokeWidth = .6);
        _centered(c, name, -6, ink, w);
        if (at0 != null) _centered(c, date(at0), 3, ink, w, size: 5.6);
      default:
        final path = Path();
        for (var k = 0; k < 6; k++) {
          final a = k * math.pi / 3;
          final pt = Offset(math.cos(a), math.sin(a)) * w * .5;
          k == 0 ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
        }
        path.close();
        c.drawPath(path, pen..strokeWidth = 1.5);
        _centered(c, name, -5, ink, w * .8);
        if (at0 != null) _centered(c, date(at0), 3.5, ink, w * .78, size: 5.6);
    }
    c.restore();
  }
}

void _centered(Canvas c, String text, double dy, Color color, double maxW, {double size = 7.6}) {
  final tp = TextPainter(
    text: TextSpan(text: text, style: TextStyle(fontFamily: 'Manrope', fontSize: size, fontWeight: FontWeight.w800, color: color, letterSpacing: .6)),
    textDirection: TextDirection.ltr,
    maxLines: 1,
    ellipsis: '…',
  )..layout(maxWidth: maxW);
  tp.paint(c, Offset(-tp.width / 2, dy - tp.height / 2));
}

// ---------------------------------------------------------------- 时区
const _pacific = {206, 209, 213, 253, 310, 323, 341, 350, 360, 408, 415, 424, 425, 442, 503, 509, 510, 530, 541, 559, 562, 564, 619, 626, 628, 650, 657, 661, 669, 702, 707, 714, 725, 747, 760, 775, 805, 818, 820, 831, 840, 858, 909, 916, 925, 949, 951, 971};
const _mountain = {208, 303, 307, 385, 406, 435, 480, 505, 520, 575, 602, 623, 719, 720, 801, 915, 928, 970, 986};
const _central = {205, 210, 214, 217, 218, 219, 224, 225, 228, 251, 254, 256, 262, 270, 281, 309, 312, 314, 316, 318, 319, 320, 331, 334, 337, 346, 361, 364, 402, 405, 409, 414, 417, 430, 432, 447, 469, 479, 501, 504, 507, 512, 515, 531, 534, 563, 573, 580, 601, 605, 608, 612, 615, 618, 620, 629, 630, 636, 641, 651, 659, 662, 682, 701, 708, 712, 713, 715, 726, 731, 737, 763, 769, 773, 779, 785, 806, 815, 816, 817, 830, 832, 847, 870, 872, 901, 903, 913, 918, 920, 931, 936, 938, 940, 945, 952, 956, 972, 979, 985};

/// Local time at the area code (US zones, with daylight saving: 2nd Sunday of March to 1st Sunday of November).
DateTime areaTime(String area, DateTime nowUtc) {
  final a = int.tryParse(area) ?? 0;
  final std = _pacific.contains(a) ? -8 : _mountain.contains(a) ? -7 : _central.contains(a) ? -6 : (a == 808 ? -10 : -5);
  DateTime nthSunday(int year, int month, int n) {
    var d = DateTime.utc(year, month, 1);
    while (d.weekday != DateTime.sunday) {
      d = d.add(const Duration(days: 1));
    }
    return d.add(Duration(days: 7 * (n - 1)));
  }

  final y = nowUtc.year;
  final dstStart = nthSunday(y, 3, 2).add(Duration(hours: 2 - std));
  final dstEnd = nthSunday(y, 11, 1).add(Duration(hours: 1 - std));
  final dst = a != 808 && a != 480 && a != 520 && a != 602 && a != 623 && a != 928 && nowUtc.isAfter(dstStart) && nowUtc.isBefore(dstEnd);
  return nowUtc.add(Duration(hours: std + (dst ? 1 : 0)));
}

void paintSky(Canvas c, Size s, String area, AreaInfo info, Offset tilt, CityArt city) {
  final t = areaTime(area, DateTime.now().toUtc());
  final hour = t.hour + t.minute / 60;
  // Sky keyframes through the day.
  const keys = <(double, Color, Color)>[
    (0, Color(0xFF060A1F), Color(0xFF142048)),
    (5, Color(0xFF0E1638), Color(0xFF3A2F6B)),
    (6.5, Color(0xFF3B4C8C), Color(0xFFF2996B)),
    (8, Color(0xFF4B8FD8), Color(0xFFB9DDF7)),
    (16, Color(0xFF3F86D6), Color(0xFFCFE6F5)),
    (18, Color(0xFF473B7D), Color(0xFFFF8A5B)),
    (19.5, Color(0xFF1C1A45), Color(0xFF7A3F6E)),
    (21, Color(0xFF080C24), Color(0xFF18204A)),
    (24, Color(0xFF060A1F), Color(0xFF142048)),
  ];
  var i = 0;
  while (i < keys.length - 2 && hour >= keys[i + 1].$1) {
    i++;
  }
  final (h0, a0, b0) = keys[i];
  final (h1, a1, b1) = keys[i + 1];
  final f = ((hour - h0) / (h1 - h0)).clamp(0.0, 1.0);
  final top = Color.lerp(a0, a1, f)!, bottom = Color.lerp(b0, b1, f)!;
  final rect = Offset.zero & s;
  c.drawRect(rect, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [top, bottom]).createShader(rect));
  final night = hour < 5.5 || hour > 19.5;
  if (night) {
    var seed = _hash(area);
    double rnd() => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    final p = Paint();
    for (var k = 0; k < 70; k++) {
      p.color = Color.fromRGBO(255, 255, 255, .2 + rnd() * .6);
      c.drawCircle(Offset(rnd() * s.width, rnd() * s.height * .6), .3 + rnd() * .7, p);
    }
  }
  // Sun by day, moon by night, travelling an arc across the card.
  final dayPos = ((hour - 6) / 12).clamp(-.1, 1.1);
  final nightPos = (((hour + 6) % 24) / 12).clamp(-.1, 1.1);
  final pos = night || hour < 6 || hour > 18 ? nightPos : dayPos;
  final body = Offset(s.width * (.1 + pos * .8) + tilt.dx * 4, s.height * (.62 - math.sin(pos.clamp(0.0, 1.0) * math.pi) * .45));
  if (night || hour < 6 || hour > 18) {
    c.drawCircle(body, 18, Paint()..color = const Color(0x33E8EEFF)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 14));
    c.drawCircle(body, 9, Paint()..color = const Color(0xFFF2F4FF));
    c.drawCircle(body + const Offset(4, -3), 8, Paint()..color = top.withValues(alpha: .96));
  } else {
    c.drawCircle(body, 34, Paint()..color = const Color(0x55FFE7A8)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 22));
    c.drawCircle(body, 11, Paint()..color = const Color(0xFFFFF4D6));
  }
  city(c, s, night ? const Color(0xF0070A18) : Color.lerp(top, const Color(0xFF0B0F24), .55)!.withValues(alpha: .85));
  if (night || hour > 18.5 || hour < 6.5) {
    // City lights along the skyline.
    var seed = _hash('$area-lights');
    double rnd() => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    final w = Paint();
    for (var k = 0; k < 60; k++) {
      w.color = Color.fromRGBO(255, 214, 140, .35 + rnd() * .55);
      c.drawRect(Rect.fromLTWH(rnd() * s.width, s.height * (.82 + rnd() * .16), 1.4, 1.4), w);
    }
  }
  final hh = t.hour.toString().padLeft(2, '0'), mm = t.minute.toString().padLeft(2, '0');
  if (s.width >= 200) _label(c, L('当地 $hh:$mm', 'Local $hh:$mm'), Offset(s.width * .94, s.height * .25), right: true, size: 8, color: const Color(0xD9FFFFFF), ls: 1.4);
}

typedef CityArt = void Function(Canvas c, Size s, Color color);

// ---------------------------------------------------------------- 钛金
void paintTitanium(Canvas c, Size s, String national, Offset tilt) {
  final rect = Offset.zero & s;
  c.drawRect(rect, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF8E9399), Color(0xFFCDD1D5), Color(0xFF9DA2A8), Color(0xFFB9BDC2)], stops: [0, .4, .7, 1]).createShader(rect));
  // Brushed grain.
  var seed = _hash(national);
  double rnd() => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  final line = Paint()..strokeWidth = .6;
  for (var y = 0.0; y < s.height; y += .9) {
    final v = rnd();
    line.color = v > .5 ? Color.fromRGBO(255, 255, 255, (v - .5) * .22) : Color.fromRGBO(0, 0, 0, (.5 - v) * .16);
    final x0 = rnd() * s.width * .3;
    c.drawLine(Offset(x0, y), Offset(x0 + s.width * (.5 + rnd() * .7), y), line);
  }
  // Anisotropic highlight: a horizontal band of light that slides with the tilt.
  final band = (.35 + tilt.dy * .5).clamp(-.2, 1.2);
  c.drawRect(
      rect,
      Paint()
        ..blendMode = BlendMode.softLight
        ..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: const [
          Color(0x00FFFFFF), Color(0xE6FFFFFF), Color(0x00FFFFFF),
        ], stops: [(band - .18).clamp(0.0, 1.0), band.clamp(0.0, 1.0), (band + .18).clamp(0.0, 1.0)]).createShader(rect));
  // Laser-etched arcs, like the engraving on a watch case back.
  final ring = Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = .5;
  final o = Offset(s.width * 1.02, s.height * .35);
  for (var k = 0; k < 34; k++) {
    ring.color = Color.fromRGBO(30, 33, 38, k.isEven ? .16 : .08);
    c.drawCircle(o, s.height * .12 + k * s.height * .021, ring);
  }
  c.drawRect(rect, Paint()..shader = ui.Gradient.linear(Offset.zero, Offset(0, s.height), const [Color(0x14FFFFFF), Color(0x00000000), Color(0x1F000000)], const [0, .5, 1]));
}
