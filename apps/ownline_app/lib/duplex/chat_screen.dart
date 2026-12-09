import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import '../core/sender.dart';
import 'call_screen.dart';
import 'copilot_ui.dart';
import 'dx_api.dart';
import 'i18n.dart';
import 'motion.dart';
import 'renew_line_screen.dart';
import 'send_fx.dart';
import 'sheets.dart';
import 'sky.dart';
import 'store.dart';
import 'tokens.dart';

BoxDecoration _box(Color bg, double r, [Color? rim]) =>
    BoxDecoration(color: bg, borderRadius: BorderRadius.circular(r), border: rim == null ? null : Border.all(color: rim));

/// Immersive SMS / MMS / Voice conversation screen over the living sky with
/// 6-state honest delivery receipts, 2.5s Coyote Time undo flight, and AI Copilot.
class DxChatScreen extends StatefulWidget {
  const DxChatScreen({super.key, required this.store, required this.thread});
  final DxStore store;
  final DxThread thread;
  @override
  State<DxChatScreen> createState() => _DxChatScreenState();
}

class _DxChatScreenState extends State<DxChatScreen> {
  final _inputCtrl = TextEditingController(), _scrollCtrl = ScrollController();
  final _inputFocus = FocusNode();
  final _composerKey = GlobalKey(), _streamKey = GlobalKey(), _flyingTargetKey = GlobalKey();
  final _sendBtnCtrl = DxSendButtonController();
  final _activeOverlays = <OverlayEntry>[];
  final _pendingBubbleKeys = <String, GlobalKey>{};
  bool _attachOpen = false;
  String? _inFlightMsgId;
  bool _inlineDraftBusy = false;
  String _inlineTone = 'NATURAL';
  String? _inlineOriginalText, _inlineError;
  DxCopilotDraftDto? _inlineDraft;
  DxCopilotSuggestedReplyDto? _appliedChip;
  int _inlineReqSeq = 0;
  bool _semiAutoBusy = false, _manualSummary = false;
  bool _semiAutoDismissed = false;
  int _semiAutoReplyIdx = 0;
  String? _semiAutoAnalyzedInboundId;
  Uint8List? _stagedPhotoBytes;
  String? _stagedPhotoName, _stagedPhotoType, _stagedPhotoBase64;
  bool _sendingMms = false;
  bool _recordingVoice = false;
  int _recordSeconds = 0;
  Timer? _recordTimer;
  Uint8List? _stagedVoiceBytes;
  String? _stagedVoiceName, _stagedVoiceType, _stagedVoiceBase64;
  int _stagedVoiceDurationSec = 0;
  String? _playingVoiceId;
  String? _loadingVoiceId;

  @override
  void initState() {
    super.initState();
    widget.store.markThreadRead(widget.thread);
    widget.store.loadThreadDetail(widget.thread);
    widget.store.activeThreadVersion.addListener(_onThreadUpdated);
    Native.setVoicePlayDoneListener((id) {
      if (mounted && _playingVoiceId == id) setState(() => _playingVoiceId = null);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scrollToBottom(false);
      _maybeAutoAnalyze();
    });
  }

  String? _latestInboundId(DxThread th) {
    for (int i = th.messages.length - 1; i >= 0; i--) {
      if (!th.messages[i].isOut) return th.messages[i].id;
    }
    return null;
  }

  void _onThreadUpdated() {
    if (!mounted) return;
    _maybeAutoAnalyze();
  }

