import type * as t from '@babel/types';
import {
  chooseComponents,
  collectTypeDeclarations,
  normalisePropName,
  relatedScriptAsts,
  type CheckResult,
  type CodeCheck,
  type CodeFacts,
} from './code-checks';
import type { Ast } from './parse';

/**
 * Parity between a component's Figma properties and its code props, in
 * VALUES rather than names.
 *
 * CO9 asks whether each Figma property has a code counterpart, and stops
 * there. A `size` that exists on both sides passes even when Figma offers
 * `sm, md, lg, xl` and code accepts `sm, md, lg`. That is real drift and
 * nothing found it: a designer specs `xl`, the developer has no way to build
 * it, and the gap surfaces in review or never. These two checks close it.
 *
 * Neither re-reports what CO9 reports. A Figma property with no code
 * counterpart at all is CO9's finding; here it is simply not compared.
 */

type Literal = string | number | boolean;

/** What one code prop accepts and defaults to, as far as the source says. */
export interface CodePropShape {
  name: string;
  /** Closed set of accepted values (`'sm' | 'md'`), or null when the type is open or unreadable. */
  values: string[] | null;
  /** The prop is typed `boolean`. */
  boolean: boolean;
  /** Whether the type marks it optional (`size?:`). */
  optional: boolean;
  /** The declared default, or undefined when the source declares none. */
  defaultValue: Literal | undefined;
}

type Decls = ReturnType<typeof collectTypeDeclarations>;

/**
 * Top-level `const x = { ... }` objects, by name, from the entry file and its
 * related scripts. Many systems keep a component's allowed values and its
 * defaults in objects like these rather than in type unions:
 *
 *   export const buttonValues = { sizes: { sm: 'sm', md: 'md' } as const };
 *   size?: (typeof buttonValues.sizes)[keyof typeof buttonValues.sizes];
 *   const buttonDefaults = { size: buttonValues.sizes.md };
 */
type Consts = Map<string, t.ObjectExpression>;

function unwrapExpr(node: t.Node | null | undefined): t.Node | null | undefined {
  let n = node;
  while (
    n !== null &&
    n !== undefined &&
    (n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression' || n.type === 'ParenthesizedExpression')
  ) {
    n = n.expression;
  }
  return n;
}

function collectConstObjects(asts: readonly Ast[]): Consts {
  const out: Consts = new Map();
  for (const ast of asts) {
    for (const stmt of ast.program.body) {
      const decl = stmt.type === 'ExportNamedDeclaration' && stmt.declaration ? stmt.declaration : stmt;
      if (decl.type !== 'VariableDeclaration' || decl.kind !== 'const') continue;
      for (const d of decl.declarations) {
        const init = unwrapExpr(d.init);
        if (d.id.type === 'Identifier' && init?.type === 'ObjectExpression') out.set(d.id.name, init);
      }
    }
  }
  return out;
}

/** `a.b.c` as ['a', 'b', 'c'], from an expression or a `typeof` query; null for anything else. */
function memberPath(node: t.Node | null | undefined): string[] | null {
  const n = unwrapExpr(node);
  if (n === null || n === undefined) return null;
  if (n.type === 'Identifier') return [n.name];
  if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') {
    const head = memberPath(n.object);
    return head === null ? null : [...head, n.property.name];
  }
  if (n.type === 'TSQualifiedName') {
    const head = memberPath(n.left);
    return head === null ? null : [...head, n.right.name];
  }
  return null;
}

/** Follow a path through const objects to the value at its end. */
function resolvePath(pathParts: readonly string[], consts: Consts, depth = 0): t.Node | null {
  if (depth > 8 || pathParts.length === 0) return null;
  let node: t.Node | null | undefined = consts.get(pathParts[0]);
  for (const key of pathParts.slice(1)) {
    node = unwrapExpr(node);
    if (node?.type !== 'ObjectExpression') return null;
    const prop: t.ObjectProperty | undefined = node.properties.find(
      (p): p is t.ObjectProperty =>
        p.type === 'ObjectProperty' &&
        ((p.key.type === 'Identifier' && p.key.name === key) || (p.key.type === 'StringLiteral' && p.key.value === key)),
    );
    if (prop === undefined) return null;
    node = prop.value;
  }
  node = unwrapExpr(node);
  if (node === null || node === undefined) return null;
  // A value that points at another const object: `size: buttonValues.sizes.md`.
  const further = memberPath(node);
  if (further !== null && further.length > 1 && consts.has(further[0])) return resolvePath(further, consts, depth + 1);
  return node;
}

