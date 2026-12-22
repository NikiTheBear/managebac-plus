/**
 * ManageBac+ 构建脚本（零外部依赖）
 *   1. 将课程分类、学校配置、共享课表解析、消息摘要解析和采集脚本打包为自包含 IIFE extension/content.js
 *   2. 使用隔离作用域模块打包器将 extension/background-src.js 及其依赖打包为经典 MV3 脚本 extension/background.js
 *   3. 复制 web/ -> extension/workbench/，shared/ -> extension/shared/，profiles/ -> extension/profiles/
 *   4. 生成扩展图标至 extension/icons/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateIcons } from './generate-icons.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'extension');

function toPosixRel(absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

function stripModuleSyntax(code) {
  return code
    .replace(/\r\n/g, '\n')
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
    .replace(/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
    .replace(/^\s*export\s+default\s+/gm, 'const __mbpDefaultExport = ')
    .replace(/^\s*export\s+\{[\s\S]*?\}\s*;?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

function assertNoStrayModuleSyntax(code, label) {
  const stray = code
    .split('\n')
    .map((line, idx) => ({ line, num: idx + 1 }))
    .filter(({ line }) => /^\s*(?:import|export)\s+/.test(line));
  if (stray.length > 0) {
    const details = stray.map((x) => `L${x.num}: ${x.line.trim()}`).join('\n');
    throw new Error(`Stray import/export syntax detected in ${label}:\n${details}`);
  }
}

function resolveLocalModule(fromFile, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    throw new Error(`Unsupported non-relative import "${spec}" in ${toPosixRel(fromFile)}`);
  }
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.mjs`];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(`Cannot resolve "${spec}" from ${toPosixRel(fromFile)}`);
}

function stripComments(str) {
  return str
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function parseNamedList(rawList) {
  return stripComments(rawList)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(part);
      if (!m) {
        throw new Error(`Unsupported import/export specifier: "${part}"`);
      }
      return { local: m[1], alias: m[2] || m[1] };
    });
}

function splitTopLevelCommas(text) {
  const parts = [];
  let cur = '';
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += text[++i] || '';
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen--;
    else if (ch === '{') depthBrace++;
    else if (ch === '}') depthBrace--;
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket--;
    else if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function extractPatternIdentifiers(pattern) {
  const cleaned = stripComments(pattern).trim();
  if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) return [cleaned];
  const ids = [];
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    const inner = cleaned.slice(1, -1);
    for (const item of splitTopLevelCommas(inner)) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('...')) {
        ids.push(...extractPatternIdentifiers(trimmed.slice(3)));
        continue;
      }
      const noDefault = trimmed.split('=')[0].trim();
      const colonIdx = noDefault.indexOf(':');
      if (colonIdx !== -1) {
        ids.push(...extractPatternIdentifiers(noDefault.slice(colonIdx + 1)));
      } else {
        ids.push(...extractPatternIdentifiers(noDefault));
      }
    }
  } else if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    const inner = cleaned.slice(1, -1);
    for (const item of splitTopLevelCommas(inner)) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('...')) {
        ids.push(...extractPatternIdentifiers(trimmed.slice(3)));
      } else {
        ids.push(...extractPatternIdentifiers(trimmed.split('=')[0]));
      }
    }
  }
  return ids;
}

function transformEsmModule(absPath) {
  const modId = toPosixRel(absPath);
  const raw = fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  const deps = [];
  const exportGetters = [];
  const seenExportNames = new Set();
  let depCounter = 0;

  const addDep = (spec) => {
    const resolved = resolveLocalModule(absPath, spec);
    const depId = toPosixRel(resolved);
    if (!deps.includes(resolved)) deps.push(resolved);
    return depId;
  };

  const defineExport = (exportedName, localExpr) => {
    const key = `${exportedName}=>${localExpr}`;
    if (seenExportNames.has(key)) return;
    seenExportNames.add(key);
    exportGetters.push(
      `Object.defineProperty(__mbpExports, ${JSON.stringify(exportedName)}, { enumerable: true, configurable: true, get: () => ${localExpr} });`,
    );
  };

  let code = raw;

  // 1. Re-export star: export * from './x.js';
  code = code.replace(/^[ \t]*export\s+\*\s+from\s+['"]([^'"]+)['"]\s*;?[ \t]*$/gm, (_, spec) => {
    const depId = addDep(spec);
    const tmp = `__mbpRe${depCounter++}`;
    return `const ${tmp} = __mbpReq(${JSON.stringify(depId)});\nfor (const __mbpK of Object.keys(${tmp})) { if (__mbpK !== 'default') Object.defineProperty(__mbpExports, __mbpK, { enumerable: true, configurable: true, get: () => ${tmp}[__mbpK] }); }`;
  });

  // 2. Named re-exports: export { a, b as c } from './x.js';
  code = code.replace(/^[ \t]*export\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]\s*;?[ \t]*$/gm, (_, list, spec) => {
    const depId = addDep(spec);
    const tmp = `__mbpRe${depCounter++}`;
    const lines = [`const ${tmp} = __mbpReq(${JSON.stringify(depId)});`];
    for (const { local, alias } of parseNamedList(list)) {
      lines.push(
        `Object.defineProperty(__mbpExports, ${JSON.stringify(alias)}, { enumerable: true, configurable: true, get: () => ${tmp}.${local} });`,
      );
    }
    return lines.join('\n');
  });

  // 3. Static imports with bindings (default, namespace, named, combined)
  code = code.replace(/^[ \t]*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?[ \t]*$/gm, (_, clauseRaw, spec) => {
    const depId = addDep(spec);
    const clause = stripComments(clauseRaw).trim();
    const lines = [];
    const tmp = `__mbpImp${depCounter++}`;

    // Case: * as ns
    const nsOnly = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
    if (nsOnly) {
      return `const ${nsOnly[1]} = __mbpReq(${JSON.stringify(depId)});`;
    }

    // Case: { a, b as c }
    const namedOnly = /^\{([\s\S]*)\}$/.exec(clause);
    if (namedOnly) {
      const pairs = parseNamedList(namedOnly[1]).map(({ local, alias }) => (local === alias ? local : `${local}: ${alias}`));
      return pairs.length ? `const { ${pairs.join(', ')} } = __mbpReq(${JSON.stringify(depId)});` : `__mbpReq(${JSON.stringify(depId)});`;
    }

    // Case: default, * as ns OR default, { a, b as c } OR default
    const defCombo = /^([A-Za-z_$][\w$]*)(?:\s*,\s*([\s\S]+))?$/.exec(clause);
    if (!defCombo) {
      throw new Error(`Unsupported import clause "${clause}" in ${modId}`);
    }
    const defName = defCombo[1];
    const rest = defCombo[2]?.trim();
    lines.push(`const ${tmp} = __mbpReq(${JSON.stringify(depId)});`);
    lines.push(`const ${defName} = ${tmp}.default !== undefined ? ${tmp}.default : ${tmp};`);
    if (rest) {
      const restNs = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(rest);
      const restNamed = /^\{([\s\S]*)\}$/.exec(rest);
      if (restNs) {
        lines.push(`const ${restNs[1]} = ${tmp};`);
      } else if (restNamed) {
        const pairs = parseNamedList(restNamed[1]).map(({ local, alias }) => (local === alias ? local : `${local}: ${alias}`));
        if (pairs.length) lines.push(`const { ${pairs.join(', ')} } = ${tmp};`);
      } else {
        throw new Error(`Unsupported import clause "${clause}" in ${modId}`);
      }
    }
    return lines.join('\n');
  });

  // 4. Side-effect import: import './x.js';
  code = code.replace(/^[ \t]*import\s+['"]([^'"]+)['"]\s*;?[ \t]*$/gm, (_, spec) => {
    const depId = addDep(spec);
    return `__mbpReq(${JSON.stringify(depId)});`;
  });

  // 5. Export default function/class (named) or expression
  code = code.replace(/^[ \t]*export\s+default\s+((?:async\s+)?function|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, name) => {
    defineExport('default', name);
    return `${kind} ${name}`;
  });
  code = code.replace(/^[ \t]*export\s+default\s+/gm, '__mbpExports.default = ');

  // 6. Export named list: export { a, b as c };
  code = code.replace(/^[ \t]*export\s+\{([\s\S]*?)\}\s*;?[ \t]*$/gm, (_, list) => {
    for (const { local, alias } of parseNamedList(list)) {
      defineExport(alias, local);
    }
    return '';
  });

  // 7. Export function / async function / class
  code = code.replace(/^[ \t]*export\s+((?:async\s+)?function\*?|class)\s+([A-Za-z_$][\w$]*)/gm, (_, kind, name) => {
    defineExport(name, name);
    return `${kind} ${name}`;
  });

  // 8. Export const / let / var (supports destructuring & multi-declarator single line)
  code = code.replace(/^[ \t]*export\s+(const|let|var)\s+([^\n;]+)/gm, (full, kind, rest) => {
    const parts = splitTopLevelCommas(rest);
    let foundAny = false;
    for (const part of parts) {
      const eqIdx = part.indexOf('=');
      const lhs = (eqIdx === -1 ? part : part.slice(0, eqIdx)).trim();
      const ids = extractPatternIdentifiers(lhs);
      if (ids.length > 0) {
        foundAny = true;
        for (const id of ids) defineExport(id, id);
      }
    }
    if (!foundAny) {
      throw new Error(`Could not determine exported identifier(s) for "${full.trim()}" in ${modId}`);
    }
    return `${kind} ${rest}`;
  });

  const body = exportGetters.length > 0
    ? `'use strict';\n${exportGetters.join('\n')}\n\n${code.trim()}`
    : `'use strict';\n${code.trim()}`;

  return { modId, deps, body };
}

function buildIsolatedBundle(entryAbsPath, version) {
  const visited = new Set();
  const ordered = [];

  function visit(absPath) {
    const norm = path.resolve(absPath);
    if (visited.has(norm)) return;
    visited.add(norm);
    const mod = transformEsmModule(norm);
    for (const dep of mod.deps) visit(dep);
    ordered.push(mod);
  }

  visit(entryAbsPath);
  const entryModId = toPosixRel(entryAbsPath);

  const modBlocks = ordered.map(({ modId, body }) => {
    return `__mbpMods[${JSON.stringify(modId)}] = function(__mbpReq, __mbpExports) {\n${body}\n};`;
  });

  const output = [
    `/* ManageBac+ v${version} bundled service worker (auto-generated by scripts/build.mjs) */`,
    `const EXT_VERSION = ${JSON.stringify(version)};`,
    'const __mbpMods = Object.create(null);',
    'const __mbpCache = Object.create(null);',
    'function __mbpRequire(id) {',
    '  if (Object.prototype.hasOwnProperty.call(__mbpCache, id)) return __mbpCache[id];',
    '  const fn = __mbpMods[id];',
    '  if (!fn) throw new Error("Missing bundled module: " + id);',
    '  const exports = Object.create(null);',
    '  __mbpCache[id] = exports;',
    '  fn(__mbpRequire, exports);',
    '  return exports;',
    '}',
    '',
    modBlocks.join('\n\n'),
    '',
    `const __mbpBg = __mbpRequire(${JSON.stringify(entryModId)});`,
    'var triggerActiveSync = __mbpBg.triggerActiveSync;',
    'var isAllowedMbUrl = __mbpBg.isAllowedMbUrl;',
    '',
  ].join('\n');

  assertNoStrayModuleSyntax(output, 'extension/background.js');
  return { output, moduleCount: ordered.length };
}

function replaceDir(srcDir, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.cpSync(srcDir, destDir, {
    recursive: true,
    filter: (src) => path.basename(src) !== '.DS_Store',
  });
}

const version = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')).version;

// 1. Build extension/content.js in exact dependency order
const contentInputs = [
  'shared/courses.js',
  'profiles/bnds-ap-newui.js',
  'shared/timetable.js',
  'extension/inbox-src.js',
  'extension/content-src.js',
];
const contentParts = contentInputs.map((relPath) =>
  stripModuleSyntax(fs.readFileSync(path.join(rootDir, relPath), 'utf8')).trim(),
);
const contentBundle = `/* ManageBac+ v${version} bundled collector script (auto-generated by scripts/build.mjs) */\n(() => {\n'use strict';\n\n${contentParts.join('\n\n')}\n\n})();\n`;
assertNoStrayModuleSyntax(contentBundle, 'extension/content.js');
fs.writeFileSync(path.join(extDir, 'content.js'), contentBundle, 'utf8');

// 2. Build extension/background.js (isolated-scope classic MV3 bundle)
const bgBundle = buildIsolatedBundle(path.join(extDir, 'background-src.js'), version);
fs.writeFileSync(path.join(extDir, 'background.js'), bgBundle.output, 'utf8');

// 3. Copy runtime web workbench & shared modules cleanly into extension/
replaceDir(path.join(rootDir, 'web'), path.join(extDir, 'workbench'));
replaceDir(path.join(rootDir, 'shared'), path.join(extDir, 'shared'));
replaceDir(path.join(rootDir, 'profiles'), path.join(extDir, 'profiles'));

// 4. Generate extension icons
generateIcons(path.join(extDir, 'icons'));

console.log(`Built ManageBac+ v${version} (${bgBundle.moduleCount} bg modules) -> ${extDir}`);