  Future<void> _maybeAutoAnalyze({bool force = false}) async {
    if (!mounted) return;
    final s = widget.store, th = widget.thread;
    if (!s.aiSemiAuto && !force) return;
    if (_semiAutoBusy) return;
    final lastInId = _latestInboundId(th);
    if (lastInId == null) return;
    final cached = s.cachedCopilotSummary(th);
    if (!force && _semiAutoAnalyzedInboundId == lastInId && cached != null) return;
    _semiAutoAnalyzedInboundId = lastInId;
    if (mounted) {
      setState(() {
        _semiAutoBusy = true;
        if (force) {
          _semiAutoDismissed = false;
          _manualSummary = !s.aiSemiAuto;
        }
      });
    }
    try {
      await s.summarizeThread(th, force: force);
      if (mounted) {
        setState(() {
          _semiAutoBusy = false;
          _semiAutoReplyIdx = 0;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _semiAutoBusy = false);
    }
  }

  Rect? _rectOf(GlobalKey key) {
    final obj = key.currentContext?.findRenderObject();
    return (obj is RenderBox && obj.hasSize) ? (obj.localToGlobal(Offset.zero) & obj.size) : null;
  }

  void _clearOverlays() {
    for (final e in _activeOverlays) { if (e.mounted) e.remove(); }
    _activeOverlays.clear();
  }

  void _scrollToBottom(bool animate) {
    if (!_scrollCtrl.hasClients) return;
    final target = _scrollCtrl.position.maxScrollExtent;
    if (animate) {
      _scrollCtrl.animateTo(target, duration: const Duration(milliseconds: 280), curve: DxM.smooth);
    } else {
      _scrollCtrl.jumpTo(target);
    }
  }

  void _send({String? overrideText}) {
    if (overrideText == null && _stagedVoiceBase64 != null) {
      _sendStagedVoice();
      return;
    }
    if (overrideText == null && _stagedPhotoBase64 != null) {
      _sendStagedPhoto();
      return;
    }
    final text = (overrideText ?? _inputCtrl.text).trim();
    if (text.isEmpty) return;
    if (_attachOpen) setState(() => _attachOpen = false);

    final startComposerRect = _rectOf(_composerKey);
    final colors = DxColors.of(widget.store.skyPalette.isLightUi);
    HapticFeedback.lightImpact();
    _sendBtnCtrl.launch();
    DxSkyEngine.instance.nudgeBreeze(const Offset(0.0, -0.26));

    final msg = widget.store.sendMessage(
      widget.thread, text,
      onCommitted: () { if (mounted) HapticFeedback.selectionClick(); },
      onError: (err) { if (mounted) DxToast.show(err); },
    );
    if (msg == null) return;

    _pendingBubbleKeys[msg.id] = GlobalKey();
    _inlineReqSeq++;
    setState(() {
      _inFlightMsgId = msg.id;
      _inlineDraftBusy = false;
      _inlineDraft = null;
      _appliedChip = null;
      _inlineOriginalText = null;
      _inlineError = null;
      _semiAutoDismissed = true;
    });
    if (overrideText == null) _inputCtrl.clear();

    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _scrollToBottom(false);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || _inFlightMsgId != msg.id) return;
        final streamRect = _rectOf(_streamKey);
        var endRect = _rectOf(_flyingTargetKey);
        if (endRect == null && streamRect != null) {
          final estW = (streamRect.width * 0.56).clamp(110.0, streamRect.width * 0.78);
          endRect = Rect.fromLTWH(streamRect.right - 16 - estW, streamRect.bottom - 68, estW, 46);
        }
        final startRect = startComposerRect == null ? null : Rect.fromLTWH(startComposerRect.left + 74, startComposerRect.top + 4, (startComposerRect.width - 122).clamp(96.0, 260.0), 44);
        if (startRect == null || endRect == null) { setState(() => _inFlightMsgId = null); return; }
        OverlayEntry? entry;
        entry = DxSkywardFlight.launchForward(
          context: context, startRect: startRect, endRect: endRect, text: text, colors: colors,
          onLanded: () { if (entry != null) _activeOverlays.remove(entry); if (mounted && _inFlightMsgId == msg.id) setState(() => _inFlightMsgId = null); },
        );
        if (entry != null) _activeOverlays.add(entry);
      });
    });
  }

  void _undoPending(DxMessage msg, Rect? sourceRect) {
    final bubbleRect = sourceRect ?? (_pendingBubbleKeys[msg.id] != null ? _rectOf(_pendingBubbleKeys[msg.id]!) : null);
    final composerRect = _rectOf(_composerKey), colors = DxColors.of(widget.store.skyPalette.isLightUi);
    if (!widget.store.cancelPendingMessage(widget.thread, msg)) return;
    _pendingBubbleKeys.remove(msg.id);
    if (_inFlightMsgId == msg.id) { _clearOverlays(); setState(() => _inFlightMsgId = null); }
    HapticFeedback.mediumImpact();
    DxSkyEngine.instance.nudgeBreeze(const Offset(0.0, 0.14));

    if (mounted && bubbleRect != null && composerRect != null) {
      final targetRect = Rect.fromLTWH(composerRect.left + 74, composerRect.top + 4, (composerRect.width - 122).clamp(96.0, 260.0), 44);
      OverlayEntry? entry;
      entry = DxSkywardFlight.launchReturn(
        context: context, startRect: bubbleRect, endRect: targetRect, text: msg.text, colors: colors,
        onDone: () { if (entry != null) _activeOverlays.remove(entry); },
      );
      if (entry != null) _activeOverlays.add(entry);
    }
    if (mounted) {
      final cur = _inputCtrl.text;
      _inputCtrl.text = cur.trim().isEmpty ? msg.text : '${msg.text} $cur';
      _inputCtrl.selection = TextSelection.collapsed(offset: _inputCtrl.text.length);
    }
    DxToast.show(widget.store.l.sendUndoneToast);
  }

  String _dateHeader(DxThread th, bool zh) {
    final first = th.messages.isNotEmpty ? th.messages.first.time : '';
    if (first.contains('昨天') || first.contains('Yesterday')) return zh ? '昨天 · 今天' : 'Yesterday · Today';
    if (first.contains('周二') || first.contains('Tue')) return zh ? '本周' : 'This Week';
    return zh ? '今天' : 'Today';
  }

  Future<void> _startVoiceInput() async {
    HapticFeedback.selectionClick();
    final zh = widget.store.zh;
    final spoken = await Native.speechInput(
      prompt: zh ? '请说话，识别后自动填入输入框' : 'Speak to dictate your message',
      locale: zh ? 'zh-CN' : 'en-US',
    );
    if (!mounted || spoken == null) return;
    if (spoken == '__NO_RECOGNIZER__') {
      _inputFocus.requestFocus();
      DxToast.show(zh ? '当前设备未安装系统语音识别，请直接点键盘麦克风语音输入' : 'No system voice recognizer — use the keyboard mic');
      return;
    }
    final clean = spoken.trim();
    if (clean.isEmpty) return;
    final cur = _inputCtrl.text.trim();
    final next = cur.isEmpty ? clean : '$cur $clean';
    _inputCtrl
      ..text = next
      ..selection = TextSelection.collapsed(offset: next.length);
    _inputFocus.requestFocus();
  }

  Future<void> _pickPhotoDirect() async {
    if (_sendingMms) return;
    HapticFeedback.selectionClick();
    if (_attachOpen) setState(() => _attachOpen = false);
    final res = await Native.pickImage();
    if (!mounted || res == null) return;
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    setState(() {
      _stagedVoiceBytes = null;
      _stagedVoiceName = null;
      _stagedVoiceType = null;
      _stagedVoiceBase64 = null;
      _stagedVoiceDurationSec = 0;
      _stagedPhotoName = (res['fileName'] as String?) ?? 'photo.jpg';
      _stagedPhotoType = (res['contentType'] as String?) ?? 'image/jpeg';
      _stagedPhotoBase64 = b64;
      _stagedPhotoBytes = base64Decode(b64);
    });
  }

  void _clearStagedPhoto() {
    if (_sendingMms) return;
    setState(() {
      _stagedPhotoBytes = null;
      _stagedPhotoName = null;
      _stagedPhotoType = null;
      _stagedPhotoBase64 = null;
    });
  }

  String _fmtVoiceSec(int sec) {
    final s = sec.clamp(0, 3599);
    return '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
  }

  Future<void> _toggleVoiceRecord(DxLine? line) async {
    if (_sendingMms) return;
    final zh = widget.store.zh;
    if (_recordingVoice) {
      await _stopVoiceRecord();
      return;
    }
    if (line == null || !line.canMmsVoice) {
      DxToast.show(
        zh ? '发送彩信语音需开通「彩信语音」或「全能通话」档' : 'Voice MMS requires the MMS Voice or Voice Call tier',
        hold: const Duration(seconds: 4),
        actionLabel: line != null ? (zh ? '去升级' : 'Upgrade') : null,
        onAction: line == null
            ? null
            : () => Navigator.of(context).push(DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: line))),
      );
      return;
    }
    final okMic = await Native.askMic();
    if (!mounted) return;
    if (!okMic) {
      DxToast.show(zh ? '请允许麦克风权限以录制语音消息' : 'Microphone permission is required to record voice notes');
      return;
    }
    if (_playingVoiceId != null) {
      await Native.stopVoicePlay();
      if (mounted) setState(() => _playingVoiceId = null);
    }
    final started = await Native.startVoiceRecord();
    if (!mounted) return;
    if (!started) {
      DxToast.show(zh ? '无法启动录音，请稍后重试' : 'Could not start audio recording');
      return;
    }
    HapticFeedback.mediumImpact();
    _recordTimer?.cancel();
    setState(() {
      _attachOpen = false;
      _recordingVoice = true;
      _recordSeconds = 0;
      _stagedPhotoBytes = null;
      _stagedPhotoName = null;
      _stagedPhotoType = null;
      _stagedPhotoBase64 = null;
    });
    _recordTimer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || !_recordingVoice) {
        t.cancel();
        return;
      }
      if (_recordSeconds >= 59) {
        t.cancel();
        unawaited(_stopVoiceRecord());
        return;
      }
      setState(() => _recordSeconds++);
    });
  }

  Future<void> _stopVoiceRecord() async {
    _recordTimer?.cancel();
    _recordTimer = null;
    if (!_recordingVoice) return;
    final zh = widget.store.zh;
    final res = await Native.stopVoiceRecord();
    if (!mounted) return;
    setState(() => _recordingVoice = false);
    if (res == null) {
      DxToast.show(zh ? '录音时间太短，已取消' : 'Recording too short');
      return;
    }
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    HapticFeedback.lightImpact();
    setState(() {
      _stagedVoiceName = (res['fileName'] as String?) ?? 'voice.m4a';
      _stagedVoiceType = (res['contentType'] as String?) ?? 'audio/mp4';
      _stagedVoiceBase64 = b64;
      _stagedVoiceBytes = base64Decode(b64);
      _stagedVoiceDurationSec = (res['durationSec'] as num?)?.toInt() ?? (_recordSeconds > 0 ? _recordSeconds : 1);
    });
  }

  Future<void> _cancelVoiceRecord() async {
    _recordTimer?.cancel();
    _recordTimer = null;
    await Native.cancelVoiceRecord();
    if (mounted) setState(() { _recordingVoice = false; _recordSeconds = 0; });
  }

  void _clearStagedVoice() {
    if (_sendingMms) return;
    if (_playingVoiceId == '__staged__') {
      unawaited(Native.stopVoicePlay());
      _playingVoiceId = null;
    }
    setState(() {
      _stagedVoiceBytes = null;
      _stagedVoiceName = null;
      _stagedVoiceType = null;
      _stagedVoiceBase64 = null;
      _stagedVoiceDurationSec = 0;
    });
  }

  Future<void> _sendStagedVoice() async {
    if (_sendingMms || _stagedVoiceBase64 == null) return;
    final zh = widget.store.zh;
    final b64 = _stagedVoiceBase64!;
    final bytes = _stagedVoiceBytes;
    final name = _stagedVoiceName ?? 'voice.m4a';
    final type = _stagedVoiceType ?? 'audio/mp4';
    final durLabel = _fmtVoiceSec(_stagedVoiceDurationSec);
    final caption = _inputCtrl.text.trim();
    if (_playingVoiceId == '__staged__') {
      await Native.stopVoicePlay();
      if (mounted) setState(() => _playingVoiceId = null);
    }
    HapticFeedback.lightImpact();
    _sendBtnCtrl.launch();
    setState(() => _sendingMms = true);
    try {
      final uploaded = await widget.store.uploadMmsMedia(
        leaseId: widget.thread.leaseId,
        fileName: name,
        contentType: type,
        dataBase64: b64,
      );
      if (bytes != null) widget.store.api.cacheMediaBytes(uploaded.url, bytes);
      if (!mounted) return;
      _inputCtrl.clear();
      setState(() {
        _sendingMms = false;
        _stagedVoiceBytes = null;
        _stagedVoiceName = null;
        _stagedVoiceType = null;
        _stagedVoiceBase64 = null;
        _stagedVoiceDurationSec = 0;
        _semiAutoDismissed = true;
      });
      await widget.store.sendMmsMessage(
        widget.thread,
        content: caption,
        mediaType: 'audio',
        mediaUrls: [uploaded.url],
        mediaLabel: uploaded.fileName,
        voiceDuration: durLabel,
        onError: (err) { if (mounted) DxToast.show(err); },
      );
      if (mounted) WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(true));
    } catch (e) {
      if (mounted) {
        setState(() => _sendingMms = false);
        DxToast.show(dxErrorText(e, zh: zh));
      }
    }
  }

  Future<void> _togglePlayVoice({required String id, String? url, Uint8List? localBytes, String? label}) async {
    final zh = widget.store.zh;
    HapticFeedback.selectionClick();
    if (_playingVoiceId == id) {
      await Native.stopVoicePlay();
      if (mounted) setState(() => _playingVoiceId = null);
      return;
    }
    if (_loadingVoiceId == id) return;
    Uint8List? bytes = localBytes;
    if (bytes == null && url != null && url.isNotEmpty) {
      setState(() => _loadingVoiceId = id);
      bytes = await widget.store.api.fetchMediaBytes(url);
      if (!mounted) return;
      setState(() => _loadingVoiceId = null);
    }
    if (bytes == null || bytes.isEmpty) {
      DxToast.show(zh ? '无法加载该语音附件' : 'Could not load voice attachment');
      return;
    }
    final src = (label ?? url ?? '').toLowerCase();
    final ext = src.contains('.mp3')
        ? 'mp3'
        : (src.contains('.ogg') ? 'ogg' : (src.contains('.wav') ? 'wav' : 'm4a'));
    final ok = await Native.playVoiceBase64(id: id, base64: base64Encode(bytes), ext: ext);
    if (!mounted) return;
    if (ok) {
      setState(() => _playingVoiceId = id);
    } else {
      DxToast.show(zh ? '语音播放失败，音频格式暂不支持' : 'Could not play this audio format');
    }
  }

  void _callFromChat(DxLine? line, DxThread th) {
    final zh = widget.store.zh;
    setState(() => _attachOpen = false);
    if (line == null) return;
    if (line.tier != DxTier.voice) {
      DxToast.show(
        zh ? '拨打电话需升级至「全能通话」档' : 'Voice calls require the Voice Call tier',
        hold: const Duration(seconds: 4),
        actionLabel: zh ? '去升级' : 'Upgrade',
        onAction: () => Navigator.of(context).push(DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: line))),
      );
      return;
    }
    unawaited(startDxVoiceCall(context, widget.store, line, th.peer));
  }

  Future<void> _sendStagedPhoto() async {
    if (_sendingMms || _stagedPhotoBase64 == null) return;
    final zh = widget.store.zh;
    final b64 = _stagedPhotoBase64!;
    final bytes = _stagedPhotoBytes;
    final name = _stagedPhotoName ?? 'photo.jpg';
    final type = _stagedPhotoType ?? 'image/jpeg';
    final caption = _inputCtrl.text.trim();
    HapticFeedback.lightImpact();
    _sendBtnCtrl.launch();
    setState(() => _sendingMms = true);
    try {
      final uploaded = await widget.store.uploadMmsMedia(
        leaseId: widget.thread.leaseId,
        fileName: name,
        contentType: type,
        dataBase64: b64,
      );
      if (bytes != null) widget.store.api.cacheMediaBytes(uploaded.url, bytes);
      if (!mounted) return;
      _inputCtrl.clear();
      setState(() {
        _sendingMms = false;
        _stagedPhotoBytes = null;
        _stagedPhotoName = null;
        _stagedPhotoType = null;
        _stagedPhotoBase64 = null;
        _semiAutoDismissed = true;
      });
      await widget.store.sendMmsMessage(
        widget.thread,
        content: caption,
        mediaType: 'image_text',
        mediaUrls: [uploaded.url],
        mediaLabel: uploaded.fileName,
        onError: (err) { if (mounted) DxToast.show(err); },
      );
      if (mounted) WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(true));
    } catch (e) {
      if (mounted) {
        setState(() => _sendingMms = false);
        DxToast.show(dxErrorText(e, zh: zh));
      }
    }
  }

  void _openRenameContactSheet(DxColors c) => showDxFastSheet<void>(
        context: context, barrierColor: c.scrim,
        builder: (_) => _DxRenameContactSheet(store: widget.store, thread: widget.thread, colors: c),
      );

  void _copyMessage(DxMessage m) {
    HapticFeedback.mediumImpact();
    final code = matchCode(m.text);
    Clipboard.setData(ClipboardData(text: code ?? m.text));
    DxToast.show(code != null ? '${widget.store.l.copied} $code' : (widget.store.zh ? '已复制短信内容' : 'Copied message'));
  }

  void _toggleSemiAutoMode() {
    final s = widget.store;
    HapticFeedback.selectionClick();
    final next = !s.aiSemiAuto;
    s.setAiSemiAuto(next);
    if (next) {
      setState(() => _semiAutoDismissed = false);
      _maybeAutoAnalyze(force: s.cachedCopilotSummary(widget.thread) == null);
      DxToast.show(s.zh ? '已开启半自动 · 来信自动译文并备好回复' : 'Semi-auto on · auto-translate & ready reply');
    } else {
      DxToast.show(s.zh ? '已切回手动模式' : 'Switched to manual mode');
    }
  }

  void _applyQuickReply(DxCopilotSuggestedReplyDto chip) {
    _inlineReqSeq++;
    final prev = _inlineOriginalText ?? _inputCtrl.text;
    _inputCtrl.text = chip.draftEn;
    _inputCtrl.selection = TextSelection.collapsed(offset: chip.draftEn.length);
    setState(() {
      _inlineOriginalText = prev;
      _appliedChip = chip;
      _inlineDraft = null;
      _inlineDraftBusy = false;
      _inlineError = null;
    });
  }

  Future<void> _runInlinePolish({String? overrideTone}) async {
    if (_inlineDraftBusy) return;
    final tone = overrideTone ?? _inlineTone;
    final isToneSwitch = overrideTone != null && _inlineOriginalText != null && _inlineOriginalText!.trim().isNotEmpty;
    final intent = isToneSwitch ? _inlineOriginalText!.trim() : _inputCtrl.text.trim();
    if (intent.isEmpty) return;
    if (intent.length > 500) {
      DxToast.show(widget.store.zh ? '单次 AI 润色最多支持 500 字' : 'Up to 500 characters for inline AI polish');
      return;
    }
    final savedOriginal = isToneSwitch ? _inlineOriginalText! : _inputCtrl.text;
    final seq = ++_inlineReqSeq;
    HapticFeedback.selectionClick();
    setState(() {
      _inlineTone = tone;
      _inlineOriginalText = savedOriginal;
      _inlineDraftBusy = true;
      _inlineError = null;
      _appliedChip = null;
      if (_attachOpen) _attachOpen = false;
    });
    try {
      final res = await widget.store.draftReply(widget.thread, intentZh: intent, tone: tone);
      if (!mounted || seq != _inlineReqSeq) return;
      HapticFeedback.lightImpact();
      _inputCtrl.text = res.draftEn;
      _inputCtrl.selection = TextSelection.collapsed(offset: res.draftEn.length);
      setState(() {
        _inlineDraft = res;
        _inlineDraftBusy = false;
      });
    } catch (e) {
      if (!mounted || seq != _inlineReqSeq) return;
      setState(() {
        _inlineDraftBusy = false;
        _inlineError = dxErrorText(e, zh: widget.store.zh);
      });
    }
  }

  void _undoInlineCopilot() {
    _inlineReqSeq++;
    final restore = _inlineOriginalText ?? '';
    _inputCtrl.text = restore;
    _inputCtrl.selection = TextSelection.collapsed(offset: restore.length);
    setState(() {
      _inlineDraftBusy = false;
      _inlineDraft = null;
      _appliedChip = null;
      _inlineOriginalText = null;
      _inlineError = null;
    });
  }

  void _dismissInlineCopilot() {
    _inlineReqSeq++;
    setState(() {
      _inlineDraftBusy = false;
      _inlineDraft = null;
      _appliedChip = null;
      _inlineOriginalText = null;
      _inlineError = null;
    });
  }

  @override
  void dispose() {
    _recordTimer?.cancel();
    if (_recordingVoice) unawaited(Native.cancelVoiceRecord());
    if (_playingVoiceId != null) unawaited(Native.stopVoicePlay());
    Native.setVoicePlayDoneListener(null);
    widget.store.activeThreadVersion.removeListener(_onThreadUpdated);
    _clearOverlays(); _pendingBubbleKeys.clear();
    widget.store.closeThreadDetail(widget.thread);
    _sendBtnCtrl.dispose(); _inputCtrl.dispose(); _inputFocus.dispose(); _scrollCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store.activeThreadVersion,
      builder: (context, _) {
        final s = widget.store, c = DxColors.of(s.skyPalette.isLightUi), l = s.l, line = s.lineForLease(widget.thread.leaseId);
        final th = widget.thread, canSend = line?.canSend == true && th.canReply && !th.stopped;

        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: SystemUiOverlayStyle.light,
          child: Scaffold(
            resizeToAvoidBottomInset: false, backgroundColor: Colors.transparent,
            body: Stack(children: [
              SafeArea(
                bottom: false,
                child: Column(children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
                    child: Row(children: [
                      _orbBtn(c, Icons.chevron_left_rounded, 22, () { HapticFeedback.selectionClick(); Navigator.pop(context); }),
                      const SizedBox(width: 12),
                      Expanded(child: GestureDetector(
                        behavior: HitTestBehavior.opaque, onTap: () { HapticFeedback.selectionClick(); _openRenameContactSheet(c); },
                        child: Column(children: [
                          Row(mainAxisSize: MainAxisSize.min, children: [
                            Flexible(child: Text(th.name(s.zh), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.title(c.ink))),
                            const SizedBox(width: 4), Icon(Icons.edit_outlined, size: 13, color: c.inkMuted),
                          ]),
                          Text(th.displayPeer, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted, mono: true)),
                        ]),
                      )),
                      const SizedBox(width: 8),
                      if (line != null && th.canReply && !th.stopped) ...[
                        _orbBtn(c, Icons.call_outlined, 18, () => startDxVoiceCall(context, s, line, th.peer)),
                        const SizedBox(width: 6),
                      ],
                      DxPress(
                        scale: 0.94,
                        onTap: _toggleSemiAutoMode,
                        child: Container(
                          height: 36,
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                          decoration: _box(
                            s.aiSemiAuto ? c.glassStrong : c.frost,
                            DxRadius.pill,
                            s.aiSemiAuto ? c.accent.withValues(alpha: 0.55) : c.rim,
                          ),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            DxBirdAvatar(size: 20, borderColor: s.aiSemiAuto ? c.accent : null, borderWidth: 0.9),
                            const SizedBox(width: 5),
                            Text(
                              s.aiSemiAuto ? (s.zh ? '半自动' : 'Auto') : (s.zh ? '手动' : 'Manual'),
                              style: DxType.meta(s.aiSemiAuto ? c.ink : c.inkMuted, semi: s.aiSemiAuto),
                            ),
                          ]),
                        ),
                      ),
                    ]),
                  ),
                  Expanded(
                    key: _streamKey,
                    child: DxFadeMask(
                      topFade: 0.05, bottomFade: 0.06,
                      child: ListView.builder(
                        controller: _scrollCtrl, physics: const BouncingScrollPhysics(), padding: const EdgeInsets.fromLTRB(16, 16, 16, 20),
                        addAutomaticKeepAlives: false, addRepaintBoundaries: true, itemCount: th.messages.length + 1,
                        itemBuilder: (_, idx) {
                          if (idx == 0) return _streamHeader(s, c, th);
                          final m = th.messages[idx - 1], prev = idx > 1 ? th.messages[idx - 2] : null, isFlying = m.id == _inFlightMsgId;
                          final lastInId = _latestInboundId(th);
                          final cachedSummary = (s.aiSemiAuto || _manualSummary) ? s.cachedCopilotSummary(th) : null;
                          final showFoot = !m.isOut && m.id == lastInId && cachedSummary != null && cachedSummary.summaryZh.isNotEmpty;
                          final bubbleKey = isFlying ? _flyingTargetKey : (m.status == DxMsgStatus.glidingPending ? _pendingBubbleKeys.putIfAbsent(m.id, GlobalKey.new) : null);
                          final bubble = Padding(
                            padding: EdgeInsets.only(top: (prev != null && prev.isOut != m.isOut) ? 14.0 : 8.0),
                            child: Column(
                              crossAxisAlignment: m.isOut ? CrossAxisAlignment.end : CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                _MessageBubble(
                                  key: ValueKey('msg-${m.id}'), store: s, msg: m, colors: c, l: l, zh: s.zh,
                                  showStatus: idx == th.messages.length, bubbleKey: bubbleKey,
                                  shouldPlayDeliveredShimmer: m.isOut && m.status == DxMsgStatus.delivered && s.shouldPlayDeliveredShimmer(m.id),
                                  onDeliveredShimmerPlayed: () => s.consumeDeliveredShimmer(m.id),
                                  onUndo: (rect) => _undoPending(m, rect), onLongPress: () => _copyMessage(m),
                                  onRetry: () { HapticFeedback.mediumImpact(); s.retryMessage(m, thread: th, onError: DxToast.show); },
                                  isPlayingVoice: _playingVoiceId == m.id,
                                  isLoadingVoice: _loadingVoiceId == m.id,
                                  onPlayVoice: () => _togglePlayVoice(id: m.id, url: m.mediaUrl, label: m.mediaLabel),
                                ),
                                if (showFoot)
                                  DxBubbleTranslationFoot(
                                    summary: cachedSummary,
                                    colors: c,
                                    zh: s.zh,
                                    maxWidth: MediaQuery.sizeOf(context).width * 0.80,
                                  ),
                              ],
                            ),
                          );
                          return isFlying ? Opacity(opacity: 0.0, child: bubble) : bubble;
                        },
                      ),
                    ),
                  ),
                  _composerArea(context, s, c, l, line, th, canSend),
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

  Widget _orbBtn(DxColors c, IconData icon, double size, VoidCallback onTap) => DxPress(
        onTap: onTap,
        child: Container(
          width: 40, height: 40, alignment: Alignment.center,
          decoration: BoxDecoration(color: c.frost, shape: BoxShape.circle, border: Border.all(color: c.rim)),
          child: Icon(icon, size: size, color: c.ink),
        ),
      );

  Widget _streamHeader(DxStore s, DxColors c, DxThread th) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Center(child: Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(_dateHeader(th, s.zh), style: DxType.meta(c.inkMuted)))),
        Padding(
          padding: const EdgeInsets.only(left: 4, bottom: 12),
          child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.end, children: [
            DxHookGlyph(color: c.inkSoft), const SizedBox(width: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3.5), decoration: _box(c.focalBg.withValues(alpha: 0.90), DxRadius.pill),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.auto_awesome_rounded, size: 11, color: c.focalInk), const SizedBox(width: 4), Text(th.contextLabel(s.zh), style: DxType.meta(c.focalInk, semi: true)),
              ]),
            ),
          ]),
        ),
      ]);

  Widget _composerArea(BuildContext context, DxStore s, DxColors c, DxL l, DxLine? line, DxThread th, bool canSend) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 14),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          AnimatedSize(
            duration: const Duration(milliseconds: 200), curve: DxM.smooth, alignment: Alignment.bottomLeft,
            child: _attachOpen && canSend
                ? Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Wrap(spacing: 8, runSpacing: 8, children: [
                      _attachChip(c, Icons.image_outlined, s.zh ? '相册发图' : 'Photo (MMS)', '', _pickPhotoDirect),
                      _attachChip(
                        c,
                        Icons.graphic_eq_rounded,
                        s.zh ? '彩信语音' : 'Voice Note',
                        line?.canMmsVoice == true ? '' : (s.zh ? '需升级' : 'Upgrade'),
                        () => _toggleVoiceRecord(line),
                      ),
                      _attachChip(
                        c,
                        Icons.call_outlined,
                        l.voiceCall,
                        line?.canVoiceCall == true ? '' : (s.zh ? '全能档' : 'Voice tier'),
                        () => _callFromChat(line, th),
                      ),
                    ]),
                  )
                : const SizedBox.shrink(),
          ),
          if (canSend) ...[
            if (_recordingVoice)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(12, 10, 10, 10),
                  decoration: _box(c.glassStrong, 16, c.red.withValues(alpha: 0.65)),
                  child: Row(children: [
                    Container(width: 9, height: 9, decoration: BoxDecoration(color: c.red, shape: BoxShape.circle)),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        s.zh ? '正在录制彩信语音 · ${_fmtVoiceSec(_recordSeconds)} / 1:00' : 'Recording voice MMS · ${_fmtVoiceSec(_recordSeconds)} / 1:00',
                        style: DxType.meta(c.ink, semi: true, mono: true),
                      ),
                    ),
                    DxPress(
                      onTap: _cancelVoiceRecord,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        decoration: _box(c.field, 9),
                        child: Text(s.zh ? '取消' : 'Cancel', style: DxType.meta(c.inkMuted, semi: true)),
                      ),
                    ),
                    const SizedBox(width: 8),
                    DxPress(
                      onTap: _stopVoiceRecord,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        decoration: _box(c.red, 9),
                        child: Text(s.zh ? '停止' : 'Stop', style: DxType.meta(Colors.white, semi: true)),
                      ),
                    ),
                  ]),
                ),
              ),
            if (_stagedVoiceBytes != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
                  decoration: _box(c.glassStrong, 16, c.accent.withValues(alpha: 0.45)),
                  child: Row(children: [
                    DxPress(
                      scale: 0.92,
                      onTap: () => _togglePlayVoice(id: '__staged__', localBytes: _stagedVoiceBytes, label: _stagedVoiceName),
                      child: Container(
                        width: 38, height: 38, alignment: Alignment.center,
                        decoration: BoxDecoration(color: c.focalBg, shape: BoxShape.circle),
                        child: Icon(_playingVoiceId == '__staged__' ? Icons.stop_rounded : Icons.play_arrow_rounded, size: 20, color: c.focalInk),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                        Text(s.zh ? '彩信语音 · ${_fmtVoiceSec(_stagedVoiceDurationSec)}' : 'Voice MMS · ${_fmtVoiceSec(_stagedVoiceDurationSec)}',
                            style: DxType.meta(c.ink, semi: true, mono: true)),
                        const SizedBox(height: 2),
                        Text(
                          _sendingMms
                              ? (s.zh ? '正在上传并发送语音彩信…' : 'Uploading & sending voice MMS…')
                              : '${(_stagedVoiceBytes!.length / 1024).toStringAsFixed(0)} KB · ${s.zh ? '点右侧发送，也可补充文字' : 'Tap send or add a caption'}',
                          style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                        ),
                      ]),
                    ),
                    if (_sendingMms)
                      SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.accent))
                    else
                      DxPress(
                        onTap: _clearStagedVoice,
                        child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.close_rounded, size: 18, color: c.inkMuted)),
                      ),
                  ]),
                ),
              ),
            if (_stagedPhotoBytes != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(8, 8, 10, 8),
                  decoration: _box(c.glassStrong, 16, c.accent.withValues(alpha: 0.45)),
                  child: Row(children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(10),
                      child: Image.memory(_stagedPhotoBytes!, width: 52, height: 52, fit: BoxFit.cover),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                        Text(_stagedPhotoName ?? 'photo.jpg', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.ink, semi: true)),
                        const SizedBox(height: 2),
                        Text(
                          _sendingMms
                              ? (s.zh ? '正在上传图片并发送彩信…' : 'Uploading & sending MMS…')
                              : '${(_stagedPhotoBytes!.length / 1024).toStringAsFixed(0)} KB · ${s.zh ? '点右侧发送，也可补充文字' : 'Tap send or add a caption'}',
                          style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                        ),
                      ]),
                    ),
                    if (_sendingMms)
                      SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.accent))
                    else
                      DxPress(
                        onTap: _clearStagedPhoto,
                        child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.close_rounded, size: 18, color: c.inkMuted)),
                      ),
                  ]),
                ),
              ),
            if (_inlineDraftBusy || _inlineDraft != null || _appliedChip != null || _inlineError != null)
              DxCopilotInlineReviewCard(
                colors: c,
                zh: s.zh,
                loading: _inlineDraftBusy,
                draft: _inlineDraft,
                chip: _appliedChip,
                error: _inlineError,
                tone: _inlineTone,
                canSwitchTone: _inlineDraft != null && (_inlineOriginalText?.trim().isNotEmpty == true),
                canUndo: _inlineOriginalText != null,
                onSelectTone: (t) => _runInlinePolish(overrideTone: t),
                onUndo: _undoInlineCopilot,
                onDismiss: _dismissInlineCopilot,
              )
            else if (!_attachOpen && (s.aiSemiAuto || _manualSummary) && !_semiAutoDismissed)
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: _inputCtrl,
                builder: (_, val, _) {
                  if (val.text.trim().isNotEmpty) return const SizedBox.shrink();
                  final summary = s.cachedCopilotSummary(th);
                  final replies = summary?.suggestedReplies ?? const <DxCopilotSuggestedReplyDto>[];
                  if (!_semiAutoBusy && replies.isEmpty) return const SizedBox.shrink();
                  return DxSemiAutoReplyCard(
                    colors: c,
                    zh: s.zh,
                    loading: _semiAutoBusy,
                    replies: replies,
                    selectedIdx: _semiAutoReplyIdx,
                    onCycle: () => setState(() => _semiAutoReplyIdx = (_semiAutoReplyIdx + 1) % replies.length),
                    onFillToEdit: () {
                      final picked = replies[_semiAutoReplyIdx % replies.length];
                      _applyQuickReply(picked);
                    },
                    onSendNow: () {
                      final picked = replies[_semiAutoReplyIdx % replies.length];
                      _send(overrideText: picked.draftEn);
                    },
                    onDismiss: () => setState(() => _semiAutoDismissed = true),
                  );
                },
              ),
            ValueListenableBuilder<TextEditingValue>(
              valueListenable: _inputCtrl,
              builder: (_, val, _) {
                final seg = smsSegmentInfo(val.text);
                return Align(
                  alignment: Alignment.centerRight,
                  child: Padding(
                    padding: EdgeInsets.only(right: 6, bottom: seg.showMeter ? 6 : 0),
                    child: AnimatedSize(
                      duration: const Duration(milliseconds: 160), curve: DxM.smooth, alignment: Alignment.bottomRight,
                      child: seg.showMeter ? DxSegmentMeterPill(info: seg, colors: c, l: l) : const SizedBox.shrink(),
                    ),
                  ),
                );
              },
            ),
            Container(
              key: _composerKey, height: 52, padding: const EdgeInsets.fromLTRB(6, 4, 5, 4), decoration: _box(c.frostMid, DxRadius.pill, c.rim),
              child: Row(children: [
                DxPress(
                  scale: 0.90, onTap: _pickPhotoDirect,
                  child: Container(
                    width: 36, height: 36, alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: _stagedPhotoBytes != null ? c.accent.withValues(alpha: 0.24) : c.glassLight,
                      shape: BoxShape.circle,
                      border: _stagedPhotoBytes != null ? Border.all(color: c.accent.withValues(alpha: 0.65)) : null,
                    ),
                    child: Icon(Icons.add_photo_alternate_outlined, size: 18, color: _stagedPhotoBytes != null ? c.accent : c.ink),
                  ),
                ),
                const SizedBox(width: 5),
                DxPress(
                  scale: 0.90, onTap: () => _toggleVoiceRecord(line),
                  child: Container(
                    width: 36, height: 36, alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: _recordingVoice
                          ? c.red
                          : (_stagedVoiceBytes != null ? c.accent.withValues(alpha: 0.24) : c.glassLight),
                      shape: BoxShape.circle,
                      border: _stagedVoiceBytes != null && !_recordingVoice ? Border.all(color: c.accent.withValues(alpha: 0.65)) : null,
                    ),
                    child: Icon(
                      _recordingVoice ? Icons.stop_rounded : Icons.graphic_eq_rounded,
                      size: 18,
                      color: _recordingVoice ? Colors.white : (_stagedVoiceBytes != null ? c.accent : c.ink),
                    ),
                  ),
                ),
                const SizedBox(width: 5),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: _inputCtrl,
                  builder: (_, val, _) {
                    final hasDraftText = val.text.trim().isNotEmpty;
                    return DxPress(
                      scale: 0.90,
                      onTap: _inlineDraftBusy
                          ? null
                          : () {
                              if (hasDraftText) {
                                _runInlinePolish();
                              } else {
                                HapticFeedback.selectionClick();
                                setState(() => _semiAutoDismissed = false);
                                _maybeAutoAnalyze(force: true);
                                DxToast.show(s.zh ? '正在刷新小鸟建议 · 也可直接输入中文点我转英文' : 'Refreshing Bird AI · or type Chinese to polish');
                              }
                            },
                      child: Container(
                        width: 34, height: 34, alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: hasDraftText ? c.accent : Colors.transparent,
                          shape: BoxShape.circle,
                          border: Border.all(color: hasDraftText ? c.accent : c.accent.withValues(alpha: 0.45), width: hasDraftText ? 1.5 : 1.0),
                        ),
                        child: _inlineDraftBusy
                            ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: Colors.white))
                            : const DxBirdAvatar(size: 30),
                      ),
                    );
                  },
                ),
                const SizedBox(width: 8),
                Expanded(child: TextField(
                  controller: _inputCtrl, focusNode: _inputFocus, style: DxType.body(c.ink), textInputAction: TextInputAction.send, onSubmitted: (_) => _send(),
                  decoration: InputDecoration(
                    hintText: l.replyHint(th.name(s.zh).split(' ').first), hintStyle: DxType.body(c.inkMuted),
                    border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero,
                  ),
                )),
                const SizedBox(width: 6),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: _inputCtrl,
                  builder: (_, val, _) => DxSkywardSendButton(
                    hasText: val.text.trim().isNotEmpty || _stagedPhotoBytes != null || _stagedVoiceBytes != null,
                    segmentInfo: smsSegmentInfo(val.text),
                    colors: c, controller: _sendBtnCtrl, onSend: _send,
                    onEmptyTap: _startVoiceInput,
                  ),
                ),
              ]),
            ),
          ] else
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12), decoration: _box(th.stopped ? c.redBg : c.frostMid, DxRadius.pill, th.stopped ? c.red : c.rim),
              child: Row(children: [
                Expanded(child: Text(
                  th.stopped ? l.stopBanner : (!th.canReply ? (s.zh ? '短号码或系统发件人不可回复' : 'Short codes cannot be replied to') : (line?.isRecvOnly == true ? l.recvBanner : (s.zh ? '当前线路暂不可发信（已到期或发信开关未开）' : 'Sending unavailable for this line'))),
                  style: DxType.meta(th.stopped ? c.red : c.inkSoft, semi: true),
                )),
                if (line != null && !th.stopped && th.canReply)
                  DxPress(
                    onTap: () { HapticFeedback.selectionClick(); showDxRenewSheet(context, s, c, line); },
                    child: Container(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), decoration: _box(c.focalBg, DxRadius.pill), child: Text(l.upgrade, style: DxType.meta(c.focalInk, semi: true))),
                  ),
              ]),
            ),
        ]),
      );

  Widget _attachChip(DxColors c, IconData icon, String label, String soon, VoidCallback onTap) => DxPress(
        scale: 0.94, onTap: onTap,
        child: Container(
          height: 36, padding: const EdgeInsets.symmetric(horizontal: 12), decoration: _box(c.listSurface, DxRadius.pill, c.rim),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 15, color: c.ink), const SizedBox(width: 6), Text(label, style: DxType.meta(c.ink, semi: true)),
            if (soon.isNotEmpty) ...[const SizedBox(width: 6), Text(soon, style: DxType.meta(c.inkMuted))],
          ]),
        ),
      );
}

