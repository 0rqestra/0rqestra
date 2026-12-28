import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HIGHLIGHT_MAX, highlight, languageOf } from './highlight.mjs';

const colored = (code, lang) => highlight(code, lang).filter((t) => t.t !== 'plain').map((t) => `${t.t}:${t.v}`);

describe('code colors in replies', () => {
  it('colors keywords, strings, numbers, comments and literals', () => {
    expect(colored("const x = 42; // answer\nreturn 'hi' + `t${x}`;", 'ts')).toEqual(['keyword:const', 'number:42', 'comment:// answer', "keyword:return", "string:'hi'", 'string:`t${x}`']);
    expect(colored('def f(a):\n    """Doc"""\n    return None  # nothing', 'python')).toEqual(['keyword:def', 'string:"""Doc"""', 'keyword:return', 'literal:None', 'comment:# nothing']);
    expect(colored("SELECT id FROM users WHERE name = 'x'; -- c", 'sql')).toEqual(['keyword:SELECT', 'keyword:FROM', 'keyword:WHERE', "string:'x'", 'comment:-- c']);
    expect(colored('{"name": "a", "n": 1.5, "ok": true}', 'json')).toEqual(['attr:"name"', 'string:"a"', 'attr:"n"', 'number:1.5', 'attr:"ok"', 'literal:true']);
    expect(colored('name: app\nports:\n  - 8080 # web', 'yaml')).toEqual(['attr:name', 'attr:ports', 'number:8080', 'comment:# web']);
  });

  it('knows the cases that would otherwise go wrong', () => {
    // A shell # inside a word or after $ is not a comment.
    expect(colored('echo $# a#b # real', 'bash')).toEqual(['comment:# real']);
    // A Rust lifetime is not the start of a string.
    expect(colored("fn f<'a>(x: &'a str) -> char { 'x' }", 'rust')).toEqual(['keyword:fn', "string:'x'"]);
    // A digit inside a name is not a number.
    expect(colored('const v2 = x1;', 'js')).toEqual(['keyword:const']);
  });

  it('colors tags and attributes in markup, and added and removed lines in a diff', () => {
    expect(colored('<div class="a"><!-- c --></div>', 'html')).toEqual(['tag:<div', 'attr:class', 'string:"a"', 'tag:>', 'comment:<!-- c -->', 'tag:</div>']);
    expect(highlight('--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same', 'diff')).toEqual([
      { t: 'meta', v: '--- a' }, { t: 'plain', v: '\n' }, { t: 'meta', v: '+++ b' }, { t: 'plain', v: '\n' }, { t: 'meta', v: '@@ -1 +1 @@' }, { t: 'plain', v: '\n' },
      { t: 'del', v: '-old' }, { t: 'plain', v: '\n' }, { t: 'add', v: '+new' }, { t: 'plain', v: '\n' }, { t: 'plain', v: ' same' },
    ]);
  });

  it('gives back the code exactly, and leaves unknown languages and very long code plain', () => {
    const samples = ["const a = \"<script>alert(1)</script>\";\n/* open", "x = '''never closed", '<a href="x>"', 'SELECT "unterminated', '-\n+\n', "'\\'", ''];
    for (const lang of ['ts', 'python', 'sql', 'html', 'diff', 'json', 'yaml', 'bash', 'rust', 'css', 'go', 'java']) {
      for (const s of samples) expect(highlight(s, lang).map((t) => t.v).join('')).toBe(s);
    }
    expect(highlight('plain words', 'text')).toEqual([{ t: 'plain', v: 'plain words' }]);
    expect(highlight('x', undefined)).toEqual([{ t: 'plain', v: 'x' }]);
    const long = 'const a = 1;\n'.repeat(Math.ceil((HIGHLIGHT_MAX + 1) / 13));
    expect(highlight(long, 'js')).toEqual([{ t: 'plain', v: long }]);
    expect(languageOf('TypeScript')).toBe('js');
    expect(languageOf('patch')).toBe('diff');
  });

  it('renders the tokens as text in code blocks, and is part of the bundle', () => {
    const md = fs.readFileSync(new URL('./Markdown.jsx', import.meta.url), 'utf8');
    expect(md).toContain('const tokens = useMemo(() => highlight(text, lang), [text, lang]);');
    expect(md).toContain('<pre tabIndex={0}><code><Code text={text} lang={lang}/></code></pre>');
    expect(md).not.toMatch(/dangerouslySetInnerHTML=\{\{ __html: (tokens|text)/);
    const build = fs.readFileSync(new URL('../../scripts/build-ui.mjs', import.meta.url), 'utf8');
    expect(build).toContain("modules.highlight = compile('highlight.mjs', plain);");
    expect(build).toContain("'./highlight.mjs': 'highlight'");
  });
});
