import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// Parsed external SIP account ready to save into native [PhoneAccountStore].
class DxExternalSipDraft {
  const DxExternalSipDraft({
    required this.username,
    required this.authUsername,
    required this.phoneNumber,
    required this.domain,
    required this.realm,
    required this.registrarUri,
    required this.transport,
    required this.srtp,
    required this.password,
    required this.ha1,
    required this.registrationExpiresSec,
    required this.label,
    this.group = '外部 SIP',
    this.multiplex = false,
  });

  final String username;
  final String authUsername;
  final String phoneNumber;
  final String domain;
  final String realm;
  final String registrarUri;
  final String transport;
  final String srtp;
  final String password;
  final String ha1;
  final int registrationExpiresSec;
  final String label;
  final String group;
  final bool multiplex;

  bool get hasCredential => password.isNotEmpty || ha1.isNotEmpty;

  String get displayNumber => phoneNumber.isNotEmpty ? phoneNumber : username;

  /// Stable deterministic key prefixed with `ext:` so re-scanning updates in place
  /// and native `retainLeases` never prunes user-imported external accounts.
  String get accountKey {
    final hostTag = registrarUri
        .toLowerCase()
        .replaceAll(RegExp(r'^sips?:'), '')
        .replaceAll(RegExp(r';.*$'), '')
        .replaceAll(RegExp(r'[^a-z0-9._:-]'), '');
    final userTag = username.toLowerCase().replaceAll(RegExp(r'[^a-z0-9+._-]'), '');
    final domTag = domain.toLowerCase().replaceAll(RegExp(r'[^a-z0-9._-]'), '');
    final base = multiplex && phoneNumber.isNotEmpty
        ? 'ext:$userTag@$domTag#$phoneNumber@$hostTag'
        : 'ext:$userTag@$domTag@$hostTag';
    return base.length <= 128 ? base : base.substring(0, 128);
  }

  Map<String, Object?> toNativeMap() => {
        'account_key': accountKey,
        'username': username,
        'auth_username': authUsername.isNotEmpty ? authUsername : username,
        'phone_number': phoneNumber,
        'domain': domain,
        'realm': realm.isNotEmpty ? realm : domain,
        'registrar_uri': registrarUri,
        'transport': transport,
        'srtp': srtp,
        'ha1': ha1,
        'password': password,
        'registration_expires_sec': registrationExpiresSec > 0 ? registrationExpiresSec : 300,
        'label': label.isNotEmpty ? label : displayNumber,
        'group': group.isNotEmpty ? group : '外部 SIP',
        'enabled': true,
        'allow_self_signed_tls': false,
        'multiplex': multiplex,
      };
}

/// Raised when a LAN/private-IP HTTPS provisioning URL uses a self-signed certificate.
/// The UI asks the user to confirm explicitly before retrying for that exact host:port.
class DxProvisioningTlsPromptException implements Exception {
  const DxProvisioningTlsPromptException(this.uri);
  final Uri uri;
}

class DxSipParseException implements Exception {
  const DxSipParseException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Parses external SIP provisioning QR payloads:
/// 1. HTTP(S) provisioning URLs returning Linphone XML (`<config>...</config>`) or JSON
/// 2. Direct NoonPing / SimHub JSON objects or arrays
/// 3. Direct Linphone XML text
class DxSipQrParser {
  static const int _maxPayloadBytes = 512 * 1024;

