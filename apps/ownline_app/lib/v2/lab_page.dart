import 'package:material_ui/material_ui.dart';

import '../core/app_state.dart';
import '../core/models.dart';
import 'code_slots.dart';
import 'copy_number.dart';
import 'got_number.dart';
import '../core/i18n.dart';
import 'kit.dart';
import 'lab.dart';
import 'tokens.dart';

/// 细节实验室 (hidden: long-press the number at the top of the inbox). Try each candidate on the phone, keep the one
/// that feels right; the chosen values are written into the tokens afterwards.
class LabPage extends StatefulWidget {
  const LabPage({super.key, required this.state, required this.lease});
  final AppState state;
  final Lease lease;
  @override
  State<LabPage> createState() => _LabPageState();
}

class _LabPageState extends State<LabPage> {
  int _play = 0;
  String _code = '482917';

  void _replay() {
    const codes = ['482917', '730264', '159083', '6624'];
    setState(() {
      _code = codes[(_play + 1) % codes.length];
      _play++;
    });
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top;
    return Scaffold(
      backgroundColor: V.bg,
      body: ListenableBuilder(
        listenable: Lab.any,
        builder: (context, _) => ListView(
          padding: EdgeInsets.fromLTRB(S.side, top + S.x4, S.side, S.x12),
          children: [
            Row(children: [
              Expanded(child: Text('细节实验室', style: T.title)),
              Pressable(onTap: () => Navigator.pop(context), radius: R.full, child: const Padding(padding: EdgeInsets.all(S.x2), child: VIcon(VI.close))),
            ]),
            Text('每一项都在手机上点一点，留下感觉对的那个。', style: T.cap),
            const SizedBox(height: S.x6),
            VCard(
              padding: const EdgeInsets.all(S.x4),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Telegram', style: T.body.b),
                const SizedBox(height: S.x1),
                CodeSlots(code: _code, play: _play),
                const SizedBox(height: S.x4),
                SecondaryButton('再来一条验证码', onTap: _replay),
              ]),
            ),
            _choice('验证码怎么落下', ['落入', '翻滚', '淡入'], Lab.arriveStyle.value, (i) => Lab.arriveStyle.value = i),
            _choice('落下用多久', [for (final ms in Lab.arriveOptions) '$ms ms'], Lab.arriveOptions.indexOf(Lab.arriveMs.value), (i) => Lab.arriveMs.value = Lab.arriveOptions[i]),
            const SizedBox(height: S.x6),
            VCard(
              padding: const EdgeInsets.all(S.x4),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('点一下号码或上面的验证码试复制', style: T.cap),
                const SizedBox(height: S.x2),
                CopyNumber(widget.lease.number),
              ]),
            ),
            _choice('复制时的震动', ['不震', '轻', '中'], Lab.copyHaptic.value, (i) => Lab.copyHaptic.value = i),
            const SizedBox(height: S.x6),
            _choice('按下去缩多少', ['不缩', '一点', '中', '多'], Lab.pressOptions.indexOf(Lab.pressScale.value), (i) => Lab.pressScale.value = Lab.pressOptions[i]),
            _choice('所有动效的幅度', ['原来', '+25%', '+50%'], Lab.ampOptions.indexOf(Lab.amp.value), (i) => Lab.amp.value = Lab.ampOptions[i]),
            const SizedBox(height: S.x3),
            PrimaryButton('按住我试试', onTap: () {}),
            const SizedBox(height: S.x6),
            _choice('号码到手的效果（等大家投票）', ['打印回执', '开卡包'], Lab.gotStyle.value, (i) => Lab.gotStyle.value = i),
            const SizedBox(height: S.x3),
            SecondaryButton('预览号码到手', onTap: () => showGotNumber(context, e164: widget.lease.number, detail: L('${widget.lease.daysLeft} 天 · 区号 ${widget.lease.area}', '${widget.lease.daysLeft} days · area ${widget.lease.area}'))),
            const SizedBox(height: S.x6),
            SecondaryButton('在收件箱演示一条验证码', onTap: () {
              Navigator.pop(context);
              widget.state.demoArrival(widget.lease);
            }),
          ],
        ),
      ),
    );
  }

  Widget _choice(String label, List<String> options, int selected, ValueChanged<int> pick) => Padding(
        padding: const EdgeInsets.only(top: S.x4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: T.cap.c(V.ink3)),
          const SizedBox(height: S.x2),
          Container(
            padding: const EdgeInsets.all(S.x1),
            decoration: BoxDecoration(color: V.surface, borderRadius: BorderRadius.circular(R.full)),
            child: Row(children: [
              for (var i = 0; i < options.length; i++)
                Expanded(
                  child: Pressable(
                    radius: R.full,
                    haptic: true,
                    onTap: () => pick(i),
                    child: AnimatedContainer(
                      duration: Mo.base,
                      curve: Mo.out,
                      height: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(color: i == selected ? V.ink : V.clear, borderRadius: BorderRadius.circular(R.full)),
                      child: Text(options[i], style: T.cap.c(i == selected ? V.onInk : V.ink2)),
                    ),
                  ),
                ),
            ]),
          ),
        ]),
      );
}