class _MessageBubble extends StatelessWidget {
  const _MessageBubble({
    super.key, required this.store, required this.msg, required this.colors, required this.l, required this.zh,
    required this.showStatus, required this.shouldPlayDeliveredShimmer,
    required this.onDeliveredShimmerPlayed, required this.onUndo, required this.onLongPress, required this.onRetry, this.bubbleKey,
    this.isPlayingVoice = false, this.isLoadingVoice = false, this.onPlayVoice,
  });
  final DxStore store;
  final DxMessage msg;
  final DxColors colors;
  final DxL l;
  final bool zh, showStatus, shouldPlayDeliveredShimmer, isPlayingVoice, isLoadingVoice;
  final VoidCallback onDeliveredShimmerPlayed, onLongPress, onRetry;
  final VoidCallback? onPlayVoice;
  final ValueChanged<Rect?> onUndo;
  final Key? bubbleKey;

  BorderRadius _mediaRadius() => BorderRadius.only(
        topLeft: Radius.circular(msg.isOut ? 20 : 6), topRight: Radius.circular(msg.isOut ? 6 : 20),
        bottomLeft: const Radius.circular(20), bottomRight: const Radius.circular(20),
      );

  @override
  Widget build(BuildContext context) {
    final c = colors, maxW = MediaQuery.sizeOf(context).width * 0.80;

    if (msg.kind == DxMsgKind.mmsPhoto) {
      final isFailed = msg.isOut && msg.status == DxMsgStatus.failed;
      final isSending = msg.isOut && msg.status == DxMsgStatus.sending;
      final isDelivered = msg.isOut && msg.status == DxMsgStatus.delivered;
      final bg = isFailed
          ? (c.isLight ? const Color(0xF224191D) : const Color(0xF5FCF2F2))
          : (msg.isOut ? c.bubbleOut : c.bubbleIn);
      final borderCol = isFailed ? (c.isLight ? const Color(0x99EF4444) : const Color(0xA6E06C6C)) : c.rim;
      final textCol = msg.isOut ? c.focalInk : c.ink;
      final mmsCard = Container(
        constraints: BoxConstraints(maxWidth: maxW * 0.88), clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(color: bg, borderRadius: _mediaRadius(), border: Border.all(color: borderCol, width: isFailed ? 1.2 : 1.0)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (msg.mediaUrl != null && msg.mediaUrl!.isNotEmpty)
            _DxMmsImageView(store: store, url: msg.mediaUrl!, colors: c, zh: zh, label: msg.mediaLabel)
          else
            Container(
              height: 112, padding: const EdgeInsets.all(10),
              decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0x66F5C498), Color(0x883A5D8C), Color(0xAA1D2D4C)])),
              child: Align(alignment: Alignment.bottomLeft, child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3), decoration: _box(const Color(0x8C0C101A), DxRadius.pill), child: Text(zh ? '彩信 · 媒体' : 'MMS · Media', style: DxType.meta(c.ink, semi: true))),
                if (msg.mediaLabel != null) Text(msg.mediaLabel!, style: DxType.meta(c.inkSoft)),
              ])),
            ),
          if (msg.mmsSubject != null && msg.mmsSubject!.trim().isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(13, 8, 13, 0),
              child: Text(msg.mmsSubject!.trim(), style: DxType.meta(textCol, semi: true)),
            ),
          if (msg.text.trim().isNotEmpty)
            Padding(padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 9), child: Text(msg.text, style: DxType.body(textCol))),
        ]),
      );
      return Align(
        alignment: msg.isOut ? Alignment.centerRight : Alignment.centerLeft,
        child: Column(crossAxisAlignment: msg.isOut ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
          GestureDetector(onLongPress: onLongPress, child: mmsCard),
          if (isSending)
            _statusPill(c, c.rim, [DxBoundedSendingDot(color: c.amber), const SizedBox(width: 6), Text('${l.sending} · ${msg.time}', style: DxType.meta(c.inkSoft, semi: true, mono: true))])
          else if (isFailed)
            Padding(
              padding: const EdgeInsets.only(top: 6, right: 2),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                DxPress(
                  onTap: onRetry,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4.5),
                    decoration: _box(c.focalBg, DxRadius.pill),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(Icons.refresh_rounded, size: 12.5, color: c.focalInk),
                      const SizedBox(width: 4),
                      Text(l.retry, style: DxType.meta(c.focalInk, semi: true)),
                    ]),
                  ),
                ),
                const SizedBox(width: 8),
                Flexible(child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4.5),
                  decoration: _box(c.glassStrong, DxRadius.pill, c.red.withValues(alpha: 0.42)),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.error_outline_rounded, size: 13, color: c.red),
                    const SizedBox(width: 5),
                    Flexible(child: Text('${l.sendFailed} · ${msg.errorText ?? l.failedDesc}', maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkSoft, semi: true))),
                  ]),
                )),
              ]),
            )
          else if (showStatus && msg.isOut && (msg.status == DxMsgStatus.sent || isDelivered))
            _statusPill(c, isDelivered ? c.green.withValues(alpha: 0.42) : c.rim, [
              Icon(isDelivered ? Icons.done_all_rounded : Icons.check_rounded, size: isDelivered ? 13.5 : 13.0, color: isDelivered ? c.green : c.inkMuted),
              const SizedBox(width: 5), Text('${isDelivered ? l.delivered : l.sent} · ${msg.time}', style: DxType.meta(isDelivered ? c.green : c.inkSoft, semi: true, mono: true)),
            ]),
        ]),
      );
    }

    if (msg.kind == DxMsgKind.voiceNote) {
      const bars = [6.0, 12.0, 16.0, 9.0, 15.0, 18.0, 11.0, 7.0, 14.0, 10.0, 6.0];
      final st = msg.status, isDelivered = st == DxMsgStatus.delivered;
      final fg = msg.isOut ? c.focalInk : c.ink;
      return Align(
        alignment: msg.isOut ? Alignment.centerRight : Alignment.centerLeft,
        child: Column(crossAxisAlignment: msg.isOut ? CrossAxisAlignment.end : CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          DxPress(
            scale: 0.96,
            onTap: onPlayVoice ?? () {},
            child: Container(
              constraints: BoxConstraints(maxWidth: maxW),
              padding: const EdgeInsets.fromLTRB(10, 9, 14, 9),
              decoration: BoxDecoration(
                color: msg.isOut ? c.bubbleOut : c.bubbleIn,
                borderRadius: _mediaRadius(),
                border: Border.all(color: isPlayingVoice ? c.accent : c.rim),
              ),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Container(
                    width: 30, height: 30, alignment: Alignment.center,
                    decoration: BoxDecoration(color: msg.isOut ? c.focalInk : c.focalBg, shape: BoxShape.circle),
                    child: isLoadingVoice
                        ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 1.8, color: msg.isOut ? c.focalBg : c.focalInk))
                        : Icon(isPlayingVoice ? Icons.stop_rounded : Icons.play_arrow_rounded, size: 17, color: msg.isOut ? c.focalBg : c.focalInk),
                  ),
                  const SizedBox(width: 10),
                  for (final h in bars)
                    Container(
                      width: 2.5, height: h, margin: const EdgeInsets.symmetric(horizontal: 1.5),
                      decoration: _box(isPlayingVoice ? c.accent : (msg.isOut ? c.focalInk.withValues(alpha: 0.72) : c.inkSoft), DxRadius.pill),
                    ),
                  const SizedBox(width: 10),
                  Text(
                    isPlayingVoice ? (zh ? '播放中' : 'Playing') : (msg.voiceDuration ?? (zh ? '语音' : 'Audio')),
                    style: DxType.meta(fg, mono: msg.voiceDuration != null && !isPlayingVoice),
                  ),
                ]),
                if (msg.text.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(msg.text, style: DxType.body(fg)),
                ],
              ]),
            ),
          ),
          if (msg.isOut && st == DxMsgStatus.sending)
            _statusPill(c, c.rim, [
              SizedBox(width: 11, height: 11, child: CircularProgressIndicator(strokeWidth: 1.6, color: c.inkMuted)),
              const SizedBox(width: 6), Text(l.sending, style: DxType.meta(c.inkMuted)),
            ])
          else if (msg.isOut && st == DxMsgStatus.uncertain)
            _statusPill(c, c.amber.withValues(alpha: 0.55), [
              Icon(Icons.help_outline_rounded, size: 12.5, color: c.amber), const SizedBox(width: 5),
              Text(l.uncertain, style: DxType.meta(c.amber, semi: true)),
            ])
          else if (msg.isOut && st == DxMsgStatus.failed)
            DxPress(
              onTap: onRetry,
              child: _statusPill(c, c.red.withValues(alpha: 0.55), [
                Icon(Icons.refresh_rounded, size: 12.5, color: c.red), const SizedBox(width: 5),
                Flexible(child: Text('${msg.errorText ?? l.sendFailed} · ${l.retry}', maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.red, semi: true))),
              ]),
            )
          else if (showStatus && msg.isOut && (st == DxMsgStatus.sent || isDelivered))
            _statusPill(c, isDelivered ? c.green.withValues(alpha: 0.42) : c.rim, [
              Icon(isDelivered ? Icons.done_all_rounded : Icons.check_rounded, size: isDelivered ? 13.5 : 13.0, color: isDelivered ? c.green : c.inkMuted),
              const SizedBox(width: 5), Text('${isDelivered ? l.delivered : l.sent} · ${msg.time}', style: DxType.meta(isDelivered ? c.green : c.inkSoft, semi: true, mono: true)),
            ]),
        ]),
      );
    }

    if (!msg.isOut) {
      return Align(
        alignment: Alignment.centerLeft,
        child: GestureDetector(
          onLongPress: onLongPress,
          child: Container(
            constraints: BoxConstraints(maxWidth: maxW), padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 11),
            decoration: BoxDecoration(
              color: c.bubbleIn, border: Border.all(color: c.rim),
              borderRadius: const BorderRadius.only(topLeft: Radius.circular(20), topRight: Radius.circular(20), bottomLeft: Radius.circular(6), bottomRight: Radius.circular(20)),
              boxShadow: const [BoxShadow(color: Color(0x1E050814), blurRadius: 4, offset: Offset(0, 1.5))],
            ),
            child: Text(msg.text, style: DxType.body(c.ink)),
          ),
        ),
      );
    }

    final st = msg.status, isPending = st == DxMsgStatus.glidingPending, isSending = st == DxMsgStatus.sending;
    final isDelivered = st == DxMsgStatus.delivered, isFailed = st == DxMsgStatus.failed;
    // Keep failed bubbles high-contrast and harmonious over the sky: solid tinted surface + crisp normal ink + soft coral rim.
    final outTextCol = c.focalInk;
    final baseBg = isFailed
        ? (c.isLight ? const Color(0xF224191D) : const Color(0xF5FCF2F2))
        : c.bubbleOut;
    final failBorder = c.isLight ? const Color(0x99EF4444) : const Color(0xA6E06C6C);
    final borderCol = isFailed
        ? failBorder
        : st == DxMsgStatus.uncertain
            ? c.amber.withValues(alpha: 0.68)
            : isPending
                ? c.accent.withValues(alpha: 0.24)
                : (c.isLight ? const Color(0x26FFFFFF) : const Color(0xCCFFFFFF));

    Widget card = Container(
      key: bubbleKey, constraints: BoxConstraints(maxWidth: maxW), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
      decoration: BoxDecoration(
        color: isSending ? baseBg.withValues(alpha: baseBg.a * 0.92) : baseBg,
        borderRadius: kDxOutBubbleRadius, border: Border.all(color: borderCol, width: isFailed ? 1.2 : 1.0),
        boxShadow: const [BoxShadow(color: Color(0x22050814), blurRadius: 4, offset: Offset(0, 1.5))],
      ),
      child: Text(msg.text, style: DxType.body(isSending ? outTextCol.withValues(alpha: outTextCol.a * 0.92) : outTextCol)),
    );

    if (isPending) {
      card = DxPullToUndoBubble(enabled: true, colors: c, l: l, onPullUndo: onUndo, child: DxGlidingPendingFrame(pendingUntil: msg.pendingUntil, glowColor: c.accent, child: card));
    } else if (isDelivered) {
      card = DxDeliveredShimmer(trigger: shouldPlayDeliveredShimmer, onPlayed: onDeliveredShimmerPlayed, tint: c.accent, child: card);
    }

    return Align(
      alignment: Alignment.centerRight,
      child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
        GestureDetector(onLongPress: onLongPress, child: card),
        if (isPending)
          Padding(
            padding: const EdgeInsets.only(top: 6, right: 2),
            child: DxPress(
              scale: 0.93, onTap: () => onUndo(null),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4), decoration: _box(c.frostMid, DxRadius.pill, c.accent.withValues(alpha: 0.60)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.undo_rounded, size: 13, color: c.accent), const SizedBox(width: 5), Text(l.glidingPendingUndo, style: DxType.meta(c.accent, semi: true))]),
              ),
            ),
          )
        else if (isSending)
          _statusPill(c, c.rim, [DxBoundedSendingDot(color: c.amber), const SizedBox(width: 6), Text('${l.sending} · ${msg.time}', style: DxType.meta(c.inkSoft, semi: true, mono: true))])
        else if (st == DxMsgStatus.uncertain)
          Padding(
            padding: const EdgeInsets.only(top: 6, right: 2),
            child: ConstrainedBox(
              constraints: BoxConstraints(maxWidth: maxW),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5), decoration: _box(c.glass, 14, c.amber.withValues(alpha: 0.58)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
                  Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.schedule_rounded, size: 12.5, color: c.amber), const SizedBox(width: 5), Text('${l.uncertain} · ${msg.time}', style: DxType.meta(c.amber, semi: true, mono: true))]),
                  const SizedBox(height: 2), Text(l.uncertainDesc, textAlign: TextAlign.right, style: DxType.meta(c.inkSoft)),
                ]),
              ),
            ),
          )
        else if (isFailed)
          Padding(
            padding: const EdgeInsets.only(top: 6, right: 2),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              DxPress(
                onTap: onRetry,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4.5),
                  decoration: _box(c.focalBg, DxRadius.pill),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.refresh_rounded, size: 12.5, color: c.focalInk),
                    const SizedBox(width: 4),
                    Text(l.retry, style: DxType.meta(c.focalInk, semi: true)),
                  ]),
                ),
              ),
              const SizedBox(width: 8),
              Flexible(child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4.5),
                decoration: _box(c.glassStrong, DxRadius.pill, c.red.withValues(alpha: 0.42)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.error_outline_rounded, size: 13, color: c.red),
                  const SizedBox(width: 5),
                  Flexible(
                    child: Text(
                      '${l.sendFailed} · ${msg.errorText ?? l.failedDesc}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: DxType.meta(c.inkSoft, semi: true),
                    ),
                  ),
                ]),
              )),
            ]),
          )
        else if (showStatus && (st == DxMsgStatus.sent || isDelivered))
          _statusPill(c, isDelivered ? c.green.withValues(alpha: 0.42) : c.rim, [
            Icon(isDelivered ? Icons.done_all_rounded : Icons.check_rounded, size: isDelivered ? 13.5 : 13.0, color: isDelivered ? c.green : c.inkMuted),
            const SizedBox(width: 5), Text('${isDelivered ? l.delivered : l.sent} · ${msg.time}', style: DxType.meta(isDelivered ? c.green : c.inkSoft, semi: true, mono: true)),
          ]),
      ]),
    );
  }

  Widget _statusPill(DxColors c, Color borderCol, List<Widget> children) => Padding(
        padding: const EdgeInsets.only(top: 6, right: 2),
        child: Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5), decoration: _box(c.glass, DxRadius.pill, borderCol), child: Row(mainAxisSize: MainAxisSize.min, children: children)),
      );
}

