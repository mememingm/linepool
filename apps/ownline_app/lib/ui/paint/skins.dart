import 'dart:math' as math;

import 'package:flutter/rendering.dart';

import '../../core/app_state.dart';
import '../../core/areas.dart';
import '../../core/digest.dart';
import 'city_art.dart';
import 'layered_skins.dart';
import 'signature_skins.dart';
import '../../core/i18n.dart';

/// Text colour that reads on each skin.
Color skinInk(Skin s) => switch (s) {
      Skin.holo => const Color(0xFF16181D),
      Skin.paper => const Color(0xFF141414),
      Skin.glass => const Color(0xFF122046),
      Skin.gold => const Color(0xFF3A2A08),
      Skin.noir => const Color(0xFFEBDDAE),
      Skin.passport => const Color(0xFF1B2A4A),
      Skin.titanium => const Color(0xFF24272B),
      Skin.guofeng => const Color(0xFF1E2A3A),
      Skin.silver => const Color(0xFF26242C),
      Skin.crimson => const Color(0xFFF6E9DC),
      // 2026-11-24 faces: the text colours of the preview pages.
      Skin.gilt => const Color(0xFFF3E6C4),
      Skin.shark => const Color(0xFF17171A),
      Skin.airmail => const Color(0xFF1F2A55),
      Skin.sunlit => const Color(0xFF1D1916),
      _ => const Color(0xFFFFFFFF),
    };

/// Two colours for the page's ambient glow behind the current card.
List<Color> skinAmbient(Skin s, AreaInfo a) => switch (s) {
      Skin.aurora => const [Color(0xFF7457FF), Color(0xFFFF4FB8)],
      Skin.holo => const [Color(0xFFC2A8FF), Color(0xFF8EEAFF)],
      Skin.noir => const [Color(0xFFC9A24B), Color(0xFF55555C)],
      Skin.paper => const [Color(0xFFE5484D), Color(0xFFC9C2B5)],
      Skin.glass => const [Color(0xFF8FB6FF), Color(0xFFC7B6FF)],
      Skin.gold => const [Color(0xFFF7E7B6), Color(0xFFC9A24B)],
      Skin.city => [a.g[1], a.g[2]],
      Skin.print => const [Color(0xFF7C5CFF), Color(0xFF22D3EE)],
      Skin.stars => const [Color(0xFF3B4BB8), Color(0xFF9F7AEA)],
      Skin.passport => const [Color(0xFF3C7A74), Color(0xFFC9A24B)],
      Skin.sky => [a.g[0], a.g[2]],
      Skin.titanium => const [Color(0xFFB9BDC2), Color(0xFF6B7280)],
      Skin.street => const [Color(0xFF2BB3A3), Color(0xFFFF2E3C)],
      Skin.cloud => const [Color(0xFF3567C9), Color(0xFF8DB8F0)],
      Skin.guofeng => const [Color(0xFFF6B7C9), Color(0xFF7ADBBE)],
      Skin.crimson => const [Color(0xFFC2412F), Color(0xFF1F4A52)],
      Skin.twin => const [Color(0xFFC8231E), Color(0xFF6E8BB8)],
      Skin.hill => const [Color(0xFF7DB2C2), Color(0xFF23525A)],
      Skin.silver => const [Color(0xFFCFC4CD), Color(0xFF2F5BEA)],
      Skin.tide => const [Color(0xFF1E6F8C), Color(0xFF2E9FB8)],
      Skin.gilt => const [Color(0xFFC9A24B), Color(0xFF5A4318)],
      Skin.trail => const [Color(0xFF3B4BB8), Color(0xFF8A7BD8)],
      Skin.eclipse => const [Color(0xFFE9C98A), Color(0xFF6E7BB8)],
      Skin.shark => const [Color(0xFF8A93A8), Color(0xFFB9B4C9)],
      Skin.gate => const [Color(0xFFF3A465), Color(0xFFC23B2E)],
      Skin.airmail => const [Color(0xFFC8202F), Color(0xFF1F3A8A)],
      Skin.frost => const [Color(0xFF46709E), Color(0xFF9CC3E6)],
      Skin.sunlit => const [Color(0xFFE8B577), Color(0xFFC9A27A)],
      Skin.tempest => const [Color(0xFF3F5FA8), Color(0xFFE08A6A)],
    };