  static bool isLanHost(String rawHost) {
    final host = rawHost.trim().toLowerCase();
    if (host == 'localhost' || host == '127.0.0.1' || host == '::1' || host.endsWith('.local') || host.endsWith('.lan')) {
      return true;
    }
    final m = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$').firstMatch(host);
    if (m == null) return false;
    final a = int.tryParse(m.group(1)!) ?? -1;
    final b = int.tryParse(m.group(2)!) ?? -1;
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  static Future<List<DxExternalSipDraft>> resolve(
    String rawInput, {
    bool allowLanSelfSigned = false,
    bool zh = true,
  }) async {
    final text = rawInput.trim();
    if (text.isEmpty) {
      throw DxSipParseException(zh ? '二维码或配网内容为空' : 'Provisioning payload is empty');
    }

    if (text.startsWith('http://') || text.startsWith('https://')) {
      final uri = Uri.tryParse(text);
      if (uri == null || uri.host.isEmpty || (uri.scheme != 'http' && uri.scheme != 'https')) {
        throw DxSipParseException(zh ? '配网链接格式无效' : 'Invalid provisioning URL');
      }
      final body = await _fetchUrl(uri, allowLanSelfSigned: allowLanSelfSigned, zh: zh);
      return parsePayload(body, zh: zh);
    }

    return parsePayload(text, zh: zh);
  }

  static Future<String> _fetchUrl(Uri uri, {required bool allowLanSelfSigned, required bool zh}) async {
    final client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 10)
      ..idleTimeout = const Duration(seconds: 10)
      ..userAgent = 'NoonPing-SIP/1.0';
    if (allowLanSelfSigned && uri.scheme == 'https' && isLanHost(uri.host)) {
      client.badCertificateCallback = (cert, host, port) =>
          host.toLowerCase() == uri.host.toLowerCase() && port == uri.port;
    }
    try {
      final req = await client.getUrl(uri).timeout(const Duration(seconds: 12));
      req.followRedirects = true;
      req.maxRedirects = 3;
      req.headers.set(HttpHeaders.acceptHeader, 'application/xml, text/xml, application/json, text/plain, */*');
      final res = await req.close().timeout(const Duration(seconds: 12));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        await res.drain<void>();
        throw DxSipParseException(
          zh
              ? '配网链接请求失败（HTTP ${res.statusCode}），链接可能已过期或被吊销'
              : 'Provisioning link failed (HTTP ${res.statusCode}); it may have expired',
        );
      }
      final chunks = <int>[];
      await for (final chunk in res) {
        if (chunks.length + chunk.length > _maxPayloadBytes) {
          throw DxSipParseException(zh ? '配网返回内容过大' : 'Provisioning response too large');
        }
        chunks.addAll(chunk);
      }
      return utf8.decode(chunks, allowMalformed: true).trim();
    } on HandshakeException {
      if (uri.scheme == 'https' && isLanHost(uri.host) && !allowLanSelfSigned) {
        throw DxProvisioningTlsPromptException(uri);
      }
      throw DxSipParseException(
        zh ? 'HTTPS 证书校验失败，无法信任该配网服务器' : 'TLS certificate verification failed for this provisioning server',
      );
    } on TlsException {
      if (uri.scheme == 'https' && isLanHost(uri.host) && !allowLanSelfSigned) {
        throw DxProvisioningTlsPromptException(uri);
      }
      throw DxSipParseException(
        zh ? 'HTTPS 安全连接失败，请检查网络或证书' : 'TLS handshake failed for this provisioning server',
      );
    } on TimeoutException {
      throw DxSipParseException(
        zh ? '连接配网服务器超时，请确认手机与网关网络互通' : 'Timed out connecting to provisioning server',
      );
    } on SocketException catch (e) {
      throw DxSipParseException(
        zh ? '无法连接配网服务器（${e.message}），请确认局域网/Wi-Fi 连接' : 'Cannot reach provisioning server (${e.message})',
      );
    } finally {
      client.close(force: true);
    }
  }

  static List<DxExternalSipDraft> parsePayload(String raw, {bool zh = true}) {
    final text = raw.trim();
    if (text.isEmpty) {
      throw DxSipParseException(zh ? '配网响应为空' : 'Provisioning content is empty');
    }
    if (text.startsWith('{') || text.startsWith('[')) {
      return _parseJson(text, zh: zh);
    }
    if (text.contains('<section') || text.contains('<config') || text.contains('proxy_')) {
      return _parseLinphoneXml(text, zh: zh);
    }
    throw DxSipParseException(
      zh
          ? '无法识别的二维码内容，请扫描 Linphone 配网码或 NoonPing SIP JSON 码'
          : 'Unrecognized QR payload; scan a Linphone provisioning QR or NoonPing SIP JSON QR',
    );
  }

