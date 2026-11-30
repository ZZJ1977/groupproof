// Every Chinese UI string in student/, teacher/, admin/ and shared/ (excluding shared/i18n/ and
// shared/legacy-mock/) must have both an English and a Traditional Chinese entry in
// shared/i18n/catalog/{en,zh-Hant}.ts (see shared/i18n/tr.ts). Run: npm run check:ui-catalog
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HAN = /[㐀-鿿]/;

// Intentional native language labels & internal DOM/dev identity keys permitted to keep Han in en.ts.
const ALLOWED_EN_HAN_KEYS = new Set([
  "简体中文",
  "繁體中文",
  "简",
  "繁",
  "settings-危险操作",
  "settings-成员管理",
  "settings-生命周期",
  "settings-通用设置",
  "settings-集成设置",
  "useAccountSession 必须在 AccountShell 内使用",
  "工作区数据不是对象",
  "工作区数据缺少集合 {0} 或其不是数组",
]);

const walk = (dir, out = []) => {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
};

const files = ["student", "teacher", "admin", "shared"]
  .flatMap((d) => walk(path.join(root, d)))
  .filter(
    (f) =>
      !f.includes(`${path.sep}shared${path.sep}i18n${path.sep}`) &&
      !f.includes(`${path.sep}shared${path.sep}legacy-mock${path.sep}`),
  );

function loadCatalog(name) {
  const filePath = path.join(root, "shared/i18n/catalog", `${name}.ts`);
  const text = fs.readFileSync(filePath, "utf8");
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const map = new Map();
  const duplicates = [];
  function visit(node) {
    if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name) && ts.isStringLiteral(node.initializer)) {
      const key = node.name.text;
      if (map.has(key)) duplicates.push(key);
      map.set(key, node.initializer.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { map, duplicates };
}

function placeholdersOf(text) {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(",");
}

const enCatalog = loadCatalog("en");
const hantCatalog = loadCatalog("zh-Hant");
const en = enCatalog.map;
const zhHant = hantCatalog.map;

const cleanJsxText = (raw) => {
  const lines = raw.split(/\r\n|\n|\r/);
  let out = "";
  lines.forEach((line, i) => {
    let l = line.replace(/\t/g, " ");
    if (i !== 0) l = l.replace(/^[ ]+/, "");
    if (i !== lines.length - 1) l = l.replace(/[ ]+$/, "");
    if (l) {
      if (out && i !== 0) out += " ";
      out += l;
    }
  });
  return out;
};

const inIgnoredNonUi = (node) => {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && /^console\./.test(p.expression.getText())) return true;
    if (ts.isNewExpression(p) && p.expression.getText() === "RegExp") return true;
    if (ts.isFunctionDeclaration(p) && p.name && /^build.*Regex$/.test(p.name.text)) return true;
  }
  return false;
};

const errors = [];

// 1. Duplicate keys
for (const dup of enCatalog.duplicates) errors.push(`[en.ts] 重复键：${dup}`);
for (const dup of hantCatalog.duplicates) errors.push(`[zh-Hant.ts] 重复键：${dup}`);

// 2. Scan all UI source files for missing en / zh-Hant keys and raw Chinese template literals
for (const file of files) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const rel = path.relative(root, file);
  const check = (text, node) => {
    const key = text.trim();
    if (!HAN.test(key)) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    if (!en.has(key)) errors.push(`[missing:en] ${rel}:${line + 1}  ${key}`);
    if (!zhHant.has(key)) errors.push(`[missing:zh-Hant] ${rel}:${line + 1}  ${key}`);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isLiteralTypeNode(node)) return;
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !inIgnoredNonUi(node)) {
      check(node.text, node);
    }
    if (ts.isJsxText(node)) {
      check(cleanJsxText(node.text), node);
    }
    if (ts.isTemplateExpression(node) && HAN.test(node.getText(source)) && !inIgnoredNonUi(node)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      errors.push(`[template] ${rel}:${line + 1}  template literal with Chinese text; wrap it with tr("…{0}…", { 0: value })`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

// 3. Exact key parity between en.ts and zh-Hant.ts
for (const key of en.keys()) {
  if (!zhHant.has(key)) errors.push(`[parity:zh-Hant-missing] ${key}`);
}
for (const key of zhHant.keys()) {
  if (!en.has(key)) errors.push(`[parity:en-missing] ${key}`);
}

// 4. Placeholder parity, non-empty values, and zero stray Han characters in en.ts
for (const [key, value] of en.entries()) {
  if (value.length === 0) errors.push(`[empty:en] ${key}`);
  if (placeholdersOf(key) !== placeholdersOf(value)) {
    errors.push(`[placeholder:en] ${key} => ${value}`);
  }
  if (HAN.test(value) && !ALLOWED_EN_HAN_KEYS.has(key)) {
    errors.push(`[stray-han:en] ${key} => ${value}`);
  }
}
for (const [key, value] of zhHant.entries()) {
  if (value.length === 0) errors.push(`[empty:zh-Hant] ${key}`);
  if (placeholdersOf(key) !== placeholdersOf(value)) {
    errors.push(`[placeholder:zh-Hant] ${key} => ${value}`);
  }
}

if (errors.length) {
  console.error(`UI 文案目录检查未通过（${errors.length} 处问题）。请同步更新 shared/i18n/catalog/en.ts 与 zh-Hant.ts：`);
  for (const err of errors.slice(0, 120)) console.error(`  ${err}`);
  if (errors.length > 120) console.error(`  ... 以及其余 ${errors.length - 120} 处`);
  process.exit(1);
}

console.log(`UI 文案目录完整：en.ts（${en.size} 条）与 zh-Hant.ts（${zhHant.size} 条）完全一致，占位符与字符核对通过。`);
