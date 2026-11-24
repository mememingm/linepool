import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/app_state.dart';
import '../core/digest.dart';
import '../core/models.dart';
import '../core/theme.dart';
import 'messages_sheet.dart' show Segmented;
import 'campaigns.dart';
import 'widgets.dart';
import '../core/i18n.dart';

Future<void> openInvite(BuildContext context, AppState s) {
  HapticFeedback.selectionClick();
  return Navigator.of(context).push(PageRouteBuilder<void>(
    transitionDuration: const Duration(milliseconds: 460),
    reverseTransitionDuration: const Duration(milliseconds: 320),
    pageBuilder: (_, _, _) => InvitePage(state: s),
    transitionsBuilder: (_, a, _, child) => SlideTransition(
      position: Tween(begin: const Offset(0, .08), end: Offset.zero).animate(CurvedAnimation(parent: a, curve: M.ease)),
      child: FadeTransition(opacity: a, child: child),
    ),
  ));
}

/// Entry on 我的.
class InviteBanner extends StatelessWidget {
  const InviteBanner({super.key});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.fromLTRB(18, 16, 14, 16),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(22),
          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF1C2B31), Color(0xFF3B1F1A)]),
        ),
        child: Row(children: [
          Container(width: 42, height: 42, decoration: const BoxDecoration(color: Color(0x26FFFFFF), shape: BoxShape.circle), child: const Icon(Icons.redeem_rounded, color: Color(0xFFFFD27A), size: 22)),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(L('邀请好友，拿消费返利', 'Invite friends, earn rewards'), maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(15.5, w: FontWeight.w800, c: Colors.white)),
              const SizedBox(height: 2),
              Text(L('好友每买一次，你都有一份', 'A share of every purchase they make'), maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(12.5, w: FontWeight.w500, c: const Color(0xB3FFFFFF))),
            ]),
          ),
          const Icon(Icons.chevron_right_rounded, color: Color(0x99FFFFFF)),
        ]),
      );
}

class InvitePage extends StatefulWidget {
  const InvitePage({super.key, required this.state});
  final AppState state;
  @override
  State<InvitePage> createState() => _InvitePageState();
}

