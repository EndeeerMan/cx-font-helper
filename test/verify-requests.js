// Runs in the local fixture page only. The two OCS implementations and both
// fake Responses transports are supplied by ocs-flow.cjs through chrome.py.
async function verifyRequests(title, option, {titleText, optionText, formula = false, forbidden = ''}) {
  const marker = '〔待核字〕';
  const count = (text, token) => text.split(token).length - 1;
  // Without an extra fixture image, exercise the live option's computed CSS.
  const nodes = formula ? [title.cloneNode(true), option.cloneNode(true)] : [title,option];
  let src;
  if (formula) {
    // One distinct URL in two positions tests OCS's image deduplication and numbering.
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="56" height="24">' +
      '<text x="1" y="18">x+1</text></svg>';
    src = 'data:image/svg+xml;base64,' + btoa(svg);
    for (const clone of nodes) {
      const img = clone.ownerDocument.createElement('img');
      img.src = src;
      clone.append(img);
    }
  }

  const expectedCount = count(titleText, marker) + count(optionText, marker);
  let passed = 0;
  for (const version of ['5.7.1', '5.9.0']) {
    const check = (ok, reason) => {
      if (!ok) throw new Error('OCS ' + version + ' request fixture: ' + reason);
    };
    const {env, text, vision, imageSources} = await OCS_FIXTURE_RUNNERS[version]({
      titles: [nodes[0]], options: [nodes[1]], type: 0
    });
    for (const [key, target] of [['title', titleText], ['options', optionText]]) {
      check(env[key].includes(target), key + ' text');
      check(count(env[key], marker) === count(target, marker), key + ' marker count');
      if (formula) check(count(env[key], src) === 1, key + ' formula source');
    }
    check(imageSources.length === Number(formula) && (!formula || imageSources[0] === src), 'image sources');
    check(env.images.length === Number(formula), 'image deduplication');
    for (const [mode, body] of [['text', text], ['vision', vision]]) {
      const parts = body.input[0].content;
      const content = parts[0].text;
      check(![...forbidden].some(ch => content.includes(ch)), mode + ' unexpected raw code');
      const withImage = formula && mode === 'vision';
      check(parts[0].type === 'input_text' && content.includes(titleText) &&
        content.includes(optionText), mode + ' question or option missing');
      check(count(content, marker) === expectedCount, mode + ' marker count');
      check(parts.length === (withImage ? 2 : 1), mode + ' content count');
      if (withImage) {
        check(parts[1].type === 'input_image' && parts[1].image_url === env.images[0] &&
          parts[1].image_url.startsWith('data:image/png;base64,'), 'vision image bytes');
        check(!content.includes(src) && count(content, '[图片1]') === 2 &&
          !content.includes('[图片2]'), 'vision shared image references');
        check(env.suggestion_title.includes('[图片1]') && env.suggestion_options.includes('[图片1]'),
          'formula in both title and option');
      } else {
        check(content === env.title + '\n' + env.options, mode + ' input text');
        if (formula) check(count(content, src) === 2, 'text formula references');
      }
      passed++;
    }
  }
  return passed;
}
