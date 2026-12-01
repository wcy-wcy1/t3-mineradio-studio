import { button, copyButton, node, svgIcon } from './icons.js';
import { highlightCode } from './highlight.js';

export function safeExternalUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export function parseLocalFileTarget(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let filePath;
  try {
    filePath = decodeURIComponent(rawUrl.trim());
  } catch {
    return null;
  }
  if (/[\x00-\x1f\x7f]/.test(filePath)) return null;
  const isFileUrl = /^file:\/\/\//i.test(filePath);
  if (isFileUrl) filePath = filePath.slice(7).replace(/^\/(?=[a-z]:[/\\])/i, '');
  if (/^(?:https?|javascript|vbscript|data|blob|mailto|file):/i.test(filePath)) return null;
  if (!isFileUrl && /^[/\\]{2}/.test(filePath)) return null;
  const location = filePath.match(/(?:#L(\d+)(?:-L?\d+)?|:(\d+))$/i);
  if (location) filePath = filePath.slice(0, -location[0].length);
  const basename = filePath.split(/[/\\]/).at(-1);
  if (!basename || basename === '.' || basename === '..' || /[?<>|"*]/.test(filePath)
      || filePath.replace(/^[a-z]:[/\\]/i, '').includes(':')) return null;
  if (!isFileUrl && !/[/\\]/.test(filePath) && !/\.[\w-]+$|^(?:README|LICENSE|Makefile|Dockerfile)$/i.test(basename)) return null;
  const line = Number(location?.[1] || location?.[2]);
  return { filePath, line: Number.isSafeInteger(line) && line > 0 ? line : undefined };
}

function appendInline(parent, text, onOpenFile, allowLinks = true) {
  // Raw HTML stays text. Markdown can only create the elements listed here.
  const pattern = /\\(?<escape>[\\*_~\x60\[\]()])|(?<ticks>\x60+)(?<code>.+?)\k<ticks>|\[(?<label>(?:\\.|[^\[\]\\])+)\]\((?<url>(?:[^()]|\([^()]*\))*)\)|(?<bold>\*\*|__)(?=\S)(?<strong>.+?)\k<bold>|(?<italic>\*|_)(?=\S)(?<em>.+?)\k<italic>/g;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(index, match.index));
    const { escape, code, label, url, strong, em } = match.groups;
    if (escape) parent.append(escape);
    else if (code !== undefined) parent.append(node('code', '', code));
    else if (label !== undefined) {
      const href = allowLinks && safeExternalUrl(url);
      if (href) {
        const link = node('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        appendInline(link, label, undefined, false);
        parent.append(link);
      } else {
        const target = allowLinks && onOpenFile && parseLocalFileTarget(url);
        if (target) {
          const link = button('', () => onOpenFile(target), 'mr-file-link');
          link.title = target.filePath + (target.line ? ':' + target.line : '');
          appendInline(link, label, undefined, false);
          parent.append(link);
        } else parent.append(match[0]);
      }
    } else {
      const inline = node(strong ? 'strong' : 'em');
      appendInline(inline, strong || em, onOpenFile, allowLinks);
      parent.append(inline);
    }
    index = match.index + match[0].length;
  }
  parent.append(text.slice(index));
}

export function markdown(source, report, depth = 0, options = {}) {
  const element = node('div', 'mr-markdown');
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const fence = /^\s{0,3}(\x60{3,}|~{3,})\s*([^\s]*)/;
  const heading = /^ {0,3}(#{1,6})\s+(.+)/;
  const quote = /^ {0,3}>\s?/;
  const list = /^ {0,3}([-+*]|\d+[.)])\s+(.+)/;
  const divider = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|');
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const code = line.match(fence);
    const title = line.match(heading);
    const listItem = line.match(list);
    if (code) {
      const content = [];
      const closing = new RegExp('^\\s{0,3}' + code[1][0] + '{' + code[1].length + ',}\\s*$');
      while (index < lines.length && !closing.test(lines[index])) content.push(lines[index++]);
      if (index < lines.length) index++;
      const text = content.join('\n');
      const block = node('div', 'mr-code');
      const header = node('div', 'mr-code-header');
      header.append(node('small', '', code[2] || '代码'), copyButton(text, report, true));
      const pre = node('pre');
      const codeElement = node('code');
      codeElement.append(highlightCode(text, code[2]));
      pre.append(codeElement);
      block.append(header, pre);
      if (content.length > 18) {
        const expandLabel = '展开全部 ' + content.length + ' 行';
        block.classList.add('is-collapsed');
        const toggle = button(expandLabel, () => {
          const collapsed = block.classList.toggle('is-collapsed');
          toggle.textContent = collapsed ? expandLabel : '收起代码';
          toggle.setAttribute('aria-expanded', String(!collapsed));
        }, 'mr-code-toggle');
        toggle.setAttribute('aria-expanded', 'false');
        block.append(toggle);
      }
      element.append(block);
    } else if (title) {
      const label = node('h' + title[1].length);
      appendInline(label, title[2], options.onOpenFile);
      element.append(label);
    } else if (depth < 8 && quote.test(line)) {
      const content = [line.replace(quote, '')];
      while (quote.test(lines[index] || '')) content.push(lines[index++].replace(quote, ''));
      const block = node('blockquote');
      block.append(markdown(content.join('\n'), report, depth + 1, options));
      element.append(block);
    } else if (listItem) {
      const ordered = /^\d/.test(listItem[1]);
      const block = node(ordered ? 'ol' : 'ul');
      if (ordered) block.start = parseInt(listItem[1], 10);
      let item = listItem;
      do {
        const row = node('li');
        const task = item[2].match(/^\[([ xX])\]\s+/);
        if (task) {
          const checked = task[1] !== ' ';
          const mark = node('span', 'mr-task-mark');
          mark.setAttribute('role', 'img');
          mark.setAttribute('aria-label', checked ? '已完成' : '未完成');
          mark.append(svgIcon(checked ? 'squareCheck' : 'square'));
          row.append(mark);
        }
        appendInline(row, task ? item[2].slice(task[0].length) : item[2], options.onOpenFile);
        block.append(row);
        item = (lines[index] || '').match(list);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        index++;
      } while (item);
      element.append(block);
    } else if (line.includes('|') && divider.test(lines[index] || '')) {
      const table = node('table');
      const head = table.createTHead().insertRow();
      for (const value of cells(line)) {
        const cell = node('th');
        appendInline(cell, value.trim(), options.onOpenFile);
        head.append(cell);
      }
      const body = table.createTBody();
      index++;
      while (lines[index]?.includes('|') && lines[index].trim()) {
        const row = body.insertRow();
        for (const value of cells(lines[index++])) appendInline(row.insertCell(), value.trim(), options.onOpenFile);
      }
      element.append(table);
    } else {
      const paragraph = node('p');
      appendInline(paragraph, line, options.onOpenFile);
      while (index < lines.length && lines[index].trim() && ![fence, heading, quote, list].some((rule) => rule.test(lines[index]))
          && !divider.test(lines[index + 1] || '')) {
        paragraph.append(lines[index - 1].endsWith('  ') ? node('br') : ' ');
        appendInline(paragraph, lines[index++], options.onOpenFile);
      }
      element.append(paragraph);
    }
  }
  return element;
}