class _InvitePageState extends State<InvitePage> {
  Referral? _r;
  String? _err;
  int _tab = 0;
  bool _copied = false;
  final List<RefFriend> _friends = [];
  final List<RefReward> _rewards = [];
  String? _fCur, _rCur;
  bool _fEnd = false, _rEnd = false, _listBusy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _err = null);
    Campaigns.load(widget.state).then((_) {
      if (mounted) setState(() {});
    });
    try {
      final r = await widget.state.api.referral();
      if (!mounted) return;
      setState(() => _r = r);
      _more();
    } catch (e) {
      if (mounted) setState(() => _err = e is ApiError && (e.status == 404 || e.code == 'REFERRAL_DISABLED') ? L('邀请返利暂未开放', 'Invites are not open yet') : errorText(e));
    }
  }

  Future<void> _more() async {
    if (_listBusy) return;
    final friends = _tab == 0;
    if (friends ? _fEnd : _rEnd) return;
    setState(() => _listBusy = true);
    try {
      if (friends) {
        final (items, next) = await widget.state.api.referralFriends(cursor: _fCur);
        _friends.addAll(items);
        _fCur = next;
        _fEnd = next == null;
      } else {
        final (items, next) = await widget.state.api.referralRewards(cursor: _rCur);
        _rewards.addAll(items);
        _rCur = next;
        _rEnd = next == null;
      }
    } catch (_) {
      // The list stays as it is; the header still works.
    } finally {
      if (mounted) setState(() => _listBusy = false);
    }
  }

  String get _link => '${Api.base}/?invite=${_r!.code}';

  void _copy(String text, String toast) {
    Clipboard.setData(ClipboardData(text: text));
    HapticFeedback.mediumImpact();
    setState(() => _copied = true);
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(toast), behavior: SnackBarBehavior.floating, duration: const Duration(seconds: 2)));
    Future.delayed(const Duration(milliseconds: 1600), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    final r = _r;
    return Scaffold(
      backgroundColor: C.bg,
      body: Stack(children: [
        NotificationListener<ScrollNotification>(
          onNotification: (n) {
            if (n.metrics.pixels > n.metrics.maxScrollExtent - 300) _more();
            return false;
          },
          child: ListView(
            physics: const BouncingScrollPhysics(),
            padding: EdgeInsets.fromLTRB(20, top + 8, 20, 40 + MediaQuery.paddingOf(context).bottom),
            children: [
              Row(children: [
                Press(
                  onTap: () => Navigator.pop(context),
                  child: Container(width: 44, height: 44, decoration: const BoxDecoration(color: C.surface, shape: BoxShape.circle), child: const Icon(Icons.arrow_back_rounded, size: 22)),
                ),
                const SizedBox(width: 14),
                Text(L('邀请好友', 'Invite friends'), style: ts(24, w: FontWeight.w800, ls: -.4)),
              ]),
              const SizedBox(height: 20),
              if (_err != null)
                Padding(
                  padding: const EdgeInsets.only(top: 60),
                  child: Center(child: Press(onTap: _load, child: Text(L('$_err · 点这里重试', '$_err · tap to retry'), style: ts(14, w: FontWeight.w600, c: C.red)))),
                )
              else if (r == null)
                const Padding(padding: EdgeInsets.only(top: 80), child: Center(child: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.ink))))
              else ...[
                _hero(r),
                const SizedBox(height: 12),
                Row(children: [
                  Expanded(child: _bigButton(L('复制邀请链接', 'Copy invite link'), Icons.link_rounded, true, () => _copy(L('我在用 OwnLine 收美国手机验证码，用我的链接注册：$_link', 'I get US phone verification codes with OwnLine. Sign up with my link: $_link'), L('邀请链接已复制，发给朋友吧', 'Invite link copied — send it to a friend')))),
                  const SizedBox(width: 10),
                  Expanded(child: _bigButton(L('复制邀请码', 'Copy invite code'), Icons.content_copy_rounded, false, () => _copy(r.code, L('邀请码 ${r.code} 已复制', 'Invite code ${r.code} copied')))),
                ]),
                const SizedBox(height: 22),
                if (Campaigns.inviteBonus case final b?)
                  Container(
                    margin: const EdgeInsets.only(bottom: 14),
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                    decoration: BoxDecoration(color: const Color(0x1A22C55E), borderRadius: BorderRadius.circular(14)),
                    child: Text(
                      L('好友第一次付款开卡后，你得 \$${(b.$1 / 100).toStringAsFixed(b.$1 % 100 == 0 ? 0 : 2)}，好友也得 \$${(b.$2 / 100).toStringAsFixed(b.$2 % 100 == 0 ? 0 : 2)} 赠送金',
                          'When a friend first pays for a number, you get \$${(b.$1 / 100).toStringAsFixed(b.$1 % 100 == 0 ? 0 : 2)} and they get \$${(b.$2 / 100).toStringAsFixed(b.$2 % 100 == 0 ? 0 : 2)} bonus'),
                      style: ts(13.5, w: FontWeight.w700, c: const Color(0xFF15803D)),
                    ),
                  ),
                _stats(r),
                const SizedBox(height: 26),
                Segmented(
                  labels: [L('邀请的好友', 'Friends'), L('返利明细', 'Rewards')],
                  index: _tab,
                  onChanged: (i) {
                    setState(() => _tab = i);
                    _more();
                  },
                ),
                const SizedBox(height: 12),
                ..._list(),
                const SizedBox(height: 26),
                _rules(r),
              ],
            ],
          ),
        ),
        const TopScrim(),
      ]),
    );
  }

  Widget _hero(Referral r) => Container(
        height: 210,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(28),
          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF1C2B31), Color(0xFF121A1D), Color(0xFF3B1F1A)]),
        ),
        clipBehavior: Clip.antiAlias,
        child: Stack(children: [
          // Friend → you: a coin keeps travelling along the line, which is the whole rule in one picture.
          const Positioned.fill(child: _FlowArt()),
          Padding(
            padding: const EdgeInsets.fromLTRB(22, 20, 22, 18),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: r.rate.toDouble()),
                  duration: const Duration(milliseconds: 1100),
                  curve: Curves.easeOutCubic,
                  builder: (_, v, _) => Text('${v.round()}%', style: ts(52, w: FontWeight.w800, c: const Color(0xFFFFD27A), f: F.disp, ls: -1.5, h: 1)),
                ),
                const SizedBox(width: 10),
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Text(L('好友每笔消费\n都返给你', 'Earn on every\nfriend purchase'), style: ts(13, w: FontWeight.w600, c: const Color(0xCCFFFFFF), h: 1.35)),
                ),
              ]),
              const Spacer(),
              Text(L('我的邀请码', 'My invite code'), style: ts(12, w: FontWeight.w600, c: const Color(0x99FFFFFF))),
              const SizedBox(height: 4),
              Press(
                onTap: () => _copy(r.code, L('邀请码 ${r.code} 已复制', 'Invite code ${r.code} copied')),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  RollingText(r.code, style: ts(26, w: FontWeight.w700, c: Colors.white, f: F.mono, ls: 4), delay: const Duration(milliseconds: 300)),
                  const SizedBox(width: 10),
                  AnimatedSwitcher(
                    duration: M.fast,
                    child: Icon(_copied ? Icons.check_rounded : Icons.content_copy_rounded, key: ValueKey(_copied), size: 18, color: _copied ? C.green : const Color(0x99FFFFFF)),
                  ),
                ]),
              ),
            ]),
          ),
        ]),
      );

  Widget _bigButton(String label, IconData icon, bool primary, VoidCallback onTap) => Press(
        onTap: onTap,
        child: Container(
          height: 52,
          decoration: BoxDecoration(color: primary ? C.ink : C.surface, borderRadius: BorderRadius.circular(99)),
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(icon, size: 18, color: primary ? Colors.white : C.ink),
            const SizedBox(width: 6),
            Text(label, style: ts(14.5, w: FontWeight.w800, c: primary ? Colors.white : C.ink)),
          ]),
        ),
      );

  Widget _stats(Referral r) {
    Widget cell(String v, String label) => Expanded(
          child: Column(children: [
            Text(v, style: ts(19, w: FontWeight.w800, ls: -.3)),
            const SizedBox(height: 2),
            Text(label, style: ts(11.5, w: FontWeight.w500, c: C.muted)),
          ]),
        );
    Widget line() => Container(width: 1, height: 28, color: const Color(0x12000000));
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 16),
      decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(22)),
      child: Row(children: [
        cell('${r.invited}', L('已邀请', 'Invited')),
        line(),
        cell('${r.ordered}', L('已下单', 'Ordered')),
        line(),
        cell(usd(r.earned), L('已到账', 'Paid out')),
        line(),
        cell(usd(r.pending), L('待到账', 'Pending')),
      ]),
    );
  }

  List<Widget> _list() {
    final friends = _tab == 0;
    final empty = friends ? _friends.isEmpty : _rewards.isEmpty;
    if (empty) {
      return [
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 28),
          child: Center(
            child: _listBusy
                ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: C.ink))
                : Text(friends ? L('还没有好友。把链接发到群里试试', 'No friends yet. Try sharing the link in a group') : L('好友下单后，返利会出现在这里', 'Rewards show up here after friends buy'), style: ts(13.5, w: FontWeight.w500, c: C.muted)),
          ),
        ),
      ];
    }
    Widget row(IconData icon, Color tint, String title, String sub, String right, String rightSub, Color rc) => Container(
          margin: const EdgeInsets.only(bottom: 8),
          padding: const EdgeInsets.fromLTRB(14, 12, 16, 12),
          decoration: BoxDecoration(color: C.surface, borderRadius: BorderRadius.circular(18)),
          child: Row(children: [
            Container(width: 36, height: 36, decoration: BoxDecoration(color: tint.withValues(alpha: .12), shape: BoxShape.circle), child: Icon(icon, size: 18, color: tint)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: ts(14.5, w: FontWeight.w700), maxLines: 1, overflow: TextOverflow.ellipsis),
                Text(sub, style: ts(12, w: FontWeight.w500, c: C.muted)),
              ]),
            ),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(right, style: ts(15, w: FontWeight.w800, c: rc)),
              Text(rightSub, style: ts(11.5, w: FontWeight.w500, c: C.muted)),
            ]),
          ]),
        );
    if (friends) {
      return [
        for (final f in _friends)
          row(Icons.person_rounded, f.firstOrderAt == null ? C.muted : C.green, f.name, L('${dayLabel(f.joinedAt.toLocal())} 注册', 'Joined ${dayLabel(f.joinedAt.toLocal())}'), f.earned > 0 ? '+${usd(f.earned)}' : '—',
              f.firstOrderAt == null ? L('还没下单', 'No orders yet') : L('已消费 ${usd(f.spent)}', 'Spent ${usd(f.spent)}'), f.earned > 0 ? C.green : C.muted),
      ];
    }
    return [
      for (final w in _rewards)
        row(
          w.status == 'REVOKED' ? Icons.undo_rounded : Icons.redeem_rounded,
          w.status == 'GRANTED' ? C.green : w.status == 'PENDING' ? const Color(0xFFD97706) : C.muted,
          L('${w.friend} 消费 ${usd(w.orderPoints)}', '${w.friend} spent ${usd(w.orderPoints)}'),
          '${dayLabel(w.createdAt.toLocal())} ${clock(w.createdAt.toLocal())}',
          '${w.status == 'REVOKED' ? '' : '+'}${usd(w.points)}',
          switch (w.status) { 'GRANTED' => L('已到账', 'Paid out'), 'PENDING' => L('待到账', 'Pending'), _ => L('已撤销', 'Revoked') },
          w.status == 'GRANTED' ? C.green : C.muted,
        ),
    ];
  }

  Widget _rules(Referral r) {
    Widget step(String n, String title, String body) => Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(width: 26, height: 26, alignment: Alignment.center, decoration: const BoxDecoration(color: C.ink, shape: BoxShape.circle), child: Text(n, style: ts(12.5, w: FontWeight.w800, c: Colors.white))),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: ts(14.5, w: FontWeight.w800)),
                const SizedBox(height: 2),
                Text(body, style: ts(13, w: FontWeight.w500, c: C.muted, h: 1.5)),
              ]),
            ),
          ]),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(L('怎么算', 'How it works'), style: ts(16, w: FontWeight.w800)),
      const SizedBox(height: 12),
      step('1', L('发出链接或邀请码', 'Share your link or code'), L('朋友打开你的链接注册，或者在 App 注册时填你的邀请码，就绑定到你名下。', 'When a friend signs up through your link, or enters your code when registering in the app, they are linked to you.')),
      step('2', L('好友消费', 'Your friend buys'), L('好友开卡、续费，每笔成功的订单都算；用赠送金付的部分不算。', 'Every successful new number or renewal counts; the part paid with bonus credit does not.')),
      step('3', L('返利到账', 'You get paid'), L('你得到实付金额 ${r.rate}% 的赠送金，${r.settleDays > 0 ? '订单完成 ${r.settleDays} 天后' : '订单完成后'}自动到账${r.rewardDays != null ? '。每位好友注册后 ${r.rewardDays} 天内的消费都算' : ''}。',
          'You get ${r.rate}% of what they paid as bonus credit, added ${r.settleDays > 0 ? '${r.settleDays} days after the order completes' : 'once the order completes'}${r.rewardDays != null ? '. Purchases in each new friend’s first ${r.rewardDays} days count' : ''}.')),
      Text(L('不能邀请自己，只返一级；已经下过单的老账号不能再绑定。订单退回时返利会撤销。返利只能在本站消费，不能提现。', 'You can\'t invite yourself, rewards are one level only, and accounts that have already ordered can\'t be linked. Refunded orders revoke their reward. Rewards are spent here and can\'t be withdrawn.'), style: ts(12, w: FontWeight.w500, c: C.muted, h: 1.55)),
    ]);
  }
}