  static List<DxExternalSipDraft> _parseJson(String text, {required bool zh}) {
    final dynamic decoded;
    try {
      decoded = jsonDecode(text);
    } catch (_) {
      throw DxSipParseException(zh ? 'JSON 格式错误，无法解析 SIP 凭据' : 'Malformed JSON SIP payload');
    }
    final items = <Map<String, dynamic>>[];
    void collect(dynamic node) {
      if (node is List) {
        for (final el in node) {
          if (el is Map) items.add(Map<String, dynamic>.from(el));
        }
      } else if (node is Map) {
        final map = Map<String, dynamic>.from(node);
        if (map['accounts'] is List) {
          collect(map['accounts']);
        } else if (map['items'] is List) {
          collect(map['items']);
        } else if (map['data'] is Map || map['data'] is List) {
          collect(map['data']);
        } else {
          items.add(map);
        }
      }
    }
    collect(decoded);

    final out = <DxExternalSipDraft>[];
    for (final m in items) {
      final draft = _draftFromJsonMap(m);
      if (draft != null) out.add(draft);
    }
    if (out.isEmpty) {
      throw DxSipParseException(
        zh ? 'JSON 中缺少必需的 SIP 用户名、域名、Proxy 或密码/HA1' : 'JSON is missing required SIP username, domain, proxy, or credentials',
      );
    }
    return out;
  }

  static DxExternalSipDraft? _draftFromJsonMap(Map<String, dynamic> m) {
    String pick(List<String> keys) {
      for (final k in keys) {
        final v = m[k];
        if (v is String && v.trim().isNotEmpty) return v.trim();
      }
      return '';
    }

    final username = pick(['sip_username', 'sipUsername', 'username', 'user']);
    final authUser = pick(['authorization_username', 'authorizationUsername', 'auth_username', 'authUsername', 'userid']);
    final number = pick(['number', 'phone_number', 'phoneNumber', 'did']);
    var domain = pick(['domain', 'host', 'server']);
    final realm = pick(['realm']);
    var proxy = pick(['sip_proxy', 'sipProxy', 'registrar_uri', 'registrarUri', 'proxy', 'registrar']);
    final password = pick(['password', 'sip_password', 'sipPassword', 'passwd']);
    final ha1 = pick(['ha1']).toLowerCase();
    final rawTransport = pick(['transport']).toLowerCase();
    final rawSrtp = pick(['media_encryption', 'mediaEncryption', 'srtp']).toLowerCase();
    final label = pick(['label', 'display_name', 'displayName', 'name']);
    final group = pick(['group']);
    final mode = pick(['mode']).toLowerCase();
    final expiresRaw = m['registration_expires_seconds'] ?? m['registration_expires_sec'] ?? m['expires'];
    final expires = expiresRaw is num ? expiresRaw.toInt() : int.tryParse('$expiresRaw') ?? 300;

    if (username.isEmpty) return null;
    if (domain.isEmpty && proxy.isNotEmpty) domain = _extractHost(proxy);
    if (proxy.isEmpty && domain.isNotEmpty) proxy = 'sip:$domain';
    if (domain.isEmpty || proxy.isEmpty) return null;
    if (password.isEmpty && ha1.isEmpty) return null;

    final transport = _resolveTransport(rawTransport, proxy);
    final normalizedProxy = _normalizeProxyUri(proxy, transport);
    final srtp = _resolveSrtp(rawSrtp, transport);

    return DxExternalSipDraft(
      username: username,
      authUsername: authUser.isNotEmpty ? authUser : username,
      phoneNumber: number.isNotEmpty ? number : username,
      domain: domain,
      realm: realm.isNotEmpty ? realm : domain,
      registrarUri: normalizedProxy,
      transport: transport,
      srtp: srtp,
      password: password,
      ha1: ha1,
      registrationExpiresSec: expires > 0 ? expires : 300,
      label: label.isNotEmpty ? label : (number.isNotEmpty ? number : username),
      group: group.isNotEmpty ? group : '外部 SIP',
      multiplex: mode == 'device' || m['multiplex'] == true,
    );
  }

