import 'dart:math' as math;

import 'sender.dart';

class User {
  User({required this.email, required this.displayName, required this.pointsBalance, this.raw = const {}});
  final Map<String, dynamic> raw;
  final String email;
  final String displayName;

  /// Wallet balance in cents.
  final int pointsBalance;

  factory User.fromJson(Map<String, dynamic> j) => User(
        email: j['email'] as String? ?? '',
        displayName: j['displayName'] as String? ?? '',
        pointsBalance: (j['pointsBalance'] as num?)?.toInt() ?? 0,
        raw: j,
      );
}

/// GET /api/ownline/leases item. ACTIVE = paid period; HELD = expired but renewable; RELEASED = history.
class Lease {
  Lease({
    required this.id,
    required this.number,
    required this.area,
    required this.status,
    required this.startedAt,
    required this.expiresAt,
    required this.holdUntil,
    required this.renewable,
    required this.unread,
    this.messageCount,
    this.raw = const {},
  });
  final Map<String, dynamic> raw;
  final String id;
  final String number; // +1XXXXXXXXXX
  final String area;
  final String status;
  final DateTime startedAt;
  final DateTime expiresAt;
  final DateTime holdUntil;
  final bool renewable;
  final int unread;

  /// All messages of this lease, read or not (null from an older server). Grows on every arrival.
  final int? messageCount;

  factory Lease.fromJson(Map<String, dynamic> j) => Lease(
        id: j['id'] as String,
        number: j['number'] as String,
        area: j['area'] as String,
        status: j['status'] as String,
        startedAt: DateTime.parse(j['startedAt'] as String),
        expiresAt: DateTime.parse(j['expiresAt'] as String),
        holdUntil: DateTime.parse(j['holdUntil'] as String),
        renewable: j['renewable'] as bool? ?? false,
        unread: (j['unread'] as num?)?.toInt() ?? 0,
        messageCount: (j['messageCount'] as num?)?.toInt(),
        raw: j,
      );

  String get national => number.startsWith('+1') ? number.substring(2) : number;
  bool get active => status == 'ACTIVE';

  int get daysLeft {
    final h = expiresAt.difference(DateTime.now()).inHours;
    return h <= 0 ? 0 : (h / 24).ceil();
  }

  /// Length of the paid span shown by the ring (at least 1 day).
  int get spanDays => math.max(1, (expiresAt.difference(startedAt).inHours / 24).round());
}

class Msg {
  Msg({required this.id, required this.sender, required this.body, required this.code, required this.receivedAt, required this.readAt, this.raw});
  final Map<String, dynamic>? raw;
  final String id;
  final String sender;
  final String body;
  final String? code;
  final DateTime receivedAt;
  final DateTime? readAt;

  factory Msg.fromJson(Map<String, dynamic> j) => Msg(
        id: j['id'] as String,
        sender: j['sender'] as String? ?? '',
        body: j['body'] as String? ?? '',
        code: (j['code'] as String?) ?? matchCode(j['body'] as String? ?? ''),
        receivedAt: DateTime.parse(j['receivedAt'] as String),
        readAt: j['readAt'] == null ? null : DateTime.parse(j['readAt'] as String),
        raw: j,
      );

  late final SenderLabel who = senderLabel(sender, body);
}

String formatNational(String n) => n.length == 10 ? '${n.substring(0, 3)} ${n.substring(3, 6)} ${n.substring(6)}' : n;

String ago(DateTime t) {
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return '刚刚';
  if (d.inMinutes < 60) return '${d.inMinutes} 分钟前';
  if (d.inHours < 24) return '${d.inHours} 小时前';
  if (d.inDays < 2) return '昨天';
  if (d.inDays < 30) return '${d.inDays} 天前';
  return '${t.month} 月 ${t.day} 日';
}

/// Money is US cents everywhere (wallet "points" = cents since 2026-11-18).
String usd(int cents) => '\$${(cents / 100).toStringAsFixed(2)}';

/// A first-period tier: numbers with minDays–maxDays left in their current period, sold at one price.
class Tier {
  Tier(this.minDays, this.maxDays, this.points, this.available);
  final int minDays, maxDays, points, available;
  factory Tier.fromJson(Map<String, dynamic> j) =>
      Tier((j['minDays'] as num).toInt(), (j['maxDays'] as num).toInt(), (j['points'] as num).toInt(), (j['available'] as num?)?.toInt() ?? 0);
}

