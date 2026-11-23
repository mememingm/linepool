import 'dart:async';

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ota_update/ota_update.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/theme.dart';
import 'widgets.dart';

/// What the server says the newest app is: `https://www.mime.monster/download/android/latest.json`.
/// Publishing an update = upload the APK next to it, then rewrite this file (see deploy/ownline-app-release.sh).
class AppRelease {
  AppRelease(this.code, this.name, this.url, this.notes, this.minCode, this.sha256);
  final int code;
  final String name;
  final String url;
  final String notes;

  /// Installs older than this must update before they can be used (an API change they would break on).
  final int minCode;
  final String? sha256;

  static AppRelease? fromJson(Object? j) {
    if (j is! Map) return null;
    final code = j['versionCode'], name = j['versionName'], url = j['url'];
    if (code is! int || name is! String || url is! String) return null;
    return AppRelease(code, name, url, (j['notes'] as String?) ?? '', (j['minVersionCode'] as int?) ?? 0, j['sha256'] as String?);
  }
}

class Updater {
  static final nav = GlobalKey<NavigatorState>();
  static String versionName = '';
  static int versionCode = 0;
  static bool _shown = false;

  /// The launch check's answer, reused for 10 minutes so 检查更新 replies at once instead of waiting on the network.
  static AppRelease? _last;
  static DateTime? _lastAt;

  static Future<void> init() async {
    try {
      final p = await PackageInfo.fromPlatform();
      versionName = p.version;
      versionCode = int.tryParse(p.buildNumber) ?? 0;
    } catch (_) {}
  }

  static Future<AppRelease?> fetch({bool fresh = false}) async {
    final at = _lastAt;
    if (!fresh && at != null && DateTime.now().difference(at) < const Duration(minutes: 10)) return _last;
    final r = await Dio(BaseOptions(connectTimeout: const Duration(seconds: 5), receiveTimeout: const Duration(seconds: 5)))
        .get<Object?>('${Api.base}/download/android/latest.json', queryParameters: {'t': DateTime.now().millisecondsSinceEpoch});
    _last = AppRelease.fromJson(r.data);
    _lastAt = DateTime.now();
    return _last;
  }

  /// On launch: quietly look for a newer version and offer it once per launch. Network trouble is ignored.
  static Future<void> checkOnLaunch() async {
    if (_shown) return;
    try {
      final rel = await fetch();
      final ctx = nav.currentContext;
      if (rel == null || rel.code <= versionCode || ctx == null || !ctx.mounted) return;
      _shown = true;
      await showUpdateSheet(ctx, rel);
    } catch (_) {}
  }

  /// From 我的 → 检查更新: always answers, including "already the newest".
  static Future<void> checkByHand(BuildContext context) async {
    AppRelease? rel;
    final at = _lastAt;
    final cached = at != null && DateTime.now().difference(at) < const Duration(minutes: 10);
    // Something on screen the moment the row is tapped; the answer replaces it.
    if (!cached) _toast(context, '正在检查更新…', long: true);
    try {
      rel = await fetch();
    } catch (_) {
      if (context.mounted) _toast(context, '连不上更新服务器，稍后再试');
      return;
    }
    if (!context.mounted) return;
    ScaffoldMessenger.maybeOf(context)?.hideCurrentSnackBar();
    if (rel == null || rel.code <= versionCode) {
      _toast(context, '已经是最新版本 $versionName');
      return;
    }
    await showUpdateSheet(context, rel);
  }

  static void _toast(BuildContext context, String t, {bool long = false}) {
    final m = ScaffoldMessenger.maybeOf(context);
    m?.hideCurrentSnackBar();
    m?.showSnackBar(SnackBar(content: Text(t), behavior: SnackBarBehavior.floating, duration: Duration(seconds: long ? 6 : 2)));
  }
}

Future<void> showUpdateSheet(BuildContext context, AppRelease rel) {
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
  StreamSubscription<OtaEvent>? _sub;
  double? _progress; // null = not started
  bool _installing = false;
  String? _err;

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  void _start() {
    setState(() {
      _progress = 0;
      _installing = false;
      _err = null;
    });
    try {
      _sub = OtaUpdate()
          .execute(widget.rel.url, destinationFilename: 'OwnLine-${widget.rel.name}.apk', sha256checksum: widget.rel.sha256)
          .listen(_onEvent, onError: (Object e) => _fail('下载没有完成，请检查网络后重试'));
    } catch (_) {
      _fail('无法开始下载');
    }
  }

  void _onEvent(OtaEvent e) {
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
        setState(() => _err = '已经在下载了，请稍等');
      case OtaStatus.PERMISSION_NOT_GRANTED_ERROR:
        _fail('需要允许 OwnLine 安装应用：在系统设置里打开「安装未知应用」后再点更新');
      case OtaStatus.CHECKSUM_ERROR:
        _fail('下载的文件不完整，请重试');
      case OtaStatus.CANCELED:
        _fail('下载已取消');
      case OtaStatus.DOWNLOAD_ERROR:
      case OtaStatus.INTERNAL_ERROR:
      case OtaStatus.INSTALLATION_ERROR:
        _fail('更新没有完成，请重试，或用浏览器下载');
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
      decoration: const BoxDecoration(color: C.sheet, borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('有新版本 ${r.name}', style: ts(20, w: FontWeight.w800)),
        const SizedBox(height: 4),
        Text(widget.force ? '这次更新是必须的，当前版本 ${Updater.versionName} 已不能继续使用。' : '当前版本 ${Updater.versionName}', style: ts(13, w: FontWeight.w500, c: C.muted)),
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
          Text(_installing ? '下载完成。在系统弹窗里点「安装」，装好后重新打开 OwnLine。' : '正在下载 ${((_progress ?? 0) * 100).round()}%', style: ts(13, w: FontWeight.w600, c: C.muted, h: 1.5)),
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
            child: Text(_installing ? '重新打开安装' : (busy ? '正在下载…' : '立即更新'), style: ts(15, w: FontWeight.w800, c: Colors.white)),
          ),
        ),
        const SizedBox(height: 6),
        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          if (_err != null)
            TextButton(
              onPressed: () => launchUrl(Uri.parse(r.url), mode: LaunchMode.externalApplication),
              child: Text('用浏览器下载', style: ts(14, w: FontWeight.w700, c: C.muted)),
            ),
          if (!widget.force)
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text('以后再说', style: ts(14, w: FontWeight.w700, c: C.muted)),
            ),
        ]),
      ]),
    );
  }
}