  static List<DxExternalSipDraft> _parseLinphoneXml(String xml, {required bool zh}) {
    final sections = <String, Map<String, String>>{};
    final sectionRe = RegExp(
      r'''<section\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)</section>''',
      caseSensitive: false,
    );
    final entryRe = RegExp(
      r'''<entry\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)</entry>''',
      caseSensitive: false,
    );

    for (final sm in sectionRe.allMatches(xml)) {
      final secName = sm.group(1)!.trim();
      final body = sm.group(2)!;
      final map = sections.putIfAbsent(secName, () => <String, String>{});
      for (final em in entryRe.allMatches(body)) {
        final k = em.group(1)!.trim();
        final v = _unescapeXml(em.group(2)!.trim());
        map[k] = v;
      }
    }

    final sipSec = sections['sip'] ?? const <String, String>{};
    final globalMediaEnc = (sipSec['media_encryption'] ?? '').toLowerCase();

    final authSections = <int, Map<String, String>>{};
    final proxySections = <int, Map<String, String>>{};
    for (final e in sections.entries) {
      final am = RegExp(r'^auth_info_(\d+)$', caseSensitive: false).firstMatch(e.key);
      if (am != null) {
        authSections[int.parse(am.group(1)!)] = e.value;
        continue;
      }
      final pm = RegExp(r'^proxy_(\d+)$', caseSensitive: false).firstMatch(e.key);
      if (pm != null) {
        proxySections[int.parse(pm.group(1)!)] = e.value;
      }
    }

    final out = <DxExternalSipDraft>[];
    final sortedProxyIds = proxySections.keys.toList()..sort();

    for (final idx in sortedProxyIds) {
      final proxyMap = proxySections[idx]!;
      final identityRaw = proxyMap['reg_identity'] ?? '';
      final (idUser, idDomain, idDisplay) = _parseSipIdentity(identityRaw);

      Map<String, String>? auth = authSections[idx];
      if (auth == null || ((auth['passwd'] ?? '').isEmpty && (auth['ha1'] ?? '').isEmpty)) {
        auth = authSections.values.firstWhere(
          (a) =>
              (idUser.isNotEmpty && (a['username'] == idUser || a['userid'] == idUser)) ||
              (idDomain.isNotEmpty && a['domain'] == idDomain),
          orElse: () => authSections.values.isNotEmpty ? authSections.values.first : const <String, String>{},
        );
      }

      final username = idUser.isNotEmpty ? idUser : (auth['username'] ?? '');
      final authUser = (auth['userid'] ?? '').isNotEmpty ? auth['userid']! : (auth['username'] ?? username);
      final domain = idDomain.isNotEmpty ? idDomain : (auth['domain'] ?? _extractHost(proxyMap['reg_proxy'] ?? ''));
      final realm = (auth['realm'] ?? '').isNotEmpty
          ? auth['realm']!
          : ((proxyMap['realm'] ?? '').isNotEmpty ? proxyMap['realm']! : domain);
      final rawProxy = _stripAngles(proxyMap['reg_proxy'] ?? '');
      final password = auth['passwd'] ?? auth['password'] ?? '';
      final ha1 = (auth['ha1'] ?? '').toLowerCase();
      final expires = int.tryParse(proxyMap['reg_expires'] ?? '') ?? 300;

      if (username.isEmpty || domain.isEmpty || rawProxy.isEmpty) continue;
      if (password.isEmpty && ha1.isEmpty) continue;

      final transport = _resolveTransport('', rawProxy);
      final normalizedProxy = _normalizeProxyUri(rawProxy, transport);
      final srtp = _resolveSrtp(globalMediaEnc, transport);

      out.add(DxExternalSipDraft(
        username: username,
        authUsername: authUser.isNotEmpty ? authUser : username,
        phoneNumber: username,
        domain: domain,
        realm: realm.isNotEmpty ? realm : domain,
        registrarUri: normalizedProxy,
        transport: transport,
        srtp: srtp,
        password: password,
        ha1: ha1,
        registrationExpiresSec: expires > 0 ? expires : 300,
        label: idDisplay.isNotEmpty ? idDisplay : username,
        group: 'Linphone / 外部 SIP',
      ));
    }

    if (out.isEmpty) {
      throw DxSipParseException(
        zh
            ? '未能从配网 XML 中解析出有效 SIP 账号（缺少 proxy / auth_info 或密码）'
            : 'No valid SIP accounts found in provisioning XML',
      );
    }
    return out;
  }