/**
 * The closed set of literal values a type admits, or null when it admits
 * anything else. `undefined` and `null` are skipped, since an optional prop
 * is still closed; `string`, a template type or an unresolvable reference
 * makes the set open, and an open set has nothing to compare.
 */
function literalValues(
  type: t.TSType | null | undefined,
  decls: Decls,
  seen: Set<string>,
  consts: Consts = new Map(),
): string[] | null {
  if (type === null || type === undefined) return null;
  switch (type.type) {
    case 'TSLiteralType': {
      const lit = type.literal;
      if (lit.type === 'StringLiteral') return [lit.value];
      if (lit.type === 'NumericLiteral') return [String(lit.value)];
      return null;
    }
    case 'TSUnionType': {
      const out: string[] = [];
      for (const member of type.types) {
        if (member.type === 'TSUndefinedKeyword' || member.type === 'TSNullKeyword') continue;
        const values = literalValues(member, decls, seen, consts);
        if (values === null) return null;
        out.push(...values);
      }
      return out.length === 0 ? null : out;
    }
    case 'TSParenthesizedType':
      return literalValues(type.typeAnnotation, decls, seen, consts);
    case 'TSIndexedAccessType': {
      // `(typeof x.sizes)[keyof typeof x.sizes]`: every value of a const object.
      let objectType: t.TSType = type.objectType;
      while (objectType.type === 'TSParenthesizedType') objectType = objectType.typeAnnotation;
      const index = type.indexType;
      if (
        objectType.type !== 'TSTypeQuery' ||
        index.type !== 'TSTypeOperator' ||
        index.operator !== 'keyof' ||
        index.typeAnnotation?.type !== 'TSTypeQuery'
      ) {
        return null;
      }
      const of = memberPath(objectType.exprName);
      const keys = memberPath(index.typeAnnotation.exprName);
      if (of === null || keys === null || of.join('.') !== keys.join('.')) return null;
      const obj = resolvePath(of, consts);
      if (obj?.type !== 'ObjectExpression') return null;
      const out: string[] = [];
      for (const p of obj.properties) {
        if (p.type !== 'ObjectProperty') return null;
        const v = unwrapExpr(p.value);
        if (v?.type === 'StringLiteral') out.push(v.value);
        else if (v?.type === 'NumericLiteral') out.push(String(v.value));
        else return null;
      }
      return out.length === 0 ? null : out;
    }
    case 'TSTypeReference': {
      if (type.typeName.type !== 'Identifier') return null;
      const name = type.typeName.name;
      if (seen.has(name)) return null;
      const decl = decls.get(name);
      if (decl === undefined || decl.type !== 'TSTypeAliasDeclaration') return null;
      return literalValues(decl.typeAnnotation, decls, new Set([...seen, name]), consts);
    }
    default:
      return null;
  }
}

function isBooleanType(type: t.TSType | null | undefined): boolean {
  if (type === null || type === undefined) return false;
  if (type.type === 'TSBooleanKeyword') return true;
  if (type.type === 'TSUnionType') {
    return type.types.every(
      (m) =>
        m.type === 'TSBooleanKeyword' ||
        m.type === 'TSUndefinedKeyword' ||
        (m.type === 'TSLiteralType' && m.literal.type === 'BooleanLiteral'),
    );
  }
  return false;
}

