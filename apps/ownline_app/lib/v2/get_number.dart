import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/models.dart';
import 'kit.dart';
import 'tokens.dart';

/// 获取号码: choose how long, optionally an area, pay. Sold-out lengths are greyed and never preselected.
/// Payment is NOT wired in the v2 preview yet (the real app's purchase keeps a crash-safe attempt record that has to
/// be carried over as-is and tested with a real order) — the button says so.
class GetNumberV2 extends StatefulWidget {
  const GetNumberV2({super.key, required this.state, required this.active});
  final AppState state;
  final bool active;
  @override
  State<GetNumberV2> createState() => _GetNumberV2State();
}

class _GetNumberV2State extends State<GetNumberV2> {
  TierStock? _stock;
  List<AreaStock> _areas = [];
  String? _area;
  int? _sel;
  String? _err;

  @override
  void didUpdateWidget(GetNumberV2 old) {
    super.didUpdateWidget(old);
    if (widget.active && !old.active) _load();
  }

  @override
  void initState() {
    super.initState();
    if (widget.active) _load();
  }

  Future<void> _load() async {
    try {
      final r = await Future.wait([widget.state.api.tiers(area: _area), if (_areas.isEmpty) widget.state.api.areas()]);
      if (!mounted) return;
      setState(() {
        _stock = r[0] as TierStock;
        if (r.length > 1) _areas = (r[1] as List<AreaStock>).where((a) => a.available > 0).toList();
        final tiers = _stock!.tiers;
        if (_sel == null || _sel! >= tiers.length || tiers[_sel!].available == 0) {
          final i = tiers.indexWhere((t) => t.available > 0);
          _sel = i < 0 ? null : i;
        }
        _err = null;
      });
    } catch (e) {
      if (mounted) setState(() => _err = errorText(e));
    }
  }

  void _pickArea() {
    showVSheet<void>(
      context,
      title: L('区号', 'Area code'),
      builder: (ctx) => ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(S.side, 0, S.side, S.x6),
        children: [
          VGroup(children: [
            VRow(
              title: Text(L('任意', 'Any'), style: _area == null ? T.body.b.c(V.accent) : T.body),
              chevron: false,
              onTap: () => _setArea(ctx, null),
            ),
            for (final a in _areas)
              VRow(
                title: Text(a.code, style: _area == a.code ? T.body.b.c(V.accent) : T.body),
                sub: Text([a.city, a.state].where((x) => x.isNotEmpty).join(', ')),
                trailing: Text(L('${a.available} 个', '${a.available}')),
                chevron: false,
                onTap: () => _setArea(ctx, a.code),
              ),
          ]),
        ],
      ),
    );
  }

  void _setArea(BuildContext ctx, String? code) {
    Hx.select();
    Navigator.pop(ctx);
    setState(() => _area = code);
    _load();
  }

  @override
  Widget build(BuildContext context) {
    final pad = MediaQuery.paddingOf(context);
    final tiers = _stock?.tiers ?? const <Tier>[];
    final t = _sel == null || _sel! >= tiers.length ? null : tiers[_sel!];
    return ListenableBuilder(
      listenable: widget.state,
      builder: (context, _) {
        final balance = widget.state.user?.pointsBalance ?? 0;
        // No page title (the tab bar already says 获取) and no button pinned over the tab bar: the pay button sits in
        // the flow, right under the choices it pays for (user 2026-11-24).
        return ListView(
          physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
          padding: EdgeInsets.fromLTRB(S.side, pad.top + S.x8, S.side, pad.bottom + 120),
          children: [
            Padding(padding: const EdgeInsets.fromLTRB(S.x1, 0, 0, S.x2), child: Text(L('用多久', 'How long'), style: T.cap.c(V.ink3))),
            if (_stock == null && _err == null)
              const VCard(padding: EdgeInsets.all(S.x8), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 1.5, color: V.ink3))))
            else if (tiers.isNotEmpty)
              VGroup(children: [
                for (var i = 0; i < tiers.length; i++) _tierRow(i, tiers[i]),
              ]),
            if (_err != null) Padding(padding: const EdgeInsets.only(top: S.x3), child: Text(_err!, style: T.cap.c(V.red))),
            const SizedBox(height: S.x3),
            VGroup(children: [
              VRow(title: Text(L('区号', 'Area code')), trailing: Text(_area ?? L('任意', 'Any')), onTap: _areas.isEmpty ? null : _pickArea),
            ]),
            if (_stock?.monthly != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(S.x1, S.x3, 0, 0),
                child: Text(L('到期后可续费 ${usd(_stock!.monthly!)} / 30 天，不续不扣钱。', 'Renew for ${usd(_stock!.monthly!)} / 30 days after it ends — nothing is charged if you don\'t.'), style: T.cap.c(V.ink3)),
              ),
            const SizedBox(height: S.x8),
            PrimaryButton(t == null ? L('暂时没有可买的号码', 'Nothing in stock') : L('支付 ${usd(t.points)}', 'Pay ${usd(t.points)}')),
            const SizedBox(height: S.x3),
            Center(child: Text(L('余额 ${usd(balance)} · 新版还没接上购买', 'Balance ${usd(balance)} · buying not wired yet'), style: T.cap.c(V.ink3))),
          ],
        );
      },
    );
  }

  Widget _tierRow(int i, Tier t) {
    final out = t.available == 0;
    final on = i == _sel;
    return Pressable(
      onTap: out
          ? null
          : () {
              Hx.select();
              setState(() => _sel = i);
            },
      child: Opacity(
        opacity: out ? .5 : 1,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: S.x4, vertical: 14),
          child: Row(children: [
            AnimatedContainer(
              duration: Mo.base,
              curve: Mo.spring,
              width: 18,
              height: 18,
              decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: on ? V.accent : V.ink3, width: on ? 5 : 1.5)),
            ),
            const SizedBox(width: S.x3),
            Expanded(child: Text(L('${t.minDays}–${t.maxDays} 天', '${t.minDays}–${t.maxDays} days'), style: on ? T.body.b : T.body)),
            Text(out ? L('暂时没有', 'Sold out') : usd(t.points), style: out ? T.cap.c(V.ink3) : (on ? T.body.b : T.body)),
          ]),
        ),
      ),
    );
  }
}
