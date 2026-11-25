import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/areas.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'number_card.dart';
import 'packs_page.dart' show PackArt;
import 'paint/skins.dart';
import 'skin_sheet.dart';
import 'reveal_stage.dart';
import 'widgets.dart';
import 'zoom_route.dart';
import '../core/i18n.dart';

/// Every face at once, drawn with one of the user's own numbers so the data-driven ones show real stars and stickers.
Future<void> openGallery(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(ZoomRoute<void>(builder: (_) => GalleryPage(state: s)));
}

class GalleryPage extends StatelessWidget {
  const GalleryPage({super.key, required this.state});
  final AppState state;

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final w = MediaQuery.sizeOf(context).width - 40;
    // Show the number with the most history, so stars and polaroids have something to draw.
    final ls = state.visibleLeases.toList()..sort((x, y) => state.servicesFor(y).length.compareTo(state.servicesFor(x).length));
    final Lease? l = ls.isEmpty ? null : ls.first;
    final unlocked = state.unlockedFaces;
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        ListView(
          physics: const BouncingScrollPhysics(),
          padding: EdgeInsets.fromLTRB(20, top + 8, 20, 40 + MediaQuery.paddingOf(context).bottom),
          children: [
            Row(children: [
              Press(
                onTap: () => Navigator.pop(context),
                child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
              ),
              const SizedBox(width: 14),
              Text(L('卡面图鉴', 'Card gallery'), style: ts(24, w: FontWeight.w800, ls: -.4)),
            ]),
            const SizedBox(height: 6),
            Text(L('已解锁 ${unlocked.length} / ${pickerSkins.length}。开卡包会随机开出卡面，开到过的才能在这里查看；长按一张重播开卡动画', 'Unlocked ${unlocked.length} / ${pickerSkins.length}. Packs reveal a random face; only faces you have opened show here. Long-press one to replay the reveal'), style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
            for (final skin in pickerSkins) ...[
              const SizedBox(height: 26),
              Center(
                child: unlocked.contains(skin)
                    ? GestureDetector(
                        onLongPress: () => _demoReveal(context, skin),
                        child: NumberCard(
                          width: w,
                          face: CardFace(
                            national: l?.national ?? '2135550147',
                            area: l?.area ?? '213',
                            skin: skin,
                            name: l == null ? L('示例', 'Sample') : state.titleOf(l),
                            days: l?.active == true ? l!.daysLeft : 30,
                            services: l == null ? const [] : state.servicesFor(l),
                            issued: l?.startedAt.toLocal(),
                          ),
                        ),
                      )
                    : _Locked(width: w, tier: faceTier(skin)),
              ),
              const SizedBox(height: 12),
              Row(children: [
                Text(unlocked.contains(skin) ? skinNames[skin]! : L('未解锁', 'Locked'), style: ts(17, w: FontWeight.w800, c: unlocked.contains(skin) ? C.ink : C.muted)),
                const SizedBox(width: 10),
                Text(tierLabel(skin), style: ts(12.5, w: FontWeight.w700, c: faceTier(skin) == 3 ? const Color(0xFFB8913C) : C.muted)),
                const SizedBox(width: 10),
                Expanded(child: Text(unlocked.contains(skin) ? skinStory[skin] ?? '' : L('开卡包时可能开到', 'May turn up in a pack'), style: ts(13, w: FontWeight.w500, c: C.muted), maxLines: 2)),
              ]),
            ],
          ],
        ),
        const TopScrim(),
      ]),
    );
  }
}

/// 普通 ★ / 稀有 ★★ / 传说 ★★★, the face's tier and the pack grade it opens with (also used by the picker).
String tierLabel(Skin s) {
  final t = faceTier(s);
  if (t == 0) return '';
  final word = [L('普通', 'Common'), L('稀有', 'Rare'), L('传说', 'Legendary')][t - 1];
  final kind = isAnimatedFace(s) ? '' : L(' · 静态', ' · static');
  return '$word ${'★' * t}$kind';
}

/// A face this account hasn't opened: a blank card back with a lock; nothing to tap.
class _Locked extends StatelessWidget {
  const _Locked({required this.width, required this.tier});
  final double width;
  final int tier;

  @override
  Widget build(BuildContext context) => Container(
        width: width,
        height: width / cardRatio,
        decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(24), border: Border.all(color: C.line)),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          const Icon(Icons.lock_rounded, size: 30, color: C.muted),
          const SizedBox(height: 10),
          Text(tier == 0 ? '?' : '★' * tier, style: ts(16, w: FontWeight.w800, c: C.muted)),
        ]),
      );
}

/// Replays the pack-opening moment with a sample number, so the animation can be seen without buying.
void _demoReveal(BuildContext context, Skin skin) {
  HapticFeedback.mediumImpact();
  Navigator.of(context).push(PageRouteBuilder<void>(
    opaque: false,
    pageBuilder: (ctx, _, _) => AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Material(
        type: MaterialType.transparency,
        child: _Replay(skin: skin),
      ),
    ),
  ));
}

class _Replay extends StatefulWidget {
  const _Replay({required this.skin});
  final Skin skin;
  @override
  State<_Replay> createState() => _ReplayState();
}

class _ReplayState extends State<_Replay> {
  int _n = 0;
  @override
  Widget build(BuildContext context) => RevealStage(
        key: ValueKey(_n),
        pack: (w, h) => PackArt(info: areaInfo('213'), code: '30', w: w, h: h),
        hint: true,
        national: '2135550147',
        days: 30,
        skin: widget.skin,
        rare: false,
        onAgain: () => setState(() => _n++),
        onGo: () => Navigator.pop(context),
      );
}