/** Property signatures reachable from a props type, following local declarations. */
function collectMembers(
  type: t.TSType | t.TSTypeAnnotation | t.TSTypeParameterInstantiation | null | undefined,
  decls: Decls,
  out: Map<string, t.TSPropertySignature>,
  seen: Set<string>,
): void {
  if (type === null || type === undefined) return;
  switch (type.type) {
    case 'TSTypeAnnotation':
      collectMembers(type.typeAnnotation, decls, out, seen);
      return;
    case 'TSTypeParameterInstantiation':
      for (const p of type.params) collectMembers(p, decls, out, seen);
      return;
    case 'TSTypeLiteral':
      addSignatures(type.members, out);
      return;
    case 'TSIntersectionType':
    case 'TSUnionType':
      for (const m of type.types) collectMembers(m, decls, out, seen);
      return;
    case 'TSParenthesizedType':
      collectMembers(type.typeAnnotation, decls, out, seen);
      return;
    case 'TSTypeReference':
      if (type.typeName.type === 'Identifier') collectNamed(type.typeName.name, decls, out, seen);
      collectMembers(type.typeParameters, decls, out, seen);
      return;
    default:
      return;
  }
}

function addSignatures(members: t.TSTypeElement[], out: Map<string, t.TSPropertySignature>): void {
  for (const m of members) {
    if (m.type === 'TSPropertySignature' && m.key.type === 'Identifier' && !out.has(m.key.name)) {
      out.set(m.key.name, m);
    }
  }
}

function collectNamed(name: string, decls: Decls, out: Map<string, t.TSPropertySignature>, seen: Set<string>): void {
  if (seen.has(name)) return;
  seen.add(name);
  const decl = decls.get(name);
  if (decl === undefined) return;
  if (decl.type === 'TSInterfaceDeclaration') {
    addSignatures(decl.body.body, out);
    for (const parent of decl.extends ?? []) {
      if (parent.expression.type === 'Identifier') collectNamed(parent.expression.name, decls, out, seen);
    }
  } else {
    collectMembers(decl.typeAnnotation, decls, out, seen);
  }
}

function literalOf(node: t.Node | null | undefined, consts: Consts = new Map()): Literal | undefined {
  if (node === null || node === undefined) return undefined;
  if (node.type === 'MemberExpression') {
    // `size = buttonDefaults.size`, where the const object holds the literal.
    const p = memberPath(node);
    const resolved = p === null ? null : resolvePath(p, consts);
    return resolved === null || resolved.type === 'MemberExpression' ? undefined : literalOf(resolved);
  }
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'NumericLiteral') return node.value;
  if (node.type === 'BooleanLiteral') return node.value;
  return undefined;
}

/** `Button.defaultProps = { size: 'md' }` at the top level of the file. */
function defaultPropsFor(ast: Ast, componentName: string): Map<string, Literal> {
  const out = new Map<string, Literal>();
  for (const stmt of ast.program.body) {
    if (stmt.type !== 'ExpressionStatement') continue;
    const e = stmt.expression;
    if (
      e.type === 'AssignmentExpression' &&
      e.left.type === 'MemberExpression' &&
      e.left.object.type === 'Identifier' &&
      e.left.object.name === componentName &&
      e.left.property.type === 'Identifier' &&
      e.left.property.name === 'defaultProps' &&
      e.right.type === 'ObjectExpression'
    ) {
      for (const p of e.right.properties) {
        if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier') continue;
        const value = literalOf(p.value);
        if (value !== undefined) out.set(p.key.name, value);
      }
    }
  }
  return out;
}

/**
 * Every prop the mapped component declares, with its accepted values and
 * default. The same component choice and the same props sources as CO9: the
 * first parameter's annotation, the wrapper's type arguments, and the
 * conventional `<Name>Props`.
 */
