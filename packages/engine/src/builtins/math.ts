import { pFloat, pInt, pList, pNum, pStr, toInt, toNumber, toStringVal, type PeblValue } from '../runtime/value.js';
import type { BuiltinMeta } from './types.js';

function randNormal(rng: () => number, mean: number, sd: number): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return mean + z * sd;
}

function mapUnary(v: PeblValue, fn: (x: PeblValue) => PeblValue): PeblValue {
  if (v.kind === 'list') return pList(v.items.map((item) => mapUnary(item, fn)));
  return fn(v);
}

function m(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
): BuiltinMeta {
  return { name, namespace: 'PEBLMath', category: 'Math & RNG', minArgs, maxArgs, status: 'implemented', signature, doc, fn };
}

export const MATH_BUILTINS: BuiltinMeta[] = [
  m('LOG10', 1, 1, 'Log10(x)', 'Base-10 logarithm of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.log10(toNumber(v)))),
  ),
  m('LOG2', 1, 1, 'Log2(x)', 'Base-2 logarithm of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.log2(toNumber(v)))),
  ),
  m('LN', 1, 1, 'Ln(x)', 'Natural logarithm of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.log(toNumber(v)))),
  ),
  m('LOGN', 2, 2, 'LogN(x, base)', 'Logarithm of x with given base.', ([x, b]) =>
    pFloat(Math.log(toNumber(x)) / Math.log(toNumber(b))),
  ),
  m('EXP', 1, 1, 'Exp(x)', 'Returns e^x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.exp(toNumber(v)))),
  ),
  m('POW', 2, 2, 'Pow(x, y)', 'Returns x raised to power y.', ([x, y]) =>
    pFloat(Math.pow(toNumber(x), toNumber(y))),
  ),
  m('SQRT', 1, 1, 'Sqrt(x)', 'Square root of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.sqrt(toNumber(v)))),
  ),
  m('NTHROOT', 2, 2, 'NthRoot(x, n)', 'Nth root of x.', ([x, n]) =>
    pFloat(Math.pow(toNumber(x), 1 / toNumber(n))),
  ),
  m('TAN', 1, 1, 'Tan(rad)', 'Tangent of angle in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.tan(toNumber(v)))),
  ),
  m('SIN', 1, 1, 'Sin(rad)', 'Sine of angle in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.sin(toNumber(v)))),
  ),
  m('COS', 1, 1, 'Cos(rad)', 'Cosine of angle in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.cos(toNumber(v)))),
  ),
  m('ATAN', 1, 1, 'ATan(x)', 'Arctangent of x in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.atan(toNumber(v)))),
  ),
  m('ASIN', 1, 1, 'ASin(x)', 'Arcsine of x in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.asin(toNumber(v)))),
  ),
  m('ACOS', 1, 1, 'ACos(x)', 'Arccosine of x in radians.', ([x]) =>
    mapUnary(x, (v) => pFloat(Math.acos(toNumber(v)))),
  ),
  m('DEGTORAD', 1, 1, 'DegToRad(deg)', 'Converts degrees to radians.', ([x]) =>
    mapUnary(x, (v) => pFloat((toNumber(v) * Math.PI) / 180)),
  ),
  m('RADTODEG', 1, 1, 'RadToDeg(rad)', 'Converts radians to degrees.', ([x]) =>
    mapUnary(x, (v) => pFloat((toNumber(v) * 180) / Math.PI)),
  ),
  m('ROUND', 1, 2, 'Round(x, digits:0)', 'Rounds x to integer or specified decimal places (vectorized over lists).', (args) => {
    const digits = args.length >= 2 ? Math.max(0, toInt(args[1])) : null;
    return mapUnary(args[0], (v) => {
      const val = toNumber(v);
      if (digits !== null) {
        const f = Math.pow(10, digits);
        const res = Math.round(val * f) / f;
        return digits === 0 ? pInt(res) : pFloat(res);
      }
      return pInt(Math.round(val));
    });
  }),
  m('FLOOR', 1, 1, 'Floor(x)', 'Largest integer <= x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pInt(Math.floor(toNumber(v)))),
  ),
  m('CEILING', 1, 1, 'Ceiling(x)', 'Smallest integer >= x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pInt(Math.ceil(toNumber(v)))),
  ),
  m('ABSFLOOR', 1, 1, 'AbsFloor(x)', 'Truncates x toward zero (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pInt(Math.trunc(toNumber(v)))),
  ),
  m('MOD', 2, 2, 'Mod(a, b)', 'Non-negative modulo matching upstream PEBL (Mod(-1, 5) == 4).', ([a, b]) => {
    const nb = Math.trunc(toNumber(b));
    if (nb === 0) return pInt(0);
    const na = Math.trunc(toNumber(a));
    return pInt(((na % nb) + nb) % nb);
  }),
  m('DIV', 2, 2, 'Div(a, b)', 'Integer quotient of a / b.', ([a, b]) => {
    const nb = toNumber(b);
    if (nb === 0) return pInt(0);
    return pInt(Math.trunc(toNumber(a) / nb));
  }),
  m('TOINTEGER', 1, 1, 'ToInteger(x)', 'Converts value to integer (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pInt(toInt(v))),
  ),
  m('TOFLOAT', 1, 1, 'ToFloat(x)', 'Converts value to floating-point number (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pFloat(toNumber(v))),
  ),
  m('TONUMBER', 1, 1, 'ToNumber(x)', 'Converts string or value to number (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pNum(toNumber(v))),
  ),
  m('TOSTRING', 1, 1, 'ToString(x)', 'Converts value to string (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => pStr(toStringVal(v))),
  ),
  m('SIGN', 1, 1, 'Sign(x)', 'Returns -1, 0, or 1 indicating sign of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => {
      const n = toNumber(v);
      return pInt(n > 0 ? 1 : n < 0 ? -1 : 0);
    }),
  ),
  m('ABS', 1, 1, 'Abs(x)', 'Absolute value of x (vectorized over lists).', ([x]) =>
    mapUnary(x, (v) => (v.kind === 'int' ? pInt(Math.abs(v.value)) : pFloat(Math.abs(toNumber(v))))),
  ),
  m('RANDOMIZETIMER', 0, 0, 'RandomizeTimer()', 'Reseeds RNG from current high-res clock.', (_args, ctx) => {
    const seed = (Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0;
    ctx.rng.seed(seed);
    return pInt(seed);
  }),
  m('SEEDRNG', 1, 1, 'SeedRNG(seed)', 'Seeds RNG with a deterministic integer.', ([s], ctx) => {
    ctx.rng.seed(toInt(s));
    return pInt(1);
  }),
  m('RANDOM', 0, 0, 'Random()', 'Uniform random float in [0, 1).', (_args, ctx) => pFloat(ctx.rng.next())),
  m('RANDOMDISCRETE', 1, 1, 'RandomDiscrete(n)', 'Random integer uniformly in 1..n.', ([n], ctx) => {
    const max = Math.max(1, toInt(n));
    return pInt(Math.floor(ctx.rng.next() * max) + 1);
  }),
  m('RANDOMUNIFORM', 1, 1, 'RandomUniform(max)', 'Random float uniformly in [0, max).', ([max], ctx) =>
    pFloat(ctx.rng.next() * toNumber(max)),
  ),
  m('RANDOMNORMAL', 2, 2, 'RandomNormal(mean, sd)', 'Random draw from Normal(mean, sd).', ([mean, sd], ctx) =>
    pFloat(randNormal(() => ctx.rng.next(), toNumber(mean), toNumber(sd))),
  ),
  m('RANDOMEXPONENTIAL', 1, 1, 'RandomExponential(mean)', 'Random draw from Exponential distribution.', ([mean], ctx) => {
    const u = Math.max(1e-12, ctx.rng.next());
    return pFloat(-Math.log(u) * toNumber(mean));
  }),
  m('RANDOMLOGISTIC', 1, 1, 'RandomLogistic(scale)', 'Random draw from Logistic distribution.', ([scale], ctx) => {
    const u = Math.min(1 - 1e-12, Math.max(1e-12, ctx.rng.next()));
    return pFloat(Math.log(u / (1 - u)) * toNumber(scale));
  }),
  m('RANDOMLOGNORMAL', 2, 2, 'RandomLogNormal(mean, sd)', 'Random draw from LogNormal distribution.', ([mean, sd], ctx) =>
    pFloat(Math.exp(randNormal(() => ctx.rng.next(), toNumber(mean), toNumber(sd)))),
  ),
  m('RANDOMBINOMIAL', 2, 2, 'RandomBinomial(p, n)', 'Random draw from Binomial(p, n).', ([p, n], ctx) => {
    const prob = toNumber(p);
    const trials = Math.max(0, toInt(n));
    let count = 0;
    for (let i = 0; i < trials; i++) {
      if (ctx.rng.next() < prob) count++;
    }
    return pInt(count);
  }),
  m('RANDOMBERNOULLI', 1, 1, 'RandomBernoulli(p)', 'Returns 1 with probability p, else 0.', ([p], ctx) =>
    pInt(ctx.rng.next() < toNumber(p) ? 1 : 0),
  ),
];
