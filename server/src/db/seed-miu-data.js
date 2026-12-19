// Reference data for the MIU QA dataset (see seed-miu.js and docs/SEED_MIU.md).
//
// Every coordinate below was looked up in OpenStreetMap (Nominatim) on 2026-11-17 and is stored with the OSM object it came
// from, so anyone can check it at https://www.openstreetmap.org/<osm>. None were typed in from memory. Places that could not be
// found in OSM (see REVIEW) were left out on purpose: nothing here is invented.
//
// Routes are listed in the order a morning (to_campus) bus drives them: farthest stop first, MIU last. In route_stops the
// order is stored reversed (seq 1 = the stop nearest campus), because the app builds a to_campus trip by reversing seq and a
// from_campus trip by following it (services/transit.js routeGeometry). Both directions then run without backtracking.

/** MIU main campus, KM 28 Cairo–Ismailia Desert Road (OSM way/537762248, centre of the campus outline). */
export const MIU_CAMPUS = {
  name: 'Misr International University (MIU) – Main Campus',
  lat: 30.168808,
  lng: 31.49304,
  area: 'MIU, Cairo–Ismailia Road',
  osm: 'way/537762248',
};

/** The campus row the original dev seed (seed.js) created at an invented point. Only this exact row is ever moved to MIU. */
export const PLACEHOLDER_CAMPUS = { name: 'University Campus', lat: 30.017, lng: 31.478 };

// [stop name, lat, lng, osm]
export const ROUTES = [
  {
    code: 'MIU-01',
    name: 'Fifth Settlement',
    area: 'New Cairo – Fifth Settlement',
    avgKmh: 34,
    stops: [
      ['American University in Cairo (AUC), New Cairo', 30.01917, 31.503743, 'way/155881184'],
      ['Point 90 Mall, South 90th St.', 30.020258, 31.494719, 'way/471574860'],
      ['Concord Plaza Mall, South 90th St.', 30.024912, 31.482694, 'way/285354781'],
      ['Future University in Egypt, North 90th St.', 30.027085, 31.491742, 'way/252560395'],
    ],
  },
  {
    code: 'MIU-02',
    name: 'New Cairo & Rehab',
    area: 'New Cairo – Rehab City',
    avgKmh: 34,
    stops: [
      ['Mivida Business Park, New Cairo', 30.007239, 31.532214, 'way/1300979802'],
      ['Avenue Mall, Al Rehab', 30.058325, 31.509522, 'way/1238336385'],
      ['Rehab Gate 6 bus station', 30.052942, 31.490006, 'way/1531391132'],
      ['KODE Sports Club, Abbas El Akkad Axis', 30.071491, 31.461543, 'way/1367251094'],
    ],
  },
  {
    code: 'MIU-03',
    name: 'Madinaty & El Shorouk',
    area: 'Madinaty – El Shorouk City',
    avgKmh: 40,
    stops: [
      ['Madinaty Sports Club', 30.094918, 31.639171, 'way/721871327'],
      ['Open Air Mall, Madinaty', 30.107779, 31.627312, 'way/1065075868'],
      ['British University in Egypt (BUE), El Shorouk', 30.118746, 31.610614, 'way/94197666'],
      ['Country Mall, El Shorouk', 30.163781, 31.612026, 'node/13475698341'],
      ['City Mall interchange, Cairo–Ismailia Rd (El Shorouk)', 30.179779, 31.597273, 'node/8497005391'],
    ],
  },
  {
    code: 'MIU-04',
    name: 'Obour City',
    area: 'Obour City',
    avgKmh: 38,
    stops: [
      ['El Obour Club, Obour Axis', 30.233987, 31.454126, 'node/14321947701'],
      ['Golf City Mall, Obour', 30.174286, 31.476284, 'way/255365269'],
      ['Obour Market – Eastern Gate', 30.167169, 31.476754, 'node/6369928633'],
    ],
  },
  {
    code: 'MIU-05',
    name: 'Nasr City',
    area: 'Nasr City',
    avgKmh: 26,
    stops: [
      ['Tiba Mall, El Nasr Rd.', 30.067436, 31.329926, 'way/38449286'],
      ['Genena Mall, El Batrawy St.', 30.060927, 31.332151, 'relation/16662469'],
      ['Abbas El Akkad St., Nasr City', 30.061096, 31.337548, 'way/28582639'],
      ['Makram Ebeid St., Nasr City', 30.06184, 31.345054, 'way/669890462'],
      ['City Stars, Omar Ibn El Khattab St.', 30.07332, 31.344237, 'node/10285771649'],
    ],
  },
  {
    code: 'MIU-06',
    name: 'Heliopolis',
    area: 'Heliopolis',
    avgKmh: 26,
    stops: [
      ['Roxy Square', 30.09276, 31.314837, 'node/14156411283'],
      ['Korba bus station', 30.093425, 31.324842, 'way/1536109527'],
      ['Ismailia Square', 30.096475, 31.334531, 'node/4525816891'],
      ['Triumph Square', 30.100512, 31.343123, 'way/705841676'],
      ['Waldorf Astoria Cairo Heliopolis, Sheraton district', 30.107183, 31.366045, 'way/34206875'],
    ],
  },
  {
    code: 'MIU-07',
    name: 'Downtown – Abbassia – Ain Shams',
    area: 'Downtown / Abbassia / Ain Shams',
    avgKmh: 22,
    stops: [
      ['Tahrir Square, Downtown', 30.044393, 31.235746, 'way/30925727'],
      ['Ramses Square', 30.061481, 31.246605, 'node/14314432628'],
      ['Abbassia Square', 30.073521, 31.285024, 'way/52523061'],
      ['Ain Shams metro station', 30.131038, 31.319075, 'node/5349031069'],
      ['Alf Maskan metro station', 30.118073, 31.339827, 'node/7153613350'],
      ['El Nozha station, Gesr El Suez St.', 30.128117, 31.36052, 'node/9159388953'],
    ],
  },
  {
    code: 'MIU-08',
    name: 'New Cairo West (Katameya – First Settlement)',
    area: 'New Cairo – West',
    avgKmh: 32,
    stops: [
      ['Air Force Hospital stop, South 90th St.', 30.01625, 31.433885, 'node/12206759934'],
      ['Downtown Mall, Katameya', 30.017339, 31.412464, 'way/252880106'],
      ['Cairo Festival City Mall', 30.028136, 31.407671, 'way/253593226'],
      ['Royal Maxim Palace Kempinski, First Settlement', 30.06038, 31.419057, 'way/375519597'],
    ],
  },
];

