import 'dart:math' as math;
import 'dart:ui';

class SkyAtmosphereUniforms {
  const SkyAtmosphereUniforms({required this.sunX, required this.sunY, required this.sunZ, required this.moonX, required this.moonY, required this.moonZ, required this.zenithTint, required this.horizonTint, required this.sunTint, required this.cloudTint, required this.cloudLow, required this.cloudMid, required this.cloudHigh, required this.windX, required this.windY, required this.aerosol, required this.humidity, required this.weatherRain, required this.skyglow, required this.exposure, required this.dayFactor, required this.twilightFactor});
  final double sunX, sunY, sunZ, moonX, moonY, moonZ, cloudLow, cloudMid, cloudHigh, windX, windY, aerosol, humidity, weatherRain, skyglow, exposure, dayFactor, twilightFactor;
  final Color zenithTint, horizonTint, sunTint, cloudTint;
  static bool _eq(double a, double b) => (a - b).abs() < 1e-4;

  @override
  bool operator ==(Object other) => identical(this, other) || (other is SkyAtmosphereUniforms && _eq(other.sunX, sunX) && _eq(other.sunY, sunY) && _eq(other.sunZ, sunZ) && _eq(other.moonX, moonX) && _eq(other.moonY, moonY) && _eq(other.moonZ, moonZ) && other.zenithTint == zenithTint && other.horizonTint == horizonTint && other.sunTint == sunTint && other.cloudTint == cloudTint && _eq(other.cloudLow, cloudLow) && _eq(other.cloudMid, cloudMid) && _eq(other.cloudHigh, cloudHigh) && _eq(other.windX, windX) && _eq(other.windY, windY) && _eq(other.aerosol, aerosol) && _eq(other.humidity, humidity) && _eq(other.weatherRain, weatherRain) && _eq(other.skyglow, skyglow) && _eq(other.exposure, exposure));

  @override
  int get hashCode => Object.hash((sunX * 1000).round(), (sunY * 1000).round(), (sunZ * 1000).round(), zenithTint, horizonTint, sunTint, cloudTint, (cloudLow * 1000).round(), (cloudMid * 1000).round(), (cloudHigh * 1000).round(), (aerosol * 1000).round(), (humidity * 1000).round(), (weatherRain * 1000).round(), (skyglow * 1000).round(), (exposure * 1000).round());
}

class SkyAtmosphereSolver {
  static double _ss(double e0, double e1, double x) {
    final t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
  }
  static Color _mix(Color a, Color b, double t) => Color.lerp(a, b, t.clamp(0.0, 1.0))!;

  static SkyAtmosphereUniforms solve({required double hour}) {
    final h = ((hour % 24.0) + 24.0) % 24.0;
    const latR = 37.32 * math.pi / 180.0, decR = 8.0 * math.pi / 180.0;
    const cLow = 0.34, cMid = 0.42, cHigh = 0.50, aerosol = 0.20, humidity = 0.56, skyglow = 0.36;
    const overcast = cLow * 0.45 + cMid * 0.45 + cHigh * 0.10;

    final hAng = ((h - 12.2) / 12.0) * math.pi;
    final sinEl = (math.sin(latR) * math.sin(decR) + math.cos(latR) * math.cos(decR) * math.cos(hAng)).clamp(-1.0, 1.0);
    final cosEl = math.cos(math.asin(sinEl)), rawAz = math.sin(hAng) * 0.82;
    var sx = rawAz * cosEl * 0.92, sy = sinEl, sz = math.max(0.32, cosEl * math.cos(rawAz * 0.65));
    final sL = math.sqrt(sx * sx + sy * sy + sz * sz);
    sx /= sL; sy /= sL; sz /= sL;

    final mAng = hAng + math.pi * 0.92, mSin = (0.38 * math.cos(mAng) + 0.16).clamp(-0.6, 0.78);
    final mCos = math.sqrt(math.max(0.01, 1.0 - mSin * mSin));
    var mx = -math.sin(mAng) * 0.55 * mCos + 0.22, my = mSin, mz = math.max(0.45, mCos * 0.85);
    final mL = math.sqrt(mx * mx + my * my + mz * mz);
    mx /= mL; my /= mL; mz /= mL;

    final dayF = _ss(-0.08, 0.26, sy), highSun = _ss(0.18, 0.68, sy);
    final twilight = _ss(-0.22, 0.04, sy) * (1.0 - _ss(0.06, 0.34, sy));

    var zenith = _mix(const Color(0xFF121A36), _mix(const Color(0xFF21528A), const Color(0xFF2E5882), overcast * 0.65), dayF);
    zenith = _mix(zenith, const Color(0xFF1F3662), twilight * 0.52);

    final dayHor = _mix(const Color(0xFFC4CFD2), const Color(0xFFE2D2A6), (0.50 + aerosol * 0.42 + (1.0 - highSun) * 0.36).clamp(0.0, 1.0));
    var horizon = _mix(const Color(0xFF6B6975), dayHor, dayF);
    horizon = _mix(horizon, h < 12.0 ? const Color(0xFFE0AB8C) : const Color(0xFFD6967E), twilight * 0.72);

    final sunTint = _mix(_mix(const Color(0xFF9EB4DC), const Color(0xFFFAE8C8), dayF), const Color(0xFFF6BE8E), twilight * 0.82);
    final cloudTint = _mix(_mix(const Color(0xFF425076), _mix(const Color(0xFFEBF0F4), const Color(0xFFDCE2E6), overcast * 0.55), dayF), const Color(0xFFE0B2A0), twilight * 0.65);

    const wRad = 252.0 * math.pi / 180.0, wMag = 0.80;
    final wx = math.cos(wRad) * 0.65 - 0.55, wy = math.sin(wRad) * 0.35 + 0.12, wN = math.sqrt(wx * wx + wy * wy);
    final expVal = (1.18 - 0.16 * dayF - 0.06 * highSun * (1.0 - overcast * 0.4)).clamp(0.84, 1.24);

    return SkyAtmosphereUniforms(
      sunX: sx, sunY: sy, sunZ: sz, moonX: mx, moonY: my, moonZ: mz,
      zenithTint: zenith, horizonTint: horizon, sunTint: sunTint, cloudTint: cloudTint,
      cloudLow: cLow, cloudMid: cMid, cloudHigh: cHigh, windX: (wx / wN) * wMag, windY: (wy / wN) * wMag,
      aerosol: aerosol, humidity: humidity, weatherRain: 0.0, skyglow: skyglow, exposure: expVal, dayFactor: dayF, twilightFactor: twilight,
    );
  }
}