/// Two dots (friend, you) and a coin running from one to the other, forever.
class _FlowArt extends StatefulWidget {
  const _FlowArt();
  @override
  State<_FlowArt> createState() => _FlowArtState();
}

class _FlowArtState extends State<_FlowArt> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => IgnorePointer(child: CustomPaint(painter: _FlowPainter(_c)));
}

class _FlowPainter extends CustomPainter {
  _FlowPainter(this.a) : super(repaint: a);
  final Animation<double> a;
  @override
  void paint(Canvas c, Size s) {
    final from = Offset(s.width * .7, s.height * .62), to = Offset(s.width * .88, s.height * .26);
    final ctrl = Offset(s.width * .92, s.height * .76);
    final path = Path()
      ..moveTo(from.dx, from.dy)
      ..quadraticBezierTo(ctrl.dx, ctrl.dy, to.dx, to.dy);
    final dash = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.4
      ..color = const Color(0x40FFFFFF);
    final m = path.computeMetrics().first;
    for (var d = 0.0; d < m.length; d += 9) {
      c.drawPath(m.extractPath(d, d + 4), dash);
    }
    void node(Offset o, String label, Color col, double pulse) {
      c.drawCircle(o, 22 + pulse * 10, Paint()..color = col.withValues(alpha: .18 * (1 - pulse)));
      c.drawCircle(o, 18, Paint()..color = col.withValues(alpha: .22));
      final tp = TextPainter(text: TextSpan(text: label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: col)), textDirection: TextDirection.ltr)..layout();
      tp.paint(c, o - Offset(tp.width / 2, tp.height / 2));
    }

