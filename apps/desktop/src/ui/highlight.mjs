// Syntax colors for code in replies, without a library: comments, strings, numbers, keywords and literals for the
// languages agents write most, tags and attributes in markup, and added and removed lines in a diff. It returns
// tokens; React renders each as text in a span, so nothing in the code is ever read as HTML. A language it does not
// know, and very long code, stay plain.

const words = (list) => new Set(list.split(' '));

const JS = words('await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield async as interface type enum implements private protected public readonly declare namespace abstract keyof satisfies');
const C = words('auto break case char const continue default do double else enum extern float for goto if inline int long return short signed sizeof static struct switch typedef union unsigned void volatile while class public private protected virtual namespace using template typename new delete this throw try catch final override import package extends implements interface abstract boolean byte var val fun when is in object data sealed suspend let func guard protocol extension async await string bool');
const GO = words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var');
const RUST = words('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while');
const PY = words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case self');
const RUBY = words('alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require');
const SH = words('if then else elif fi for while until do done case esac function in return local export source exit set unset readonly shift');
const SQL = words('select from where and or not insert into values update set delete create table alter drop index primary key foreign references join left right inner outer on group by order having limit offset as distinct union all case when then else end is null like in exists begin commit rollback grant revoke policy function returns language security definer default unique check constraint view trigger with returning cascade');
const LITERALS = words('true false null undefined None True False nil NaN Infinity');

// Each family: its keywords, how comments start, and whether keywords ignore case.
const FAMILIES = {
  js: { keywords: JS, line: '//', block: ['/*', '*/'] },
  c: { keywords: C, line: '//', block: ['/*', '*/'] },
  go: { keywords: GO, line: '//', block: ['/*', '*/'] },
  rust: { keywords: RUST, line: '//', block: ['/*', '*/'] },
  py: { keywords: PY, line: '#', triple: true },
  ruby: { keywords: RUBY, line: '#' },
  sh: { keywords: SH, line: '#' },
  sql: { keywords: SQL, line: '--', block: ['/*', '*/'], anyCase: true },
  css: { keywords: words(''), block: ['/*', '*/'] },
  json: { keywords: words('') },
  yaml: { keywords: words(''), line: '#' },
};
const ALIASES = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', javascript: 'js', ts: 'js', tsx: 'js', typescript: 'js',
  c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cc: 'c', cs: 'c', csharp: 'c', java: 'c', kotlin: 'c', kt: 'c', swift: 'c', dart: 'c', php: 'c', scala: 'c',
  go: 'go', golang: 'go', rust: 'rust', rs: 'rust', py: 'py', python: 'py', rb: 'ruby', ruby: 'ruby',
  sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', console: 'sh', powershell: 'sh', ps1: 'sh',
  sql: 'sql', psql: 'sql', postgres: 'sql', postgresql: 'sql', css: 'css', scss: 'css', less: 'css',
  json: 'json', jsonc: 'js', yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', dockerfile: 'sh',
  html: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', svelte: 'markup', diff: 'diff', patch: 'diff',
};

export const HIGHLIGHT_MAX = 40000;

export function languageOf(lang) {
  return ALIASES[String(lang || '').trim().toLowerCase()] || null;
}

const NUMBER = /(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
const WORD = /[A-Za-z_$][\w$]*/y;
const YAML_KEY = /([ \t]*(?:- )?)([\w.-]+)(?=[ \t]*:(?:\s|$))/y;
const RUST_CHAR = /'(?:\\.|[^'\\])'/y;
const at = (re, text, i) => { re.lastIndex = i; const m = re.exec(text); return m; };

