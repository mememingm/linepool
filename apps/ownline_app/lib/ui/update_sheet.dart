import 'dart:async';

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ota_update/ota_update.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/theme.dart';
import 'widgets.dart';
import '../core/i18n.dart';
import '../core/track.dart';

/// What the server says the newest app is: `https://www.mime.monster/download/android/latest.json`.
/// Publishing an update = upload the APK next to it, then rewrite this file (see deploy/ownline-app-release.sh).
class AppRelease {
  AppRelease._(this.code, this.name, this.url, this.notes, this.minCode, this.sha256);
  final int code;
  final String name;
  final Uri url;
  final String notes;

  /// Installs older than this must update before they can be used (an API change they would break on).
  final int minCode;
  final String? sha256;

  static AppRelease? fromJson(Object? j) {
    if (j is! Map) return null;
    final code = j['versionCode'], name = j['versionName'], url = j['url'];
    if (code is! int || name is! String || url is! String) return null;
    final uri = Uri.tryParse(url);
    if (uri == null || uri.scheme != 'https' || uri.host != Uri.parse(Api.base).host) return null;
    final checksum = j['sha256'];
    final sha256 = checksum is String && RegExp(r'^[a-fA-F0-9]{64}$').hasMatch(checksum) ? checksum : null;
    return AppRelease._(code, name, uri, (j['notes'] as String?) ?? '', (j['minVersionCode'] as int?) ?? 0, sha256);
  }
}

class Updater {
  static final nav = GlobalKey<NavigatorState>();
  static String versionName = '';
  static int versionCode = 0;
  static bool _versionLoaded = false;

  /// Reserved by a manual check or an open update sheet.
  static bool _open = false;

  /// "Later" on a version: not offered again for a few hours, then again on the next return to the app.
  static int? _laterCode;
  static DateTime? _laterAt;

  /// Automatic checks reuse a recent release response for 10 minutes.
  static AppRelease? _last;
  static DateTime? _lastAt;
  static Future<AppRelease?>? _early;

  static Future<void> init() async {
    await _loadVersion();
    // Ask the server while the splash plays, so a new version is offered the moment the first screen appears.
    _early = fetch(fresh: true).catchError((Object _) => null);
    WidgetsBinding.instance.addObserver(_Resume());
  }

  static Future<void> _loadVersion() async {
    if (_versionLoaded) return;
    try {
      final p = await PackageInfo.fromPlatform();
      versionName = p.version;
      final code = int.tryParse(p.buildNumber);
      if (code == null || code <= 0) return;
      versionCode = code;
      _versionLoaded = true;
    } catch (_) {
      // A later check can retry a failed platform read.
    }
  }

  static Future<AppRelease?> fetch({bool fresh = false}) async {
    final startedAt = DateTime.now();
    final cachedAt = _lastAt;
    if (!fresh && cachedAt != null && startedAt.difference(cachedAt) < const Duration(minutes: 10)) return _last;
    final r = await Dio(BaseOptions(connectTimeout: const Duration(seconds: 5), receiveTimeout: const Duration(seconds: 5)))
        .get<Object?>('${Api.base}/download/android/latest.json', queryParameters: {'t': startedAt.millisecondsSinceEpoch});
    final release = AppRelease.fromJson(r.data);
    final lastAt = _lastAt;
    // The splash request may finish after a newer manual check.
    if (lastAt == null || !startedAt.isBefore(lastAt)) {
      _last = release;
      _lastAt = startedAt;
    }
    return release;
  }

  /// Right after the splash: offer a newer version without the user having to look for it. Network trouble is ignored.
  static Future<void> checkOnLaunch() async {
    if (_open) return;
    try {
      await (_early ?? fetch());
      await _offer();
    } catch (_) {}
  }

  /// Back from the background (Android keeps the app alive for days): look again, so a release published meanwhile
  /// is offered without a restart.
  static Future<void> checkOnResume() async {
    if (_open) return;
    try {
      await fetch();
      await _offer();
    } catch (_) {}
  }

