import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'ambient.dart';
import 'number_card.dart';
import 'paint/skins.dart';
import 'skin_sheet.dart';
import 'reveal_stage.dart';
import 'touch_fx.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Every face at once, drawn with one of the user's own numbers so the data-driven ones show real stars and stickers.
Future<void> openGallery(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => GalleryPage(state: s)));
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
            Text(l == null ? L('开卡后，卡面会画上你自己号码的数据', 'Once you have a number, faces are drawn from its own data') : L('用 ${state.titleOf(l)} 的数据画出来的样子。轻点卡片看看它的反应；长按重播开卡动画。在号码详情页可以更换', 'Drawn from ${state.titleOf(l)}. Tap a card to see it react; long-press to replay the reveal. Change faces on the number\'s page'), style: ts(13.5, w: FontWeight.w500, c: C.muted, h: 1.5)),
            for (final skin in pickerSkins) ...[
              const SizedBox(height: 26),
              Center(
                child: GestureDetector(
                  onLongPress: () => _demoReveal(context, skin),
                  child: TouchFx(
                  skin: skin,
                  child: ValueListenableBuilder<Offset>(
                  valueListenable: Tilt.notifier,
                  builder: (_, t, _) => NumberCard(
                    width: w,
                    tilt: t,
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
                ),
                ),
                ),
              ),
              const SizedBox(height: 12),
              Row(children: [
                Text(skinNames[skin]!, style: ts(17, w: FontWeight.w800)),
                const SizedBox(width: 10),
                Expanded(child: Text(skinStory[skin] ?? '', style: ts(13, w: FontWeight.w500, c: C.muted), maxLines: 2)),
              ]),
            ],
          ],
        ),
        const TopScrim(),
      ]),
    );
  }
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
        national: '2135558888',
        days: 30,
        skin: widget.skin,
        rare: _n.isOdd,
        onAgain: () => setState(() => _n++),
        onGo: () => Navigator.pop(context),
      );
}
