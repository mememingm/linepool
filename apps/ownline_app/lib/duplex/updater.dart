import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ota_update/ota_update.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'dx_api.dart';
import 'motion.dart';
import 'tokens.dart';

/// Release manifest at `<baseUrl>/download/android/latest.json` (isolated from OwnLine).
class DxAppRelease {
  const DxAppRelease._({required this.code, required this.name, required this.url, required this.notes, required this.minCode, required this.sha256});

  final int code, minCode;
  final String name, notes;
  final Uri url;
  final String? sha256;

  static DxAppRelease? fromJson(Object? j, String expectedBaseUrl) {
    if (j is! Map) return null;
    final code = j['versionCode'], name = j['versionName'] ?? j['version'], url = j['url'];
    if (code is! int || name is! String || url is! String) return null;
    final uri = Uri.tryParse(url), baseUri = Uri.tryParse(expectedBaseUrl);
    if (uri == null || baseUri == null || uri.scheme != 'https' || uri.host != baseUri.host) return null;
    final sum = j['sha256'];
    if (sum is! String || !DxUpdater._reSha256.hasMatch(sum)) return null;
    return DxAppRelease._(
      code: code, name: name, url: uri, notes: (j['notes'] as String?) ?? '',
      minCode: (j['minVersionCode'] as int?) ?? 0,
      sha256: sum,
    );
  }
}

/// Duplex in-app OTA updater (manifest check + SHA-256 verified APK download + installer launch).
class DxUpdater {
  static final nav = GlobalKey<NavigatorState>();
  static String versionName = '';
  static int versionCode = 0;
  static bool _versionLoaded = false, _initialized = false, _open = false;
  static String Function() _baseUrlProvider = () => DxApi.defaultBase;
  static bool Function() _zhProvider = () => true;
  static int? _laterCode;
  static DateTime? _laterAt, _lastAt;
  static DxAppRelease? _last;
  static Future<DxAppRelease?>? _early;

  static final _reSha256 = RegExp(r'^[a-fA-F0-9]{64}$'), _reTrailingSlash = RegExp(r'/+$');
  static final Dio _dio = Dio(BaseOptions(connectTimeout: const Duration(seconds: 6), receiveTimeout: const Duration(seconds: 6)));

  static String get _effectiveBase {
    final s = _baseUrlProvider().trim().replaceAll(_reTrailingSlash, '');
    return s.startsWith('https://') ? s : DxApi.defaultBase;
  }

  static String get displayVersion => versionName.isNotEmpty ? 'v$versionName ($versionCode)' : 'v0.7';

  static Future<void> init({required String Function() baseUrlProvider, required bool Function() zhProvider}) async {
    _baseUrlProvider = baseUrlProvider;
    _zhProvider = zhProvider;
    await _loadVersion();
    if (!_initialized) { _initialized = true; WidgetsBinding.instance.addObserver(_DxResumeObserver()); }
    _early = fetch(fresh: true).catchError((Object _) => null);
  }

  static Future<void> _loadVersion() async {
    if (_versionLoaded) return;
    try {
      final info = await PackageInfo.fromPlatform();
      versionName = info.version;
      final parsed = int.tryParse(info.buildNumber);
      if (parsed != null && parsed > 0) { versionCode = parsed; _versionLoaded = true; }
    } catch (_) {}
  }

  static Future<DxAppRelease?> fetch({bool fresh = false}) async {
    final now = DateTime.now(), cachedAt = _lastAt;
    if (!fresh && cachedAt != null && now.difference(cachedAt) < const Duration(minutes: 10)) return _last;
    final base = _effectiveBase;
    final resp = await _dio.get<Object?>('$base/download/android/latest.json', queryParameters: {'t': now.millisecondsSinceEpoch});
    final rel = DxAppRelease.fromJson(resp.data, base);
    if (_lastAt == null || !now.isBefore(_lastAt!)) { _last = rel; _lastAt = now; }
    return rel;
  }

  static Future<void> checkOnLaunch() => _silentCheck(useEarly: true);
  static Future<void> checkOnResume() => _silentCheck(useEarly: false);

  static Future<void> _silentCheck({required bool useEarly}) async {
    if (_open) return;
    try { await (useEarly ? (_early ?? fetch()) : fetch()); await _offer(); } catch (_) {}
  }

