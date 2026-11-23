import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'island.dart';
import 'number_card.dart';
import 'widgets.dart';
import '../core/i18n.dart';

void copyCode(String code) {
  Clipboard.setData(ClipboardData(text: code));
  HapticFeedback.mediumImpact();
  Island.copied(code);
}

/// The rounded sheet shell every list sheet uses: handle, title, drag to resize.
Future<void> _sheet(BuildContext context, Widget Function(ScrollController) body, {double initial = .72}) => showModalBottomSheet<void>(
      context: context,
      backgroundColor: Colors.transparent,
      barrierColor: const Color(0x4D0A0A0C),
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => DraggableScrollableSheet(
        initialChildSize: initial,
        minChildSize: .35,
        maxChildSize: .94,
        expand: false,
        snap: true,
        builder: (context, sc) => Container(
          margin: const EdgeInsets.fromLTRB(8, 0, 8, 8),
          decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.circular(32)),
          clipBehavior: Clip.antiAlias,
          child: body(sc),
        ),
      ),
    );

Widget _handle() => Center(child: Container(width: 40, height: 5, margin: const EdgeInsets.only(top: 10, bottom: 12), decoration: BoxDecoration(color: C.line, borderRadius: BorderRadius.circular(3))));

/// Messages of one number, grouped by day. With [filterable] the sheet opens on codes and can switch to everything.
/// [loadOlder] fetches the next older page and returns the whole list (null = nothing more); [hasOlder] says whether
/// the server still has messages older than those loaded.
Future<void> showMessagesSheet(BuildContext context, {required String title, String? subtitle, required List<Msg> msgs, bool filterable = false, Color? accent,
        bool Function()? hasOlder, Future<List<Msg>?> Function()? loadOlder}) =>
    _sheet(context, (sc) => _MessagesSheet(sc: sc, title: title, subtitle: subtitle, msgs: msgs, filterable: filterable, accent: accent, hasOlder: hasOlder, loadOlder: loadOlder));

class _MessagesSheet extends StatefulWidget {
  const _MessagesSheet({required this.sc, required this.title, this.subtitle, required this.msgs, required this.filterable, this.accent, this.hasOlder, this.loadOlder});
  final ScrollController sc;
  final String title;
  final String? subtitle;
  final List<Msg> msgs;
  final bool filterable;
  final Color? accent;
  final bool Function()? hasOlder;
  final Future<List<Msg>?> Function()? loadOlder;
  @override
  State<_MessagesSheet> createState() => _MessagesSheetState();
}

class _MessagesSheetState extends State<_MessagesSheet> {
  bool _codesOnly = true;
  String? _open;
  late List<Msg> _msgs = widget.msgs;
  late bool _more = widget.loadOlder != null && (widget.hasOlder?.call() ?? false);
  bool _loadingMore = false;
  String? _moreErr;

