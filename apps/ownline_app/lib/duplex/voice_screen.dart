import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:qr_flutter/qr_flutter.dart';

import 'call_screen.dart';
import 'dx_api.dart';
import 'external_sip_screen.dart';
import 'motion.dart';
import 'phone_settings_sheet.dart';
import 'renew_line_screen.dart';
import 'store.dart';
import 'tokens.dart';
import 'voice_engine.dart';

BoxDecoration _box(Color bg, double r, [Color? rim]) =>
    BoxDecoration(color: bg, borderRadius: BorderRadius.circular(r), border: rim == null ? null : Border.all(color: rim));

/// Voice & SIP configuration, SimHub Phone QR/JSON provisioning, and tenant-scoped call history.
class DxVoiceScreen extends StatefulWidget {
  const DxVoiceScreen({super.key, required this.store, required this.line});
  final DxStore store;
  final DxLine line;
  @override
  State<DxVoiceScreen> createState() => _DxVoiceScreenState();
}

class _DxVoiceScreenState extends State<DxVoiceScreen> with WidgetsBindingObserver {
  bool _loading = true;
  bool _busy = false;
  bool _showSecret = false;
  String? _error;
  DxVoiceStatusDto? _status;
  DxVoiceCredentialsDto? _creds;
  List<DxVoiceCallDto> _calls = const [];

  Map<Object?, Object?>? _phoneReadiness;

