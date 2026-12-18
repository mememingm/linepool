import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:dio/io.dart';
import 'package:dio_cookie_manager/dio_cookie_manager.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Cryptographically secure v4 UUID for Idempotency-Key headers.
String dxUuid4() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

final _dxReNonDigit = RegExp(r'\D'), _dxReUsE164 = RegExp(r'^\+1[2-9]\d{2}[2-9]\d{6}$'),
    _dxRePhoneChars = RegExp(r'^[\d\s+()-]+$'), _dxReTrailingSlash = RegExp(r'/+$'),
    _dxReDeviceId = RegExp(r'^[A-Za-z0-9_-]{8,128}$'), _dxReCjk = RegExp(r'[\u4e00-\u9fff]'),
    _dxReRawCode = RegExp(r'^[A-Z0-9_]+$');

/// Validates and normalizes US phone input into E.164 (`+1[2-9]XX[2-9]XXXXXX`).
String? dxNormalizeUsPhone(String raw) {
  final d = raw.replaceAll(_dxReNonDigit, '');
  final ten = d.length == 11 && d.startsWith('1') ? d.substring(1) : (d.length == 10 ? d : null);
  return ten != null && _dxReUsE164.hasMatch('+1$ten') ? '+1$ten' : null;
}

/// Formats `+14155550132` into `+1 (415) 555-0132`; leaves short codes & non-US intact.
String dxFormatUsPhone(String raw) {
  final d = raw.replaceAll(_dxReNonDigit, '');
  if (d.length == 11 && d.startsWith('1')) return '+1 (${d.substring(1, 4)}) ${d.substring(4, 7)}-${d.substring(7)}';
  if (d.length == 10 && _dxRePhoneChars.hasMatch(raw)) return '+1 (${d.substring(0, 3)}) ${d.substring(3, 6)}-${d.substring(6)}';
  return raw;
}

class DxApiError implements Exception {
  DxApiError(this.status, this.code, this.message, {this.details});
  final int status;
  final String code, message;
  final Object? details;
  @override
  String toString() => '$code ($status): $message';
}

class DxSessionChanged implements Exception {
  const DxSessionChanged();
}

// ============================================================================
// Typed API DTOs (aligned with @linepool/contracts/ownline & duplex.ts)
// ============================================================================

String _s(Object? v, [String d = '']) => v as String? ?? d;
int _i(Object? v, [int d = 0]) => (v as num?)?.toInt() ?? d;
int? _iOr(Object? v) => (v as num?)?.toInt();
DateTime _dt(Object? v) => DateTime.parse(v as String);
DateTime? _dtOr(Object? v) => v == null ? null : DateTime.tryParse(v as String);
Map<String, dynamic> _m(Object? v) => v is Map<String, dynamic> ? v : const {};
List<T> _ls<T>(Object? v, T Function(Map<String, dynamic>) f) =>
    [for (final x in (v as List? ?? const [])) if (x is Map<String, dynamic>) f(x)];
String _enc(String s) => Uri.encodeComponent(s);
String _pubNo(Object? p) => p == null ? '' : (p is num ? 'U${p.toInt()}' : p.toString());
List<int> _presets(Object? v) {
  final out = [for (final x in (v as List? ?? const [])) if (x is num && x.toInt() > 0) x.toInt()];
  return out.isNotEmpty ? out : const [1000, 2000, 5000, 10000];
}

class DxUserDto {
  DxUserDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']), publicNo = _pubNo(j['publicNo']), email = _s(j['email']), displayName = _s(j['displayName']),
        balanceCents = _i(j['pointsBalance'] ?? j['points']), bonusCents = _i(j['bonusBalance'] ?? j['bonus']),
        role = _s(j['role'], 'BUYER'), authKind = _s(j['authKind'], 'LOCAL'),
        workspaceMode = _s(j['workspaceMode'], 'RETAIL'),
        teamName = j['teamName'] as String?,
        teamAgentId = j['teamAgentId'] as String?,
        officialTeamId = j['officialTeamId'] as String?,
        officialTeamName = j['officialTeamName'] as String?,
        raw = j;
  final String id, publicNo, email, displayName, role, authKind, workspaceMode;
  final String? teamName, teamAgentId, officialTeamId, officialTeamName;
  final int balanceCents, bonusCents;
  final Map<String, dynamic> raw;
  bool get isTeamMember => workspaceMode == 'TEAM_MEMBER';
  double get cashUsd => balanceCents / 100.0;
  double get bonusUsd => bonusCents / 100.0;
}

class DxLeaseDto {
  DxLeaseDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, number = j['number'] as String, area = _s(j['area']), status = _s(j['status'], 'ACTIVE'),
        startedAt = _dt(j['startedAt']), expiresAt = _dt(j['expiresAt']), holdUntil = _dt(j['holdUntil']),
        renewable = j['renewable'] == true, unread = _i(j['unread']), messageCount = _i(j['messageCount']),
        leaseSource = _s(j['leaseSource'], 'PURCHASE'),
        capability = _s(j['capability'], 'RECEIVE'),
        mmsEnabled = j['mmsEnabled'] as bool?,
        mmsAudioEnabled = j['mmsAudioEnabled'] as bool?,
        voiceEnabled = j['voiceEnabled'] as bool?,
        quotaRemaining = _iOr(_m(j['quota'])['remaining']), quotaTotal = _iOr(_m(j['quota'])['total']), raw = j;
  final String id, number, area, status, leaseSource, capability;
  final DateTime startedAt, expiresAt, holdUntil;
  final bool renewable;
  final bool? mmsEnabled, mmsAudioEnabled, voiceEnabled;
  final int unread, messageCount;
  final int? quotaRemaining, quotaTotal;
  final Map<String, dynamic> raw;
}

class DxInboundMsgDto {
  DxInboundMsgDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, sender = _s(j['sender']), body = _s(j['body']), code = j['code'] as String?,
        receivedAt = _dt(j['receivedAt']), readAt = _dtOr(j['readAt']), contentExpiresAt = _dtOr(j['contentExpiresAt']);
  final String id, sender, body;
  final String? code;
  final DateTime receivedAt;
  final DateTime? readAt, contentExpiresAt;
}

class DxThreadSummaryDto {
  DxThreadSummaryDto.fromJson(Map<String, dynamic> j)
      : peer = j['peer'] as String, lastAt = _dt(j['lastAt']), lastDirection = _s(j['lastDirection'], 'IN'),
        lastText = _s(j['lastText']), unread = _i(j['unread']), canReply = j['canReply'] == true,
        lastStatus = j['lastStatus'] as String?, lastErrorCode = j['lastErrorCode'] as String?, stopped = j['stopped'] == true;
  final String peer, lastDirection, lastText;
  final DateTime lastAt;
  final int unread;
  final bool canReply, stopped;
  final String? lastStatus, lastErrorCode;
}

class DxThreadsResponseDto {
  DxThreadsResponseDto.fromJson(Map<String, dynamic> j)
      : canSend = j['canSend'] == true, threads = _ls(j['threads'], DxThreadSummaryDto.fromJson);
  final bool canSend;
  final List<DxThreadSummaryDto> threads;
}

class DxHandoverGrantDto {
  DxHandoverGrantDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']),
        scopeFrom = _dt(j['scopeFrom']),
        scopeTo = _dt(j['scopeTo']),
        allowedPeers = j['allowedPeers'] is List
            ? [for (final x in (j['allowedPeers'] as List)) if (x is String) x]
            : null,
        reason = _s(j['reason']),
        expiresAt = _dt(j['expiresAt']),
        createdAt = _dtOr(j['createdAt']);
  final String id, reason;
  final DateTime scopeFrom, scopeTo, expiresAt;
  final DateTime? createdAt;
  final List<String>? allowedPeers;
}

class DxHandoverMessageDto {
  DxHandoverMessageDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']),
        peer = _s(j['peer']),
        direction = _s(j['direction'], 'IN'),
        text = _s(j['text']),
        at = _dt(j['at']),
        messageKind = _s(j['messageKind'], 'SMS');
  final String id, peer, direction, text, messageKind;
  final DateTime at;
}

class DxHandoverMessagesResponseDto {
  DxHandoverMessagesResponseDto.fromJson(Map<String, dynamic> j)
      : grant = DxHandoverGrantDto.fromJson(_m(j['grant'])),
        peers = [for (final x in (j['peers'] as List? ?? const [])) if (x is String) x],
        excludedSensitiveCount = _i(j['excludedSensitiveCount']),
        items = _ls(j['items'], DxHandoverMessageDto.fromJson);
  final DxHandoverGrantDto grant;
  final List<String> peers;
  final int excludedSensitiveCount;
  final List<DxHandoverMessageDto> items;
}

class DxMmsAttachmentDto {
  DxMmsAttachmentDto.fromJson(Map<String, dynamic> j)
      : mediaId = _s(j['mediaId']),
        fileName = _s(j['fileName'], 'photo.jpg'),
        contentType = _s(j['contentType'], 'image/jpeg'),
        bytes = _i(j['bytes']),
        url = j['url'] as String?;
  final String mediaId, fileName, contentType;
  final int bytes;
  final String? url;
}

class DxMmsUploadDto {
  DxMmsUploadDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']),
        token = _s(j['token']),
        url = _s(j['url']),
        fileName = _s(j['fileName'], 'photo.jpg'),
        contentType = _s(j['contentType'], 'image/jpeg'),
        bytes = _i(j['bytes']);
  final String id, token, url, fileName, contentType;
  final int bytes;
}

class DxThreadItemDto {
  DxThreadItemDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, direction = _s(j['direction'], 'IN'), text = _s(j['text']), at = _dt(j['at']),
        messageKind = _s(j['messageKind'], 'SMS'),
        subject = j['subject'] as String?,
        mediaType = j['mediaType'] as String?,
        mediaUrls = [for (final u in (j['mediaUrls'] as List? ?? const [])) if (u is String && u.isNotEmpty) u],
        attachments = _ls(j['attachments'], DxMmsAttachmentDto.fromJson),
        readAt = _dtOr(j['readAt']), status = j['status'] as String?, errorCode = j['errorCode'] as String?;
  final String id, direction, text, messageKind;
  final DateTime at;
  final DateTime? readAt;
  final String? subject, mediaType, status, errorCode;
  final List<String> mediaUrls;
  final List<DxMmsAttachmentDto> attachments;
}

class DxThreadDetailDto {
  DxThreadDetailDto.fromJson(Map<String, dynamic> j)
      : peer = j['peer'] as String, canReply = j['canReply'] == true, canSend = j['canSend'] == true,
        stopped = j['stopped'] == true, items = _ls(j['items'], DxThreadItemDto.fromJson);
  final String peer;
  final bool canReply, canSend, stopped;
  final List<DxThreadItemDto> items;
}