  static Future<void> _offer() async {
    if (_open || _last == null) return;
    await _loadVersion();
    final rel = _last, ctx = nav.currentContext;
    if (_open || !_versionLoaded || rel == null || rel.code <= versionCode || ctx == null || !ctx.mounted) return;
    final force = versionCode < rel.minCode, later = _laterAt;
    if (!force && _laterCode == rel.code && later != null && DateTime.now().difference(later) < const Duration(hours: 4)) return;
    _open = true;
    try {
      await _showUpdateSheet(ctx, rel, zh: _zhProvider());
    } finally {
      _laterCode = rel.code; _laterAt = DateTime.now(); _open = false;
    }
  }

  static Future<void> checkByHand(BuildContext context, {required bool zh}) async {
    if (_open || !context.mounted) return;
    _open = true;
    try {
      DxToast.show(zh ? '正在检查更新…' : 'Checking for updates…');
      await _loadVersion();
      if (!context.mounted) return;
      if (!_versionLoaded) return DxToast.show(zh ? '无法读取当前版本号' : 'Could not read current version');
      DxAppRelease? rel;
      try {
        rel = await fetch(fresh: true);
      } on DioException catch (e) {
        return DxToast.show(e.response?.statusCode == 404
            ? (zh ? '已是最新版本 $versionName' : 'You are on the latest version $versionName')
            : (zh ? '连不上更新服务器，请稍后再试' : 'Cannot reach update server, try later'));
      } catch (_) {
        return DxToast.show(zh ? '连不上更新服务器，请稍后再试' : 'Cannot reach update server, try later');
      }
      if (!context.mounted) return;
      if (rel == null) return DxToast.show(zh ? '暂未发现可用更新（$versionName）' : 'No update available ($versionName)');
      if (rel.code <= versionCode) return DxToast.show(zh ? '已是最新版本 $versionName' : 'Already on latest version $versionName');
      await _showUpdateSheet(context, rel, zh: zh);
    } finally {
      _open = false;
    }
  }
}

Future<void> _showUpdateSheet(BuildContext context, DxAppRelease rel, {required bool zh}) {
  final force = DxUpdater.versionCode < rel.minCode;
  return showDxFastSheet<void>(
    context: context, barrierDismissible: !force, barrierColor: const Color(0x7A060812), avoidKeyboard: false,
    builder: (_) => PopScope(canPop: !force, child: _DxUpdateSheet(rel: rel, force: force, zh: zh)),
  );
}

class _DxUpdateSheet extends StatefulWidget {
  const _DxUpdateSheet({required this.rel, required this.force, required this.zh});
  final DxAppRelease rel;
  final bool force, zh;

  @override
  State<_DxUpdateSheet> createState() => _DxUpdateSheetState();
}

class _DxUpdateSheetState extends State<_DxUpdateSheet> {
  StreamSubscription<OtaEvent>? _sub;
  double? _progress;
  bool _installing = false;
  String? _err;

  @override
  void dispose() { _sub?.cancel(); super.dispose(); }

  void _fail(String msg) { if (mounted) setState(() { _progress = null; _installing = false; _err = msg; }); }

  Future<void> _start() async {
    if (_progress != null && !_installing) return;
    HapticFeedback.mediumImpact();
    final prev = _sub;
    _sub = null;
    setState(() { _progress = 0; _installing = false; _err = null; });
    try {
      await prev?.cancel();
      if (!mounted) return;
      final rel = widget.rel, zh = widget.zh, safe = rel.name.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      _sub = OtaUpdate()
          .execute(rel.url.toString(), destinationFilename: 'NoonPing-$safe.apk', sha256checksum: rel.sha256)
          .listen(
            _onEvent,
            onError: (Object _) => _fail(zh ? '下载未完成，请检查网络后重试' : 'Download failed; check network and retry'),
            onDone: () { _sub = null; if (_progress != null && !_installing) _fail(zh ? '更新未完成，请重试或用浏览器下载' : 'Update did not finish; retry or download in browser'); },
          );
    } catch (_) {
      _fail(widget.zh ? '无法启动下载' : 'Could not start download');
    }
  }

