/**
 * Approximate location of US area codes (the main city each one serves), for the home-page signal map and as a city
 * fallback when the catalog has no city for a code. Overlay codes point at the code they overlay. Hawaii and Alaska use
 * pseudo coordinates inside the map's south-west inset, like a printed atlas.
 */
export type AreaGeo = { lat: number; lon: number; city: string; state: string };

// code:lat,lon,City,ST
const BASE = `205:33.52,-86.80,Birmingham,AL;251:30.69,-88.04,Mobile,AL;256:34.73,-86.59,Huntsville,AL;334:32.38,-86.30,Montgomery,AL;
480:33.42,-111.83,Mesa,AZ;520:32.22,-110.97,Tucson,AZ;602:33.45,-112.07,Phoenix,AZ;623:33.54,-112.19,Glendale,AZ;928:35.20,-111.65,Flagstaff,AZ;
479:35.39,-94.40,Fort Smith,AR;501:34.75,-92.29,Little Rock,AR;870:35.84,-90.70,Jonesboro,AR;
209:37.96,-121.29,Stockton,CA;213:34.05,-118.25,Los Angeles,CA;310:34.02,-118.49,Santa Monica,CA;323:34.10,-118.20,Los Angeles,CA;
408:37.34,-121.89,San Jose,CA;415:37.77,-122.42,San Francisco,CA;442:33.20,-117.38,Oceanside,CA;510:37.80,-122.27,Oakland,CA;
530:40.59,-122.39,Redding,CA;559:36.74,-119.79,Fresno,CA;562:33.77,-118.19,Long Beach,CA;619:32.72,-117.16,San Diego,CA;
626:34.15,-118.14,Pasadena,CA;650:37.56,-122.32,San Mateo,CA;661:35.37,-119.02,Bakersfield,CA;707:38.44,-122.71,Santa Rosa,CA;
714:33.84,-117.91,Anaheim,CA;747:34.18,-118.31,Burbank,CA;760:33.83,-116.55,Palm Springs,CA;805:34.42,-119.70,Santa Barbara,CA;
818:34.22,-118.50,San Fernando Valley,CA;831:36.60,-121.89,Monterey,CA;858:32.95,-117.20,San Diego,CA;909:34.11,-117.29,San Bernardino,CA;
916:38.58,-121.49,Sacramento,CA;925:37.98,-122.03,Concord,CA;949:33.68,-117.83,Irvine,CA;951:33.95,-117.40,Riverside,CA;
303:39.74,-104.99,Denver,CO;719:38.83,-104.82,Colorado Springs,CO;970:40.59,-105.08,Fort Collins,CO;
203:41.31,-72.92,New Haven,CT;860:41.76,-72.67,Hartford,CT;302:39.74,-75.55,Wilmington,DE;202:38.90,-77.04,Washington,DC;
239:26.64,-81.87,Fort Myers,FL;305:25.76,-80.19,Miami,FL;321:28.39,-80.74,Cocoa,FL;352:29.65,-82.32,Gainesville,FL;
386:29.21,-81.02,Daytona Beach,FL;407:28.54,-81.38,Orlando,FL;561:26.72,-80.05,West Palm Beach,FL;727:27.77,-82.64,St. Petersburg,FL;
754:26.12,-80.14,Fort Lauderdale,FL;772:27.29,-80.35,Port St. Lucie,FL;813:27.95,-82.46,Tampa,FL;850:30.44,-84.28,Tallahassee,FL;
863:28.04,-81.95,Lakeland,FL;904:30.33,-81.66,Jacksonville,FL;941:27.34,-82.53,Sarasota,FL;
229:31.58,-84.16,Albany,GA;404:33.75,-84.39,Atlanta,GA;478:32.84,-83.63,Macon,GA;706:33.47,-81.97,Augusta,GA;770:33.95,-84.55,Marietta,GA;912:32.08,-81.09,Savannah,GA;
208:43.62,-116.20,Boise,ID;
217:39.80,-89.64,Springfield,IL;224:42.04,-87.88,Arlington Heights,IL;309:40.69,-89.59,Peoria,IL;312:41.88,-87.63,Chicago,IL;
618:38.52,-89.98,Belleville,IL;630:41.76,-88.32,Aurora,IL;708:41.85,-87.75,Cicero,IL;773:41.84,-87.68,Chicago,IL;815:42.27,-89.09,Rockford,IL;
219:41.59,-87.35,Gary,IN;260:41.08,-85.14,Fort Wayne,IN;317:39.77,-86.16,Indianapolis,IN;574:41.68,-86.25,South Bend,IN;765:40.42,-86.88,Lafayette,IN;812:37.97,-87.57,Evansville,IN;
319:41.98,-91.67,Cedar Rapids,IA;515:41.59,-93.62,Des Moines,IA;563:41.52,-90.58,Davenport,IA;641:43.15,-93.20,Mason City,IA;712:42.50,-96.40,Sioux City,IA;
316:37.69,-97.34,Wichita,KS;620:38.06,-97.93,Hutchinson,KS;785:39.05,-95.68,Topeka,KS;913:39.11,-94.63,Kansas City,KS;
270:36.99,-86.44,Bowling Green,KY;502:38.25,-85.76,Louisville,KY;606:38.48,-82.64,Ashland,KY;859:38.04,-84.50,Lexington,KY;
225:30.45,-91.15,Baton Rouge,LA;318:32.53,-93.75,Shreveport,LA;337:30.22,-92.02,Lafayette,LA;504:29.95,-90.07,New Orleans,LA;985:29.60,-90.72,Houma,LA;
207:43.66,-70.26,Portland,ME;301:39.08,-77.15,Rockville,MD;410:39.29,-76.61,Baltimore,MD;
339:42.47,-70.95,Lynn,MA;413:42.10,-72.59,Springfield,MA;508:42.26,-71.80,Worcester,MA;617:42.36,-71.06,Boston,MA;978:42.63,-71.32,Lowell,MA;
231:43.23,-86.25,Muskegon,MI;248:42.61,-83.15,Troy,MI;269:42.29,-85.59,Kalamazoo,MI;313:42.33,-83.05,Detroit,MI;517:42.73,-84.56,Lansing,MI;
586:42.51,-83.01,Warren,MI;616:42.96,-85.67,Grand Rapids,MI;734:42.28,-83.74,Ann Arbor,MI;810:43.01,-83.69,Flint,MI;906:46.55,-87.40,Marquette,MI;989:43.42,-83.95,Saginaw,MI;
218:46.79,-92.10,Duluth,MN;320:45.56,-94.16,St. Cloud,MN;507:44.02,-92.46,Rochester,MN;612:44.98,-93.27,Minneapolis,MN;651:44.95,-93.09,St. Paul,MN;763:45.09,-93.36,Brooklyn Park,MN;952:44.84,-93.30,Bloomington,MN;
228:30.37,-89.09,Gulfport,MS;601:32.30,-90.18,Jackson,MS;662:34.26,-88.70,Tupelo,MS;
314:38.63,-90.20,St. Louis,MO;417:37.21,-93.29,Springfield,MO;573:38.95,-92.33,Columbia,MO;636:38.79,-90.50,St. Charles,MO;660:38.70,-93.23,Sedalia,MO;816:39.10,-94.58,Kansas City,MO;
406:45.78,-108.50,Billings,MT;308:41.12,-100.77,North Platte,NE;402:41.26,-95.94,Omaha,NE;
702:36.17,-115.14,Las Vegas,NV;775:39.53,-119.81,Reno,NV;603:42.99,-71.46,Manchester,NH;
201:40.73,-74.07,Jersey City,NJ;609:40.22,-74.76,Trenton,NJ;732:40.49,-74.45,New Brunswick,NJ;856:39.93,-75.12,Camden,NJ;908:40.66,-74.21,Elizabeth,NJ;973:40.74,-74.17,Newark,NJ;
505:35.08,-106.65,Albuquerque,NM;575:32.31,-106.78,Las Cruces,NM;
212:40.78,-73.97,Manhattan,NY;315:43.05,-76.15,Syracuse,NY;516:40.71,-73.62,Hempstead,NY;518:42.65,-73.76,Albany,NY;585:43.16,-77.61,Rochester,NY;
607:42.10,-75.91,Binghamton,NY;631:40.84,-73.10,Suffolk County,NY;716:42.89,-78.88,Buffalo,NY;718:40.65,-73.95,Brooklyn,NY;845:41.70,-73.93,Poughkeepsie,NY;914:41.03,-73.76,White Plains,NY;
252:35.61,-77.37,Greenville,NC;336:36.07,-79.79,Greensboro,NC;704:35.23,-80.84,Charlotte,NC;828:35.60,-82.55,Asheville,NC;910:35.05,-78.88,Fayetteville,NC;919:35.78,-78.64,Raleigh,NC;
701:46.88,-96.79,Fargo,ND;
216:41.50,-81.69,Cleveland,OH;330:41.08,-81.52,Akron,OH;419:41.65,-83.54,Toledo,OH;440:41.45,-82.18,Lorain,OH;513:39.10,-84.51,Cincinnati,OH;614:39.96,-83.00,Columbus,OH;740:39.94,-82.01,Zanesville,OH;937:39.76,-84.19,Dayton,OH;
405:35.47,-97.52,Oklahoma City,OK;580:34.60,-98.39,Lawton,OK;918:36.15,-95.99,Tulsa,OK;
503:45.52,-122.68,Portland,OR;541:44.05,-123.09,Eugene,OR;
215:39.95,-75.17,Philadelphia,PA;412:40.44,-80.00,Pittsburgh,PA;570:41.41,-75.66,Scranton,PA;610:40.60,-75.47,Allentown,PA;717:40.27,-76.88,Harrisburg,PA;724:40.17,-80.25,Washington,PA;814:42.13,-80.09,Erie,PA;
401:41.82,-71.41,Providence,RI;803:34.00,-81.03,Columbia,SC;843:32.78,-79.93,Charleston,SC;864:34.85,-82.40,Greenville,SC;605:43.55,-96.73,Sioux Falls,SD;
423:35.05,-85.31,Chattanooga,TN;615:36.16,-86.78,Nashville,TN;731:35.61,-88.81,Jackson,TN;865:35.96,-83.92,Knoxville,TN;901:35.15,-90.05,Memphis,TN;931:36.53,-87.36,Clarksville,TN;
210:29.42,-98.49,San Antonio,TX;214:32.78,-96.80,Dallas,TX;254:31.55,-97.15,Waco,TX;281:29.76,-95.37,Houston,TX;325:32.45,-99.73,Abilene,TX;361:27.80,-97.40,Corpus Christi,TX;
409:30.08,-94.10,Beaumont,TX;432:32.00,-102.08,Midland,TX;512:30.27,-97.74,Austin,TX;806:33.58,-101.85,Lubbock,TX;817:32.75,-97.33,Fort Worth,TX;830:29.70,-98.12,New Braunfels,TX;
903:32.35,-95.30,Tyler,TX;915:31.76,-106.49,El Paso,TX;936:30.31,-95.46,Conroe,TX;940:33.21,-97.13,Denton,TX;956:26.20,-98.23,McAllen,TX;979:30.67,-96.37,Bryan,TX;
435:37.10,-113.58,St. George,UT;801:40.76,-111.89,Salt Lake City,UT;802:44.48,-73.21,Burlington,VT;
276:36.60,-82.19,Bristol,VA;434:37.41,-79.14,Lynchburg,VA;540:37.27,-79.94,Roanoke,VA;703:38.88,-77.10,Arlington,VA;757:36.85,-76.29,Norfolk,VA;804:37.54,-77.44,Richmond,VA;
206:47.61,-122.33,Seattle,WA;253:47.25,-122.44,Tacoma,WA;360:47.04,-122.90,Olympia,WA;425:47.61,-122.20,Bellevue,WA;509:47.66,-117.43,Spokane,WA;
304:38.35,-81.63,Charleston,WV;262:42.58,-87.82,Kenosha,WI;414:43.04,-87.91,Milwaukee,WI;608:43.07,-89.40,Madison,WI;715:44.81,-91.50,Eau Claire,WI;920:44.51,-88.01,Green Bay,WI;
307:41.14,-104.82,Cheyenne,WY;808:25.00,-118.60,Honolulu,HI;907:27.60,-123.20,Anchorage,AK`;