/** Requested in the brief but not found in OpenStreetMap, so left out instead of guessed. */
export const REVIEW = [
  'Waterway (Fifth Settlement): no OSM object found. Add it once someone pins the exact meeting point.',
  'El Obour City main entrance: no OSM object found; the Obour route uses El Obour Club, Golf City Mall and the Obour Market gate.',
  'El Shorouk City main entrance and Madinaty main gate: not in OSM as named points; nearby verified landmarks are used.',
  'Street stops (Abbas El Akkad St., Makram Ebeid St.) are a point on that street from OSM, not a marked bus stop: confirm the kerb.',
];

// [name, phone, license_no, username]. Phones use the Egyptian mobile format (+20 1x xxxx xxxx); they are synthetic.
export const DRIVERS = [
  ['Mahmoud Abdel Rahman Saeed', '+20 100 734 2186', 'EG-PRO3-2014-518204', 'mahmoud.saeed'],
  ['Sayed Ibrahim El Sherbiny', '+20 101 468 9023', 'EG-PRO3-2012-430917', 'sayed.sherbiny'],
  ['Hany Fathy Abdel Aziz', '+20 102 257 6634', 'EG-PRO2-2016-602381', 'hany.abdelaziz'],
  ['Ashraf Mostafa Gaber', '+20 106 913 4470', 'EG-PRO3-2010-317745', 'ashraf.gaber'],
  ['Reda Mohamed Shehata', '+20 109 382 1157', 'EG-PRO2-2017-645120', 'reda.shehata'],
  ['Khaled Samir El Naggar', '+20 111 645 2098', 'EG-PRO3-2013-489562', 'khaled.naggar'],
  ['Walid Hassan Tolba', '+20 112 790 3341', 'EG-PRO2-2015-571036', 'walid.tolba'],
  ['Emad Gamal Zaki', '+20 114 238 7765', 'EG-PRO3-2011-362984', 'emad.zaki'],
  ['Ayman Fawzy Hegazy', '+20 115 506 1829', 'EG-PRO2-2018-688453', 'ayman.hegazy'],
  ['Tamer Adel Soliman', '+20 120 671 4492', 'EG-PRO2-2016-619870', 'tamer.soliman'],
  ['Mohamed Abdel Fattah Eid', '+20 122 384 5016', 'EG-PRO3-2009-298731', 'mohamed.eid'],
  ['Osama Ragab Metwally', '+20 127 913 6658', 'EG-PRO2-2019-701254', 'osama.metwally'],
  ['Hesham Nabil Darwish', '+20 128 452 0937', 'EG-PRO3-2014-526618', 'hesham.darwish'],
  ['Saber Lotfy Abou Zeid', '+20 155 819 2374', 'EG-PRO2-2017-652209', 'saber.abouzeid'], // spare driver, no bus
  ['Fathy Shawky Hamouda', '+20 150 276 8841', 'EG-PRO3-2008-271455', 'fathy.hamouda'], // inactive (retired): login refused
];
export const INACTIVE_DRIVER = 'EG-PRO3-2008-271455';

