'use strict';

// В именах серверов флаг обычно приходит эмодзи. Windows 7 эмодзи-флаги не
// рисует вовсе, поэтому вынимаем код страны из имени и показываем SVG.

const COUNTRY_WORDS = {
  AE: ['оаэ', 'эмират', 'дубай', 'emirates', 'uae', 'dubai'],
  AM: ['армени', 'ереван', 'armenia', 'yerevan'],
  AR: ['аргентин', 'argentina'],
  AT: ['австри', 'austria', 'vienna'],
  AU: ['австрали', 'australia', 'sydney'],
  AZ: ['азербайджан', 'azerbaijan', 'baku'],
  BE: ['бельги', 'belgium', 'brussels'],
  BG: ['болгари', 'bulgaria', 'sofia'],
  BR: ['бразили', 'brazil'],
  BY: ['беларус', 'белорус', 'минск', 'belarus', 'minsk'],
  CA: ['канад', 'canada', 'toronto'],
  CH: ['швейцари', 'switzerland', 'zurich'],
  CY: ['кипр', 'cyprus'],
  CZ: ['чехи', 'праг', 'czech', 'prague'],
  DE: ['германи', 'франкфурт', 'берлин', 'germany', 'frankfurt', 'berlin', 'nuremberg'],
  DK: ['дани', 'denmark'],
  EE: ['эстони', 'таллин', 'estonia', 'tallinn'],
  ES: ['испани', 'мадрид', 'spain', 'madrid'],
  FI: ['финлянди', 'хельсинки', 'finland', 'helsinki'],
  FR: ['франци', 'париж', 'france', 'paris', 'marseille'],
  GB: ['британи', 'англи', 'лондон', 'united kingdom', 'england', 'london'],
  GE: ['грузи', 'тбилиси', 'tbilisi'],
  GR: ['греци', 'greece', 'athens'],
  HK: ['гонконг', 'hong kong', 'hongkong'],
  HU: ['венгри', 'hungary', 'budapest'],
  ID: ['индонези', 'indonesia'],
  IE: ['ирланди', 'ireland', 'dublin'],
  IL: ['израил', 'israel'],
  IN: ['индия', 'india', 'mumbai'],
  IS: ['исланди', 'iceland'],
  IT: ['итали', 'милан', 'italy', 'milan'],
  JP: ['япони', 'токио', 'japan', 'tokyo'],
  KR: ['коре', 'сеул', 'korea', 'seoul'],
  KZ: ['казахстан', 'алматы', 'kazakhstan', 'almaty'],
  LT: ['литв', 'lithuania', 'vilnius'],
  LU: ['люксембург', 'luxembourg'],
  LV: ['латви', 'рига', 'latvia', 'riga'],
  MD: ['молдов', 'moldova'],
  NL: ['нидерланд', 'голланди', 'амстердам', 'netherlands', 'holland', 'amsterdam'],
  NO: ['норвеги', 'norway', 'oslo'],
  PL: ['польш', 'варшав', 'poland', 'warsaw'],
  PT: ['португали', 'portugal', 'lisbon'],
  RO: ['румыни', 'romania'],
  RS: ['серби', 'белград', 'serbia', 'belgrade'],
  RU: ['росси', 'москв', 'петербург', 'russia', 'moscow'],
  SE: ['швеци', 'стокгольм', 'sweden', 'stockholm'],
  SG: ['сингапур', 'singapore'],
  SK: ['словаки', 'slovakia'],
  TR: ['турци', 'стамбул', 'turkey', 'turkiye', 'istanbul'],
  TW: ['тайван', 'taiwan'],
  UA: ['украин', 'киев', 'ukraine', 'kyiv'],
  US: ['сша', 'америк', 'united states', 'usa', 'new york', 'los angeles', 'miami'],
  VN: ['вьетнам', 'vietnam'],
};

const FLAG = /([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/u;

function guessCountry(text) {
  const low = ` ${text.toLowerCase()} `;
  for (const [code, words] of Object.entries(COUNTRY_WORDS)) {
    if (words.some((w) => low.includes(w))) return code;
  }
  // «DE-1», «[NL] fast»: код должен стоять отдельным словом заглавными.
  const m = text.match(/(?:^|[^A-Za-z])([A-Z]{2})(?![A-Za-z])/);
  if (m) {
    const code = m[1] === 'UK' ? 'GB' : m[1];
    if (COUNTRY_WORDS[code]) return code;
  }
  return null;
}

function splitName(raw) {
  const text = String(raw || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const m = text.match(FLAG);
  if (!m) return { country: guessCountry(text), name: text };
  const country = [m[1], m[2]]
    .map((c) => String.fromCharCode(c.codePointAt(0) - 0x1f1e6 + 65))
    .join('');
  const name = text.replace(m[0], ' ').replace(/\s+/g, ' ').replace(/^[\s|·•:,-]+/, '').trim();
  return { country, name: name || country };
}

module.exports = { splitName, guessCountry };
