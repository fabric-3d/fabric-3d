// Markdown for chat messages (CommonMark blocks and inlines plus the GFM table,
// task list, strikethrough and autolink extensions).
//
// Safety: `parse` returns a plain tree, and `render` builds DOM only with
// createElement, createTextNode and fixed attribute names. Nothing is ever
// inserted as active HTML. HTML is parsed in an inert template, then rebuilt
// from allowed elements and fixed attributes. Links carry validated http(s)
// URLs in `data-external-href`; images are drawn only from raster `data:`
// URLs, which the app's CSP already allows. Plain functions, so Node tests can
// load them.
(root => {
  const MAX_DEPTH = 12; // nested blockquotes and lists past this are text
  const LINK_SCAN = 2000; // longest link label looked for
  const punctuation = /[!-/:-@[-`{-~]/;
  const unicodePunctuation = /[\p{P}\p{S}]/u;
  const whitespace = /\s/;
  const htmlVoid = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const htmlBlock = /^ {0,3}<(?:address|article|aside|blockquote|body|caption|center|details|dialog|div|dl|fieldset|figure|footer|form|h[1-6]|head|header|hr|html|iframe|li|main|nav|ol|p|pre|script|section|style|summary|table|ul)(?=[\s/>])/i;

  // Find one HTML fragment, leaving browser HTML parsing to the inert template.
  // Quoted > characters must not terminate a tag. Incomplete streamed fragments
  // consume the available suffix; they are parsed again when more text arrives.
  function htmlAt(text, index) {
    const tags = /<!--[\s\S]*?(?:-->|$)|<!doctype\b[^>]*>|<\/?([a-z][\w:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*\/?\s*>/ig;
    tags.lastIndex = index;
    const first = tags.exec(text);
    if (!first || first.index !== index) return null;
    const name = first[1]?.toLowerCase();
    if (!name || /^<\//.test(first[0]) || /\/\s*>$/.test(first[0]) || htmlVoid.has(name)) return {raw:first[0],end:tags.lastIndex};
    let depth = 1, next;
    while ((next = tags.exec(text))) {
      if (next[1]?.toLowerCase() !== name || /\/\s*>$/.test(next[0])) continue;
      depth += /^<\//.test(next[0]) ? -1 : 1;
      if (!depth) return {raw:text.slice(index,tags.lastIndex),end:tags.lastIndex};
    }
    return {raw:text.slice(index),end:text.length};
  }

  // Block structure ----------------------------------------------------------

  const isBlank = line => !/\S/.test(line);
  const indentOf = line => line.length - line.trimStart().length;
  // Tabs in a line's indentation become spaces at 4-column stops.
  function expandIndent(line) {
    if (!line.includes('\t')) return line;
    let column = 0, index = 0;
    while (index < line.length && (line[index] === ' ' || line[index] === '\t')) {
      column = line[index] === '\t' ? column + 4 - column % 4 : column + 1;
      index++;
    }
    return ' '.repeat(column) + line.slice(index);
  }
  const stripIndent = (line, count) => {
    let index = 0;
    while (index < count && line[index] === ' ') index++;
    return line.slice(index);
  };

  function fenceStart(line) {
    const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match || (match[2][0] === '`' && match[3].includes('`'))) return null;
    return {indent: match[1].length, fence: match[2], lang: match[3].trim().split(/\s+/)[0] ?? ''};
  }
  function fenceEnd(line, open) {
    const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return !!match && match[1][0] === open.fence[0] && match[1].length >= open.fence.length;
  }
  function heading(line) {
    const match = /^ {0,3}(#{1,6})(?:[ \t]|$)/.exec(line);
    if (!match) return null;
    let text = line.slice(match[0].length).trim();
    // An optional closing run of #s, when it stands apart from the text.
    let end = text.length;
    while (end > 0 && text[end - 1] === '#') end--;
    if (end === 0) text = '';
    else if (end < text.length && (text[end - 1] === ' ' || text[end - 1] === '\t')) text = text.slice(0, end).trimEnd();
    return {type: 'heading', level: match[1].length, text};
  }
  const isRule = line => /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(line);
  const setextLevel = line => {
    const match = /^ {0,3}(={3,}|-{3,})[ \t]*$/.exec(line);
    return match ? (match[1][0] === '=' ? 1 : 2) : 0;
  };
  const quoteMarker = /^ {0,3}> ?/;
  function listMarker(line) {
    const match = /^( {0,3})([-+*]|(\d{1,9})([.)]))(?=[ \t]|$)/.exec(line);
    if (!match) return null;
    const rest = line.slice(match[0].length);
    const spaces = indentOf(rest);
    const width = match[0].length;
    const empty = isBlank(rest);
    // One to four spaces after the marker set the content column; more mean
    // indented code inside the item, which starts one space after the marker.
    const gap = empty || spaces > 4 ? 1 : spaces;
    return {
      ordered: !!match[3], start: match[3] ? Number(match[3]) : 1, char: match[4] ?? match[2],
      indent: match[1].length, content: width + gap, empty,
      first: empty ? '' : rest.slice(Math.min(gap, spaces)),
    };
  }

  // Splits a table row on unescaped pipes. `\|` is a literal pipe, in code
  // spans too, as in GFM.
  function tableCells(line) {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
    const cells = [];
    let cell = '';
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === '\\' && text[index + 1] === '|') { cell += '|'; index++; }
      else if (char === '|') { cells.push(cell.trim()); cell = ''; }
      else cell += char;
    }
    cells.push(cell.trim());
    return cells;
  }
  function tableAlignments(line) {
    if (!line.includes('-') || !/^[\s|:-]+$/.test(line)) return null;
    const cells = tableCells(line);
    if (!cells.every(cell => /^:?-+:?$/.test(cell))) return null;
    return cells.map(cell => cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : cell.startsWith(':') ? 'left' : null);
  }
  function tableStart(lines, index) {
    const header = lines[index], delimiter = lines[index + 1];
    if (delimiter === undefined || !header.includes('|') || indentOf(header) > 3) return null;
    const align = tableAlignments(delimiter);
    if (!align) return null;
    const cells = tableCells(header);
    return cells.length === align.length ? {cells, align} : null;
  }

  // Whether a line ends a paragraph by starting another block.
  function interrupts(lines, index) {
    const line = lines[index];
    if (htmlBlock.test(line) || fenceStart(line) || heading(line) || isRule(line) || quoteMarker.test(line) || tableStart(lines, index)) return true;
    const marker = listMarker(line);
    return !!marker && !marker.empty && (!marker.ordered || marker.start === 1);
  }

  function parseBlocks(lines, depth) {
    const blocks = [];
    let index = 0, blank = false;
    let htmlSource, htmlOffsets;
    const push = block => {
      block.blankBefore = blank && blocks.length > 0;
      blank = false;
      blocks.push(block);
    };
    while (index < lines.length) {
      const line = lines[index];
      if (isBlank(line)) { blank = true; index++; continue; }

      const fence = fenceStart(line);
      if (fence) {
        const body = [];
        let closed = false;
        for (index++; index < lines.length; index++) {
          if (fenceEnd(lines[index], fence)) { closed = true; index++; break; }
          body.push(stripIndent(lines[index], fence.indent));
        }
        push({type: 'code', lang: fence.lang, text: body.join('\n'), open: !closed});
        continue;
      }
      if (indentOf(line) >= 4) {
        const body = [];
        while (index < lines.length && (isBlank(lines[index]) || indentOf(lines[index]) >= 4)) body.push(stripIndent(lines[index++], 4));
        while (body.length && isBlank(body[body.length - 1])) body.pop();
        push({type: 'code', lang: '', text: body.join('\n'), open: false});
        continue;
      }
      if (htmlBlock.test(line)) {
        if (htmlSource === undefined) {
          htmlSource = lines.join('\n');
          let offset = 0;
          htmlOffsets = lines.map(value => { const start=offset; offset+=value.length+1; return start; });
        }
        const start = htmlOffsets[index] + line.indexOf('<');
        const fragment = htmlAt(htmlSource,start);
        if (fragment) {
          // Consume the complete final line too: it may contain sibling tags.
          let end = index+1;
          while (end < lines.length && htmlOffsets[end] < fragment.end) end++;
          push({type:'html',raw:htmlSource.slice(start,end < lines.length ? htmlOffsets[end]-1 : htmlSource.length)});
          index=end;
          continue;
        }
      }
      const title = heading(line);
      if (title) { push(title); index++; continue; }
      if (isRule(line)) { push({type: 'rule'}); index++; continue; }

      if (depth < MAX_DEPTH && quoteMarker.test(line)) {
        const inner = [];
        let fenced = null;
        while (index < lines.length) {
          const next = lines[index];
          if (quoteMarker.test(next)) {
            const content = next.replace(quoteMarker, '');
            if (fenced) { if (fenceEnd(content, fenced)) fenced = null; } else fenced = fenceStart(content);
            inner.push(content);
          } else if (!fenced && !isBlank(next) && inner.length && !isBlank(inner[inner.length - 1]) && !interrupts(lines, index) && !listMarker(next)) {
            inner.push(next); // a lazy continuation of the quoted paragraph
          } else break;
          index++;
        }
        push({type: 'quote', children: parseBlocks(inner, depth + 1)});
        continue;
      }

      const marker = depth < MAX_DEPTH ? listMarker(line) : null;
      if (marker) {
        const list = {type: 'list', ordered: marker.ordered, start: marker.start, loose: false, items: []};
        let gap = false;
        while (index < lines.length) {
          const item = listMarker(lines[index]);
          if (!item || item.ordered !== list.ordered || item.char !== marker.char) break;
          if (gap) list.loose = true;
          const body = [item.first];
          let fenced = fenceStart(item.first);
          for (index++; index < lines.length; index++) {
            const next = lines[index];
            if (isBlank(next)) { body.push(''); continue; }
            if (indentOf(next) >= item.content) {
              const content = next.slice(item.content);
              if (fenced) { if (fenceEnd(content, fenced)) fenced = null; } else fenced = fenceStart(content);
              body.push(content);
              continue;
            }
            const previous = body[body.length - 1];
            if (!fenced && !isBlank(previous) && !interrupts(lines, index) && !listMarker(next)) { body.push(next.trimStart()); continue; }
            break;
          }
          gap = false;
          while (body.length > 1 && isBlank(body[body.length - 1])) { body.pop(); gap = true; }
          const entry = {checked: null, children: []};
          const task = /^\[([ xX])\](?=[ \t]|$)[ \t]*/.exec(body[0]);
          if (task && (body[0].length > task[0].length || body.length > 1)) {
            entry.checked = task[1] !== ' ';
            body[0] = body[0].slice(task[0].length);
          }
          entry.children = parseBlocks(body, depth + 1);
          if (entry.children.some(child => child.blankBefore)) list.loose = true;
          list.items.push(entry);
        }
        push(list);
        continue;
      }

      const table = tableStart(lines, index);
      if (table) {
        const rows = [];
        for (index += 2; index < lines.length; index++) {
          const next = lines[index];
          if (isBlank(next) || (!next.includes('|') && interrupts(lines, index))
            || fenceStart(next) || heading(next) || quoteMarker.test(next)) break;
          const cells = tableCells(next).slice(0, table.cells.length);
          while (cells.length < table.cells.length) cells.push('');
          rows.push(cells);
        }
        push({type: 'table', align: table.align, header: table.cells, rows});
        continue;
      }

      const text = [line.trimStart()];
      let level = 0;
      for (index++; index < lines.length; index++) {
        const next = lines[index];
        if (isBlank(next)) break;
        if ((level = setextLevel(next))) { index++; break; }
        if (interrupts(lines, index)) break;
        text.push(next.trimStart());
      }
      const value = text.join('\n').trimEnd();
      push(level ? {type: 'heading', level, text: value} : {type: 'paragraph', text: value});
    }
    return blocks;
  }

  // Inline content -----------------------------------------------------------

  const named = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
    hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', times: '×', rarr: '→', larr: '←'};
  const entityPattern = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/y;
  function entityAt(text, index) {
    entityPattern.lastIndex = index;
    const match = entityPattern.exec(text);
    if (!match) return null;
    if (match[3]) return Object.hasOwn(named, match[3]) ? {value: named[match[3]], length: match[0].length} : null;
    const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return {value: valid ? String.fromCodePoint(code) : '�', length: match[0].length};
  }
  // Backslash escapes and entities, for link destinations and titles.
  function unescape(text) {
    let out = '';
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === '\\' && punctuation.test(text[index + 1] ?? '')) { out += text[++index]; continue; }
      const entity = char === '&' ? entityAt(text, index) : null;
      if (entity) { out += entity.value; index += entity.length - 1; continue; }
      out += char;
    }
    return out;
  }

  const runLength = (text, index, char) => {
    let end = index;
    while (text[end] === char) end++;
    return end - index;
  };
  // The end of the code span opened by the backtick run at `index`, or -1.
  // `missing` remembers, per run length, the earliest place a search found no
  // closer after it, which keeps a message full of stray backticks linear.
  function codeSpanEnd(text, index, length, missing) {
    if (missing.get(length) <= index) return -1;
    let at = index + length;
    while ((at = text.indexOf('`', at)) !== -1) {
      const run = runLength(text, at, '`');
      if (run === length) return at;
      at += run;
    }
    missing.set(length, Math.min(index, missing.get(length) ?? Infinity));
    return -1;
  }
  function codeSpanText(text) {
    const value = text.replace(/\n/g, ' ');
    return value.length > 2 && value[0] === ' ' && value[value.length - 1] === ' ' && /[^ ]/.test(value) ? value.slice(1, -1) : value;
  }

  // The `]` that closes the bracket at `index`, skipping escapes and code spans.
  function labelEnd(text, index, missing, lastBracket) {
    let depth = 1;
    const limit = Math.min(lastBracket, index + LINK_SCAN);
    for (let at = index + 1; at < limit; at++) {
      const char = text[at];
      if (char === '\\') { at++; continue; }
      if (char === '`') {
        const run = runLength(text, at, '`');
        const end = codeSpanEnd(text, at, run, missing);
        at = end === -1 ? at + run - 1 : end + run - 1;
        continue;
      }
      if (char === '[') depth++;
      else if (char === ']' && --depth === 0) return at;
    }
    return -1;
  }
  // `(destination "title")` right after a link label.
  function linkTail(text, index) {
    if (text[index] !== '(') return null;
    let at = index + 1;
    const skipSpace = () => { while (at < text.length && /[ \t\n]/.test(text[at])) at++; };
    skipSpace();
    let destination = '';
    if (text[at] === '<') {
      const end = text.indexOf('>', at + 1);
      if (end === -1) return null;
      destination = text.slice(at + 1, end);
      if (/[<\n]/.test(destination)) return null;
      at = end + 1;
    } else {
      let depth = 0;
      const start = at;
      for (; at < text.length; at++) {
        const char = text[at];
        if (char === '\\' && punctuation.test(text[at + 1] ?? '')) { at++; continue; }
        if (/[\s\u0000-\u001f]/.test(char)) break;
        if (char === '(') { if (++depth > 32) return null; }
        else if (char === ')') { if (depth === 0) break; depth--; }
      }
      if (depth !== 0) return null;
      destination = text.slice(start, at);
    }
    const beforeTitle = at;
    skipSpace();
    let title = '';
    const open = text[at];
    if (at > beforeTitle && (open === '"' || open === "'" || open === '(')) {
      const close = open === '(' ? ')' : open;
      let end = at + 1;
      for (; end < text.length && text[end] !== close; end++) if (text[end] === '\\') end++;
      if (end >= text.length) return null;
      title = unescape(text.slice(at + 1, end));
      at = end + 1;
      skipSpace();
    }
    if (text[at] !== ')') return null;
    return {destination: unescape(destination), title, end: at + 1};
  }

  const autolinkPattern = /<(https?:\/\/[^\s<>]*)>/iy;
  const bareUrlPattern = /(?:https?:\/\/|www\.)[^\s<]*/iy;
  // GFM extended autolinks drop trailing punctuation and unbalanced `)`.
  function trimUrl(url) {
    let end = url.length, open = 0, close = 0;
    for (const char of url) { if (char === '(') open++; else if (char === ')') close++; }
    while (end > 0) {
      const char = url[end - 1];
      if (/[?!.,:*_~'";]/.test(char)) end--;
      else if (char === ')' && close > open) { close--; end--; }
      else break;
    }
    return url.slice(0, end);
  }

  function flanking(text, index, length) {
    const before = index > 0 ? text[index - 1] : ' ';
    const after = text[index + length] ?? ' ';
    const spaceBefore = whitespace.test(before), spaceAfter = whitespace.test(after);
    const markBefore = unicodePunctuation.test(before), markAfter = unicodePunctuation.test(after);
    const left = !spaceAfter && (!markAfter || spaceBefore || markBefore);
    const right = !spaceBefore && (!markBefore || spaceAfter || markAfter);
    if (text[index] === '_') return {open: left && (!right || markBefore), close: right && (!left || markAfter)};
    return {open: left, close: right};
  }

  function parseInline(text, inLink = false, depth = 0) {
    const items = [];
    const missing = new Map();
    // Compute once: rescanning the suffix for every stray [ is quadratic.
    const lastBracket = text.lastIndexOf(']') + 1;
    let buffer = '';
    const flush = () => { if (buffer) items.push({type: 'text', value: buffer}); buffer = ''; };
    for (let index = 0; index < text.length;) {
      const char = text[index];
      if (char === '\\') {
        const next = text[index + 1];
        if (next === '\n') { flush(); items.push({type: 'break'}); index += 2; continue; }
        if (next !== undefined && punctuation.test(next)) { buffer += next; index += 2; continue; }
        buffer += char; index++; continue;
      }
      if (char === '`') {
        const run = runLength(text, index, '`');
        const end = codeSpanEnd(text, index, run, missing);
        if (end === -1) { buffer += '`'.repeat(run); index += run; continue; }
        flush();
        items.push({type: 'code', value: codeSpanText(text.slice(index + run, end))});
        index = end + run;
        continue;
      }
      if (char === '\n') {
        let end = buffer.length;
        while (end > 0 && buffer[end - 1] === ' ') end--;
        const hard = buffer.length - end >= 2;
        buffer = buffer.slice(0, end);
        flush();
        items.push({type: hard ? 'break' : 'softbreak'});
        index++;
        while (text[index] === ' ' || text[index] === '\t') index++;
        continue;
      }
      if (char === '*' || char === '_' || char === '~') {
        const run = runLength(text, index, char);
        if (char === '~' && run > 2) { buffer += text.slice(index, index + run); index += run; continue; }
        const {open, close} = flanking(text, index, run);
        flush();
        items.push({type: 'delimiter', char, count: run, length: run, open, close});
        index += run;
        continue;
      }
      if ((char === '[' && !inLink) || (char === '!' && text[index + 1] === '[')) {
        const image = char === '!';
        const start = image ? index + 1 : index;
        const end = labelEnd(text, start, missing, lastBracket);
        const tail = end === -1 ? null : linkTail(text, end + 1);
        if (tail && depth < MAX_DEPTH) {
          flush();
          const label = text.slice(start + 1, end);
          if (image) items.push({type: 'image', source: tail.destination, title: tail.title, alt: plainText(parseInline(label, true, depth + 1))});
          else items.push({type: 'link', href: tail.destination, title: tail.title, children: parseInline(label, true, depth + 1)});
          index = tail.end;
          continue;
        }
        buffer += char; index++; continue;
      }
      if (char === '<' && !inLink) {
        autolinkPattern.lastIndex = index;
        const match = autolinkPattern.exec(text);
        if (match) {
          flush();
          items.push({type: 'link', href: match[1], title: '', auto: true, children: [{type: 'text', value: match[1]}]});
          index += match[0].length;
          continue;
        }
      }
      if (char === '<') {
        const fragment=htmlAt(text,index);
        if(fragment){flush();items.push({type:'html',raw:fragment.raw});index=fragment.end;continue;}
      }
      if (char === '&') {
        const entity = entityAt(text, index);
        if (entity) { buffer += entity.value; index += entity.length; continue; }
      }
      if (!inLink && (char === 'h' || char === 'H' || char === 'w' || char === 'W') && (index === 0 || /[\s*_~(]/.test(text[index - 1]))) {
        bareUrlPattern.lastIndex = index;
        const match = bareUrlPattern.exec(text);
        const url = match ? trimUrl(match[0]) : '';
        if (url && /^(?:https?:\/\/|www\.)[\p{L}\p{N}]/iu.test(url)) {
          flush();
          items.push({type: 'link', href: /^www\./i.test(url) ? 'https://' + url : url, title: '', auto: true, children: [{type: 'text', value: url}]});
          index += url.length;
          continue;
        }
      }
      buffer += char;
      index++;
    }
    flush();
    emphasis(items);
    return tidy(items);
  }

  // CommonMark's "process emphasis" over the flat item list: each closer looks
  // back for the nearest compatible opener, and the items between them become
  // the children of a strong, em or del node.
  function emphasis(items) {
    const bottoms = new Map();
    let closerIndex = 0;
    while (closerIndex < items.length) {
      const closer = items[closerIndex];
      if (closer.type !== 'delimiter' || !closer.close || closer.count === 0) { closerIndex++; continue; }
      const key = closer.char + (closer.open ? '1' : '0') + (closer.length % 3);
      const bottom = bottoms.get(key) ?? -1;
      let found = -1;
      for (let index = closerIndex - 1; index > bottom; index--) {
        const opener = items[index];
        if (opener.type !== 'delimiter' || opener.char !== closer.char || !opener.open || opener.count === 0) continue;
        if (closer.char === '~') { if (opener.count === closer.count) { found = index; break; } continue; }
        const oddMatch = (opener.close || closer.open) && (opener.length + closer.length) % 3 === 0
          && !(opener.length % 3 === 0 && closer.length % 3 === 0);
        if (!oddMatch) { found = index; break; }
      }
      if (found === -1) { bottoms.set(key, closerIndex - 1); closerIndex++; continue; }
      const opener = items[found];
      const used = closer.char === '~' ? closer.count : opener.count >= 2 && closer.count >= 2 ? 2 : 1;
      const node = {type: closer.char === '~' ? 'del' : used === 2 ? 'strong' : 'em', children: items.splice(found + 1, closerIndex - found - 1)};
      items.splice(found + 1, 0, node);
      closerIndex = found + 2;
      opener.count -= used;
      closer.count -= used;
      let floor = found;
      if (opener.count === 0) { items.splice(found, 1); closerIndex--; floor = found - 1; }
      if (closer.count === 0) items.splice(closerIndex, 1);
      for (const [name, value] of bottoms) if (value > floor) bottoms.set(name, floor);
    }
  }

  // Unmatched delimiters become text, and neighbouring text merges.
  function tidy(items) {
    const out = [];
    for (const item of items) {
      const node = item.type === 'delimiter' ? {type: 'text', value: item.char.repeat(item.count)} : item;
      if (node.type === 'text' && !node.value) continue;
      if (node.children && node.type !== 'link') node.children = tidy(node.children);
      const last = out[out.length - 1];
      if (node.type === 'text' && last?.type === 'text') last.value += node.value;
      else out.push(node);
    }
    return out;
  }

  function plainText(nodes) {
    return nodes.map(node => node.type === 'text' || node.type === 'code' ? node.value
      : node.type === 'image' ? node.alt
      : node.type === 'break' || node.type === 'softbreak' ? ' '
      : plainText(node.children ?? [])).join('');
  }

  function inlineTree(block) {
    if (block.type === 'paragraph' || block.type === 'heading') return {...block, children: parseInline(block.text)};
    if (block.type === 'quote') return {...block, children: block.children.map(inlineTree)};
    if (block.type === 'list') return {...block, items: block.items.map(item => ({...item, children: item.children.map(inlineTree)}))};
    if (block.type === 'table') return {...block, header: block.header.map(cell => parseInline(cell)), rows: block.rows.map(row => row.map(cell => parseInline(cell)))};
    return block;
  }

  function parse(source) {
    const text = String(source ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '�');
    return {type: 'root', children: parseBlocks(text.split('\n').map(expandIndent), 0).map(inlineTree)};
  }

  // URLs ---------------------------------------------------------------------

  // An absolute http(s) URL, normalised, or null. Anything else (javascript:,
  // data:, file:, relative paths, credentials) is not a link.
  function safeHref(value) {
    const text = String(value ?? '').trim();
    if (text.length > 4096 || !/^https?:\/\/[^\s\u0000-\u001f\u007f<>"`\\]+$/i.test(text)) return null;
    try {
      const url = new URL(text);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return null;
      return url.href;
    } catch { return null; }
  }
  // Raster data URLs only: the CSP allows `data:` images, and these can't run script.
  function safeImage(value) {
    const text = String(value ?? '').trim();
    return text.length <= 8_000_000 && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(text) ? text : null;
  }
  function localHtml(value){
    let path=String(value??'');
    if(/^file:/i.test(path)){
      try{
        const url=new URL(path);
        if(url.hostname||url.username||url.password||url.search||url.hash)return null;
        path=decodeURIComponent(url.pathname);
        if(/^\/[a-z]:\//i.test(path))path=path.slice(1);
      }catch{return null;}
    }
    return path.length<=4096 && !/[\u0000-\u001f\u007f]/.test(path) && /^(?:\/|[a-z]:[\\/])/i.test(path) && /\.html?$/i.test(path)?path:null;
  }

  // DOM ----------------------------------------------------------------------

  // Builds the DOM for `source` (a string or a tree from `parse`) with `doc`.
  // `options.text(value)` turns plain text into nodes (the app marks @agent
  // mentions there); it is never called for code. `options.breaks` keeps
  // single line breaks, as chat messages expect.
  function render(source, doc, options = {}) {
    const tree = typeof source === 'string' ? (options.cache === false ? parse(source) : parseCached(source)) : source;
    const toText = options.text ?? (value => [doc.createTextNode(value)]);
    const element = (tag, className) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      return node;
    };
    const textNodes = value => toText(value).map(node => typeof node === 'string' ? doc.createTextNode(node) : node);

    const allowed = new Set('p div span h1 h2 h3 h4 h5 h6 strong b em i u s del small mark sub sup br hr blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td pre code details summary a img'.split(' '));
    const dropped = new Set('script style iframe frame frameset object embed svg math form input button textarea select option template link meta base head audio video source canvas noscript'.split(' '));
    function externalLink(href,title) {
      const link=element('a','md-link');
      link.setAttribute('data-external-href',href);
      link.setAttribute('role','link');
      link.setAttribute('tabindex','0');
      link.setAttribute('title',title ? title+'\n'+href : href);
      return link;
    }
    function localLink(href,title){
      const path=options.localFiles?localHtml(href):null;
      if(!path)return null;
      const link=externalLink(path,title);
      link.removeAttribute('data-external-href');link.setAttribute('data-local-html',path);
      return link;
    }
    function html(parent,raw,linked=false) {
      if(raw.length>1_000_000){parent.append(doc.createTextNode('[HTML content is too large to display]'));return;}
      const template=doc.createElement('template');
      // The only HTML sink is detached, inert and never inserted into chat.
      template.innerHTML=raw;
      let remaining=20000;
      function copy(target,node,depth,inLink,inCode=false) {
        if(--remaining<0 || depth>64)return;
        if(node.nodeType===3){target.append(...(inCode?[doc.createTextNode(node.textContent)]:textNodes(node.textContent)));return;}
        if(node.nodeType!==1)return;
        const tag=node.localName.toLowerCase();
        if(dropped.has(tag) || node.namespaceURI!=='http://www.w3.org/1999/xhtml')return;
        if(!allowed.has(tag)){for(const child of node.childNodes)copy(target,child,depth+1,inLink,inCode);return;}
        if(tag==='a'){
          const href=inLink?null:safeHref(node.getAttribute('href'));
          const link=href?externalLink(href,node.getAttribute('title')):inLink?null:localLink(node.getAttribute('href'),node.getAttribute('title'));
          for(const child of node.childNodes)copy(link||target,child,depth+1,inLink||!!link,inCode);
          if(link)target.append(link);
          return;
        }
        if(tag==='img'){
          inline(target,[{type:'image',source:node.getAttribute('src')||'',alt:node.getAttribute('alt')||'',title:node.getAttribute('title')||''}],inLink);
          return;
        }
        const clean=element(tag);
        if(tag==='ol' && /^-?\d{1,8}$/.test(node.getAttribute('start')||''))clean.setAttribute('start',node.getAttribute('start'));
        if(tag==='details' && node.hasAttribute('open'))clean.setAttribute('open','');
        if(tag==='td'||tag==='th'){
          for(const key of ['colspan','rowspan']){
            const n=Number(node.getAttribute(key));
            if(Number.isInteger(n)&&n>=1&&n<=100)clean.setAttribute(key,String(n));
          }
          const align=node.getAttribute('align');
          if(['left','right','center'].includes(align))clean.setAttribute('data-align',align);
        }
        for(const child of node.childNodes)copy(clean,child,depth+1,inLink,inCode||tag==='pre'||tag==='code');
        if(tag==='table'){const wrap=element('div','md-table');wrap.append(clean);target.append(wrap);}
        else target.append(clean);
      }
      for(const child of template.content.childNodes)copy(parent,child,0,linked);
    }

    function inline(parent, nodes, linked = false) {
      for (const node of nodes) {
        switch (node.type) {
          case 'text': parent.append(...textNodes(node.value)); break;
          case 'html': html(parent,node.raw,linked); break;
          case 'code': { const code = element('code'); code.textContent = node.value; parent.append(code); break; }
          case 'break': parent.append(element('br')); break;
          case 'softbreak': parent.append(options.breaks ? element('br') : doc.createTextNode('\n')); break;
          case 'strong': case 'em': case 'del': {
            const wrap = element(node.type === 'del' ? 's' : node.type);
            inline(wrap, node.children, linked);
            parent.append(wrap);
            break;
          }
          case 'link': {
            const href = linked ? null : safeHref(node.href);
            if (!href) {
              const link=linked?null:localLink(node.href,node.title);
              if(link){inline(link,node.children,true);parent.append(link);}else inline(parent,node.children,linked);
              break;
            }
            if(!linked&&!node.noPreview&&options.image&&/\.(?:png|jpe?g|webp)(?:[?#]|$)/i.test(href)){
              const preview=options.image({source:href,alt:plainText(node.children),title:node.title});
              if(preview){parent.append(preview);break;}
            }
            const link = externalLink(href,node.title);
            if (node.auto) link.append(doc.createTextNode(node.children.map(child => child.value).join('')));
            else inline(link, node.children, true);
            parent.append(link);
            break;
          }
          case 'image': {
            const data = safeImage(node.source);
            if (data) {
              const image = element('img', 'md-image');
              image.setAttribute('alt', node.alt);
              if (node.title) image.setAttribute('title', node.title);
              image.setAttribute('src', data);
              parent.append(image);
              break;
            }
            const href=safeHref(node.source);
            const preview=href&&options.image?.({...node,source:href});
            if(preview){parent.append(preview);break;}
            // A renderer without a native image resolver keeps an external link.
            const label = node.alt || node.source;
            inline(parent, [{type: 'link', noPreview:true, href: node.source, title: node.title, children: [{type: 'text', value: label}]}], linked);
            break;
          }
        }
      }
    }

    function block(parent, node, tight) {
      switch (node.type) {
        case 'html': html(parent,node.raw); break;
        case 'paragraph':
          if (tight) { inline(parent, node.children); break; }
          { const paragraph = element('p'); inline(paragraph, node.children); parent.append(paragraph); }
          break;
        case 'heading': { const title = element('h' + node.level); inline(title, node.children); parent.append(title); break; }
        case 'rule': parent.append(element('hr')); break;
        case 'code': {
          const wrap = element('div', 'md-code');
          const bar = element('div', 'md-code-bar');
          const lang = element('span', 'md-code-lang');
          lang.textContent = node.lang || 'text';
          const copy = element('button', 'md-code-copy');
          copy.setAttribute('type', 'button');
          copy.setAttribute('data-copy-code', '');
          copy.setAttribute('aria-label', 'Copy code');
          copy.textContent = 'Copy';
          bar.append(lang, copy);
          const pre = element('pre');
          const code = element('code');
          code.textContent = node.text;
          pre.append(code);
          wrap.append(bar, pre);
          parent.append(wrap);
          break;
        }
        case 'quote': {
          const quote = element('blockquote');
          for (const child of node.children) block(quote, child, false);
          parent.append(quote);
          break;
        }
        case 'list': {
          const list = element(node.ordered ? 'ol' : 'ul');
          if (node.ordered && node.start !== 1) list.setAttribute('start', String(node.start));
          if (node.items.some(item => item.checked !== null)) list.className = 'md-tasks';
          for (const item of node.items) {
            const entry = element('li');
            if (item.checked !== null) {
              entry.className = 'md-task';
              const box = element('input');
              box.setAttribute('type', 'checkbox');
              box.setAttribute('disabled', '');
              if (item.checked) box.setAttribute('checked', '');
              box.setAttribute('aria-label', item.checked ? 'Done' : 'Not done');
              entry.append(box);
            }
            for (const child of item.children) block(entry, child, !node.loose);
            list.append(entry);
          }
          parent.append(list);
          break;
        }
        case 'table': {
          const wrap = element('div', 'md-table');
          const table = element('table');
          const row = (cells, tag) => {
            const tr = element('tr');
            cells.forEach((cell, index) => {
              const td = element(tag);
              if (node.align[index]) td.setAttribute('data-align', node.align[index]);
              inline(td, cell);
              tr.append(td);
            });
            return tr;
          };
          const head = element('thead');
          head.append(row(node.header, 'th'));
          table.append(head);
          if (node.rows.length) {
            const body = element('tbody');
            for (const cells of node.rows) body.append(row(cells, 'td'));
            table.append(body);
          }
          wrap.append(table);
          parent.append(wrap);
          break;
        }
      }
    }

    const fragment = doc.createDocumentFragment();
    for (const node of tree.children) block(fragment, node, false);
    for(const link of fragment.querySelectorAll('[data-external-href]')){
      const url=link.getAttribute('data-external-href');
      if(!/^\/s\/[A-Za-z0-9_-]{32}\/$/.test(new URL(url).pathname))continue;
      const copy=element('button','md-copy-link');copy.type='button';
      copy.setAttribute('data-copy-link',url);copy.setAttribute('aria-label','Copy share link');copy.textContent='Copy link';
      link.after(copy);
    }
    return fragment;
  }

  // Chat re-renders every message on each update; parsed trees are reused.
  const cache = new Map();
  let cacheSize=0;
  function parseCached(source) {
    let tree = cache.get(source);
    if (tree) { cache.delete(source); cache.set(source, tree); return tree; }
    tree = parse(source);
    if(source.length>256000)return tree;
    cache.set(source, tree);
    cacheSize+=source.length;
    while (cache.size > 300 || cacheSize>2_000_000){const oldest=cache.keys().next().value;cache.delete(oldest);cacheSize-=oldest.length;}
    return tree;
  }

  const api = {parse, parseInline, render, safeHref, safeImage, localHtml};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FabricMarkdown = api;
})(typeof window === 'undefined' ? globalThis : window);
