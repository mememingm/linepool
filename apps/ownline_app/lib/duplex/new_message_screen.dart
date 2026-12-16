import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import 'chat_screen.dart';
import 'dx_api.dart';
import 'motion.dart';
import 'send_fx.dart';
import 'sheets.dart';
import 'sky.dart';
import 'store.dart';
import 'tokens.dart';

/// 120Hz non-overlapping staggered cross-dissolve route for New Message compose (0 RT at steady state).
class DxCreamFanRoute<T> extends PageRoute<T> {
  DxCreamFanRoute({required this.builder, required this.origin, required this.mistColor});
  final WidgetBuilder builder;
  final Offset origin;
  final Color mistColor;

  @override Duration get transitionDuration => const Duration(milliseconds: 230);
  @override Duration get reverseTransitionDuration => const Duration(milliseconds: 185);
  @override bool get opaque => true;
  @override bool get barrierDismissible => false;
  @override Color? get barrierColor => null;
  @override String? get barrierLabel => null;
  @override bool get maintainState => true;
  @override bool canTransitionTo(TransitionRoute<dynamic> nextRoute) => nextRoute is PageRoute;

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation) => builder(context);

  @override
  Widget buildTransitions(BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) =>
      DxSkyTransitionGate(
        animation: animation,
        child: AnimatedBuilder(
          animation: Listenable.merge([animation, secondaryAnimation]),
          child: RepaintBoundary(child: child),
          builder: (_, cached) {
            final a = animation.value, sec = secondaryAnimation.value;
            final hidden = sec >= 0.995;
            final inC = a >= 0.999 ? 1.0 : DxM.decel.transform(a);
            final outC = sec <= 0.001 ? 0.0 : DxM.decel.transform(sec);
            final op = a >= 0.999 ? 1.0 : Curves.easeOut.transform((a / 0.55).clamp(0.0, 1.0));
            final dy = (1.0 - inC) * 0.045;
            final sc = 1.0 - 0.04 * outC;
            return Offstage(
              offstage: hidden,
              child: IgnorePointer(
                ignoring: sec > 0.001,
                child: TickerMode(
                  enabled: !hidden,
                  child: FractionalTranslation(
                    translation: Offset(0, dy),
                    child: Transform.scale(
                      scale: sc,
                      alignment: Alignment.center,
                      child: Opacity(opacity: op, child: cached!),
                    ),
                  ),
                ),
              ),
            );
          },
        ),
      );
}

/// Dedicated full-screen New Message page supporting SMS, MMS image attachment, and AI drafting.
class DxNewMessageScreen extends StatefulWidget {
  const DxNewMessageScreen({super.key, required this.store, required this.onThreadCreated});
  final DxStore store;
  final ValueChanged<DxThread> onThreadCreated;
  @override
  State<DxNewMessageScreen> createState() => _DxNewMessageScreenState();
}

class _DxNewMessageScreenState extends State<DxNewMessageScreen> {
  late final String? _leaseId = widget.store.activeLineOrNull?.id;
  late final String? _toDraftKey = _leaseId == null ? null : 'compose_to:$_leaseId';
  late final String? _bodyDraftKey = _leaseId == null ? null : 'compose_body:$_leaseId';
  final _toCtrl = TextEditingController(), _bodyCtrl = TextEditingController();
  final _toFocus = FocusNode(), _bodyFocus = FocusNode();
  final _sendBtnCtrl = DxSendButtonController();
  Animation<double>? _routeAnim;
  bool _focusRequested = false;

  // Staged MMS photo state
  Uint8List? _stagedPhotoBytes;
  String? _stagedPhotoName, _stagedPhotoType, _stagedPhotoBase64;
  bool _sendingMms = false;

