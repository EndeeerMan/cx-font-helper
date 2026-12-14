// Per-frame processing only. Never call course or answer services.
function runHelper(doc, loc) {
  if (loc.protocol !== 'https:' || !/(^|\.)chaoxing\.com$/i.test(loc.hostname) ||
      !/\/(?:work\/doHomeWorkNew|mooc2\/work\/dowork|mooc2\/exam\/preview)\/?$/i.test(loc.pathname)) return;
  const marker = 'data-cx-font-fix';
  const selector = '[' + marker + ']';
  const owner = '.font-cxsecret';
  const titleSelector = '.Zy_TItle .clearfix';
  const typeSelector = 'input[id^="answertype"]';
  const structureSelector = typeSelector + ',.Zy_TItle,.clearfix';
  // Only validate literal labels. OCS groups both 2 and 4 as completion.
  const chapterTypes = {
    0:['单选题'], 1:['多选题'], 2:['填空题','简答题'], 3:['判断题'], 4:['简答题','填空题'],
    5:['名词解释'], 6:['论述题'], 7:['计算题'], 8:['其他题'], 9:['分录题'], 10:['资料题'],
    11:['连线题'], 14:['完形填空'], 15:['阅读理解'], 20:['共用选项题']
  };
  const skip = 'script,style,noscript,textarea,select,option,input,[contenteditable]:not([contenteditable="false"]),svg,math,mjx-container,.MathJax,.katex';
  if (doc.querySelector('style[data-cx-font-sheet]')) return;
  const processed = new WeakMap();
  const tasks = new Map();
  const dirty = new Set();
  const warnings = new Set();
  let source = '', styleNode = null, stylesChanged = true, active = null;
  const warn = message => {
    if (warnings.has(message)) return;
    warnings.add(message);
    console.warn('[超星字体校正]', message);
  };
  // Start unpacking before the parser reaches the questions.
  if (!referenceTask) {
    referenceTask = loadReference();
    referenceTask.catch(() => { referenceTask = null; });
  }

  function fallbackStyle() {
    if (styleNode?.isConnected || !doc.head) return;
    styleNode = doc.createElement('style');
    styleNode.setAttribute('data-cx-font-sheet', '1.2.2');
    // A cloned title is read via textContent. The original glyphs may appear
    // in CSS-generated content, never in hidden text nodes or image URLs.
    styleNode.textContent =
      '[data-cx-preview]::before{content:attr(data-cx-preview);font-family:"font-cxsecret"!important}' +
      '[data-cx-preview]>[data-cx-readable]{display:inline!important;font-size:0!important;letter-spacing:0!important;line-height:0!important}' +
      '[data-cx-font-fix="retained"] [data-cx-preview]{text-decoration:underline dotted #b97900}';
    doc.head.append(styleNode);
  }

  function findFont() {
    for (const el of Array.from(doc.querySelectorAll('style')).reverse()) {
      if (el === styleNode || !el.textContent.includes('font-cxsecret') || el.sheet?.disabled) continue;
      let rules;
      try { rules = Array.from(el.sheet?.cssRules || []); } catch { continue; }
      for (const rule of rules.reverse()) {
        if (rule.type !== 5 || rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim() !== 'font-cxsecret') continue;
        const url = rule.style.getPropertyValue('src');
        const match = url.match(/url\(\s*['"]?data:[^,]*?;base64,([a-zA-Z0-9+/=\s]+?)['"]?\s*\)/i);
        if (match) return match[1].replace(/\s/g, '');
        return ''; // Do not apply an older mapping to a new, unsupported font.
      }
    }
    return '';
  }

  function getTask(key) {
    if (tasks.has(key)) return tasks.get(key);
    if (tasks.size >= 3) tasks.delete(tasks.keys().next().value);
    const task = {coverage:null, face:null, failed:false};
    tasks.set(key, task);
    try {
      const font = openFont(key);
      task.coverage = font.coverage; // Synchronous for the normal sfnt case.
      prepareFace(key, font).then(face => {
        task.face = face;
        task.coverage = face.coverage;
      }, () => { task.failed = true; }).then(() => {
        if (active !== task) return;
        doc.querySelectorAll(selector).forEach(root => dirty.add(root));
        flush();
      });
    } catch {
      task.failed = true;
    }
    return task;
  }

  function claim(el) {
    if (!el.isConnected || el.closest(skip)) return;
    if (el.matches(owner)) {
      fallbackStyle();
      el.setAttribute(marker,'pending');
      el.classList.remove('font-cxsecret');
    }
    if (el.hasAttribute(marker)) dirty.add(el);
  }
  function collect(node) {
    if (node.nodeType !== 1 || !node.isConnected) return;
    if (node.matches('style,head') || node.querySelector('style')) stylesChanged = true;
    if (node.matches(owner + ',' + selector)) claim(node);
    node.querySelectorAll(owner + ',' + selector).forEach(claim);
  }

  function previewOf(node) {
    const inner = node.parentElement;
    return inner.matches('[data-cx-readable]') && inner.parentElement?.matches('[data-cx-preview]') &&
      inner.childNodes.length === 1 && inner.parentElement.childNodes.length === 1 ? inner.parentElement : null;
  }
  function originalText(node) {
    const prev = processed.get(node);
    if (prev?.rendered === node.data) return prev.raw;
    // Cloning a pending question copies the preview but loses its WeakMap entry.
    if (!prev && node.data.includes('〔待核字〕')) return previewOf(node)?.getAttribute('data-cx-preview') ?? node.data;
    return node.data;
  }

  // While the font is missing, exempt only a verified header's character
  // range, even if it spans inline elements or shares a node with the body.
  function chapterPrefix(title, lengths) {
    const item = title.closest('.TiMu');
    if (!item || item.querySelector(titleSelector) !== title) return;
    const inputs = item.querySelectorAll(typeSelector);
    if (inputs.length !== 1 || inputs[0].closest('.TiMu') !== item) return;
    const type = inputs[0].value.trim();
    if (!Object.hasOwn(chapterTypes, type)) return;
    const scan = doc.createTreeWalker(title, 5); // elements and text
    let text = '';
    const spans = [];
    while (text.length < 64 && !text.includes('】')) {
      const node = scan.nextNode();
      if (!node) return;
      if (node.nodeType === 1) {
        // An image or other content before the label makes it ambiguous.
        if (!node.matches('span,b,strong,i,em,u,font,small')) return;
        continue;
      }
      const raw = originalText(node);
      spans.push({node, start:text.length, size:raw.length});
      text += raw.slice(0, 64 - text.length);
    }
    const match = /^\s*(?:\d{1,3}[.。、\s]\s*)?【([^】]{3,5})】/u.exec(text);
    if (!match || !chapterTypes[type].includes(match[1])) return;
    for (const {node,start,size} of spans) lengths.set(node, Math.min(size, match[0].length - start));
  }
  function write(node, raw, rendered, uncertain) {
    const preview = previewOf(node);
    if (node.data !== rendered) node.data = rendered;
    if (uncertain) {
      let box = preview;
      if (!box) {
        box = doc.createElement('span');
        const payload = doc.createElement('span');
        payload.setAttribute('data-cx-readable', '');
        box.append(payload);
        node.replaceWith(box);
        payload.append(node);
      }
      if (box.getAttribute('data-cx-preview') !== raw) box.setAttribute('data-cx-preview', raw);
      box.title = '字体尚未确认，复制或提取时用〔待核字〕标记';
    } else if (preview) {
      preview.replaceWith(node);
    }
    processed.set(node,{raw, rendered});
  }

  // Some chapter options contain a literal U+2014 outside the font's cmap.
  // Check the complete proposed option, excluding the separate A/B/C label.
  // Keep the original dash in processed.raw in case a later edit makes a range.
  function fixNumericMinus(root, edits) {
    if (!edits.some(edit => edit.rendered.includes('—'))) return;
    const proposals = new Map(edits.map(edit => [edit.node, edit.rendered]));
    for (const edit of edits) {
      if (!edit.rendered.includes('—')) continue;
      const option = edit.node.parentElement.closest('li.before-after > .after');
      if (!option || !root.contains(option) || option.querySelector(skip + ',' + selector +
          ',:not(span,b,strong,i,em,u,font,small)')) continue;
      const walker = doc.createTreeWalker(option, 4);
      let text = '';
      for (let node; (node = walker.nextNode());) text += proposals.get(node) ?? node.data;
      if (/^\s*—(?:\d+(?:\.\d+)?|\.\d+)\s*$/u.test(text)) {
        edit.rendered = edit.rendered.replace('—', '-');
      }
    }
  }

  function apply(root, task) {
    if (!root.isConnected || !root.hasAttribute(marker) || root.closest(skip)) return;
    const coverage = task?.coverage;
    const face = task?.face;
    const chars = new Set(), edits = [], titles = new Set(), prefixes = new Map();
    const walker = doc.createTreeWalker(root, 4);
    for (let node; (node = walker.nextNode());) {
      const parent = node.parentElement;
      if (!parent || parent.closest(skip) || parent.closest(selector) !== root) continue;
      const raw = originalText(node);
      if (!processed.has(node) && !raw.trim()) continue;
      const title = !coverage && parent.closest(titleSelector);
      if (title && !titles.has(title)) {
        titles.add(title);
        chapterPrefix(title, prefixes);
      }
      const start = prefixes.get(node) || 0;
      const rest = raw.slice(start);
      // A literal marker in imported text must not itself be masked again.
      const units = rest.includes('〔待核字〕') ? rest.match(/〔待核字〕|./gsu) : rest;
      edits.push({node, raw, start, units});
      for (const ch of units) {
        if (ch === '〔待核字〕') continue;
        // Until cmap is available, mask potential CJK and private-use codes.
        if (coverage ? coverage.has(ch.codePointAt(0)) : /[\p{Script=Han}\p{Co}]/u.test(ch)) chars.add(ch);
      }
    }
    if (face && chars.size) {
      try { face.identify(chars); }
      catch { warn('本地字形识别异常，未确认的字会标记为待核字。'); }
    }
    let count = 0;
    for (const edit of edits) {
      let rendered = edit.raw.slice(0, edit.start), uncertain = false;
      for (const ch of edit.units) {
        if (!chars.has(ch)) { rendered += ch; continue; }
        const guess = face?.map.get(ch);
        if (guess?.reliable) rendered += guess.ch;
        else {
          rendered += '〔待核字〕';
          uncertain = true;
          count++;
        }
      }
      edit.rendered = rendered;
      edit.uncertain = uncertain;
    }
    fixNumericMinus(root, edits);
    for (const {node, raw, rendered, uncertain} of edits) write(node, raw, rendered, uncertain);
    const state = task?.failed ? 'retained' : !face ? 'pending' : count ? 'retained' : 'done';
    if (root.getAttribute(marker) !== state) root.setAttribute(marker,state);
    if (task?.failed) warn('字体不可用，疑似编码文字已标记为待核字。');
    else if (state === 'retained') warn('部分字形难以区分，页面保留原字形，提取文字时用〔待核字〕标记。');
  }

  // Protect newly claimed text in this observer turn, before waiting for fonts.
  // A completed face is reused synchronously for late options and title edits.
  function flush() {
    if (stylesChanged) {
      stylesChanged = false;
      const latest = findFont();
      if (source !== latest) {
        source = latest;
        active = null;
        doc.querySelectorAll(selector).forEach(root => dirty.add(root));
      }
    }
    if (!dirty.size) return;
    fallbackStyle();
    if (source && !active) active = getTask(source);
    const batch = Array.from(dirty);
    dirty.clear();
    for (const root of batch) apply(root, active);
  }

  function refreshRoots(scope) {
    if (!scope) return;
    const outer = scope.closest(selector);
    if (outer) dirty.add(outer);
    scope.querySelectorAll(selector).forEach(el => dirty.add(el));
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (record.type === 'attributes') {
        if (target?.matches(owner)) claim(target);
        if (active?.coverage) continue;
        if (record.attributeName === 'class') {
          const before = (record.oldValue || '').split(/\s+/);
          if (['TiMu','Zy_TItle','clearfix'].some(name => before.includes(name) !== target.classList.contains(name))) {
            refreshRoots(target.closest('.TiMu') || target);
          }
        } else if (target.matches(typeSelector) ||
            (record.attributeName === 'id' && target.matches('input') && record.oldValue?.startsWith('answertype'))) {
          refreshRoots(target.closest('.TiMu')?.querySelector(titleSelector));
        }
        continue;
      }
      if (target?.matches('style') && target !== styleNode) stylesChanged = true;
      const affected = target?.closest(selector);
      if (affected) dirty.add(affected);
      if (!active?.coverage) refreshRoots(target?.closest(titleSelector));
      if (record.type === 'childList') {
        for (const node of record.addedNodes) if (node !== styleNode) collect(node);
        for (const node of record.removedNodes) {
          if (node.nodeType === 1 && (node.matches('style') || node.querySelector('style'))) stylesChanged = true;
        }
        // A streamed question can gain a type input or a new first heading.
        // Revisit both the newly eligible title and any former first heading.
        const item = target?.closest('.TiMu');
        if (item && !active?.coverage && [...record.addedNodes, ...record.removedNodes].some(node =>
          node.nodeType === 1 && (node.matches(structureSelector) || node.querySelector(structureSelector)))) {
          refreshRoots(item);
        }
      }
    }
    if (doc.head && !styleNode?.isConnected && doc.querySelector(selector)) fallbackStyle();
    flush();
  });
  observer.observe(doc, {subtree:true, childList:true, characterData:true, attributeOldValue:true,
    attributeFilter:['class','id','value']});
  if (doc.documentElement) collect(doc.documentElement);
  flush();
  doc.addEventListener('DOMContentLoaded', () => {
    stylesChanged = true;
    doc.querySelectorAll(owner + ',' + selector).forEach(claim);
    flush();
  }, {once:true});
}
runHelper(document,location);