// overlay:base
const OVERLAYS = `659:205;938:256;327:870;279:916;341:510;350:209;369:707;424:310;628:415;657:714;669:408;820:805;840:909;
720:303;983:303;475:203;959:860;771:202;324:904;448:850;645:305;656:813;689:407;728:561;786:305;954:754;
470:404;678:404;943:404;762:706;986:208;331:630;447:217;464:708;730:618;779:815;847:224;872:312;463:317;930:812;
364:270;240:301;227:301;443:410;667:410;351:978;774:508;781:339;857:617;947:248;557:314;975:816;531:402;725:702;
551:201;640:609;848:732;862:973;332:212;646:212;917:212;347:718;929:718;363:516;624:716;680:315;838:518;934:631;
743:336;980:704;984:919;220:740;234:330;283:513;326:937;380:614;436:440;567:419;539:918;572:405;458:541;971:503;
223:717;267:215;445:215;272:570;484:610;835:610;582:814;878:412;839:803;854:843;629:615;
346:281;713:281;832:281;430:903;469:214;972:214;945:214;682:817;726:210;737:512;385:801;826:540;571:703;948:757;
564:360;681:304;274:920;534:715`;

const table = new Map<string, AreaGeo>();
for (const entry of BASE.split(';')) {
  const [code, rest] = entry.trim().split(':');
  const [lat, lon, city, state] = rest!.split(',');
  table.set(code!, { lat: Number(lat), lon: Number(lon), city: city!, state: state! });
}
for (const pair of OVERLAYS.split(';')) {
  const [code, base] = pair.trim().split(':');
  const geo = table.get(base!);
  if (geo) table.set(code!, geo);
}

export function areaGeo(code: string): AreaGeo | undefined { return table.get(code); }
/** Catalog city when present, else the table's city. */
export function areaCity(code: string, city?: string | null) { return city?.trim() || table.get(code)?.city || ''; }