class TierStock {
  TierStock(this.tiers, this.monthly);
  final List<Tier> tiers;
  final int? monthly;
  factory TierStock.fromJson(Map<String, dynamic> j) =>
      TierStock([for (final x in j['tiers'] as List) Tier.fromJson(x as Map<String, dynamic>)], (j['monthly'] as num?)?.toInt());
}

class AreaStock {
  AreaStock(this.code, this.city, this.state, this.available);
  final String code, city, state;
  final int available;
  factory AreaStock.fromJson(Map<String, dynamic> j) =>
      AreaStock(j['code'] as String, j['city'] as String? ?? '', j['state'] as String? ?? '', (j['available'] as num?)?.toInt() ?? 0);
}

class Plan {
  Plan(this.days, this.points, this.quoteVersion, this.firstDays, this.addDays);
  final int days, points, quoteVersion;
  final int? firstDays, addDays;
  factory Plan.fromJson(Map<String, dynamic> j) => Plan((j['days'] as num).toInt(), (j['points'] as num).toInt(), (j['quoteVersion'] as num).toInt(),
      (j['firstDays'] as num?)?.toInt(), (j['addDays'] as num?)?.toInt());
}

/// A number locked for this buyer for a few minutes while they pay.
class NumberHold {
  NumberHold(this.id, this.number, this.area, this.plans, [this.expiresAt]);
  final String id, number, area;
  final List<Plan> plans;
  final DateTime? expiresAt;
  factory NumberHold.fromJson(Map<String, dynamic> j) => NumberHold(j['id'] as String, j['number'] as String, j['area'] as String,
      [for (final x in j['plans'] as List) Plan.fromJson(x as Map<String, dynamic>)], j['expiresAt'] == null ? null : DateTime.tryParse(j['expiresAt'] as String));

  /// The blind-box price: just the days left in the number's current period (no add-on).
  Plan? get basePlan {
    if (plans.isEmpty) return null;
    final base = plans.where((p) => (p.addDays ?? 0) == 0).toList()..sort((a, b) => a.points.compareTo(b.points));
    if (base.isNotEmpty) return base.first;
    return (plans.toList()..sort((a, b) => a.points.compareTo(b.points))).first;
  }
}

class Order {
  Order(this.id, this.status, this.number, this.leaseId, this.points, this.expiresAt, this.failureReason);
  final String id, status, number;
  final String? leaseId, failureReason;
  final int points;
  final DateTime? expiresAt;
  factory Order.fromJson(Map<String, dynamic> j) => Order(j['id'] as String, j['status'] as String, j['number'] as String, j['leaseId'] as String?,
      (j['points'] as num).toInt(), j['expiresAt'] == null ? null : DateTime.parse(j['expiresAt'] as String), j['failureReason'] as String?);
}

class RenewOption {
  RenewOption(this.days, this.points, this.quoteVersion, this.newExpiresAt);
  final int days, points, quoteVersion;
  final DateTime newExpiresAt;
  factory RenewOption.fromJson(Map<String, dynamic> j) =>
      RenewOption((j['days'] as num).toInt(), (j['points'] as num).toInt(), (j['quoteVersion'] as num).toInt(), DateTime.parse(j['newExpiresAt'] as String));
}

class RechargeOverview {
  RechargeOverview(this.enabled, this.balance, this.currency, this.digits, this.min, this.max, this.presets, this.mock);
  final bool enabled, mock;
  final int balance, digits, min, max;
  final String currency;
  final List<int> presets;
  factory RechargeOverview.fromJson(Map<String, dynamic> j) {
    final r = j['rules'] as Map<String, dynamic>?;
    return RechargeOverview(
      j['enabled'] == true && r != null && r['enabled'] != false,
      (j['pointsBalance'] as num?)?.toInt() ?? 0,
      r?['currency'] as String? ?? 'USD',
      (r?['fractionDigits'] as num?)?.toInt() ?? 2,
      (r?['minimumMinor'] as num?)?.toInt() ?? 100,
      (r?['maximumMinor'] as num?)?.toInt() ?? 100000,
      [for (final x in (r?['presetsMinor'] as List?) ?? const []) (x as num).toInt()],
      j['paymentMode'] == 'mock',
    );
  }

  /// Amount in the recharge currency, e.g. "10.00".
  String amount(int minor) => (minor / math.pow(10, digits)).toStringAsFixed(digits);
}