class _DxRenameContactSheet extends StatefulWidget {
  const _DxRenameContactSheet({required this.store, required this.thread, required this.colors});
  final DxStore store;
  final DxThread thread;
  final DxColors colors;
  @override
  State<_DxRenameContactSheet> createState() => _DxRenameContactSheetState();
}

class _DxRenameContactSheetState extends State<_DxRenameContactSheet> {
  late final TextEditingController _ctrl;
  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    final cur = widget.thread.name(widget.store.zh);
    _ctrl = TextEditingController(text: cur == widget.thread.displayPeer ? '' : cur);
    Future<void>.delayed(const Duration(milliseconds: 200), () { if (mounted) _focus.requestFocus(); });
  }

  @override void dispose() { _focus.dispose(); _ctrl.dispose(); super.dispose(); }

  void _save() {
    HapticFeedback.selectionClick(); FocusManager.instance.primaryFocus?.unfocus();
    widget.store.renameThread(widget.thread, _ctrl.text); Navigator.pop(context);
    DxToast.show(widget.store.zh ? '备注已保存' : 'Nickname saved');
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors, zh = widget.store.zh, bot = MediaQuery.viewPaddingOf(context).bottom;
    return Container(
      padding: EdgeInsets.fromLTRB(20, 10, 20, bot + 18),
      decoration: BoxDecoration(color: c.sheet, borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Center(child: Container(width: 36, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: _box(c.rimStrong, DxRadius.pill))),
        Text(zh ? '联系人备注' : 'Contact Nickname', style: DxType.title(c.ink)), const SizedBox(height: 4),
        Text(widget.thread.displayPeer, style: DxType.meta(c.inkMuted, mono: true)), const SizedBox(height: 14),
        Container(
          height: 48, padding: const EdgeInsets.symmetric(horizontal: 14), decoration: _box(c.field, 14),
          child: Center(child: TextField(
            controller: _ctrl, focusNode: _focus, style: DxType.body(c.ink), textInputAction: TextInputAction.done, onSubmitted: (_) => _save(),
            decoration: InputDecoration(hintText: zh ? '输入备注名（留空恢复号码）' : 'Nickname (blank to clear)', hintStyle: DxType.body(c.inkFaint), border: InputBorder.none, isDense: true, contentPadding: EdgeInsets.zero),
          )),
        ),
        const SizedBox(height: 16),
        Row(children: [
          Expanded(child: DxPress(onTap: () { FocusManager.instance.primaryFocus?.unfocus(); Navigator.pop(context); }, child: Container(height: 46, alignment: Alignment.center, decoration: _box(c.field, 13), child: Text(zh ? '取消' : 'Cancel', style: DxType.sub(c.inkSoft, semi: true))))),
          const SizedBox(width: 10),
          Expanded(child: DxPress(onTap: _save, child: Container(height: 46, alignment: Alignment.center, decoration: _box(c.focalBg, 13), child: Text(zh ? '保存' : 'Save', style: DxType.sub(c.focalInk, semi: true))))),
        ]),
      ]),
    );
  }
}

