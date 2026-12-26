import {
  all,
  create,
  type MathNode,
  type BigNumber,
  type MathJsInstance,
} from 'mathjs';

export const scalarFunctions = [
  'abs',
  'sqrt',
  'cbrt',
  'exp',
  'log',
  'log10',
  'log2',
  'pow',
  'mod',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'floor',
  'ceil',
  'round',
  'min',
  'max',
  'sum',
  'mean',
] as const;
const allowed = new Set<string>([
  'add',
  'subtract',
  'unaryMinus',
  'unaryPlus',
  'multiply',
  'divide',
  ...scalarFunctions,
]);
let calculator: MathJsInstance | undefined;

// Only invoke named scalar operations. Never compile a model-provided program
// or coerce an intermediate non-real result into a displayable number.
export function scalarResult(expression: string): string {
  const invalid = () => new Error('Invalid scalar calculation');
  if (
    typeof expression !== 'string' ||
    !expression.trim() ||
    expression.length > 512
  )
    throw invalid();
  const math = (calculator ??= create(all, {
    number: 'BigNumber',
    precision: 64,
  }));
  let remaining = 128;
  function finite(value: unknown): BigNumber {
    if (
      !math.isBigNumber(value) ||
      !value.isFinite() ||
      Math.abs(value.e) > 10000
    )
      throw invalid();
    return value;
  }
  function visit(node: MathNode, depth = 0): BigNumber {
    if (--remaining < 0 || depth > 32) throw invalid();
    if (math.isParenthesisNode(node)) return visit(node.content, depth + 1);
    if (math.isConstantNode(node)) {
      // mathjs inserts the native number 100 when expanding a percentage.
      return finite(
        typeof node.value === 'number'
          ? math.bignumber(node.value)
          : node.value,
      );
    }
    if (math.isSymbolNode(node) && (node.name === 'pi' || node.name === 'e'))
      return finite(math[node.name]);
    if (!math.isOperatorNode(node) && !math.isFunctionNode(node))
      throw invalid();
    const fn = math.isOperatorNode(node)
      ? node.fn
      : math.isSymbolNode(node.fn)
        ? node.fn.name
        : '';
    if (!allowed.has(fn)) throw invalid();
    const args = node.args.map((arg) => visit(arg, depth + 1));
    if (
      (fn === 'mod' && args[1]?.isZero()) ||
      (fn === 'pow' && args[1]?.abs().gt(10000)) ||
      (fn === 'exp' && args[0]?.abs().gt(10000)) ||
      (['round', 'floor', 'ceil'].includes(fn) && args[1]?.abs().gt(64))
    )
      throw invalid();
    const operation = math[fn as keyof MathJsInstance] as (
      ...args: BigNumber[]
    ) => unknown;
    return finite(operation(...args));
  }
  try {
    // Retain precision in both the model context and the browser, including
    // sub-mill values and integers that would round on a JSON number boundary.
    return visit(math.parse(expression)).toString();
  } catch {
    throw invalid();
  }
}