class DxOutboundDto {
  DxOutboundDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, leaseId = j['leaseId'] as String, to = j['to'] as String,
        content = j['content'] as String, status = j['status'] as String, errorCode = j['errorCode'] as String?,
        messageKind = _s(j['messageKind'], 'SMS'),
        mediaUrls = [for (final u in (j['mediaUrls'] as List? ?? const [])) if (u is String && u.isNotEmpty) u],
        attachments = _ls(j['attachments'], DxMmsAttachmentDto.fromJson),
        createdAt = _dt(j['createdAt']), updatedAt = _dt(j['updatedAt']);
  final String id, leaseId, to, content, status, messageKind;
  final String? errorCode;
  final List<String> mediaUrls;
  final List<DxMmsAttachmentDto> attachments;
  final DateTime createdAt, updatedAt;
}

class DxAreaStockDto {
  DxAreaStockDto.fromJson(Map<String, dynamic> j)
      : code = j['code'] as String, available = _i(j['available']), city = j['city'] as String?, state = j['state'] as String?;
  final String code;
  final int available;
  final String? city, state;
}

class DxCatalogNumberDto {
  DxCatalogNumberDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, number = j['number'] as String, area = _s(j['area']),
        planDays = [for (final d in (j['planDays'] as List? ?? const [])) (d as num).toInt()],
        firstDays = _iOr(j['firstDays']), fromPoints = _iOr(j['fromPoints']),
        mmsSupported = j['mmsSupported'] as bool?, voiceSupported = j['voiceSupported'] as bool?;
  final String id, number, area;
  final List<int> planDays;
  final int? firstDays, fromPoints;
  final bool? mmsSupported, voiceSupported;
}

class DxPlanOptionDto {
  DxPlanOptionDto.fromJson(Map<String, dynamic> j)
      : days = (j['days'] as num).toInt(), points = (j['points'] as num).toInt(),
        quoteVersion = (j['quoteVersion'] as num).toInt(), firstDays = _iOr(j['firstDays']),
        addDays = _iOr(j['addDays']), newExpiresAt = _dtOr(j['newExpiresAt']);
  final int days, points, quoteVersion;
  final int? firstDays, addDays;
  final DateTime? newExpiresAt;
}

class DxCapabilityOfferDto {
  const DxCapabilityOfferDto({required this.code, required this.surchargePer30d, required this.purchasable});
  factory DxCapabilityOfferDto.fromJson(Map<String, dynamic> j) => DxCapabilityOfferDto(
    code: j['code'] as String, surchargePer30d: _i(j['surchargePer30d']), purchasable: j['purchasable'] == true,
  );
  final String code;
  final int surchargePer30d;
  final bool purchasable;
  int surchargeForDays(int days) => surchargePer30d <= 0 ? 0 : (surchargePer30d * days + 29) ~/ 30;
}

class DxHoldDto {
  DxHoldDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, numberId = j['numberId'] as String, number = j['number'] as String,
        area = _s(j['area']), expiresAt = _dt(j['expiresAt']),
        plans = _ls(j['plans'], DxPlanOptionDto.fromJson), capabilities = _ls(j['capabilities'], DxCapabilityOfferDto.fromJson);
  final String id, numberId, number, area;
  final DateTime expiresAt;
  final List<DxPlanOptionDto> plans;
  final List<DxCapabilityOfferDto> capabilities;
}

class DxRenewalOptionsDto {
  DxRenewalOptionsDto.fromJson(Map<String, dynamic> j)
      : renewable = j['renewable'] == true, options = _ls(j['options'], DxPlanOptionDto.fromJson),
        capabilities = _ls(j['capabilities'], DxCapabilityOfferDto.fromJson), currentCapability = _s(j['capability'], 'RECEIVE');
  final bool renewable;
  final List<DxPlanOptionDto> options;
  final List<DxCapabilityOfferDto> capabilities;
  final String currentCapability;
}

class DxOrderDto {
  DxOrderDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, orderNo = _s(j['orderNo']), kind = _s(j['kind'], 'RENT'), status = _s(j['status'], 'COMPLETED'),
        number = _s(j['number']), leaseId = j['leaseId'] as String?, planDays = _iOr(j['planDays']), points = _i(j['points']),
        createdAt = _dt(j['createdAt']), expiresAt = _dtOr(j['expiresAt']), failureReason = j['failureReason'] as String?;
  final String id, orderNo, kind, status, number;
  final String? leaseId, failureReason;
  final int? planDays;
  final int points;
  final DateTime createdAt;
  final DateTime? expiresAt;
}

class DxPointsEntryDto {
  DxPointsEntryDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']), kind = _s(j['kind']), points = _i(j['points']), balanceAfter = _i(j['balanceAfter']),
        description = _s(j['description']), orderNo = j['orderNo'] as String?, createdAt = _dt(j['createdAt']);
  final String id, kind, description;
  final int points, balanceAfter;
  final String? orderNo;
  final DateTime createdAt;
}

class DxPointsPageDto {
  DxPointsPageDto.fromJson(Map<String, dynamic> j)
      : balanceCents = _i(j['balance']), bonusCents = _i(j['bonus']), items = _ls(j['items'], DxPointsEntryDto.fromJson);
  final int balanceCents, bonusCents;
  final List<DxPointsEntryDto> items;
}

class DxCardFeeDto {
  const DxCardFeeDto({required this.creditMinor, required this.feeMinor, required this.chargedMinor});
  static DxCardFeeDto? tryFromJson(Object? v) {
    if (v is! Map<String, dynamic>) return null;
    final credit = _iOr(v['creditMinor']), fee = _iOr(v['feeMinor']), charged = _iOr(v['chargedMinor']);
    if (credit == null || fee == null || charged == null || credit < 0 || fee < 0 || charged < 0 || credit + fee != charged) {
      return null;
    }
    return DxCardFeeDto(creditMinor: credit, feeMinor: fee, chargedMinor: charged);
  }
  final int creditMinor, feeMinor, chargedMinor;
}

/// Cent-exact parity with backend `ownlineCardCharge` in `packages/contracts/src/ownline.ts`.
DxCardFeeDto dxComputeCardCharge(int creditMinor, {required int percentBps, required int fixedMinor}) {
  final c = creditMinor < 0 ? 0 : creditMinor;
  final bps = percentBps.clamp(0, 5000);
  final fixed = fixedMinor.clamp(0, 10000);
  final numerator = (c + fixed) * 10000;
  final denominator = 10000 - bps;
  final floor = numerator ~/ denominator;
  final charged = floor * denominator >= numerator ? floor : floor + 1;
  return DxCardFeeDto(creditMinor: c, feeMinor: charged - c, chargedMinor: charged);
}

class DxRechargeOverviewDto {
  factory DxRechargeOverviewDto.fromJson(Map<String, dynamic> j) {
    final rules = _m(j['rules']);
    final methods = _m(j['paymentMethods']);
    final fee = _m(j['stripeFee']);
    final usdtEnabled = (j['enabled'] == true) && (methods['usdt'] != false);
    // Legacy Stripe card channel is permanently retired; keep disabled in client UI.
    const stripeEnabled = false;
    final hasFee = j['stripeFee'] is Map<String, dynamic>;
    return DxRechargeOverviewDto._(
      enabled: usdtEnabled || stripeEnabled,
      usdtEnabled: usdtEnabled,
      stripeEnabled: stripeEnabled,
      currency: _s(rules['currency'], 'USD').toUpperCase(),
      minAmountMinor: _i(rules['minimumMinor'] ?? rules['minAmountMinor'], 500),
      maxAmountMinor: _i(rules['maximumMinor'] ?? rules['maxAmountMinor'], 50000),
      presetAmountsMinor: _presets(rules['presetsMinor'] ?? rules['presetAmountsMinor']),
      stripeMinAmountMinor: _i(j['stripeMinMinor'] ?? methods['stripeMinAmountMinor'], 1000),
      stripeFeePercentBps: hasFee ? _i(fee['percentBps']).clamp(0, 5000) : 0,
      stripeFeeFixedMinor: hasFee ? _i(fee['fixedMinor']).clamp(0, 10000) : 0,
      hasStripeFee: hasFee,
    );
  }

  const DxRechargeOverviewDto._({
    required this.enabled, required this.usdtEnabled, required this.stripeEnabled,
    required this.currency, required this.minAmountMinor, required this.maxAmountMinor,
    required this.presetAmountsMinor, required this.stripeMinAmountMinor,
    required this.stripeFeePercentBps, required this.stripeFeeFixedMinor, required this.hasStripeFee,
  });

  final bool enabled, usdtEnabled, stripeEnabled, hasStripeFee;
  final String currency;
  final int minAmountMinor, maxAmountMinor, stripeMinAmountMinor, stripeFeePercentBps, stripeFeeFixedMinor;
  final List<int> presetAmountsMinor;

  DxCardFeeDto? previewCardCharge(int creditMinor) =>
      hasStripeFee ? dxComputeCardCharge(creditMinor, percentBps: stripeFeePercentBps, fixedMinor: stripeFeeFixedMinor) : null;
}

class DxUsdtPaymentDto {
  DxUsdtPaymentDto.fromJson(Map<String, dynamic> j)
      : network = _s(j['network'], 'tron'), token = _s(j['token'], 'usdt'),
        address = _s(j['address']), amount = _s(j['amount']), expiresAt = _dtOr(j['expiresAt']);
  final String network, token, address, amount;
  final DateTime? expiresAt;
}

class DxRechargeOrderDto {
  DxRechargeOrderDto.fromJson(Map<String, dynamic> j)
      : id = j['id'] as String, orderNumber = _s(j['orderNumber']), amountMinor = _i(j['amountMinor']),
        points = _i(j['points']), status = _s(j['status'], 'PENDING'), paymentMethod = j['paymentMethod'] as String?,
        providerState = j['providerState'] as String?, redirectUrl = j['redirectUrl'] as String?,
        payment = j['payment'] is Map<String, dynamic> ? DxUsdtPaymentDto.fromJson(j['payment'] as Map<String, dynamic>) : null,
        cardFee = DxCardFeeDto.tryFromJson(j['cardFee']),
        createdAt = _dt(j['createdAt']);
  final String id, orderNumber, status;
  final int amountMinor, points;
  final String? paymentMethod, providerState, redirectUrl;
  final DxUsdtPaymentDto? payment;
  final DxCardFeeDto? cardFee;
  final DateTime createdAt;
  bool get isWaiting => status == 'PENDING' || status == 'CHECKING';
  bool get isCredited => status == 'SUCCEEDED';
  bool get isPaidAwaitingCredit => status == 'PAID_UNCREDITED';
  bool get isClosed => status == 'EXPIRED' || status == 'CANCELLED' || status == 'FAILED';
  bool get isStripe => paymentMethod?.toUpperCase() == 'STRIPE' || (payment == null && redirectUrl != null);
}