export function collectCodePropShapes(
  ast: Ast,
  componentName: string,
  extra: readonly Ast[] = [],
): Map<string, CodePropShape> {
  const decls = collectTypeDeclarations(ast, extra);
  const consts = collectConstObjects([...extra, ast]);
  const shapes = new Map<string, CodePropShape>();
  for (const c of chooseComponents(ast, componentName)) {
    const members = new Map<string, t.TSPropertySignature>();
    const seen = new Set<string>();
    const defaults = new Map<string, Literal>(defaultPropsFor(ast, c.name));

    const first = c.fn.params[0];
    if (first !== undefined) {
      const target = first.type === 'AssignmentPattern' ? first.left : first;
      if (target.type === 'ObjectPattern' || target.type === 'Identifier') {
        collectMembers(target.typeAnnotation as t.TSTypeAnnotation | null | undefined, decls, members, seen);
      }
      if (target.type === 'ObjectPattern') {
        for (const p of target.properties) {
          if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier') continue;
          if (p.value.type === 'AssignmentPattern') {
            const value = literalOf(p.value.right, consts);
            if (value !== undefined) defaults.set(p.key.name, value);
          }
        }
      }
    }
    for (const hint of c.typeHints) collectMembers(hint, decls, members, seen);
    collectNamed(`${c.name}Props`, decls, members, seen);

    for (const [name, sig] of members) {
      const type = sig.typeAnnotation?.typeAnnotation;
      shapes.set(name, {
        name,
        values: literalValues(type, decls, new Set(), consts),
        boolean: isBooleanType(type),
        optional: sig.optional === true,
        defaultValue: defaults.get(name),
      });
    }
  }
  return shapes;
}

/** One Figma property definition, read defensively: the API's shapes are loose. */
interface FigmaProp {
  key: string;
  type: string | null;
  options: string[] | null;
  defaultValue: Literal | undefined;
}

function figmaProps(defs: Record<string, unknown>): FigmaProp[] {
  return Object.entries(defs).map(([key, def]) => {
    const d = (typeof def === 'object' && def !== null ? def : {}) as Record<string, unknown>;
    const opts = Array.isArray(d.variantOptions)
      ? d.variantOptions.filter((x): x is string => typeof x === 'string')
      : null;
    const dv = d.defaultValue;
    return {
      key,
      type: typeof d.type === 'string' ? d.type : null,
      options: opts,
      defaultValue: typeof dv === 'string' || typeof dv === 'boolean' || typeof dv === 'number' ? dv : undefined,
    };
  });
}

/**
 * Compare a value across the two sides: case-insensitive, punctuation
 * ignored, so `Large`/`large` and `x-large`/`xLarge` agree. Never more than
 * that — `lg` does not match `large`. A value only matches a value.
 */