  @override
  void initState() {
    super.initState();
    if (_toDraftKey != null) {
      final savedTo = widget.store.draftForKey(_toDraftKey);
      if (savedTo != null && savedTo.trim().isNotEmpty) {
        _toCtrl.text = savedTo;
        _toCtrl.selection = TextSelection.collapsed(offset: savedTo.length);
      }
    }
    if (_bodyDraftKey != null) {
      final savedBody = widget.store.draftForKey(_bodyDraftKey);
      if (savedBody != null && savedBody.trim().isNotEmpty) {
        _bodyCtrl.text = savedBody;
        _bodyCtrl.selection = TextSelection.collapsed(offset: savedBody.length);
      }
    }
    _toCtrl.addListener(_onDraftChanged);
    _bodyCtrl.addListener(_onDraftChanged);
  }

  void _onDraftChanged() {
    if (_toDraftKey != null) widget.store.saveDraft(_toDraftKey, _toCtrl.text, notifyInbox: false);
    if (_bodyDraftKey != null) widget.store.saveDraft(_bodyDraftKey, _bodyCtrl.text, notifyInbox: false);
  }

  void _clearComposeDrafts() {
    if (_toDraftKey != null) widget.store.clearDraft(_toDraftKey, notifyInbox: false);
    if (_bodyDraftKey != null) widget.store.clearDraft(_bodyDraftKey, notifyInbox: false);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_routeAnim != null) return;
    final anim = _routeAnim = ModalRoute.of(context)?.animation;
    if (anim == null || anim.status == AnimationStatus.completed) {
      _requestInitialFocus();
    } else {
      anim.addStatusListener(_onRouteStatus);
    }
  }

  void _onRouteStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed) {
      _routeAnim?.removeStatusListener(_onRouteStatus);
      _requestInitialFocus();
    }
  }

  void _requestInitialFocus() {
    if (_focusRequested || !mounted) return;
    _focusRequested = true;
    Future<void>.delayed(const Duration(milliseconds: 50), () {
      if (!mounted) return;
      (_toCtrl.text.trim().isNotEmpty ? _bodyFocus : _toFocus).requestFocus();
    });
  }

  @override
  void dispose() {
    _routeAnim?.removeStatusListener(_onRouteStatus);
    _toCtrl.removeListener(_onDraftChanged);
    _bodyCtrl.removeListener(_onDraftChanged);
    _sendBtnCtrl.dispose(); _toCtrl.dispose(); _bodyCtrl.dispose(); _toFocus.dispose(); _bodyFocus.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    if (_sendingMms) return;
    HapticFeedback.selectionClick();
    final res = await Native.pickImage();
    if (!mounted || res == null) return;
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    setState(() {
      _stagedPhotoName = (res['fileName'] as String?) ?? 'photo.jpg';
      _stagedPhotoType = (res['contentType'] as String?) ?? 'image/jpeg';
      _stagedPhotoBase64 = b64;
      _stagedPhotoBytes = base64Decode(b64);
    });
  }

  void _clearPhoto() {
    if (_sendingMms) return;
    setState(() {
      _stagedPhotoBytes = null;
      _stagedPhotoName = null;
      _stagedPhotoType = null;
      _stagedPhotoBase64 = null;
    });
  }

  Future<void> _openAiDraft(DxColors c) async {
    if (_sendingMms) return;
    HapticFeedback.selectionClick();
    FocusManager.instance.primaryFocus?.unfocus();
    final draft = await showDxFastSheet<String>(
      context: context,
      barrierColor: c.scrim,
      builder: (_) => _DxComposeAiSheet(store: widget.store, peerHint: _toCtrl.text.trim(), leaseId: _leaseId, colors: c),
    );
    if (!mounted || draft == null || draft.trim().isEmpty) return;
    _bodyCtrl.text = draft.trim();
    _bodyCtrl.selection = TextSelection.collapsed(offset: _bodyCtrl.text.length);
    _bodyFocus.requestFocus();
  }

  Future<void> _send() async {
    if (_sendingMms) return;
    final text = _bodyCtrl.text.trim();
    final hasPhoto = _stagedPhotoBase64 != null;
    if (text.isEmpty && !hasPhoto) {
      HapticFeedback.selectionClick();
      _bodyFocus.requestFocus();
      return;
    }

    if (hasPhoto) {
      final th = widget.store.ensureThread(_toCtrl.text.trim(), leaseId: _leaseId, onError: (e) { if (mounted) DxToast.show(e); });
      if (th == null) return;
      final b64 = _stagedPhotoBase64!, bytes = _stagedPhotoBytes;
      final name = _stagedPhotoName ?? 'photo.jpg', type = _stagedPhotoType ?? 'image/jpeg';
      HapticFeedback.lightImpact();
      _sendBtnCtrl.launch();
      DxSkyEngine.instance.nudgeBreeze(const Offset(0.0, -0.26));
      setState(() => _sendingMms = true);
      try {
        final uploaded = await widget.store.uploadMmsMedia(leaseId: th.leaseId, fileName: name, contentType: type, dataBase64: b64);
        if (bytes != null) widget.store.api.cacheMediaBytes(uploaded.url, bytes);
        if (!mounted) return;
        await widget.store.sendMmsMessage(
          th,
          content: text,
          mediaType: 'image_text',
          mediaUrls: [uploaded.url],
          mediaLabel: name,
          onError: (e) { if (mounted) DxToast.show(e); },
        );
        if (!mounted) return;
        _clearComposeDrafts();
        FocusManager.instance.primaryFocus?.unfocus();
        Navigator.of(context).pushReplacement(
          DxZoomRoute<void>(backdropColor: widget.store.skyPalette.top, builder: (_) => DxChatScreen(store: widget.store, thread: th)),
        );
      } catch (e) {
        if (mounted) {
          setState(() => _sendingMms = false);
          DxToast.show(dxErrorText(e, zh: widget.store.zh));
        }
      }
      return;
    }

    HapticFeedback.lightImpact();
    _sendBtnCtrl.launch();
    DxSkyEngine.instance.nudgeBreeze(const Offset(0.0, -0.26));
    final th = widget.store.createThread(_toCtrl.text.trim(), text, leaseId: _leaseId, onError: (e) { if (mounted) DxToast.show(e); });
    if (th == null) return;
    _clearComposeDrafts();
    FocusManager.instance.primaryFocus?.unfocus();
    Navigator.of(context).pushReplacement(
      DxZoomRoute<void>(backdropColor: widget.store.skyPalette.top, builder: (_) => DxChatScreen(store: widget.store, thread: th)),
    );
  }

  BoxDecoration _pill(Color bg, [Color? rim]) =>
      BoxDecoration(color: bg, borderRadius: BorderRadius.circular(DxRadius.pill), border: rim == null ? null : Border.all(color: rim));

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store.inboxVersion,
      builder: (context, _) {
        final s = widget.store, c = DxColors.of(s.skyPalette.isLightUi), l = s.l, line = _leaseId == null ? null : s.lineForLease(_leaseId);
        if (line == null) return const SizedBox.shrink();
        final recentPeers = [for (final th in line.threads.where((t) => !t.stopped && t.canReply).take(4)) (th.name(s.zh), th.displayPeer)];

        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: c.isLight ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
          child: Scaffold(
            resizeToAvoidBottomInset: false,
            backgroundColor: c.pageBg,
            body: Stack(children: [
              SafeArea(
                bottom: false,
                child: Column(children: [
                  SizedBox(
                    height: 52,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      child: Stack(alignment: Alignment.center, children: [
                        Align(
                          alignment: Alignment.centerLeft,
                          child: DxPress(
                            scale: 0.90,
                            onTap: _sendingMms ? null : () { HapticFeedback.selectionClick(); FocusManager.instance.primaryFocus?.unfocus(); Navigator.pop(context); },
                            child: SizedBox(width: 44, height: 44, child: Center(child: Icon(Icons.chevron_left_rounded, size: 26, color: c.ink))),
                          ),
                        ),
                        Text(l.composeTitle, style: DxType.title(c.ink)),
                        Align(
                          alignment: Alignment.centerRight,
                          child: Padding(
                            padding: const EdgeInsets.only(right: 10),
                            child: Container(
                              height: 30, padding: const EdgeInsets.symmetric(horizontal: 10), decoration: _pill(c.field),
                              child: Row(mainAxisSize: MainAxisSize.min, children: [
                                Container(width: 6, height: 6, decoration: BoxDecoration(color: line.isExpiring ? c.amber : c.green, shape: BoxShape.circle)),
                                const SizedBox(width: 6), Text(line.tail, style: DxType.meta(c.inkSoft, semi: true, mono: true)),
                              ]),
                            ),
                          ),
                        ),
                      ]),
                    ),
                  ),
                  Expanded(
                    child: ListView(
                      physics: const BouncingScrollPhysics(), padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(left: 4, bottom: 8),
                          child: Text('${l.via} ${line.full}', style: DxType.meta(c.inkMuted, mono: true)),
                        ),
                        dxManusCard(
                          c,
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                            child: Row(children: [
                              Text(s.zh ? '收件人' : 'To', style: DxType.sub(c.inkMuted, semi: true)), const SizedBox(width: 12),
                              Expanded(
                                child: TextField(
                                  controller: _toCtrl, focusNode: _toFocus, keyboardType: TextInputType.phone,
                                  textInputAction: TextInputAction.next, onSubmitted: (_) => _bodyFocus.requestFocus(),
                                  style: DxType.body(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono', fontFeatures: const [FontFeature.tabularFigures()]),
                                  decoration: InputDecoration(
                                    hintText: '+1 (415) 555-0100', hintStyle: DxType.sub(c.inkFaint).copyWith(fontFamily: 'JetBrainsMono'),
                                    border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero,
                                  ),
                                ),
                              ),
                            ]),
                          ),
                        ),
                        if (recentPeers.isNotEmpty) ...[
                          const SizedBox(height: 18),
                          Padding(padding: const EdgeInsets.only(left: 4, bottom: 8), child: Text(s.zh ? '最近往来' : 'Recent', style: DxType.meta(c.inkMuted, semi: true))),
                          Wrap(spacing: 8, runSpacing: 8, children: [
                            for (final item in recentPeers)
                              DxPress(
                                onTap: () { HapticFeedback.selectionClick(); _toCtrl.text = item.$2; _bodyFocus.requestFocus(); },
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 8), decoration: dxBox(c.card, r: 12),
                                  child: Text(item.$1, style: DxType.meta(c.inkSoft, semi: true)),
                                ),
                              ),
                          ]),
                        ],
                      ],
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                    child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      if (_stagedPhotoBytes != null)
                        Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
                          decoration: dxBox(c.card, r: 14),
                          child: Row(children: [
                            ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(_stagedPhotoBytes!, width: 44, height: 44, fit: BoxFit.cover)),
                            const SizedBox(width: 10),
                            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text(_stagedPhotoName ?? 'photo.jpg', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, semi: true)),
                              const SizedBox(height: 2),
                              Text(
                                _sendingMms
                                    ? (s.zh ? '正在上传图片并发送彩信…' : 'Uploading & sending MMS…')
                                    : '${(_stagedPhotoBytes!.length / 1024).toStringAsFixed(0)} KB · ${s.zh ? '可直接发图或附带文字' : 'Ready as MMS'}',
                                style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                              ),
                            ])),
                            if (_sendingMms)
                              SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: c.ink))
                            else
                              DxPress(
                                scale: 0.90, onTap: _clearPhoto,
                                child: Container(width: 28, height: 28, alignment: Alignment.center, decoration: dxBox(c.field, circle: true), child: Icon(Icons.close_rounded, size: 15, color: c.inkMuted)),
                              ),
                          ]),
                        ),
                      Align(
                        alignment: Alignment.centerRight,
                        child: ValueListenableBuilder<TextEditingValue>(
                          valueListenable: _bodyCtrl,
                          builder: (_, val, _) {
                            final seg = smsSegmentInfo(val.text);
                            final fix = dxCheckSmartPunctuation(val.text);
                            final showRow = seg.showMeter || fix != null;
                            return Padding(
                              padding: EdgeInsets.only(right: 6, bottom: showRow ? 6 : 0),
                              child: AnimatedSize(
                                duration: const Duration(milliseconds: 160), curve: DxM.smooth, alignment: Alignment.bottomRight,
                                child: showRow
                                    ? Wrap(
                                        spacing: 6,
                                        runSpacing: 6,
                                        alignment: WrapAlignment.end,
                                        crossAxisAlignment: WrapCrossAlignment.center,
                                        children: [
                                          if (fix != null)
                                            DxSmartPunctuationPill(
                                              fix: fix,
                                              colors: c,
                                              zh: s.zh,
                                              onApply: (cleaned) {
                                                _bodyCtrl.value = TextEditingValue(
                                                  text: cleaned,
                                                  selection: TextSelection.collapsed(offset: cleaned.length),
                                                );
                                              },
                                            ),
                                          if (seg.showMeter) DxSegmentMeterPill(info: seg, colors: c, l: l),
                                        ],
                                      )
                                    : const SizedBox.shrink(),
                              ),
                            );
                          },
                        ),
                      ),
                      Container(
                        height: 52, padding: const EdgeInsets.fromLTRB(8, 4, 5, 4), decoration: _pill(c.card),
                        child: Row(children: [
                          DxPress(
                            scale: 0.90, onTap: _sendingMms ? null : _pickPhoto,
                            child: Container(
                              width: 38, height: 38, alignment: Alignment.center,
                              decoration: dxBox(_stagedPhotoBytes != null ? c.focalBg : c.field, circle: true),
                              child: Icon(Icons.add_photo_alternate_outlined, size: 19, color: _stagedPhotoBytes != null ? c.focalInk : c.inkSoft),
                            ),
                          ),
                          const SizedBox(width: 6),
                          DxPress(
                            scale: 0.90, onTap: _sendingMms ? null : () => _openAiDraft(c),
                            child: Container(
                              width: 38, height: 38, alignment: Alignment.center,
                              decoration: dxBox(c.field, circle: true),
                              child: Icon(Icons.auto_awesome_rounded, size: 18, color: c.inkSoft),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: TextField(
                              controller: _bodyCtrl, focusNode: _bodyFocus, style: DxType.body(c.ink),
                              textInputAction: TextInputAction.send, onSubmitted: (_) => _send(),
                              decoration: InputDecoration(
                                hintText: _stagedPhotoBytes != null
                                    ? (s.zh ? '添加彩信文字说明（选填）…' : 'Add caption (optional)…')
                                    : (s.zh ? '输入短信内容…' : 'Write a message…'),
                                hintStyle: DxType.body(c.inkFaint),
                                border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          ValueListenableBuilder<TextEditingValue>(
                            valueListenable: _bodyCtrl,
                            builder: (_, val, _) => DxSkywardSendButton(
                              hasText: val.text.trim().isNotEmpty || _stagedPhotoBytes != null,
                              alwaysSendIcon: true,
                              segmentInfo: smsSegmentInfo(val.text), colors: c, controller: _sendBtnCtrl, onSend: _send,
                            ),
                          ),
                        ]),
                      ),
                    ]),
                  ),
                  DxKeyboardSpacer(minBottom: MediaQuery.viewPaddingOf(context).bottom),
                ]),
              ),
              DxToastView(colors: c, topOffset: 56),
            ]),
          ),
        );
      },
    );
  }
}

