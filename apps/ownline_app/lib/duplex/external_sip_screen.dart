import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../core/native.dart';
import 'call_screen.dart';
import 'motion.dart';
import 'sheets.dart';
import 'sip_qr_parser.dart';
import 'store.dart';
import 'tokens.dart';
import 'voice_engine.dart';

/// Confirmation dialog before removing a saved external SIP account.
Future<bool> confirmRemoveExternalSip(BuildContext context, DxStore store, DxExternalSipAccount acc) async {
  final zh = store.zh;
  final c = DxColors.of(store.skyPalette.isLightUi);
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      backgroundColor: c.card,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      title: Text(zh ? '删除外部 SIP 线路？' : 'Remove External SIP Line?', style: DxType.title(c.ink)),
      content: Text(
        zh
            ? '确定移除「${acc.displayTitle}」（${acc.domain}）？删除后将立即注销注册并清除本机保存的加密凭据，如需再次使用需重新扫码导入。'
            : 'Remove "${acc.displayTitle}" (${acc.domain})? It will unregister immediately and delete locally stored credentials.',
        style: DxType.body(c.inkMuted),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(ctx, false),
          child: Text(zh ? '取消' : 'Cancel', style: DxType.meta(c.inkMuted, semi: true)),
        ),
        TextButton(
          onPressed: () => Navigator.pop(ctx, true),
          child: Text(zh ? '确认删除' : 'Remove', style: DxType.meta(c.red, semi: true)),
        ),
      ],
    ),
  );
  if (ok == true) {
    HapticFeedback.mediumImpact();
    await DxVoiceEngine.instance.removeExternalAccount(acc.accountKey);
    DxToast.show(zh ? '已移除 ${acc.displayTitle}' : 'Removed ${acc.displayTitle}');
    return true;
  }
  return false;
}

/// Opens the External SIP QR Scan / Provisioning Import & Management screen.
Future<void> showDxExternalSipScreen(BuildContext context, DxStore store, {bool autoLaunchScanner = false}) =>
    dxPushRoute<void>(
      context,
      DxSlideRoute<void>(builder: (_) => DxExternalSipScreen(store: store, autoLaunchScanner: autoLaunchScanner)),
    );

class DxExternalSipScreen extends StatefulWidget {
  const DxExternalSipScreen({super.key, required this.store, this.autoLaunchScanner = false});
  final DxStore store;
  final bool autoLaunchScanner;

  @override
  State<DxExternalSipScreen> createState() => _DxExternalSipScreenState();
}

class _DxExternalSipScreenState extends State<DxExternalSipScreen> {
  final _pasteCtrl = TextEditingController();
  final _userCtrl = TextEditingController();
  final _authUserCtrl = TextEditingController();
  final _passCtrl = TextEditingController();
  final _domainCtrl = TextEditingController();
  final _proxyCtrl = TextEditingController();
  final _labelCtrl = TextEditingController();

  bool _busy = false;
  bool _importing = false;
  bool _showPaste = false;
  bool _showManual = false;
  String _manualTransport = 'udp';
  String _manualSrtp = 'disabled';

  String? _error;
  Uri? _tlsPromptUri;
  String? _pendingRawPayload;
  List<DxExternalSipDraft> _preview = const [];