/// One line under each face in the picker: what it is made of.
Map<Skin, String> get skinStory => {
  Skin.tide: L('水下透光，缓缓流动', 'Light under water, slowly drifting'),
  Skin.gilt: L('黑底上几道熔金慢慢流淌', 'Molten gold slowly flowing on black'),
  Skin.frost: L('冬夜车窗上的冰花，雪一直在飘，不时起一阵风', 'Frost on a winter-night window, snow falling, now and then a gust'),
  Skin.sunlit: L('午后斜阳穿过窗棂落在灰泥墙上，树影随风轻晃，浮尘在光里发亮', 'Afternoon sun through the window onto plaster; leaf shadows sway, dust glints in the light'),
  Skin.tempest: L('暮色里的积雨云翻涌，每隔几秒云层深处劈下一道闪电', 'Storm clouds rolling at dusk; every few seconds a bolt forks deep inside'),
  Skin.trail: L('星轨绕着卡外一点旋转，偶尔划过流星', 'Star trails circling a point off the card, now and then a meteor'),
  Skin.eclipse: L('日冕在呼吸，每 10 秒亮起一次钻石环', 'A breathing corona; every 10 seconds the diamond ring flashes'),
  Skin.shark: L('字符拼成的鲨鱼游过卡面', 'A shark made of characters swims across the card'),
  Skin.gate: L('黄昏的金门大桥，旅行海报画法', 'The Golden Gate at dusk, drawn like a travel poster'),
  Skin.airmail: L('邮戳是号码所在的城市和今天的日期', "The postmark shows the number's city and today's date"),
  Skin.print: L('用这串号码算出来的纹路，换个号码就完全不同', 'A pattern computed from your digits — every number looks different'),
  Skin.stars: L('每个发来验证码的服务是一颗星，用得越多越亮', 'Each service that sends a code is a star; the more you use it, the brighter'),
  Skin.passport: L('每注册一个服务，就盖一枚入境章', 'Every service you sign up for adds a stamp'),
  Skin.sky: L('号码所在城市此刻的天色，凌晨是星空和灯火', 'The sky over the number\'s city right now — stars and lights before dawn'),
  Skin.titanium: L('拉丝金属，转动手机看光带扫过', 'Brushed metal; tilt the phone to see the light sweep'),
  Skin.street: L('撕纸、气泡和红色涂鸦，每个收过码的服务是一张拍立得', 'Torn paper, bubbles and red graffiti; each service is a polaroid'),
  Skin.cloud: L('云团小精灵替你送信，转动手机云和星球分层移动', 'Cloud sprites deliver your mail; tilt to move the clouds and planets'),
  Skin.crimson: L('烛光、红帘和哥特长窗，空气里浮着青色光尘', 'Candlelight, red drapes and gothic windows with drifting teal dust'),
  Skin.twin: L('一半赤红一半冰蓝，中间一道闪电', 'Half crimson, half ice blue, split by lightning'),
  Skin.hill: L('青色山坡、倒下的白石柱和远处的城堡', 'Green slopes, a fallen white column and a distant castle'),
  Skin.silver: L('银色长发、金冠和珍珠，转动手机看光扫过', 'Silver hair, a gold crown and pearls; tilt to see the light'),
  Skin.guofeng: L('粉彩云、日轮、日食和松枝', 'Pastel clouds, a sun disc, an eclipse and pine'),
  Skin.noir: L('黑底金线，低调', 'Gold lines on black, understated'),
  Skin.city: L('区号所在城市的天际线', 'The skyline of the area code\'s city'),
  Skin.holo: L('镭射膜，随角度变色', 'Holographic film that shifts with the angle'),
  Skin.glass: L('冰蓝磨砂', 'Frosted ice blue'),
  Skin.paper: L('纸质回执，带红色印章', 'A paper receipt with a red stamp'),
  Skin.aurora: L('极光渐变', 'Aurora gradient'),
  Skin.gold: L('靓号专属', 'For lucky numbers'),
};