    final t = a.value;
    final travel = Curves.easeInOutCubic.transform((t / .7).clamp(0.0, 1.0));
    final arrive = t > .7 ? (t - .7) / .3 : 0.0;
    node(from, L('好友', 'Friend'), const Color(0xFFB7CBE4), 0);
    node(to, L('你', 'You'), const Color(0xFFFFD27A), arrive);
    if (t < .72) {
      final pos = m.getTangentForOffset(m.length * travel)!.position;
      c.drawCircle(pos, 10, Paint()..color = const Color(0x66FFD27A)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 6));
      c.drawCircle(pos, 6.5, Paint()..color = const Color(0xFFFFD27A));
      final tp = TextPainter(text: const TextSpan(text: r'$', style: TextStyle(fontSize: 8.5, fontWeight: FontWeight.w900, color: Color(0xFF6E4A08))), textDirection: TextDirection.ltr)..layout();
      tp.paint(c, pos - Offset(tp.width / 2, tp.height / 2));
    } else {
      // Sparkle where the coin lands.
      final k = 4 + arrive * 10;
      final p = Paint()
        ..color = Color.fromRGBO(255, 210, 122, 1 - arrive)
        ..strokeWidth = 1.4;
      for (var i = 0; i < 6; i++) {
        final ang = i * math.pi / 3;
        c.drawLine(to + Offset(math.cos(ang), math.sin(ang)) * (20 + k * .4), to + Offset(math.cos(ang), math.sin(ang)) * (20 + k), p);
      }
    }
  }

  @override
  bool shouldRepaint(_FlowPainter old) => false;
}
