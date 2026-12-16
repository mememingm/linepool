import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import '../core/sender.dart';
import 'call_screen.dart';
import 'copilot_fx.dart';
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
import 'voice_record_fx.dart';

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
  late final String _draftKey = widget.store.draftKeyForThread(widget.thread.leaseId, widget.thread.peer);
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
  String? _inlineOriginalText, _lastAppliedCopilotText, _inlineError;
  DxCopilotDraftDto? _inlineDraft;
  DxCopilotSuggestedReplyDto? _appliedChip;
  int _inlineReqSeq = 0;
  bool _semiAutoBusy = false;
  int _semiAutoReplyIdx = 0;
  String? _semiAutoError;
  String? _aiAutoFilledText;
  String? _aiDismissedKey;
  Uint8List? _stagedPhotoBytes;
  String? _stagedPhotoName, _stagedPhotoType, _stagedPhotoBase64;
  bool _sendingMms = false;
  bool _recordingVoice = false;
  bool _finishingVoice = false;
  bool _voiceMode = false;
  bool _voiceHoldActive = false;
  int _voiceHoldSeq = 0;
  Offset _voiceHoldStartPos = Offset.zero;
  DxVoiceHoldZone _voiceHoldZone = DxVoiceHoldZone.send;
  List<double> _voiceAmps = List<double>.filled(19, 0.12);
  int _voiceAmpTick = 0;
  Timer? _ampTimer;
  int _recordSeconds = 0;
  Timer? _recordTimer;
  Uint8List? _stagedVoiceBytes;
  String? _stagedVoiceName, _stagedVoiceType, _stagedVoiceBase64;
  int _stagedVoiceDurationSec = 0;
  String? _playingVoiceId;
  String? _loadingVoiceId;
  DxEmployeeAutopilotStatusDto? _autopilotStatus;
  bool _autopilotBusy = false;

  @override
  void initState() {
    super.initState();
    widget.store.markThreadRead(widget.thread);
    widget.store.loadThreadDetail(widget.thread);
    widget.store.activeThreadVersion.addListener(_onThreadUpdated);
    if (widget.store.isTeamMember) unawaited(_loadAutopilotStatus());
    Native.setVoicePlayDoneListener((id) {
      if (mounted && _playingVoiceId == id) setState(() => _playingVoiceId = null);
    });
    final savedDraft = widget.store.draftForThread(widget.thread);
    if (savedDraft != null && savedDraft.trim().isNotEmpty) {
      _inputCtrl.text = savedDraft;
      _inputCtrl.selection = TextSelection.collapsed(offset: savedDraft.length);
    }
    _inputCtrl.addListener(_onDraftInputChanged);
    _prefillFromCacheSync();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scrollToBottom(false);
      _syncAiAutoPrefill();
      _maybeAutoAnalyze();
    });
  }

  void _onDraftInputChanged() {
    final text = _inputCtrl.text;
    if (_aiAutoFilledText != null && text == _aiAutoFilledText) return;
    widget.store.saveDraft(_draftKey, text);
  }

  /// Synchronously populates cached AI reply before frame 0 so the slide-in transition has zero jump.
  void _prefillFromCacheSync() {
    if (_inputCtrl.text.isNotEmpty) return;
    final s = widget.store, th = widget.thread;
    final line = s.lineForLease(th.leaseId);
    final canSend = line?.canSend == true && th.canReply && !th.stopped;
    final summary = s.cachedCopilotSummary(th);
    final isRisk = summary?.category == 'RISK_SUSPECT';
    final replies = s.suggestedRepliesForThread(th);
    if (!s.aiSemiAuto || !canSend || isRisk || replies.isEmpty) return;
    final draft = replies[_semiAutoReplyIdx % replies.length].draftEn;
    _inputCtrl.text = draft;
    _inputCtrl.selection = TextSelection.collapsed(offset: draft.length);
    _aiAutoFilledText = draft;
  }

  String? _latestInboundId(DxThread th) {
    for (int i = th.messages.length - 1; i >= 0; i--) {
      if (!th.messages[i].isOut) return th.messages[i].id;
    }
    return null;
  }

  String? _currentSummaryKey(DxThread th, DxCopilotSummaryDto? summary, List<DxCopilotSuggestedReplyDto> replies) {
    if (summary == null || replies.isEmpty) return null;
    final anchor = _latestInboundId(th) ?? th.lastAt?.millisecondsSinceEpoch.toString() ?? '0';
    return '${th.leaseId}|${th.peer}|$anchor|${summary.summaryZh}|${replies.first.draftEn}';
  }

  /// Auto-prefills the unified bottom composer with the best AI reply in AI Auto mode (never auto-focuses keyboard).
  void _syncAiAutoPrefill({bool forceReplace = false}) {
    if (!mounted) return;
    final s = widget.store, th = widget.thread;
    final line = s.lineForLease(th.leaseId);
    final canSend = line?.canSend == true && th.canReply && !th.stopped;
    final summary = s.cachedCopilotSummary(th);
    final isRisk = summary?.category == 'RISK_SUSPECT';
    final replies = s.suggestedRepliesForThread(th);
    final summaryKey = _currentSummaryKey(th, summary, replies);

    if (isRisk && _aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
      _inputCtrl.clear();
      setState(() => _aiAutoFilledText = null);
      return;
    }
    if (!s.aiSemiAuto ||
        !canSend ||
        isRisk ||
        replies.isEmpty ||
        _voiceMode ||
        _stagedPhotoBytes != null ||
        _stagedVoiceBytes != null ||
        _inlineDraftBusy ||
        _inlineDraft != null ||
        _appliedChip != null) {
      return;
    }
    if (!forceReplace && summaryKey != null && _aiDismissedKey == summaryKey) return;
    final activeReply = replies[_semiAutoReplyIdx % replies.length];
    final cur = _inputCtrl.text;
    if (forceReplace || cur.isEmpty || cur == _aiAutoFilledText) {
      if (cur != activeReply.draftEn) {
        _inputCtrl.text = activeReply.draftEn;
        _inputCtrl.selection = TextSelection.collapsed(offset: activeReply.draftEn.length);
      }
      if (_aiAutoFilledText != activeReply.draftEn) {
        setState(() => _aiAutoFilledText = activeReply.draftEn);
      }
    }
  }

  void _cycleAiAutoReply(List<DxCopilotSuggestedReplyDto> replies) {
    HapticFeedback.selectionClick();
    if (replies.length > 1) {
      setState(() {
        _semiAutoReplyIdx = (_semiAutoReplyIdx + 1) % replies.length;
        _aiDismissedKey = null;
      });
      _syncAiAutoPrefill(forceReplace: true);
    } else {
      _aiDismissedKey = null;
      _maybeAutoAnalyze(force: true);
    }
  }

  void _dismissAiAutoDraft(String? summaryKey) {
    HapticFeedback.selectionClick();
    _inputCtrl.clear();
    setState(() {
      _aiAutoFilledText = null;
      _aiDismissedKey = summaryKey;
    });
  }

  void _restoreAiAutoDraft() {
    HapticFeedback.selectionClick();
    setState(() => _aiDismissedKey = null);
    _syncAiAutoPrefill(forceReplace: true);
  }

  void _onThreadUpdated() {
    if (!mounted) return;
    final liveLine = widget.store.lineForLease(widget.thread.leaseId);
    final canVoice = liveLine?.canSend == true && liveLine?.canMmsVoice == true && widget.thread.canReply && !widget.thread.stopped;
    if (!canVoice) {
      if (_recordingVoice) unawaited(_cancelVoiceRecord());
      if (_voiceMode) setState(() => _voiceMode = false);
    }
    _syncAiAutoPrefill();
    _maybeAutoAnalyze();
  }

  bool _hasInbound(DxThread th) =>
      _latestInboundId(th) != null || (!th.loadedFull && th.lastDirection == 'IN');

  Future<void> _maybeAutoAnalyze({bool force = false}) async {
    if (!mounted) return;
    final s = widget.store, th = widget.thread;
    if (!s.aiSemiAuto && !force) return;
    if (_semiAutoBusy) return;
    if (!_hasInbound(th)) return;
    if (!force && !s.isCopilotSummaryStale(th)) {
      _syncAiAutoPrefill();
      return;
    }
    if (mounted) {
      setState(() {
        _semiAutoBusy = true;
        _semiAutoError = null;
      });
    }
    try {
      await s.summarizeThread(th, force: force);
      if (mounted) {
        setState(() {
          _semiAutoBusy = false;
          _semiAutoError = null;
          _semiAutoReplyIdx = 0;
        });
        _syncAiAutoPrefill(forceReplace: force);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _semiAutoBusy = false;
          _semiAutoError = dxErrorText(e, zh: s.zh);
        });
      }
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
      onError: (err) { if (mounted) DxToast.show(err, isError: true); },
    );
    if (msg == null) return;

    final curSummaryKey = _currentSummaryKey(
      widget.thread,
      widget.store.cachedCopilotSummary(widget.thread),
      widget.store.suggestedRepliesForThread(widget.thread),
    );
    _pendingBubbleKeys[msg.id] = GlobalKey();
    _inlineReqSeq++;
    setState(() {
      _inFlightMsgId = msg.id;
      _inlineDraftBusy = false;
      _inlineDraft = null;
      _appliedChip = null;
      _inlineOriginalText = null;
      _lastAppliedCopilotText = null;
      _inlineError = null;
      _aiAutoFilledText = null;
      if (curSummaryKey != null) _aiDismissedKey = curSummaryKey;
      if (_autopilotStatus != null && _autopilotStatus!.lineMode == 'AUTOPILOT') {
        _autopilotStatus = _autopilotStatus!.withPeerTakeover(
          widget.thread.peer,
          true,
          reason: widget.store.zh ? '手动发送后已自动暂停本对话 AI 托管' : 'AI paused after manual reply',
        );
      }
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
        final startRect = startComposerRect == null ? null : Rect.fromLTWH(startComposerRect.left + 16, startComposerRect.top + 8, (startComposerRect.width - 32).clamp(120.0, 280.0), 44);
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
      final targetRect = Rect.fromLTWH(composerRect.left + 16, composerRect.top + 8, (composerRect.width - 32).clamp(120.0, 280.0), 44);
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

  Future<void> _pickPhotoDirect() async {
    if (_sendingMms) return;
    HapticFeedback.selectionClick();
    if (_attachOpen) setState(() => _attachOpen = false);
    final res = await Native.pickImage();
    if (!mounted || res == null) return;
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) return;
    if (_aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
      _inputCtrl.clear();
    }
    setState(() {
      _aiAutoFilledText = null;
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

  void _showMmsVoiceUpgradeToast(DxLine? line) {
    final zh = widget.store.zh;
    final team = widget.store.isTeamMember;
    DxToast.show(
      team
          ? (zh ? '该号码未开通彩信语音档，请联系团队管理员在后台开通' : 'MMS Voice is not enabled on this line — ask your team admin')
          : (zh ? '发送语音或上传音频需开通「彩信语音」或「全能通话」档' : 'Voice messages & audio upload require the MMS Voice or Voice Call tier'),
      hold: const Duration(seconds: 4),
      actionLabel: !team && line != null ? (zh ? '去升级' : 'Upgrade') : null,
      onAction: team || line == null
          ? null
          : () => dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: line))),
    );
  }

  void _toggleVoiceInputMode() {
    if (_recordingVoice || _finishingVoice) return;
    final liveLine = widget.store.lineForLease(widget.thread.leaseId);
    if (!_voiceMode) {
      if (liveLine == null || !liveLine.canMmsVoice) {
        _showMmsVoiceUpgradeToast(liveLine);
        return;
      }
      HapticFeedback.selectionClick();
      _inputFocus.unfocus();
      if (_aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
        _inputCtrl.clear();
      }
      setState(() {
        _voiceMode = true;
        _attachOpen = false;
        _aiAutoFilledText = null;
      });
    } else {
      HapticFeedback.selectionClick();
      setState(() => _voiceMode = false);
      _inputFocus.requestFocus();
    }
  }

  /// Picks a local audio file (MP3 / M4A / OGG / WAV <= 5 MB) and stages it for preview & sending.
  Future<void> _pickAudioDirect() async {
    if (_sendingMms || _recordingVoice) return;
    final zh = widget.store.zh;
    final liveLine = widget.store.lineForLease(widget.thread.leaseId);
    if (liveLine == null || !liveLine.canMmsVoice) {
      _showMmsVoiceUpgradeToast(liveLine);
      return;
    }
    HapticFeedback.selectionClick();
    if (_attachOpen) setState(() => _attachOpen = false);
    final res = await Native.pickAudio();
    if (!mounted || res == null) return;
    final err = res['error'] as String?;
    if (err == 'TOO_LARGE') {
      DxToast.show(zh ? '音频文件不能超过 5 MB，请压缩或换一个文件' : 'Audio file must be under 5 MB');
      return;
    }
    if (err == 'UNSUPPORTED_TYPE') {
      DxToast.show(zh ? '暂仅支持 MP3 / M4A / OGG / WAV 格式音频' : 'Only MP3, M4A, OGG, and WAV audio files are supported');
      return;
    }
    if (err == 'READ_FAILED') {
      DxToast.show(zh ? '无法读取该音频文件或文件为空，请换一个文件' : 'Audio file is empty or unreadable');
      return;
    }
    final b64 = res['base64'] as String?;
    if (b64 == null || b64.isEmpty) {
      DxToast.show(zh ? '无法读取该音频文件，请重试' : 'Could not read that audio file');
      return;
    }
    if (_playingVoiceId != null) {
      await Native.stopVoicePlay();
      if (!mounted) return;
      setState(() => _playingVoiceId = null);
    }
    HapticFeedback.lightImpact();
    if (_aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
      _inputCtrl.clear();
    }
    setState(() {
      _aiAutoFilledText = null;
      _stagedPhotoBytes = null;
      _stagedPhotoName = null;
      _stagedPhotoType = null;
      _stagedPhotoBase64 = null;
      _stagedVoiceName = (res['fileName'] as String?) ?? 'audio.m4a';
      _stagedVoiceType = (res['contentType'] as String?) ?? 'audio/mp4';
      _stagedVoiceBase64 = b64;
      _stagedVoiceBytes = base64Decode(b64);
      _stagedVoiceDurationSec = (res['durationSec'] as num?)?.toInt() ?? 0;
    });
  }

  void _stopVoiceTimers() {
    _recordTimer?.cancel();
    _recordTimer = null;
    _ampTimer?.cancel();
    _ampTimer = null;
  }

  /// WeChat-style press-down on "Hold to Talk": starts native AAC recording & opens live waveform HUD.
  Future<void> _onVoiceHoldStart(Offset globalPos) async {
    if (_sendingMms || _recordingVoice || _finishingVoice || _voiceHoldActive) return;
    final zh = widget.store.zh;
    final liveLine = widget.store.lineForLease(widget.thread.leaseId);
    if (liveLine == null || !liveLine.canMmsVoice) {
      _showMmsVoiceUpgradeToast(liveLine);
      return;
    }
    final seq = ++_voiceHoldSeq;
    _voiceHoldActive = true;
    _voiceHoldStartPos = globalPos;
    _voiceHoldZone = DxVoiceHoldZone.send;

    final okMic = await Native.askMic();
    if (!mounted || seq != _voiceHoldSeq) return;
    if (!okMic) {
      _voiceHoldActive = false;
      DxToast.show(zh ? '请允许麦克风权限以录制语音消息' : 'Microphone permission is required to record voice notes');
      return;
    }
    if (!_voiceHoldActive) {
      DxToast.show(zh ? '按住时间太短，请按住不松手说话' : 'Hold down longer to record');
      return;
    }
    if (_playingVoiceId != null) {
      await Native.stopVoicePlay();
      if (!mounted) return;
      setState(() => _playingVoiceId = null);
      if (seq != _voiceHoldSeq || !_voiceHoldActive) return;
    }

    final started = await Native.startVoiceRecord();
    if (!mounted) {
      if (started) unawaited(Native.cancelVoiceRecord());
      return;
    }
    if (seq != _voiceHoldSeq) return;
    if (!started) {
      _voiceHoldActive = false;
      DxToast.show(zh ? '无法启动录音，请稍后重试' : 'Could not start audio recording');
      return;
    }
    if (!_voiceHoldActive) {
      // User already lifted finger while MediaRecorder was initializing -> discard cleanly.
      unawaited(Native.cancelVoiceRecord());
      DxToast.show(zh ? '说话时间太短，已取消' : 'Recording too short');
      return;
    }

    HapticFeedback.mediumImpact();
    _stopVoiceTimers();
    setState(() {
      _attachOpen = false;
      _recordingVoice = true;
      _recordSeconds = 0;
      _voiceHoldZone = DxVoiceHoldZone.send;
      _voiceAmps = List<double>.filled(19, 0.12);
      _voiceAmpTick = 0;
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
        unawaited(_finishVoiceHold(autoReachedLimit: true));
        return;
      }
      setState(() => _recordSeconds++);
    });

    _ampTimer = Timer.periodic(const Duration(milliseconds: 110), (t) async {
      if (!mounted || !_recordingVoice) {
        t.cancel();
        return;
      }
      final amp = await Native.voiceRecordAmplitude();
      if (!mounted || !_recordingVoice) return;
      setState(() {
        _voiceAmpTick++;
        _voiceAmps = pushAmplitudeSample(_voiceAmps, amp, _voiceAmpTick);
      });
    });
  }

  void _onVoiceHoldMove(Offset globalPos) {
    if (!_recordingVoice) return;
    final nextZone = resolveVoiceHoldZone(globalPos, _voiceHoldStartPos, MediaQuery.sizeOf(context));
    if (nextZone != _voiceHoldZone) {
      HapticFeedback.selectionClick();
      setState(() => _voiceHoldZone = nextZone);
    }
  }

  void _onVoiceHoldEnd() {
    _voiceHoldActive = false;
    if (!_recordingVoice) return;
    unawaited(_finishVoiceHold());
  }

  void _onVoiceHoldCancel() {
    _voiceHoldActive = false;
    if (!_recordingVoice) return;
    unawaited(_cancelVoiceRecord());
  }

  Future<void> _finishVoiceHold({bool autoReachedLimit = false}) async {
    _voiceHoldActive = false;
    _stopVoiceTimers();
    if (!_recordingVoice || _finishingVoice) return;
    final zone = autoReachedLimit ? DxVoiceHoldZone.send : _voiceHoldZone;
    final elapsedSec = _recordSeconds;
    final zh = widget.store.zh;

    // Flip flags synchronously BEFORE awaiting native I/O to block re-entrant pointer-up / timer races.
    _finishingVoice = true;
    setState(() {
      _recordingVoice = false;
      _recordSeconds = 0;
      _voiceHoldZone = DxVoiceHoldZone.send;
    });

    try {
      if (zone == DxVoiceHoldZone.cancel) {
        HapticFeedback.selectionClick();
        await Native.cancelVoiceRecord();
        if (mounted) DxToast.show(zh ? '已取消语音录制' : 'Voice recording cancelled');
        return;
      }

      final res = await Native.stopVoiceRecord();
      if (!mounted) return;
      if (res == null) {
        DxToast.show(zh ? '说话时间太短，已取消' : 'Recording too short');
        return;
      }
      final b64 = res['base64'] as String?;
      if (b64 == null || b64.isEmpty) return;

      final fileName = (res['fileName'] as String?) ?? 'voice.m4a';
      final contentType = (res['contentType'] as String?) ?? 'audio/mp4';
      final bytes = base64Decode(b64);
      final durSec = (res['durationSec'] as num?)?.toInt() ?? (elapsedSec > 0 ? elapsedSec : 1);

      if (zone == DxVoiceHoldZone.preview) {
        HapticFeedback.lightImpact();
        setState(() {
          _stagedVoiceName = fileName;
          _stagedVoiceType = contentType;
          _stagedVoiceBase64 = b64;
          _stagedVoiceBytes = bytes;
          _stagedVoiceDurationSec = durSec;
        });
        return;
      }

      // Default WeChat flow: release to send immediately!
      setState(() {
        _stagedVoiceName = fileName;
        _stagedVoiceType = contentType;
        _stagedVoiceBase64 = b64;
        _stagedVoiceBytes = bytes;
        _stagedVoiceDurationSec = durSec;
      });
      await _sendStagedVoice();
    } finally {
      _finishingVoice = false;
    }
  }

  Future<void> _cancelVoiceRecord() async {
    _voiceHoldActive = false;
    _stopVoiceTimers();
    if (!_recordingVoice || _finishingVoice) return;
    _finishingVoice = true;
    setState(() {
      _recordingVoice = false;
      _recordSeconds = 0;
      _voiceHoldZone = DxVoiceHoldZone.send;
    });
    try {
      await Native.cancelVoiceRecord();
    } finally {
      _finishingVoice = false;
    }
  }

  void _clearStagedVoice() {
    if (_sendingMms) return;
    if (_playingVoiceId == '__staged__') {
      unawaited(Native.stopVoicePlay());
      _playingVoiceId = null;
    }
    if (_aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
      _inputCtrl.clear();
    }
    setState(() {
      _aiAutoFilledText = null;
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
    final liveLine = widget.store.lineForLease(widget.thread.leaseId);
    if (liveLine == null || !liveLine.canMmsVoice) {
      _showMmsVoiceUpgradeToast(liveLine);
      return;
    }
    final b64 = _stagedVoiceBase64!;
    final bytes = _stagedVoiceBytes;
    final name = _stagedVoiceName ?? 'voice.m4a';
    final type = _stagedVoiceType ?? 'audio/mp4';
    final durLabel = _stagedVoiceDurationSec > 0 ? _fmtVoiceSec(_stagedVoiceDurationSec) : null;
    final caption = _inputCtrl.text.trim();
    if (_playingVoiceId == '__staged__') {
      await Native.stopVoicePlay();
      if (!mounted) return;
      setState(() => _playingVoiceId = null);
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
      });
      await widget.store.sendMmsMessage(
        widget.thread,
        content: caption,
        mediaType: 'audio',
        mediaUrls: [uploaded.url],
        mediaLabel: uploaded.fileName,
        voiceDuration: durLabel,
        onError: (err) { if (mounted) DxToast.show(err, isError: true); },
      );
      if (mounted) WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(true));
    } catch (e) {
      if (mounted) {
        setState(() => _sendingMms = false);
        DxToast.show(dxErrorText(e, zh: zh), isError: true);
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
    final mime = (id == '__staged__' ? (_stagedVoiceType ?? '') : '').toLowerCase();
    final ext = (mime.contains('mpeg') || src.contains('.mp3'))
        ? 'mp3'
        : ((mime.contains('ogg') || src.contains('.ogg'))
            ? 'ogg'
            : ((mime.contains('wav') || src.contains('.wav')) ? 'wav' : 'm4a'));
    final ok = await Native.playVoiceBase64(id: id, base64: base64Encode(bytes), ext: ext);
    if (!mounted) return;
    if (ok) {
      setState(() => _playingVoiceId = id);
    } else {
      DxToast.show(zh ? '语音播放失败，音频格式暂不支持' : 'Could not play this audio format');
    }
  }

  void _callDirectFromChat(DxThread th) {
    final zh = widget.store.zh;
    setState(() => _attachOpen = false);
    final liveLine = widget.store.lineForLease(th.leaseId);
    if (liveLine == null) return;
    if (!liveLine.canVoiceCall) {
      final team = widget.store.isTeamMember;
      DxToast.show(
        team
            ? (zh ? '该号码未开通语音通话档，请联系团队管理员在后台开通' : 'Voice calling is not enabled on this line — ask your team admin')
            : (zh ? '拨打电话需有效期内且为「全能通话」档' : 'Voice calls require an active Voice Call line'),
        hold: const Duration(seconds: 4),
        actionLabel: team ? null : (zh ? '去升级' : 'Upgrade'),
        onAction: team ? null : () => dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: liveLine))),
      );
      return;
    }
    widget.store.clearActiveCallBrief();
    unawaited(startDxVoiceCall(context, widget.store, liveLine, th.peer));
  }

  void _callWithCoachFromChat(DxThread th, DxColors c) {
    final zh = widget.store.zh;
    setState(() => _attachOpen = false);
    final liveLine = widget.store.lineForLease(th.leaseId);
    if (liveLine == null) return;
    if (!liveLine.canVoiceCall) {
      final team = widget.store.isTeamMember;
      DxToast.show(
        team
            ? (zh ? '该号码未开通语音通话档，请联系团队管理员在后台开通' : 'Voice calling is not enabled on this line — ask your team admin')
            : (zh ? '拨打电话需有效期内且为「全能通话」档' : 'Voice calls require an active Voice Call line'),
        hold: const Duration(seconds: 4),
        actionLabel: team ? null : (zh ? '去升级' : 'Upgrade'),
        onAction: team ? null : () => dxPushRoute<void>(context, DxSlideRoute<void>(builder: (_) => DxRenewLineScreen(store: widget.store, line: liveLine))),
      );
      return;
    }
    HapticFeedback.selectionClick();
    unawaited(showDxCallBriefSheet(
      context: context,
      store: widget.store,
      thread: th,
      colors: c,
      onDialNow: (brief) async {
        final latestLine = widget.store.lineForLease(th.leaseId);
        if (latestLine == null || !latestLine.canVoiceCall) {
          if (mounted) DxToast.show(zh ? '当前线路暂不可拨打电话' : 'Line cannot place voice calls right now');
          return;
        }
        if (!mounted) return;
        final dialed = await startDxVoiceCall(context, widget.store, latestLine, th.peer);
        if (dialed) {
          if (brief != null) {
            widget.store.attachActiveCallBrief(th, brief);
          } else {
            widget.store.clearActiveCallBrief();
          }
        }
      },
    ));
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
      });
      await widget.store.sendMmsMessage(
        widget.thread,
        content: caption,
        mediaType: 'image_text',
        mediaUrls: [uploaded.url],
        mediaLabel: uploaded.fileName,
        onError: (err) { if (mounted) DxToast.show(err, isError: true); },
      );
      if (mounted) WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(true));
    } catch (e) {
      if (mounted) {
        setState(() => _sendingMms = false);
        DxToast.show(dxErrorText(e, zh: zh), isError: true);
      }
    }
  }

  Future<void> _loadAutopilotStatus() async {
    try {
      final st = await widget.store.api.employeeAutopilotStatus(widget.thread.leaseId);
      if (mounted) setState(() => _autopilotStatus = st);
    } catch (_) {
      // Silently ignore when backend does not have Autopilot enabled or user is non-B2B.
    }
  }

  Future<void> _toggleAutopilotTakeover(bool takeover) async {
    if (_autopilotBusy) return;
    final zh = widget.store.zh;
    HapticFeedback.selectionClick();
    setState(() => _autopilotBusy = true);
    try {
      await widget.store.api.employeeAutopilotSetTakeover(
        widget.thread.leaseId,
        widget.thread.peer,
        takeover: takeover,
      );
      if (!mounted) return;
      setState(() {
        _autopilotBusy = false;
        if (_autopilotStatus != null) {
          _autopilotStatus = _autopilotStatus!.withPeerTakeover(
            widget.thread.peer,
            takeover,
            reason: takeover ? (zh ? '员工在 App 手动接管对话' : 'Taken over by agent') : null,
          );
        }
      });
      DxToast.show(
        takeover
            ? (zh ? '已接管对话 · AI 不会再自动回复此联系人' : 'Taken over · AI paused for this contact')
            : (zh ? '已交回 AI 云端 7×24 自动驻守' : 'Resumed cloud AI Autopilot'),
      );
      unawaited(_loadAutopilotStatus());
    } catch (e) {
      if (!mounted) return;
      setState(() => _autopilotBusy = false);
      DxToast.show(dxErrorText(e, zh: zh), isError: true);
    }
  }

  static String _autopilotStageLabel(String stage, bool zh) => switch (stage) {
        'NEW' => zh ? '待破冰' : 'New',
        'ICEBREAK' => zh ? '已破冰' : 'Icebreak',
        'FOLLOWUP_1' => zh ? '追发 1' : 'Follow-up 1',
        'FOLLOWUP_2' => zh ? '追发 2' : 'Follow-up 2',
        'ENGAGED' => zh ? '互动中' : 'Engaged',
        'PITCH' => zh ? '产品推介' : 'Pitch',
        'CLOSING' => zh ? '引导转化' : 'Closing',
        'CONVERTED' => zh ? '已转化' : 'Converted',
        'HANDOFF' => zh ? '待人工成交' : 'Handoff',
        'OPT_OUT' => zh ? '已退订' : 'Opt-Out',
        'EXHAUSTED' => zh ? '已止损' : 'Exhausted',
        _ => stage,
      };

  Widget? _autopilotBanner(DxStore s, DxColors c, DxThread th) {
    final st = _autopilotStatus;
    if (!s.isTeamMember || st == null) return null;
    final threadRec = st.threadFor(th.peer);
    if (st.lineMode != 'AUTOPILOT' && threadRec == null) return null;
    final zh = s.zh;
    final takenOver = threadRec?.humanTakeover == true || threadRec?.stage == 'HANDOFF';
    final circuit = st.circuitReason != null && st.circuitReason!.trim().isNotEmpty;
    final optOut = threadRec?.stage == 'OPT_OUT';
    final isAlert = st.killSwitch || circuit || optOut || takenOver;
    final accentColor = st.killSwitch || circuit || optOut
        ? c.red
        : (takenOver ? c.amber : c.green);

    final String title;
    final String? subtitle;
    if (st.killSwitch) {
      title = zh ? 'AI 托管已由管理员全局熔断暂停' : 'AI Autopilot globally paused by admin';
      subtitle = st.playbookName;
    } else if (circuit) {
      title = zh ? '该号码已触发风控熔断 · 暂停自动发送' : 'Line paused by anti-risk circuit breaker';
      subtitle = st.circuitReason;
    } else if (optOut) {
      title = zh ? '该联系人已退订 (DNC) · AI 已永久停发' : 'Contact opted out (DNC) · AI stopped';
      subtitle = threadRec?.handoffReason;
    } else if (takenOver) {
      title = zh
          ? '已转人工接管${threadRec != null && threadRec.intentScore > 0 ? ' · 意向 ${threadRec.intentScore} 分' : ''}'
          : 'Human takeover active${threadRec != null && threadRec.intentScore > 0 ? ' · Intent ${threadRec.intentScore}' : ''}';
      subtitle = threadRec?.handoffReason ?? threadRec?.lastAiReasonZh;
    } else {
      final stageText = _autopilotStageLabel(threadRec?.stage ?? 'NEW', zh);
      final scoreText = threadRec != null && threadRec.intentScore > 0 ? ' · ${zh ? '意向' : 'Score'} ${threadRec.intentScore}' : '';
      title = zh ? 'AI 云端 7×24 驻守中 · $stageText$scoreText' : 'Cloud AI Autopilot · $stageText$scoreText';
      subtitle = threadRec?.lastAiReasonZh ?? st.playbookName;
    }

    final showAction = !st.killSwitch && !optOut && st.lineMode == 'AUTOPILOT';

    return Container(
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 6),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: _box(
        accentColor.withValues(alpha: isAlert ? 0.14 : 0.12),
        DxRadius.sm,
        accentColor.withValues(alpha: 0.45),
      ),
      child: Row(children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(color: accentColor, shape: BoxShape.circle),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DxType.meta(c.ink, semi: true),
              ),
              if (subtitle != null && subtitle.trim().isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 1),
                  child: Text(
                    subtitle.trim(),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DxType.meta(c.inkMuted),
                  ),
                ),
            ],
          ),
        ),
        if (showAction) ...[
          const SizedBox(width: 8),
          DxPress(
            scale: 0.94,
            onTap: _autopilotBusy ? null : () => _toggleAutopilotTakeover(!takenOver),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: _box(
                accentColor.withValues(alpha: 0.22),
                DxRadius.pill,
                accentColor.withValues(alpha: 0.65),
              ),
              child: Text(
                _autopilotBusy
                    ? '...'
                    : (takenOver ? (zh ? '交回 AI' : 'Resume AI') : (zh ? '人工接管' : 'Take Over')),
                style: DxType.meta(c.ink, semi: true),
              ),
            ),
          ),
        ],
      ]),
    );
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
      setState(() {
        _semiAutoError = null;
        _aiDismissedKey = null;
      });
      _syncAiAutoPrefill(forceReplace: true);
      _maybeAutoAnalyze(force: s.isCopilotSummaryStale(widget.thread));
      DxToast.show(s.zh ? '已开启 AI 自动 · 来信自动研判并预填回复' : 'AI Auto on · instant audit & pre-filled reply');
    } else {
      _inlineReqSeq++;
      if (_aiAutoFilledText != null && _inputCtrl.text == _aiAutoFilledText) {
        _inputCtrl.clear();
      }
      setState(() {
        _semiAutoError = null;
        _aiAutoFilledText = null;
        _inlineDraftBusy = false;
        _inlineDraft = null;
        _appliedChip = null;
        _inlineOriginalText = null;
        _lastAppliedCopilotText = null;
        _inlineError = null;
      });
      DxToast.show(s.zh ? '已切至手动模式 · 界面纯净无 AI 干扰' : 'Manual mode · clean chat UI');
    }
  }

  Future<void> _runInlinePolish({String? overrideTone}) async {
    if (_inlineDraftBusy) return;
    final tone = overrideTone ?? _inlineTone;
    final currentText = _inputCtrl.text;
    final isToneSwitch = overrideTone != null &&
        _inlineOriginalText != null &&
        _inlineOriginalText!.trim().isNotEmpty &&
        _lastAppliedCopilotText != null &&
        currentText == _lastAppliedCopilotText;
    final intent = isToneSwitch ? _inlineOriginalText!.trim() : currentText.trim();
    if (intent.isEmpty) return;
    if (intent.length > 500) {
      DxToast.show(widget.store.zh ? '单次 AI 润色最多支持 500 字' : 'Up to 500 characters for inline AI polish');
      return;
    }
    final savedOriginal = isToneSwitch ? _inlineOriginalText! : currentText;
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
        _lastAppliedCopilotText = res.draftEn;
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
      _lastAppliedCopilotText = null;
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
      _lastAppliedCopilotText = null;
      _inlineError = null;
    });
  }

  @override
  void dispose() {
    _voiceHoldActive = false;
    _stopVoiceTimers();
    if (_recordingVoice) unawaited(Native.cancelVoiceRecord());
    if (_playingVoiceId != null) unawaited(Native.stopVoicePlay());
    Native.setVoicePlayDoneListener(null);
    widget.store.activeThreadVersion.removeListener(_onThreadUpdated);
    _inputCtrl.removeListener(_onDraftInputChanged);
    if (_aiAutoFilledText == null || _inputCtrl.text != _aiAutoFilledText) {
      widget.store.saveDraft(_draftKey, _inputCtrl.text);
    }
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
                          Text(
                            th.name(s.zh) == th.displayPeer ? th.contextLabel(s.zh) : th.displayPeer,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DxType.meta(c.inkMuted, mono: th.name(s.zh) != th.displayPeer),
                          ),
                        ]),
                      )),
                      const SizedBox(width: 8),
                      if (line != null && th.canReply && !th.stopped) ...[
                        _orbBtn(c, Icons.call_outlined, 18, () => _callDirectFromChat(th)),
                        const SizedBox(width: 6),
                      ],
                      DxPress(
                        scale: 0.94,
                        onTap: _toggleSemiAutoMode,
                        child: Container(
                          height: 36,
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                          decoration: _box(
                            s.aiSemiAuto ? c.accent.withValues(alpha: 0.20) : c.frost,
                            DxRadius.pill,
                            s.aiSemiAuto ? c.accent.withValues(alpha: 0.65) : c.rim,
                          ),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            DxBirdAvatar(size: 18, borderColor: s.aiSemiAuto ? c.accent : null, borderWidth: 0.9),
                            const SizedBox(width: 5),
                            Text(
                              s.aiSemiAuto ? (s.zh ? 'AI 自动' : 'AI Auto') : (s.zh ? '手动' : 'Manual'),
                              style: DxType.meta(s.aiSemiAuto ? c.ink : c.inkMuted, semi: true),
                            ),
                          ]),
                        ),
                      ),
                    ]),
                  ),
                  ?_autopilotBanner(s, c, th),
                  if (s.aiSemiAuto)
                    DxAiTopAuditStrip(
                      colors: c,
                      zh: s.zh,
                      hasInbound: _hasInbound(th),
                      loading: _semiAutoBusy || s.isCopilotSummarizing(th),
                      summary: s.cachedCopilotSummary(th),
                      error: _semiAutoError,
                      onRefresh: () => _maybeAutoAnalyze(force: true),
                    ),
                  Expanded(
                    key: _streamKey,
                    child: DxFadeMask(
                      topFade: 0.05, bottomFade: 0.06,
                      child: ListView.builder(
                        controller: _scrollCtrl, physics: const BouncingScrollPhysics(), padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
                        addAutomaticKeepAlives: false, addRepaintBoundaries: true, itemCount: th.messages.length + 1,
                        itemBuilder: (_, idx) {
                          if (idx == 0) return _streamHeader(s, c, th);
                          final m = th.messages[idx - 1], prev = idx > 1 ? th.messages[idx - 2] : null, isFlying = m.id == _inFlightMsgId;
                          final bubbleKey = isFlying ? _flyingTargetKey : (m.status == DxMsgStatus.glidingPending ? _pendingBubbleKeys.putIfAbsent(m.id, GlobalKey.new) : null);
                          final bubble = Padding(
                            padding: EdgeInsets.only(top: (prev != null && prev.isOut != m.isOut) ? 14.0 : 8.0),
                            child: _MessageBubble(
                              key: ValueKey('msg-${m.id}'), store: s, msg: m, colors: c, l: l, zh: s.zh,
                              showStatus: idx == th.messages.length, bubbleKey: bubbleKey,
                              shouldPlayDeliveredShimmer: m.isOut && m.status == DxMsgStatus.delivered && s.shouldPlayDeliveredShimmer(m.id),
                              onDeliveredShimmerPlayed: () => s.consumeDeliveredShimmer(m.id),
                              onUndo: (rect) => _undoPending(m, rect), onLongPress: () => _copyMessage(m),
                              onRetry: () { HapticFeedback.mediumImpact(); s.retryMessage(m, thread: th, onError: (e) => DxToast.show(e, isError: true)); },
                              isPlayingVoice: _playingVoiceId == m.id,
                              isLoadingVoice: _loadingVoiceId == m.id,
                              onPlayVoice: () => _togglePlayVoice(id: m.id, url: m.mediaUrl, label: m.mediaLabel),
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
              if (_recordingVoice)
                Positioned.fill(
                  child: DxWeChatVoiceOverlay(
                    colors: c,
                    zh: s.zh,
                    seconds: _recordSeconds,
                    amplitudes: _voiceAmps,
                    zone: _voiceHoldZone,
                  ),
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
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 14),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          AnimatedSize(
            duration: const Duration(milliseconds: 200), curve: DxM.smooth, alignment: Alignment.bottomLeft,
            child: _attachOpen && canSend
                ? Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Wrap(spacing: 8, runSpacing: 8, children: [
                      _attachChip(c, Icons.add_photo_alternate_outlined, s.zh ? '相册发图' : 'Photo (MMS)', '', _pickPhotoDirect),
                      _attachChip(
                        c,
                        Icons.audio_file_outlined,
                        s.zh ? '上传音频' : 'Upload Audio',
                        line?.canMmsVoice == true ? '' : (s.zh ? '需升级' : 'Upgrade'),
                        _pickAudioDirect,
                      ),
                      _attachChip(
                        c,
                        Icons.call_outlined,
                        s.zh ? '小抄直呼' : 'Call Coach',
                        line?.canVoiceCall == true ? '' : (s.zh ? '全能档' : 'Voice tier'),
                        () => _callWithCoachFromChat(th, c),
                      ),
                    ]),
                  )
                : const SizedBox.shrink(),
          ),
          if (canSend) ...[
            if (s.hasPendingPostCallFollowUp(th) && !_inlineDraftBusy && _inlineDraft == null)
              DxPostCallFollowUpCard(
                brief: s.cachedCallBrief(th)!,
                colors: c,
                zh: s.zh,
                onFill: () {
                  final b = s.cachedCallBrief(th);
                  if (b != null) {
                    _inputCtrl
                      ..text = b.followUpDraftEn
                      ..selection = TextSelection.collapsed(offset: b.followUpDraftEn.length);
                    _inputFocus.requestFocus();
                  }
                  s.clearPendingPostCallFollowUp(th);
                },
                onSendNow: () {
                  final b = s.cachedCallBrief(th);
                  s.clearPendingPostCallFollowUp(th);
                  if (b != null) _send(overrideText: b.followUpDraftEn);
                },
                onDismiss: () => s.clearPendingPostCallFollowUp(th),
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
                        Row(children: [
                          Flexible(
                            child: Text(
                              _stagedVoiceName ?? (s.zh ? '彩信语音' : 'Voice MMS'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: DxType.meta(c.ink, semi: true),
                            ),
                          ),
                          if (_stagedVoiceDurationSec > 0) ...[
                            Text(' · ', style: DxType.meta(c.inkMuted)),
                            Text(
                              _fmtVoiceSec(_stagedVoiceDurationSec),
                              style: DxType.meta(c.accent, semi: true, mono: true),
                            ),
                          ],
                        ]),
                        const SizedBox(height: 2),
                        Text(
                          _sendingMms
                              ? (s.zh ? '正在上传并发送音频彩信…' : 'Uploading & sending audio MMS…')
                              : '${(_stagedVoiceBytes!.length / 1024).toStringAsFixed(0)} KB · ${s.zh ? '点左侧试听，点右侧发送' : 'Tap play to preview or send'}',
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
              ),
            ValueListenableBuilder<TextEditingValue>(
              valueListenable: _inputCtrl,
              builder: (_, val, _) {
                final seg = smsSegmentInfo(val.text);
                final fix = dxCheckSmartPunctuation(val.text);
                final showRow = seg.showMeter || fix != null;
                return Align(
                  alignment: Alignment.centerRight,
                  child: Padding(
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
                                      _inputCtrl.value = TextEditingValue(
                                        text: cleaned,
                                        selection: TextSelection.collapsed(offset: cleaned.length),
                                      );
                                      if (_aiAutoFilledText != null) setState(() => _aiAutoFilledText = null);
                                    },
                                  ),
                                if (seg.showMeter) DxSegmentMeterPill(info: seg, colors: c, l: l),
                              ],
                            )
                          : const SizedBox.shrink(),
                    ),
                  ),
                );
              },
            ),
            DxAiAuraBorder(
              active: _inlineDraftBusy,
              danger: false,
              colors: c,
              radius: 24,
              strokeWidth: 2.0,
              child: ValueListenableBuilder<TextEditingValue>(
                valueListenable: _inputCtrl,
                builder: (_, val, _) {
                  final summary = s.cachedCopilotSummary(th);
                  final isRisk = summary?.category == 'RISK_SUSPECT';
                  final replies = s.suggestedRepliesForThread(th);
                  final summaryKey = _currentSummaryKey(th, summary, replies);
                  final activeReply = replies.isNotEmpty ? replies[_semiAutoReplyIdx % replies.length] : null;
                  final inVoiceMode = _voiceMode && line?.canMmsVoice == true;
                  final hasDraftText = val.text.trim().isNotEmpty;
                  final canSubmit = hasDraftText || _stagedPhotoBytes != null || _stagedVoiceBytes != null;
                  final isShowingAiAutoDraft = s.aiSemiAuto &&
                      !isRisk &&
                      !inVoiceMode &&
                      _aiAutoFilledText != null &&
                      val.text == _aiAutoFilledText &&
                      activeReply != null;
                  final canRestoreAiDraft = s.aiSemiAuto &&
                      !isRisk &&
                      !inVoiceMode &&
                      !hasDraftText &&
                      replies.isNotEmpty &&
                      _stagedPhotoBytes == null &&
                      _stagedVoiceBytes == null;

                  return Container(
                    key: _composerKey,
                    decoration: BoxDecoration(
                      color: c.frostMid,
                      borderRadius: BorderRadius.circular(24),
                      border: Border.all(color: isShowingAiAutoDraft ? c.accent.withValues(alpha: 0.42) : c.rim),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: c.isLight ? 0.06 : 0.22),
                          blurRadius: 14,
                          offset: const Offset(0, 4),
                        ),
                      ],
                    ),
                    child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      // Row 1: full-width editable input (pre-filled with AI reply in AI Auto mode) or hold-to-talk bar
                      if (inVoiceMode)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
                          child: DxHoldToTalkButton(
                            colors: c,
                            zh: s.zh,
                            recording: _recordingVoice,
                            zone: _voiceHoldZone,
                            onHoldStart: _onVoiceHoldStart,
                            onHoldMove: _onVoiceHoldMove,
                            onHoldEnd: _onVoiceHoldEnd,
                            onHoldCancel: _onVoiceHoldCancel,
                          ),
                        )
                      else ...[
                        Padding(
                          padding: EdgeInsets.fromLTRB(16, 12, 16, isShowingAiAutoDraft ? 4 : 6),
                          child: TextField(
                            controller: _inputCtrl,
                            focusNode: _inputFocus,
                            style: DxType.body(c.ink),
                            minLines: 1,
                            maxLines: 5,
                            textInputAction: TextInputAction.newline,
                            decoration: InputDecoration(
                              hintText: s.aiSemiAuto
                                  ? (s.zh ? '发消息，或输入中文译英文…' : 'Message, or type to translate…')
                                  : (s.zh ? '发消息…' : 'Message…'),
                              hintStyle: DxType.body(c.inkMuted),
                              border: InputBorder.none,
                              isDense: true,
                              contentPadding: EdgeInsets.zero,
                            ),
                          ),
                        ),
                        AnimatedSize(
                          duration: const Duration(milliseconds: 160),
                          curve: DxM.smooth,
                          alignment: Alignment.topLeft,
                          child: (isShowingAiAutoDraft && activeReply.backTranslationZh.isNotEmpty)
                              ? Padding(
                                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
                                  child: Text(
                                    s.zh
                                        ? 'AI 建议${activeReply.labelZh.isNotEmpty ? ' · ${activeReply.labelZh}' : ''}：${activeReply.backTranslationZh}'
                                        : 'AI Draft: ${activeReply.backTranslationZh}',
                                    maxLines: 2,
                                    overflow: TextOverflow.ellipsis,
                                    style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5),
                                  ),
                                )
                              : const SizedBox.shrink(),
                        ),
                      ],
                      // Row 2: single unified bottom toolbar
                      Padding(
                        padding: const EdgeInsets.fromLTRB(8, 2, 8, 8),
                        child: Row(children: [
                          DxPress(
                            scale: 0.90,
                            onTap: () {
                              HapticFeedback.selectionClick();
                              setState(() => _attachOpen = !_attachOpen);
                            },
                            child: Container(
                              width: 36,
                              height: 36,
                              alignment: Alignment.center,
                              decoration: BoxDecoration(
                                color: _attachOpen ? c.accent.withValues(alpha: 0.22) : c.glassLight,
                                shape: BoxShape.circle,
                                border: _attachOpen ? Border.all(color: c.accent.withValues(alpha: 0.6)) : null,
                              ),
                              child: AnimatedRotation(
                                turns: _attachOpen ? 0.125 : 0.0,
                                duration: const Duration(milliseconds: 180),
                                curve: DxM.smooth,
                                child: Icon(
                                  Icons.add_rounded,
                                  size: 20,
                                  color: _attachOpen ? c.accent : c.ink,
                                ),
                              ),
                            ),
                          ),
                          if (isShowingAiAutoDraft) ...[
                            const SizedBox(width: 6),
                            DxPress(
                              scale: 0.94,
                              onTap: () => _cycleAiAutoReply(replies),
                              child: Container(
                                height: 34,
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                alignment: Alignment.center,
                                decoration: _box(c.accent.withValues(alpha: 0.16), DxRadius.pill, c.accent.withValues(alpha: 0.42)),
                                child: Row(mainAxisSize: MainAxisSize.min, children: [
                                  Icon(Icons.refresh_rounded, size: 13.5, color: c.accent),
                                  const SizedBox(width: 4),
                                  Text(
                                    replies.length > 1
                                        ? '${s.zh ? '换一条' : 'Next'} ${(_semiAutoReplyIdx % replies.length) + 1}/${replies.length}'
                                        : (s.zh ? '换一条' : 'Next'),
                                    style: DxType.meta(c.ink, semi: true),
                                  ),
                                ]),
                              ),
                            ),
                            const SizedBox(width: 6),
                            DxPress(
                              scale: 0.90,
                              onTap: () => _dismissAiAutoDraft(summaryKey),
                              child: Container(
                                width: 32,
                                height: 32,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(color: c.glassLight, shape: BoxShape.circle, border: Border.all(color: c.rim)),
                                child: Icon(Icons.close_rounded, size: 15.5, color: c.inkMuted),
                              ),
                            ),
                          ] else if (hasDraftText && !inVoiceMode) ...[
                            const SizedBox(width: 6),
                            DxPress(
                              scale: 0.94,
                              onTap: _inlineDraftBusy ? null : _runInlinePolish,
                              child: Container(
                                height: 34,
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                alignment: Alignment.center,
                                decoration: _box(c.accent.withValues(alpha: 0.18), DxRadius.pill, c.accent.withValues(alpha: 0.50)),
                                child: Row(mainAxisSize: MainAxisSize.min, children: [
                                  DxBirdAvatar(size: 16, borderColor: c.accent.withValues(alpha: 0.65), borderWidth: 0.8),
                                  const SizedBox(width: 4),
                                  Text(s.zh ? '译英文' : 'EN', style: DxType.meta(c.ink, semi: true)),
                                ]),
                              ),
                            ),
                          ] else if (canRestoreAiDraft) ...[
                            const SizedBox(width: 6),
                            DxPress(
                              scale: 0.94,
                              onTap: _restoreAiAutoDraft,
                              child: Container(
                                height: 34,
                                padding: const EdgeInsets.symmetric(horizontal: 10),
                                alignment: Alignment.center,
                                decoration: _box(c.glassLight, DxRadius.pill, c.rim),
                                child: Row(mainAxisSize: MainAxisSize.min, children: [
                                  Icon(Icons.auto_awesome_rounded, size: 13, color: c.accent),
                                  const SizedBox(width: 4),
                                  Text(s.zh ? '填入建议' : 'Fill Reply', style: DxType.meta(c.inkSoft, semi: true)),
                                ]),
                              ),
                            ),
                          ],
                          const Spacer(),
                          DxPress(
                            scale: 0.90,
                            onTap: _toggleVoiceInputMode,
                            child: Container(
                              width: 36,
                              height: 36,
                              alignment: Alignment.center,
                              decoration: BoxDecoration(
                                color: inVoiceMode ? c.accent.withValues(alpha: 0.22) : c.glassLight,
                                shape: BoxShape.circle,
                                border: inVoiceMode ? Border.all(color: c.accent.withValues(alpha: 0.6)) : null,
                              ),
                              child: Icon(
                                inVoiceMode ? Icons.keyboard_alt_outlined : Icons.graphic_eq_rounded,
                                size: 19,
                                color: inVoiceMode ? c.accent : c.inkSoft,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          if (canSubmit)
                            DxSkywardSendButton(
                              hasText: true,
                              alwaysSendIcon: true,
                              segmentInfo: smsSegmentInfo(val.text),
                              colors: c,
                              controller: _sendBtnCtrl,
                              onSend: _send,
                            )
                          else
                            DxPress(
                              scale: 0.90,
                              onTap: () {
                                HapticFeedback.selectionClick();
                                if (inVoiceMode) {
                                  setState(() => _voiceMode = false);
                                }
                                _inputFocus.requestFocus();
                              },
                              child: SizedBox(
                                width: 42,
                                height: 42,
                                child: Center(
                                  child: Container(
                                    width: 38,
                                    height: 38,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(color: c.glassLight, shape: BoxShape.circle),
                                    child: Icon(Icons.arrow_upward_rounded, size: 19, color: c.inkMuted),
                                  ),
                                ),
                              ),
                            ),
                        ]),
                      ),
                    ]),
                  );
                },
              ),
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