  void _onEvent(OtaEvent e) {
    if (!mounted) return;
    final zh = widget.zh;
    switch (e.status) {
      case OtaStatus.DOWNLOADING: setState(() => _progress = (double.tryParse(e.value ?? '') ?? 0) / 100);
      case OtaStatus.INSTALLING || OtaStatus.INSTALLATION_DONE: setState(() { _progress = 1; _installing = true; });
      case OtaStatus.ALREADY_RUNNING_ERROR: _fail(zh ? '已在下载中，请稍候重试' : 'Already downloading; wait and retry');
      case OtaStatus.PERMISSION_NOT_GRANTED_ERROR:
        _fail(zh ? '请先在系统设置中允许 NoonPing「安装未知应用」，再点立即更新' : 'Allow NoonPing to install unknown apps in system settings, then tap Update');
      case OtaStatus.CHECKSUM_ERROR: _fail(zh ? '安装包校验失败，请重试' : 'APK checksum mismatch, please retry');
      case OtaStatus.CANCELED: _fail(zh ? '下载已取消' : 'Download cancelled');
      case OtaStatus.DOWNLOAD_ERROR || OtaStatus.INTERNAL_ERROR || OtaStatus.INSTALLATION_ERROR:
        _fail(zh ? '更新未完成，请重试或用浏览器下载' : 'Update did not finish; retry or download in browser');
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = DxColors.of(false), zh = widget.zh, rel = widget.rel, busy = _progress != null && !_installing, pct = ((_progress ?? 0) * 100).round();
    return Container(
      padding: EdgeInsets.fromLTRB(22, 12, 22, MediaQuery.paddingOf(context).bottom + 18),
      decoration: BoxDecoration(color: c.sheet, borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Center(child: Container(width: 36, height: 4, margin: const EdgeInsets.only(bottom: 16), decoration: BoxDecoration(color: c.rimStrong, borderRadius: BorderRadius.circular(DxRadius.pill)))),
        Row(children: [Icon(Icons.system_update_rounded, size: 20, color: c.ink), const SizedBox(width: 8), Text(zh ? '发现新版本 ${rel.name}' : 'New version ${rel.name}', style: DxType.title(c.ink))]),
        const SizedBox(height: 4),
        Text(
          widget.force
              ? (zh ? '本次更新为必须更新，当前版本 ${DxUpdater.versionName} 已停止支持。' : 'This update is required; ${DxUpdater.versionName} is no longer supported.')
              : (zh ? '当前版本 ${DxUpdater.versionName}' : 'Installed: ${DxUpdater.versionName}'),
          style: DxType.meta(c.inkMuted),
        ),
        if (rel.notes.isNotEmpty) ...[
          const SizedBox(height: 14),
          ConstrainedBox(constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.32), child: SingleChildScrollView(child: Text(rel.notes, style: DxType.body(c.inkSoft)))),
        ],
        const SizedBox(height: 16),
        if (_progress != null) ...[
          ClipRRect(borderRadius: BorderRadius.circular(99), child: LinearProgressIndicator(value: _progress, minHeight: 6, backgroundColor: c.glassLight, color: c.accent)),
          const SizedBox(height: 8),
          Text(
            _installing
                ? (zh ? '下载完成，请在系统弹窗点「安装」，完成后重新打开 NoonPing。' : 'Downloaded. Tap Install in the system prompt, then reopen NoonPing.')
                : (zh ? '正在下载 $pct%' : 'Downloading $pct%'),
            style: DxType.meta(c.inkSoft, semi: true),
          ),
          const SizedBox(height: 12),
        ],
        if (_err != null) ...[Text(_err!, style: DxType.meta(c.red, semi: true)), const SizedBox(height: 12)],
        DxPress(
          scale: 0.98, onTap: busy ? null : _start,
          child: Container(
            height: 48, alignment: Alignment.center,
            decoration: BoxDecoration(color: busy ? c.glassLight : c.focalBg, borderRadius: BorderRadius.circular(DxRadius.pill)),
            child: Text(
              _installing ? (zh ? '重新打开安装器' : 'Open Installer Again') : (busy ? (zh ? '正在下载…' : 'Downloading…') : (zh ? '立即热更新' : 'Update Now')),
              style: DxType.sub(busy ? c.inkMuted : c.focalInk, semi: true),
            ),
          ),
        ),
        const SizedBox(height: 6),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          if (_err != null) TextButton(onPressed: () => launchUrl(rel.url, mode: LaunchMode.externalApplication), child: Text(zh ? '用浏览器下载' : 'Download in browser', style: DxType.meta(c.inkSoft, semi: true))),
          if (!widget.force) TextButton(onPressed: () => Navigator.pop(context), child: Text(zh ? '稍后再说' : 'Later', style: DxType.meta(c.inkMuted, semi: true))),
        ]),
      ]),
    );
  }
}

class _DxResumeObserver with WidgetsBindingObserver {
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) { if (state == AppLifecycleState.resumed) unawaited(DxUpdater.checkOnResume()); }
}