class DxVoiceClientDto {
  DxVoiceClientDto.fromJson(Map<String, dynamic> j)
      : clientId = _s(j['clientId']),
        label = _s(j['label']),
        sipUsername = _s(j['sipUsername']),
        enabled = j['enabled'] == true,
        inbound = j['inbound'] == true,
        outbound = j['outbound'] == true,
        suspended = j['suspended'] == true,
        effectiveSuspended = j['effectiveSuspended'] == true,
        activeCalls = _i(j['activeCalls']);
  final String clientId, label, sipUsername;
  final bool enabled, inbound, outbound, suspended, effectiveSuspended;
  final int activeCalls;
}

class DxVoiceStatusDto {
  DxVoiceStatusDto.fromJson(Map<String, dynamic> j)
      : leaseId = _s(j['leaseId']),
        active = j['active'] == true,
        phoneNumber = _s(j['phoneNumber']),
        voiceNumberId = _i(j['voiceNumberId']),
        status = _s(j['status']),
        carrier = j['carrier'] as String?,
        grantState = _s(j['grantState']),
        gatewayStatus = _s(j['gatewayStatus']),
        busy = j['busy'] == true,
        canDial = j['canDial'] == true,
        voiceEnabled = j['voiceEnabled'] == true,
        allowOutbound = j['allowOutbound'] == true,
        allowExternalClients = j['allowExternalClients'] == true,
        numberSuspended = j['numberSuspended'] == true,
        client = j['client'] is Map ? DxVoiceClientDto.fromJson(_m(j['client'])) : null;
  final String leaseId, phoneNumber, status, grantState, gatewayStatus;
  final String? carrier;
  final int voiceNumberId;
  final bool active, busy, canDial, voiceEnabled, allowOutbound, allowExternalClients, numberSuspended;
  final DxVoiceClientDto? client;
}

class DxVoiceCredentialsDto {
  DxVoiceCredentialsDto.fromJson(Map<String, dynamic> j)
      : leaseId = _s(j['leaseId']),
        number = _s(j['number']),
        clientId = _s(j['clientId']),
        label = _s(j['label']),
        sipUsername = _s(j['sipUsername']),
        authorizationUsername = _s(j['authorizationUsername']),
        sipPassword = j['sipPassword'] as String?,
        ha1 = j['ha1'] as String?,
        domain = _s(j['domain']),
        realm = _s(j['realm']),
        sipProxy = _s(j['sipProxy']),
        websocketUrl = j['websocketUrl'] as String?,
        transport = _s(j['transport'], 'tls'),
        registrationExpiresSeconds = _i(j['registrationExpiresSeconds'], 300),
        inbound = j['inbound'] == true,
        outbound = j['outbound'] == true,
        suspended = j['suspended'] == true,
        credentialsRotated = j['credentialsRotated'] == true,
        provisioningJson = _s(j['provisioningJson']);
  final String leaseId, number, clientId, label, sipUsername, authorizationUsername, domain, realm, sipProxy, transport, provisioningJson;
  final String? sipPassword, ha1, websocketUrl;
  final int registrationExpiresSeconds;
  final bool inbound, outbound, suspended, credentialsRotated;
}

class DxVoiceCallDto {
  DxVoiceCallDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']),
        peer = _s(j['peer']),
        direction = _s(j['direction'], 'out'),
        state = _s(j['state']),
        outcome = _s(j['outcome'], 'missed'),
        startedAt = _dt(j['startedAt']),
        durationSec = _i(j['durationSec']),
        reason = j['reason'] as String?,
        aiHandled = j['aiHandled'] == true;
  final String id, peer, direction, state, outcome;
  final DateTime startedAt;
  final int durationSec;
  final String? reason;
  final bool aiHandled;
}

class DxCopilotCheckHintDto {
  DxCopilotCheckHintDto.fromJson(Map<String, dynamic> j)
      : kind = _s(j['kind'], 'DATE_TIME'), value = _s(j['value']), noteZh = _s(j['noteZh']);
  final String kind, value, noteZh;
  Map<String, dynamic> toJson() => {'kind': kind, 'value': value, 'noteZh': noteZh};
}

class DxCopilotSuggestedReplyDto {
  DxCopilotSuggestedReplyDto.fromJson(Map<String, dynamic> j)
      : labelZh = _s(j['labelZh']), draftEn = _s(j['draftEn']), backTranslationZh = _s(j['backTranslationZh']);
  final String labelZh, draftEn, backTranslationZh;
  Map<String, dynamic> toJson() => {
        'labelZh': labelZh,
        'draftEn': draftEn,
        'backTranslationZh': backTranslationZh,
      };
}

class DxCopilotSummaryDto {
  DxCopilotSummaryDto.fromJson(Map<String, dynamic> j)
      : filteredOtpCount = _i(j['filteredOtpCount']), category = _s(j['category'], 'HUMAN'),
        summaryZh = _s(j['summaryZh']),
        extractedText = j['extractedText'] is String && (j['extractedText'] as String).trim().isNotEmpty ? (j['extractedText'] as String).trim() : null,
        needsReply = j['needsReply'] == true,
        checkHints = _ls(j['checkHints'], DxCopilotCheckHintDto.fromJson),
        suggestedReplies = _ls(j['suggestedReplies'], DxCopilotSuggestedReplyDto.fromJson),
        model = _s(j['model']), latencyMs = _i(j['latencyMs']);
  final int filteredOtpCount, latencyMs;
  final String category, summaryZh, model;
  final String? extractedText;
  final bool needsReply;
  final List<DxCopilotCheckHintDto> checkHints;
  final List<DxCopilotSuggestedReplyDto> suggestedReplies;
  Map<String, dynamic> toJson() => {
        'filteredOtpCount': filteredOtpCount,
        'category': category,
        'summaryZh': summaryZh,
        if (extractedText != null) 'extractedText': extractedText,
        'needsReply': needsReply,
        'checkHints': [for (final h in checkHints) h.toJson()],
        'suggestedReplies': [for (final r in suggestedReplies) r.toJson()],
        'model': model,
        'latencyMs': latencyMs,
      };
}

class DxCopilotCallBriefLineDto {
  DxCopilotCallBriefLineDto.fromJson(Map<String, dynamic> j)
      : labelZh = _s(j['labelZh']), sayEn = _s(j['sayEn']), meaningZh = _s(j['meaningZh']);
  final String labelZh, sayEn, meaningZh;
}

class DxCopilotCallBriefDto {
  DxCopilotCallBriefDto.fromJson(Map<String, dynamic> j)
      : scenarioZh = _s(j['scenarioZh']), openingEn = _s(j['openingEn']), openingZh = _s(j['openingZh']),
        keyLines = _ls(j['keyLines'], DxCopilotCallBriefLineDto.fromJson),
        checkHints = _ls(j['checkHints'], DxCopilotCheckHintDto.fromJson),
        followUpDraftEn = _s(j['followUpDraftEn']), followUpBackZh = _s(j['followUpBackZh']),
        riskFlagged = j['riskFlagged'] == true,
        model = _s(j['model']), latencyMs = _i(j['latencyMs']);
  final String scenarioZh, openingEn, openingZh, followUpDraftEn, followUpBackZh, model;
  final bool riskFlagged;
  final int latencyMs;
  final List<DxCopilotCallBriefLineDto> keyLines;
  final List<DxCopilotCheckHintDto> checkHints;
}

class DxCopilotDraftDto {
  DxCopilotDraftDto.fromJson(Map<String, dynamic> j)
      : draftId = _s(j['draftId']), draftEn = _s(j['draftEn']), backTranslationZh = _s(j['backTranslationZh']),
        checkHints = _ls(j['checkHints'], DxCopilotCheckHintDto.fromJson),
        warnings = [for (final w in (j['warnings'] as List? ?? const [])) if (w is String) w],
        filteredOtpCount = _i(j['filteredOtpCount']), model = _s(j['model']), latencyMs = _i(j['latencyMs']),
        inputTokens = _i(_m(j['usage'])['inputTokens']), outputTokens = _i(_m(j['usage'])['outputTokens']);
  final String draftId, draftEn, backTranslationZh, model;
  final List<DxCopilotCheckHintDto> checkHints;
  final List<String> warnings;
  final int filteredOtpCount, latencyMs, inputTokens, outputTokens;
}

class DxCopilotBatchReplyItemDto {
  DxCopilotBatchReplyItemDto.fromJson(Map<String, dynamic> j)
      : peer = _s(j['peer']),
        status = _s(j['status'], 'ERROR'),
        intentBucket = _s(j['intentBucket'], 'GENERAL'),
        intentLabelZh = _s(j['intentLabelZh']),
        latestInbound = _s(j['latestInbound']),
        summaryZh = _s(j['summaryZh']),
        draftEn = _s(j['draftEn']),
        backTranslationZh = _s(j['backTranslationZh']),
        recommendedSend = j['recommendedSend'] == true,
        skipReason = j['skipReason'] as String?;
  final String peer, status, intentBucket, intentLabelZh, latestInbound, summaryZh, draftEn, backTranslationZh;
  final bool recommendedSend;
  final String? skipReason;
}

class DxCopilotBatchReplyDto {
  DxCopilotBatchReplyDto.fromJson(Map<String, dynamic> j)
      : items = _ls(j['items'], DxCopilotBatchReplyItemDto.fromJson),
        model = _s(j['model']),
        latencyMs = _i(j['latencyMs']);
  final List<DxCopilotBatchReplyItemDto> items;
  final String model;
  final int latencyMs;
}

class DxBatchJobDto {
  DxBatchJobDto.fromJson(Map<String, dynamic> j)
      : id = _s(j['id']),
        leaseId = _s(j['leaseId']),
        kind = _s(j['kind'], 'BROADCAST'),
        title = _s(j['title']),
        status = _s(j['status'], 'RUNNING'),
        intervalSec = _i(j['intervalSec'], 3),
        totalCount = _i(j['totalCount']),
        sentCount = _i(j['sentCount']),
        failedCount = _i(j['failedCount']),
        skippedCount = _i(j['skippedCount']),
        pendingCount = _i(j['pendingCount']),
        lastError = j['lastError'] as String?,
        createdAt = _dt(j['createdAt']),
        updatedAt = _dt(j['updatedAt']),
        completedAt = _dtOr(j['completedAt']);
  final String id, leaseId, kind, title, status;
  final int intervalSec, totalCount, sentCount, failedCount, skippedCount, pendingCount;
  final String? lastError;
  final DateTime createdAt, updatedAt;
  final DateTime? completedAt;
  bool get isActive => status == 'RUNNING' || status == 'PAUSED';
  int get doneCount => sentCount + failedCount + skippedCount;
  double get progress => totalCount <= 0 ? 1.0 : (doneCount / totalCount).clamp(0.0, 1.0);
}

class DxEmployeeAutopilotThreadDto {
  DxEmployeeAutopilotThreadDto({
    required this.peer,
    required this.stage,
    required this.intentScore,
    required this.humanTakeover,
    this.handoffReason,
    this.lastAiReasonZh,
    required this.aiTurns,
  });

