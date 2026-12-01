import { node } from './icons.js';

const aliases = {
  js: 'javascript', jsx: 'javascript', ts: 'javascript', tsx: 'javascript', typescript: 'javascript',
  py: 'python', scss: 'css', xml: 'html', svg: 'html', sh: 'bash', shell: 'bash',
  powershell: 'bash', ps1: 'bash', patch: 'diff',
};
const keywordLists = {
  javascript: 'as async await break case catch class const continue debugger default delete do else export extends finally for from function get if implements import in instanceof interface let new of private protected public readonly return set static super switch throw try type typeof var void while with yield',
  python: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield',
  css: 'important media supports layer keyframes import container font-face charset',
  bash: 'if then elif else fi case esac for in do done while until function select local export return source echo set param begin process end foreach switch try catch finally',
  sql: 'add alter and as asc between by case create cross database default delete desc distinct drop else end exists from full group having in index inner insert into is join left like limit not null offset on or order outer over primary references returning right select set table then union unique update values view when where with',
  json: 'true false null',
};
const keywords = Object.fromEntries(Object.entries(keywordLists).map(([lang, words]) => [lang, new Set(words.split(' '))]));
const types = new Set('string number boolean never any unknown bigint symbol undefined null true false Array Promise Object Map Set Record None True False int float str dict list tuple bool'.split(' '));
const blockComment = /\/\*[\s\S]*?(?:\*\/|$)/;
const quoted = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/;
const number = /\b(?:0[xob][0-9a-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?n?)\b/i;
const identifier = /[$a-zA-Z_][\w$-]*/;
const patterns = {
  javascript: [['comment', blockComment], ['comment', /\/\/[^\n]*/], ['string', /`(?:\\[\s\S]|[^`\\])*`/]],
  python: [['comment', /#[^\n]*/], ['string', /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/]],
  css: [['comment', blockComment], ['number', /#[0-9a-f]{3,8}\b/i], ['attr', /(?:--)?[a-z-]+(?=\s*:)/i]],
  bash: [['comment', /#[^\n]*/], ['attr', /\$\{[^}\n]*\}|\$[\w]+/]],
  sql: [['comment', blockComment], ['comment', /--[^\n]*/]],
  json: [['attr', /"(?:\\[\s\S]|[^"\\])*"(?=\s*:)/]],
};
const lexers = Object.fromEntries(Object.entries(patterns).map(([lang, rules]) => {
  const tokens = [...rules, ['string', quoted], ['number', number], ['word', identifier]];
  return [lang, {
    regex: new RegExp(tokens.map(([, pattern]) => '(' + pattern.source + ')').join('|'), 'gi'),
    kinds: tokens.map(([kind]) => kind),
  }];
}));

function token(parent, kind, text) {
  parent.append(kind ? node('span', 'mr-tok-' + kind, text) : text);
}

function paintHtml(fragment, text) {
  let cursor = 0;
  const markup = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][\w:.-]*(?:[^<>"']|"[^"]*"|'[^']*')*>|<!doctype[^<>]*>/gi;
  for (const match of text.matchAll(markup)) {
    fragment.append(text.slice(cursor, match.index));
    const tag = match[0];
    if (tag.startsWith('<!--')) token(fragment, 'comment', tag);
    else {
      const head = tag.match(/^<\/?!?[\w:.-]+/)[0];
      token(fragment, 'type', head);
      const attrs = tag.slice(head.length, -1);
      let offset = 0;
      for (const match of attrs.matchAll(/"(?:[^"]*)"|'(?:[^']*)'|[\w:.-]+(?=\s*=)|[\w:.-]+/g)) {
        fragment.append(attrs.slice(offset, match.index));
        token(fragment, /^["']/.test(match[0]) ? 'string' : 'attr', match[0]);
        offset = match.index + match[0].length;
      }
      fragment.append(attrs.slice(offset), '>');
    }
    cursor = match.index + tag.length;
  }
  fragment.append(text.slice(cursor));
}

export function highlightCode(text, lang = '') {
  const fragment = document.createDocumentFragment();
  const requested = lang.toLowerCase();
  const language = Object.hasOwn(aliases, requested) ? aliases[requested] : requested;
  if (language === 'html') {
    paintHtml(fragment, text);
  } else if (language === 'diff') {
    for (const line of text.match(/[^\n]*\n|[^\n]+$/g) || []) {
      const kind = { '+': 'add', '-': 'del', '@': 'hunk' }[line[0]];
      token(fragment, kind, line);
    }
  } else if (Object.hasOwn(lexers, language)) {
    const { regex, kinds } = lexers[language];
    let cursor = 0;
    for (const match of text.matchAll(regex)) {
      const word = match[0];
      let kind = kinds[match.slice(1).findIndex((value) => value !== undefined)];
      if (kind === 'word') {
        const key = language === 'sql' || language === 'bash' ? word.toLowerCase() : word;
        if (keywords[language].has(key)) kind = 'keyword';
        else if (types.has(word)) kind = 'type';
        else if (/^\s*\(/.test(text.slice(match.index + word.length))) kind = 'func';
        else kind = '';
      }
      fragment.append(text.slice(cursor, match.index));
      token(fragment, kind, word);
      cursor = match.index + word.length;
    }
    fragment.append(text.slice(cursor));
  } else {
    fragment.append(text);
  }
  return fragment;
}