class _DxComposeAiSheet extends StatefulWidget {
  const _DxComposeAiSheet({required this.store, required this.peerHint, required this.leaseId, required this.colors});
  final DxStore store;
  final String peerHint;
  final String? leaseId;
  final DxColors colors;
  @override State<_DxComposeAiSheet> createState() => _DxComposeAiSheetState();
}

class _DxComposeAiSheetState extends State<_DxComposeAiSheet> {
  final _intentCtrl = TextEditingController();
  String _tone = 'NATURAL';
  bool _busy = false;
  String? _error;
  DxCopilotDraftDto? _draft;

  @override void dispose() { _intentCtrl.dispose(); super.dispose(); }

  Future<void> _generate() async {
    final intent = _intentCtrl.text.trim();
    if (intent.isEmpty || _busy) return;
    FocusScope.of(context).unfocus();
    HapticFeedback.selectionClick();
    setState(() { _busy = true; _error = null; });
    try {
      final res = await widget.store.draftForPeer(widget.peerHint, leaseId: widget.leaseId, intentZh: intent, tone: _tone);
      if (!mounted) return;
      HapticFeedback.lightImpact();
      setState(() => _draft = res);
    } catch (e) {
      if (mounted) setState(() => _error = dxErrorText(e, zh: widget.store.zh));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, zh = widget.store.zh, bot = MediaQuery.viewPaddingOf(context).bottom;
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.85),
      child: Container(
        padding: EdgeInsets.fromLTRB(20, 10, 20, bot + 18),
        decoration: BoxDecoration(color: c.sheet, borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Center(child: Container(width: 36, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: dxBox(c.rimStrong, r: DxRadius.pill))),
            Row(children: [
              Icon(Icons.auto_awesome_rounded, size: 18, color: c.ink), const SizedBox(width: 8),
              Expanded(child: Text(zh ? 'AI 中译英帮写' : 'AI Draft', style: DxType.title(c.ink))),
              DxPress(onTap: () => Navigator.pop(context), child: Icon(Icons.close_rounded, size: 20, color: c.inkMuted)),
            ]),
            const SizedBox(height: 4),
            Text(zh ? '输入你想表达的中文意思，直接生成地道英文短信，填入后由你确认发送。' : 'Describe your message in Chinese to draft natural English.', style: DxType.meta(c.inkMuted)),
            const SizedBox(height: 14),
            Row(children: [
              for (final e in const [('NATURAL', '地道美式', 'Natural'), ('POLITE', '礼貌得体', 'Polite'), ('BRIEF', '简短直接', 'Brief')]) ...[
                Expanded(child: DxPress(
                  scale: 0.97, onTap: () { HapticFeedback.selectionClick(); setState(() => _tone = e.$1); },
                  child: Container(
                    height: 36, alignment: Alignment.center, decoration: dxBox(_tone == e.$1 ? c.focalBg : c.field, r: 10),
                    child: Text(zh ? e.$2 : e.$3, style: DxType.meta(_tone == e.$1 ? c.focalInk : c.inkSoft, semi: true)),
                  ),
                )),
                if (e.$1 != 'BRIEF') const SizedBox(width: 8),
              ],
            ]),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10), decoration: dxBox(c.field, r: 14),
              child: TextField(
                controller: _intentCtrl, autofocus: true, minLines: 2, maxLines: 4, maxLength: 500, style: DxType.body(c.ink),
                decoration: InputDecoration(
                  hintText: zh ? '例：你好，我是上次咨询的客户，请问这周方便看房吗？' : 'Describe what you want to say…',
                  hintStyle: DxType.body(c.inkFaint), border: InputBorder.none, isDense: true, counterText: '', contentPadding: EdgeInsets.zero,
                ),
              ),
            ),
            if (_error != null) ...[const SizedBox(height: 10), dxErrorBanner(c, _error!)],
            const SizedBox(height: 12),
            dxPillBtn(c, onTap: _busy ? null : _generate, opacity: _busy ? 0.65 : 1.0, label: _busy ? (zh ? '生成中…' : 'Drafting…') : (zh ? '生成英文草稿' : 'Generate Draft')),
            if (_draft != null) ...[
              const SizedBox(height: 14),
              Container(
                padding: const EdgeInsets.all(14), decoration: dxBox(c.field, r: 14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(_draft!.draftEn, style: DxType.body(c.ink, semi: true)),
                  if (_draft!.backTranslationZh.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text('${zh ? '回译：' : 'Meaning: '}${_draft!.backTranslationZh}', style: DxType.meta(c.inkMuted)),
                  ],
                ]),
              ),
              const SizedBox(height: 12),
              dxPillBtn(c, label: zh ? '填入输入框' : 'Use Draft', onTap: () => Navigator.pop(context, _draft!.draftEn)),
            ],
          ]),
        ),
      ),
    );
  }
}
