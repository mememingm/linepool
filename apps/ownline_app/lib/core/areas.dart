import 'dart:ui' show Color;

import 'i18n.dart';

/// Which skyline the city art draws.
enum CityKind { la, ny, miami, sf, chicago, generic, mystery }

class AreaInfo {
  const AreaInfo(this.zh, this.en, this.kind, this.g);
  final String zh;
  final String en;

  /// The city as shown to the buyer, in the app's language ("Los Angeles" from LOS ANGELES).
  String get city => Lang.en ? en.split(' ').map((w) => w.isEmpty ? w : '${w[0]}${w.substring(1).toLowerCase()}').join(' ') : zh;
  final CityKind kind;

  /// Sky gradient, top → horizon.
  final List<Color> g;
}

const _la = AreaInfo('洛杉矶', 'LOS ANGELES', CityKind.la, [Color(0xFF5B2EE0), Color(0xFFFF5E7E), Color(0xFFFFC27A)]);
const _ny = AreaInfo('纽约', 'NEW YORK', CityKind.ny, [Color(0xFF0B1338), Color(0xFF2A44B8), Color(0xFF7C93FF)]);
const _mia = AreaInfo('迈阿密', 'MIAMI', CityKind.miami, [Color(0xFF1FB7F0), Color(0xFF4FE3CF), Color(0xFFFF9CCF)]);
const _sf = AreaInfo('旧金山', 'SAN FRANCISCO', CityKind.sf, [Color(0xFF2A1846), Color(0xFFC2413A), Color(0xFFFF9A52)]);
const _chi = AreaInfo('芝加哥', 'CHICAGO', CityKind.chicago, [Color(0xFF14213D), Color(0xFF3D5A80), Color(0xFF98C1D9)]);

const _areas = <String, AreaInfo>{
  '213': _la, '310': _la, '323': _la, '424': _la, '818': _la, '747': _la, '626': _la,
  '212': _ny, '332': _ny, '347': _ny, '646': _ny, '718': _ny, '917': _ny, '929': _ny,
  '305': _mia, '786': _mia,
  '415': _sf, '628': _sf,
  '312': _chi, '773': _chi, '872': _chi,
  '702': AreaInfo('拉斯维加斯', 'LAS VEGAS', CityKind.generic, [Color(0xFF240046), Color(0xFFC9184A), Color(0xFFFFB703)]),
  '404': AreaInfo('亚特兰大', 'ATLANTA', CityKind.generic, [Color(0xFF1B263B), Color(0xFF415A77), Color(0xFFE0A458)]),
  '206': AreaInfo('西雅图', 'SEATTLE', CityKind.generic, [Color(0xFF0F2027), Color(0xFF2C5364), Color(0xFF8FB9A8)]),
  '617': AreaInfo('波士顿', 'BOSTON', CityKind.generic, [Color(0xFF1D3557), Color(0xFF457B9D), Color(0xFFF1C27D)]),
  '713': AreaInfo('休斯顿', 'HOUSTON', CityKind.generic, [Color(0xFF3A0CA3), Color(0xFFF72585), Color(0xFFFFC300)]),
  '808': AreaInfo('夏威夷', 'HAWAII', CityKind.miami, [Color(0xFF00B4D8), Color(0xFF90E0EF), Color(0xFFFFB4A2)]),
};

const mysteryArea = AreaInfo('随机地区', 'MYSTERY', CityKind.mystery, [Color(0xFF09090B), Color(0xFF24242A), Color(0xFF3C3C44)]);

AreaInfo areaInfo(String code) =>
    _areas[code] ?? const AreaInfo('美国', 'UNITED STATES', CityKind.generic, [Color(0xFF1E1B4B), Color(0xFF4338CA), Color(0xFFA5B4FC)]);

/// Packs offered on the buy screen (demo in M1; prices come from the catalogue API once wired).
const packAreas = ['213', '917', '305', '415', '???'];