// [number, Egyptian plate (Arabic letters + digits), capacity, route code | null, driver license | null, status, status_note]
export const BUSES = [
  ['501', 'ق ط ب 4827', 40, 'MIU-01', 'EG-PRO3-2014-518204', 'waiting', null],
  ['502', 'ق ط ج 1593', 30, 'MIU-01', 'EG-PRO3-2012-430917', 'waiting', null],
  ['503', 'ق ص ر 2716', 40, 'MIU-02', 'EG-PRO2-2016-602381', 'waiting', null],
  ['504', 'ق س م 3348', 40, 'MIU-03', 'EG-PRO3-2010-317745', 'waiting', null],
  ['505', 'ق ع ن 5072', 30, 'MIU-04', 'EG-PRO2-2017-645120', 'waiting', null],
  ['506', 'ق ل و 6184', 25, 'MIU-05', 'EG-PRO3-2013-489562', 'waiting', null],
  ['507', 'ق ه د 7429', 40, 'MIU-05', 'EG-PRO2-2015-571036', 'waiting', null],
  ['508', 'ق ب ف 8051', 40, 'MIU-06', 'EG-PRO3-2011-362984', 'waiting', null],
  ['509', 'ق ج ي 9263', 30, 'MIU-07', 'EG-PRO2-2018-688453', 'waiting', null],
  ['510', 'ق ر ا 1047', 30, 'MIU-08', 'EG-PRO2-2016-619870', 'waiting', null],
  ['511', 'ق ن ط 2385', 40, 'MIU-03', 'EG-PRO3-2009-298731', 'waiting', null],
  [
    '512',
    'ق م س 3916',
    40,
    'MIU-06',
    'EG-PRO2-2019-701254',
    'out_of_service',
    'Maintenance: brake pads and rear axle service at the depot (seed data)',
  ],
  [
    '513',
    'ق و ع 4608',
    30,
    'MIU-02',
    'EG-PRO3-2014-526618',
    'out_of_service',
    'Air-conditioning compressor repair, back in service next week (seed data)',
  ],
  ['514', 'ق د ل 5730', 25, null, null, 'waiting', 'Reserve bus: no route or driver assigned (seed data)'],
];

// How many students each route gets. MIU-05 is deliberately larger than its 25-seat bus to test "bus full".
export const STUDENTS_PER_ROUTE = {
  'MIU-01': 18,
  'MIU-02': 14,
  'MIU-03': 14,
  'MIU-04': 8,
  'MIU-05': 27,
  'MIU-06': 14,
  'MIU-07': 10,
  'MIU-08': 9,
};
export const UNASSIGNED_STUDENTS = 8; // registered, no route yet ("pending" in the brief)
export const INACTIVE_STUDENTS = 4; // account deactivated ("cancelled" in the brief); they keep a route so the filter is tested

export const ADMINS = [
  ['dr.hanan.elsayed@miu.test', 'Dr. Hanan Mohamed El Sayed'],
  ['tarek.fouad@miu.test', 'Tarek Fouad Abdel Hamid'],
  ['rania.helmy@miu.test', 'Rania Helmy Mansour'],
];

export const MALE_FIRST = [
  'Ahmed',
  'Mohamed',
  'Omar',
  'Youssef',
  'Mahmoud',
  'Mostafa',
  'Ali',
  'Hassan',
  'Karim',
  'Amr',
  'Khaled',
  'Ziad',
  'Seif',
  'Abdelrahman',
  'Hamza',
  'Marwan',
  'Adham',
  'Yassin',
  'Moaz',
  'Tarek',
  'Islam',
  'Hossam',
  'Ibrahim',
  'Belal',
  'Nour El Din',
  'Fares',
  'Malek',
  'Anas',
];
export const FEMALE_FIRST = [
  'Mariam',
  'Nourhan',
  'Salma',
  'Habiba',
  'Farida',
  'Malak',
  'Jana',
  'Rawan',
  'Nada',
  'Yasmin',
  'Aya',
  'Menna',
  'Shahd',
  'Hana',
  'Laila',
  'Rana',
  'Reem',
  'Dina',
  'Sara',
  'Basmala',
  'Judy',
  'Logain',
  'Rahma',
  'Toqa',
  'Esraa',
  'Nadine',
  'Haya',
  'Lama',
];
export const FATHER = [
  'Mohamed',
  'Ahmed',
  'Mahmoud',
  'Khaled',
  'Amr',
  'Hany',
  'Tamer',
  'Sherif',
  'Ashraf',
  'Hesham',
  'Wael',
  'Ayman',
  'Tarek',
  'Osama',
  'Adel',
  'Sameh',
  'Yasser',
  'Emad',
  'Hazem',
  'Walid',
  'Essam',
  'Magdy',
  'Mostafa',
  'Ibrahim',
];
export const FAMILY = [
  'Hassan',
  'Ali',
  'Ibrahim',
  'Mostafa',
  'Adel',
  'El Sayed',
  'Abdel Aziz',
  'Fahmy',
  'Soliman',
  'Mansour',
  'Farouk',
  'Ramadan',
  'Gaber',
  'Shawky',
  'Kamel',
  'Nasr',
  'Lotfy',
  'Hamdy',
  'Zaki',
  'Salem',
  'Fouad',
  'Helmy',
  'Abdallah',
  'Saleh',
  'Hegazy',
  'Rashad',
  'El Masry',
  'Badawy',
  'Sabry',
  'Morsy',
];

/** Standard MIU slots, same as services/timetable.js (morning to campus, afternoon/evening back). */
export const TO_CAMPUS = ['07:15', '08:30', '10:00'];
export const FROM_CAMPUS = ['13:30', '15:05', '16:45', '18:15'];
export const DAYS = 'sun,mon,tue,wed,thu';