  Future<void> _readPhoneReadiness() async {
    final result = await DxVoiceEngine.instance.backgroundReadiness();
    if (mounted) setState(() => _phoneReadiness = result);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_readPhoneReadiness());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_readPhoneReadiness());
    _loadAll();
  }

  Future<void> _loadAll({bool silent = false}) async {
    if (!silent) setState(() { _loading = true; _error = null; });
    final zh = widget.store.zh;
    try {
      final results = await Future.wait<dynamic>([
        widget.store.api.voiceStatus(widget.line.id),
        widget.store.api.voiceCalls(widget.line.id).catchError((Object _) => <DxVoiceCallDto>[]),
      ]);
      if (!mounted) return;
      final nextStatus = results[0] as DxVoiceStatusDto;
      setState(() {
        _status = nextStatus;
        _calls = results[1] as List<DxVoiceCallDto>;
        _loading = false;
        _error = null;
      });
      final ready = nextStatus.canDial && nextStatus.voiceEnabled && !nextStatus.numberSuspended;
      if (ready && DxVoiceEngine.instance.regPhase(widget.line.id) == DxSipRegPhase.failed) {
        unawaited(DxVoiceEngine.instance.connect(widget.store, widget.line, silent: true));
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = dxErrorText(e, zh: zh);
      });
    }
  }

  Future<void> _bind({bool rotate = false}) async {
    if (_busy) return;
    final zh = widget.store.zh;
    HapticFeedback.mediumImpact();
    setState(() => _busy = true);
    try {
      final creds = await DxVoiceEngine.instance.provision(widget.store, widget.line, rotateCredentials: rotate);
      if (!mounted) return;
      setState(() {
        _creds = creds;
        _busy = false;
      });
      DxToast.show(rotate ? (zh ? '已轮换 SIP 密码，旧凭据立即失效' : 'SIP password rotated') : (zh ? 'SIP 凭据已就绪，可直接扫码或复制导入' : 'SIP credentials ready'));
      await _loadAll(silent: true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      DxToast.show(dxErrorText(e, zh: zh));
    }
  }

  Future<void> _toggleSuspend(bool currentlySuspended) async {
    if (_busy) return;
    final zh = widget.store.zh;
    HapticFeedback.selectionClick();
    setState(() => _busy = true);
    try {
      if (currentlySuspended) {
        await widget.store.api.voiceResume(widget.line.id);
        unawaited(DxVoiceEngine.instance.connect(widget.store, widget.line, forceReconnect: true));
      } else {
        await widget.store.api.voiceSuspend(widget.line.id);
        await DxVoiceEngine.instance.disconnect(widget.line.id);
      }
      if (!mounted) return;
      setState(() => _busy = false);
      DxToast.show(currentlySuspended ? (zh ? '已恢复 SIP 终端接入' : 'SIP client resumed') : (zh ? '已暂停 SIP 终端接入' : 'SIP client suspended'));
      await _loadAll(silent: true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      DxToast.show(dxErrorText(e, zh: zh));
    }
  }

  Future<void> _revoke() async {
    if (_busy) return;
    final zh = widget.store.zh;
    HapticFeedback.mediumImpact();
    setState(() => _busy = true);
    try {
      await widget.store.api.voiceRevoke(widget.line.id);
      await DxVoiceEngine.instance.disconnect(widget.line.id);
      if (!mounted) return;
      setState(() {
        _creds = null;
        _busy = false;
      });
      DxToast.show(zh ? '已吊销该号码的 SIP 终端凭据' : 'SIP client revoked');
      await _loadAll(silent: true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      DxToast.show(dxErrorText(e, zh: zh));
    }
  }

  void _copy(String label, String val) {
    if (val.isEmpty) return;
    HapticFeedback.selectionClick();
    Clipboard.setData(ClipboardData(text: val));
    DxToast.show(widget.store.zh ? '已复制 $label' : 'Copied $label');
  }

  String _fmtDuration(int sec, bool zh) {
    if (sec <= 0) return zh ? '未接通' : '0s';
    final m = sec ~/ 60;
    final s = sec % 60;
    return m > 0 ? '${m.toString().padLeft(2, '0')}:${s.toString().padLeft(2, '0')}' : '${s}s';
  }

  String _fmtTime(DateTime dt) {
    final loc = dt.toLocal();
    return '${loc.month.toString().padLeft(2, '0')}-${loc.day.toString().padLeft(2, '0')} ${loc.hour.toString().padLeft(2, '0')}:${loc.minute.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store;
    final c = DxColors.of(s.skyPalette.isLightUi);
    final zh = s.zh;
    final bot = MediaQuery.viewPaddingOf(context).bottom;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: c.isLight ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: c.pageBg,
        body: Stack(children: [
          SafeArea(
            bottom: false,
            child: Column(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 4, 12, 8),
                child: Row(children: [
                  DxPress(
                    scale: 0.90,
                    onTap: () { HapticFeedback.selectionClick(); Navigator.pop(context); },
                    child: SizedBox(width: 44, height: 44, child: Center(child: Icon(Icons.chevron_left_rounded, size: 26, color: c.ink))),
                  ),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(zh ? '语音与 SIP' : 'Voice & SIP', style: DxType.title(c.ink)),
                      Text(widget.line.full, style: DxType.meta(c.inkMuted, mono: true)),
                    ]),
                  ),
                  DxPress(
                    scale: 0.90,
                    onTap: () { HapticFeedback.selectionClick(); showDxExternalSipScreen(context, widget.store); },
                    child: SizedBox(
                      width: 40, height: 44,
                      child: Center(child: Icon(Icons.qr_code_scanner_rounded, size: 20, color: c.ink)),
                    ),
                  ),
                  DxPress(
                    scale: 0.90,
                    onTap: _loading ? null : () { HapticFeedback.selectionClick(); _loadAll(); },
                    child: SizedBox(
                      width: 44, height: 44,
                      child: Center(
                        child: _loading
                            ? SizedBox(width: 17, height: 17, child: CircularProgressIndicator(strokeWidth: 1.8, color: c.ink))
                            : Icon(Icons.refresh_rounded, size: 21, color: c.ink),
                      ),
                    ),
                  ),
                ]),
              ),
              Expanded(
                child: _loading && _status == null
                    ? Center(child: CircularProgressIndicator(strokeWidth: 2, color: c.ink))
                    : ListView(
                        physics: const BouncingScrollPhysics(),
                        padding: EdgeInsets.fromLTRB(16, 4, 16, bot + 44),
                        children: [
                          if (!widget.line.canVoiceCall) _buildUpgradeTierCard(c, zh),
                          if (_error != null) _buildErrorCard(c, zh, _error!),
                          if (widget.line.canVoiceCall && _status != null) ...[
                            _buildStatusCard(c, zh, _status!),
                            const SizedBox(height: 14),
                            _buildInAppCallCard(c, zh, _status!),
                            const SizedBox(height: 14),
                            _buildSipCard(c, zh, _status!),
                            const SizedBox(height: 14),
                            _buildCallsCard(c, zh),
                          ],
                        ],
                      ),
              ),
            ]),
          ),
          DxToastView(colors: c, topOffset: 56),
        ]),
      ),
    );
  }

  Widget _buildUpgradeTierCard(DxColors c, bool zh) => Container(
        margin: const EdgeInsets.only(bottom: 14),
        padding: const EdgeInsets.all(18),
        decoration: _box(c.card, 16, c.rim),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.phone_in_talk_rounded, size: 19, color: c.accent),
            const SizedBox(width: 8),
            Expanded(child: Text(
              widget.line.isHosted
                  ? (zh ? '加购「SIP 语音附加包」即可拨打与接听电话' : 'Add the SIP Voice add-on for calling & SIP')
                  : (zh ? '升级至「全能通话」档即可拨打与接听电话' : 'Upgrade to Voice Call tier for calling & SIP'),
              style: DxType.sub(c.ink, semi: true),
            )),
          ]),
          const SizedBox(height: 8),
          Text(
            widget.line.isHosted
                ? (zh
                    ? '当前托管号码尚未开通 SIP 语音通话（独立加购，不绑定彩信）。请前往 NoonPing 网页端「USIMBox 云托管」页面按本期剩余天数折算加购 SIP 语音附加包，或检查原生 USIMBox 套餐状态。'
                    : 'SIP voice is not active on this hosted line (independent add-on, no MMS required). Enable the SIP Voice add-on on the NoonPing Cloud Hosting page or check your USIMBox native plan.')
                : (zh
                    ? '当前号码档位为「${widget.store.l.tierShort(dxCodeFromTier(widget.line.tier))}」，不包含语音通话与 SIP 终端接入。${widget.store.isTeamMember ? '请联系团队管理员在后台为该号码开通「全能通话」档。' : '续租时切换到「全能通话」档即可开通。'}'
                    : 'This line is on "${widget.store.l.tierShort(dxCodeFromTier(widget.line.tier))}". ${widget.store.isTeamMember ? 'Ask your team administrator to activate the Voice Call tier.' : 'Switch to the Voice Call tier on renewal to enable calling and SIP.'}'),
            style: DxType.meta(c.inkMuted),
          ),
          if (!widget.store.isTeamMember && !widget.line.isHosted) ...[
            const SizedBox(height: 14),
            DxPress(
              onTap: () {
                HapticFeedback.selectionClick();
                dxPushRoute<void>(
                  context,
                  DxZoomRoute<void>(
                    backdropColor: widget.store.skyPalette.top,
                    builder: (_) => DxRenewLineScreen(store: widget.store, line: widget.line),
                  ),
                );
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                decoration: _box(c.focalBg, 10),
                child: Text(zh ? '去续租 / 升级档位' : 'Renew / Upgrade Tier', style: DxType.meta(c.focalInk, semi: true)),
              ),
            ),
          ],
        ]),
      );

  Widget _buildErrorCard(DxColors c, bool zh, String err) => Container(
        margin: const EdgeInsets.only(bottom: 14),
        padding: const EdgeInsets.all(18),
        decoration: _box(c.card, 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.error_outline_rounded, size: 18, color: c.red),
            const SizedBox(width: 8),
            Expanded(child: Text(zh ? '暂时无法读取语音状态' : 'Could not load voice status', style: DxType.sub(c.ink, semi: true))),
          ]),
          const SizedBox(height: 6),
          Text(err, style: DxType.meta(c.inkMuted)),
          const SizedBox(height: 12),
          DxPress(
            onTap: () => _loadAll(),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: _box(c.focalBg, 10),
              child: Text(zh ? '重试' : 'Retry', style: DxType.meta(c.focalInk, semi: true)),
            ),
          ),
        ]),
      );

  Widget _buildStatusCard(DxColors c, bool zh, DxVoiceStatusDto st) {
    final ready = st.canDial && st.voiceEnabled && !st.numberSuspended;
    final gw = st.gatewayStatus.toLowerCase();
    final isOffline = st.status == 'upstream_unavailable' || gw == 'offline';

    final Color dotCol;
    final String title;
    final String? explanation;
    final bool showPolicyTags;
    final bool showRefreshBtn;

    if (st.busy) {
      dotCol = c.amber;
      title = zh ? '当前通话忙线中' : 'Line Busy';
      explanation = zh ? '该号码正在通话中，挂断后即可继续拨打。' : 'This number is currently on a call.';
      showPolicyTags = true;
      showRefreshBtn = false;
    } else if (ready) {
      dotCol = c.green;
      title = zh ? '语音在线 · 可正常呼叫' : 'Voice Online · Ready';
      explanation = null;
      showPolicyTags = true;
      showRefreshBtn = false;
    } else if (isOffline) {
      dotCol = c.amber;
      title = zh ? '运营商线路暂时离线' : 'Carrier Line Offline';
      explanation = zh
          ? '该号码目前在运营商侧暂时掉线，并非手机或账号设置问题。线路恢复在线后即可接打电话；如长时间未恢复，请联系客服核查。'
          : 'This number is temporarily offline on the carrier side — nothing is wrong with your device. Calling resumes once it returns online; contact support if this persists.';
      showPolicyTags = false;
      showRefreshBtn = true;
    } else if (st.status == 'disabled') {
      dotCol = c.inkMuted;
      title = zh ? '语音服务暂未开放' : 'Voice Service Paused';
      explanation = zh ? '当前暂未开放该线路的语音功能，如有需要请联系客服。' : 'Voice calling is currently paused on this line. Contact support if needed.';
      showPolicyTags = false;
      showRefreshBtn = true;
    } else if (st.numberSuspended) {
      dotCol = c.amber;
      title = zh ? '语音接入已暂停' : 'Voice Access Paused';
      explanation = zh ? '该号码的语音功能目前处于暂停状态，可在下方恢复或联系客服处理。' : 'Voice access is paused on this number. Resume below or contact support.';
      showPolicyTags = st.active;
      showRefreshBtn = false;
    } else if (!st.active || st.status == 'inactive') {
      dotCol = c.inkMuted;
      title = zh ? '语音通道未激活' : 'Voice Channel Inactive';
      explanation = zh ? '请确认号码在有效租期内且已开通「全能通话」档位，可点击刷新重新检查。' : 'Confirm this line is active on the Voice Call tier, then refresh to recheck.';
      showPolicyTags = false;
      showRefreshBtn = true;
    } else if (!st.voiceEnabled) {
      dotCol = c.amber;
      title = zh ? '该号码暂未开启语音' : 'Voice Not Enabled';
      explanation = zh ? '运营商侧尚未开启该号码的语音策略，请稍后刷新或联系客服处理。' : 'Voice policy is not yet enabled on this number. Refresh later or contact support.';
      showPolicyTags = true;
      showRefreshBtn = true;
    } else {
      dotCol = c.amber;
      title = zh ? '语音通道暂未就绪' : 'Voice Channel Not Ready';
      explanation = zh ? '运营商语音通道正在同步或短暂波动，请稍后点击刷新重试。' : 'The carrier voice gateway is not ready yet. Please refresh in a moment.';
      showPolicyTags = st.active;
      showRefreshBtn = true;
    }

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: _box(c.card, 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(width: 9, height: 9, decoration: BoxDecoration(color: dotCol, shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Expanded(child: Text(title, style: DxType.sub(c.ink, semi: true))),
          if (st.carrier != null && st.carrier!.isNotEmpty)
            Text(st.carrier!, style: DxType.meta(c.inkMuted)),
        ]),
        if (explanation != null) ...[
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: _box(dotCol == c.amber ? c.amber.withValues(alpha: 0.11) : c.field, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Padding(
                  padding: const EdgeInsets.only(top: 1),
                  child: Icon(Icons.info_outline_rounded, size: 15, color: dotCol == c.amber ? c.amber : c.inkMuted),
                ),
                const SizedBox(width: 8),
                Expanded(child: Text(explanation, style: DxType.meta(c.inkSoft))),
              ]),
              if (showRefreshBtn) ...[
                const SizedBox(height: 10),
                DxPress(
                  scale: 0.96,
                  onTap: _loading ? null : () { HapticFeedback.selectionClick(); _loadAll(); },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    decoration: _box(c.card, 8, c.rim),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(Icons.refresh_rounded, size: 13, color: c.ink),
                      const SizedBox(width: 5),
                      Text(_loading ? (zh ? '正在检查…' : 'Checking…') : (zh ? '刷新线路状态' : 'Refresh status'),
                          style: DxType.meta(c.ink, semi: true).copyWith(fontSize: 11.5)),
                    ]),
                  ),
                ),
              ],
            ]),
          ),
        ],
        if (showPolicyTags) ...[
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            _policyTag(c, zh ? '语音总开关' : 'Voice', st.voiceEnabled),
            _policyTag(c, zh ? '允许外呼' : 'Outbound', st.allowOutbound),
            _policyTag(c, zh ? '外部 SIP 终端' : 'SIP Client', st.allowExternalClients),
            if (_creds?.websocketUrl != null && _creds!.websocketUrl!.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: _box(c.accent.withValues(alpha: 0.14), 8),
                child: Text('WSS / WebRTC ✓', style: DxType.meta(c.accent, semi: true).copyWith(fontSize: 11)),
              ),
          ]),
        ],
      ]),
    );
  }

  Widget _policyTag(DxColors c, String label, bool on) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
        decoration: _box(on ? c.green.withValues(alpha: 0.14) : c.field, 8),
        child: Text('$label ${on ? '✓' : '✕'}', style: DxType.meta(on ? c.green : c.inkMuted, semi: true).copyWith(fontSize: 11)),
      );

  Widget _buildInAppCallCard(DxColors c, bool zh, DxVoiceStatusDto st) => ListenableBuilder(
        listenable: DxVoiceEngine.instance,
        builder: (context, _) {
          final eng = DxVoiceEngine.instance;
          final phase = eng.regPhase(widget.line.id);
          final isOnline = phase == DxSipRegPhase.registered;
          final isConn = phase == DxSipRegPhase.connecting;
          final ready = st.canDial && st.voiceEnabled && !st.numberSuspended;
          final regErr = ready ? eng.regError(widget.line.id, zh: zh) : null;
          final badgeCol = !ready
              ? (st.busy ? c.amber : c.inkMuted)
              : (isOnline ? c.green : (isConn ? c.amber : c.inkMuted));
          final badgeText = !ready
              ? (st.busy ? (zh ? '通话中' : 'Busy') : (zh ? '等待线路恢复' : 'Waiting for line'))
              : (isOnline ? (zh ? '已在线 · 可接打' : 'Online') : (isConn ? (zh ? '连接中…' : 'Connecting…') : (zh ? '未连接' : 'Offline')));

          return Container(
            padding: const EdgeInsets.all(16),
            decoration: _box(c.card, 16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Icon(Icons.phone_in_talk_rounded, size: 18, color: c.ink),
                const SizedBox(width: 8),
                Expanded(child: Text(zh ? 'App 内置通话' : 'Built-in Calling', style: DxType.sub(c.ink, semi: true))),
                DxPress(
                  scale: 0.95,
                  onTap: (!ready || isConn)
                      ? null
                      : () {
                          HapticFeedback.selectionClick();
                          if (isOnline) {
                            unawaited(eng.disconnect(widget.line.id));
                            DxToast.show(zh ? '已断开内置通话连接' : 'Disconnected');
                          } else {
                            unawaited(eng.connect(widget.store, widget.line, existingCreds: _creds));
                          }
                        },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                    decoration: _box(ready && isOnline ? c.green.withValues(alpha: 0.14) : c.field, 8),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Container(width: 6, height: 6, decoration: BoxDecoration(color: badgeCol, shape: BoxShape.circle)),
                      const SizedBox(width: 5),
                      Text(badgeText, style: DxType.meta(ready && isOnline ? c.green : c.inkSoft, semi: true).copyWith(fontSize: 11)),
                    ]),
                  ),
                ),
              ]),
              const SizedBox(height: 6),
              Text(
                zh ? '直接在 NoonPing 内拨打与接听美国电话，无需安装外部软电话；下方仍支持导出到其他 SIP 设备。'
                    : 'Make and answer US calls directly inside NoonPing; external SIP setup below stays available for extra devices.',
                style: DxType.meta(c.inkMuted),
              ),
              if (ready && phase == DxSipRegPhase.failed && regErr != null) ...[
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: _box(c.redBg, 12),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
                    Icon(Icons.info_outline_rounded, size: 15, color: c.red),
                    const SizedBox(width: 8),
                    Expanded(child: Text(regErr, style: DxType.meta(c.red))),
                    const SizedBox(width: 8),
                    DxPress(
                      scale: 0.95,
                      onTap: () {
                        HapticFeedback.selectionClick();
                        unawaited(eng.connect(widget.store, widget.line, existingCreds: _creds, forceReconnect: true));
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                        decoration: _box(c.card, 8),
                        child: Text(zh ? '重试' : 'Retry', style: DxType.meta(c.ink, semi: true).copyWith(fontSize: 11.5)),
                      ),
                    ),
                  ]),
                ),
              ],
              if (_phoneReadiness case final readiness?) ...[
                const SizedBox(height: 10),
                if (readiness['ignoring_battery_optimizations'] == true &&
                    readiness['notifications_enabled'] == true &&
                    readiness['full_screen_intent_allowed'] == true &&
                    readiness['incoming_channel_ready'] == true)
                  Row(children: [
                    Icon(Icons.check_circle_outline_rounded, size: 14, color: c.green),
                    const SizedBox(width: 5),
                    Text(zh ? '后台来电设置已就绪' : 'Background call settings ready', style: DxType.meta(c.green)),
                  ])
                else
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final (key, target, cn, en) in [
                      ('ignoring_battery_optimizations', 'battery', '允许后台电池使用', 'Allow background battery use'),
                      ('notifications_enabled', 'notifications', '开启来电通知', 'Enable call notifications'),
                      ('full_screen_intent_allowed', 'full_screen_intent', '允许全屏来电', 'Allow full-screen calls'),
                      ('incoming_channel_ready', 'incoming_channel', '检查来电通知频道', 'Check incoming call channel'),
                    ])
                      if (readiness[key] != true)
                        DxPress(
                          scale: 0.96,
                          onTap: () {
                            HapticFeedback.selectionClick();
                            eng.openBackgroundSetting(target);
                          },
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                            decoration: _box(c.field, 9),
                            child: Row(mainAxisSize: MainAxisSize.min, children: [
                              Icon(Icons.tune_rounded, size: 13, color: c.accent),
                              const SizedBox(width: 5),
                              Text(zh ? cn : en, style: DxType.meta(c.inkSoft, semi: true).copyWith(fontSize: 12)),
                            ]),
                          ),
                        ),
                  ]),
              ],
              const SizedBox(height: 14),
              Row(children: [
                Expanded(
                  child: DxPress(
                    scale: 0.98,
                    onTap: ready
                        ? () {
                            HapticFeedback.selectionClick();
                            showDxDialpad(context, widget.store, widget.line);
                          }
                        : null,
                    child: Container(
                      height: 46, alignment: Alignment.center,
                      decoration: _box(ready ? c.focalBg : c.field, 13),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.dialpad_rounded, size: 17, color: ready ? c.focalInk : c.inkMuted),
                        const SizedBox(width: 7),
                        Text(
                          ready
                              ? (zh ? '打开拨号盘拨打电话' : 'Open Dialpad')
                              : (st.busy ? (zh ? '通话忙线，稍后可拨打' : 'Line is busy') : (zh ? '线路恢复在线后可拨打' : 'Available once online')),
                          style: DxType.sub(ready ? c.focalInk : c.inkMuted, semi: true),
                        ),
                      ]),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                DxPress(
                  scale: 0.95,
                  onTap: () {
                    HapticFeedback.selectionClick();
                    showDxPhoneSettingsPage(context, widget.store).then((_) {
                      if (mounted) unawaited(_readPhoneReadiness());
                    });
                  },
                  child: Container(
                    height: 46,
                    padding: const EdgeInsets.symmetric(horizontal: 13),
                    alignment: Alignment.center,
                    decoration: _box(c.field, 13),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(Icons.tune_rounded, size: 17, color: c.inkSoft),
                      const SizedBox(width: 5),
                      Text(zh ? '铃声与按键' : 'Sound', style: DxType.meta(c.inkSoft, semi: true)),
                    ]),
                  ),
                ),
              ]),
            ]),
          );
        },
      );

  Widget _buildSipCard(DxColors c, bool zh, DxVoiceStatusDto st) {
    final bound = st.client;
    final creds = _creds;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: _box(c.card, 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(Icons.dialer_sip_outlined, size: 18, color: c.ink),
          const SizedBox(width: 8),
          Expanded(child: Text(zh ? '外部 SIP 软电话' : 'External SIP Softphone', style: DxType.sub(c.ink, semi: true))),
          if (bound != null)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: _box(bound.effectiveSuspended ? c.amber.withValues(alpha: 0.16) : c.green.withValues(alpha: 0.14), 8),
              child: Text(bound.effectiveSuspended ? (zh ? '已暂停' : 'Paused') : (zh ? '已绑定' : 'Bound'),
                  style: DxType.meta(bound.effectiveSuspended ? c.amber : c.green, semi: true).copyWith(fontSize: 11)),
            ),
        ]),
        const SizedBox(height: 6),
        Text(
          zh ? '支持一键导入 SimHub Phone、Linphone 等标准 SIP 软电话；号码到期将自动吊销凭据保障隔离。'
              : 'Import into SimHub Phone or any standard SIP softphone. Auto-revoked upon lease expiry.',
          style: DxType.meta(c.inkMuted),
        ),
        const SizedBox(height: 14),
        if (creds == null) ...[
          DxPress(
            scale: 0.98,
            onTap: (_busy || !st.active) ? null : () => _bind(rotate: false),
            child: Container(
              height: 46, alignment: Alignment.center,
              decoration: _box((_busy || !st.active) ? c.field : c.focalBg, 13),
              child: _busy
                  ? SizedBox(width: 17, height: 17, child: CircularProgressIndicator(strokeWidth: 2, color: c.ink))
                  : Text(
                      !st.active
                          ? (zh ? '线路在线后可生成 SIP 凭据' : 'Available once line is online')
                          : (bound != null
                              ? (zh ? '查看 / 获取 SIP 凭据与二维码' : 'Fetch SIP Credentials & QR')
                              : (zh ? '一键绑定 SIP 终端并生成凭据' : 'Bind SIP Client & Get Credentials')),
                      style: DxType.sub((_busy || !st.active) ? c.inkMuted : c.focalInk, semi: true),
                    ),
            ),
          ),
        ] else ...[
          Center(
            child: Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14)),
              child: QrImageView(
                data: creds.provisioningJson,
                version: QrVersions.auto,
                size: 168,
                backgroundColor: Colors.white,
              ),
            ),
          ),
          const SizedBox(height: 12),
          DxPress(
            scale: 0.98,
            onTap: () => _copy(zh ? 'SimHub Phone 配网 JSON' : 'Provisioning JSON', creds.provisioningJson),
            child: Container(
              height: 44, alignment: Alignment.center,
              decoration: _box(c.focalBg, 13),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.copy_all_rounded, size: 16, color: c.focalInk),
                const SizedBox(width: 6),
                Text(zh ? '复制配网 JSON（直接粘贴进 SimHub Phone）' : 'Copy Provisioning JSON', style: DxType.meta(c.focalInk, semi: true)),
              ]),
            ),
          ),
          const SizedBox(height: 14),
          _kvRow(c, zh ? 'SIP 用户名' : 'Username', creds.sipUsername, mono: true),
          _kvRow(
            c,
            zh ? 'SIP 密码' : 'Password',
            (creds.sipPassword != null && creds.sipPassword!.isNotEmpty)
                ? (_showSecret ? creds.sipPassword! : '••••••••••••')
                : (creds.ha1 != null ? (_showSecret ? creds.ha1! : 'HA1 ••••••••') : '—'),
            rawCopy: creds.sipPassword ?? creds.ha1 ?? '',
            mono: true,
            trailing: DxPress(
              onTap: () => setState(() => _showSecret = !_showSecret),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: Icon(_showSecret ? Icons.visibility_off_outlined : Icons.visibility_outlined, size: 16, color: c.inkMuted),
              ),
            ),
          ),
          _kvRow(c, 'SIP Proxy', creds.sipProxy, mono: true),
          _kvRow(c, 'Domain', creds.domain, mono: true),
          _kvRow(c, zh ? '传输协议' : 'Transport', '${creds.transport.toUpperCase()} · ${creds.registrationExpiresSeconds}s', mono: true),
          if (creds.websocketUrl != null && creds.websocketUrl!.isNotEmpty)
            _kvRow(c, 'WebSocket (WSS)', creds.websocketUrl!, mono: true),
        ],
        if (bound != null || creds != null) ...[
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: DxPress(
                scale: 0.97,
                onTap: _busy ? null : () => _bind(rotate: true),
                child: Container(
                  height: 38, alignment: Alignment.center,
                  decoration: _box(c.field, 10),
                  child: Text(zh ? '轮换密码' : 'Rotate', style: DxType.meta(c.inkSoft, semi: true)),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: DxPress(
                scale: 0.97,
                onTap: _busy ? null : () => _toggleSuspend(bound?.suspended ?? creds?.suspended ?? false),
                child: Container(
                  height: 38, alignment: Alignment.center,
                  decoration: _box(c.field, 10),
                  child: Text((bound?.suspended ?? creds?.suspended ?? false) ? (zh ? '恢复' : 'Resume') : (zh ? '暂停' : 'Pause'),
                      style: DxType.meta(c.inkSoft, semi: true)),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: DxPress(
                scale: 0.97,
                onTap: _busy ? null : _revoke,
                child: Container(
                  height: 38, alignment: Alignment.center,
                  decoration: _box(c.redBg, 10),
                  child: Text(zh ? '吊销终端' : 'Revoke', style: DxType.meta(c.red, semi: true)),
                ),
              ),
            ),
          ]),
        ],
      ]),
    );
  }

  Widget _kvRow(DxColors c, String label, String value, {String? rawCopy, bool mono = false, Widget? trailing}) => Padding(
        padding: const EdgeInsets.only(bottom: 7),
        child: DxPress(
          scale: 0.99,
          onTap: () => _copy(label, rawCopy ?? value),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
            decoration: _box(c.field, 10),
            child: Row(children: [
              Text(label, style: DxType.meta(c.inkMuted)),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  value,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.right,
                  style: DxType.meta(c.ink, semi: true, mono: mono),
                ),
              ),
              ?trailing,
              const SizedBox(width: 4),
              Icon(Icons.copy_rounded, size: 13, color: c.inkMuted),
            ]),
          ),
        ),
      );

  Widget _buildCallsCard(DxColors c, bool zh) => Container(
        padding: const EdgeInsets.all(16),
        decoration: _box(c.card, 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.history_rounded, size: 18, color: c.inkSoft),
            const SizedBox(width: 8),
            Text(zh ? '近期通话记录（仅本租期）' : 'Recent Calls (This Lease)', style: DxType.sub(c.ink, semi: true)),
            const Spacer(),
            Text('${_calls.length}', style: DxType.meta(c.inkMuted, mono: true)),
          ]),
          const SizedBox(height: 10),
          if (_calls.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 16),
              child: Center(
                child: Text(zh ? '本租期内暂无通话记录' : 'No calls recorded in this lease period', style: DxType.meta(c.inkMuted)),
              ),
            )
          else
            for (final call in _calls)
              DxPress(
                scale: 0.99,
                onTap: () => _copy(zh ? '号码' : 'Number', call.peer),
                child: Container(
                  margin: const EdgeInsets.only(bottom: 8),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: _box(c.field, 12),
                  child: Row(children: [
                    Icon(
                      call.direction == 'in'
                          ? (call.outcome == 'answered' ? Icons.call_received_rounded : Icons.call_missed_rounded)
                          : Icons.call_made_rounded,
                      size: 17,
                      color: call.outcome == 'answered' ? c.green : (call.outcome == 'missed' || call.outcome == 'failed' ? c.red : c.amber),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(call.peer.isEmpty ? (zh ? '未知号码' : 'Unknown') : dxFormatUsPhone(call.peer), style: DxType.meta(c.ink, semi: true, mono: true)),
                        Text(
                          '${call.direction == 'in' ? (zh ? '呼入' : 'In') : (zh ? '呼出' : 'Out')} · ${_fmtTime(call.startedAt)}',
                          style: DxType.meta(c.inkMuted).copyWith(fontSize: 11),
                        ),
                      ]),
                    ),
                    Text(_fmtDuration(call.durationSec, zh), style: DxType.meta(call.outcome == 'answered' ? c.inkSoft : c.red, semi: true, mono: true)),
                    if (call.peer.isNotEmpty) ...[
                      const SizedBox(width: 10),
                      DxPress(
                        scale: 0.90,
                        onTap: () => startDxVoiceCall(context, widget.store, widget.line, call.peer),
                        child: Container(
                          width: 30, height: 30, alignment: Alignment.center,
                          decoration: _box(c.green.withValues(alpha: 0.14), 9),
                          child: Icon(Icons.call_rounded, size: 15, color: c.green),
                        ),
                      ),
                    ],
                  ]),
                ),
              ),
        ]),
      );
}