  static Future<void> _offer() async {
    if (_open || _last == null) return;
    await _loadVersion();
    final rel = _last;
    final ctx = nav.currentContext;
    if (_open || !_versionLoaded || rel == null || rel.code <= versionCode || ctx == null || !ctx.mounted) return;
    final force = versionCode < rel.minCode;
    final later = _laterAt;
    if (!force && _laterCode == rel.code && later != null && DateTime.now().difference(later) < const Duration(hours: 4)) return;
    _open = true;
    try {
      await _showUpdateSheet(ctx, rel);
    } finally {
      // Closed without installing: hold off on this version for a while.
      _laterCode = rel.code;
      _laterAt = DateTime.now();
      _open = false;
    }
  }

  /// From 我的 → 检查更新: asks the server for the current release.
  static Future<void> checkByHand(BuildContext context) async {
    if (_open || !context.mounted) return;
    _open = true;
    try {
      _toast(context, L('正在检查更新…', 'Checking for updates…'), long: true);
      await _loadVersion();
      if (!context.mounted) return;
      if (!_versionLoaded) {
        _toast(context, L('无法读取当前版本', 'Couldn\'t read the installed version'));
        return;
      }

      AppRelease? rel;
      try {
        rel = await fetch(fresh: true);
      } catch (_) {
        if (context.mounted) _toast(context, L('连不上更新服务器，稍后再试', 'Can\'t reach the update server, try later'));
        return;
      }
      if (!context.mounted) return;
      if (rel == null) {
        _toast(context, L('无法读取更新信息，稍后再试', 'Couldn\'t read update information, try later'));
        return;
      }
      if (rel.code <= versionCode) {
        _toast(context, L('已经是最新版本 $versionName', 'You\'re on the latest version $versionName'));
        return;
      }
      ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
      await _showUpdateSheet(context, rel);
    } finally {
      _open = false;
    }
  }

  static void _toast(BuildContext context, String t, {bool long = false}) {
    final m = ScaffoldMessenger.maybeOf(context);
    m?.hideCurrentSnackBar();
    m?.showSnackBar(SnackBar(content: Text(t), behavior: SnackBarBehavior.floating, duration: Duration(seconds: long ? 6 : 2)));
  }
}

Future<void> _showUpdateSheet(BuildContext context, AppRelease rel) {
  final force = Updater.versionCode < rel.minCode;
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    isDismissible: !force,
    enableDrag: !force,
    backgroundColor: Colors.transparent,
    barrierColor: const Color(0x4D0A0A0C),
    builder: (_) => PopScope(canPop: !force, child: _UpdateSheet(rel: rel, force: force)),
  );
}

class _UpdateSheet extends StatefulWidget {
  const _UpdateSheet({required this.rel, required this.force});
  final AppRelease rel;
  final bool force;
  @override
  State<_UpdateSheet> createState() => _UpdateSheetState();
}

class _UpdateSheetState extends State<_UpdateSheet> {
  @override
  void initState() {
    super.initState();
    Track.screen('update');
    Track.event('update_prompt', {'to': widget.rel.name, 'force': widget.force});
  }

  StreamSubscription<OtaEvent>? _sub;
  double? _progress; // null = not started
  bool _installing = false;
  String? _err;

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  Future<void> _start() async {
    if (_progress != null && !_installing) return;
    final previous = _sub;
    _sub = null;
    setState(() {
      _progress = 0;
      _installing = false;
      _err = null;
    });
    try {
      if (previous != null) await previous.cancel();
      if (!mounted) return;
      final rel = widget.rel;
      Track.event('update_start', {'to': rel.name});
      final safeName = rel.name.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      _sub = OtaUpdate()
          .execute(rel.url.toString(), destinationFilename: 'OwnLine-$safeName.apk', sha256checksum: rel.sha256)
          .listen(
            _onEvent,
            onError: (Object _) => _fail(L('下载没有完成，请检查网络后重试', 'The download didn\'t finish, check your connection and retry')),
            onDone: () {
              _sub = null;
              if (_progress != null && !_installing) {
                _fail(L('更新没有完成，请重试，或用浏览器下载', 'The update didn\'t finish; retry, or download it in the browser'));
              }
            },
          );
    } catch (_) {
      _fail(L('无法开始下载', 'Couldn\'t start the download'));
    }
  }