  DxEmployeeAutopilotThreadDto.fromJson(Map<String, dynamic> j)
      : peer = _s(j['peer']),
        stage = _s(j['stage'], 'NEW'),
        intentScore = _i(j['intentScore']),
        humanTakeover = j['humanTakeover'] == true,
        handoffReason = j['handoffReason'] as String?,
        lastAiReasonZh = j['lastAiReasonZh'] as String?,
        aiTurns = _i(j['aiTurns']);

  final String peer, stage;
  final int intentScore, aiTurns;
  final bool humanTakeover;
  final String? handoffReason, lastAiReasonZh;

  DxEmployeeAutopilotThreadDto copyWith({bool? humanTakeover, String? stage, String? handoffReason}) =>
      DxEmployeeAutopilotThreadDto(
        peer: peer,
        stage: stage ?? this.stage,
        intentScore: intentScore,
        humanTakeover: humanTakeover ?? this.humanTakeover,
        handoffReason: handoffReason ?? this.handoffReason,
        lastAiReasonZh: lastAiReasonZh,
        aiTurns: aiTurns,
      );
}

class DxEmployeeAutopilotStatusDto {
  DxEmployeeAutopilotStatusDto({
    required this.lineMode,
    required this.killSwitch,
    this.playbookName,
    this.circuitReason,
    required this.threads,
  });

  DxEmployeeAutopilotStatusDto.fromJson(Map<String, dynamic> j)
      : lineMode = _s(j['lineMode'], 'OFF'),
        killSwitch = j['killSwitch'] == true,
        playbookName = j['playbookName'] as String?,
        circuitReason = j['circuitReason'] as String?,
        threads = _ls(j['threads'], DxEmployeeAutopilotThreadDto.fromJson);

  final String lineMode;
  final bool killSwitch;
  final String? playbookName, circuitReason;
  final List<DxEmployeeAutopilotThreadDto> threads;

  DxEmployeeAutopilotThreadDto? threadFor(String peer) {
    for (final t in threads) {
      if (t.peer == peer) return t;
    }
    return null;
  }

  DxEmployeeAutopilotStatusDto withPeerTakeover(String peer, bool takeover, {String? reason}) {
    final next = <DxEmployeeAutopilotThreadDto>[];
    var found = false;
    for (final t in threads) {
      if (t.peer == peer) {
        found = true;
        next.add(t.copyWith(
          humanTakeover: takeover,
          stage: takeover ? 'HANDOFF' : (t.stage == 'HANDOFF' ? 'ENGAGED' : t.stage),
          handoffReason: takeover ? (reason ?? t.handoffReason) : null,
        ));
      } else {
        next.add(t);
      }
    }
    if (!found && takeover) {
      next.add(DxEmployeeAutopilotThreadDto(
        peer: peer,
        stage: 'HANDOFF',
        intentScore: 0,
        humanTakeover: true,
        handoffReason: reason,
        aiTurns: 0,
      ));
    }
    return DxEmployeeAutopilotStatusDto(
      lineMode: lineMode,
      killSwitch: killSwitch,
      playbookName: playbookName,
      circuitReason: circuitReason,
      threads: next,
    );
  }
}

// ============================================================================
// Audited Duplex HTTP Client
// ============================================================================

