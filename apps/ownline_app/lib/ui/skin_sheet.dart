import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/app_state.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'gallery_page.dart' show tierLabel;
import 'number_card.dart';
import 'paint/skins.dart';
import 'widgets.dart';
import '../core/i18n.dart';

/// Faces in picker order (2026-11-24).
const pickerSkins = currentSkins;

/// Faces drawn from the number's own data (涂鸦's polaroids, 航空信's postmark city).
const aliveSkins = {Skin.street, Skin.airmail};

Future<void> showSkinSheet(BuildContext context, AppState s, Lease l) => showModalBottomSheet<void>(
      context: context,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      isScrollControlled: true,
      builder: (_) => _SkinSheet(s: s, lease: l),
    );

/// Every face previewed full size on this number, with its real data (stars, stamps, local sky).
class _SkinSheet extends StatefulWidget {
  const _SkinSheet({required this.s, required this.lease});
  final AppState s;
  final Lease lease;
  @override
  State<_SkinSheet> createState() => _SkinSheetState();
}

class _SkinSheetState extends State<_SkinSheet> {
  /// During the launch period every face; afterwards only the ones this account has opened.
  late final _faces = pickerSkins.where(widget.s.canUseFace).toList();
  late final int _start = math.max(0, _faces.indexOf(widget.s.skinOf(widget.lease)));
  late final _pc = PageController(viewportFraction: .8, initialPage: _start);
  late int _cur = _start;

  @override
  void dispose() {
    _pc.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l = widget.lease;
    final s = widget.s;
    final w = MediaQuery.sizeOf(context).width * .8 - 20;
    final skin = _faces[_cur];
    final using = s.skinOf(l) == skin;
    return Container(
      margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      padding: EdgeInsets.only(top: 10, bottom: 20 + MediaQuery.paddingOf(context).bottom),
      decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(36)),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Center(child: Container(width: 40, height: 5, margin: const EdgeInsets.only(bottom: 14), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3)))),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 22),
          child: Row(children: [
            Text(L('卡面', 'Card face'), style: ts(22, w: FontWeight.w800)),
            const Spacer(),
            Text('${_cur + 1} / ${_faces.length}', style: ts(13, w: FontWeight.w600, c: C.muted)),
          ]),
        ),
        const SizedBox(height: 14),
        SizedBox(
          height: w / cardRatio + 30,
          child: PageView.builder(
            controller: _pc,
            itemCount: _faces.length,
            physics: const BouncingScrollPhysics(),
            onPageChanged: (i) {
              HapticFeedback.selectionClick();
              setState(() => _cur = i);
            },
            itemBuilder: (context, i) => AnimatedBuilder(
              animation: _pc,
              builder: (context, child) {
                final page = _pc.positions.length == 1 && _pc.position.haveDimensions ? _pc.page ?? _cur.toDouble() : _cur.toDouble();
                final d = i - page;
                return Transform(
                  alignment: Alignment.center,
                  transform: Matrix4.identity()
                    ..setEntry(3, 2, .0012)
                    ..rotateY(-d * .3)
                    ..multiply(Matrix4.diagonal3Values(1 - d.abs() * .08, 1 - d.abs() * .08, 1)),
                  child: child,
                );
              },
              child: Center(
                child: NumberCard(
                    width: w,
                    face: CardFace(national: l.national, area: l.area, skin: _faces[i], name: s.titleOf(l), days: l.active ? l.daysLeft : null, services: s.servicesFor(l), issued: l.startedAt.toLocal()),
                  ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 10),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 22),
          child: AnimatedSwitcher(
            duration: M.fast,
            transitionBuilder: (c, a) => FadeTransition(opacity: a, child: SlideTransition(position: Tween(begin: const Offset(0, .2), end: Offset.zero).animate(a), child: c)),
            child: Column(key: ValueKey(skin), crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Text(skinNames[skin]!, style: ts(20, w: FontWeight.w800)),
                const SizedBox(width: 8),
                Text(tierLabel(skin), style: ts(12.5, w: FontWeight.w700, c: faceTier(skin) == 3 ? const Color(0xFFB8913C) : C.muted)),
                if (facesFreeForNow && isAnimatedFace(skin) && !s.unlockedFaces.contains(skin)) ...[
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(color: const Color(0x1FB8913C), borderRadius: BorderRadius.circular(6)),
                    child: Text(L('限时免费', 'Free for now'), style: ts(11, w: FontWeight.w800, c: const Color(0xFF8A6A1F))),
                  ),
                ],
                if (aliveSkins.contains(skin)) ...[
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(color: const Color(0x1A2563EB), borderRadius: BorderRadius.circular(6)),
                    child: Text(L('随号码变化', 'Changes with the number'), style: ts(11, w: FontWeight.w800, c: C.blue)),
                  ),
                ],
              ]),
              const SizedBox(height: 4),
              Text(skinStory[skin] ?? '', style: ts(14, w: FontWeight.w500, c: C.muted, h: 1.5)),
            ]),
          ),
        ),
        const SizedBox(height: 16),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 22),
          child: Press(
            onTap: using
                ? () => Navigator.pop(context)
                : () {
                    HapticFeedback.mediumImpact();
                    s.setSkin(l, skin);
                    setState(() {});
                    Future.delayed(const Duration(milliseconds: 250), () {
                      if (context.mounted) Navigator.pop(context);
                    });
                  },
            child: AnimatedContainer(
              duration: M.fast,
              height: 56,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: using ? C.hair : C.ink, borderRadius: BorderRadius.circular(99)),
              child: Text(using ? L('正在使用', 'In use') : L('用这个卡面', 'Use this face'), style: ts(15.5, w: FontWeight.w800, c: using ? C.muted : Colors.white)),
            ),
          ),
        ),
      ]),
    );
  }
}