  Future<void> _loadMore() async {
    if (_loadingMore) return;
    setState(() {
      _loadingMore = true;
      _moreErr = null;
    });
    try {
      final all = await widget.loadOlder!();
      if (!mounted) return;
      setState(() {
        if (all != null) _msgs = all;
        _more = all != null && (widget.hasOlder?.call() ?? false);
      });
    } catch (e) {
      if (mounted) setState(() => _moreErr = errorText(e));
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final codes = _msgs.where((m) => m.code != null).length;
    final list = widget.filterable && _codesOnly ? _msgs.where((m) => m.code != null).toList() : _msgs;
    // Day headers between rows.
    final items = <Object>[];
    String? day;
    for (final m in list) {
      final d = dayLabel(m.receivedAt.toLocal());
      if (d != day) items.add(d);
      day = d;
      items.add(m);
    }
    return CustomScrollView(controller: widget.sc, slivers: [
      SliverToBoxAdapter(child: _handle()),
      SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(22, 0, 22, 0),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(widget.title, style: ts(20, w: FontWeight.w800)),
            if (widget.subtitle != null) ...[const SizedBox(height: 2), Text(widget.subtitle!, style: ts(13, w: FontWeight.w500, c: C.muted))],
            if (widget.filterable) ...[
              const SizedBox(height: 14),
              Segmented(
                labels: [L('验证码 $codes', 'Codes $codes'), L('全部 ${_msgs.length}${_more ? '+' : ''}', 'All ${_msgs.length}${_more ? '+' : ''}')],
                index: _codesOnly ? 0 : 1,
                onChanged: (i) => setState(() => _codesOnly = i == 0),
              ),
            ],
            const SizedBox(height: 6),
          ]),
        ),
      ),
      if (list.isEmpty)
        SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.all(40), child: Center(child: Text(L('这里还没有短信', 'No messages here yet'), style: ts(14, w: FontWeight.w500, c: C.muted))))),
      SliverPadding(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 40),
        sliver: SliverList.builder(
          itemCount: items.length,
          itemBuilder: (context, i) {
            final it = items[i];
            if (it is String) {
              return Padding(padding: const EdgeInsets.fromLTRB(10, 18, 10, 6), child: Text(it, style: ts(12, w: FontWeight.w700, c: C.muted)));
            }
            final m = it as Msg;
            return MsgTile(
              msg: m,
              expanded: _open == m.id,
              showWho: true,
              onTap: () {
                HapticFeedback.selectionClick();
                setState(() => _open = _open == m.id ? null : m.id);
              },
            );
          },
        ),
      ),
      if (_more)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(22, 0, 22, 40),
            child: Column(children: [
              if (_moreErr != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_moreErr!, style: ts(13, w: FontWeight.w600, c: C.red))),
              Press(
                onTap: _loadMore,
                child: Container(
                  height: 48,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(99)),
                  child: _loadingMore
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.ink))
                      : Text(L('加载更早的短信', 'Load earlier messages'), style: ts(14, w: FontWeight.w800)),
                ),
              ),
            ]),
          ),
        ),
    ]);
  }
}

/// One message line. Collapsed: sender, one line of text, code. Tap expands to the full text.
class MsgTile extends StatefulWidget {
  const MsgTile({super.key, required this.msg, required this.expanded, required this.onTap, this.showWho = true});
  final Msg msg;
  final bool expanded;
  final VoidCallback onTap;
  final bool showWho;
  @override
  State<MsgTile> createState() => _MsgTileState();
}