  static String _unescapeXml(String s) => s
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&')
      .replaceAllMapped(RegExp(r'&#(\d+);'), (m) => String.fromCharCode(int.tryParse(m.group(1)!) ?? 32));

  static String _stripAngles(String raw) {
    final s = raw.trim();
    final m = RegExp(r'<([^>]+)>').firstMatch(s);
    return (m != null ? m.group(1)! : s).trim();
  }

  static (String user, String domain, String display) _parseSipIdentity(String raw) {
    final s = raw.trim();
    if (s.isEmpty) return ('', '', '');
    var display = '';
    final dm = RegExp(r'^"?([^"<]+?)"?\s*<([^>]+)>$').firstMatch(s);
    final uriPart = dm != null ? dm.group(2)!.trim() : _stripAngles(s);
    if (dm != null) display = dm.group(1)!.trim();
    final clean = uriPart.replaceFirst(RegExp(r'^sips?:', caseSensitive: false), '').split(';').first;
    final at = clean.indexOf('@');
    if (at <= 0) return (clean, '', display);
    final user = clean.substring(0, at).trim();
    final host = clean.substring(at + 1).split(':').first.trim();
    return (user, host, display);
  }

  static String _extractHost(String rawProxy) {
    final clean = _stripAngles(rawProxy)
        .replaceFirst(RegExp(r'^sips?:', caseSensitive: false), '')
        .split(';')
        .first
        .trim();
    final afterAt = clean.contains('@') ? clean.split('@').last : clean;
    if (afterAt.startsWith('[')) {
      final end = afterAt.indexOf(']');
      return end > 0 ? afterAt.substring(1, end) : afterAt;
    }
    return afterAt.split(':').first.trim();
  }

  static String _resolveTransport(String explicit, String rawProxy) {
    final e = explicit.trim().toLowerCase();
    if (e == 'tls' || e == 'tcp' || e == 'udp') return e;
    final p = rawProxy.toLowerCase();
    final tm = RegExp(r'[;?]transport=(tls|tcp|udp)(?:[;?]|$)').firstMatch(p);
    if (tm != null) return tm.group(1)!;
    if (p.startsWith('sips:')) return 'tls';
    return 'udp';
  }

  static String _normalizeProxyUri(String rawProxy, String transport) {
    var s = _stripAngles(rawProxy);
    if (!RegExp(r'^sips?:', caseSensitive: false).hasMatch(s)) {
      s = 'sip:$s';
    }
    final base = s.split(';').first.trim();
    return '$base;transport=$transport';
  }

  static String _resolveSrtp(String raw, String transport) {
    final v = raw.trim().toLowerCase();
    if (v == 'none' || v == 'disabled' || v == 'off' || v == 'false') return 'disabled';
    if (v == 'optional') return 'optional';
    if (v == 'mandatory' || v == 'srtp' || v == 'true') return 'mandatory';
    return transport == 'tls' ? 'optional' : 'disabled';
  }
}