// The tokens of the code: [{ t, v }] where t is plain, comment, string, number, keyword, literal, tag, attr, add, del
// or meta, and the values joined give back the code exactly.
export function highlight(code, lang) {
  const text = String(code ?? '');
  const family = languageOf(lang);
  if (!family || !text || text.length > HIGHLIGHT_MAX) return [{ t: 'plain', v: text }];
  const out = [];
  const push = (t, v) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.t === t) last.v += v;
    else out.push({ t, v });
  };
  // A diff gives one token per line, without its line break, so an added or removed line can be colored across.
  if (family === 'diff') {
    const lines = text.split('\n');
    lines.forEach((line, n) => {
      const t = /^(\+\+\+|---)/.test(line) || line.startsWith('@@') ? 'meta' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'plain';
      if (line) out.push({ t, v: line });
      if (n < lines.length - 1) out.push({ t: 'plain', v: '\n' });
    });
    return out;
  }
  if (family === 'markup') return markup(text, push, out);
  const f = FAMILIES[family];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (family === 'yaml' && (i === 0 || text[i - 1] === '\n')) {
      const key = at(YAML_KEY, text, i);
      if (key) { push('plain', key[1]); push('attr', key[2]); i += key[0].length; continue; }
    }
    if (f.block && text.startsWith(f.block[0], i)) {
      const end = text.indexOf(f.block[1], i + f.block[0].length);
      const stop = end < 0 ? text.length : end + f.block[1].length;
      push('comment', text.slice(i, stop)); i = stop; continue;
    }
    // In a shell, # starts a comment only at the start of a word (not in $# or a#b).
    if (f.line && text.startsWith(f.line, i) && !(family === 'sh' && i > 0 && /[\w$]/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      push('comment', text.slice(i, stop)); i = stop; continue;
    }
    if (f.triple && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const end = text.indexOf(text.slice(i, i + 3), i + 3);
      const stop = end < 0 ? text.length : end + 3;
      push('string', text.slice(i, stop)); i = stop; continue;
    }
    // A Rust lifetime ('a) is not a string; a character ('x', '\n') is.
    if (family === 'rust' && ch === "'") {
      const c = at(RUST_CHAR, text, i);
      if (c) { push('string', c[0]); i += c[0].length; } else { push('plain', ch); i += 1; }
      continue;
    }
    if (ch === '"' || ch === "'" || (ch === '`' && family === 'js')) {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && !(ch !== '`' && text[j] === '\n')) j += text[j] === '\\' ? 2 : 1;
      const stop = Math.min(text.length, j + 1);
      // A JSON key is a name, not a value: it gets the attribute color.
      push(family === 'json' && /^\s*:/.test(text.slice(stop, stop + 4)) ? 'attr' : 'string', text.slice(i, stop));
      i = stop; continue;
    }
    if (/\d/.test(ch) && !/[\w$]/.test(text[i - 1] || '')) {
      const n = at(NUMBER, text, i);
      if (n) { push('number', n[0]); i += n[0].length; continue; }
    }
    const word = /[A-Za-z_$]/.test(ch) ? at(WORD, text, i) : null;
    if (word) {
      const w = word[0];
      push(LITERALS.has(w) ? 'literal' : f.keywords.has(f.anyCase ? w.toLowerCase() : w) ? 'keyword' : 'plain', w);
      i += w.length; continue;
    }
    push('plain', ch); i += 1;
  }
  return out;
}

// HTML, XML and SVG: comments, tags with their attributes and quoted values; the text between tags stays plain.
function markup(text, push, out) {
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const stop = end < 0 ? text.length : end + 3;
      push('comment', text.slice(i, stop)); i = stop; continue;
    }
    const tag = /^<\/?[A-Za-z][\w:.-]*/.exec(text.slice(i, i + 80));
    if (tag) {
      push('tag', tag[0]); i += tag[0].length;
      while (i < text.length && text[i] !== '>' && text[i] !== '<') {
        const attr = /^[^\s=>/"']+/.exec(text.slice(i, i + 80));
        if (attr) { push('attr', attr[0]); i += attr[0].length; continue; }
        if (text[i] === '"' || text[i] === "'") {
          const end = text.indexOf(text[i], i + 1);
          const stop = end < 0 ? text.length : end + 1;
          push('string', text.slice(i, stop)); i = stop; continue;
        }
        push('plain', text[i]); i += 1;
      }
      if (text[i] === '>') { push('tag', '>'); i += 1; }
      continue;
    }
    push('plain', text[i]); i += 1;
  }
  return out;
}
