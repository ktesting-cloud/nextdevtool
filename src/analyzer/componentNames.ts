interface AstNode {
  type: string;
  [key: string]: unknown;
}

export interface ComponentNames {
  /** Exported components in source order. */
  names: string[];
  /** Name behind the default export, when it has one. */
  defaultName?: string;
}

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9$]*$/;
/** Calls that return a component. Others count only when a function they receive renders JSX. */
const COMPONENT_WRAPPER = /^(?:memo|forwardRef|lazy|dynamic|styled|observer|assign|with[A-Z]\w*|create\w*(?:Icon|Component))$/;

function isNode(value: unknown): value is AstNode {
  return Boolean(value) && typeof value === 'object' && typeof (value as AstNode).type === 'string';
}

function child(node: AstNode | undefined, key: string): AstNode | undefined {
  const value = node?.[key];
  return isNode(value) ? value : undefined;
}

function unwrap(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (current && /^(?:TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|TSInstantiationExpression|TSTypeAssertion|ParenthesizedExpression)$/.test(current.type)) {
    current = child(current, 'expression');
  }
  return current;
}

function identifier(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' && typeof node.name === 'string' ? node.name : undefined;
}

function isFunction(node: AstNode | undefined): boolean {
  return node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';
}

function containsJsx(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsJsx);
  if (!isNode(value)) return false;
  if (value.type === 'JSXElement' || value.type === 'JSXFragment') return true;
  return Object.values(value).some((item) => typeof item === 'object' && item !== null && containsJsx(item));
}

function isComponentClass(node: AstNode): boolean {
  const parent = unwrap(child(node, 'superClass'));
  const name = identifier(parent) ?? identifier(child(parent, 'property'));
  return name === 'Component' || name === 'PureComponent';
}

/** `memo` in `memo(x)` and `React.memo(x)`, `styled` in `styled.div` and `styled(Button)`. */
function calleeNames(node: AstNode | undefined): string[] {
  const callee = unwrap(node);
  const own = identifier(callee);
  if (own) return [own];
  if (callee?.type === 'CallExpression') return calleeNames(child(callee, 'callee'));
  if (callee?.type !== 'MemberExpression') return [];
  const property = identifier(child(callee, 'property'));
  return [...calleeNames(child(callee, 'object')), ...(property ? [property] : [])];
}

function isComponentValue(value: AstNode | undefined): boolean {
  const node = unwrap(value);
  if (!node) return false;
  if (isFunction(node)) return true;
  if (node.type === 'ClassExpression') return isComponentClass(node);
  // `const Dialog = DialogPrimitive.Root` and `const Link = NextLink`.
  if (node.type === 'MemberExpression') {
    const property = identifier(child(node, 'property'));
    return node.computed !== true && property !== undefined && COMPONENT_NAME.test(property) && !/^[A-Z0-9_]+$/.test(property);
  }
  if (node.type === 'Identifier') return COMPONENT_NAME.test(String(node.name));
  if (node.type === 'TaggedTemplateExpression') return calleeNames(child(node, 'tag')).includes('styled');
  if (node.type !== 'CallExpression') return false;
  if (calleeNames(child(node, 'callee')).some((name) => COMPONENT_WRAPPER.test(name))) return true;
  return Array.isArray(node.arguments) && node.arguments.some((arg) => isNode(arg) && isFunction(unwrap(arg)) && containsJsx(arg));
}

/** Name inside `export default memo(Card)` or `export default forwardRef(function Card() {})`. */
function wrappedName(value: AstNode | undefined): string | undefined {
  const node = unwrap(value);
  if (!node) return undefined;
  if (node.type === 'Identifier') return identifier(node);
  if (isFunction(node) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return identifier(child(node, 'id'));
  if (node.type !== 'CallExpression' || !Array.isArray(node.arguments)) return undefined;
  for (const arg of node.arguments) {
    const name = isNode(arg) ? wrappedName(arg) : undefined;
    if (name && COMPONENT_NAME.test(name)) return name;
  }
  return undefined;
}

/** Read the names of the components a module declares and exports. Re-exports from other files are left out. */
export function collectComponentNames(program: { type: string; [key: string]: unknown }): ComponentNames {
  const body = Array.isArray(program.body) ? program.body.filter(isNode) : [];
  const declared = new Set<string>();
  const declare = (statement: AstNode | undefined): string[] => {
    if (!statement) return [];
    const names: string[] = [];
    if (statement.type === 'VariableDeclaration' && Array.isArray(statement.declarations)) {
      for (const item of statement.declarations.filter(isNode)) {
        const name = identifier(child(item, 'id'));
        if (name && isComponentValue(child(item, 'init'))) names.push(name);
      }
    } else if (statement.type === 'FunctionDeclaration' || (statement.type === 'ClassDeclaration' && isComponentClass(statement))) {
      const name = identifier(child(statement, 'id'));
      if (name) names.push(name);
    }
    const components = names.filter((name) => COMPONENT_NAME.test(name));
    for (const name of components) declared.add(name);
    return components;
  };
  for (const statement of body) {
    const exported = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration';
    declare(exported ? child(statement, 'declaration') : statement);
  }

  const names = new Set<string>();
  let defaultName: string | undefined;
  for (const statement of body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      const name = wrappedName(child(statement, 'declaration'));
      if (name && COMPONENT_NAME.test(name) && (declared.has(name) || child(statement, 'declaration')?.type !== 'Identifier')) defaultName = name;
    } else if (statement.type === 'ExportNamedDeclaration' && !child(statement, 'source')) {
      for (const name of declare(child(statement, 'declaration'))) names.add(name);
      if (!Array.isArray(statement.specifiers)) continue;
      for (const item of statement.specifiers.filter(isNode)) {
        const local = identifier(child(item, 'local'));
        const exported = identifier(child(item, 'exported'));
        if (!local || !declared.has(local)) continue;
        if (exported === 'default') defaultName = local;
        else if (exported && COMPONENT_NAME.test(exported)) names.add(exported);
      }
    }
  }
  if (defaultName) names.add(defaultName);
  return { names: [...names], ...(defaultName ? { defaultName } : {}) };
}
