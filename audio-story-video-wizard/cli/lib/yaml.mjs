/**
 * episode.yaml 的零依赖 YAML 子集：映射、标量、块列表和嵌套流式集合。
 * 不支持多行块、锚点、别名与块列表中的映射；遇到这些语法直接报错。
 */

/** 按顶层分隔符切分，保留引号转义与嵌套集合。 */
function splitTop(text, separator) {
  const parts = [];
  const stack = [];
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') { i += 1; continue; }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && (i === 0 || /[\s:[{,]/.test(text[i - 1]))) {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') stack.push(ch);
    if (ch === ']' || ch === '}') {
      if (stack.pop() !== (ch === ']' ? '[' : '{')) throw new SyntaxError('集合括号不匹配');
    }
    if (ch === separator && stack.length === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quote || stack.length) throw new SyntaxError('引号或集合括号未闭合');
  parts.push(text.slice(start));
  return parts;
}

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') { i += 1; continue; }
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") { i += 1; continue; }
        quote = null;
      }
    } else if ((ch === '"' || ch === "'") && (i === 0 || /[\s:[{,]/.test(line[i - 1]))) {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function setKey(out, key, value) {
  if (Object.hasOwn(out, key)) throw new SyntaxError(`重复键：${key}`);
  // defineProperty 避免 __proto__ 等普通配置键触发对象原型赋值。
  Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true });
}

function parseScalar(text) {
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith('"')) {
    try { return JSON.parse(t); } catch { throw new SyntaxError('双引号字符串或转义无效'); }
  }
  if (t.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(t)) throw new SyntaxError('单引号字符串无效');
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (t.startsWith('[') || t.startsWith('{')) {
    const parts = splitTop(t, ',');
    if (parts.length !== 1) throw new SyntaxError('集合外出现多余内容');
    const isArray = t[0] === '[';
    if (!t.endsWith(isArray ? ']' : '}')) throw new SyntaxError('集合括号未闭合');
    const inner = t.slice(1, -1).trim();
    if (isArray) return inner ? splitTop(inner, ',').map(parseScalar) : [];
    const out = {};
    for (const pair of inner ? splitTop(inner, ',') : []) {
      const fields = splitTop(pair, ':');
      if (fields.length < 2) throw new SyntaxError('流式映射需要 key: value');
      const keyText = fields.shift().trim();
      const key = keyText.startsWith('"') || keyText.startsWith("'") ? parseScalar(keyText) : keyText;
      if (typeof key !== 'string' || !key) throw new SyntaxError('映射键不能为空');
      setKey(out, key, parseScalar(fields.join(':')));
    }
    return out;
  }
  if (/^(?:[|>](?:[+-]|\d)*|[&*!].*)$/.test(t)) {
    throw new SyntaxError('不支持多行块、锚点、别名或标签，请使用引号字符串或流式集合');
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null' || t === '~') return null;
  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return Number(t);
  return t;
}

export function parseYaml(text) {
  const lines = [];
  for (const [i, raw] of String(text).split(/\r?\n/).entries()) {
    const cleaned = stripComment(raw);
    if (!cleaned.trim()) continue;
    if (/^ *\t/.test(cleaned)) throw new SyntaxError(`YAML 第 ${i + 1} 行：缩进不能使用 tab`);
    lines.push({ indent: cleaned.match(/^ */)[0].length, text: cleaned.trim(), number: i + 1 });
  }
  if (!lines.length) return {};
  let cursor = 0;
  const fail = (line, message) => { throw new SyntaxError(`YAML 第 ${line.number} 行：${message}`); };

  function parseBlock(indent) {
    const isList = /^-(?:\s|$)/.test(lines[cursor].text);
    const out = isList ? [] : {};
    while (cursor < lines.length && lines[cursor].indent >= indent) {
      const line = lines[cursor];
      if (line.indent !== indent) fail(line, '缩进与所属层级不一致');
      cursor += 1;
      try {
        if (isList) {
          if (!/^-(?:\s|$)/.test(line.text)) fail(line, '列表与映射不能混写');
          const rest = line.text.slice(1).trim();
          if (/^[^'"[{][^:]*:\s/.test(rest)) fail(line, '块列表映射请改为 - { key: value }');
          out.push(!rest && cursor < lines.length && lines[cursor].indent > indent
            ? parseBlock(lines[cursor].indent) : parseScalar(rest));
        } else {
          const match = line.text.match(/^([^:]+):(?:\s+(.*)|$)/);
          if (!match) fail(line, '需要 key: value');
          const key = match[1].trim();
          const rest = (match[2] || '').trim();
          setKey(out, key, !rest && cursor < lines.length && lines[cursor].indent > indent
            ? parseBlock(lines[cursor].indent) : parseScalar(rest));
        }
      } catch (error) {
        if (error instanceof SyntaxError && !error.message.startsWith('YAML 第')) fail(line, error.message);
        throw error;
      }
    }
    return out;
  }

  if (lines[0].indent !== 0) fail(lines[0], '顶层不能缩进');
  return parseBlock(0);
}

function emitScalar(value) {
  if (value == null) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('YAML 数字必须是有限值');
    return String(value);
  }
  const text = String(value);
  const quote = !text || /[:#\[\]{},'"\\\r\n\t]/.test(text) || /^\s|\s$/.test(text)
    || /^(?:true|false|null|~)$/.test(text) || /^(?:[-?&*!|>]|\d|\.\d)/.test(text);
  return quote ? JSON.stringify(text) : text;
}

function emitInline(value) {
  if (Array.isArray(value)) return `[${value.map(emitInline).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const pairs = Object.entries(value).filter(([, v]) => v !== undefined)
      .map(([key, v]) => `${emitScalar(key)}: ${emitInline(v)}`);
    return `{ ${pairs.join(', ')} }`;
  }
  return emitScalar(value);
}

/** 稳定输出，并保证生成的转义字符串和嵌套集合能被本模块完整读回。 */
export function stringifyYaml(obj, indent = 0) {
  const pad = ' '.repeat(indent);
  const out = [];
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const nested = stringifyYaml(value, indent + 2);
      out.push(`${pad}${key}:${nested ? '' : ' {}'}`);
      if (nested) out.push(nested);
    } else {
      out.push(`${pad}${key}: ${emitInline(value)}`);
    }
  }
  return out.join('\n');
}