  @override
  void initState() {
    super.initState();
    unawaited(DxVoiceEngine.instance.refreshAccounts());
    if (widget.autoLaunchScanner) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_scanQr());
      });
    }
  }

  @override
  void dispose() {
    _pasteCtrl.dispose();
    _userCtrl.dispose();
    _authUserCtrl.dispose();
    _passCtrl.dispose();
    _domainCtrl.dispose();
    _proxyCtrl.dispose();
    _labelCtrl.dispose();
    super.dispose();
  }

  Future<void> _scanQr() async {
    if (_busy || _importing) return;
    HapticFeedback.selectionClick();
    final scanned = await Native.scanQr(zh: widget.store.zh);
    if (!mounted || scanned == null || scanned.isEmpty) return;
    await _resolvePayload(scanned);
  }

  Future<void> _pasteFromClipboard() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final raw = (data?.text ?? '').trim();
    if (!mounted) return;
    if (raw.isEmpty) {
      setState(() => _showPaste = true);
      DxToast.show(widget.store.zh ? '剪贴板为空，可手动粘贴链接或 JSON' : 'Clipboard is empty');
      return;
    }
    _pasteCtrl.text = raw;
    setState(() => _showPaste = true);
    await _resolvePayload(raw);
  }

  Future<void> _resolvePayload(String raw, {bool allowLanSelfSigned = false}) async {
    final zh = widget.store.zh;
    setState(() {
      _busy = true;
      _error = null;
      _tlsPromptUri = null;
      _pendingRawPayload = raw;
      _preview = const [];
    });
    try {
      final drafts = await DxSipQrParser.resolve(raw, allowLanSelfSigned: allowLanSelfSigned, zh: zh);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _preview = drafts;
        _error = null;
        _tlsPromptUri = null;
      });
      HapticFeedback.lightImpact();
      DxToast.show(zh ? '已解析 ${drafts.length} 条外部 SIP 线路，请核对后导入' : 'Parsed ${drafts.length} SIP account(s)');
    } on DxProvisioningTlsPromptException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _tlsPromptUri = e.uri;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e is DxSipParseException ? e.message : (zh ? '解析失败：$e' : 'Parse failed: $e');
      });
    }
  }

  void _buildManualPreview() {
    final zh = widget.store.zh;
    final user = _userCtrl.text.trim();
    final pass = _passCtrl.text.trim();
    final domain = _domainCtrl.text.trim();
    var proxy = _proxyCtrl.text.trim();
    if (user.isEmpty || domain.isEmpty || pass.isEmpty) {
      setState(() => _error = zh ? '请至少填写 SIP 用户名、密码（或 32 位 HA1）与 Domain' : 'Username, password/HA1, and domain are required');
      return;
    }
    if (proxy.isEmpty) proxy = 'sip:$domain;transport=$_manualTransport';
    if (!RegExp(r'^sips?:', caseSensitive: false).hasMatch(proxy)) proxy = 'sip:$proxy';
    if (!RegExp(r'[;?]transport=', caseSensitive: false).hasMatch(proxy)) proxy = '$proxy;transport=$_manualTransport';

    final isHa1 = RegExp(r'^[0-9a-fA-F]{32}$').hasMatch(pass);
    final authUser = _authUserCtrl.text.trim().isNotEmpty ? _authUserCtrl.text.trim() : user;
    final label = _labelCtrl.text.trim().isNotEmpty ? _labelCtrl.text.trim() : user;
    final draft = DxExternalSipDraft(
      username: user,
      authUsername: authUser,
      phoneNumber: user,
      domain: domain,
      realm: domain,
      registrarUri: proxy,
      transport: _manualTransport,
      srtp: _manualSrtp,
      password: isHa1 ? '' : pass,
      ha1: isHa1 ? pass.toLowerCase() : '',
      registrationExpiresSec: 300,
      label: label,
      group: zh ? '手动 SIP' : 'Manual SIP',
    );
    setState(() {
      _error = null;
      _tlsPromptUri = null;
      _preview = [draft];
    });
  }

  Future<void> _confirmImport() async {
    if (_importing || _preview.isEmpty) return;
    final zh = widget.store.zh;
    HapticFeedback.mediumImpact();
    setState(() {
      _importing = true;
      _error = null;
    });
    try {
      final count = await DxVoiceEngine.instance.importExternalAccounts(_preview);
      if (!mounted) return;
      setState(() {
        _importing = false;
        _preview = const [];
        _pendingRawPayload = null;
        _pasteCtrl.clear();
        _showPaste = false;
        _showManual = false;
      });
      DxToast.show(zh ? '已导入 $count 条外部 SIP 线路，正在自动注册上线' : 'Imported $count external SIP line(s)');
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _importing = false;
        _error = zh ? '保存失败：$e' : 'Import failed: $e';
      });
    }
  }

  Future<void> _toggleAccount(DxExternalSipAccount acc) async {
    HapticFeedback.selectionClick();
    try {
      await DxVoiceEngine.instance.setExternalEnabled(acc.accountKey, !acc.enabled);
      if (mounted) {
        DxToast.show(acc.enabled
            ? (widget.store.zh ? '已暂停 ${acc.displayTitle}' : 'Paused ${acc.displayTitle}')
            : (widget.store.zh ? '正在上线 ${acc.displayTitle}' : 'Connecting ${acc.displayTitle}'));
      }
    } catch (e) {
      if (mounted) DxToast.show(widget.store.zh ? '切换失败：$e' : 'Toggle failed: $e');
    }
  }

  Future<void> _removeAccount(DxExternalSipAccount acc) async {
    await confirmRemoveExternalSip(context, widget.store, acc);
  }

  String _fmtCallTime(DateTime dt) {
    final loc = dt.toLocal();
    return '${loc.month.toString().padLeft(2, '0')}-${loc.day.toString().padLeft(2, '0')} ${loc.hour.toString().padLeft(2, '0')}:${loc.minute.toString().padLeft(2, '0')}';
  }

  String _fmtCallDur(int sec, bool zh) {
    if (sec <= 0) return zh ? '未接通' : '0s';
    final m = sec ~/ 60, s = sec % 60;
    return m > 0 ? '${m.toString().padLeft(2, '0')}:${s.toString().padLeft(2, '0')}' : '${s}s';
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.store;
    final c = DxColors.of(s.skyPalette.isLightUi);
    final zh = s.zh;
    final bot = MediaQuery.viewPaddingOf(context).bottom;

    return DxManusPage(
      c: c,
      title: zh ? '扫码导入外部 SIP' : 'Scan External SIP',
      trailing: DxPress(
        scale: 0.92,
        onTap: () => unawaited(DxVoiceEngine.instance.refreshAccounts(reconnect: true)),
        child: SizedBox(width: 40, height: 40, child: Center(child: Icon(Icons.refresh_rounded, size: 20, color: c.ink))),
      ),
      body: ListenableBuilder(
        listenable: DxVoiceEngine.instance,
        builder: (context, _) {
          final eng = DxVoiceEngine.instance;
          final extAccounts = eng.externalAccounts;

          return ListView(
            physics: const BouncingScrollPhysics(),
            padding: EdgeInsets.fromLTRB(16, 8, 16, bot + 28),
            children: [
              // Primary Scan / Paste Hero Card
              Container(
                padding: const EdgeInsets.all(16),
                decoration: dxBox(c.card, r: 16, border: c.rim),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Row(children: [
                    Icon(Icons.qr_code_scanner_rounded, size: 20, color: c.ink),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(zh ? '扫描外部 SIP 配网二维码' : 'Scan External SIP Provisioning QR',
                          style: DxType.sub(c.ink, semi: true)),
                    ),
                  ]),
                  const SizedBox(height: 6),
                  Text(
                    zh
                        ? '支持 PinClode / Linphone 配网链接二维码（含多号合码）、NoonPing / SimHub JSON 二维码，也支持从相册识别截图或手动录入；凭据仅加密保存在本机。'
                        : 'Supports Linphone / PinClode provisioning URL QR codes (single or multi-line), NoonPing / SimHub JSON QR codes, gallery screenshots, or manual entry. Encrypted locally on device.',
                    style: DxType.meta(c.inkMuted),
                  ),
                  const SizedBox(height: 14),
                  DxPress(
                    scale: 0.98,
                    onTap: _busy ? null : _scanQr,
                    child: Container(
                      height: 48,
                      alignment: Alignment.center,
                      decoration: dxBox(c.focalBg, r: 13),
                      child: _busy
                          ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: c.focalInk))
                          : Row(mainAxisSize: MainAxisSize.min, children: [
                              Icon(Icons.qr_code_scanner_rounded, size: 19, color: c.focalInk),
                              const SizedBox(width: 8),
                              Text(zh ? '扫一扫二维码（支持相册选图）' : 'Scan QR Code (Camera / Gallery)',
                                  style: DxType.sub(c.focalInk, semi: true)),
                            ]),
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(children: [
                    Expanded(
                      child: DxPress(
                        scale: 0.97,
                        onTap: _busy ? null : _pasteFromClipboard,
                        child: Container(
                          height: 40,
                          alignment: Alignment.center,
                          decoration: dxBox(c.field, r: 11),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            Icon(Icons.content_paste_rounded, size: 15, color: c.inkSoft),
                            const SizedBox(width: 6),
                            Text(zh ? '粘贴配网链接 / JSON' : 'Paste URL / JSON', style: DxType.meta(c.inkSoft, semi: true)),
                          ]),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: DxPress(
                        scale: 0.97,
                        onTap: () => setState(() => _showManual = !_showManual),
                        child: Container(
                          height: 40,
                          alignment: Alignment.center,
                          decoration: dxBox(c.field, r: 11),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            Icon(Icons.tune_rounded, size: 15, color: c.inkSoft),
                            const SizedBox(width: 6),
                            Text(zh ? '手动填 SIP 参数' : 'Manual SIP Form', style: DxType.meta(c.inkSoft, semi: true)),
                          ]),
                        ),
                      ),
                    ),
                  ]),
                ]),
              ),

              if (_showPaste) ...[
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: dxBox(c.card, r: 16, border: c.rim),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Text(zh ? '粘贴配网链接、Linphone XML 或 JSON' : 'Paste Provisioning URL, XML, or JSON',
                        style: DxType.meta(c.ink, semi: true)),
                    const SizedBox(height: 8),
                    TextField(
                      controller: _pasteCtrl,
                      minLines: 2,
                      maxLines: 5,
                      style: DxType.meta(c.ink, mono: true),
                      decoration: InputDecoration(
                        hintText: 'https://.../api/v1/provisioning/...  or  {"sip_username":...}',
                        hintStyle: DxType.meta(c.inkFaint, mono: true),
                        filled: true,
                        fillColor: c.field,
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(11), borderSide: BorderSide.none),
                        contentPadding: const EdgeInsets.all(12),
                      ),
                    ),
                    const SizedBox(height: 10),
                    DxPress(
                      scale: 0.98,
                      onTap: _busy ? null : () => _resolvePayload(_pasteCtrl.text),
                      child: Container(
                        height: 42,
                        alignment: Alignment.center,
                        decoration: dxBox(c.focalBg, r: 11),
                        child: Text(zh ? '解析配网内容' : 'Parse Payload', style: DxType.meta(c.focalInk, semi: true)),
                      ),
                    ),
                  ]),
                ),
              ],

              if (_showManual) ...[
                const SizedBox(height: 12),
                _buildManualForm(c, zh),
              ],

              if (_tlsPromptUri != null) ...[
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.all(15),
                  decoration: dxBox(c.card, r: 16, border: c.amber.withValues(alpha: 0.55)),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(children: [
                      Icon(Icons.shield_outlined, size: 18, color: c.amber),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(zh ? '检测到局域网自签名 HTTPS 证书' : 'LAN Self-Signed HTTPS Certificate',
                            style: DxType.sub(c.ink, semi: true)),
                      ),
                    ]),
                    const SizedBox(height: 6),
                    Text(
                      zh
                          ? '配网地址 ${_tlsPromptUri!.host}:${_tlsPromptUri!.port} 使用局域网自签名证书。确认是你信任的内网 SIP 网关后，可仅对本次请求放行。'
                          : 'Host ${_tlsPromptUri!.host}:${_tlsPromptUri!.port} uses a self-signed LAN certificate. Confirm if you trust this local gateway.',
                      style: DxType.meta(c.inkMuted),
                    ),
                    const SizedBox(height: 12),
                    DxPress(
                      scale: 0.98,
                      onTap: _busy || _pendingRawPayload == null
                          ? null
                          : () => _resolvePayload(_pendingRawPayload!, allowLanSelfSigned: true),
                      child: Container(
                        height: 42,
                        alignment: Alignment.center,
                        decoration: dxBox(c.amber, r: 11),
                        child: Text(zh ? '信任本次局域网证书并重试' : 'Trust Once & Retry',
                            style: DxType.meta(Colors.black, semi: true)),
                      ),
                    ),
                  ]),
                ),
              ],

              if (_error != null) ...[
                const SizedBox(height: 12),
                dxErrorBanner(c, _error!),
              ],

              if (_preview.isNotEmpty) ...[
                const SizedBox(height: 14),
                _buildPreviewCard(c, zh),
              ],

              const SizedBox(height: 20),
              Row(children: [
                Text(zh ? '已导入的外部 SIP 线路' : 'Imported External SIP Lines', style: DxType.sub(c.ink, semi: true)),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                  decoration: dxBox(c.field, r: DxRadius.pill),
                  child: Text('${extAccounts.length}', style: DxType.meta(c.inkSoft, semi: true, mono: true)),
                ),
              ]),
              const SizedBox(height: 10),
              if (extAccounts.isEmpty)
                Container(
                  padding: const EdgeInsets.all(18),
                  decoration: dxBox(c.card, r: 16),
                  child: Text(
                    zh ? '还没有导入外部 SIP 线路。点击上方「扫一扫二维码」即可接入 PinClode、Linphone 或另一台设备的 SIP 账号。'
                        : 'No external SIP lines yet. Tap Scan QR Code above to add one.',
                    style: DxType.meta(c.inkMuted),
                  ),
                )
              else
                for (final acc in extAccounts) ...[
                  DxExternalSipCard(
                    store: s,
                    account: acc,
                    colors: c,
                    onDial: () => showDxExternalDialpad(context, s, acc),
                    onToggle: () => _toggleAccount(acc),
                    onRemove: () => _removeAccount(acc),
                  ),
                  const SizedBox(height: 10),
                ],
              if (eng.externalCallLog.isNotEmpty) ...[
                const SizedBox(height: 14),
                Row(children: [
                  Text(zh ? '外部 SIP 最近通话记录' : 'Recent External SIP Calls', style: DxType.sub(c.ink, semi: true)),
                  const Spacer(),
                  DxPress(
                    onTap: () => unawaited(eng.clearExternalCallLog()),
                    child: Text(zh ? '清空' : 'Clear', style: DxType.meta(c.inkMuted, semi: true)),
                  ),
                ]),
                const SizedBox(height: 10),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  decoration: dxBox(c.card, r: 16),
                  child: Column(children: [
                    for (int i = 0; i < eng.externalCallLog.take(15).length; i++) ...[
                      if (i > 0) Divider(height: 1, color: c.divider),
                      Builder(builder: (_) {
                        final rec = eng.externalCallLog[i];
                        final acc = extAccounts.where((a) => a.accountKey == rec.accountKey).firstOrNull;
                        final isIn = rec.direction == 'in';
                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          child: Row(children: [
                            Icon(
                              isIn ? Icons.call_received_rounded : Icons.call_made_rounded,
                              size: 16,
                              color: rec.answered ? c.green : c.amber,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                Text(rec.peer, style: DxType.meta(c.ink, semi: true, mono: true)),
                                const SizedBox(height: 2),
                                Text(
                                  '${rec.ownNumber.isNotEmpty ? '${rec.ownNumber} · ' : ''}${_fmtCallTime(rec.startedAt)} · ${_fmtCallDur(rec.durationSec, zh)}',
                                  maxLines: 1, overflow: TextOverflow.ellipsis,
                                  style: DxType.meta(c.inkMuted).copyWith(fontSize: 11),
                                ),
                              ]),
                            ),
                            if (acc != null && acc.enabled)
                              DxPress(
                                scale: 0.92,
                                onTap: () => showDxExternalDialpad(context, s, acc, initialNumber: rec.peer),
                                child: Container(
                                  width: 34, height: 34, alignment: Alignment.center,
                                  decoration: dxBox(c.field, circle: true),
                                  child: Icon(Icons.call_rounded, size: 16, color: c.green),
                                ),
                              ),
                          ]),
                        );
                      }),
                    ],
                  ]),
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  Widget _buildManualForm(DxColors c, bool zh) => Container(
        padding: const EdgeInsets.all(15),
        decoration: dxBox(c.card, r: 16, border: c.rim),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(zh ? '手动填写 SIP 接入参数' : 'Manual SIP Parameters', style: DxType.sub(c.ink, semi: true)),
          const SizedBox(height: 10),
          _field(c, _userCtrl, zh ? 'SIP 用户名 / 绑定号码（如 +15550100001）' : 'SIP Username / Number'),
          _field(c, _authUserCtrl, zh ? '认证用户名（留空默认同用户名）' : 'Auth Username (optional)'),
          _field(c, _passCtrl, zh ? 'SIP 密码或 32 位 HA1 哈希' : 'SIP Password or 32-hex HA1', obscure: true),
          _field(c, _domainCtrl, zh ? 'SIP Domain（如 webrtc.local）' : 'SIP Domain'),
          _field(c, _proxyCtrl, zh ? 'SIP Proxy（如 sip:192.168.0.122:5360;transport=udp）' : 'SIP Proxy URI'),
          _field(c, _labelCtrl, zh ? '备注名称（可选）' : 'Label (optional)'),
          const SizedBox(height: 4),
          Row(children: [
            Text(zh ? '传输协议' : 'Transport', style: DxType.meta(c.inkMuted)),
            const Spacer(),
            for (final t in const ['udp', 'tcp', 'tls']) ...[
              const SizedBox(width: 6),
              DxPress(
                onTap: () => setState(() {
                  _manualTransport = t;
                  _manualSrtp = t == 'tls' ? 'optional' : 'disabled';
                }),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                  decoration: dxBox(_manualTransport == t ? c.focalBg : c.field, r: 9),
                  child: Text(t.toUpperCase(),
                      style: DxType.meta(_manualTransport == t ? c.focalInk : c.inkSoft, semi: true, mono: true)),
                ),
              ),
            ],
          ]),
          const SizedBox(height: 10),
          Row(children: [
            Text('SRTP', style: DxType.meta(c.inkMuted)),
            const Spacer(),
            for (final pair in const [('disabled', '关闭'), ('optional', '可选'), ('mandatory', '强制')]) ...[
              const SizedBox(width: 6),
              DxPress(
                onTap: () => setState(() => _manualSrtp = pair.$1),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: dxBox(_manualSrtp == pair.$1 ? c.focalBg : c.field, r: 9),
                  child: Text(zh ? pair.$2 : pair.$1,
                      style: DxType.meta(_manualSrtp == pair.$1 ? c.focalInk : c.inkSoft, semi: true)),
                ),
              ),
            ],
          ]),
          const SizedBox(height: 14),
          DxPress(
            scale: 0.98,
            onTap: _buildManualPreview,
            child: Container(
              height: 42,
              alignment: Alignment.center,
              decoration: dxBox(c.focalBg, r: 11),
              child: Text(zh ? '生成预览并准备导入' : 'Preview Account', style: DxType.meta(c.focalInk, semi: true)),
            ),
          ),
        ]),
      );

  Widget _field(DxColors c, TextEditingController ctrl, String hint, {bool obscure = false}) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: TextField(
          controller: ctrl,
          obscureText: obscure,
          style: DxType.meta(c.ink, mono: true),
          decoration: InputDecoration(
            hintText: hint,
            hintStyle: DxType.meta(c.inkFaint),
            filled: true,
            fillColor: c.field,
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
            contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
          ),
        ),
      );

  Widget _buildPreviewCard(DxColors c, bool zh) => Container(
        padding: const EdgeInsets.all(16),
        decoration: dxBox(c.card, r: 16, border: c.green.withValues(alpha: 0.55)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Icon(Icons.check_circle_outline_rounded, size: 19, color: c.green),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                zh ? '待导入 ${_preview.length} 条 SIP 线路（确认后立即注册）' : '${_preview.length} SIP Line(s) Ready to Import',
                style: DxType.sub(c.ink, semi: true),
              ),
            ),
            DxPress(
              onTap: () => setState(() => _preview = const []),
              child: Icon(Icons.close_rounded, size: 18, color: c.inkMuted),
            ),
          ]),
          const SizedBox(height: 10),
          for (final d in _preview)
            Container(
              margin: const EdgeInsets.only(bottom: 8),
              padding: const EdgeInsets.all(12),
              decoration: dxBox(c.field, r: 11),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: Text(d.displayNumber, style: DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono'))),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                    decoration: dxBox(c.accent.withValues(alpha: 0.16), r: 6),
                    child: Text('${d.transport.toUpperCase()} · ${d.srtp}',
                        style: DxType.meta(c.accent, semi: true, mono: true).copyWith(fontSize: 10.5)),
                  ),
                ]),
                const SizedBox(height: 4),
                Text('Domain: ${d.domain} · Proxy: ${d.registrarUri}',
                    maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.inkMuted, mono: true).copyWith(fontSize: 11)),
              ]),
            ),
          const SizedBox(height: 6),
          DxPress(
            scale: 0.98,
            onTap: _importing ? null : _confirmImport,
            child: Container(
              height: 46,
              alignment: Alignment.center,
              decoration: dxBox(c.green, r: 12),
              child: _importing
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : Text(zh ? '确认导入并注册上线' : 'Confirm Import & Register',
                      style: DxType.sub(Colors.white, semi: true)),
            ),
          ),
        ]),
      );
}

