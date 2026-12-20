import ts from "typescript";

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// Sibling JSX elements with the same key expression make React warn about
// duplicate keys and may drop or duplicate one of them. This finds siblings in
// one parent, including conditional ones ({cond && <X key={...} />}), whose key
// expressions are written identically.
function duplicateSiblingKeys(source, fileName = "page.tsx") {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const keyOf = (node) => {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    for (const attr of opening.attributes.properties) {
      if (ts.isJsxAttribute(attr) && attr.name.getText(file) === "key" && attr.initializer) {
        const init = attr.initializer;
        return ts.isJsxExpression(init) && init.expression ? init.expression.getText(file) : init.getText(file);
      }
    }
    return null;
  };
  // The JSX element a child renders, looking through {cond && <X />}, {cond ? <X /> : <Y />} and parentheses.
  const rendered = (node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) return [node];
    if (ts.isJsxExpression(node) && node.expression) return rendered(node.expression);
    if (ts.isParenthesizedExpression(node)) return rendered(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return rendered(node.right);
    }
    if (ts.isConditionalExpression(node)) return [...rendered(node.whenTrue), ...rendered(node.whenFalse)];
    return [];
  };
  const visit = (node) => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const seen = new Map();
      for (const child of node.children) {
        for (const element of rendered(child)) {
          const key = keyOf(element);
          if (key === null) continue;
          const line = file.getLineAndCharacterOfPosition(element.getStart(file)).line + 1;
          if (seen.has(key)) found.push({ key, lines: [seen.get(key), line] });
          else seen.set(key, line);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("the checker reports siblings that share a key expression", () => {
  const before = `
    export function Page({ id, show }) {
      return (
        <div>
          <Retest key={id} />
          <Card />
          {show && <Traffic key={id} />}
          <ul>{[1, 2].map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      );
    }`;
  assert.deepEqual(duplicateSiblingKeys(before), [{ key: "id", lines: [5, 7] }]);
  const after = before.replace("<Retest key={id} />", "<Retest key={`retest-${id}`} />");
  assert.deepEqual(duplicateSiblingKeys(after), []);
});

test("the finding detail page gives its sibling panels distinct keys", () => {
  const page = new URL("../app/(main)/function/findings/detail/page.tsx", import.meta.url);
  assert.deepEqual(duplicateSiblingKeys(fs.readFileSync(page, "utf8"), page.pathname), []);
});