class _MsgTileState extends State<MsgTile> {
  bool _done = false;
  @override
  Widget build(BuildContext context) {
    final m = widget.msg;
    final who = m.who;
    final open = widget.expanded;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: widget.onTap,
      child: AnimatedContainer(
        duration: M.fast,
        curve: M.ease,
        margin: const EdgeInsets.symmetric(vertical: 2),
        padding: const EdgeInsets.fromLTRB(10, 10, 10, 10),
        decoration: BoxDecoration(color: open ? const Color(0x0A000000) : Colors.transparent, borderRadius: BorderRadius.circular(18)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Ava.of(who, size: 36),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Flexible(child: Text(who.label, style: ts(15, w: FontWeight.w700), overflow: TextOverflow.ellipsis)),
                const SizedBox(width: 6),
                Text(clock(m.receivedAt.toLocal()), style: ts(12, w: FontWeight.w500, c: C.muted)),
              ]),
              const SizedBox(height: 2),
              AnimatedSize(
                duration: M.fast,
                curve: M.ease,
                alignment: Alignment.topLeft,
                child: Text(
                  m.body.isEmpty ? L('（空短信）', '(empty message)') : (open ? m.body : m.body.replaceAll('\n', ' ')),
                  style: ts(13.5, w: FontWeight.w500, c: open ? C.ink : C.muted, h: 1.45),
                  maxLines: open ? null : 1,
                  overflow: open ? TextOverflow.visible : TextOverflow.ellipsis,
                ),
              ),
              if (open && who.service != null) ...[
                const SizedBox(height: 6),
                Text(L('来自 ${who.detail}', 'From ${who.detail}'), style: ts(12, w: FontWeight.w500, c: C.muted)),
              ],
            ]),
          ),
          if (m.code != null) ...[
            const SizedBox(width: 10),
            Press(
              onTap: () {
                copyCode(m.code!);
                setState(() => _done = true);
                Future.delayed(const Duration(milliseconds: 1400), () {
                  if (mounted) setState(() => _done = false);
                });
              },
              child: AnimatedContainer(
                duration: M.fast,
                height: 40,
                alignment: Alignment.center,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                decoration: BoxDecoration(color: _done ? C.ink : const Color(0x0F000000), borderRadius: BorderRadius.circular(12)),
                child: AnimatedSwitcher(
                  duration: M.fast,
                  child: _done
                      ? Text(L('已复制', 'Copied'), key: const ValueKey(1), style: ts(13, c: Colors.white))
                      : Text(m.code!, key: const ValueKey(0), style: ts(17, f: F.mono, ls: .5)),
                ),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}

/// Two-option switch with a sliding thumb.
class Segmented extends StatelessWidget {
  const Segmented({super.key, required this.labels, required this.index, required this.onChanged});
  final List<String> labels;
  final int index;
  final ValueChanged<int> onChanged;
  @override
  Widget build(BuildContext context) => Container(
        height: 40,
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(color: const Color(0x0F000000), borderRadius: BorderRadius.circular(12)),
        child: LayoutBuilder(builder: (context, box) {
          final w = box.maxWidth / labels.length;
          return Stack(children: [
            AnimatedPositioned(
              duration: M.mid,
              curve: M.spring,
              left: w * index,
              top: 0,
              bottom: 0,
              width: w,
              child: Container(decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(9), boxShadow: const [BoxShadow(color: Color(0x14000000), blurRadius: 4, offset: Offset(0, 2))])),
            ),
            Row(children: [
              for (var i = 0; i < labels.length; i++)
                Expanded(
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () {
                      if (i == index) return;
                      HapticFeedback.selectionClick();
                      onChanged(i);
                    },
                    child: Center(child: AnimatedDefaultTextStyle(duration: M.fast, style: ts(13, w: FontWeight.w700, c: i == index ? C.ink : C.muted), child: Text(labels[i]))),
                  ),
                ),
            ]),
          ]);
        }),
      );
}

/// Jump straight to any number instead of swiping through the stack one by one.
Future<void> showNumberPicker(BuildContext context, AppState s, String currentId, ValueChanged<int> onPick) => _sheet(
      context,
      initial: .6,
      (sc) {
        final list = s.visibleLeases;
        return ListView.builder(
          controller: sc,
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 30),
          itemCount: list.length + 1,
          itemBuilder: (context, i) {
            if (i == 0) {
              return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _handle(),
                Padding(padding: const EdgeInsets.fromLTRB(10, 0, 10, 10), child: Text(L('切换号码', 'Switch number'), style: ts(20, w: FontWeight.w800))),
              ]);
            }
            final l = list[i - 1];
            final on = l.id == currentId;
            final msgs = s.messages[l.id] ?? const <Msg>[];
            final last = latestCode(msgs);
            return Press(
              scale: .98,
              onTap: () {
                Navigator.pop(context);
                onPick(i - 1);
              },
              child: Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: on ? const Color(0x0D000000) : Colors.transparent, borderRadius: BorderRadius.circular(16)),
                child: Row(children: [
                  NumberCard(width: 64, face: CardFace(national: l.national, area: l.area, skin: s.skinOf(l), name: '', days: null, services: s.servicesFor(l), issued: l.startedAt.toLocal())),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(formatNational(l.national), style: ts(16, f: F.disp, w: FontWeight.w500)),
                      const SizedBox(height: 2),
                      // What the number is used for is how people tell numbers apart; the default 尾号 name would
                      // only repeat the digits above.
                      Text(
                        [
                          ?s.nickname(l),
                          s.servicesFor(l).isEmpty ? L('还没收过验证码', 'No codes yet') : s.servicesFor(l).map((x) => x.who.label).take(3).join(L('、', ', ')),
                          if (last != null) ago(last.receivedAt.toLocal()),
                        ].join(' · '),
                        style: ts(12.5, w: FontWeight.w500, c: C.muted),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ]),
                  ),
                  if (on) const Icon(Icons.check_rounded, size: 20),
                ]),
              ),
            );
          },
        );
      },
    );