/// Card face background. [tilt] is the device tilt in -1..1 on each axis; reflections and colour fields follow it.
class SkinPainter extends CustomPainter {
  SkinPainter(this.skin, this.area, this.tilt, {this.national = '', this.areaCode = '', this.services = const [], this.issued, this.eager = false})
      : super(repaint: layeredSkins.contains(skin) && !eager ? bakeTick : null);
  /// Bake an illustrated face on the spot instead of in the background (see [paintLayered]).
  final bool eager;
  final Skin skin;
  final AreaInfo area;
  final Offset tilt;
  final String national, areaCode;
  final List<ServiceStat> services;
  final DateTime? issued;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    if (layeredSkins.contains(skin)) {
      paintLayered(canvas, size, skin, national, services, tilt, standIn: skinAmbient(skin, area), eager: eager);
      return;
    }
    final mx = (tilt.dx + 1) / 2, my = (tilt.dy + 1) / 2;
    switch (skin) {
      case Skin.street || Skin.cloud || Skin.guofeng || Skin.stars || Skin.crimson || Skin.twin || Skin.hill || Skin.silver:
        break;
      // Drawn by FaceArt (new_faces.dart), never through this painter.
      case Skin.tide || Skin.gilt || Skin.trail || Skin.eclipse || Skin.shark || Skin.gate || Skin.airmail || Skin.frost || Skin.sunlit || Skin.tempest:
        return;
      case Skin.print:
        paintPrint(canvas, size, national, areaCode, tilt);
      case Skin.passport:
        paintPassport(canvas, size, national, issued, services);
      case Skin.sky:
        paintSky(canvas, size, areaCode, area, tilt, (c, s, col) => CityArtPainter(area.kind, color: col).paint(c, s));
      case Skin.titanium:
        paintTitanium(canvas, size, national, tilt);
      case Skin.aurora:
        canvas.drawRect(rect, Paint()..color = const Color(0xFF0A0F24));
        final blur = Paint()..maskFilter = const MaskFilter.blur(BlurStyle.normal, 34);
        final shift = Offset((mx - .5) * -40, (my - .5) * -26);
        for (final (c, x, y, r) in const [
          (Color(0xFF7457FF), .25, .3, .42),
          (Color(0xFF00D1FF), .78, .22, .36),
          (Color(0xFFFF4FB8), .72, .88, .46),
          (Color(0xFF2563EB), .16, .92, .4),
        ]) {
          canvas.drawCircle(Offset(size.width * x, size.height * y) + shift, size.width * r, blur..color = c.withValues(alpha: .95));
        }
      case Skin.holo:
        canvas.drawRect(rect, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFDFE3EA), Color(0xFFFBFCFD), Color(0xFFC4CAD5)], stops: [0, .42, 1]).createShader(rect));
        canvas.drawRect(
            rect,
            Paint()
              ..blendMode = BlendMode.multiply
              ..shader = SweepGradient(
                center: Alignment(mx * 2 - 1, -.2),
                transform: GradientRotation(mx * 5.2),
                colors: const [Color(0xFFFF9BE3), Color(0xFFFFE08A), Color(0xFF9DFFC8), Color(0xFF8EEAFF), Color(0xFFC2A8FF), Color(0xFFFF9BE3)],
              ).createShader(rect));
        _lines(canvas, size, const Color(0x8CFFFFFF), 6);
      case Skin.noir:
        canvas.drawRect(rect, Paint()..shader = const RadialGradient(center: Alignment(1, -1), radius: 1.6, colors: [Color(0xFF2B2B30), Color(0xFF0A0A0B)], stops: [0, .62]).createShader(rect));
        final ring = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = .8;
        final o = Offset(size.width * 1.12, -size.height * .12);
        for (var r = 6.0; r < size.width * 1.4; r += 6) {
          ring.color = Color.fromRGBO(235, 221, 174, .2 * (1 - r / (size.width * 1.4)));
          canvas.drawCircle(o, r, ring);
        }
      case Skin.city:
        canvas.drawRect(rect, Paint()..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: area.g, stops: const [0, .58, 1]).createShader(rect));
        paintSun(canvas, Offset(size.width * .5 + (mx - .5) * 20, size.height * .72), size.width * .3);
        CityArtPainter(area.kind).paint(canvas, size);
      case Skin.paper:
        canvas.drawRect(rect, Paint()..color = const Color(0xFFF4F1EA));
        final rule = Paint()..color = const Color(0x09000000);
        for (var y = 23.0; y < size.height; y += 24) {
          canvas.drawRect(Rect.fromLTWH(0, y, size.width, 1), rule);
        }
        final hole = Paint()..color = const Color(0xFFECEAE6);
        for (var y = 7.0; y < size.height; y += 14) {
          canvas.drawCircle(Offset(0, y), 5, hole);
        }
      case Skin.glass:
        canvas.drawRect(rect, Paint()..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFEEF4FF), Color(0xFFD7E3FF)]).createShader(rect));
        final blur = Paint()..maskFilter = const MaskFilter.blur(BlurStyle.normal, 28);
        final shift = Offset((mx - .5) * 30, 0);
        for (final (c, x, y) in const [(Color(0xFF8FB6FF), .2, .3), (Color(0xFFC7B6FF), .8, .7), (Color(0xFF9FF0E5), .7, .2)]) {
          canvas.drawCircle(Offset(size.width * x, size.height * y) + shift, size.width * .26, blur..color = c);
        }
      case Skin.gold:
        canvas.drawRect(
            rect,
            Paint()
              ..shader = LinearGradient(
                begin: Alignment(-1 + (mx - .5), -1),
                end: Alignment(1 + (mx - .5), 1),
                colors: const [Color(0xFFC9A24B), Color(0xFFF7E7B6), Color(0xFFB8913C), Color(0xFFFFF2C8), Color(0xFFC9A24B)],
                stops: const [0, .3, .55, .75, 1],
              ).createShader(rect));
    }
    // Moving highlight that makes every face feel like a physical surface.
    final g = Offset(size.width * (.15 + mx * .7), size.height * (.1 + my * .6));
    canvas.drawCircle(
        g,
        size.width * .55,
        Paint()
          ..blendMode = BlendMode.softLight
          ..shader = const RadialGradient(colors: [Color(0x99FFFFFF), Color(0x00FFFFFF)]).createShader(Rect.fromCircle(center: g, radius: size.width * .55)));
  }

  void _lines(Canvas canvas, Size size, Color c, double gap) {
    final p = Paint()
      ..color = c
      ..strokeWidth = 1;
    canvas.save();
    canvas.rotate(-25 * math.pi / 180);
    for (var x = -size.height * 2; x < size.width * 2; x += gap) {
      canvas.drawLine(Offset(x, -size.height), Offset(x, size.height * 2), p);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(SkinPainter old) =>
      old.skin != skin || old.tilt != tilt || old.area != area || old.national != national || old.services.length != services.length || skin == Skin.sky;
}
