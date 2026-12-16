import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'motion.dart';
import 'sheets.dart';
import 'store.dart';
import 'tokens.dart';
import 'voice_engine.dart';

/// Opens the Manus/D3-style phone sound, ringtone, keypad feedback, and notification settings page.
Future<void> showDxPhoneSettingsPage(BuildContext context, DxStore store) =>
    Navigator.of(context).push<void>(
      DxSlideRoute<void>(builder: (_) => DxPhoneSettingsPage(store: store)),
    );

class DxPhoneSettingsPage extends StatefulWidget {
  const DxPhoneSettingsPage({super.key, required this.store});
  final DxStore store;

  @override
  State<DxPhoneSettingsPage> createState() => _DxPhoneSettingsPageState();
}

class _DxPhoneSettingsPageState extends State<DxPhoneSettingsPage> with WidgetsBindingObserver {
  DxPhoneSoundSettings _settings = const DxPhoneSoundSettings();
  DxSoundEnvironment _env = const DxSoundEnvironment();
  Map<Object?, Object?>? _readiness;
  bool _loading = true;
  bool _importing = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_loadAll());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_refreshEnvAndReadiness());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(DxVoiceEngine.instance.stopRingtonePreview());
    super.dispose();
  }

  Future<void> _loadAll() async {
    final eng = DxVoiceEngine.instance;
    final res = await Future.wait<dynamic>([
      eng.loadSoundSettings(),
      eng.soundEnvironment(),
      eng.backgroundReadiness(),
    ]);
    if (!mounted) return;
    setState(() {
      _settings = res[0] as DxPhoneSoundSettings;
      _env = res[1] as DxSoundEnvironment;
      _readiness = res[2] as Map<Object?, Object?>?;
      _loading = false;
    });
  }

  Future<void> _refreshEnvAndReadiness() async {
    final eng = DxVoiceEngine.instance;
    final res = await Future.wait<dynamic>([
      eng.soundEnvironment(),
      eng.backgroundReadiness(),
    ]);
    if (!mounted) return;
    setState(() {
      _env = res[0] as DxSoundEnvironment;
      _readiness = res[1] as Map<Object?, Object?>?;
    });
  }

  Future<void> _update(DxPhoneSoundSettings next, {bool stopPreview = false}) async {
    setState(() => _settings = next);
    if (stopPreview && DxVoiceEngine.instance.ringtonePreviewing) {
      unawaited(DxVoiceEngine.instance.stopRingtonePreview());
    }
    final saved = await DxVoiceEngine.instance.saveSoundSettings(next);
    if (mounted) setState(() => _settings = saved);
  }

  Future<void> _selectMode(String mode) async {
    final zh = widget.store.zh;
    final eng = DxVoiceEngine.instance;
    HapticFeedback.selectionClick();
    if (mode == 'system_uri') {
      final picked = await eng.pickSystemRingtone(currentUri: _settings.ringtoneUri);
      if (!mounted || picked == null) return;
      if (picked['silent'] == true) {
        await _update(_settings.copyWith(ringtoneMode: 'silent'), stopPreview: true);
        return;
      }
      final uri = (picked['uri'] ?? '').toString();
      final title = (picked['title'] ?? '').toString();
      if (uri.isEmpty) return;
      await _update(
        _settings.copyWith(ringtoneMode: 'system_uri', ringtoneUri: uri, ringtoneTitle: title),
        stopPreview: true,
      );
      unawaited(_togglePreview(forceStart: true));
      return;
    }
    if (mode == 'custom_file') {
      if (_importing) return;
      setState(() => _importing = true);
      final picked = await eng.importCustomRingtone();
      if (!mounted) return;
      setState(() => _importing = false);
      if (picked == null) return;
      final err = picked['error'] as String?;
      if (err != null && err.isNotEmpty) {
        DxToast.show(err, isError: true);
        return;
      }
      final path = (picked['file_path'] ?? '').toString();
      final name = (picked['file_name'] ?? '').toString();
      final dur = (picked['duration_ms'] as num?)?.toInt() ?? 0;
      if (path.isEmpty) {
        DxToast.show(zh ? '导入自定义铃声失败' : 'Failed to import ringtone', isError: true);
        return;
      }
      await _update(
        _settings.copyWith(
          ringtoneMode: 'custom_file',
          customFilePath: path,
          customFileName: name,
          customDurationMs: dur,
        ),
        stopPreview: true,
      );
      unawaited(_togglePreview(forceStart: true));
      return;
    }
    await _update(_settings.copyWith(ringtoneMode: mode), stopPreview: true);
    if (mode != 'silent') {
      unawaited(_togglePreview(forceStart: true));
    }
  }

  Future<void> _togglePreview({bool forceStart = false}) async {
    final eng = DxVoiceEngine.instance;
    final zh = widget.store.zh;
    if (!forceStart && eng.ringtonePreviewing) {
      await eng.stopRingtonePreview();
      return;
    }
    if (_settings.ringtoneMode == 'silent') {
      DxToast.show(zh ? '当前已设为静音模式' : 'Ringtone is set to Silent');
      return;
    }
    final res = await eng.previewRingtone(withVibration: _settings.vibrateOnIncoming);
    if (!mounted || res == null) return;
    if (res['system_muted'] == true) {
      DxToast.show(zh ? '手机当前为静音或铃声音量为 0，请调大系统铃声音量' : 'Phone is muted; raise system ring volume');
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store;
    final c = DxColors.of(s.skyPalette.isLightUi);
    final zh = s.zh;

    return DxManusPage(
      c: c,
      title: zh ? '通话音效与通知' : 'Call Sound & Alerts',
      resizeToAvoidBottomInset: false,
      body: _loading
          ? Center(child: CircularProgressIndicator(strokeWidth: 2, color: c.ink))
          : ListenableBuilder(
              listenable: DxVoiceEngine.instance,
              builder: (context, _) {
                final eng = DxVoiceEngine.instance;
                final previewing = eng.ringtonePreviewing;
                return ListView(
                  physics: const BouncingScrollPhysics(),
                  padding: EdgeInsets.fromLTRB(20, 14, 20, MediaQuery.viewPaddingOf(context).bottom + 32),
                  children: [
                    _buildNotificationSection(c, zh, eng),
                    const SizedBox(height: 20),
                    _buildRingtoneSection(c, zh, previewing),
                    const SizedBox(height: 20),
                    _buildVibrationSection(c, zh, eng),
                    const SizedBox(height: 20),
                    _buildDialpadFeedbackSection(c, zh, eng),
                  ],
                );
              },
            ),
    );
  }

  Widget _sectionLabel(DxColors c, String title, {Widget? trailing}) => Padding(
        padding: const EdgeInsets.only(left: 2, bottom: 8),
        child: Row(children: [
          Text(title, style: DxType.meta(c.inkMuted, semi: true)),
          const Spacer(),
          ?trailing,
        ]),
      );

  Widget _buildNotificationSection(DxColors c, bool zh, DxVoiceEngine eng) {
    final r = _readiness;
    final notifOk = r?['notifications_enabled'] == true;
    final fullScreenOk = r?['full_screen_intent_allowed'] == true;
    final batteryOk = r?['ignoring_battery_optimizations'] == true;
    final channelOk = r?['incoming_channel_ready'] == true;
    final allReady = r != null && notifOk && fullScreenOk && batteryOk && channelOk;

    final items = [
      (notifOk, 'notifications', zh ? '应用通知权限' : 'App Notifications', zh ? '接收来电横幅与未接提醒' : 'Show incoming & missed call alerts'),
      (fullScreenOk, 'full_screen_intent', zh ? '锁屏全屏来电提醒' : 'Full-Screen Incoming Call', zh ? '息屏或锁屏时弹出接听界面' : 'Wake screen when locked'),
      (channelOk, 'incoming_channel', zh ? '来电通知频道优先级' : 'Incoming Call Channel', zh ? '保持高优先级横幅不静音' : 'Keep high importance'),
      (batteryOk, 'battery', zh ? '后台电池无限制' : 'Background Battery', zh ? '防止系统杀后台导致漏接电话' : 'Keep SIP online in background'),
    ];

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _sectionLabel(
        c,
        zh ? '来电通知与后台接听' : 'Incoming Call Alerts & Background',
        trailing: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
          decoration: dxBox(allReady ? c.green.withValues(alpha: 0.14) : c.amber.withValues(alpha: 0.16), r: DxRadius.pill),
          child: Text(
            allReady ? (zh ? '全部就绪' : 'All Ready') : (zh ? '建议开启' : 'Action Needed'),
            style: DxType.meta(allReady ? c.green : c.amber, semi: true).copyWith(fontSize: 11),
          ),
        ),
      ),
      dxManusCard(
        c,
        Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (int i = 0; i < items.length; i++) ...[
            if (i > 0) DxHairline(color: c.divider, left: 16, right: 16),
            DxPress(
              scale: 0.99,
              onTap: () {
                HapticFeedback.selectionClick();
                unawaited(eng.openBackgroundSetting(items[i].$2));
              },
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
                child: Row(children: [
                  Container(
                    width: 8,
                    height: 8,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: items[i].$1 ? c.green : c.amber,
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(items[i].$3, style: DxType.sub(c.ink, semi: true)),
                      const SizedBox(height: 1),
                      Text(items[i].$4, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                    ]),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    items[i].$1 ? (zh ? '已开启' : 'On') : (zh ? '去开启' : 'Enable'),
                    style: DxType.meta(items[i].$1 ? c.green : c.accent, semi: true),
                  ),
                  const SizedBox(width: 2),
                  Icon(Icons.chevron_right_rounded, size: 17, color: c.inkFaint),
                ]),
              ),
            ),
          ],
        ]),
      ),
    ]);
  }

  Widget _buildRingtoneSection(DxColors c, bool zh, bool previewing) {
    final modes = [
      ('system_default', zh ? '系统默认铃声' : 'System Default', _env.systemDefaultTitle),
      (
        'system_uri',
        zh ? '选择手机系统铃声' : 'Pick System Ringtone',
        _settings.ringtoneMode == 'system_uri' && _settings.ringtoneTitle.isNotEmpty
            ? _settings.ringtoneTitle
            : (zh ? '从系统铃声库挑选' : 'Choose from device tones'),
      ),
      ('builtin_soft', zh ? '柔和和弦（内置）' : 'Soft Arpeggio', zh ? '温暖清脆的四音和弦，不刺耳' : 'Warm harmonic chime'),
      ('builtin_classic', zh ? '经典双振（内置）' : 'Classic Dual-Ring', zh ? '清亮商务双响铃声' : 'Crisp modern dual-ring'),
      (
        'custom_file',
        zh ? '导入本地音频' : 'Custom Audio File',
        _settings.customFileName.isNotEmpty
            ? _settings.customFileName
            : (_importing ? (zh ? '导入中…' : 'Importing…') : (zh ? '支持 MP3 / M4A / WAV / FLAC' : 'MP3, M4A, WAV, FLAC')),
      ),
      ('silent', zh ? '仅静音' : 'Silent', zh ? '来电时不响铃（可单独保留振动）' : 'No ringtone audio'),
    ];

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _sectionLabel(
        c,
        zh ? '来电铃声' : 'Incoming Ringtone',
        trailing: DxPress(
          scale: 0.94,
          onTap: _togglePreview,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: dxBox(previewing ? c.accent.withValues(alpha: 0.18) : c.field, r: DxRadius.pill),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(
                previewing ? Icons.stop_rounded : Icons.play_arrow_rounded,
                size: 14,
                color: previewing ? c.accent : c.inkSoft,
              ),
              const SizedBox(width: 4),
              Text(
                previewing ? (zh ? '停止试听' : 'Stop') : (zh ? '试听铃声' : 'Preview'),
                style: DxType.meta(previewing ? c.accent : c.inkSoft, semi: true).copyWith(fontSize: 11.5),
              ),
            ]),
          ),
        ),
      ),
      if (_env.ringerMode != 'normal' || _env.ringVolumePct <= 0)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: dxBox(c.amber.withValues(alpha: 0.12), r: 12),
            child: Row(children: [
              Icon(Icons.volume_off_rounded, size: 15, color: c.amber),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  zh ? '系统当前处于静音/振动模式，来电将自动遵循系统设置' : 'Device is in silent/vibrate mode; ringtone will follow system.',
                  style: DxType.meta(c.amber).copyWith(fontSize: 11.5),
                ),
              ),
            ]),
          ),
        ),
      dxManusCard(
        c,
        Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (int i = 0; i < modes.length; i++) ...[
            if (i > 0) DxHairline(color: c.divider, left: 48, right: 16),
            (() {
              final m = modes[i];
              final sel = _settings.ringtoneMode == m.$1;
              return DxPress(
                scale: 0.99,
                onTap: () => _selectMode(m.$1),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                  child: Row(children: [
                    dxSelectionBadge(sel, c),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(m.$2, style: DxType.sub(c.ink, semi: sel)),
                        const SizedBox(height: 1),
                        Text(m.$3, maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
                      ]),
                    ),
                    if (m.$1 == 'system_uri' || m.$1 == 'custom_file')
                      Icon(Icons.chevron_right_rounded, size: 17, color: c.inkFaint),
                  ]),
                ),
              );
            })(),
          ],
          if (_settings.ringtoneMode != 'silent') ...[
            DxHairline(color: c.divider, left: 16, right: 16),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 6),
              child: Row(children: [
                Icon(Icons.volume_up_rounded, size: 16, color: c.inkMuted),
                const SizedBox(width: 8),
                Text(zh ? '铃声音量' : 'Ringtone Volume', style: DxType.sub(c.ink, semi: true)),
                const Spacer(),
                Text('${_settings.ringtoneVolume}%', style: DxType.meta(c.inkSoft, semi: true, mono: true)),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 4,
                  activeTrackColor: c.accent,
                  inactiveTrackColor: c.field,
                  thumbColor: c.focalBg,
                  overlayColor: c.accent.withValues(alpha: 0.14),
                  thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 8),
                ),
                child: Slider(
                  value: _settings.ringtoneVolume.toDouble(),
                  min: 10,
                  max: 100,
                  divisions: 18,
                  onChanged: (v) {
                    final iv = v.round();
                    setState(() => _settings = _settings.copyWith(ringtoneVolume: iv));
                    unawaited(DxVoiceEngine.instance.updatePreviewVolume(iv));
                  },
                  onChangeEnd: (v) {
                    unawaited(_update(_settings.copyWith(ringtoneVolume: v.round())));
                  },
                ),
              ),
            ),
            DxHairline(color: c.divider, left: 16, right: 16),
            _toggleRow(
              c,
              title: zh ? '铃声渐强' : 'Ascending Ringtone',
              subtitle: zh ? '前 6 秒由轻渐响，避免突然惊扰' : 'Gently ramps up over 6 seconds',
              value: _settings.ascendingRingtone,
              onChanged: (v) => _update(_settings.copyWith(ascendingRingtone: v)),
            ),
          ],
          DxHairline(color: c.divider, left: 16, right: 16),
          _toggleRow(
            c,
            title: zh ? '音量键 / 息屏静音来电' : 'Volume Key Silences Ring',
            subtitle: zh ? '响铃时按音量键或电源键立即静音，不挂断电话' : 'Silence incoming ringer without declining',
            value: _settings.volumeKeySilencesRing,
            onChanged: (v) => _update(_settings.copyWith(volumeKeySilencesRing: v)),
          ),
        ]),
      ),
    ]);
  }

  Widget _buildVibrationSection(DxColors c, bool zh, DxVoiceEngine eng) {
    const patterns = [
      ('standard', '标准', 'Standard'),
      ('heartbeat', '心跳', 'Heartbeat'),
      ('gentle', '轻柔', 'Gentle'),
      ('intense', '强烈', 'Intense'),
    ];
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _sectionLabel(c, zh ? '来电振动' : 'Incoming Vibration'),
      dxManusCard(
        c,
        Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _toggleRow(
            c,
            title: zh ? '来电时振动提醒' : 'Vibrate on Incoming Call',
            subtitle: zh ? '静音或嘈杂环境不易漏接' : 'Helps notice calls in noisy environments',
            value: _settings.vibrateOnIncoming,
            onChanged: (v) => _update(_settings.copyWith(vibrateOnIncoming: v)),
          ),
          if (_settings.vibrateOnIncoming) ...[
            DxHairline(color: c.divider, left: 16, right: 16),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(zh ? '振动节奏（点选即试振）' : 'Pattern (tap to test)', style: DxType.meta(c.inkMuted)),
                const SizedBox(height: 10),
                dxSegmentedToggle(
                  c,
                  expand: true,
                  labels: [for (final p in patterns) zh ? p.$2 : p.$3],
                  active: patterns.indexWhere((p) => p.$1 == _settings.vibrationPattern).clamp(0, patterns.length - 1),
                  onChanged: (i) {
                    final pat = patterns[i].$1;
                    unawaited(_update(_settings.copyWith(vibrationPattern: pat)));
                    unawaited(eng.previewVibration(pat));
                  },
                ),
              ]),
            ),
          ],
        ]),
      ),
    ]);
  }

  Widget _buildDialpadFeedbackSection(DxColors c, bool zh, DxVoiceEngine eng) {
    const strengths = [
      ('light', '轻柔', 'Light'),
      ('medium', '适中', 'Medium'),
      ('strong', '清脆', 'Strong'),
    ];
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _sectionLabel(c, zh ? '拨号按键与通话触感' : 'Keypad & Call Haptics'),
      dxManusCard(
        c,
        Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _toggleRow(
            c,
            title: zh ? '拨号按键音（DTMF）' : 'Dialpad Key Tones',
            subtitle: zh ? '按键时播放标准电话双音多频提示音' : 'Play standard DTMF tones when dialing',
            value: _settings.dialpadToneEnabled,
            onChanged: (v) => _update(_settings.copyWith(dialpadToneEnabled: v)),
          ),
          DxHairline(color: c.divider, left: 16, right: 16),
          _toggleRow(
            c,
            title: zh ? '拨号按键触感振动' : 'Dialpad Haptic Feedback',
            subtitle: zh ? '每次按下数字键触发微振反馈' : 'Tactile pulse on each keypad press',
            value: _settings.dialpadHapticEnabled,
            onChanged: (v) => _update(_settings.copyWith(dialpadHapticEnabled: v)),
          ),
          if (_settings.dialpadHapticEnabled) ...[
            DxHairline(color: c.divider, left: 16, right: 16),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(zh ? '按键振动力度（点选即试振）' : 'Haptic Strength (tap to test)', style: DxType.meta(c.inkMuted)),
                const SizedBox(height: 10),
                dxSegmentedToggle(
                  c,
                  expand: true,
                  labels: [for (final st in strengths) zh ? st.$2 : st.$3],
                  active: strengths.indexWhere((st) => st.$1 == _settings.dialpadHapticStrength).clamp(0, strengths.length - 1),
                  onChanged: (i) {
                    final str = strengths[i].$1;
                    unawaited(_update(_settings.copyWith(dialpadHapticStrength: str)));
                    unawaited(eng.previewHaptic(str));
                  },
                ),
              ]),
            ),
          ],
          DxHairline(color: c.divider, left: 16, right: 16),
          _toggleRow(
            c,
            title: zh ? '接通 / 挂断提示振动' : 'Connect & Hangup Vibration',
            subtitle: zh ? '对方接通瞬间轻振两下，避免一直贴耳等待' : 'Subtle double-pulse when call connects',
            value: _settings.callStateVibrate,
            onChanged: (v) => _update(_settings.copyWith(callStateVibrate: v)),
          ),
        ]),
      ),
    ]);
  }

  Widget _toggleRow(
    DxColors c, {
    required String title,
    required String subtitle,
    required bool value,
    required ValueChanged<bool> onChanged,
  }) =>
      DxPress(
        scale: 0.99,
        onTap: () {
          HapticFeedback.selectionClick();
          onChanged(!value);
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: DxType.sub(c.ink, semi: true)),
                const SizedBox(height: 2),
                Text(subtitle, style: DxType.meta(c.inkMuted).copyWith(fontSize: 11.5)),
              ]),
            ),
            const SizedBox(width: 12),
            AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              curve: DxM.decel,
              width: 44,
              height: 26,
              padding: const EdgeInsets.all(3),
              decoration: BoxDecoration(
                color: value ? c.accent : c.field,
                borderRadius: BorderRadius.circular(DxRadius.pill),
              ),
              child: AnimatedAlign(
                duration: const Duration(milliseconds: 200),
                curve: DxM.spring,
                alignment: value ? Alignment.centerRight : Alignment.centerLeft,
                child: Container(
                  width: 20,
                  height: 20,
                  decoration: const BoxDecoration(color: Colors.white, shape: BoxShape.circle),
                ),
              ),
            ),
          ]),
        ),
      );
}