/// Talks ONLY to the Duplex NestJS backend (`services/core`, `SITE_ID=duplex`).
class DxApi {
  static const defaultBase = 'https://noonping.com';
  static const compiledBase = String.fromEnvironment('API_BASE', defaultValue: '');
  static const _kSavedBaseUrl = 'duplex_server_base_url';
  static const kInstallIdPref = 'duplex_install_id';
  static final _reUuid = RegExp(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$');

  String _baseUrl = (compiledBase.trim().isNotEmpty ? compiledBase : defaultBase).trim().replaceAll(_dxReTrailingSlash, '');
  String get baseUrl => _baseUrl;
  bool get isBaseLocked => compiledBase.trim().isNotEmpty;
  bool get isConfigured => _baseUrl.isNotEmpty;
  String get appPlatform => Platform.isIOS ? 'ios' : 'android';
  String? get installId => _installIdCache;

  Dio? _dio;
  PersistCookieJar? _jar;
  CookieManager? _cookies;
  CancelToken _requests = CancelToken();
  Future<void> _cookieIO = Future<void>.value();
  String? _cachedCookieHeader, _cachedCookieOrigin, _deviceIdCache, _installIdCache, _appVersionCache, _appDeviceCache, _appLangCache;
  bool _initialized = false;

  void Function()? onSessionExpired;
  Object get session => _requests;

  void _invalidateCookieCache() { _cachedCookieHeader = null; _cachedCookieOrigin = null; }
  void cancelRequests() { _requests.cancel(); _requests = CancelToken(); }
  void _checkSession(CancelToken requests) { if (requests != _requests) throw const DxSessionChanged(); }

  Future<T> _withCookies<T>(Future<T> Function() op) {
    final result = _cookieIO.then((_) => op());
    _cookieIO = result.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  Future<void> init() async {
    if (_initialized) return;
    final prefsFut = SharedPreferences.getInstance().then<SharedPreferences?>((p) => p, onError: (_) => null);
    final res = await Future.wait<dynamic>([prefsFut, getApplicationSupportDirectory(), _loadDeviceId()]);
    final prefs = res[0] as SharedPreferences?;
    if (prefs != null && !isBaseLocked) {
      final saved = prefs.getString(_kSavedBaseUrl)?.trim() ?? '';
      if (saved.isNotEmpty) _baseUrl = saved.replaceAll(_dxReTrailingSlash, '');
    }
    _installIdCache = await _loadInstallId(prefs);
    _jar = PersistCookieJar(storage: FileStorage('${(res[1] as Directory).path}/duplex_cookies'));
    _cookies = CookieManager(_jar!);
    _deviceIdCache = res[2] as String?;
    _invalidateCookieCache();
    _rebuildDio();
    _initialized = true;
  }

  void setAnalyticsHeaders({String? installId, String? appVersion, String? device, String? lang}) {
    if (installId != null && _reUuid.hasMatch(installId)) _installIdCache = installId;
    if (appVersion != null && appVersion.isNotEmpty) _appVersionCache = appVersion;
    if (device != null && device.isNotEmpty) _appDeviceCache = device;
    if (lang != null && (lang == 'zh' || lang == 'en')) _appLangCache = lang;
    final headers = _dio?.options.headers;
    if (headers == null) return;
    headers['X-App-Platform'] = appPlatform;
    if (_installIdCache != null) headers['X-Install-Id'] = _installIdCache;
    if (_appVersionCache != null) headers['X-App-Version'] = _appVersionCache;
    if (_appDeviceCache != null) headers['X-App-Device'] = _appDeviceCache;
    if (_appLangCache != null) headers['X-App-Lang'] = _appLangCache;
  }

  static Future<String> _loadInstallId(SharedPreferences? prefs) async {
    final existing = prefs?.getString(kInstallIdPref);
    if (existing != null && _reUuid.hasMatch(existing)) return existing;
    final fresh = dxUuid4();
    try { await prefs?.setString(kInstallIdPref, fresh); } catch (_) {}
    return fresh;
  }

  Future<void> setServerUrl(String url) async {
    if (isBaseLocked) return;
    final clean = url.trim().replaceAll(_dxReTrailingSlash, '');
    if (clean == _baseUrl) return;
    await clearSession(revoke: false);
    _baseUrl = clean;
    _invalidateCookieCache();
    try {
      final prefs = await SharedPreferences.getInstance();
      await (clean.isEmpty ? prefs.remove(_kSavedBaseUrl) : prefs.setString(_kSavedBaseUrl, clean));
    } catch (_) {}
    _rebuildDio();
  }

  void _rebuildDio() {
    _dio?.close(force: false);
    if (_baseUrl.isEmpty) { _dio = null; return; }
    final uri = Uri.tryParse(_baseUrl);
    final origin = uri != null && uri.hasScheme && uri.host.isNotEmpty ? uri.origin : _baseUrl;
    final dio = Dio(BaseOptions(
      baseUrl: '$_baseUrl/api', connectTimeout: const Duration(seconds: 8), receiveTimeout: const Duration(seconds: 20),
      headers: {
        'Accept': 'application/json',
        'Origin': origin,
        'X-App-Platform': appPlatform,
        'X-Device-Id': ?_deviceIdCache,
        'X-Install-Id': ?_installIdCache,
        'X-App-Version': ?_appVersionCache,
        'X-App-Device': ?_appDeviceCache,
        'X-App-Lang': ?_appLangCache,
      },
      validateStatus: (_) => true,
    ));
    dio.httpClientAdapter = IOHttpClientAdapter(createHttpClient: () => HttpClient()..idleTimeout = const Duration(seconds: 50));
    _dio = dio;
  }

  static Future<String?> _loadDeviceId() async {
    try {
      final id = await const MethodChannel('ownline/device').invokeMethod<String>('id');
      if (id != null && _dxReDeviceId.hasMatch(id)) return 'a-$id';
    } catch (_) {}
    try {
      final prefs = await SharedPreferences.getInstance();
      var id = prefs.getString('duplex_device_id');
      if (id == null) {
        final r = Random.secure();
        id = 'r-${List.generate(24, (_) => r.nextInt(16).toRadixString(16)).join()}';
        await prefs.setString('duplex_device_id', id);
      }
      return id;
    } catch (_) { return null; }
  }

  Future<bool> hasSession() async {
    final uri = Uri.tryParse(_baseUrl);
    if (!isConfigured || _jar == null || uri == null || !uri.hasScheme) return false;
    return _withCookies(() async => (await _jar!.loadForRequest(uri)).any((c) => c.name != 'ol_invite' && c.value.isNotEmpty));
  }

  Future<dynamic> _req(String method, String path, {Object? body, String? idempotency, bool suppressAuthExpired = false, Duration? receiveTimeout}) async {
    final dio = _dio, cookies = _cookies;
    if (dio == null || cookies == null || !isConfigured) throw DxApiError(0, 'NOT_CONFIGURED', 'Server address is not configured');
    final requests = _requests;
    final options = Options(
      method: method, contentType: body == null ? null : 'application/json',
      headers: idempotency == null ? null : {'Idempotency-Key': idempotency},
      receiveTimeout: receiveTimeout,
    ).compose(dio.options, path, data: body, cancelToken: requests);

    final String cookieHeader;
    final reqOrigin = options.uri.origin;
    if (_cachedCookieHeader != null && _cachedCookieOrigin == reqOrigin) {
      cookieHeader = _cachedCookieHeader!;
    } else {
      try {
        cookieHeader = await _withCookies(() async {
          _checkSession(requests);
          final loaded = await cookies.loadCookies(options);
          _cachedCookieHeader = loaded;
          _cachedCookieOrigin = reqOrigin;
          return loaded;
        });
      } catch (e) {
        if (e is DxSessionChanged) rethrow;
        _checkSession(requests);
        throw DxApiError(0, 'NETWORK', 'Could not read sign-in cookie');
      }
    }
    _checkSession(requests);
    if (cookieHeader.isNotEmpty) options.headers[HttpHeaders.cookieHeader] = cookieHeader;

    final Response<dynamic> r;
    try {
      r = await _fetchSafeRetry(dio, options, requests);
    } on DioException catch (e) {
      _checkSession(requests);
      throw _networkError(e);
    }
    _checkSession(requests);

    if (r.headers[HttpHeaders.setCookieHeader]?.isNotEmpty == true) {
      await _withCookies(() async {
        _checkSession(requests);
        await cookies.saveCookies(r);
        _cachedCookieHeader = await cookies.loadCookies(options);
        _cachedCookieOrigin = reqOrigin;
      });
      _checkSession(requests);
    }

    final status = r.statusCode ?? 0, j = r.data;
    if (status >= 400) {
      final err = j is Map && j['error'] is Map ? j['error'] as Map : null;
      final code = err?['code'] as String? ?? (status >= 500 ? 'SERVICE_UNAVAILABLE' : 'REQUEST_FAILED');
      if (!suppressAuthExpired && (status == 401 || code == 'UNAUTHENTICATED' || code == 'AUTH_REQUIRED')) onSessionExpired?.call();
      throw DxApiError(status, code, err?['message'] as String? ?? 'Service unavailable ($status)', details: err?['details']);
    }
    if (j is! Map) throw DxApiError(status, 'RESPONSE_INVALID', 'Invalid JSON envelope ($status)');
    return j['data'];
  }

  Future<Map<String, dynamic>> _reqMap(String method, String path, {Object? body, String? idempotency, bool suppressAuthExpired = false, Duration? receiveTimeout}) async =>
      await _req(method, path, body: body, idempotency: idempotency, suppressAuthExpired: suppressAuthExpired, receiveTimeout: receiveTimeout) as Map<String, dynamic>;

  Future<T> _get<T>(String path, T Function(Map<String, dynamic>) f, {bool suppressAuthExpired = false}) async =>
      f(await _reqMap('GET', path, suppressAuthExpired: suppressAuthExpired));

  Future<T> _post<T>(String path, T Function(Map<String, dynamic>) f,
      {Object? body = const <String, dynamic>{}, String? idempotency, bool suppressAuthExpired = false, Duration? receiveTimeout}) async =>
      f(await _reqMap('POST', path, body: body, idempotency: idempotency, suppressAuthExpired: suppressAuthExpired, receiveTimeout: receiveTimeout));

  /// Retries ONLY failures that occurred before any byte reached the server.
  Future<Response<dynamic>> _fetchSafeRetry(Dio dio, RequestOptions options, CancelToken requests) async {
    for (var attempt = 0;; attempt++) {
      try {
        return await dio.fetch<dynamic>(options);
      } on DioException catch (e) {
        if (attempt >= 2 || !_notSent(e)) rethrow;
        _checkSession(requests);
        await Future<void>.delayed(Duration(milliseconds: 300 + attempt * 500));
        _checkSession(requests);
      }
    }
  }

  static bool _notSent(DioException e) =>
      e.type == DioExceptionType.connectionTimeout || e.error is HandshakeException ||
      (e.type == DioExceptionType.connectionError && e.error is SocketException);

  DxApiError _networkError(DioException e) {
    final inner = e.error, host = Uri.tryParse(_baseUrl)?.host ?? _baseUrl;
    if (e.type == DioExceptionType.connectionTimeout) return DxApiError(0, 'NETWORK_TIMEOUT', 'Connection to $host timed out');
    if (e.type == DioExceptionType.receiveTimeout || e.type == DioExceptionType.sendTimeout) return DxApiError(0, 'NETWORK_SLOW', 'Server response timed out');
    if (e.type == DioExceptionType.badCertificate || inner is HandshakeException) return DxApiError(0, 'NETWORK_TLS', 'TLS handshake failed');
    if (inner is SocketException && (inner.message.contains('lookup') || inner.osError?.errorCode == 7)) return DxApiError(0, 'NETWORK_DNS', 'DNS lookup failed for $host');
    return DxApiError(0, 'NETWORK', 'Cannot reach $host');
  }

  // ------------------------------------------------------------------ auth
  Future<DxUserDto?> me() async {
    try {
      return await _get('/auth/me', DxUserDto.fromJson, suppressAuthExpired: true);
    } on DxApiError catch (e) {
      if (e.status == 401 || e.code == 'UNAUTHENTICATED' || e.code == 'AUTH_REQUIRED') return null;
      rethrow;
    }
  }

  Future<DxUserDto> login(String email, String password) =>
      _post('/auth/login', DxUserDto.fromJson, body: {'email': email.trim(), 'password': password}, suppressAuthExpired: true);
  Future<bool> emailCodeRequired() async => (await _reqMap('GET', '/auth/register/email-code', suppressAuthExpired: true))['required'] == true;
  Future<int> sendEmailCode(String email) async =>
      _i((await _reqMap('POST', '/auth/register/email-code', body: {'email': email.trim()}, suppressAuthExpired: true))['resendAfterSeconds'], 60);
  Future<DxUserDto> register({required String email, required String password, required String displayName, String? emailCode}) =>
      _post('/auth/register', DxUserDto.fromJson, suppressAuthExpired: true, body: {
        'email': email.trim(), 'password': password, 'displayName': displayName.trim(),
        if (emailCode != null && emailCode.trim().isNotEmpty) 'emailCode': emailCode.trim(),
      });
  Future<void> forgotPassword(String email) => _req('POST', '/auth/forgot-password', body: {'email': email.trim()}, suppressAuthExpired: true);

  Future<void> clearSession({bool revoke = false}) async {
    cancelRequests(); _invalidateCookieCache(); _mediaMemCache.clear();
    final jar = _jar, dio = _dio;
    if (jar == null) return;
    final cookie = await _withCookies(() async {
      try {
        final uri = revoke && _baseUrl.isNotEmpty ? Uri.tryParse('$_baseUrl/api/auth/logout') : null;
        return uri == null ? '' : CookieManager.getCookies(await jar.loadForRequest(uri));
      } finally { await jar.deleteAll(); }
    });
    if (cookie.isNotEmpty && dio != null) {
      unawaited(dio.post<dynamic>('/auth/logout', data: const <String, dynamic>{},
        options: Options(contentType: 'application/json', headers: {HttpHeaders.cookieHeader: cookie}),
      ).catchError((Object _) => Response<dynamic>(requestOptions: RequestOptions(path: '/auth/logout'))));
    }
  }

  // ------------------------------------------------------------------ leases & inbox
  Future<List<DxLeaseDto>> leases() async => _ls((await _reqMap('GET', '/ownline/leases'))['items'], DxLeaseDto.fromJson);
  Future<(List<DxInboundMsgDto>, String?)> inboundMessages(String leaseId, {String? cursor, int limit = 50}) async {
    final d = await _reqMap('GET', '/ownline/leases/${_enc(leaseId)}/messages?${Uri(queryParameters: {'limit': '$limit', 'cursor': ?cursor}).query}');
    return (_ls(d['items'], DxInboundMsgDto.fromJson), d['nextCursor'] as String?);
  }
  Future<int> markRead(String leaseId, {List<String>? ids}) async =>
      _i((await _reqMap('POST', '/ownline/leases/${_enc(leaseId)}/messages/read', body: <String, dynamic>{'ids': ?ids}))['updated']);
  Future<String> refreshQuota(String leaseId) async =>
      _s((await _reqMap('POST', '/ownline/leases/${_enc(leaseId)}/quota/refresh', body: const <String, dynamic>{}))['result'], 'NO_DATA');

  // ------------------------------------------------------------------ duplex two-way SMS
  Future<DxThreadsResponseDto> threads(String leaseId, {int limit = 1000}) =>
      _get('/duplex/leases/${_enc(leaseId)}/threads?limit=$limit', DxThreadsResponseDto.fromJson);
  Future<DxThreadDetailDto> thread(String leaseId, String peer) => _get('/duplex/leases/${_enc(leaseId)}/threads/${_enc(peer)}', DxThreadDetailDto.fromJson);
  Future<DxOutboundDto> sendSms({required String leaseId, required String to, required String content, required String idempotencyKey}) =>
      _post('/duplex/leases/${_enc(leaseId)}/messages', DxOutboundDto.fromJson, body: {'to': to, 'content': content}, idempotency: idempotencyKey);

  Future<DxMmsUploadDto> uploadMmsMedia({
    required String leaseId,
    required String fileName,
    required String contentType,
    required String dataBase64,
  }) =>
      _post('/duplex/leases/${_enc(leaseId)}/mms-media', DxMmsUploadDto.fromJson, body: {
        'fileName': fileName,
        'contentType': contentType,
        'dataBase64': dataBase64,
      });

  Future<DxOutboundDto> sendMms({
    required String leaseId,
    required String to,
    required String idempotencyKey,
    String content = '',
    String? subject,
    String mediaType = 'image_text',
    List<String> mediaUrls = const [],
  }) =>
      _post(
        '/duplex/leases/${_enc(leaseId)}/messages',
        DxOutboundDto.fromJson,
        idempotency: idempotencyKey,
        body: {
          'to': to,
          'content': content,
          'messageKind': 'MMS',
          'mediaType': mediaType,
          if (subject != null && subject.trim().isNotEmpty) 'subject': subject.trim(),
          if (mediaUrls.isNotEmpty) 'mediaUrls': mediaUrls,
        },
      );

  final Map<String, Uint8List> _mediaMemCache = {};
  static final Dio _publicMediaDio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 8),
    receiveTimeout: const Duration(seconds: 20),
    validateStatus: (_) => true,
  ));

  void cacheMediaBytes(String urlOrPath, Uint8List bytes) {
    final key = urlOrPath.trim();
    if (key.isEmpty || bytes.isEmpty) return;
    if (_mediaMemCache.length > 40) _mediaMemCache.remove(_mediaMemCache.keys.first);
    _mediaMemCache[key] = bytes;
  }

  /// Downloads MMS media bytes (attaches session cookie ONLY for same-origin `/api/...` paths; never caches non-200/JSON).
  Future<Uint8List?> fetchMediaBytes(String urlOrPath) async {
    final key = urlOrPath.trim();
    if (key.isEmpty) return null;
    if (_mediaMemCache.containsKey(key)) return _mediaMemCache[key];
    final dio = _dio;
    if (dio == null) return null;
    try {
      final baseUri = Uri.tryParse(_baseUrl.replaceAll(_dxReTrailingSlash, ''));
      final isAbsolute = key.startsWith('http://') || key.startsWith('https://');
      final target = isAbsolute
          ? key
          : '${_baseUrl.replaceAll(_dxReTrailingSlash, '')}${key.startsWith('/') ? key : '/$key'}';
      final targetUri = Uri.tryParse(target);
      if (targetUri == null || !targetUri.hasScheme || targetUri.host.isEmpty) return null;
      final isSameOrigin = baseUri != null && baseUri.hasScheme && targetUri.origin == baseUri.origin;
      // Only allow same-origin requests or HTTPS media URLs (never plaintext remote HTTP).
      if (!isSameOrigin && targetUri.scheme != 'https') return null;

      final Response<List<int>> resp;
      if (isSameOrigin) {
        final headers = <String, dynamic>{'Accept': '*/*'};
        final cookies = _cookies;
        if (cookies != null) {
          final reqOrigin = targetUri.origin;
          String cookieHeader;
          if (_cachedCookieHeader != null && _cachedCookieOrigin == reqOrigin) {
            cookieHeader = _cachedCookieHeader!;
          } else {
            final opts = RequestOptions(path: targetUri.toString());
            cookieHeader = await _withCookies(() async {
              final loaded = await cookies.loadCookies(opts);
              _cachedCookieHeader = loaded;
              _cachedCookieOrigin = reqOrigin;
              return loaded;
            });
          }
          if (cookieHeader.isNotEmpty) headers[HttpHeaders.cookieHeader] = cookieHeader;
        }
        resp = await dio.get<List<int>>(
          target,
          options: Options(
            responseType: ResponseType.bytes,
            receiveTimeout: const Duration(seconds: 20),
            headers: headers,
          ),
        );
      } else {
        // Use a dedicated headerless client for cross-origin HTTPS media so cookies/device IDs are never leaked.
        resp = await _publicMediaDio.get<List<int>>(
          target,
          options: Options(responseType: ResponseType.bytes, headers: const {'Accept': '*/*'}),
        );
      }
      if (resp.statusCode != 200) return null;
      final ct = (resp.headers.value(Headers.contentTypeHeader) ?? '').toLowerCase();
      if (ct.contains('application/json') || ct.contains('text/html') || ct.contains('text/plain')) return null;
      final raw = resp.data;
      if (raw == null || raw.isEmpty) return null;
      final bytes = Uint8List.fromList(raw);
      if (_mediaMemCache.length > 40) _mediaMemCache.remove(_mediaMemCache.keys.first);
      _mediaMemCache[key] = bytes;
      return bytes;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------ catalog, holds, orders & renewal
  Future<List<DxAreaStockDto>> areas() async => _ls((await _reqMap('GET', '/ownline/catalog/areas?country=us'))['areas'], DxAreaStockDto.fromJson);
  Future<(List<DxCatalogNumberDto>, String?)> catalogNumbers({String? area, String digits = '', String? cursor, bool mmsOnly = false}) async {
    final q = <String, String>{
      'country': 'us', 'limit': '30',
      if (area != null && area.isNotEmpty) 'area': area,
      if (digits.isNotEmpty) 'digits': digits,
      if (mmsOnly) 'mmsOnly': 'true',
      'cursor': ?cursor,
    };
    final d = await _reqMap('GET', '/ownline/catalog/numbers?${Uri(queryParameters: q).query}');
    return (_ls(d['items'], DxCatalogNumberDto.fromJson), d['nextCursor'] as String?);
  }
  Future<DxHoldDto> holdNumber(String numberId) => _post('/ownline/holds', DxHoldDto.fromJson, body: {'numberId': numberId});
  Future<void> releaseHold(String holdId) async { try { await _req('DELETE', '/ownline/holds/${_enc(holdId)}'); } catch (_) {} }
  Future<DxOrderDto> rentNumber({required String holdId, required int planDays, required int quoteVersion, required String capability, required int capabilitySurcharge, required String idempotencyKey}) =>
      _post('/ownline/orders', DxOrderDto.fromJson, idempotency: idempotencyKey, body: {'holdId': holdId, 'planDays': planDays, 'quoteVersion': quoteVersion, 'capability': capability, 'capabilitySurcharge': capabilitySurcharge});
  Future<DxRenewalOptionsDto> renewalOptions(String leaseId) => _get('/ownline/leases/${_enc(leaseId)}/renewal-options', DxRenewalOptionsDto.fromJson);
  Future<DxOrderDto> renewLease({required String leaseId, required int planDays, required int quoteVersion, required String capability, required int capabilitySurcharge, required String idempotencyKey}) =>
      _post('/ownline/leases/${_enc(leaseId)}/renewals', DxOrderDto.fromJson, idempotency: idempotencyKey, body: {'planDays': planDays, 'quoteVersion': quoteVersion, 'capability': capability, 'capabilitySurcharge': capabilitySurcharge});
  Future<(List<DxOrderDto>, String?)> orders({String? cursor}) async {
    final d = await _reqMap('GET', '/ownline/orders${cursor == null ? '' : '?cursor=${Uri.encodeQueryComponent(cursor)}'}');
    return (_ls(d['items'], DxOrderDto.fromJson), d['nextCursor'] as String?);
  }
  Future<DxPointsPageDto> points({int limit = 30}) => _get('/ownline/points?limit=$limit', DxPointsPageDto.fromJson);

  // ------------------------------------------------------------------ recharge (USDT & Stripe)
  Future<DxRechargeOverviewDto> rechargeOverview() => _get('/ownline/recharge', DxRechargeOverviewDto.fromJson);
  Future<DxRechargeOrderDto> createRecharge({required int amountMinor, required String idempotencyKey, bool stripe = false}) =>
      _post('/ownline/recharge/orders', DxRechargeOrderDto.fromJson, body: {'amountMinor': amountMinor, 'idempotencyKey': idempotencyKey, if (stripe) 'paymentMethod': 'STRIPE'});
  Future<DxRechargeOrderDto> rechargeOrder(String id) => _get('/ownline/recharge/orders/${_enc(id)}', DxRechargeOrderDto.fromJson);
  Future<DxRechargeOrderDto?> pendingRecharge() async {
    final d = await _req('GET', '/ownline/recharge/records?status=PENDING&pageSize=1');
    final id = d is List && d.isNotEmpty ? (d.first as Map)['id'] as String? : null;
    return id == null ? null : rechargeOrder(id);
  }
  Future<DxRechargeOrderDto> refreshRecharge(String id) => _post('/ownline/recharge/orders/${_enc(id)}/refresh', DxRechargeOrderDto.fromJson);
  Future<DxRechargeOrderDto> cancelRecharge(String id) => _post('/ownline/recharge/orders/${_enc(id)}/cancel', DxRechargeOrderDto.fromJson);

  // ------------------------------------------------------------------ bilingual SMS Copilot (draft-only)
  Future<DxCopilotSummaryDto> summarizeThread(String leaseId, String peer, {List<String>? messageIds}) =>
      _post('/duplex/leases/${_enc(leaseId)}/threads/${_enc(peer)}/copilot/summarize', DxCopilotSummaryDto.fromJson,
        body: <String, dynamic>{if (messageIds != null && messageIds.isNotEmpty) 'messageIds': messageIds});
  Future<DxCopilotDraftDto> draftReply(String leaseId, String peer, {required String intentZh, String tone = 'NATURAL'}) =>
      _post('/duplex/leases/${_enc(leaseId)}/threads/${_enc(peer)}/copilot/draft', DxCopilotDraftDto.fromJson,
        body: <String, dynamic>{'intentZh': intentZh, 'tone': tone});
  Future<DxCopilotSummaryDto> analyzeMmsMedia(String leaseId, String peer, {required String messageId, String? mediaId, String? questionZh}) =>
      _post('/duplex/leases/${_enc(leaseId)}/threads/${_enc(peer)}/copilot/vision', DxCopilotSummaryDto.fromJson,
        receiveTimeout: const Duration(seconds: 32),
        body: <String, dynamic>{
          'messageId': messageId,
          if (mediaId != null && mediaId.trim().isNotEmpty) 'mediaId': mediaId.trim(),
          if (questionZh != null && questionZh.trim().isNotEmpty) 'questionZh': questionZh.trim(),
        });
  Future<DxCopilotCallBriefDto> fetchCallBrief(String leaseId, String peer, {String? goalZh}) =>
      _post('/duplex/leases/${_enc(leaseId)}/threads/${_enc(peer)}/copilot/call-brief', DxCopilotCallBriefDto.fromJson,
        body: <String, dynamic>{
          if (goalZh != null && goalZh.trim().isNotEmpty) 'goalZh': goalZh.trim(),
        });
  Future<DxCopilotBatchReplyDto> batchReplyCopilot(
    String leaseId, {
    required List<String> peers,
    String instructionZh = '',
    String tone = 'NATURAL',
  }) =>
      _post('/duplex/leases/${_enc(leaseId)}/copilot/batch-reply', DxCopilotBatchReplyDto.fromJson,
        receiveTimeout: const Duration(seconds: 65),
        body: <String, dynamic>{
          'peers': peers,
          'instructionZh': instructionZh,
          'tone': tone,
        });

  // ------------------------------------------------------------------ Server-side background batch jobs
  Future<DxBatchJobDto> createBatchJob(
    String leaseId, {
    required String kind,
    String? title,
    int intervalSec = 3,
    required List<Map<String, dynamic>> items,
  }) =>
      _post('/duplex/leases/${_enc(leaseId)}/batch-jobs', DxBatchJobDto.fromJson,
        receiveTimeout: const Duration(seconds: 25),
        body: <String, dynamic>{
          'kind': kind,
          if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
          'intervalSec': intervalSec,
          'items': items,
        });
  Future<List<DxBatchJobDto>> listBatchJobs(String leaseId) async {
    final d = await _reqMap('GET', '/duplex/leases/${_enc(leaseId)}/batch-jobs');
    return _ls(d['items'], DxBatchJobDto.fromJson);
  }
  Future<DxBatchJobDto> pauseBatchJob(String leaseId, String jobId) =>
      _post('/duplex/leases/${_enc(leaseId)}/batch-jobs/${_enc(jobId)}/pause', DxBatchJobDto.fromJson, body: const {});
  Future<DxBatchJobDto> resumeBatchJob(String leaseId, String jobId) =>
      _post('/duplex/leases/${_enc(leaseId)}/batch-jobs/${_enc(jobId)}/resume', DxBatchJobDto.fromJson, body: const {});
  Future<DxBatchJobDto> cancelBatchJob(String leaseId, String jobId) =>
      _post('/duplex/leases/${_enc(leaseId)}/batch-jobs/${_enc(jobId)}/cancel', DxBatchJobDto.fromJson, body: const {});

  // ------------------------------------------------------------------ B2B Cloud AI Autopilot (Employee Takeover)
  Future<DxEmployeeAutopilotStatusDto> employeeAutopilotStatus(String leaseId) =>
      _get('/duplex/leases/${_enc(leaseId)}/autopilot/status', DxEmployeeAutopilotStatusDto.fromJson);

  Future<void> employeeAutopilotSetTakeover(String leaseId, String peer, {required bool takeover}) =>
      _req(
        'POST',
        '/duplex/leases/${_enc(leaseId)}/autopilot/threads/${_enc(peer)}/${takeover ? 'takeover' : 'resume'}',
        body: const <String, dynamic>{},
      );

  // ------------------------------------------------------------------ Voice & SIP (PinClode /api/app/v1/voice bridge)
  Future<DxVoiceStatusDto> voiceStatus(String leaseId) =>
      _get('/duplex/leases/${_enc(leaseId)}/voice', DxVoiceStatusDto.fromJson);

  // ------------------------------------------------------------------ Official Team Read-Only Business Handover
  Future<List<DxHandoverGrantDto>> leaseHandovers(String leaseId) async {
    final d = await _reqMap('GET', '/duplex/leases/${_enc(leaseId)}/handovers');
    return _ls(d['items'], DxHandoverGrantDto.fromJson);
  }

  Future<DxHandoverMessagesResponseDto> handoverMessages(String leaseId, String grantId, {String? peer}) {
    final qs = (peer != null && peer.trim().isNotEmpty) ? '?peer=${_enc(peer.trim())}' : '';
    return _get(
      '/duplex/leases/${_enc(leaseId)}/handovers/${_enc(grantId)}/messages$qs',
      DxHandoverMessagesResponseDto.fromJson,
    );
  }

  Future<DxVoiceCredentialsDto> voiceBindCredentials(String leaseId, {bool rotateCredentials = false}) =>
      _post('/duplex/leases/${_enc(leaseId)}/voice/credentials', DxVoiceCredentialsDto.fromJson,
          body: {'rotateCredentials': rotateCredentials});

  Future<void> voiceSuspend(String leaseId) => _req('POST', '/duplex/leases/${_enc(leaseId)}/voice/suspend', body: const {});
  Future<void> voiceResume(String leaseId) => _req('POST', '/duplex/leases/${_enc(leaseId)}/voice/resume', body: const {});
  Future<void> voiceRevoke(String leaseId) => _req('POST', '/duplex/leases/${_enc(leaseId)}/voice/revoke', body: const {});

  Future<List<DxVoiceCallDto>> voiceCalls(String leaseId, {int limit = 30}) async {
    final d = await _reqMap('GET', '/duplex/leases/${_enc(leaseId)}/voice/calls?limit=$limit');
    return _ls(d['items'], DxVoiceCallDto.fromJson);
  }

  // ------------------------------------------------------------------ account profile, feedback & support
  Future<void> updateDisplayName(String name) =>
      _req('PATCH', '/account/profile', body: {'field': 'displayName', 'displayName': name.trim()});

  Future<void> sendFeedback({required String body, String? contact, String? appVersion, String? device, String? lang}) =>
      _req('POST', '/ownline/feedback', body: {
        'body': body,
        if (contact != null && contact.isNotEmpty) 'contact': contact,
        if (appVersion != null && appVersion.isNotEmpty) 'appVersion': appVersion,
        if (device != null && device.isNotEmpty) 'device': device,
        if (lang != null && lang.isNotEmpty) 'lang': lang,
      });

  Future<String> supportContact() async {
    final d = await _req('GET', '/ownline/site', suppressAuthExpired: true);
    final shop = d is Map ? d['shop'] : null;
    return shop is Map ? (shop['contact'] as String? ?? '').trim() : '';
  }

  // ------------------------------------------------------------------ app analytics
  /// Best-effort app event batch upload (`POST /api/ownline/events/app`).
  /// Never retries, never triggers session-expired callbacks, and swallows all errors silently.
  Future<bool> postAppEvents(Map<String, dynamic> batch) async {
    final dio = _dio, cookies = _cookies;
    if (dio == null || cookies == null || !isConfigured) return false;
    try {
      final options = Options(
        method: 'POST',
        contentType: 'application/json',
        sendTimeout: const Duration(seconds: 5),
        receiveTimeout: const Duration(seconds: 5),
      ).compose(dio.options, '/ownline/events/app', data: batch);
      final reqOrigin = options.uri.origin;
      String cookieHeader = '';
      if (_cachedCookieHeader != null && _cachedCookieOrigin == reqOrigin) {
        cookieHeader = _cachedCookieHeader!;
      } else {
        try {
          cookieHeader = await _withCookies(() => cookies.loadCookies(options));
        } catch (_) {}
      }
      if (cookieHeader.isNotEmpty) options.headers[HttpHeaders.cookieHeader] = cookieHeader;
      final r = await dio.fetch<dynamic>(options);
      final status = r.statusCode ?? 0;
      return status >= 200 && status < 300;
    } catch (_) {
      return false;
    }
  }
}

const Map<String, (String, String)> _dxErrorMap = {
  'NOT_CONFIGURED': ('请先配置服务器地址', 'Please configure the server URL first'),
  'NETWORK': ('连不上服务器，请检查网络或地址后重试', 'Cannot reach server, check your network'),
  'NETWORK_TIMEOUT': ('连接服务器超时，请检查网络后重试', 'Connection timed out, please retry'),
  'NETWORK_SLOW': ('服务器响应较慢，请稍后再试', 'Server is responding slowly, try again'),
  'NETWORK_TLS': ('安全连接失败，请检查手机时间与证书', 'Secure connection failed, check device clock'),
  'NETWORK_DNS': ('找不到服务器域名，请检查地址或网络', 'Server domain not found (DNS failed)'),
  'INVALID_CREDENTIALS': ('邮箱或密码不正确', 'Wrong email or password'),
  'RATE_LIMITED': ('操作太频繁，请稍后再试', 'Too many attempts, please wait'),
  'ACCOUNT_DISABLED': ('账号已停用', 'Account is disabled'),
  'ACCOUNT_RESTRICTED': ('账号受限，请联系客服', 'Account is restricted'),
  'SELF_SERVICE_ACCOUNT_REQUIRED': ('该账号暂不支持买家自助操作', 'Buyer self-service account required'),
  'ORIGIN_REJECTED': ('服务地址与站点 Origin 不匹配', 'Server origin mismatch'),
  'VALIDATION_ERROR': ('请检查输入的内容格式', 'Please check your input'),
  'EMAIL_EXISTS': ('这个邮箱已注册过，直接登录即可', 'Email already registered — sign in instead'),
  'EMAIL_CODE_REQUIRED': ('请先获取邮箱验证码', 'Please request the email verification code'),
  'EMAIL_CODE_INVALID': ('邮箱验证码不对，请核对邮件', 'Invalid email verification code'),
  'EMAIL_CODE_EXPIRED': ('邮箱验证码已过期，请重新获取', 'Verification code expired'),
  'EMAIL_CODE_TOO_SOON': ('发送太快了，请稍等片刻再获取', 'Please wait before requesting another code'),
  'EMAIL_CODE_LIMIT': ('今日获取验证码次数已达上限', 'Daily code limit reached'),
  'EMAIL_DELIVERY_FAILED': ('邮件发送失败，请稍后重试', 'Failed to send email'),
  'EMAIL_DISPOSABLE_BLOCKED': ('不支持临时邮箱，请使用常用邮箱', 'Disposable emails are not supported'),
  'INSUFFICIENT_POINTS': ('余额不足，请先充值', 'Insufficient balance, please top up'),
  'NUMBER_TAKEN': ('这个号码刚被抢走，请换一个号码', 'That number was just taken, pick another'),
  'NUMBER_NOT_FOUND': ('这个号码暂不可选，请刷新列表', 'Number unavailable, please refresh'),
  'HOLD_LIMIT': ('当前网络锁定号码过多，请几分钟后再试', 'Too many held numbers on this network'),
  'HOLD_LIMIT_EXCEEDED': ('当前网络锁定号码过多，请几分钟后再试', 'Too many held numbers on this network'),
  'HOLD_NOT_FOUND': ('号码锁定已失效，请重新选号', 'Number hold not found, pick again'),
  'HOLD_EXPIRED': ('号码锁定已过期，请重新确认', 'Number hold expired, please retry'),
  'PRICE_CHANGED': ('价格或时长刚更新，已刷新最新报价，请再确认一次', 'Price updated — review the new quote and confirm'),
  'PLAN_UNAVAILABLE': ('该时长暂不可购，请换一档', 'This plan duration is unavailable'),
  'CAPABILITY_REQUIRED': ('当前线路档位不支持该功能，可在「续租 / 变更档位」中升级', 'Current plan tier does not include this feature; upgrade in Renew / Plan'),
  'CAPABILITY_UNAVAILABLE': ('该功能档位暂未开放购买', 'This capability tier is not yet available'),
  'LEASE_NOT_ACTIVE': ('该号码已过有效期，请先续费', 'This line has expired; please renew first'),
  'LEASE_NOT_FOUND': ('未找到该号码租约', 'Line not found'),
  'LEASE_NOT_RENEWABLE': ('该号码当前无法续费', 'This line cannot be renewed right now'),
  'SEND_DISABLED': ('系统发信开关暂未开启，请稍后再试', 'Outbound SMS is currently paused by site admin'),
  'RECIPIENT_OPTED_OUT': ('对方已回复 STOP 退订，已自动停止发送', 'Recipient opted out via STOP; sending is blocked'),
  'APPLICATION_NUMBER_NOT_FOUND': ('该号码暂未绑定当前通道应用，请联系客服核对', 'Number is not linked to the active messaging app'),
  'NUMBER_NOT_READY_FOR_SMS': ('该号码通道暂未就绪，请稍后重试', 'Number is not ready for messaging yet'),
  'MMS_MEDIA_SIZE_INVALID': ('彩信附件不能超过 5 MB', 'MMS attachment must be under 5 MB'),
  'MMS_MEDIA_NOT_FOUND': ('未找到该彩信附件或已过期', 'MMS attachment not found or expired'),
  'MMS_MEDIA_TYPE_UNSUPPORTED': ('暂不支持解析这种格式的彩信附件', 'This MMS media format is not supported for AI analysis'),
  'MMS_MEDIA_TOO_LARGE': ('该彩信附件超过 6 MB，暂不支持 AI 解析', 'MMS attachment exceeds the 6 MB AI analysis limit'),
  'PC_MMS_DOWNLOAD_FAILED': ('拉取运营商彩信附件失败，请稍后重试', 'Failed to download carrier MMS attachment, please retry'),
  'MMS_NOT_FOUND': ('未找到该条彩信记录', 'MMS record not found'),
  'PC_CONNECTION_UNAVAILABLE': ('通道连接暂不可用，请稍后重试', 'Carrier connection temporarily unavailable'),
  'PC_RATE_LIMITED': ('发送频率过高，请稍后重试', 'Sending too fast, please retry shortly'),
  'PC_STATUS_TIMEOUT': ('运营商暂未返回状态，请稍后查看', 'Carrier status timed out'),
  'NOT_SENDABLE': ('当前号码暂不可发送短信', 'This line cannot send SMS right now'),
  'IDEMPOTENCY_CONFLICT': ('这笔请求已处理过，请刷新查看状态', 'This request was already processed; refresh to check'),
  'RECHARGE_DISABLED': ('充值暂未开放', 'Top-ups are currently disabled'),
  'RECHARGE_AMOUNT_INVALID': ('充值金额不在允许范围内', 'Amount is outside the allowed range'),
  'CARD_MINIMUM': ('银行卡充值未达最低起充金额', 'Amount is below the card minimum'),
  'RECHARGE_PENDING_LIMIT': ('未完成订单过多，请先完成或取消上一笔', 'Too many pending top-up orders'),
  'RECHARGE_ALREADY_PAID': ('该笔已检测到付款，无法取消，到账后自动入账', 'Already paid — balance will update automatically'),
  'PAYMENT_METHOD_UNAVAILABLE': ('该支付方式暂不可用，请换一种', 'This payment method is unavailable'),
  'PAYMENT_PROVIDER_UNAVAILABLE': ('支付通道暂时不可用，请稍后再试', 'Payment gateway unavailable, try again later'),
  'APPLICATION_VOICE_NOT_ALLOWED': ('应用语音权限尚未开通，请联系管理员在 PinClode 后台开启', 'Voice permission is not enabled for this application'),
  'VOICE_NUMBER_NOT_FOUND': ('未找到该号码的语音配置，请确认号码已开通语音', 'Voice profile not found for this number'),
  'VOICE_SELF_SERVICE_DISABLED': ('语音自助接入暂未开启', 'Voice self-service is disabled'),
  'VOICE_NUMBER_POLICY_DISABLED': ('该号码暂未开启语音策略', 'Voice policy is disabled on this number'),
  'VOICE_EXTERNAL_CLIENTS_DISABLED': ('该号码暂未允许绑定外部 SIP 终端', 'External SIP clients are disabled on this number'),
  'VOICE_NUMBER_NOT_ACTIVE': ('该号码当前语音通道未就绪', 'Number voice channel is not active'),
  'VOICE_NUMBER_SUSPENDED': ('该号码语音接入已被暂停', 'Voice access is currently suspended for this number'),
  'VOICE_REASSIGN_REVOKE_PENDING': ('前任终端正在释放中，请几秒后再试', 'Previous SIP binding is being revoked, retry shortly'),
  'NUMBER_UPSTREAM_UNAVAILABLE': ('该号码当前在运营商侧暂时离线，恢复在线后即可使用；如持续离线请联系客服', 'This line is temporarily offline on the carrier; retry once back online or contact support'),
  'VOICE_DISABLED': ('语音服务暂未开启，请稍后查看或联系客服', 'Voice service is currently disabled'),
  'PC_VOICE_AUTH_FAILED': ('语音网关鉴权暂不可用，请稍后重试或联系客服', 'Voice gateway authorization failed, please retry later'),
  'PC_VOICE_UNAVAILABLE': ('运营商语音服务暂时波动，请稍后重试', 'Carrier voice service is temporarily unavailable, please retry'),
  'SIP_REVOCATION_PENDING': ('旧终端凭据正在释放中，请几秒后再试', 'Previous SIP credentials are being revoked, retry shortly'),
  'PC_NUMBER_NOT_FOUND': ('运营商侧暂未找到该号码记录，请联系客服核查', 'Number not found on the carrier, please contact support'),
  'PC_CONNECTION_REFRESHING': ('通道正在重新连接中，请几秒后再试', 'Carrier connection is refreshing, please retry in a moment'),
  'PC_REAUTH_REQUIRED': ('通道授权已过期，请联系客服重新连接', 'Carrier authorization expired, please contact support'),
  'PC_RESPONSE_INVALID': ('运营商返回状态异常，请稍后重试', 'Unexpected response from carrier, please retry'),
  'AUTH_REQUIRED': ('请先登录后再操作', 'Please sign in to continue'),
  'UNAUTHENTICATED': ('登录状态已过期，请重新登录', 'Your session has expired, please sign in again'),
  'FORBIDDEN': ('你暂时没有权限执行该操作', 'You do not have permission for this action'),
  'NOT_FOUND': ('未找到对应记录，请刷新后重试', 'Record not found, please refresh and retry'),
  'INTERNAL_ERROR': ('服务暂时开了小差，请稍后重试', 'Service hit a temporary issue, please retry shortly'),
  'MEMBER_DISABLED': ('你的团队成员账号已被停用，请联系团队管理员', 'Your team member access is disabled, contact your admin'),
  'USER_DISABLED': ('当前账号已停用，如有疑问请联系客服', 'This account is disabled, contact support for help'),
  'EMAIL_CHANGE_UNAVAILABLE': ('当前账号暂不支持修改邮箱', 'Email change is not available for this account'),
  'LEASE_NOT_HOLDABLE': ('该号码当前无法锁定，请换一个号码', 'This number cannot be held right now, pick another'),
  'NO_AVAILABLE_NUMBERS': ('当前暂无可用号码，请稍后再来看看', 'No numbers available right now, check back soon'),
  'NO_ELIGIBLE_NUMBERS': ('当前没有符合条件的号码', 'No eligible numbers found'),
  'TIER_SOLD_OUT': ('该档位号码已售罄，请稍后再试或切换档位', 'This tier is currently sold out'),
  'PACK_UNAVAILABLE': ('该套餐暂不可购，请换一档', 'This pack is currently unavailable'),
  'PURCHASE_UNAVAILABLE': ('当前暂不支持购买，请稍后再试', 'Purchasing is temporarily unavailable'),
  'PURCHASE_RESULT_UNKNOWN': ('订单状态确认中，请稍候刷新查看，勿重复下单', 'Order status is confirming; refresh shortly before retrying'),
  'QUOTA_UNAVAILABLE': ('暂时无法查询剩余额度，请稍后重试', 'Could not check remaining quota right now'),
  'MMS_MEDIA_QUOTA_EXCEEDED': ('彩信附件发送额度已用完，请稍后再试或升级档位', 'MMS media quota reached'),
  'MMS_MEDIA_URL_INVALID': ('彩信附件无效，请重新选择文件', 'Invalid MMS attachment, please choose the file again'),
  'MMS_BINDING_UNAVAILABLE': ('当前号码暂未开通彩信通道', 'MMS channel is unavailable on this number'),
  'MMS_DELIVERY_UNAVAILABLE': ('彩信通道暂时不可用，请稍后重试', 'MMS delivery is temporarily unavailable, please retry'),
  'IMAGE_TOO_LARGE': ('图片文件过大，请压缩后再试', 'Image file is too large'),
  'UNSUPPORTED_IMAGE': ('不支持的图片格式，请换用 JPG 或 PNG', 'Unsupported image format, use JPG or PNG'),
  'BATCH_JOB_LIMIT': ('当前进行中的群发任务已达上限，请等待完成后再建', 'Active batch job limit reached; wait for current jobs to finish'),
  'BATCH_JOB_NOT_FOUND': ('未找到该群发任务，可能已结束或被移除', 'Batch job not found'),
  'OUTBOUND_NOT_FOUND': ('未找到这条发送记录', 'Outbound message record not found'),
  'OUTBOUND_NOT_CANCELLABLE': ('这条消息已经发出，无法取消', 'This message has already been sent and cannot be cancelled'),
  'OUTBOUND_NOT_RETRYABLE': ('这条消息当前无法重试发送', 'This message cannot be retried right now'),
  'TRIAL_NOT_ELIGIBLE': ('当前账号不符合免费试用条件', 'This account is not eligible for a free trial'),
  'TRIAL_SOLD_OUT': ('免费试用名额已领完', 'Free trial slots are currently sold out'),
  'TRIAL_TODAY_SOLD_OUT': ('今日免费试用名额已领完，明天再来试试', 'Today’s free trial slots are full; try again tomorrow'),
  'TRIAL_DEVICE_USED': ('这台设备已经领取过免费试用了', 'A free trial has already been claimed on this device'),
  'TRIAL_NETWORK_LIMIT': ('当前网络环境今日试用次数已达上限', 'Too many trial claims from this network today'),
  'GIFT_CODE_EXPIRED': ('这个兑换码已过期', 'This gift code has expired'),
  'GIFT_CODE_USED': ('这个兑换码已被使用过了', 'This gift code has already been used'),
  'GIFT_CODE_ALREADY_REDEEMED': ('你已经兑换过这个礼包了', 'You have already redeemed this gift code'),
  'GIFT_CODE_DEVICE_USED': ('这台设备已使用过同类兑换码', 'This device has already redeemed a code from this batch'),
  'GIFT_CODE_LOCKED': ('兑换码验证失败次数过多，请稍后再试', 'Gift code temporarily locked, try again later'),
  'GIFT_CODE_TAKEN': ('这个兑换码刚被他人领走了', 'This gift code was just claimed'),
  'COPILOT_TIMEOUT': ('AI 副驾响应超时，请稍后重试', 'AI Copilot timed out, please retry'),
  'COPILOT_UNAVAILABLE': ('AI 副驾服务暂不可用，请稍后重试', 'AI Copilot is temporarily unavailable'),
  'COPILOT_INVALID_OUTPUT': ('AI 副驾生成结果异常，请重试一次', 'AI Copilot returned an unexpected result, please retry'),
  'FEEDBACK_TOO_MANY': ('今天发的反馈有点多了，明天再来吧', 'Too many feedback submissions today — try again tomorrow'),
  'TEAM_MANAGED_ACCOUNT': ('该账号由团队管理员统一管理，不支持个人买号或充值', 'This team account is managed by your workspace owner'),
  'TEAM_SUSPENDED': ('所属团队工作区已暂停，请联系团队管理员', 'Your team workspace is currently suspended'),
  'TEAM_LINE_REQUIRED': ('仅团队管理员分配的 B2B 线路支持 AI 托管接管', 'Only assigned B2B team lines support Autopilot takeover'),
  'LOGIN_ID_EXISTS': ('该登录账号已被使用', 'This login ID is already in use'),
  'HANDOVER_NOT_FOUND': ('交接授权不存在、已过期或已撤销', 'Handover grant not found, expired, or revoked'),
  'HANDOVER_PEER_NOT_AUTHORIZED': ('该联系人不在交接授权范围内', 'Contact is outside the authorized handover scope'),
  'REASSIGNMENT_PENDING_SIP_REVOKE': ('前任员工 SIP 凭证正在吊销确认中，请稍候', 'Waiting for prior employee SIP revocation confirmation'),
};

/// Translates every Duplex / OwnLine / network error into clear user copy without exposing raw backend error codes.
String dxErrorText(Object e, {required bool zh}) {
  if (e is DxSessionChanged) return zh ? '登录状态已变化，请重试' : 'Session changed, please try again';
  if (e is! DxApiError) return zh ? '出了点问题，请稍后重试' : 'Something went wrong, please try again';
  final hit = _dxErrorMap[e.code];
  if (hit != null) return zh ? hit.$1 : hit.$2;
  if (e.status >= 500) {
    return zh ? '服务暂时繁忙，请稍后重试' : 'Service is temporarily busy, please try again shortly';
  }
  final msg = e.message.trim();
  if (zh) {
    if (_dxReCjk.hasMatch(msg)) return msg;
    return '操作未能完成，请稍后重试；如多次出现请联系客服';
  }
  if (msg.isEmpty || _dxReRawCode.hasMatch(msg)) {
    return 'Could not complete this action. Please try again or contact support.';
  }
  return msg;
}