class _DxMmsImageView extends StatefulWidget {
  const _DxMmsImageView({required this.store, required this.url, required this.colors, required this.zh, this.label});
  final DxStore store;
  final String url;
  final DxColors colors;
  final bool zh;
  final String? label;
  @override
  State<_DxMmsImageView> createState() => _DxMmsImageViewState();
}

class _DxMmsImageViewState extends State<_DxMmsImageView> {
  late Future<Uint8List?> _future;

  @override
  void initState() {
    super.initState();
    _future = widget.store.api.fetchMediaBytes(widget.url);
  }

  @override
  void didUpdateWidget(covariant _DxMmsImageView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) _future = widget.store.api.fetchMediaBytes(widget.url);
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.colors;
    return FutureBuilder<Uint8List?>(
      future: _future,
      builder: (_, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return Container(
            height: 150,
            width: double.infinity,
            alignment: Alignment.center,
            color: c.glassLight,
            child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: c.accent)),
          );
        }
        final bytes = snap.data;
        if (bytes != null && bytes.isNotEmpty) {
          return ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 240, minHeight: 96),
            child: Image.memory(bytes, width: double.infinity, fit: BoxFit.cover, errorBuilder: (_, _, _) => _fallback(c)),
          );
        }
        return _fallback(c);
      },
    );
  }

  Widget _fallback(DxColors c) => Container(
        height: 108,
        width: double.infinity,
        padding: const EdgeInsets.all(12),
        color: c.glassLight,
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          Icon(Icons.image_outlined, size: 26, color: c.inkMuted),
          const SizedBox(height: 6),
          Text(widget.label ?? (widget.zh ? '彩信图片' : 'MMS Media'), maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted)),
        ]),
      );
}
