export const scales: Record<string, number> = {
  千: 3,
  万: 4,
  百万: 6,
  千万: 7,
  亿: 8,
  十亿: 9,
  百亿: 10,
  千亿: 11,
  万亿: 12,
  thousand: 3,
  million: 6,
  billion: 9,
  trillion: 12,
};
// Match exact decimal values in the same denomination, without floating-point
// rounding or an implicit exchange rate. An unqualified "$" is not "USD".
export function amountKey(value: string, unit: string, shift: number) {
  const [integer, fraction = ''] = value.replace(/[,+-]/g, '').split('.');
  const digits = (integer + fraction).replace(/^0+/, '');
  const coefficient = digits.replace(/0+$/, '');
  const exponent = shift - fraction.length + digits.length - coefficient.length;
  return (
    unit +
    ':' +
    (value.startsWith('-') ? '-' : '') +
    (coefficient ? coefficient + 'e' + exponent : '0')
  );
}

// Use separate W and Wh dimensions. Preserve the case of SI prefixes:
// 1 mW is a milliwatt, while 1 MW is a megawatt.
const electricalPrefix: Record<string, number> = {
  k: 3,
  K: 3,
  M: 6,
  m: -3,
  G: 9,
  T: 12,
  千: 3,
  兆: 6,
  吉: 9,
  太: 12,
  度: 3,
};
export const electrical = String.raw`(?:[kmgt]?W(?:[·⋅ ]?h)?(?![a-z])|(?:千|兆|吉|太)?瓦(?:小时|[·⋅]?时)?(?!小?时)|度电|(?<=[万亿])度)(?![·⋅]|[ \t]*/[a-z\u3400-\u9fff])`;
export const scalePattern =
  '万亿|千亿|百亿|十亿|亿|千万|百万|万|千|trillion|billion|million|thousand';
export const electricalUnit = new RegExp(
  `^(${scalePattern})?(${electrical})$`,
  'i',
);

export function energyKey(value: string, label?: string) {
  const match = label?.match(electricalUnit);
  if (!match) return;
  const [, scale = '', suffix] = match;
  const unit = /h$|时$|度电?$/i.test(suffix) ? 'Wh' : 'W';
  const prefix =
    electricalPrefix[suffix[0]] ??
    electricalPrefix[suffix[0].toUpperCase()] ??
    0;
  return amountKey(value, unit, (scales[scale.toLowerCase()] ?? 0) + prefix);
}