/// Compact reusable card for an imported external SIP line (used in both Lines tab and External SIP screen).
class DxExternalSipCard extends StatelessWidget {
  const DxExternalSipCard({
    super.key,
    required this.store,
    required this.account,
    required this.colors,
    required this.onDial,
    required this.onToggle,
    required this.onRemove,
  });

  final DxStore store;
  final DxExternalSipAccount account;
  final DxColors colors;
  final VoidCallback onDial, onToggle, onRemove;

  @override
  Widget build(BuildContext context) {
    final c = colors;
    final zh = store.zh;
    final eng = DxVoiceEngine.instance;
    final phase = eng.regPhase(account.accountKey);
    final err = eng.regError(account.accountKey, zh: zh);
    final isOnline = phase == DxSipRegPhase.registered;
    final isConn = phase == DxSipRegPhase.connecting;
    final isFail = phase == DxSipRegPhase.failed;
    final dotCol = !account.enabled ? c.inkFaint : (isOnline ? c.green : (isConn ? c.amber : (isFail ? c.red : c.inkMuted)));
    final statusText = !account.enabled
        ? (zh ? '已暂停' : 'Paused')
        : (isOnline ? (zh ? '已在线 · 可接打' : 'Online') : (isConn ? (zh ? '注册中…' : 'Connecting…') : (isFail ? (zh ? '注册失败' : 'Failed') : (zh ? '未连接' : 'Offline'))));

    return Container(
      padding: const EdgeInsets.all(15),
      decoration: BoxDecoration(color: c.listSurface, borderRadius: BorderRadius.circular(18), border: Border.all(color: c.rim, width: 0.7)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: dotCol, shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Expanded(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(account.displayTitle, maxLines: 1, style: DxType.sub(c.ink, semi: true).copyWith(fontFamily: 'JetBrainsMono', fontSize: 17)),
            ),
          ),
          const SizedBox(width: 6),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(color: c.glassLight, borderRadius: BorderRadius.circular(DxRadius.pill)),
            child: Text('${account.transport.toUpperCase()} · ${zh ? '外部' : 'EXT'}',
                style: DxType.meta(c.inkSoft, semi: true, mono: true).copyWith(fontSize: 10.5)),
          ),
        ]),
        const SizedBox(height: 6),
        Row(children: [
          Expanded(
            child: Text('${account.domain} · $statusText',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: DxType.meta(isFail ? c.red : c.inkMuted)),
          ),
        ]),
        if (isFail && err != null && err.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(err, maxLines: 2, overflow: TextOverflow.ellipsis, style: DxType.meta(c.red).copyWith(fontSize: 11)),
        ],
        const SizedBox(height: 12),
        Row(children: [
          Expanded(
            child: DxPress(
              scale: 0.97,
              onTap: account.enabled ? onDial : null,
              child: Opacity(
                opacity: account.enabled ? 1.0 : 0.4,
                child: Container(
                  height: 36,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: c.focalBg, borderRadius: BorderRadius.circular(10)),
                  child: Text(zh ? '拨号' : 'Dial', style: DxType.meta(c.focalInk, semi: true)),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: DxPress(
              scale: 0.97,
              onTap: onToggle,
              child: Container(
                height: 36,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: c.glassLight, borderRadius: BorderRadius.circular(10)),
                child: Text(account.enabled ? (zh ? '暂停' : 'Pause') : (zh ? '上线' : 'Enable'),
                    style: DxType.meta(c.ink, semi: true)),
              ),
            ),
          ),
          const SizedBox(width: 8),
          DxPress(
            scale: 0.94,
            onTap: onRemove,
            child: Container(
              width: 38,
              height: 36,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: c.redBg, borderRadius: BorderRadius.circular(10)),
              child: Icon(Icons.delete_outline_rounded, size: 17, color: c.red),
            ),
          ),
        ]),
      ]),
    );
  }
}