  void _onEvent(OtaEvent e) {
    if (e.status.name.endsWith('ERROR') || e.status == OtaStatus.CANCELED) Track.event('update_fail', {'reason': e.status.name});
    if (!mounted) return;
    switch (e.status) {
      case OtaStatus.DOWNLOADING:
        setState(() => _progress = (double.tryParse(e.value ?? '') ?? 0) / 100);
      case OtaStatus.INSTALLING:
      case OtaStatus.INSTALLATION_DONE:
        setState(() {
          _progress = 1;
          _installing = true;
        });
      case OtaStatus.ALREADY_RUNNING_ERROR:
        _fail(L('已经在下载了，请稍等片刻再试，或用浏览器下载', 'Already downloading; wait a moment and retry, or download in the browser'));
      case OtaStatus.PERMISSION_NOT_GRANTED_ERROR:
        _fail(L('需要允许 OwnLine 安装应用：在系统设置里打开「安装未知应用」后再点更新', 'OwnLine needs permission to install apps: turn on "Install unknown apps" in system settings, then tap Update'));
      case OtaStatus.CHECKSUM_ERROR:
        _fail(L('下载的文件不完整，请重试', 'The download is incomplete, please retry'));
      case OtaStatus.CANCELED:
        _fail(L('下载已取消', 'Download cancelled'));
      case OtaStatus.DOWNLOAD_ERROR:
      case OtaStatus.INTERNAL_ERROR:
      case OtaStatus.INSTALLATION_ERROR:
        _fail(L('更新没有完成，请重试，或用浏览器下载', 'The update didn\'t finish; retry, or download it in the browser'));
    }
  }

  void _fail(String m) {
    if (!mounted) return;
    setState(() {
      _progress = null;
      _installing = false;
      _err = m;
    });
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.rel;
    final busy = _progress != null && !_installing;
    return Container(
      padding: EdgeInsets.fromLTRB(22, 22, 22, 18 + MediaQuery.paddingOf(context).bottom),
      decoration: BoxDecoration(color: C.sheet, borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(L('有新版本 ${r.name}', 'New version ${r.name}'), style: ts(20, w: FontWeight.w800)),
        const SizedBox(height: 4),
        Text(widget.force ? L('这次更新是必须的，当前版本 ${Updater.versionName} 已不能继续使用。', 'This update is required; version ${Updater.versionName} can no longer be used.') : L('当前版本 ${Updater.versionName}', 'You have ${Updater.versionName}'), style: ts(13, w: FontWeight.w500, c: C.muted)),
        if (r.notes.isNotEmpty) ...[
          const SizedBox(height: 14),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .35),
            child: SingleChildScrollView(child: Text(r.notes, style: ts(14, w: FontWeight.w500, h: 1.6))),
          ),
        ],
        const SizedBox(height: 18),
        if (_progress != null) ...[
          ClipRRect(
            borderRadius: BorderRadius.circular(99),
            child: LinearProgressIndicator(value: _progress, minHeight: 6, backgroundColor: C.surface, color: C.ink),
          ),
          const SizedBox(height: 8),
          Text(_installing ? L('下载完成。在系统弹窗里点「安装」，装好后重新打开 OwnLine。', 'Downloaded. Tap "Install" in the system prompt, then open OwnLine again.') : L('正在下载 ${((_progress ?? 0) * 100).round()}%', 'Downloading ${((_progress ?? 0) * 100).round()}%'), style: ts(13, w: FontWeight.w600, c: C.muted, h: 1.5)),
          const SizedBox(height: 14),
        ],
        if (_err != null) ...[
          Text(_err!, style: ts(13, w: FontWeight.w600, c: C.red, h: 1.5)),
          const SizedBox(height: 14),
        ],
        Press(
          scale: .98,
          onTap: busy ? null : _start,
          child: Container(
            height: 52,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: busy ? C.muted : C.ink, borderRadius: BorderRadius.circular(99)),
            child: Text(_installing ? L('重新打开安装', 'Open the installer again') : (busy ? L('正在下载…', 'Downloading…') : L('立即更新', 'Update now')), style: ts(15, w: FontWeight.w800, c: C.onInk)),
          ),
        ),
        const SizedBox(height: 6),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          if (_err != null)
            TextButton(
              onPressed: () => launchUrl(r.url, mode: LaunchMode.externalApplication),
              child: Text(L('用浏览器下载', 'Download in browser'), style: ts(14, w: FontWeight.w700, c: C.muted)),
            ),
          if (!widget.force)
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(L('以后再说', 'Later'), style: ts(14, w: FontWeight.w700, c: C.muted)),
            ),
        ]),
      ]),
    );
  }
}

class _Resume with WidgetsBindingObserver {
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) Updater.checkOnResume();
  }
}
