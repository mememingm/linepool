import 'package:material_ui/material_ui.dart';

import 'i18n.dart';
import 'motion.dart';
import 'store.dart';
import 'tokens.dart';

/// Reusable one-tap verification code & service notice row.
class DxCodeRowTile extends StatelessWidget {
  const DxCodeRowTile({
    super.key, required this.item, required this.colors,
    required this.l, required this.copied, required this.onCopy,
  });

  final DxCodeItem item;
  final DxColors colors;
  final DxL l;
  final bool copied;
  final VoidCallback onCopy;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text(item.sender, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.title(c.ink))),
          const SizedBox(width: 8),
          Text(item.time, style: DxType.meta(c.inkMuted, mono: true)),
        ]),
        const SizedBox(height: 8),
        if (item.code != null)
          Row(children: [
            DxPress(
              onTap: onCopy,
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 100),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(color: copied ? c.focalBg : c.verbBg, borderRadius: BorderRadius.circular(DxRadius.pill)),
                child: Text(
                  copied ? '✓ ${l.copied}' : '${l.copy} ${item.code}',
                  style: DxType.meta(copied ? c.focalInk : c.verbInk, semi: true, mono: true),
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(child: Text(item.body, maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.body(c.inkMuted))),
          ])
        else
          Text(item.body, style: DxType.body(c.inkSoft)),
      ]),
    );
  }
}

/// Virtualizable grouped code tile painting its own rounded corners and borders (no Clip.antiAlias).
class DxGroupedCodeTile extends StatelessWidget {
  const DxGroupedCodeTile({
    super.key, required this.item, required this.colors, required this.l,
    required this.copied, required this.onCopy, required this.isFirst, required this.isLast,
  });

  final DxCodeItem item;
  final DxColors colors;
  final DxL l;
  final bool copied, isFirst, isLast;
  final VoidCallback onCopy;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    const r = Radius.circular(DxRadius.md);
    final side = BorderSide(color: c.rim);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: c.listSurface,
        borderRadius: BorderRadius.vertical(top: isFirst ? r : Radius.zero, bottom: isLast ? r : Radius.zero),
        border: Border(left: side, right: side, top: isFirst ? side : BorderSide(color: c.divider, width: 0.75), bottom: isLast ? side : BorderSide.none),
      ),
      child: DxCodeRowTile(item: item, colors: c, l: l, copied: copied, onCopy: onCopy),
    );
  }
}