class RechargeOrder {
  RechargeOrder(this.id, this.orderNumber, this.status, this.points, this.redirectUrl, this.network, this.token, this.address, this.amount, this.expiresAt,
      [this.providerState]);
  final String id, orderNumber, status;
  final int points;
  final String? redirectUrl, network, token, address, amount, providerState;
  final DateTime? expiresAt;
  bool get done => status == 'SUCCEEDED' || status == 'PAID';
  bool get failed => status == 'FAILED' || status == 'EXPIRED' || status == 'CANCELLED';

  /// The gateway already saw the transfer, or the payment is in but not yet credited: never ask for it again.
  bool get received => !done && !failed && (status == 'PAID_UNCREDITED' || providerState == 'paid_awaiting_callback');

  /// The payment window is over while the order still waits: stop showing the address.
  bool get timedOut => !done && !failed && !received && expiresAt != null && !expiresAt!.isAfter(DateTime.now());
  factory RechargeOrder.fromJson(Map<String, dynamic> j) {
    final p = j['payment'] as Map<String, dynamic>?;
    return RechargeOrder(j['id'] as String, j['orderNumber'] as String? ?? '', j['status'] as String, (j['points'] as num?)?.toInt() ?? 0, j['redirectUrl'] as String?,
        p?['network'] as String?, p?['token'] as String?, p?['address'] as String?, p?['amount'] as String?,
        p?['expiresAt'] == null ? null : DateTime.parse(p!['expiresAt'] as String), j['providerState'] as String?);
  }
}

/// One line of the wallet ledger (amounts in cents; negative = spent).
class WalletEntry {
  WalletEntry(this.id, this.kind, this.points, this.balanceAfter, this.description, this.orderNo, this.createdAt);
  final String id, kind, description;
  final int points, balanceAfter;
  final String? orderNo;
  final DateTime createdAt;
  factory WalletEntry.fromJson(Map<String, dynamic> j) => WalletEntry(j['id'].toString(), j['kind'] as String? ?? 'OTHER', (j['points'] as num).toInt(),
      (j['balanceAfter'] as num?)?.toInt() ?? 0, j['description'] as String? ?? '', j['orderNo'] as String?, DateTime.parse(j['createdAt'] as String));
}

/// Invite programme: the user's code, the rule and running totals (amounts in cents).
class Referral {
  Referral({required this.enabled, required this.code, required this.rate, required this.rewardDays, required this.settleDays, required this.invited, required this.ordered, required this.earned, required this.pending});
  final bool enabled;
  final String code;
  final int rate;
  final int? rewardDays;
  final int settleDays, invited, ordered, earned, pending;
  factory Referral.fromJson(Map<String, dynamic> j) {
    final r = (j['rule'] as Map?) ?? const {};
    final st = (j['stats'] as Map?) ?? const {};
    int n(Object? v) => (v as num?)?.toInt() ?? 0;
    return Referral(
      enabled: j['enabled'] != false,
      code: (j['code'] as String?) ?? '',
      rate: n(r['ratePercent']),
      rewardDays: (r['rewardDays'] as num?)?.toInt(),
      settleDays: n(r['settleDays']),
      invited: n(st['invited']),
      ordered: n(st['ordered']),
      earned: n(st['earned']),
      pending: n(st['pending']),
    );
  }
}

class RefFriend {
  RefFriend({required this.name, required this.joinedAt, required this.firstOrderAt, required this.spent, required this.earned});
  final String name;
  final DateTime joinedAt;
  final DateTime? firstOrderAt;
  final int spent, earned;
  factory RefFriend.fromJson(Map<String, dynamic> j) => RefFriend(
        name: (j['name'] as String?) ?? '好友',
        joinedAt: DateTime.parse(j['joinedAt'] as String),
        firstOrderAt: j['firstOrderAt'] == null ? null : DateTime.parse(j['firstOrderAt'] as String),
        spent: (j['spentPoints'] as num?)?.toInt() ?? 0,
        earned: (j['earnedPoints'] as num?)?.toInt() ?? 0,
      );
}

class RefReward {
  RefReward({required this.friend, required this.orderPoints, required this.points, required this.status, required this.createdAt});
  final String friend, status;
  final int orderPoints, points;
  final DateTime createdAt;
  factory RefReward.fromJson(Map<String, dynamic> j) => RefReward(
        friend: (j['friend'] as String?) ?? '好友',
        orderPoints: (j['orderPoints'] as num?)?.toInt() ?? 0,
        points: (j['points'] as num?)?.toInt() ?? 0,
        status: (j['status'] as String?) ?? 'PENDING',
        createdAt: DateTime.parse(j['createdAt'] as String),
      );
}
