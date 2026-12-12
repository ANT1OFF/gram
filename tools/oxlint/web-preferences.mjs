// `gram/web-preferences`: see the header of `gram.mjs`.

/** The settings every window and view keeps, and the value each must be set to. */
const REQUIRED = [
  ["sandbox", true],
  ["contextIsolation", true],
  ["nodeIntegration", false],
];

const keyName = (property) =>
  property.computed
    ? property.key.type === "Literal" && typeof property.key.value === "string"
      ? property.key.value
      : undefined
    : property.key.type === "Identifier"
      ? property.key.name
      : property.key.type === "Literal"
        ? String(property.key.value)
        : undefined;

/** Whether a type annotation names Electron's `WebPreferences` (`Electron.WebPreferences` too). */
const isWebPreferencesType = (annotation) => {
  const type = annotation?.type === "TSTypeAnnotation" ? annotation.typeAnnotation : annotation;
  if (type?.type !== "TSTypeReference") return false;
  const name = type.typeName;
  return (
    (name.type === "Identifier" && name.name === "WebPreferences") ||
    (name.type === "TSQualifiedName" && name.right.name === "WebPreferences")
  );
};

/** The object literals a spread can add: `...{ a }`, `...(x ? { a } : {})`, `...(x && { a })`. */
const spreadObjects = (node) => {
  if (node.type === "ObjectExpression") return [node];
  if (node.type === "ConditionalExpression") {
    const both = [spreadObjects(node.consequent), spreadObjects(node.alternate)];
    return both.includes(undefined) ? undefined : both.flat();
  }
  if (node.type === "LogicalExpression") return spreadObjects(node.right);
  return undefined;
};

/** What `object` sets each required key to, as the last write wins; or why it can't be read. */
const problemsOf = (object) => {
  const problems = [];
  const values = new Map();
  const visit = (node, spread) => {
    for (const property of node.properties) {
      if (property.type === "SpreadElement") {
        const objects = spreadObjects(property.argument);
        if (objects === undefined) {
          problems.push(
            "a spread the check can't read (spread an object literal, or set the keys after it)",
          );
          continue;
        }
        for (const each of objects) visit(each, true);
        continue;
      }
      const name = keyName(property);
      const wanted = REQUIRED.find(([key]) => key === name);
      if (wanted === undefined) continue;
      const value = property.value;
      const literal = value.type === "Literal" && typeof value.value === "boolean";
      // A spread may not apply, so its right value adds nothing, and its wrong one may win.
      if (!literal || value.value !== wanted[1]) values.set(name, "wrong");
      else if (!spread) values.set(name, "set");
    }
  };
  visit(object, false);
  for (const [key, value] of REQUIRED) {
    const found = values.get(key);
    if (found === undefined) problems.push(`\`${key}: ${value}\` is missing`);
    else if (found === "wrong") problems.push(`\`${key}\` must be the literal \`${value}\``);
  }
  return problems;
};

/** Whether an object literal is a window's or view's web preferences, by its key or its type. */
const isWebPreferences = (node) => {
  const parent = node.parent;
  if (parent?.type === "Property" && parent.value === node)
    return keyName(parent) === "webPreferences";
  if (parent?.type === "VariableDeclarator") return isWebPreferencesType(parent.id.typeAnnotation);
  if (parent?.type === "TSSatisfiesExpression" || parent?.type === "TSAsExpression")
    return isWebPreferencesType(parent.typeAnnotation);
  if (parent?.type === "ArrowFunctionExpression" && parent.body === node)
    return isWebPreferencesType(parent.returnType);
  if (parent?.type === "ReturnStatement") {
    let fn = parent.parent;
    while (
      fn !== undefined &&
      fn !== null &&
      fn.type !== "ArrowFunctionExpression" &&
      fn.type !== "FunctionExpression" &&
      fn.type !== "FunctionDeclaration"
    )
      fn = fn.parent;
    return isWebPreferencesType(fn?.returnType);
  }
  return false;
};

export const webPreferences = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep every Electron window and view sandboxed and context-isolated, with no Node integration",
    },
  },
  create(context) {
    return {
      ObjectExpression(node) {
        if (!isWebPreferences(node)) return;
        const problems = problemsOf(node);
        if (problems.length === 0) return;
        context.report({
          node,
          message: `These webPreferences must set \`sandbox: true\`, \`contextIsolation: true\` and \`nodeIntegration: false\` as literals in this object: ${problems.join("; ")}. Don't loosen them for one page: give it what it needs through its preload and an IPC channel that main validates.`,
        });
      },
    };
  },
};