function norm(value: Literal): string {
  return String(value).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

/** Display a Figma key without the `#1:2` suffix Figma adds. */
function display(key: string): string {
  return key.split('#')[0];
}

/** Pairs of a Figma property and the code prop it maps to, by CO9's rule. */
function paired(facts: CodeFacts): { figma: FigmaProp; code: CodePropShape }[] | null {
  const defs = facts.figmaPropertyDefinitions;
  if (defs === null || defs === undefined) return null;
  const shapes = collectCodePropShapes(facts.ast, facts.componentName, relatedScriptAsts(facts.related));
  const byNorm = new Map<string, CodePropShape>();
  for (const s of shapes.values()) byNorm.set(normalisePropName(s.name), s);
  const out: { figma: FigmaProp; code: CodePropShape }[] = [];
  for (const figma of figmaProps(defs)) {
    const code = byNorm.get(normalisePropName(figma.key));
    if (code !== undefined) out.push({ figma, code });
  }
  return out;
}

const BOOLEAN_OPTIONS = new Set(['true', 'false', 'on', 'off', 'yes', 'no']);

/**
 * CO14 — a Figma variant offers the same values as the code prop it maps to.
 *
 * A Figma variant whose options are `True` / `False` and a code prop typed
 * `boolean` agree: that is how Figma spells a boolean variant. A code prop
 * whose type is open (`string`) or not readable has nothing to compare and
 * sits out, as does a Figma property with no code counterpart (CO9's
 * finding, not this one's).
 */
export function checkVariantValues(facts: CodeFacts): CheckResult {
  const pairs = paired(facts);
  if (pairs === null) return { answer: 'N/A', evidence: 'no Figma node resolved for this component' };

  const compared: string[] = [];
  const mismatches: string[] = [];
  for (const { figma, code } of pairs) {
    if (figma.type !== 'VARIANT' || figma.options === null || figma.options.length === 0) continue;
    const figmaNorm = figma.options.map(norm);
    if (code.boolean && figmaNorm.every((o) => BOOLEAN_OPTIONS.has(o))) {
      compared.push(display(figma.key));
      continue;
    }
    if (code.values === null) continue;
    compared.push(display(figma.key));
    const codeNorm = code.values.map(norm);
    const onlyFigma = figma.options.filter((o) => !codeNorm.includes(norm(o)));
    const onlyCode = code.values.filter((v) => !figmaNorm.includes(norm(v)));
    if (onlyFigma.length === 0 && onlyCode.length === 0) continue;
    const parts: string[] = [];
    if (onlyFigma.length > 0) parts.push(`Figma has ${onlyFigma.join(', ')} that code does not accept`);
    if (onlyCode.length > 0) parts.push(`code accepts ${onlyCode.join(', ')} that Figma does not offer`);
    mismatches.push(`${display(figma.key)}: ${parts.join('; ')}`);
  }

  if (compared.length === 0) {
    return {
      answer: 'N/A',
      evidence: 'no Figma variant property maps to a code prop with a closed set of values',
    };
  }
  if (mismatches.length > 0) {
    return {
      answer: 'No',
      evidence: `${mismatches.length} of ${compared.length} variant propert(ies) disagree — ${mismatches.join(' | ')}`,
    };
  }
  return {
    answer: 'Yes',
    evidence: `all ${compared.length} variant propert(ies) offer the same values in Figma and code: ${compared.join(', ')}`,
  };
}

/**
 * CO15 — a component opens in the same state in Figma and in code.
 *
 * Only `VARIANT` and `BOOLEAN` properties are compared. A `TEXT` property's
 * default is placeholder content — "Button label" — not a state, and code
 * rarely defaults its label at all, so comparing them would flag nearly
 * every component for something that is not drift.
 *
 * A boolean prop with no declared default is `false`, because that is what
 * an absent boolean is. A variant prop with no declared default has no
 * comparable value — the component may fall back internally, and guessing
 * which would be inventing the answer — so it sits out.
 */
export function checkDefaultValues(facts: CodeFacts): CheckResult {
  const pairs = paired(facts);
  if (pairs === null) return { answer: 'N/A', evidence: 'no Figma node resolved for this component' };

  const compared: string[] = [];
  const mismatches: string[] = [];
  for (const { figma, code } of pairs) {
    if (figma.defaultValue === undefined) continue;
    let codeDefault: Literal | undefined = code.defaultValue;
    if (figma.type === 'BOOLEAN') {
      if (!code.boolean && typeof codeDefault !== 'boolean') continue;
      if (codeDefault === undefined) codeDefault = false;
    } else if (figma.type === 'VARIANT') {
      if (codeDefault === undefined) continue;
    } else {
      continue;
    }
    compared.push(display(figma.key));
    if (norm(figma.defaultValue) !== norm(codeDefault)) {
      const implied = code.defaultValue === undefined ? ' (no default declared, so false)' : '';
      mismatches.push(
        `${display(figma.key)}: Figma defaults to ${String(figma.defaultValue)}, code to ${String(codeDefault)}${implied}`,
      );
    }
  }

  if (compared.length === 0) {
    return {
      answer: 'N/A',
      evidence: 'no Figma variant or boolean property maps to a code prop with a declared default',
    };
  }
  if (mismatches.length > 0) {
    return {
      answer: 'No',
      evidence: `${mismatches.length} of ${compared.length} default(s) disagree — ${mismatches.join(' | ')}`,
    };
  }
  return {
    answer: 'Yes',
    evidence: `all ${compared.length} compared default(s) agree in Figma and code: ${compared.join(', ')}`,
  };
}

export const PARITY_CHECKS: Record<string, CodeCheck> = {
  'code.figma-variant-values': checkVariantValues,
  'code.figma-default-values': checkDefaultValues,
};
